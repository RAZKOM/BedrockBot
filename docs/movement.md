# Movement: input loop and physics (`bot/src/skills/input`)

The input loop and the movement model; the physics engine choice is
[decisions/0003-physics.md](decisions/0003-physics.md), the movement variety (swimming, climbing, gaps, edges)
[decisions/0032-movement-variety.md](decisions/0032-movement-variety.md), long falls and the clutch
[decisions/0049-long-falls-and-clutch.md](decisions/0049-long-falls-and-clutch.md). BDS 1.26.51 moves players
server-authoritatively with rewind: the client sends one `player_auth_input` per tick with its input
flags and predicted position, the server simulates the same inputs, and when the results differ it
sends `correct_player_move_prediction`. The input loop is the bot's half of that contract.

Since 1.21.70 that is the only mode (the `server-authoritative-movement` key is gone). A predicted position within
`player-position-acceptance-threshold` (0.5 blocks by default) of the server's is accepted. A position the input
flags do not explain is corrected, not kicked: a 3-block jump in one tick with no flags got one correction back to
the last valid position. A fixed 0.2 blocks a tick passes for 6 ticks (the drift stays under 0.5) but is corrected
twice over 20 (server 4.539 against the client's 4.3), so even flat walking needs the acceleration model below; with
it 20 ticks get 0 corrections. A client that keeps sending a stale position is corrected at most every 5 ticks.

```ts
import { InputLoop, flatWorld } from './skills/input/index.ts';
const loop = new InputLoop(conn, { world: { solidAt: (x, y, z) => world.blockAt({ x, y, z })?.solid } });
loop.start();                                  // before conn.connect(), so the spawn is seen
await conn.connect(target);
loop.setCommand({ forward: 1, yaw: 90 });      // held until changed
await loop.waitTicks(40);
loop.release();                                // all keys up, keeps yaw/pitch
loop.state;                                    // { pos (feet), vel, onGround, corrections, teleports, tick, ready, ... }
loop.onEvent((e) => { if (e.kind === 'correction') replan(); });
loop.onBeforeStep((tick, state) => loop.setCommand(controller(state)));  // same-tick control (goto, lookAt)
```

Path planning and following on top of the loop (`goto`, `lookAt`) are in [pathfinding.md](pathfinding.md);
`BotSkills` points `loop.world` at the world model's real block shapes (`skills/terrain`).

## Files

| File | What |
|---|---|
| `types.ts` | `BlockQuery`, `MoveCommand`, `BodyState`, `PhysicsEngine`, `StepResult` |
| `physics.ts` | the own movement model: `stepBody` (one tick), `moveBody` (collide + auto-step), `PHYSICS` constants, `ownEngine` |
| `flags.ts` | `buildInputFlags` (the `input_data` flag set), `buildAuthInput` (the whole packet), `viewDirection` |
| `history.ts` | `applyCorrection` (rewind + replay), `applyTeleport`, `applyMotion` (knockback), packet to server-state conversion |
| `effects.ts` | `EffectTracker`: the bot's own status effects from `mob_effect`, by input tick; `MoveEffects`, `walkFactor` ("Effects") |
| `sprint.ts` | BDS's own sprint rules: sticky sprint and the forward double tap (`stepSprint`) |
| `inputLoop.ts` | `InputLoop`: the per-tick driver on top of `Connection.onTick` |
| `world.ts` | `flatWorld()` and `withBoxes()`: BlockQueries for terrain known by construction (tests, spike courses) |
| `bot/src/skills/fall/` | falls: `damage.ts`, `waterlog.ts`, `policy.ts`, `plan.ts`, `explain.ts`, `clutch.ts` ("Falls and the water bucket clutch") |

## Inputs

`MoveCommand` = `{ forward, strafe, yaw, pitch, jump, sneak, sprint }`:

- `forward`, `strafe` in -1..1; `strafe` +1 is to the right. They become the wire `move_vector`
  (x = left - right, z = forward - back), normalized when longer than 1 and scaled by 0.3 while
  sneaking; `raw_move_vector` carries the key signs.
- `yaw`, `pitch` in Bedrock degrees: yaw 0 = +z (south), 90 = -x (west), -90 = +x (east),
  180 = -z; pitch +90 = down. Sent as `yaw`, `head_yaw`, `interact_rotation {x: pitch, z: yaw}` and
  the `camera_orientation` unit vector.
- `jump`, `sneak`, `sprint`: keys held. The body jumps when it is on the ground and the 10-tick
  cooldown of a held key has run out; sprinting needs `forward > 0` and no sneak.
- **BDS sprint rules** (`sprint.ts`, measured by bedboo on BDS 1.26.51.1, confirmed by the nav e2e):
  a sprint is sticky: once sprinting (sprint key with forward), BDS keeps the sprint speed while
  forward is held, also after the key is released and `stop_sprinting` is sent; it ends when forward
  is released, on sneak, when the body hit a wall on the previous tick, or when sprinting is not
  possible (`InputLoopOptions.canSprint`, e.g. food <= 6). A forward re-press within 6 ticks of the
  previous press (press to press) starts a sprint by itself. The loop simulates the effective sprint
  (and stores it in the history), while the flags report the raw keys plus `sprinting`. Without
  this, a bot that "stops sprinting" with forward still held is corrected (server faster).

`BlockQuery.solidAt(x, y, z)` answers "is this block a full solid cube?" (`undefined` = unknown).
Optional, all three provided by `skills/terrain`'s `blockQueryOf()`:

- `boxesAt(x, y, z)`: the block's collision boxes (block-local; fences and walls reach 1.5), from
  minecraft-data's `blockCollisionShapes`. When present it replaces `solidAt` for collisions, and the
  layer below the swept region is included for blocks taller than 1.
- `frictionAt(x, y, z)`: slipperiness of the block at `floor(feet.y - 0.5)` (air or unknown: 0.6),
  used for ground inertia `friction x 0.91` and acceleration `speed x 0.16277136 / inertia^3`.
- `liquidAt(x, y, z)`: `{ liquid, height }` (source 8/9, falling 1) or `null`.

When any block around the body is unknown the loop does not simulate: it sends an idle input (no
move vector, no movement flags) at the current position.

## Packet (`player_auth_input`, minecraft-data 1.26.51)

| Field | Value |
|---|---|
| `position` | eye = feet + 1.62 (also while sneaking) |
| `delta` | velocity at the END of the tick (standing still: `(0, -0.0784, 0)`) |
| `tick` | the Connection driver's tick (BigInt, 1 after each spawn); the server echoes it in corrections |
| `input_data` | array of flag names, see below |
| `input_mode` / `play_mode` / `interaction_model` | `mouse` / `normal` / `crosshair` |
| `analogue_move_vector` | `(0, 0)` |

Flags (`buildInputFlags`): level flags every tick the state holds, edge flags on the tick it changes.

| State | Level flags | Edge flags |
|---|---|---|
| move keys | `up` / `down` / `left` / `right` | |
| jump key | `jump_down`, `jumping`, `want_up`, `jump_current_raw` | `jump_pressed_raw`, `jump_released_raw` |
| jump performed | | `start_jumping` (the tick the body leaves the ground) |
| sprint key / sprinting | `sprint_down` / `sprinting` | `start_sprinting`, `stop_sprinting` |
| sneak key / sneaking | `sneak_down`, `want_down`, `sneak_current_raw` / `sneaking` | `sneak_pressed_raw`, `sneak_released_raw`, `start_sneaking`, `stop_sneaking` |
| collisions | `vertical_collision` (also every tick resting on the ground), `horizontal_collision` | |
| teleport | | `handled_teleport` (first input after a `move_player` teleport / reset) |

## Movement model (`stepBody`)

One tick, in this order (vanilla order; bedboo's recorded BDS traces confirm it for Bedrock):

1. Velocity is zeroed when `|v|^2 < 1e-12`.
2. Jump key: cooldown counts down while held, resets on release.
3. Acceleration and friction from the PREVIOUS tick's ground state: on the ground inertia
   `0.6 * 0.91 = 0.546` and acceleration `speed * 0.16277136 / inertia^3` (= speed: 0.1, x 1.3
   sprinting); in the air inertia 0.91 and acceleration 0.02 (0.026 sprinting).
4. Move impulse: move vector x 0.98 x acceleration, rotated by the yaw (float32 degrees, precise
   sin/cos). Walking: `v += 0.098` per tick, terminal speed `0.098 / (1 - 0.546) = 0.2159` blocks/tick.
5. Jump: `vy = max(vy, 0.42)`; sprint-jump adds 0.2 along the yaw; cooldown 10.
6. Collide the 0.6 x 1.8 box (1.49 sneaking) with the solid cubes: Y, then X, then Z; contact tolerance 1e-4. The box's
   edges across are float32, the feet -/+ 0.3f rounded as the server's box is: far from the origin a stop at a face
   rounds the feet past it, and the box still only touches the face (decision 0003 "Addendum: a face the body only
   touches"). If a horizontal axis was blocked while on the ground (or landing this tick), retry stepped up by at most
   0.5625 and keep the move that went further horizontally.
7. Blocked axes lose their velocity; `onGround` = blocked while moving down (or resting with no
   vertical motion).
8. Gravity and drag: `vy = (vy - 0.08) * 0.98`; friction: `vx, vz *= inertia`. (Slow Falling, Levitation, Jump
   Boost, Speed and Slowness change steps 3, 5 and 8: "Effects".)
9. Positions and velocities are float32.

Jump in place: apex 1.2522 blocks, back on the ground after 12 ticks.

### Auto-step under an overhang

`moveBody` tries a second step candidate, lifted only as far as the box swept along the move fits under what is
overhead (Java's step: the lift clipped by `box.expandTowards(move)`), and keeps whichever goes further. From a dirt
path (feet 0.0625 below the next floor) into a 2-high doorway the full 0.5625 lift puts the head into the lintel and
the body stops at the door; with the clipped lift it steps in (bds-dig, `test/e2e/nav-start.test.ts`: 0 corrections
on that walk, twice).

### Stairs and partial blocks

Measured on BDS 1.26.60.6 (docs/dev/pathfinding.md "Stairs and partial blocks", decision 0022): the step height 0.5625
is unchanged; a stairs block is climbed from its low side by two auto-steps of 0.5 (4.6 ticks per step on a 6-step
staircase, against 9.0 for a jump onto full blocks), with 0 corrections. Server feet heights: slab 0.5, carpet
0.0625, farmland and dirt path 0.9375, snow layers `height` n: n / 8 (one layer, height 0: no collision), stairs 0.5
on the low half and 1 on the high half, upside-down stairs 1. On 1.26.60 stairs arrive as runtime ids the old
registry did not know (the new `minecraft:corner` state); terrain/shapes.ts resolves them. Without that the physics
saw a 1.5-high box there and the local body disagreed with the server by up to 0.77 blocks.

A block's top that rises into the feet lifts the body onto it (Track RF49, `physics.ts` `embedRise`, `EMBED_LIFT`
1/16): farmland (15/16 high) trampled to dirt, or a dirt path turned back, under a body standing on it. The axis clip
never stops a box the body is already inside, so the model let the body fall through the dirt while the server set it
on the dirt's top: 4 ticks of free fall, a correction of 0.7685 after every trampled landing (5 in one Realm farm run of
terrace steps down). The lift takes the highest such top among the boxes under the feet (their bottom at or below the
feet, their top at most 1/16 over them), and not into a box over the head. Measured on bds-home (e2e `rf49-bites`
`trample`: a drop of 1.5 onto farmland, 10 drops): on 6cd8333f every trampled drop (7 of 10) took a correction of
0.831 (the model at 0.83 under the dirt's top), now none (6 of 10 trampled, the feet on the dirt's top).

### Liquids

Water physics applies while the body box shrunk by 0.4 at the feet and the head reaches into a water cell, the
liquid height ignored; above that the body moves with air physics; the climb-out lift needs the moved box free of
liquid as well as of collisions; `state.inWater` means "moving with water physics". Water acceleration 0.02, then
after the move velocity x 0.8 on all axes and gravity 0.005 (terminal sink 0.025 per tick), jump key +0.04 per tick,
+0.3 upwards when pushing against a wall with free space 0.6 above the moved box; lava drag 0.5 and gravity 0.02; no
flow push. A body that fell 3 blocks into 2-deep still water floats 60 ticks with 0 corrections (strict mode: error
0); swimming out with jump + forward costs 2 to 3 corrections. `state.inWater` / `inLava` report it.

### Climbing, swimming, gaps and edges

Decision 0032 (docs/dev/pathfinding.md "Movement variety"): climbables (ladder, vine, twisting / weeping / cave vines:
fall clamped to 0.2, sneak holds, jump sets vy 0.2, a wall hit sets vy 0.2 after gravity, no horizontal clamp;
scaffolding does not climb), surface swimming (8.55 ticks per block) and climbing out, 1- and 2-block gap jumps with
a sprint run-up, sneaking along deep edges (0.05 back-off steps, 0.025 inset; BDS keeps the sneak speed one tick
after release), and a float32 contact tolerance far from the origin (2^-21 x max(|x|, |z|) on the move axis; across the
move 1e-4 on the float32 box).

### What the model does not cover

A body set down inside a block's box (a `/tp` into a top slab's upper half: the body stands at the cell's floor under
the slab's top half). The model's collision skips a box the body already overlaps, so two step-ups can lift it onto the
slab, where the server holds it: on the Realm 20 corrections and `the server held me` after such a `/tp` (Realm check 38,
the walkway's top slab; on BDS the same `/tp` left the body there and its walk ended `unreachable` with no correction).
Only a teleport puts a body there; not modelled. Cobweb / powder snow / soul sand / honey speed factors, slime bounce, flow push, underwater travel and sprint swimming,
creative flight, riding; the movement-speed attribute beyond what Speed and Slowness do to it; effects other than the
ones in "Effects", and those in water, lava or on a ladder or vine, and Speed's air acceleration (none of it measured).
(The elytra glide is modelled: "Gliding".)

### Effects

The bot's own status effects come from `mob_effect` for its runtime id (add, update, remove) and are kept by input tick
(`effects.ts` `EffectTracker`, `loop.effects`). `mob_effect.tick` is the input the packet follows: an effect added
with tick t and a duration of d ticks moves the body from input t + 1 through input t + d, and its remove comes with
tick t + d (a packet with tick 0 applies from the next input). Each input carries the movement effects on it in
`MoveCommand.effects`, so the history keeps what every input was simulated with: a packet that arrives after the
inputs it covers re-simulates them from the history (as a correction does; `EffectEvent`), and a correction replays
them with the effects they had. A respawn and a new spawn clear them, as the server does. Measured on BDS 1.26.60.6
against the server's own per-tick trace (`test/e2e/fall-effects.test.ts`):

| Effect | Rule (`EFFECTS` in physics.ts) |
|---|---|
| Slow Falling | after the move, while the body goes down (vy < 0): gravity 0.01 instead of 0.08 with the same drag, `vy = (vy - 0.01) x 0.98`, terminal -0.49. At rest, on the tick that leaves an edge, at the top of a jump and on a teleport the plain 0.08 applies. The glide's gravity becomes 0.01 the same way |
| Levitation | `vy = (vy + (0.05 x (amplifier + 1) - vy) x 0.2) x 0.98`, from the ground too: terminal 0.0454 blocks a tick (I), 0.1361 (III); after it, the plain fall |
| Jump Boost | the jump is 0.42 + 0.1 x (amplifier + 1): 0.52 (I), 0.62 (II) |
| Speed, Slowness | the walking speed 0.1 x (1 + 0.2 x (Speed's amplifier + 1)) x (1 - 0.15 x (Slowness' amplifier + 1)), never below 0, x 1.3 sprinting: the server's `minecraft:movement` attribute showed 0.14 (Speed II), 0.07 (Slowness II), 0.182 (Speed II sprinting) from the effect's tick on |

Without the effects the prediction was corrected all through such a move: a fall from 60 under Slow Falling 26 times,
Levitation 5 to 8, a walk under Speed or Slowness 3 to 10, a glide under Slow Falling 76; with them every case had 0
(decision 0003 "Addendum: effects").

### Using an item

The server slows a body that uses an item (a bite): measured on BDS 1.26.60 (e2e `rf40-walkway`, a carrot eaten while
walking and while sprinting, Track RF40), its velocity after the ground's friction fell to 0.0216 a tick in both, the
walk's 0.1179 x 0.1833, with no sprint. Without it in the model every walking bite cost 6 corrections, the model 0.7 to
1.2 ahead (on the Realm the same: 6 in a row on a 113-block walk). The eater (`EatController`) calls
`InputLoop.setItemUse(true)` with its click and `false` once the food's use ticks are over (the inventory says so a tick
or two later); while it is on, each input carries `MoveCommand.useItem` (the history keeps it for replays), the move
vector is scaled by `PHYSICS.itemUseScale` (0.1833, measured: 0.2 left the model 0.047 ahead after 13 ticks) and the
body does not sprint. A walking bite now gets 2 or 3 corrections of about 0.02 (the server corrects any error over about
0.01), one of 0.12 at a bite's end in 1 of 4.

The slowdown holds only for a bite the server started (Track RF43). The server ignores a click whose held item's count
is not its own: a pickup into the same stack whose slot update is still on its way, as on a farm's walk over its own
drops (measured on BDS 1.26.60, e2e `rf43-eat`: counts 3 over or under started nothing; a stack id that differs is
taken). A model that slowed the body for such a bite fell 0.6 to 1.2 behind the server, a correction every 6 ticks
until the eater gave up 47 ticks later with the food unchanged (on a Realm, 3 bursts of 15 corrections of 0.7 in one
farm run). The server answers every click: the own `action` flag (an item in use) goes `on` for a bite it started,
`off` for one it did not, on packets stamped with the input before the click's and the click's own (1 to 3 inputs
later on a local BDS), and a refused click brings the slot's content back. `InputLoop.itemUseState` follows it
(`pending`, `using`, `refused`, `ended`): an `off` stamped with the click's input or later, or no answer within
`USE_CONFIRM_TICKS` (12) inputs, takes the bite back: the inputs since the click are re-simulated without the
slowdown. A use the server ends early (a slot change, an `off` after `using`) re-simulates the inputs after the
packet's tick the same way. The eater clicks again at once with the stack as the server sent it back, the slot announced
again first, up to `USE_RETRIES` (2) times; a use the server stopped as it started (its selected slot held another
item: start and stop on one tick) is clicked again the same way. A bite is eaten when the food rises (for a drink, when
the item changes), never because the stack shrank: a refused click's resync and the farm's planting from the same
stack had passed for bites (`done after 4 ticks, food 17 -> 17`). Measured on bds-home, a bite 12 ticks into a 40-block
walk: with the model's count one over the server's at the click, before 3 of 3 `ok` after 2 or 3 ticks with the food
unchanged and a correction of 0.37 to 0.61, now 3 of 3 eaten (food 10 -> 13), the refusal seen 1 or 2 inputs after the
click, 2 corrections of at most 0.041; the server's slot moved off the food, before 2 of 2 timed out with 5 corrections
of 0.855, now eaten at the second click with 2 of 0.023; carrots lying along the walk, before 1 of 4 timed out (6
corrections, 1.17), now 4 of 4 eaten; a carrot planted from the same stack mid-bite, before `ok` with the food
unchanged, now only a bite the food shows. Over all 14 bites of a run (plain walk, pickups, stale count, slot, plant) every
one was eaten with 2 or 3 corrections, the worst 0.19.

A click that races a pickup is avoided before it is made (Track RF44). On a Realm farm run 8 of 11 eat clicks were not
started and 2 of 4 bites given up: each click came within a second of a harvest of 20 to 67 crops whose drops streamed
into the held stack, and the farm planted from that stack between the clicks. The eater now clicks with a full hotbar
stack of the food when there is one (`steadySlot`: a pickup goes onto a stack with room, never a full one), and before
each click waits (`SETTLE_MAX` 30 ticks at most) until the held stack has stayed unchanged `SETTLE_QUIET` (4) ticks and,
for a stack with room, no fresh drop of the food (seen under 1.5 s ago) lies within the server's pickup reach (2 across,
1.5 down, 2.8 up). The wait is said in the bite's line (`eat: carrot from slot 1, food 14, health 20, after 6 ticks for
the stack to settle`). A job whose hand works the same stack waits for the bite instead of cutting it: the farm's dig,
plant, till and bone meal wait for a bite under way (`BITE_WAIT_TICKS` 80 at most; docs/dev/farming.md "Bites").
Open: in a farm run on BDS the server still drops the first click of most bites with no use event at all (no start, no
resync; the held stack's count and stack id the server's own, the slot announced, standing still), and the click
again 14 ticks later starts; announcing the slot before every first click, and 2 ticks between the announcement and the
click, changed nothing (e2e `rf44-farm-eat` with `RF44_PROBE=1`). Outside a farm run first clicks start.

The slowdown starts with the server's start, not with the click (Track RF46). A click the server drops silently (no
flag, no slot sent back) is only known for refused after `USE_CONFIRM_TICKS` inputs, and a model slowed from the click
fell up to 0.86 behind the server by then: on a Realm farm run with the food off the held slot 33 of 34 corrections came
within 3 s of a bite, 15 over 0.3, the server always ahead. Now `setItemUse(true)` only stops the sprint (sent to the
server as a flag, so both agree whatever the answer); the `on` of the `action` flag re-simulates the inputs since the
click slowed (`useStarted`), up to the input the eater let the bite go (`setItemUse(false)`), never over a correction
that came in meanwhile (the server's state holds its own use: the replay starts after it). A refusal re-simulates
nothing, and an `on` after the confirmation window ran out is the start all the same. The cause of the Realm's drops:
every one of the 12 was the first click of a bite a tick after the switch to the food's slot (`mob_equipment` with the
input before), while all 13 clicks again (the slot announced, 2 ticks later) started; on a local BDS a click a tick
after a switch started 2 of 3 standing, 2 or 3 ticks after 3 of 3, a tick after a re-announcement 3 of 3. The eater now
clicks `CLICK_AFTER_SWITCH` (3) inputs after a switch, the stack's settle counting. e2e `rf46-farm-bite` on bds-home: 6
bites with a switch, each 12 ticks into a 40-block walk, all eaten at the first click, the worst correction in a bite
0.025 (before: 1 first click refused, 0.043); a farm run's 3 bites eaten, one first click dropped silently, the worst
correction in a bite 0.023 (the dropped click's 12 inputs cost none). A local BDS answers a click it never got only
when a flag changes with it: on a sprinting walk the sprint's stop brings a flags packet stamped with the click's
input, refused within a tick before and after (6 of 6 eaten at the retry, worst 0.033). On walks with no sprint
(`silent`, as a farm's short walks) nothing answers for 12 inputs, as on the Realm: the old code's slowdown cost 18
corrections over 0.1 in 6 bites, the worst 0.854; now none, the worst 0.027.

The first click into the air after a use on a block is dropped (Track RF48). On a Realm farm run 13 of 15 first bite
clicks were still not started after RF46 (7 with the `off` stamped with the click's own input, 6 with no answer; the
first kind is the sprint stop's flags packet on a walk, as above, so both are the same drop), and every second click
started. What the bot sends for a first and a second click was compared with the rf44-farm-eat probe on bds-home (BDS
1.26.60.6: every item click with its slot, item, count and stack id, the slot announcements, the inputs around each
click and those with block actions): a dropped click and the one 16 ticks later that started were the same packet (the
same slot, a full stack with the same stack id, standing still, no input flag, the slot announced 3 and 2 ticks
before), so neither the slot, the item, the held count, the position nor the use's fields decide it. What decides it
is what the hand did before: every click into the air whose last use was on a block, a planting (`click_block`) or a
break (the digger's block actions in `player_auth_input`, the last an `abort_break`), 11 to 191 ticks earlier, got no
answer at all (16 of 16 over 3 probe runs, 3 of 3 in RF44's), and every click after a click into the air started (the two refused with a
resync were a pickup's count race, as above). Outside a farm run nothing is clicked or broken between bites, which is
why first clicks start there. The connection keeps what the hand last did (`Connection.lastClick`: `block` for a
`click_block` or an input with block actions, `air` for a `click_air`, cleared with the session), and a bite whose
click comes after a use on a block sends one more `click_air` with it, in the same batch (`primeBite`): the server
drops that one and takes the bite's, no tick lost. The bite's line says so (`eat: carrot from slot 1, food 19, health
20, a click first (the last click was on a block)`). e2e `rf44-farm-eat` on bds-home: before (the eater as on
cfb0881d, 2 runs) 8 clicks, 4 not started, 4 eaten, 1 bite given up; with the extra click after a planting only (3
runs) 8 clicks, 1 not started, 7 eaten, none given up; with breaks counted too (3 runs) 11 clicks, 1 not started, 10
eaten, none given up, the extra click dropped and the bite's started in 9 of 9. Open: the first click of a session (no
use on a block before it) was dropped in 2 of 3 runs and started in the third; it is left to the retry. The bow's
draw, a rocket and the fishing rod's cast are clicks into the air too and may be dropped the same way after a use on a
block; they are left as they are, because an extra click the server did take would fire a second rocket or reel the
line in, where a second bite click changes nothing.

Open (Track RF49): on the Realm a farm walk of 15.7 blocks after a bite (food 19, under Hunger) took corrections of
0.035, 0.043, 0.12 and 0.65 over 2.5 s, the server at sprint pace (0.147 a tick after friction) in its last 3.5 blocks
and the model walking, the follower's sprint key off near the walk's end. On bds-home neither a bite mid-sprint with
forward held and the sprint key let go nor a farm's walk over a farmland strip (a planting first, the bite 24 ticks in)
showed it on 6cd8333f (0 corrections after the bite, 3 of 3 each, e2e `rf49-bites` `sprint`, `farmwalk`); with RF49's
code the sprint case stayed clean (9 of 9) and the farm walk showed it once in 17 runs (0.588, 28 ticks after the bite,
the server at 0.146 a tick, the walk 3 ticks shorter than the others), so it is rare there and its cause is open; the
use ends the server's sprint on BDS and the client's flags start the next. Within 100 inputs of a use (`USE_NOTE_TICKS`) a
correction's log line says the model's sprint, the sprint key, forward and when the use was let go (`...; sprint off,
key off, forward 1, the use let go 37 ticks ago`), so a Realm check can tell which rule the server applied.

Track RF50 (Realm check 46) read those lines: corrections of 0.15 to 0.2 came 7 to 10 inputs after a let-go with the
sprint key on, the model ahead along the leg walked before a turn, and 0.94 where a body that far behind still stood
against an open door's panel the model had passed (the server's body overlapping the panel's edge of the cell, the
model's clear of it). The eater lets go by its own count (the food's use ticks from the click), and the server's
`action` off is stamped with the input its use ended after; on bds-home it comes 1 input before the let-go (3 of 3,
e2e `rf50` `useend`), on the Realm bites read `done after 33/34 ticks` and the model sprinted from the let-go while the
server still slowed the body. The `off` now also re-simulates the inputs from the let-go up to its input slowed, with no
sprint (`InputLoop` `useEnded`; the inputs after it unslowed, as before), and the correction line says how far the end
came after the let-go (`..., the server's end 2 after`). The door corner on its own is no fault of the model: walks
through an open door in a wall, west after a diagonal approach, took no correction with no bite (4 of 4) and 0.017
with a bite ending just before the door (4 of 4, e2e `rf50` `corner`).

The pace in a bite differs by server: every steady correction in a bite on the Realm showed the body at 0.0204 a tick
(checks 45 and 46), bds-home moves it at 0.0215 (the model 0.0216): the model was 0.02 to 0.05 ahead at each correction
in a bite, and on stairs a body 0.047 ahead had stepped up a half block where the server's, 0.001 short of the step,
had not (0.50 in y; the step-up itself is the same with or without a use, only reached sooner). A correction taken
after `USE_SCALE_STEADY` (12) inputs of a bite with the same keys, on the ground, its velocity the model's direction,
teaches the server's scale (`learnUseScale`: the model's scale times the speeds' ratio, within `USE_SCALE_MIN` 0.15 and
`USE_SCALE_MAX` 0.21, a change of 1 % or more): the inputs after it and every later bite of the session move at it
(`MoveCommand.useScale`), logged (`input loop: the server moves a body in a bite at 0.0204 a tick, the model at
0.0216: item use scale 0.1731 from now on (was 0.1833)`), and the correction lines say it (`..., use scale 0.1731`).
Track RF51: on the Realm the scale was learnt three times in 4 minutes (0.1735, 0.1708, 0.1734), each reading just
over 1 % from the one before it: the readings scatter by about that much. The first reading 1 % or more off the
model's starts the lesson; from then on the scale is the mean of the session's readings, and a line comes only when
the mean moves 1 % (`USE_SCALE_MOVE`) or more from the scale last said (`... from now on (was 0.1735, the mean of 2
readings)`); a smaller move goes to the debug log.

A fall under Slow Falling does no damage: the counted fall starts again from each tick that ends with its gravity, so
what counts is the drop of the last such tick and the fall after it (`damage.ts` `fallStep`; `fallDamage(h, floor,
factor, slowTicks)`). One that ends in the air hurts from there: 20 blocks with the effect for the fall's first 23 ticks
took 13 HP (16 without it).

## Gliding

The elytra glide is a third mode of the body in `stepBody` (`state.gliding`), beside walking and
swimming: `cmd.glide` asks for it, the body glides from the first airborne tick on and keeps gliding
until it touches the ground or water (BDS ignores a voluntary `stop_gliding` in the air: measured on
bds-fly), and `glideVelocity` applies the vanilla fall-flying formula bit for bit in float32 (the
constants in `GLIDE`: gravity 0.08 with the lift `cos² · 0.75`, the dive term 0.1, the pull term 0.04
with 3.2 of lift, the heading alignment 0.1, the drag 0.99 / 0.98, a 0.6-high box), with the firework
boost (`v += l · 0.1 + (l · 1.5 − v) · 0.5` per tick while the rocket lives) applied inside the step
after the lift and before the drag. The flags: `start_gliding` only counts together with a jump press
(`GLIDE_START_FLAGS` in flags.ts), `stop_gliding` goes out on the tick the glide ends; the server
confirms with the own `gliding` actor flag, which the loop also uses to end a glide it still
predicted (`GlideEvent`).

Accuracy on the strict server (decision 0042): level flight sinks 0.15 to 0.17 blocks a tick at 1.3 to 1.5 blocks a
tick with 0 corrections over 220 ticks, a pitched glide stays within 0.0001 of the server, a 40-degree turn in one
tick costs about 6 corrections of at most 0.004; the one real mismatch is the rocket's life (12 to 18 ticks, the
model assumes 15 and `endBoost` re-simulates when `remove_entity` arrives), worth a correction of 0.05 to 0.35 per
rocket. The flight controller, the landing method and the measurements are in [flight.md](flight.md).

## Corrections and teleports

- **History**: the last 200 inputs with the state after each.
- **`correct_player_move_prediction`** (prediction type `player`): rewind to the entry with the
  packet's tick, take the server's position (eye - 1.62), `delta` as velocity and `on_ground`, and
  re-simulate every later input. Without a matching entry the server state is adopted as is. Each
  correction increments `state.corrections`, is logged at info with the local and server position
  and the error, and emits a `correction` event. A skill should treat it as truth and re-plan.
- **`move_player`** for the own runtime id: `rotation` only updates yaw/pitch. Any other mode is a
  teleport: position adopted, velocity zero, yaw/pitch taken over, `handled_teleport` on the next
  input. `move_player.tick` is the last input the server had processed: inputs sent after it were in
  flight; the server takes the teleport state for the first of them without simulating it, so the
  loop re-simulates the rest from there. With nothing in flight the next input is sent without
  simulating.
- An input that was in flight when a teleport happened (it still carries the old position)
  gets one correction with error 0 at the teleport target. Tests count corrections only after a
  teleport has settled.
- **`set_entity_motion`** for the own runtime id (knockback, explosions): the velocity replaces the
  body's velocity after the input with the packet's `tick`, and every later input is re-simulated
  (`applyMotion`); without a matching history entry it replaces the current velocity. The ground
  state is kept: BDS's first tick after the push still uses the previous ground friction (a TNT push
  moved 0.546 x on the second tick). Emits a `motion` event, counted in `state.motions`. TNT next to
  the bot: 0 corrections (strict mode: error 0).

## Falls and the water bucket clutch

`bot/src/skills/fall/`: the Bedrock fall damage model (`damage.ts`), what a water bucket does to each
block (`waterlog.ts`), the planner's long-fall policy (`policy.ts`, `plan.ts`; the planner side is in
[pathfinding.md](pathfinding.md) "Long falls"), the note on a refused fall (`explain.ts`) and the
`FallGuard` (`clutch.ts`), which `BotSkills` builds for every bot (`skills.falls`). Decision record:
[decisions/0049-long-falls-and-clutch.md](decisions/0049-long-falls-and-clutch.md); the e2e numbers are in its
"Measured".

```ts
skills.falls.policy();          // { hpBudget, factor, clutch, ... } or undefined (longFalls off): read before every plan
skills.falls.last;              // the last clutch: predicted HP, target, click tick and reach, placed, recovered, reason
skills.falls.stats;             // { clutches, placed, recovered, refused, waterLeft }
fallDamage(12);                 // 8 (damage.ts); fallDamage(22, 'hay_block') 2; fallDamage(12, 'stone', epfFactor(12)) 4.16
```

### The damage model (measured on BDS 1.26.60.6, bds-gaunt, truth:hurtlog)

| What | Rule | Measured |
|---|---|---|
| counted distance | the drop up to the tick BEFORE the landing tick (the landing tick's clipped move does not count); from rest the body is at D(t) = sum of (v - 0.08) x 0.98 after t ticks and lands on the first tick with D(t) >= h | 12 blocks: D(18) = 12.002 lands, D(17) = 10.807 counts |
| damage | ceil(counted x landing factor - 3) | walking off stone pillars, each height twice: 4 -> 1, 5 -> 2, 6 -> 3, 7 -> 4, 8 -> 5, 9 -> 6, 10 -> 7, 11 -> 8, **12 -> 8**, 13 -> 10, 14 -> 11, 16 -> 13, 18 -> 15, **20 -> 16**, 22 -> 19; teleported: 3.25 -> 0, 3.5 -> 1, 4.5 -> 2, 15 -> 12 (ceil(h - 3) is wrong at 12 and 20, the counted distance is right everywhere) |
| landing factor (on the distance) | hay_block 0.2, honey_block 0.5, beds 0.5 (and a bounce), water (any depth), slime, powder snow 0; slabs, leaves and every other floor 1 | hay 6 / 12 / 22 -> 0 / 0 / 2; honey 6 / 12 / 22 -> 0 / 3 / 8; bed 22 -> 8 + 1 (bounce); water, slime, powder snow 0 at 6, 12, 22; slabs and leaves like stone. Cobwebs and scaffolding gave 0 or the full damage depending on whether the tick ended inside them: counted as 1 |
| armour | no reduction from armour points; EPF = 3 x Feather Falling (boots) + the Protection levels of every worn piece, at most 20; damage x (1 - 0.04 x EPF), fractional (health is a float) | diamond boots: 5 / 8 / 19 (none); FF IV 2.6 / 4.16 / 9.88 (x 0.52); FF I x 0.88; Protection IV boots x 0.84; FF IV + P IV x 0.36; FF IV + 4 x P IV 1 / 1.6 / 3.8 (x 0.2, the cap) |
| health after | health + absorption - damage | |

Enchantments come from the item NBT (`ench`: id 0 protection, 2 feather falling; `world/inventory.ts`
`itemEnchants` -> `ItemStack.enchants`); absorption and "health known" from the attributes
(`World.self.absorption`, `healthKnown`).

### Water bucket clutch (`FallGuard`)

Every tick the body falls (not gliding, not in water), the rest of the fall is simulated with the
movement model (`loop.engine` over the live blocks, the current command) to the landing tick; the
counted fall (this fall so far, the server's way, plus the predicted ticks before the landing) gives
the damage on the landing block.

**When it clutches** (`policy.ts shouldClutch`): the fall would kill, leave less than `fallMargin`, or cost more than
half of what is above the margin (health + absorption - margin); never in creative or spectator; inside home's
`protectRadius` and in a fight (the combat controller busy, or something hurt the bot in the last 3 s outside a fall
landing) only when the fall would kill, so the weapon stays in hand otherwise. Landings that do no damage (water,
slime, powder snow, hay up to 12 blocks) are never clutched.

**Nothing is armed while the fall is slowed** where the model sees no landing: a ladder or vine in the feet cell
(`onClimbable`, as the physics and the server count it: a vine wall beside the fall slows nothing), a cobweb,
scaffolding, powder snow or a berry bush in the body's cells, a honey block beside it (the wall slide), Slow Falling
(`mob_effect` id 27 for the own runtime id, on the inputs the movement model has it: "Effects"); they also end the
counted fall, as a teleport and a body that is not ready do, and a tick under Slow Falling starts it again from its own
drop. The landing prediction steps each future input with the movement effects it will have, so Levitation predicts no
landing and a Slow Falling that ends before the ground predicts the plain fall after it.

**The click.** When it clutches and a water bucket is in the hotbar (`clutch` setting on, not in the Nether:
`waterWorks`), and the landing block takes a clutch (`waterlog.ts` `clutchTarget`), the bucket is selected
and the view turned down; the landing is predicted again every
tick (a walk's follower lets go of forward in the air and the landing column moves) and the click goes
out on the first tick the landing block's top corner is within 6.5 of the eye (BDS accepts up to 7.19;
or within 7.14 when the landing is 2 ticks away): `item_use / click_block` on its top face, queued
before that tick's `player_auth_input`, so the server places the water before it moves the body into
it. The water is predicted in the movement model until the `update_block` shows it. Scripted clicks 1, 2 or 3 ticks
before the landing all work; 4 ticks ahead (8.1 from the corner) is refused by the server.

**The pickup.** Once the body is down, the empty bucket clicks the cell holding the water (face up, only within
reach: 5 to the closest point, 7.19 to the corner) until the `update_block` shows it gone (at most 6 clicks, 5 ticks
apart; 18 inside the base); the navigator's follower holds still meanwhile (`Navigator.pauseFollow`), the previous
hotbar slot and pitch come back, and the navigator's re-plans wait until 16 ticks after the pickup
(`Navigator.holdPlans`: a plan from inside the flow found no move, the cells around were flowing water).
The landed phase is bounded (100 ticks, 300 inside the base): a bucket that never empties, a
cell out of reach or a lost update ends it, logged and counted as water left (`stats.waterLeft`), as an
unloaded water cell is. An exception in the guard or a dispose mid-clutch runs the same finish (slot,
pitch, the water counted).

### Where the water goes

`waterlog.ts`, measured: the bot clicked the top face of each block, the `update_block` packets and truth:block
showed the water.

| Block clicked | Water | Breaks a fall onto it (8 and 12 blocks) |
|---|---|---|
| stone, glass, hay, dirt, any full block that takes no water | a source in the cell above | yes (0) |
| soul sand | a bubble column above | (not tried) |
| bottom slab | inside the slab (layer 1); the feet end inside its cell | yes (0) |
| top slab, stairs (either way up), fences, walls, panes, iron bars, leaves, copper grate, mangrove roots, lantern, scaffolding, ladder, campfire (put out) | inside the block (layer 1), nothing above | no: top slab 4 / 8, stairs 5 / 8, fence 5 / 8, leaves, pane, grate 5 / 8 (the full damage) |
| chest, trapdoor, standing / hanging sign | none: the click used the block (the trapdoor opened, the sign's editor) | |
| snow layer, moss carpet | washed away (flowing water in its cell, the source above) | |

So the clutch target is a full cube that is not waterloggable and not interactive, with air above it
(the source goes there), or a bottom slab (waterlogged); anything else is refused with the reason
(`skills.falls.last.reason`, e.g. `would take the water inside`), and the fall is taken as it comes. Picking the water
up: `click_block` on the cell that holds it (the source, or the waterlogged slab itself), face 1, with the empty
bucket.

### Fall tests

`test/unit/skills/fall.test.ts` (the model, the table, the policy, the planner's long drops, the
note, the clutch in a closed loop with a fake server), `test/unit/skills/nav-worker.test.ts` (long drops
in the worker), `test/e2e/fall-model.test.ts`, `fall-long.test.ts`, `fall-clutch.test.ts` on bds-gaunt
(`FALL_BDS_PORT` 19188, `FALL_BDS_CONTAINER`; or bds-surv on 19182, bds-hard on 19154; `FALL_OUT=<file>` appends the
summaries). Effects: `test/unit/skills/effects.test.ts` (the tracker from captured packets, the curves against the
server's) and `test/e2e/fall-effects.test.ts` on bds-hard (`HARD_BDS_PORT` 19154, `HARD_BDS_CONTAINER`; `PH_OUT=<file>`
writes the traces).

## Testing

- Unit (`bot/test/unit/skills/`): physics (walk curve against the verify.mjs model, turning, sprint,
  sneak, jump apex and landing, falling, ledge, walls, auto-step), flag builder, packet fields,
  correction replay and teleport handling, and the loop against a fake connection.
- Unit: also `physics-terrain.test.ts` (shapes, ice, water, sprint rules, knockback).
- e2e (`bot/test/e2e/skills-input.test.ts`): runs on `bds-move` (udp/19146, see pathfinding.md) by
  default; `BDS_E2E=1` (`BDS_E2E=1 pnpm --filter bot test:e2e`). Target overrides:
  `PHYS_BDS_HOST`, `PHYS_BDS_PORT`, `PHYS_BDS_CONTAINER` (e.g. 19144 / `bds-phys`) or `MOVE_BDS_*`;
  `PHYS_VERBOSE=1` logs every correction and teleport. The nav e2e tests (`nav-*.test.ts`) are
  described in pathfinding.md.
  The test sets the world peaceful at noon first: mobs hit and push the player, and the server-side
  knockback shows up as corrections.
- e2e `move-face.test.ts` (bds-hard, `HARD_BDS_*`): a body set by a teleport with its box 0 to 0.01 into a block's
  face, near the origin and at x 9600: falls beside a column, a fall pressed into it, walks along a wall, a walk at a
  lone block's side, the sneak stop on a pillar's top; each case's server end position and the corrections it cost
  (`FACE_OUT=<file>` writes them as JSON, `FACE_CASES=fall,corner` runs some of them).
- e2e `rf40-walkway.test.ts` (bds-home): a carrot eaten while walking and sprinting (food 10, difficulty easy for the
  case), the corrections each bite cost (`RF40_PROBE=1` prints them, and runs the `slab` probe: a body set down in a
  slab's cell). Unit `rf40.test.ts`: the move under `useItem`, the eater's marks.

The physics server (flat world, truth pack, port 19144):

```sh
docker run -d --name bds-phys -e EULA=TRUE -e VERSION=1.26.51.1 -e TRANSPORT=raknet -e ONLINE_MODE=false \
  -e ALLOW_LIST=false -e PLAYER_IDLE_TIMEOUT=0 -e ALLOW_CHEATS=true -e LEVEL_TYPE=FLAT -e LEVEL_NAME=phys \
  -e SERVER_PORT=19144 -e DEFAULT_PLAYER_PERMISSION_LEVEL=operator -p 19144:19144/udp \
  -v "<repo>/docker/data/phys:/data" itzg/minecraft-bedrock-server:2026.10.2
# pnpm 12 passes a literal `--` through to the script, so no `--` before the flags:
pnpm --filter @bedrockbot/truth-pack pack:deploy --data <repo>/docker/data/phys --world phys --restart bds-phys
```

BDS keeps a player for about 10 s after a client disconnects; reconnecting with the same name
before that is refused with `server_id_conflict`. The e2e connection enables a short reconnect
policy for quick reruns.

## Physics spike (`tools/physics-spike`)

```sh
cd tools/physics-spike
node fetch.mjs                     # bedboo at a pinned commit into .work/ (tarball, no git, no install)
node run.ts --offline              # both engines on the courses offline: trajectory divergence
node run.ts --repeat 2             # live on bds-phys: corrections, end position vs truth:pos
node run.ts --label live-strict    # same, after setting server-authoritative-movement-strict=true and
                                   # player-position-acceptance-threshold=0.001 (then restore + restart)
```

Courses (`courses.ts`, built with `truth:fill`): `flat-100`, `stairs-10`, `drop-3`, plus
`sprint-jump-diag`, `stairs-diag` and `sneak-edge` to find rules that differ. Both engines run in the
same `InputLoop`; only `loop.engine` changes. Results: `tools/physics-spike/results/*.json`.
