# Pathfinding: how it works

Path planning and following in `bot/src/skills/nav`, `bot/src/skills/terrain` and the `BotSkills` facade
(`bot/src/skills/index.ts`): nodes and moves with tick costs, the one rule set the planner, the miner and the Digger
share, stairs and partial blocks, long falls, swimming, diving, ladders and parkour, the dig way, following a path,
segments and re-planning, the planner worker, goals and the blacklist. What to type and what the bot says:
[../pathfinding.md](../pathfinding.md). The input loop and the movement model underneath are in
[../movement.md](../movement.md). Decisions: [0005](../decisions/0005-pathfinding.md) (v1),
[0009](../decisions/0009-navigation-v2.md) (v2: move costs, digging through, pillars, doors),
[0013](../decisions/0013-goals-blacklist-waypoints.md) (goals, the blacklist),
[0022](../decisions/0022-stairs-and-partial-blocks.md) (stairs), [0023](../decisions/0023-planner-worker.md) (the
planner worker), [0032](../decisions/0032-movement-variety.md) (movement variety),
[0043](../decisions/0043-baritone-port.md) (the Baritone port), [0048](../decisions/0048-trapdoor-moves.md)
(trapdoors), [0049](../decisions/0049-long-falls-and-clutch.md) (long falls),
[0070](../decisions/0070-water-travel.md) (water, the dig way), [0088](../decisions/0088-a-walk-keeps-to-its-way.md)
(a walk keeps to its way), [0089](../decisions/0089-worker-threads-without-wasm-code-gc.md) (worker threads),
[0111](../decisions/0111-way-home-and-morning.md) (shut in), [0127](../decisions/0127-benchmark-fixes.md) (near walks).

## The goto API

```ts
import { World } from './world/index.ts';
import { InputLoop, flatWorld } from './skills/input/index.ts';
import { BotSkills } from './skills/index.ts';

const world = new World(conn);
const loop = new InputLoop(conn, { world: flatWorld() });   // BotSkills swaps in the real terrain
loop.start();
const skills = new BotSkills({ loop, world });              // before or after connect
await conn.connect(target);
await skills.goto({ type: 'block', p: { x: 30, y: -60, z: -12 } });   // feet cell
await skills.goto({ type: 'near', p: tree, r: 2.5 });
await skills.goto({ type: 'xz', x: 100, z: 40 }, { timeoutTicks: 2400, sprint: false });
await skills.goto(goal, { allowBreak: true });              // may dig through blocks (Digger)
await skills.goto(goal, { allowPlace: true });              // may pillar up (needs the place action)
await skills.goto(goal, { closeDoors: true });              // closes doors / gates it opened
await skills.goto({ type: 'any', goals: logs.map((p) => ({ type: 'getToBlock', p })) });   // nearest of several
skills.status().lastGoto.reached;                           // { index, goal }: the member reached
await skills.goto({ type: 'getToBlock', p: chest });         // next to it, in reach, a visible face
await skills.goto({ type: 'yLevel', y: 12 });                // any cell with the feet at y 12
await skills.goto({ type: 'runAway', from: () => zombie.pos, r: 16 });   // flee (a point, points or a function)
await skills.goto({ type: 'surface' }, { allowPlace: true });           // out of a cave or a pit (!top)
skills.nav.blacklist.size;                                  // failed goals / logs / action cells skipped for now
skills.cancel();                                           // the running goto resolves 'interrupted'
skills.status();   // health, food, damage, corrections, motions, inWater, lastGoto report
```

`goto` resolves `{ ok: true }` or `{ ok: false, reason }` with `reason` one of:

- `unreachable`: no path, a goal nobody can stand in, or 3 failures (stuck, move timeouts, failed plans, failed
  actions);
- `timeout`: default 6000 ticks without progress. The budget restarts whenever the straight-line distance to the goal
  point improves by a block, with a hard cap of 20 budgets (a 1400-block walk had timed out after 1120 blocks under a
  plain limit); goals without a point such as surface and runAway keep the plain limit;
- `interrupted`: cancel or a new goto;
- `blacklisted`: the goal, or every member of an `any`, is on the blacklist.

## Layers

| File | What |
|---|---|
| `terrain/shapes.ts` | Collision boxes per block state from minecraft-data's bedrock `blockCollisionShapes` (the bot's block data key, `bedrock_1.26.60` of 3.119.0 since decision 0094; 1.26.30 data before). Generated-world fences, panes and bars named without connection states take their arms from the neighbours (`GENERATED_CONNECT_BASE`). Doors: the panel from the state (`doorBoxes`; the data has one box for every door state). Fences, panes, bars: `connectedBoxes(kind, mask)` (post plus arms). Stairs: `stairBoxes(states)` (corners), `STAIRS_UP`, `resolveNewerState` (1.26.60 stairs runtime ids, see "Stairs and partial blocks"). `blockInfoOf(name, states)` builds a BlockInfo without a connection (tests). |
| `terrain/classify.ts` | `TerrainClass` per state (cached): boxes, top, floor, liquid, danger, leaves, climbable, friction, `penalty` / `costFactor` (leaves, soul sand, honey, slime, mud, ice: 1 + 4), `openable` (door / trapdoor / gate) and `open`, `doorUpper`, `connect` (fence / pane), `fullCube`, `gravity` (sand, gravel, concrete powder, anvils ...), `protect` (containers, beds, spawners ...), `roof` (blocks the sky: any box but leaves, liquids). `halfTop(c, dx, dz)`: the highest box top in one half of the block. Unknown runtime ids are 1.5-high obstacles, except the ones `resolveNewerState` knows (1.26.60 stairs). |
| `terrain/query.ts` | `worldSource(world)` (chunk store state ids; `columnTop` from the highest non-empty subchunk; `minY` / `maxY`), `boxesAtCell` (neighbour-aware boxes: fence arms, the upper door half from the lower one), `blockQueryOf(source)`: the physics' `BlockQuery`. |
| `nav/costs.ts` | `TICKS` (walk, sprint, jump air time, fall table) derived from `input/physics.ts`; `PathCosts`, `DEFAULT_COSTS`, `dropCost`. |
| `nav/actions.ts` | `NavActions` (dig / place / useBlock / throwawayItems), `NavBlockFace`, `breakBlocker` (the breaking safety rules: a call into the shared rule set below). |
| `nav/baritone/helper.ts` | The one rule set, Baritone's `MovementHelper` ported over `TerrainClass` (LGPL-3.0, `nav/baritone/LICENSE`, THIRD_PARTY_NOTICES.md): `canWalkThroughClass` / `canWalkThrough`, `canWalkOn` / `fullFloor`, `avoidWalkingInto`, `avoidBreaking` (= `breakBlocker`), `getMiningDurationTicks`, `breakTicksWith` / `bestTool` (Baritone `ToolSet`), `mustBeSolidToWalkOn`, `isReplaceable`, `canPlaceAgainst`, `isBottomSlab`, `isClimbable`, `isStillWater` / `isFlowing`, `ruleCell` (the miner's cell view). Pure, the per-cell rules allocation-free (`ruleCell` / `cellReaderOf` return one small object), over a `CellReader` (`NavGrid.cls`, or `cellReaderOf(source)`); the planner's grid, the worker's mirror grid, the follower's dig actions, the miner's tunnel checks and the Digger's tool choice call it. See "Rules". |
| `nav/baritone/moves.ts` | The moves that dig, Baritone's `MovementTraverse` / `MovementAscend` / `MovementDescend` / `MovementDownward` / `MovementPillar` cost functions ported over `NavGrid` and the rule set (LGPL-3.0): per move the cells to break in break order and the cost (our movement ticks + `getMiningDurationTicks` per cell, `includeFalling` for a column's top cell), the movements' own refusals (a falling block over a broken head-room cell) and the shaft rules (`shaftBlocker` = `mine/tunnel.ts` `shaftRule` over the grid). Per-search caches of the mining ticks per cell and the shaft verdict per column. `astar.ts` calls it under `allowBreak`; the worker runs the same code. See "Nodes and moves". |
| `nav/grid.ts` | `NavGrid`: cached classes, `stand`, `standThrough` (doorways), `free`, `freeColumn`, `crossing` (door / gate passage along x or z), `skyTop` / `underground` (per-chunk sky column cache), `factor`, `invalidate`. |
| `nav/astar.ts` | `PathSearch` (resumable A*: `step(sliceMs)`), `findPath` (one go), `locateNode`. |
| `nav/goals.ts` | Goal predicates and heuristics (blocks; the search multiplies by `costs.walk`): block, near, xz, any, getToBlock, yLevel, runAway, surface (see "Goals"). |
| `nav/blacklist.ts` | `NavBlacklist`: goals, `any` members and action cells that failed 3 times, skipped for 6000 ticks (see "Blacklist"). |
| `nav/follower.ts` | `PathFollower`: a path leg to per-tick MoveCommands; `PressGuard` (no accidental double taps). |
| `nav/navigator.ts` | `Navigator`: segments, plan-ahead, legs and actions, re-planning, per-move timeouts, retreat, the report. |
| `index.ts` | `BotSkills` facade: wires `actions.dig` to the Digger (not `this.dig()`, which would cancel the goto) and the world inventory (best tool, throwaway blocks); `place` / `useBlock` are wired by the PlaceSkill / UseSkill. It builds the `FallGuard` (`skills.falls`), wires `nav.fallPolicy` / `nav.holdPlans` to it and adds the refused-fall note to an `unreachable` goto. |
| `fall/damage.ts`, `fall/waterlog.ts`, `fall/policy.ts`, `fall/plan.ts`, `fall/explain.ts`, `fall/clutch.ts` | The measured fall damage model, the waterloggable table and clutch target, the long-fall policy, the planner's long drops (`longDrops`, called by `astar.ts`), the note on a refused fall, the `FallGuard` (reactive clutch, pickup). See "Long falls" and docs/movement.md "Falls and the water bucket clutch". |

Fences, panes and bars are known since the BDS palette registry (decision 0024); on 1.26.60 their arms come from the
`minecraft:connection_*` states (decision 0031; `TerrainClass.arms`), on minecraft-data states from the neighbours.
Palette-only doors, trapdoors, gates, stairs and slabs take the state-dependent shape by name suffix (`shapes.ts`
`partialBoxes`).

## Nodes and moves

A node is the cell that contains the feet: feet height in `[y, y + 1)`. The floor is either a partial
block in the cell itself (slab 0.5, carpet 0.0625, snow layer, soul sand 0.875, bed 0.5625 ...) or a
block whose top is exactly 1 in the cell below. The body (0.6 x 1.8) must find every cell from the feet
up to `feet + 1.8` free (no collision box, no liquid, no hazard). Fences, walls, gates and unknown
blocks (1.5 high) are obstacles, never floors. A body standing on one anyway starts its walk from a perch, a start
node with no floor of its own ("A walk starts from wherever the body stands", under Reachability). Costs are ticks
(`DEFAULT_COSTS`):

| Move | Where | Condition | Cost (ticks) |
|---|---|---|---|
| walk | 4 cardinal | feet rise <= 0.5625 (auto-step), or a step down within 0.5625 (also into the cell below: farmland, dirt paths) | `walk`: 3.564 (sprint allowed) or 4.633 |
| stairs walk (`walk`) | 4 cardinal | a rise or fall of up to 1.25 the body takes as two auto-steps: a stairs block's low half faces the mover (see "Stairs and partial blocks") | `walk` + `stairs` 1 |
| diag | 4 diagonal | same feet height exactly; both side cells standable at it | `walk` x sqrt 2 |
| jump | 4 cardinal | rise in (0.5625, 1.25]; the start column free up to the target's head. From a partial floor high in its cell (feet above `y + 0.75`: a chest 0.95, a dirt path 0.9375) the target can be two cells up (a full block beside the node's own cell) | `jump` 9 |
| drop | 4 cardinal | target column free from the feet to the head, fall through free cells, at most 3 blocks | `walk` + fall(n) (5 / 7 / 9) + `landing` 2; + `irreversibleDrop` 30 when higher than 1.25 |
| long drop (`drop`) | 4 cardinal | `falls` policy: nothing to land on within 3, the first floor below within `maxScan` (48); harmless, a water-bucket clutch, or damage within the health budget (see "Long falls") | `walk` + fall(n) + `landing` + `irreversibleDrop` + (0 / `clutchCost` 40 / HP x `hpCost` 40) |
| walk through a doorway | 4 cardinal | door / gate cells let the 0.6-wide corridor pass now, or after a toggle (needs `useBlock`; an iron door with its own button, lever or plate on this side: "Iron doors"); the doorway within a step of the feet, also one cell up from a partial floor (a dirt path or carpet in front of the door, whose own cell is not part of the corridor), and out of it onto a floor a step lower in the cell below | `walk` + `door` 10 per toggle |
| dig-through (`walk` + `act.dig`; Baritone `MovementTraverse`) | 4 cardinal, same level | `allowBreak` + `dig`; full-block floors; the 1 or 2 body cells ahead are breakable (rules below), the upper one with the falling stack over it (`includeFalling`) | `walk` + per cell (break ticks + `dig` 12) |
| ascend with breaks (`jump` + `act.dig`; Baritone `MovementAscend`) | 4 cardinal, one up | `allowBreak`; the start stands on a full block, the target's floor is a full block, the same-level cell is blocked; breaks the head room over the start (x, y + 2), the target's feet cell and the cell over it (the top one with the falling stack); refused whenever a gravity block sits 3 above the start, head room broken or not (Baritone's rule, kept even with `allowGravityAbove`) | `jump` 9 + per cell (break ticks + `dig`) |
| descend with breaks (`drop` + `act.dig`; Baritone `MovementDescend`) | 4 cardinal, one down | `allowBreak`; a known full floor two below, the three body cells of the lower column breakable (the top one with the falling stack); never into liquid (liquid cells and cells beside one are refused); into open ground (the two cells over the floor ahead free: a staircase down) only towards a goal below the node, into rock or under a lintel whenever the plain drop is blocked | `walk` + fall(1) 5 + `landing` 2 + per cell (break ticks + `dig`) |
| downward (`downward` + `act.dig`; Baritone `MovementDownward`) | straight down | `allowBreak` + `allowPlace` with `throwaway` blocks for the depth below the start + 4 (the pillar back up); only towards a goal below; the shaft rules of `mine/tunnel.ts` `shaftRule` (`moves.ts shaftBlocker`): a known full floor under the dug block, no liquid in it or its 4 side neighbours 1 to 2 below, no pointed dripstone in the 3 x 3 within 3 below, no gravity block over the head, never within 2 of the world floor; the dug block passes the break rules except the under-feet one (this is the one move that digs the floor) | fall(1) 5 + `digDown` 6 + break ticks + `dig` |
| pillar-up (Baritone `MovementPillar`) | straight up | `allowPlace` + `place` + a throwaway block in the inventory; full-block feet; head room above, or (`allowBreak`) the cell above the head breakable (`act.dig` then `act.place`; refused under a gravity block) | `jump` + `place` 10 (+ break ticks + `dig`) |
| sneak (`sneak`; ours: sneaking fits the body through smaller gaps) | 4 cardinal, same level | into, through and out of a cell the body only fits sneaking (`moves.ts sneakFits`): the feet cell passable over a full floor, the head cell blocked only by boxes whose underside is at least `sneakHeight` 1.49 above the feet (a top slab: 1.5; a top trapdoor: 1.81; a bottom slab or a carpet under a top slab: no); a standing body (1.8) is BLOCKED there, so these are sneak nodes: only sneak moves leave them (no jumps, drops, diagonals or digs); the follower holds sneak for the whole move; `moves.sneak` switches it off | `sneakWalk` 15.44 (`walk` / `sneakScale` 0.3; Baritone's SNEAK_ONE_BLOCK_COST is 15.385) |
| swim (into water) | 4 cardinal | a still-water surface cell (see "Movement variety") at the feet level or up to 3 below; the column above it free up to the head | `walk` + fall(n) + `swimEnter` 10 |
| swim | 8 neighbours on the surface | both side cells swim cells for a diagonal | `swim` 8.6 (x sqrt 2) |
| swimOut | 4 cardinal | a standable bank with feet from the water cell's level up to 1 above | `swimOut` 14 |
| climb | up / down a column; onto it from its foot, its side (no floor) or its top | ladder / vine cells (`grid.climb`), the cell above the body passable | `climbUp` / `climbDown` 5 per block; from the side `walk` + `climbEnter` 8, from the top `walk` + `climbDown` + `climbEnter` |
| climbOut | 4 cardinal off a climb node | a floor beside the column, feet from the node's level up to 1 above | `climbUp` x rise + `walk` + `climbExit` 8 |
| hatch down (`climb`) | 4 cardinal, then down | a trapdoor (any half, open or closed, any facing) in the walking layer or one below, a ladder / vine under it: onto the ladder below the hatch (see "Trapdoors") | `walk` + `climbDown` per block + `climbEnter` (+ `door` 10 when it is toggled) |
| hatch drop (`drop` / `swim`) | 4 cardinal, then down | the same hatch without a ladder under it: a floor within `maxDrop`, or water up to `HATCH_WATER_FALL` 16 below | as drop (`irreversibleDrop` over 1.25) / swim (fall + `swimEnter`) (+ `door`) |
| hatch up (`climb`) | straight up | from a climb node to a hatch over the column (closed: toggled from below; open: the climb continues past the panel), then `climbOut` | `climbUp` (+ `door`) |
| parkour | 4 cardinal | 1- or 2-block gap at the feet level, clear up to the head (+3), a floor at most 3 below or water at most 4 below, no lava / hazard / ladder in it; full-block landing at the same height or 1 lower that stops an overshoot; 2-block gaps need 2 standable cells behind the takeoff | g x `walk` + `parkourAir` 12 (1 lower: `parkourAirDown` 14) + `parkourRisk` 10 (+ `parkourRunUp` 12 for g = 2) |

The dive moves under water are in "Water".

Every move into node B also pays: B's floor `costFactor` (x 5 on leaves, soul sand, honey, slime, mud,
ice) on the base cost, and `underground` (6) when a roof block is anywhere above B's head. Lava and
hazards are never entered; water only by the swim moves, on its surface, and the dive moves under it ("Water").
Heuristic: `walk` x octile distance, plus for goals at a known height the levels to it (`columnH`, "Goals": admissible
within 4 levels, priced beyond them, so not admissible overall, as Baritone's GoalBlock is not). Path nodes carry
`cost` (the move's ticks, for the per-move timeout) and `act` (`dig` cells, `use` doors, `place` block).

**Scaffold walks** (decision 0051; no planner change). `BotSkills.scaffoldGoto` runs a goto with
`allowBreak` + `allowPlace` while a hook on the navigator's `dig` / `place` actions records every block the
walk places (`ScaffoldRecord`, skills/place/scaffold.ts) and counts dug + placed blocks; past the budget it
cancels the walk (`block_budget`). During such a walk the pillar places the throwaway kinds that come back
when dug (`BotSkills.scaffoldItems`: harvestable by the hotbar's tools or the hand, the fastest first). The
collect skill's `hard` option uses it for items the plain walk cannot reach and digs the recorded blocks
again afterwards (docs/dev/wood.md "Pickups that may dig and place"). The feller's pillar does not use the
planner: it places with the PlaceSkill directly (docs/dev/wood.md "Pillar-up").

### Surface preference

`NavGrid.skyTop(x, z)` is the highest `roof` block of a column (anything with a
box except leaves, and liquids), scanned down from the column's highest non-empty subchunk and cached
in a 16 x 16 array per chunk; a block update in the column resets it; an unloaded column is "unknown"
(no penalty, not cached). `underground` (default 6 ticks per node) and `irreversibleDrop` (default 30)
are `PathCosts` fields (`path.costs` in NavigatorOptions, or per `findPath`). A partial path's end
score adds the accumulated irreversible-drop penalty, so a segment never ends at the bottom of a pit
when a node on the rim is as close (the score is Baritone's, see "Partial-path end").

### Doorways

`crossing(x, y, z, axis)`: a door / gate cell is clear when no box of it (doors: the
lower half's state, also for the upper half) blocks the corridor x or z in [0.2, 0.8] a body walking
along that axis through the cell's centre sweeps; `toggle` when the toggled state would be clear (an
open gate has no box; a door panel swings to the perpendicular edge); else blocked. Only cardinal walks
enter or leave doorway nodes.

**Closed behind by the setting, for every walk (Track RF53).** A door or gate a walk opens is closed behind it when
`GotoOptions.closeDoors` is true. A caller that says nothing gets the navigator's own value, `Navigator.closeDoors()`,
which the session sets from the setting `closeDoors` (tasks/registry.ts, next to `ironDoors` and `digWay`). A floor or
ceiling trapdoor works the same way: `Navigator.closeTrapdoors()` follows the setting `closeTrapdoors`. The process
mover (`settingsMover`) no longer adds its own copy, so there is one source. Before, only walks through the process
mover had the setting: on a Realm check the crafter's walk to a cell for its crafting table (`sk.goto` on the bare
skills) opened a spruce door and left it open while `closeDoors` was on, and `!goto` closed the same door. About 180
`goto` calls in some 65 files passed no `closeDoors`. Among them are the crafter's, the farmer's, the miner's, the
builder's runner, the Nether trip's and the portal's, a chore's walks, the stash, the ender chest, the smelter, the
supply's boxes, the scanner, the fisher and the hunter. All of them close behind now when the setting is on. A caller's
own value still wins: a pen job asks for `true` whatever the setting says, and a pen's gate is closed by every walk
(skills/food/gate.ts). No caller passes `false`. The flee's legs, the fights and the dodges go through the process
mover and followed the setting before as well; the flee's home leg still asks for `true`. e2e `rf53-home` `door` (a
room with one closed spruce door, `closeDoors` on, `!craft iron_block 1` with no natural cell inside): before, the
crafter's walk went out by the door and left it open, as on the Realm; now it is closed behind. Unit
`test/unit/rf53.test.ts`.

### Trapdoors

Decision 0048; `grid.ts` `hatch` / `hatchLets` / `isPanel`, `astar.ts` `hatchDown` / `climbUpInto` / `hatchUse`. A
trapdoor in a floor or a ceiling, usually over a ladder shaft, is a vertical passage. `grid.hatch(x, y, z)` is
`CROSS_CLEAR` for an open trapdoor whose panel (one full-height box at most 0.25 thick) leaves the 0.6 body room beside
it and beside a ladder's box in the cells y - 1 .. y + 1 (free width >= 0.62), `CROSS_TOGGLE` for a closed one that
would leave that room open and is hand-usable (wooden), else blocked (iron, too tight, not a trapdoor). An open panel
is `passable` (an open trapdoor cell is free to the body except the panel; it is never a floor). Moves:

- down: from a standable node beside it, a hatch in the walking layer (the cell the feet enter) or in the floor
  layer one below (the ladder ending under it); a ladder / vine under the hatch gives a climb node on it, else
  the column is scanned down for water (a swim node, up to 16 blocks) or a floor within `maxDrop`;
- up: a climb whose next cell up holds a hatch (closed: `act.use` on it, then the climb goes on; open: the
  climb goes past the panel) and `climbOut` beside the column, the panel's side refused by `hatchLets`;
- a closed hatch costs `door` (10) and needs `allowOpen` (`useBlock`); `moves.trapdoor = false` switches the
  hatch moves off (the planner worker gets the flag with `moves`).

The navigator toggles before the move like a door (the use action re-checks `c.open` in the world model after
the click; failures time out and re-plan) and, with `closeTrapdoors` (setting, default true), closes the hatch
behind the body once it is in another column or its head is below the hatch (within reach 4.5; not after a
drop into water). A replan keeps the pending closes. The follower holds sneak on ladders (no slipping off at
the top), keeps the body 0.08 off a panel while climbing, and drops into the tight gap of a panel opposite the
ladder (0.63 for a 0.6 body: within 0.0125 of the middle) by aligning on the floor first with single-tick
forward pulses (BDS corrects a fractional move vector, measured), then walking straight in.

An open trapdoor at the feet's level beside a walk (a planter's rim, a panel against a raised bed) leaves the 0.6 body
0.0175 on each side in its cell (panels 0.1825 thick: direction 0 on the west side, 1 east, 2 north, 3 south, the
model's boxes; measured on BDS 1.26.60 by the body stopping 0.0175 off the cell's centre towards each panel). A walk
that comes into such a lane out of a turn drifts across it by more than that and grazes the panel on the model while
the server's body, a few thousandths off, does not: the graze ends the local sprint for a tick and nothing else. It must
not start a jump: the follower's bowl rule took the panel's cell for a bowl, and the body jumped without the sprint the
server still had (its sprint-jump boost): 0.76 behind the server at the top of the jump, the same correction on every
trip past a Realm's planter (`test/e2e/nav-planter-corner.test.ts` on bds-home, the corner rebuilt at its own
coordinates).

On BDS and Realms a click while sneaking with anything in the hand is not a use (the server tries the item and sends
the old state back), so `UseSkill` releases sneak from the look ticks to the tick after the click and presses it
again (the navigator leaves sneak to a running use / close). A close that fails is clicked once more, then left open
(`closeFailed` in the report): no goto failure, no retreat. A re-plan schedules the pending close after the last node
whose body is in the hatch cell (a re-plan while climbing through it, or from a node already out of it, once dropped
the close). The climb controller backs up to a column centre behind the body instead of turning round first. Pillars
need the cell 3 above the feet free (PlaceSkill's head room for the jump), so a 3-high room gets no pillar plan.

### Iron doors

Track DR1; `nav/redstone.ts`, `grid.ts` `redstoneCrossing` / `redstoneHatch`, `astar.ts` `doorway` / `hatchUse`, the
navigator's use and close actions. A hand does not open an iron door or an iron trapdoor (`interact/use.ts`
`handUsable`; `crossing` and `hatch` keep answering `CROSS_BLOCKED`). With the setting `ironDoors` (on by default;
`PathOptions.ironDoors`, needs `allowOpen`) a walk passes one the way a player does: with the opener the door has on
the walk's side.

What counts as the door's opener (the redstone the game uses only as far as needed; no wires are traced):

| Opener | Counts when | What the walk does |
|---|---|---|
| button (any `*_button`) | not pressed; its cell touches a door half (6 neighbours), or the block it is on (from `facing_direction`) touches one and carries power (a full cube that is no glass, ice, glowstone, sea lantern, leaves, slime, piston, observer ...); not past the door's plane along the walk; the eye of the body in front within 4.5 of it (to the closest point; 6.7 to its corner) | presses it from the node in front, waits for the door's own update, walks through at once |
| lever | the same, off (one already on with the door shut drives something else) | flips it on, walks through, flips it back from the first node out of the door's cells when it is in reach there |
| pressure plate (any `*_pressure_plate`) | in the feet cell of the node in front of the door (a body on a full floor there) and touching a door half, no signal; with a signal when that node is where the body stands now (the plan's start: the signal is the body's own) | steps on it (no click), waits on it for the door, walks through |

The usual builds are covered: a button or a lever on the wall beside the door at either half's height, on the block
above it, on the floor next to it, a plate in front of it on each side. A plate under the body is pressed by the body
itself: a server sends the plate's update a tick or more before the door's, and a plan made between the two (any block
change near the path plans again) found the door a wall and no way, the body standing on the plate (Track DR2). A door
with an opener only on the far side is a wall from here (the plate inside is the way back out), and a goto says so at
once (Track DR2, "A door that opens from the far side" below). Nothing that does not touch the door in the way is ever pressed
or flipped, and no tripwire, target block, daylight sensor or observer. The click goes out with the view as it is
(`useBlock(p, { look: false })`: the server checks no view, docs/interaction.md "What BDS 1.26.60 checks"), so the body
keeps facing the door: with the 2-tick look at a button beside the door's upper half the follower started forward while
still turned 60 degrees away and the body caught the wall's corner for 6 ticks (BDS, below). A click needs no line of
sight either: a lever beside a hatch is flipped from the ladder under it.

The planner: a door cell that `crossing` blocks and `redstoneCrossing` passes (an iron door, out of the way once open)
is a doorway when `findOpener` finds an opener for the node the walk enters it from; the move's `use` entry is the
door's lower half with the opener on it (`RedstoneUse.by`), priced like a door (`door`, 10). Plates come first (no
click), then buttons, then levers (a button and a plate put the door back by themselves), the nearest of a kind. A
button's or a plate's door shuts by itself, so no move out of the doorway it opened may stop for an action first: a
second door right behind it that needs a use is no way (an airlock of two buttoned iron doors is a wall; with a lever
on the first one the walk stands in that doorway, which stays open, and opens the second). An iron trapdoor (a hatch)
takes a lever only: a button's pulse (1 s stone, 1.5 s wooden) or a plate's is shorter than a climb or a slide through
the hatch cell (a ladder: 0.2 blocks a tick up, 0.15 down, about 3 blocks to pass); the lever must be on the walk's side
of the hatch's plane (up: at its level or below, down: at its level or above).

The navigator: the use action presses or flips the opener (a plate: none, the body stands on it), then waits up to 40
ticks for the door's own block update (as for a wooden door). A button already pressed by someone a moment ago is a
press. The door, its upper half and the opener are the action's own cells: their updates re-plan nothing. A door that
stays shut (the opener drives something else) is a wall for the rest of the walk: `goto: iron_door (x, y, z) stayed
shut after the lever (x, y, z): a wall for the rest of this walk`, the action fails and the walk re-plans without it
(`noAction`, the blacklist as for a door); a lever it flipped for that door is flipped back first. A button's or a
plate's door: the leg runs on through the doorway at once (the action ends on the tick the door is open). A lever: the
flip back is a close of the door (`want` closed, the lever clicked) scheduled on the first node out of the door's cells
(a hatch: as `scheduleHatchClose`), whatever `closeDoors` / `closeTrapdoors` say; it survives a re-plan (the levers the
goto flipped that are still on are scheduled again on the new path); only a lever this walk flipped on is ever flipped
back. A lever out of reach from there, a flip back that fails twice, a swim node there or a walk that ends first leave
it on with one line: `goto: lever (x, y, z) left on (out of reach from the far side)`.

Measured on bds-act (BDS 1.26.60, e2e `act-irondoor`, the bot 4 blocks in front of the door, ticks as the bot sees
them): a stone button, door open 20 ticks, the body clear of the door's cells 10 ticks after it opened, 10 before it
shut; a wooden button, open 28, clear after 10, 18 before it shut; a lever flipped on and back (door open 20 ticks); the
plates in and out, no click; a button inside only: `unreachable`, no click; an iron trapdoor over a ladder with its
lever, down 134 ticks and up 123, the lever back off both times; 0 corrections in every case. On a server further away
the margin shrinks by the round trip (the press reaches it half a trip after the bot sends it, the body's moves another
half): a 10-tick margin covers 500 ms. A pulse that ends with the body in the doorway shuts the door on it (no damage;
the walk is corrected or held, then re-plans).

#### A door that opens from the far side

Track DR2; `nav/reach.ts` `ironDoorPocket`, the navigator's `doorEnd`. A goto whose goal lies in a room shut by iron
doors, none of which it can open from where it is, used to pay the whole ladder of searches before it answered: on the
Realm 29 to 54 s, plans of up to 8 s and 700 000 nodes, and then `stopped short ... the rest needs a built block broken`.
Now, when a plan finds no whole way (`none`, or a partial way while the goal is within 32 blocks), a flood from the
goal's cells (`goalSealed`'s flood, under the goto's break rules; a goto that does not dig breaks natural terrain only,
by the dig way) treats each closed iron door as a wall. When it holds the start nowhere, touches nothing unloaded, stays
within 20 000 cells and meets iron doors, and no door it met has a button, lever or plate a body in front of it on the
outside could use (`findOpener`, as the planner asks it), no plan of any level gets in: the goto ends with the cause
`door` and its words, at once, no "why" search. The same flood from the start answers for a body shut in a room whose
openers are all outside. A digging goto that may break the door, a door open, a wall of natural terrain or an opener on
the walk's side: no claim, the ladder runs as before.

`!goto` says `goto: the iron door at x y z opens only from the other side` (an opener on the far side), or `goto: the
iron door at x y z has no button, lever or plate on this side` (none near it at all). Measured on bds-act (BDS 1.26.60,
e2e `act-irondoor-far`, a roofed stone brick room 7 x 3 x 5): a button only inside, the `!goto` from 5 blocks outside
answered in 0.30 s after one plan; shut in with the button outside, 0.07 s (the code before: 4.3 s and 2.6 s, each
`stopped short` with `the rest needs a built block broken`).

### The moves that dig

`nav/baritone/moves.ts`, Baritone's movements (LGPL-3.0). Every move above with `act.dig` lists its cells in break
order (the start's head room first, then each column top first); the follower digs them all before the body moves
(nav/actions.ts "the break order"), the Digger's tool choice as always. `PathOptions.allowGravityAbove`
(`Navigator.allowGravityAbove`, `path.allowGravityAbove`; forwarded to the worker) switches the gravity rule to
Baritone's: a stack over a dug cell is paid for (`includeFalling`) and dug again when it lands (the navigator waits
`DIG_SETTLE_TICKS` 12 after such a dig and once more before the body walks in). `PathOptions.throwaway` (the hotbar's
throwaway count, from the inventory) bounds the dig-down depth. `PathOptions.moves.digAscend` / `digDescend` /
`digDownward` turn the three moves off (dig-through stays with `allowBreak`).

The goal-below gate: digging down into open ground is planned only from nodes above the goal's lowest point (`block` /
`near` / `getToBlock` y, `yLevel`, the members of an `any`; never for `xz`, `surface` or `runAway`, which have no
height): without that gate A* digs the whole area under the search layer by layer, because every open floor ahead is
one cheap dig away (9 211 expansions for a goal inside a dirt block in the 48 x 48 test world, 4 405 with it).

Baritone's movements against ours (`movements/*.java`; the rule set's own table is in "Rules"):

| Movement | Baritone | Ours before the port | Kept, and why |
|---|---|---|---|
| `MovementTraverse` | break `to.above()` (falling stack counted) and `to`; walk cost x sprint multiplier when nothing is broken; x 5 when standing on a ladder; a bridge branch that places the missing floor (side place, else a sneak back-place) | `digThrough`: the same two cells, full-block floors, the same rule set | Baritone's break set and cost shape over our ticks; no bridge branch (pillar-up is our only placing move: a bridge needs the sneak back-place the follower has no input for); the ladder x 5 never arises (a climb node is not a dig start) |
| `MovementAscend` | break `dest`, `src.above(2)`, `dest.above()` (falling stack); refuse a FallingBlock at `src.above(3)` ("it would fall on us"); never from a bottom slab onto a full block; onto a bottom slab is a walk; `jumpPenalty` | the plain jump only (head room required) | Baritone's break set and the falling-block refusal (kept even with `allowGravityAbove`); the start and the target stand on full blocks (our measured slab / stairs walks, decision 0022, are the partial-floor rules); `jumpPenalty` is 0 in Baritone and not ported |
| `MovementDescend` | break `end.above(2)` (falling stack), `end.above()`, `end`; `canWalkOn` two below, else `dynamicFallCost` (falls of 3+ with breaks, into water, with a water bucket; never onto a bottom slab); refuse when breaking in front and a FallingBlock is over the column | the plain drop only | the one-block descend with Baritone's break set; our drop rules for everything longer (`MovementFall` not ported: no bucket, the irreversible-drop penalty as before); never into liquid (the rule set refuses liquid cells and cells beside one: stricter than Baritone's "fall into water") |
| `MovementDiagonal` | breaks nothing: edges round one blocked corner (cost x (sqrt 2 - 0.001)), refuses two; ascending / descending diagonals (`allowDiagonalAscend` / `Descend`) | both side cells standable at the same height | ours: the footprint line check (0.62 wide) would collide with a blocked corner, and the cardinal pair plus dig-through covers the route; no diagonal dig move |
| `MovementDownward` | `canWalkOn` two below; `FALL_N_BLOCKS_COST[1]` + the mining ticks; `allowDownward` setting | none (the miner's shaft only, `mine/tunnel.ts`) | ours (rule 6): the shaft rules (`shaftBlocker`), `allowPlace` with the throwaway blocks for the depth + 4, only towards a goal below; cost fall(1) + `digDown` + the mining ticks; `moves.digDownward` is the switch |
| `MovementPillar` | break `start.above(2)` (falling stack) with the FallingBlock-above refusal; never from a bottom slab onto a non-ladder, never a fence gate, ladders climbed instead, water columns swum; +0.1 on air | the plain pillar only (head room required) | Baritone's head-room break and refusal; full-block floors (the follower's PlaceSkill); doors and gates refused by the rule set; no ladder / water branches (climb nodes are the movement variety's) |
| `MovementFall` | the break column over the landing, the water bucket, sneak on magma | the drop rules (3 blocks, free column); long drops with a damage budget or a water-bucket clutch | ours, not ported: the long falls are our own code (measured Bedrock damage, the waterloggable table; "Long falls", decision 0049); no break column, no magma sneak |
| (no Baritone movement) sneak-through | a Java body does not fit under 1.5 blocks either; Baritone sneaks only on magma and for back-placing | a cell with a top slab at head height was BLOCKED | ours (the owner's request): the `sneak` move above. Not taken: a descend into such a gap (a sneaking body stops at an edge, physics.ts `backOffFromEdge`; a standing body that falls in lands on the ceiling block), sneaking under a ceiling while digging (digs start from standing nodes only) |

So, not taken from Baritone: `MovementDiagonal`'s corner edging (ours refuses any solid corner because the footprint
line check would collide), `MovementTraverse`'s bridge branch (placing the floor ahead), `MovementDescend`'s
`dynamicFallCost` (longer falls with breaks, falls into water, the water bucket) and `MovementFall`'s break column (the
long falls and the clutch are our own code, see "Long falls"), `MovementPillar` on ladders and in water columns.

### Breaking rules

`breakBlocker` = `nav/baritone/helper.ts` `avoidBreaking` (the table in "Rules" below): no unknown, air, liquid or
unbreakable blocks; never a block next to water or lava (6 neighbours); never one with a gravity block on top (or an
unsupported one beside it); never the floor under the start or the target (only the dig-down move digs the block under
the feet, under the shaft rules); never containers, beds, spawners, lecterns, hoppers, furnaces and the like
(`TerrainClass.protect`), built blocks, doors and gates, or names in `protectedBlocks`; never ice (it becomes water)
or infested blocks; never a cell a dig already failed on during this goto. Break ticks come from the break-time table
with the best hotbar tool (`breakTicksWith`: `chooseTool`, docs/digging.md), or an empty hand without an inventory.

Every dug block costs `digPenalty` ticks (setting, 60) on top of its break time, so a route walks around anything it
can. Nothing is broken within `protectRadius` (48) of home (`BreakRules.protectedArea`, `protected_area`), and built
blocks (`isBuiltBlock`: planks, bricks, stairs, slabs, glass, doors, wool, concrete, tables, ...) are `protect` like
containers everywhere. Ores never are (`copper_ore` and `quartz_ore` once matched the `copper_` / `quartz_` prefixes,
and every copper ore was skipped as `protected`). The miner's approach and sight-line digs and the farmer follow the
same rules (`nav.breakRules()`). Nothing is placed there either: the pillar (plain and break-then-pillar, `astar.ts`
`inArea`, the worker alike) is refused inside `protectedArea`, for every goto with `allowPlace` (`!top`, `returnUp`,
the mine composite); a miner's shaft is outside the area by construction, but a natural pit 2+ deep inside the base is
not pillared out of.

### Search limits

In-thread: a main plan 20 000 nodes / 40 ms of search time, a plan-ahead 20 000 / 100 ms
(`segmentNodes`, `mainMs`, `segmentMs`; `path.maxNodes` / `path.maxMs` override both); a search runs at
most `sliceMs` (8) per tick. The planner worker has bigger budgets ("Compute"). `status`: `found`, `partial` (limit
hit, or the search touched unloaded world; `unknown` / `limited` say which), `none` (exhaustive and fully known:
unreachable).

## Rules

The Baritone port (decision 0043). Baritone's `MovementHelper.java` (the static rules
every movement asks: can I stand here, walk through this, break this, place here, what does breaking
cost) is ported to `nav/baritone/helper.ts` over our `TerrainClass` (shapes from the registry data,
decision 0024) and the block registry's hardness / tool table (`skills/dig`). Before, the rules lived in
three places with gaps between them: `terrain/classify.ts` (the stand / passable classes), `nav/actions.ts`
`breakBlocker` and `mine/tunnel.ts` (the cell checks of the tunnels). Now `NavGrid` (`passable`, `stand`,
`swim`, `crossing`), the planner worker's mirror grid (the same `NavGrid` class over `worker-grid.ts`),
`breakBlocker` (the planner's dig-through and the follower's dig actions, the miner, the farmer, branch
mining), the miner's `TunnelCell` (`tunnel.ts` `tunnelCell` / `wire.ts`) and the Digger's tool choice
(`bestTool`) call the helper, so a rule changes in one place and the worker needs no mirror of its own.
Everything is pure; the per-cell rule functions allocate nothing (`ruleCell` and `cellReaderOf`, off the hot
path, return one small object); a `CellReader` (`NavGrid`, or `cellReaderOf(source)` over any
`TerrainSource`) answers the neighbour lookups. The rules the owner set stay by name: `digPenalty`,
`protectRadius` (`BreakRules.protectedArea`), `isBuiltBlock`, the break rules, the shaft rules of
`mine/tunnel.ts` `shaftRule`. Baritone's settings are fixed constants here (`WALK_ON_MAGMA` false,
`WALK_ON_BOTTOM_SLAB` true, `ASSUME_WALK_ON_WATER` false).

Where Baritone and our measured BDS rules disagree, the safer rule is kept (the "Kept" column):

| Rule | Baritone (`MovementHelper`) | Ours before the port | Kept, and why |
|---|---|---|---|
| `canWalkThrough` (may the body occupy a cell) | YES: air, plants, open and closed wooden doors and gates (iron doors NO), a carpet or a snow layer under 3 layers over a floor, a still water source with nothing flowing and no liquid above; NO: fire, cobweb, end portal, berry bushes, powder snow, dripstone, cocoa, skulls, amethyst, azalea, slabs, trapdoors, honey, end rods, lava, flowing water, cauldrons | no collision box (a ladder's thin box aside), no liquid, no hazard, no scaffolding | ours, as a ternary: a still water source is MAYBE and only the swim moves enter it (`NavGrid.swim`: no flow-push model); doors and gates are not "walked through" but planned per axis (`crossing`, `standThrough`; a closed iron door or trapdoor in the way is CROSS_BLOCKED since the port, it cannot be opened by hand: `interact/use.ts handUsable`; with `ironDoors` the planner passes one with its own opener, "Iron doors"); carpets and snow layers from 2 layers are floors in their own cell (measured, decision 0022) rather than passable; every hazard without a box (fire, berry bush, powder snow, wither rose) is NO |
| `canWalkOn` (a floor) | normal cubes except magma (setting), bubble columns and honey; azalea; ladders and vines; farmland, dirt paths, soul sand; chests; glass; stairs; slabs (bottom per setting, default on); water MAYBE (`assumeWalkOnWater`), lava MAYBE (`assumeWalkOnLava`) | the shape: a box top covering the cell's centre, at most 1 high, not a hazard | ours. Honey stays a floor with the slow penalty (x5) although Baritone refuses it: a bot standing on a honey floor must find its start node (see "Known gaps"; the physics does not model the stickiness). Magma stays no floor (= Baritone's default; `canWalkOn(c, { allowMagma })` is there for a sneaking follower). Known Bedrock differences: glass panes and iron bars are floors by shape (the body stands on the 1-high post; Baritone says NO), mud is a floor (Bedrock's 14/16 box; Baritone's normal-cube test says NO), ladders are never floors (climb nodes, "Movement variety"), water never (swim moves), lava never |
| `fullFloor` (the floor of the node above) | (the movements test `canWalkOn` of the block below) | `below.floor && below.top === 1` | ours: a node's floor in the cell below needs a top of exactly 1; partial tops (soul sand 0.875, farmland 0.9375, slabs 0.5) are nodes in their own cell |
| `avoidWalkingInto` | any fluid, magma (setting), cactus, berry bushes, fire, end portal, cobweb, bubble column | `TerrainClass.danger`: fire, soul fire, magma, cactus, lit campfires, berry bushes, wither rose, cobweb, powder snow, pointed dripstone, end portal, nether portal, end gateway, lava cauldron; plus liquids | ours (a superset: wither roses, powder snow, dripstone, portals, lit campfires) |
| `avoidBreaking`: liquids | a liquid above; a liquid source beside; a flowing liquid beside unless it falls on; a block over a liquid is fine | water or lava in any of the 6 neighbours (`next_to_liquid`) | ours (stricter: a flow would reach the body; the owner's rule) |
| `avoidBreaking`: gravity blocks | a falling block above is fine (its break time is counted, `includeFalling`); an unsupported falling block beside is refused (`avoidUpdatingFallingBlocks`) | a gravity block above refused (`gravity_above`) | ours for above (the owner's rule) plus Baritone's beside rule (`gravity_beside`: the block would fall when updated). `BreakRules.allowGravityAbove` (off everywhere) switches to Baritone's way for a move kind that wants it (the moves that dig) |
| `avoidBreaking`: ice | ice refused (becomes water) | not a rule | Baritone's (`ice`: ice and frosted ice; packed and blue ice do not melt). Bedrock: broken ice over a solid block becomes water too |
| `avoidBreaking`: infested blocks | refused | not a rule | Baritone's (`infested`: `infested_*`) |
| `avoidBreaking`: unbreakable | `ToolSet` returns a negative speed: COST_INF | the break time was Infinity | the rule names it (`unbreakable`: registry hardness -1) |
| `avoidBreaking`: ours | `blocksToDisallowBreaking` (empty), `isPossiblyProtected` (a TODO) | unknown runtime ids, containers / beds / spawners, built blocks (`isBuiltBlock`), doors and gates (`openable`), `protectedBlocks`, `protectedArea` (`protectRadius`), the floor under the feet (`under_feet`) | ours, all of them |
| `getMiningDurationTicks` | 0 when `canWalkThrough`; `1 / strVsBlock` (Java hardness formula) + `blockBreakAdditionalPenalty` (2) x `breakCostMultiplierAt`; `avoidBreakingMultiplier` 0.1 on the speed of crafting tables, furnaces, chests; `includeFalling` adds the stack above, recursively | `breakTicks` (our measured BDS table with the best hotbar tool) + `PathCosts.dig` (`digPenalty` 60, `DEFAULT_COSTS.dig` 12 without the setting), composed inline in `astar.ts` `digThrough` | ours: 0 for a cell with no box, no liquid and no hazard (`digThrough`'s free rule: a hazard without a box such as fire or a berry bush is Infinity, a ladder's box is a built block and Infinity too), the measured table and `digPenalty` otherwise; Infinity for every refused case; no soft multiplier (containers and built blocks are refused outright). The falling recursion is kept behind `allowGravityAbove`. A unit test checks the planner's dig node pays exactly the helper's sum and that fire and ladder cells are refused by both |
| `ToolSet.getBestSlot` / `getStrVsBlock` | the fastest hotbar slot, ties by material cost, silk touch preference, `itemSaver` | `chooseTool` (fewest ticks, then one that harvests, then no tool worn, then the selected slot); worn tools skipped by the Digger | ours (`bestTool`, `breakTicksWith`): the Digger, the navigator and the worker call the same function |
| `isReplaceable` (a place target) | air, a one-layer snow layer, large fern / tall grass, `canBeReplaced` | not a rule (pillar-up placed into air only) | Baritone's over Bedrock's replaceable set (air, liquids, fire, grass, ferns, dead bush, seagrass, vines, roots, sprouts, lichen, sculk vein, structure void, light) |
| `canPlaceAgainst` | a normal cube (not bamboo, moving pistons, scaffolding, shulker boxes, dripstone, amethyst) or glass | not a rule | Baritone's over our `fullCube`; unknown blocks never |
| `mustBeSolidToWalkOn` | false for climbables; waterlogged slabs / stairs / trapdoors / scaffolding / leaves by half | not a rule | Baritone's for climbers; the waterlogged cases need layer 1, which the world model does not read (docs/world-model.md): a waterlogged slab answers like a dry one |
| `isBottomSlab` (no ascend from a bottom slab onto a full block) | by state | our stairs / slab walks are measured (decision 0022: a rise within a step is a walk) | the ascend with breaks starts on a full block (the body's cells are y, y + 1) and lands on one, so the slab case never arises; the planner's own rule stays measured |
| `MovementDownward` / `MovementFall` | dig straight down, fall into water | `shaftRule` (a known solid floor below, no liquid in the column or 1 to 2 below, no dripstone within 3, no gravity block over the top, never within 2 of the world floor) | ours (rule 6): the `downward` move applies them through `moves.ts shaftBlocker`, plus `allowPlace` with the throwaway blocks for the way back; `MovementFall` is not ported |

The moves that dig (`nav/baritone/moves.ts`; Baritone's movements against ours are in "The moves that dig"): body cells
are tested with `canWalkThroughClass(c) === YES` (the planner's `passable`); `BreakRules.allowGravityAbove` is
forwarded through `PathOptions` and `WorkerPlanOptions` (the worker unit test compares 20 dig-heavy plans).

Unit tests: `test/unit/skills/nav-baritone-helper.test.ts` (one test per rule, the planner's dig cost against
the helper, the grid's stand rules against the helper), the worker test's rule strip (`nav-worker.test.ts`:
magma, soul sand, berry bushes, powder snow, honey, ice over water, gravel over stone, carpet, snow layers, a
wither rose, farmland, iron doors, infested stone, slabs, a fence, a pane, sand: the mirror answers like the
main grid for every helper function). e2e: `test/e2e/nav-rules.test.ts` on bds-bari (udp/19206, `BARI_BDS_*`;
the nav-* regression suites run there with `MOVE_BDS_PORT=19206 MOVE_BDS_CONTAINER=bds-bari`): a magma strip
walked around, a berry bush line walked around, an ice barrier over lava never dug, a gravel-topped barrier
not dug (and dug once the gravel is gone, the plan's cost carrying the dig ticks), a soul sand floor walked,
slabs and a stairs step walked without a jump.

## Stairs and partial blocks

Decision 0022. Measured on bds-move (BDS 1.26.60.6; `test/e2e/nav-stairs.test.ts`, block states placed with the
console `setblock` / `fill`, feet heights from `truth:pos`):

| Block (1.26.60 states) | Feet on it | Planner |
|---|---|---|
| stairs `{minecraft:corner, upside_down_bit, weirdo_direction}` | low half +0.5, high half +1 (the body at the centre overlaps the high half: +1) | node = the cell above (feet +1); low half facing the mover: `walk` up and down; high half or side first: jump up, drop down |
| upside-down stairs | +1 everywhere | a full-height floor (jump), the 0.5 overhang below |
| bottom slab `smooth_stone_slab` | +0.5 | walk on and off |
| carpet | +0.0625 | walk |
| farmland, dirt path (`grass_path`) | +0.9375 (block below the feet cell) | walk on and off (a step down into the cell below is a walk, not a drop) |
| snow layer `height` 0 (1 layer) | +0 (no collision) | free cell |
| snow layer `height` n >= 1 (n + 1 layers) | +n / 8 (1: 0.125, 3: 0.375) | floor; walk |

- **`weirdo_direction`**: 0 = high half east (+x), 1 = west, 2 = south (+z), 3 = north; a body walks
  towards the high half to climb (`STAIRS_UP`). Same as minecraft-data's shapes.
- **1.26.60 runtime ids.** BDS 1.26.60 sends every stairs block with the new state `minecraft:corner`
  (none, inner_left, inner_right, outer_left, outer_right). The hashed runtime id includes it, so the
  world registry (1.26.30 data) reports `unknown` for all stairs, which the planner treated as
  1.5-high obstacles and the physics as a 1.5-high box (that was the "does not walk up stairs" report).
  `resolveNewerState` hashes every 1.26.30 stairs state with each corner value and `classify` maps a
  matching unknown runtime id to the stairs block (oak_stairs `weirdo_direction` 0..3, corner none:
  -122484237, -61009414, 465409, 61940232). Other code reading `world.blockAt` still sees `unknown`.
- **Corners** are set by the server from the neighbours (a `setblock` with a corner value is replaced
  at once; removing the neighbour resets it to none). Names as in Java: outer when the block behind
  the high half is a stairs block facing sideways, inner when the block in front of the low half is;
  left = counter-clockwise of the facing (weirdo 0 with a north-facing stairs block east of it:
  outer_left). Shapes: Java StairBlock's quarters (outer: one high quarter, inner: three).
- **Rule** (`PathSearch.stepsUp` / `stepsDown`, from the boxes, `halfTop`): a rise of more than a
  step into a node is a walk when the floor block's half facing the mover is within 0.5625 of the
  feet and the floor's top within 0.5625 of that half; a fall is a walk when the start's floor half
  towards the move is within 0.5625 of both feet heights. So straight stairs from the low side,
  outer corners from a low edge; never full blocks, slabs on blocks, upside-down stairs, inner
  corners, or stairs met from the high half / the side. Head room: as a jump (the start column must be
  free up to the target's head, the body at the low half's height still overlaps it).
- **Feet on a stairs cell.** A body on the low half (feet +0.5) is in the stairs block's own cell;
  `locateNode` returns the node above (feet +1, within its 0.6 tolerance), the follower's "in node"
  and "arrived" tests use the same 0.6. A `block` goal in a stairs cell (a position saved on the low
  half) is planned as the node above it.

On bds-move a 6-step oak staircase was walked up in 4.60 ticks a step with 0 jumps, against 9.00 a step with a jump
on full blocks (decision 0009 "Measured").

## Long falls

Decision 0049. A bot on top of a mountain declared its goal unreachable, although it could fall and survive, or
clutch with a water bucket. The drop move stops at `maxDrop` (3 blocks, no damage); with a fall policy
(`PathOptions.falls`, read live before every plan: `Navigator.fallPolicy`, wired by `BotSkills` to its `FallGuard`,
docs/movement.md "Falls and the water bucket clutch") a cardinal neighbour whose column is free from the feet down
past `maxDrop` is scanned on down to `maxScan` (48) blocks (`skills/fall/plan.ts longDrops`, called by `astar.ts`
after the plain drop scan; the worker runs the same code, the policy is a plain object in `WorkerPlanOptions.falls`).
On the first floor below it takes the cheapest of:

| Way | When | Cost on top of the drop's ticks (`walk` + fall(n) + `landing`) and `irreversibleDrop` 30 |
|---|---|---|
| harmless | the landing does no damage (hay from up to 12 blocks, honey up to 6) | 0 |
| damage | the damage (measured model, armour enchantments) within `hpBudget` = health + absorption - `fallMargin` (8) | damage x `hpCost` 40 (a 12-block fall, 8 HP: 320 ticks, about 90 blocks of walking) |
| clutch | a damage drop within the budget that the FallGuard will clutch (`policy.ts clutchHelps`: more than half the budget; `falls.clutch`: a water bucket in the hotbar, the `clutch` setting, not in the Nether; the landing block takes a clutch: a full block that takes no water with air above, or a bottom slab, `waterlog.ts clutchTarget`; the fall at most `clutchMaxDrop` 40; outside `noWater`, home's `protectRadius`). A bucket never makes a drop beyond the budget plannable: a clutch only saves HP, never a life (it can fail) | `clutchCost` 40 + a quarter of the HP cost (the risk it fails); a tie goes to the damage drop |

Never onto slime or a bed (the body bounces), never into water (the follower's swim move holds forward
through the fall; the FallGuard handles a fall into water anyway), never with `maxDrop` below 3 (the End).
The policy is off (`hpBudget` 0, no clutch) while the health is unknown, the bot burns, or a hostile is
within 16 blocks (`blocked`); harmless landings stay allowed. Those three pass by themselves within seconds, and
the policy says what the budget is once they have (`afterBlock`): a goto whose only way is such a fall
holds for it instead of ending unreachable ("A fall closed for a moment", under Reachability). With the setting
`hostileFallHp` (0, off) a hostile near caps the budget instead of closing it. A long drop is a `drop` node; the
follower walks it like any drop (creep off the edge, let go of forward in the air), and the FallGuard clutches it by
its own rule (the planned clutch drop is that reactive clutch). Every tick the body still stands before a
long drop the navigator asks the live policy again (`Navigator.dropCheck` = `FallGuard.acceptsDrop`, the
same scan): health dropped, a hostile came, the bucket left the hotbar, the landing changed: the body stops
and re-plans, and that landing stays out of the plans for 200 ticks (`FallPolicy.refused`). Until a damaging
landing's health packet arrives (or for 40 ticks), its predicted damage counts against the budget (two chained drops
on a laggy server). While the water is picked up the follower holds still (`Navigator.pauseFollow`), and re-plans
wait until the flow has receded (`Navigator.holdPlans`, 16 ticks after the pickup). A ladder or vine in the
column ends the scan (no fall: the climb moves).

A goto that ends `unreachable` gets a `note` when a long fall would have reached the goal
(`fall/explain.ts`: one more plan with the budget lifted, in-thread but capped at 25 ms / 15 000 nodes, and not when
the blacklist refused the goal): `the way down is a 12-block drop (8 HP), refused:
it would leave 4 HP, the margin is 8` (or `refused: on fire`, `a hostile 10 blocks away`, `health
unknown`, `long falls are off (!set longFalls on)`). `!goto` prints it in parentheses.

### A fall that saves a walk round

Decision [0070](../decisions/0070-water-travel.md) addendum "a fall that saves a walk round". A goto plans in levels
("The dig way"): level 0 takes harmless landings only (`nav/digway.ts harmlessFalls`), and a fall that hurts is planned
only at level 2, after the plain walk and the dig way found no way. So a goto with any walk round a drop walks it,
however long: off a ledge 5 high (2 HP unarmoured) at 19.8 health with no hostile anywhere, the walk went 80 blocks
round. The hostile rule ("A fall closed for a moment") was not the cause: the fall was never asked.

The setting `detourFallHp` (2 since Track F24; 0 is the rule before) lets level 0 take a fall that costs up to that many HP
(`FallPolicy.walkHp`, `fall/policy.ts`): within the policy's budget (health + absorption - `fallMargin`), within the
`hostileFallHp` cap while a hostile is near, and none while the policy is closed (a hostile within 16 with
`hostileFallHp` 0, burning, health unknown). The planner prices each HP as for every long fall (`FALL_HP_COST`, 40
ticks a HP; 400 on the dig way's level), so the drop is taken only when it saves that much walk. Never a clutch at level 0. Measured on a flat test server
(`nav-hostile-fall.test.ts` `free` and `detour`): off a tower 5 high with a 46-block way round, 12.1 s walked at 0
against 4.0 s and 2 HP at 2. It shipped off until a Realm run (it makes the bot take damage on purpose). On the Realm
(full netherite, a tower 5 high with a 49-block way round, 3 runs a value): 10.9 to 11.6 s round at 0, 1.6 to 1.7 s and
0.4 HP a fall at 2, the same with a hostile shut in 13 blocks out (`hostileFallHp` 2); 9 of 9 falls, no water landing,
no death. So 2 is the default (decision 0070 addendum, Track F24); the e2e's `detour` case runs on the default.

### A walk that takes no fall that hurts

Decision 0079 addendum (Track M12). A goto with `GotoOptions.hurtFalls: false` plans with the fall rules closed, as a
hostile within 16 closes them with `hostileFallHp` 0 (`fall/policy.ts noHurtFalls`): no budget, no clutch, no fall to
save a walk round (`walkHp`), whatever the health. Harmless landings (3 blocks, hay, honey) stay. It does not climb to
the level that takes the falls that hurt (`nextLevel`), never holds for a fall to open ("A fall closed for a moment":
a hold stands the body still) and logs no "why a walk took no fall" line; with no other way it ends `unreachable`.
It is not a second fall rule: the same policy, closed for the whole walk.

Who asks for it: the flight on foot from mobs (`PveRules.fleeNoFall`, docs/dev/pve.md "The flight on foot"). Why: the
rules close the falls only while a hostile is within 16, and a flight runs out past 16 by design; from there the walk
had the health above `fallMargin` to spend, and on built ground round a skeleton the run took drops of 4 to 8 (1 to 5
health) in 7 of 21 runs. Guard tests: `test/unit/skills/m12-edges.test.ts` (a 5-block strip with stairs at its far
end: walked round by the stairs; without stairs: `unreachable`, no drop, no hold).

### Why a walk took no fall

A goto whose found way is a walk round says why once (`Navigator.noteFallDetour`, `fall/explain.ts fallDetourLine`):
when the goal's feet are more than 3 below the start's, the way has no drop deeper than 3, and it is at least twice the
straight distance and 16 blocks longer than it. The log line: `goto: a way of 78 blocks to a goal 7 away and 5 down,
with no fall that hurts: <why>`, the why one of `a hostile N blocks away` (or burning, health, as the policy's block
says), `long falls are off (longFalls)`, `a fall that hurts is planned only where no other way is found (detourFallHp
0)`, `no fall within N HP shortens it`. Once a goto (its first full plan that is such a way; never an interim plan).

Settings: `longFalls` (on), `fallMargin` (8 HP), `clutch` (on), `clutchMaxDrop` (40 blocks), `hostileFallHp` (0),
`detourFallHp` (2).
Measured (`test/e2e/fall-long.test.ts` on bds-gaunt, the planner's cost of the scan): decision 0049 "Measured: long drops in the planner".

## Movement variety

Decision record: [../decisions/0032-movement-variety.md](../decisions/0032-movement-variety.md). Swimming,
ladders and vines, parkour gaps and edge sneaking, each a planner move with a tick cost measured on
bds-move (BDS 1.26.60.6) and the follower inputs that execute it; the physics rules
behind them were measured on a strict server (`server-authoritative-movement-strict=true`,
`player-position-acceptance-threshold=0.001`, a private copy of bds-move: every tick the model got
wrong comes back as a correction with the server's position) until scripted inputs gave 0 errors.
To set one up again: copy `docker/data/move` without `worlds/` and `server.properties`, `docker run` the
same image and environment as compose.move.yml on another port (the probes used `bds-movex`, udp 19147),
append those two lines to the generated server.properties, deploy the truth pack with `--restart`, and
point a suite at it with `MOVE_BDS_PORT` / `MOVE_BDS_CONTAINER` (`NAV_TRACE=1` prints the per-tick state
of a goto that got corrections in nav-swim / nav-ladder). Expect corrections with error 0 there (strict
mode also corrects other fields); only the error matters.
All moves are on by default; `PathOptions.moves` (`swim`, `climb`, `parkour1`, `parkour2`) turns them
off per search (forwarded to the planner worker).

### Swimming and climbing physics

`input/physics.ts`, measured:

- Water moves the body (acceleration 0.02, drag 0.8, gravity 0.005, jump key +0.04 per tick) only while
  the body box **shrunk by 0.4 at the feet and at the head** reaches into a water cell (whole cells,
  the liquid height ignored: `LIQUID.waterInset`). A body whose feet are less than 0.4 below the
  top of the surface cell moves with air physics (gravity 0.08, no jump impulse). With jump held a
  floating body bobs with its feet between y and y + 1.05 (surface cell y). The climb-out lift (+0.3
  when pushing against a wall) needs the moved box free of collisions **and of liquid cells**.
  `state.inWater` reports the water physics (the shrunk box), not mere contact.
- Climbing (the block containing the feet is a ladder, vine, twisting / weeping / cave vines):
  the fall speed is clamped to 0.2 per tick before the move; sneak holds the body (vy >= 0); the
  jump key sets vy = 0.2 before the move (replacing a faster rise, e.g. a jump that carried the body
  into a vine); a horizontal collision during the move sets vy = 0.2 after gravity and drag. No
  horizontal clamp (Java has one, BDS does not). Up and down: 0.2 blocks per tick = 5 ticks per block.
  Verified on 1.26.60 with 0 errors: ladder, vine, twisting vines, weeping vines, cave vines.
  **Scaffolding does not climb that way** (the body stands on it and the server's rules differ: 8
  errors in one probe); the grid treats scaffolding as an obstacle (`grid.ts` `isScaffold`), its
  collision shape from shapes.ts (none) is not trusted.
- Sneak edge avoidance (vanilla maybeBackOffFromEdge, `backOffFromEdge`): on the ground the
  horizontal move of a sneaking body is cut in 0.05 steps towards 0 while the box moved by it and
  0.5625 down meets no block; the test box is shrunk by 0.025 per side (fits the measured stops: the
  box ends 0.029 to 0.038 over the edge block). BDS applies the sneak speed factor also on the first
  tick after the sneak key is released.
- Contact tolerance: float32 positions far from the origin snap past a face they stopped at (ulp
  0.0005 at x 5000), and the next tick walked into the block (local body inside the river bank while
  the server lifted it out: 1 correction of 0.77 per exit in the first nav-swim runs). The
  horizontal tolerance is 1e-4 or 2^-21 x the larger of |x| and |z| (`contactEpsilon`); a box within it
  stops a move but never pushes the body back by more than 1e-4 (a push-back of up to 0.003 cost a
  correction of 0.006 in nav-compute). Across the move the tolerance stays 1e-4, and the box's edges are float32
  (`playerBox`, as the server's box): a face the body only touches is exactly on the box's edge, while BDS stops a
  box one float32 step into a block across the move at that block's face, so the move axis' larger tolerance there
  would let the body slip past a corner (decision 0003 "Addendum: a face the body only touches").

### Swim and climb cells

`nav/grid.ts`. `swim(x, y, z)`: a still water cell (liquid depth 0 or a waterlogged plant;
not a bubble column; no boxes) with two free cells above (the bobbing feet rise to y + 1.05) and no
flowing water, lava or hazard beside it (flow push is not modelled); depth-1 water over a floor
(wading) counts too. `climb(x, y, z)`: a climber cell with a passable cell above. A climber's thin box
(a ladder) does not block a cell (`free`, `stand`, the head room); `climberLets` keeps a walk
from crossing a ladder's box (entering its cell towards the box is fine: the body stops in front of
it). `variety` bits (water / climber / ladder seen) let the planner skip all of this on terrain
without them (the 1000-path benchmark is unchanged).

### Swim, climb and parkour moves

`nav/astar.ts`. Swim and climb nodes are flagged; a goal is never reached in them (except a `near` goal around a
point in water, "Water"). Swim nodes are always surface cells; travel under water uses the dive nodes ("Water").
Water is entered from a standing node at the feet level or by a drop of up to 3 onto the surface;
left onto a bank up to 1 block above the water cell. A ladder is climbed from its foot (the feet cell
is a climber, the floor below it), entered from its side at the feet level (a shaft without floor) or
from its top (step off over the column: the slide stops on it); left onto a floor beside the column
from its level up to 1 higher (the block behind a ladder at its top). Parkour is planned from a node
next to a hole found by the drop scan (no floor at or 1 below the feet level).

### Follower inputs

`nav/follower.ts` `variety`:

| Target | Inputs |
|---|---|
| swim | forward towards the farthest swim node (up to 6) whose straight line keeps the footprint over swim cells; jump held in the water (bobs at the surface); no sprint (a sprinting body in water starts swimming, not modelled; a sticky sprint is ended on the bank) |
| swimOut | forward towards the bank, jump held while wet: the push against the bank lifts the body out (+0.3) |
| climb | outside the column: walk to its centre (slowly within 1 block); in it: hold the centre 0.1 off a ladder's box (the middle of a 1 x 1 shaft's free space) with gentle forward / back pulses (touching the box or the opposite wall while sliding would climb; 0.15 touched the opposite wall of a shaft and climbed); standing on the ladder's top, walk on slowly until the body drops into the column; jump while below the run's end, nothing to slide down, sneak to hold at the run's end |
| climbOut | climb (jump) pushing towards the exit while more than 0.3 below its floor (the push climbs as well), then hold the feet in [floor, floor + 0.15] (jump / sneak) and walk onto it |
| parkour | forward straight at the landing; jump when the body centre is 0.15 (walking) / 0.3 (sprinting) from the takeoff edge and within 0.25 of the lane; a 2-block gap is sprinted, and a body that arrives at the takeoff slower than 0.25 blocks per tick towards the gap (walking is 0.216) backs up 2 blocks first |
| walk / diag (edge sneaking) | sneak while the body centre is within 0.3 of a cell side beyond which the column has no floor within 3 blocks below the feet (or lava / a hazard); no sprint for 10 ticks after a sneak (`edgeSneak`, default on; `Navigator.edgeSneak`) |

### Edge sneaking

`Navigator.edgeSneak` (`NavigatorOptions.edgeSneak`, default on): the follower sneaks near deep edges (the walk / diag
row above). On a 1-wide bridge with a turn it changed nothing measurable (the follower already holds the lane: 0 falls
and 0 corrections either way) and costs time (sneaking at 0.3 x speed while the centre is near an edge); it stays on
as the safety net for a body pushed towards an edge (knockback, a landing off-centre). It cost 1 correction per walk
until the model learned that BDS keeps the sneak speed for one tick after the release. Both parkour moves landed 20 of
20 on bds-move and stay enabled (decision 0032 "Measured").

Limits: no swimming on flowing water's surface (no flow push model; the dive moves go through flowing and
falling water under its surface: see "Water"), no sprint-swimming; no scaffolding; no
ladder-to-ladder side steps, no jump off a ladder; parkour only cardinal, 1 or 2 blocks, the same height or
1 lower, and only over water or at most a 3-block drop; no jump up across a gap. Twisting / weeping / cave
vines climb in the physics but have no e2e course.

## Water

Decision record: [../decisions/0070-water-travel.md](../decisions/0070-water-travel.md). Following through a flooded
cave, the bot did not know it was in water (`start node none` over and over while it sank to the bottom), its head
stayed under water for 38 s before the surface rule swam it up, and it could not climb up water. The planner plans
through water on the surface (the swim nodes of "Movement variety") and under it (dive nodes), within the air supply,
and keeps a following body at the surface.

**One source of truth (`nav/water.ts`).** The planner, the navigator and the follower read these rules;
nothing else in nav decides "in water" on its own.

| Question | Rule |
|---|---|
| in water (`bodyInWater`) | the water physics test (`InputLoopState.inWater`: the body box shrunk by 0.4 at the feet and the head touches a water cell), or water in the feet cell, or in the cell under it while the feet are less than 0.6 above that cell's top (a body bobbing at the surface leaves the physics test for a tick or two) |
| head under water (`headUnderWater`) | the eye (feet + 1.62) under the water surface of its cell (a source 8/9 high, falling water full) |
| air | the server's `air` (set_entity_data, 0..300; `MobTracker.selfAir`, wired by commands-portal.ts as `skills.nav.air`), else the navigator's `AirClock` (down 1 a tick with the head under, up 4 a tick out of it) |
| water a body moves through (`diveWater`) | any water block without a box or hazard: a source, flowing or falling water, kelp, seagrass; not a bubble column (its push is not modelled) |

Left outside (other owners): survival/surface.ts `headInWater` (the SurfaceProcess, by block name),
fall/damage.ts and fly/landing.ts (liquid names for landings).

**Start node.** `Navigator.preferNode` answers `swim` whenever `bodyInWater`; `locateNode` then finds the
surface node or, under water, the dive node of the feet cell. While a plan is searched or a corridor awaited
the navigator holds the body's depth in water (`idleBody`: jump while it sinks) instead of releasing every key.
A correction while swimming or diving (the server's flow push, a waterfall's lift) re-plans only when it leaves
the body more than 1.5 from the leg (`WATER_ON_PATH`): the water controllers steer from wherever the body is.

**Dive nodes (`NavGrid.dive`, `moves.dive`, on by default, needs `swim`).** A cell of dive water whose head
cell holds dive water or is passable and that is no surface swim node. Moves (`astar.ts` `expandDive`):

| Move | From, to | Ticks |
|---|---|---|
| down (sneak) | a surface or dive node to the dive node under it | `diveDown` 6 (+ `diveEnter` 4 from the surface) |
| up (jump) | a dive node to the dive or surface node over it (a water column, a waterfall) | `diveUp` 8 |
| across | to the 4 neighbours at the same level, the diagonals with both side cells water | `dive` 10.5 (x sqrt 2) |
| in | from a standing node into water at the feet level that is no surface node (under a low roof, flowing water), or a drop into it | walk + `diveEnter` |
| out (`swimOut`) | from a dive node onto a floor beside at the feet level or 1 higher (the cell over the head water or free for the rise) | `swimOut` 14 (+ `diveUp` for the step up) |
| head under water | every move into a node whose eye is under water | + `underwater` 2 |

**Never over a 1-block lip.** A swimming body does not get out onto a bank 2 above the top water cell
(measured: forward + jump for 300 ticks, the feet bob from 0.98 under to 1.55 over the top cell's floor); no move is
planned there (`swimOut` stays at most 1 above the water cell). A pool whose only rim is a lip is left by digging a step
into it ("Digging out of water" below).

**The air budget.** The planned ticks with the head under water since the last breathing node (`wet`, the
moves' own ticks, not the preference prices) stay within `airBudget`: from a breathing start (300 - `AIR_KEEP`
110) / `AIR_MARGIN` 1.5 = 126.7 ticks (about 12 blocks across); from a start under water (air - 20) / 1.5, at
least `AIR_MIN_BUDGET` 60 (so a way up is always found). `AIR_KEEP` 110 is above the SurfaceProcess threshold
(100), so the escape never cuts a planned dive. A partial path never ends with the head under water. A `near`
goal around a point under the surface (its cell and the one above are water: a waypoint on a pool's floor, a
player diving) is reached at a dive node within its radius too, when the stretch there plus the way straight up
to air (`diveUp` a water cell; never under a roof) fits `diveGoalBudget` (the same budget without the minimum).
A `near` goal around a point in water but not under the surface is reached at a surface node only.

**Follower (`nav/follower.ts` `dive`).** Towards the node's column (centred in it for a move up or down the
same column: a 1 x 1 shaft, a waterfall), the height held with the server's keys: jump while below the node
(0.135 a tick up), sneak while more than 0.4 above it (about 0.2 a tick down; never with forward: BDS slows a
sneaking swim differently from the model), else jump only while sinking; no sprint. A dive node is reached with
the feet from 0.45 under to 0.55 over its height. Up a column onto the surface: centred in it. A path that is
its start alone at a surface or dive node (a `near` goal reached at once) is held there like a swim / dive node;
a final surface or dive node is reached within 0.7 of its centre.

**Follow (`follow/follow.ts`).** In water with nothing driving the body (close to the target, a plan reached
while the target drifts) the jump key is held: it treads water at the surface instead of sinking (the
"sank to the bottom while following"). In water `close` holds to the stop distance + 1 (the body bobs) and a
walk in progress is not cut short at the stop distance; "in water" lasts 10 ticks after the physics test drops
(a bob's top). A reached plan counts as settled while the body is within the stop distance + 1 (a target that
drifted less than `replanDistance` is not re-planned for ever).

**Physics (`input/physics.ts`).** The sneak key in water adds -0.04 a tick the way the jump key adds +0.04.
Still not modelled: the flow push (a waterfall lifts faster than the model, a current drifts the body) and
sprint-swimming.

**Coarse layer (`coarse/costs.ts`).** A walker's water volume costs `SWIM_TICKS` 10 a block (the fine
planner's 8.6 on the surface, 10.5 under water across, 8 up; was 3 x `WALK_TICKS` = 12); a horizontal opening
into, out of or between water volumes is walkable at `SWIM_CLEARANCE` 2 x 1 without a floor; up out of water onto
floor cells or into water counts. The layer's types are unchanged; a water volume does not say whether its way
runs on the surface or under it (the fine planner keeps the stretch under water within the air).

**The water course (truth pack `truth:water list | build <name> x y z | clear <name> x y z`).** Six stations
(`packs/truth/src/water-layout.ts`, the same layouts the unit tests plan on): `pool2` (2 deep), `pool6` (6 deep
on a 6-high platform, also a start on its floor), `column` (a 1 x 1 water column 8 high in a stone block, entered
under water from a sunken basin), `waterfall` (falling water in front of a 12-high wall up to a shelf), `lip` (a
pit whose rim is 2 above the water, with one step out in a corner), `tunnel` (two dry rooms joined by a 3-long
sump under a roof). Two server facts shaped them (measured): a water fill with a side open to air beside other
water flows out at once (the column's first inlet spread 4 flowing cells in front of it), so no station has a
water face towards air but at its top; and `setblock ... flowing_water` keeps the kicked cell a source that
falls and also spreads one cell forward, which falls too: the waterfall is 2 wide (`flows` lists the cells the
server ends up with; the e2e compares the bot's world with them: 0 stray, 0 missing on every station).

Measured (the server's water physics against the model on bds-fly, the e2e over every station, the follow, the
model's closed loops, the cave offline): decision 0070 "Measured". Every station was done with health 20 and 0
corrections but one of 0.20 in the waterfall (its lift is not modelled).

Limits: no flow push model (a waterfall climbs with 1 small correction; no swimming against a current on the
surface); no sprint-swimming (the swim pose and its 1-high gaps); bubble columns are refused; a start in water at
an explicit `plan(goal, from)` is not located (`locateNode` without the preference; plan from the body's own
position). Out over a 1-block lip or a taller bank: by digging (below).

### Digging out of water

Decision record: [../decisions/0070-water-travel.md](../decisions/0070-water-travel.md) "W2: digging out". A swimming
body cannot climb a bank 2 above the top water cell on BDS (measured, above), so a pool or a flooded hole whose only
rim is a lip, or a taller bank, had no way out. The owner's decision: break out, not place. One module says how
(`nav/digout.ts`); the planner plans it in the same search as every other move, so a swim exit wins whenever it is
not far longer.

**The step (`digOut`, `swimOut` with breaks).** From a surface swim node (cell level `cy`, the top water cell)
towards a side with no bank to climb out onto: the block at the water's level beside it (`cy`) must be a full
floor; the lip (`cy + 1`) and, where it is not free, the block over it (`cy + 2`, the head room) are broken, the
higher first, and the body climbs out onto the block at the water's level (feet `cy + 1`: the `swimOut` of "Water").
The move is planned from a surface node only (the head out of the water: the air does not run down while the bot
digs; under water the server breaks 5 x slower again). Its price: `swimOut` + per broken block the break time
with the best tool x `WATER_DIG_FACTOR` 5 + the dig penalty (`PathCosts.dig`: the `digPenalty` setting, 60 by
default) + `DIG_OUT_PENALTY` 200 once.
A grass lip by hand: 14 + 90 + 60 + 200 = 364 ticks, about 40 blocks of swimming: a swim exit up to that much longer
wins (the unit tests: the `lip` station's step 4 blocks off is taken, a 40-long canal's far step is not).

**The stair.** The step's node and any node a plain `swimOut` reaches start a staircase (`F_CUT`): from them,
and only from them, a jump with breaks (Baritone MovementAscend, `baritone/moves.ts` `ascend`: the head room over
the start, the target's two body cells) is planned without `allowBreak`, each new node on the stair too (and a
plain jump up from one: a stair cut before), up to `DIG_OUT_MAX_STEPS` 8 steps. A stair from a plain `swimOut` pays
`DIG_OUT_PENALTY` at its first dug step. No other move digs: a walk that may not dig (`allowBreak` off, the default)
breaks nothing but its way out of the water (`PathNode.cut` carries the step count, so a re-plan from a node of the
stair goes on up it: `startCut`; a new goto from the stair gets out of the water again first). With `allowBreak` on
the ordinary dig moves do the same.

**The rules.** Every broken cell passes the break rules (`breakBlocker`: protected and built blocks, containers,
beds, doors, inside `protectedArea` (the base around home), a liquid in or next to it, a gravity block above it,
an unsupported gravity block beside it, the blacklist) and one more: a cell the best tool would take longer than
`DIG_OUT_MAX_TICKS` 200 ticks to break from the water is refused as "no tool" (stone by hand: 750; no punching
stone; dirt, grass or sand by hand: 75 to 90, allowed; stone with a wooden pickaxe: 115). Water cannot flow into
the cut (its cells are above the water's level and none is next to a liquid); the navigator plans again after
every block it breaks from the water all the same.

**Trapped.** A search from water that finds no way (none, or a partial that goes nowhere) carries the refused
steps (`PathResult.digOut`: by reason, the first block of each); the goto fails `unreachable` with the reason
`trapped in water: no swim exit and no step to dig (stone: no tool breaks it in time x 20; 50 nodes expanded)`
(nav/digout.ts `trappedWhy`; `lastGoto.why`).

**Navigator (`nav/navigator.ts`).** `Navigator.digOut` (`NavigatorOptions.digOut`, default on; needs the dig
action) sets `PathOptions.digOut` on every plan (also in the worker). A dig action from water treads water (jump
while sinking: the eye stays out of it), never starts a dig while the head is under (waits up to `DIG_HEAD_WAIT`
40 ticks for it to come up, then gives the step up), passes the server's break-time modifiers to the Digger
(`NavActions.dig(p, { conditions })`, `waterDigConditions`: off the ground; else the Digger's timeout at 1.5 x the
dry ticks ends a dig the server is still running), and plans again after each break. The break times from the water
are the table's x the off-ground modifier (5), measured on bds-fly: grass by hand 18 on the ground, 90 from the water;
stone with a wooden pickaxe 23 and 113; with an iron pickaxe 8 and 38; dirt by hand with the head under water 15 and 75
(the in-water modifier, on the ground).

The dig-out stations of `truth:water` (the `lip` pit, 5 x 5, water 2 deep, without its step): `lipDirt` (the ground's
grass as the rim), `lipStone` (the pit in a stone block 7 x 7 x 3), `bank3` (the pit through a dirt mound 2 high: the
bank 3 blocks above the water's top cell, the goal on top), `lipBuilt` (a stone-brick rim). The e2e (`nav-water.test.ts`)
gets out of `lipDirt` by hand, `lipStone` with a wooden pickaxe and `bank3` by hand (a stair of 6), and is trapped at
once in `lipStone` by hand and `lipBuilt` with an iron pickaxe; the runs: decision 0070 "Measured: digging out".

Limits: no dig from under water (a flooded passage with no surface: every cell beside it is next to water, which
the rules refuse anyway); no step dug at the water's own level (that cell is next to the water); a 2-high sand or
gravel bank is refused (the gravity rule: the lower block has sand above it); placing a step is not planned (the
owner's decision).

### When the plain walk finds no way

Decision record: [../decisions/0070-water-travel.md](../decisions/0070-water-travel.md) "W3: the dig way". The owner's
requirement: when the bot does not fly a route through the waypoints they set, it must walk it, every leg, and
unhurt. A cave rebuilt on bds-fly (the fly-cave e2e `walkA`, 22 legs) walked 21 of 22 legs before the dig way: one leg
had no way (a 3-high step: the world cache reads a stair or slab as a full cube, so the replica has a stone cube where
the cave has a step), one leg cost 8 HP (a planned 12-block drop, though an 8-block dug way existed), and every walk
leg of a corridor trip whose waypoint stands on a water floor was refused at once
(`goal cell ... (water) is not standable`: the corridor executor walks to the waypoint's cell, a `block` goal).

**A goal cell in water.** A `block` goal whose cell holds water (a waypoint set standing in shallow water, or a
point on a pool's floor) is reached at a surface swim node in that cell, or a dive node in it within the air
budget (the `diveGoal` rule for a `near` goal under the surface); the navigator does not refuse it as not
standable (astar.ts `waterBlockGoal`, navigator.ts `waterGoalCell`).

**The levels (`nav/digway.ts`).** A goto plans in levels, each only after the one before it found no way:

| Level | What it plans | When |
|---|---|---|
| 0 | the plain walk (no digging unless the goto allows it); falls only where they do not hurt (the long-fall policy's damage budget held at 0, no clutch) | every goto |
| 1 | the dig way: the moves that dig (`allowBreak`), natural terrain only, at most `DIG_WAY_MAX_BLOCKS = 12` blocks a goto (128 once the body is shut in: "Shut in" below), each priced `DIG_WAY_PENALTY = 100` ticks on top of its break time and the dig penalty, a block the best tool takes longer than `DIG_WAY_MAX_TICKS = 200` ticks to break on the ground refused; still no fall that hurts (a drop is dug down) | the dig way is on (`digWay`), the dig action is wired, the goto does not dig anyway, the budget is not spent |
| 2 | the falls that hurt, as the long-fall policy allows them (decision 0057), the dig way still open with a hurt priced `DIG_WAY_HP_COST = 400` ticks a HP | the policy has damage to give (health known, above the margin, no hostile near, not burning) |

"Found no way" is an exhaustive `none`, a main search that went nowhere (`no progress possible`, after the wait for
unloaded world), or a worker's final plan that says `none`. A level change is not a failure (the goto's failure
count is untouched) and re-plans at once; the retry skip (the same search from the same node) keys on the level. A
corridor waypoint with no way is the corridor's failure first (the walk falls back to the raw goal: decision 0066), not
a level change. The natural-terrain test is place/scaffold.ts `isNaturalTerrain` (stone, deepslate, dirt, grass,
sand, gravel, ores ...; never planks, bricks, glass or anything a player builds); every dug cell also passes the
break rules (`breakBlocker`: the protected area around home, a liquid in or next to it, a gravity block above it,
containers, beds, doors, the blacklist). Stone by hand is 150 ticks (7.5 s) a block: allowed; obsidian never. The
dig-out stair of "Digging out of water" (`F_CUT`) does not count against the budget (it has its own,
`DIG_OUT_MAX_STEPS`).

**Settings.** `Navigator.digWay` (`NavigatorOptions.digWay`, default off in the library) is read at every plan; the
session wires it to the setting `digWay` (walking group, default on: tasks/registry.ts). With it off a goto goes
from level 0 to level 2: the long falls of decision 0057 as before, but only when no harmless way exists. One goto
can turn it off for itself, whatever the setting says (`GotoOptions.digWay: false`, decision
[0136](../decisions/0136-upper-floor-with-a-real-kit.md)): neither the dig way nor the dig-out of a body shut in. The
builder's walks do: the blocks of its own build may be stone, dirt, ore or leaves, which the dig way takes for terrain
(docs/build.md "The upper floor with a real kit", the rule "A build's walks never dig").

The water course has four stations for the dig way (`W3_STATIONS`, the bot starts on dry ground, the inventory empty,
the dig way on as the session has it): `step2` (a stone block 2 high, 7 x 9: the goal on its top, one block dug),
`step3` (the same block of dirt 3 high: a stair of three blocks cut into its face), `drop6` (the start on a stone
plateau 6 high: every way down is a 6-block fall, 3 HP; the bot digs down instead), `wetGoal` (a 1-deep water floor,
5 x 9, flush with the ground: the goal is a water cell on it). The e2e (`nav-water.test.ts`) walks each with 0 fall
damage; with the dig way off `step2` is unreachable; the runs: decision 0070 "Measured: the dig way". Without the
worker (the in-thread 40 ms search) the `step3` dig-way plan is cut off: a level change waits for a full search (never
on the stand-in's cut-off one while the worker starts).

Limits: the budget is 12 blocks a goto (off a tower 20 high the goto still gets down, digging no more than 12, the
rest a fall at level 2 when the policy allows it); level 0 must find no way before level 1 is planned, so over open
ground the dig way waits for a level-0 search that runs to its budget (`step2`: about 20 s); a long walk whose level-1
plan is partial walks it (a segment towards a far goal) and may dig on the way; placing blocks is not part of the dig
way (the owner's decision for digging out holds: break out, not place); a water floor's flowing water is reached
diving (a dive node in the goal cell), never swum against a push the physics does not model.

### Shut in

Decision record: [../decisions/0111-way-home-and-morning.md](../decisions/0111-way-home-and-morning.md). A walk that
digs and places (`allowBreak`, `allowPlace`: the miner's own walks) takes the body where a plain walk cannot leave
again: it digs straight down a one-wide shaft and pillars back up, or drops 2 and 3 blocks down a cut it made. The
next walk from there is another caller's (the night rule's walk to its shelter, the furnace step's walk home, `!home
go`), planned as every goto is: no place moves, and a dig way of 12 blocks. On three fresh worlds that walk was
refused at once (`night: shelter unreachable (unreachable)`, `furnace: the walk home failed (unreachable)`): 7
refusals looked at, every one an exhaustive `none` at level 0 after 1 to 29 nodes and again at level 1 after 400 to
2 700 (every cell 12 digs reach, and no way up among them). Asked offline on each run's world as the planner had it,
the way out was a stair of 13, 15, 18, 20, 24, 48 and 61 dug blocks (from 6 to 34 under the surface), found in 2 000
to 84 000 nodes (at most 1.2 s).

**The rule (`digOutShutIn`).** When a goto's last level ends in an exhaustive `none` that touched no unloaded world
and was not cut by its budget, the cells the body can walk, swim, drop or dig 12 blocks to are a closed pocket and
the goal is not in it: the body is shut in. The goto says so (`goto: shut in (...): no way out on foot or with 12
dug blocks; digging out, up to 128 natural blocks`) and plans once more with the dig way's budget raised to
`DIG_OUT_MAX_BLOCKS = 128` for the rest of that goto. Everything else of the dig way holds: natural terrain only,
no block slower than `DIG_WAY_MAX_TICKS`, the break rules (nothing in the base round home, nothing beside a liquid
or under a gravity block), no place moves, and no fall that hurts before the last level. It is not a failure and
counts none.

| Condition | Why |
|---|---|
| the search said `none`, touched no unloaded cell, hit no limit | only then is the pocket known to be closed: an open landscape always reaches unloaded world at the view's edge, and a search cut by its budget is no proof (it has its bigger search first) |
| after every level (the dig way's 12, then the falls that hurt when the policy has damage to give) | on a tower or a plateau the fall the long-fall policy allows comes first, as before; digging down 20 blocks of it comes only when no fall is allowed |
| the dig way is on (`digWay`) and the goto does not dig anyway | the owner's setting decides whether a walk digs at all; a goto with `allowBreak` has no block budget to raise |
| not in water (`res.digOut`) | from water only the dig-out of "Digging out of water" digs, with its own steps |
| once a goto | a second exhaustive `none` is the answer |
| no cost bound on the search (`maxCost`: a near walk's `maxWay`, a short walk's step) | a bounded search is exhaustive within its bound only: a body on open grass beside a walled-in table reads `none` there as well (the Realm, 2026-12-03: `!enchant` to a closed room 6 blocks off logged `shut in` after 2 170 nodes); a bounded walk ends with its own words (`no way of 35 blocks or less gets there`), and a body really shut in digs out on its next unbounded goto |

**The timeout while digging out.** A goto's `timeoutTicks` is a budget of ticks without getting a block nearer the
goal. A stair gains a block every two or three digs and may lead away from the goal first, so a caller's budget
sized for a walk ran out in the middle of one (a walk home of 75 blocks with 1 500 ticks: `timeout` after 36 blocks
of its stair; the caller's next goto walked the rest). Once a goto is shut in, every block it digs counts as
progress: at most 128 restarts of the budget, and the hard cap of 20 budgets stays.

128 blocks is a stair of 2 blocks a level over 64 levels: from the level iron is mined at to the surface. A pocket
deeper than that, one walled by built blocks or one inside the base stays `unreachable`, and a caller that asked
why (`GotoOptions.explain`) is told which rule closed it (the cause `rule:dig_budget`, `rule:built`,
`rule:protected_area`). The furnace step, the bed step and the night rule ask, and say it: `furnace: the walk home
failed (unreachable: no digging in the base (protectRadius))` (reach.ts `walkFailWords`); a search that ran out of
its budget reads `unreachable: budget: ...`, not a closed world.

Measured and the e2e cases: [../early-game.md](../early-game.md) "The way home and the morning after". Unit:
`nav-shut-in.test.ts` (the two places as the planner saw them, the closed loop out of both, a stair slower than the
caller's timeout, the dig way off, a pit of built blocks, a tower with a fall allowed).

Limits: the stair costs pickaxe uses (48 and 61 blocks from 34 under the surface: a third to a half of a stone
pickaxe) and about a second a block; no pillar is placed, though one would be shorter in a shaft that is open to the
sky (the owner's rule: a goto places no blocks); nothing is dug in the base, so a pit there (a water hole 8 deep 31
blocks from home, met once) holds the body until someone comes.

### A start shut in

Track RF58, RF60 (skills/nav/shut.ts `shutVerdict`, `shutNodes`, `shutWords`, `shutOver`, `SHUT_NODES` 4096;
astar.ts `PathResult.bounded`; navigator.ts `finish`, `shutCell`; SkillResult `shut`). A walk that ends `unreachable`
after every plan was an exhaustive `none` from a standable start (at least one node), none cut by its node budget or
by unloaded world, and no segment walked, failed for where it starts, not for its goal: every cell the body can reach
without digging was searched and none leads out, with the dig-out refused or spent (the base, built blocks, bedrock).
That is a region, whatever its size: a 1 x 1 hole, a shaft, a pit, a closed room. Its result carries `shut`, the
largest count of nodes a plan expanded (the places the body can stand). A plan that skipped nodes by its cost or range
bound (`bounded`: a probe's `maxWay`) proves nothing and is left out; at least one unbounded plan must prove it. Past
`SHUT_NODES` places the start is not judged shut in, for the cost, and the navigator logs `goto: no way out found
within N places to stand (more than 4096: not judged shut in)`. A walk refused by a held rule (`heldRefused`) is not
shut in. The callers say it in one form (`I am shut in at x y z: no way out without digging`, ` (N places to stand)`
past one) and stop trying other goals from there: the feller after two such walks ([wood.md](wood.md) "Shut in"), the
gather, `!get`'s take, `!chests scan` and the marks it makes ([home.md](home.md) "A start shut in"). The navigator
keeps the cell (`shutCell`) for a minute: the bow's step-place (tasks/pve.ts `BOW_SHUT_MS`) takes no walk from it.
Before RF60 the bound was 32 nodes: on the Realm a closed 7 x 7 x 2 room (49 places) was no start shut in, so `!get
glass 2` from it fell to `!mine sand` and `!chests scan` walked to all 19 containers.

**Shut in by an iron door** (Track RF61; reach.ts `startDoorBar`, `doorPocket`'s `'walk'` mode; navigator.ts `finish`;
SkillResult `shutDoor`): a room closed by an iron door that opens only from outside (its button or lever on the far
side, DR2's "The iron door") is a start shut in with the door's words, whatever the walk. A walk with no digging ends
on the door's cause (`cause: 'door'`, its note), which RF60 kept out of `shut` like any named cause; a digging walk
(the scan's) treats an iron door as a cell to open and so had no door end, and was judged plain shut. On a shut start
the navigator now floods the body's region with no digging (`startDoorBar`: a closed door crossing, no other way out,
an opener on neither side the body reaches): when an iron door bars it, the result is `shut` with `shutDoor` (`the
iron door at x y z opens only from the other side`), for the door cause too, and every caller says it in the shut
form (`I am shut in at x y z: the iron door at x y z opens only from the other side`): the scan's probe from the
body, its walk, `!get`'s take (which then stops before any mine or gather), the gather and the feller. A refused drop
(`withFallNote`) drops `shutDoor` with `shut`. On a Realm (check 57) one such room got three verdicts: the scan's probe
`no way out without digging`, the get's take `goto: unreachable` and a mine started, the gather the door's words.

The miner is not looped by it: its walks dig (`allowBreak`), so a pocket is no pocket for them, and after a second
no-path from the same cell it blacklists every candidate it has.

## Reachability

The promise: `!goto` says "unreachable" only when it is, and then says why. Walking, swimming and digging are the
guarantee (flight has its own rules, [../flight.md](../flight.md)). Decision record:
[../decisions/0072-reachability.md](../decisions/0072-reachability.md) (its numbered points 1 to 69; the measured
numbers and the open points are there too). What a player sees: [../pathfinding.md](../pathfinding.md).

### The four causes

An unreachable answer carries one of four cause classes (SkillResult `cause`, the words in `note`; the `!goto` reply is
`goto: unreachable (<words>)`, `nav/reach.ts causeTag`, `causeWords`):

| Class | `cause` | Meaning | Words |
|---|---|---|---|
| (a) | `world` | the world closes the way: no walk, swim or dig gets there even with every owner's rule lifted | `world: no walk, swim or dig gets there` |
| (b) | `rule:<rule>[+<rule>]` | an owner's rule closes it: lifted alone the way opens (several only together: all named) | `<what it forbids>[; <what the next forbids>]` |
| (c) | `unloaded` | the goal is in unloaded world (the body heads there first: the frontier end below) | `unloaded: the goal is in unloaded world, walk closer` |
| (d) | `budget` | the searches ran out before they could tell, or a way under the rules exists and the goto did not make it (a walk that stuck): a bug, the bench hunts it | `budget: the searches or the walk ran out before the goal` |

Track DR2 adds one more, `door`: the only ways are closed iron doors that open from the far side only (or have no
opener near them). Its words are the whole reply, `goto: the iron door at x y z opens only from the other side`
("Iron doors" above, "A door that opens from the far side").

### The owner's rules

The rules, by the names the bench's oracle uses too (`REACH_RULES`, `RULE_WORDS` gives the reply's words):

| Rule | What the owner's rule forbids | Lifted in a "why" search |
|---|---|---|
| `protected_area` | digging inside the base sphere (home, `protectRadius`) | no `protectedArea` |
| `built` | breaking a player's built block; the dig way digs natural terrain only | `PathRelax.built`: the break rules and `digWayBreakTicks` pass built blocks (containers, beds, spawners never) |
| `liquid` | digging a cell with water or lava beside it | `PathRelax.liquid` |
| `gravity` | digging under a gravity block or beside an unsupported one | `PathRelax.gravity` |
| `falls` | a fall that leaves less than `fallMargin` | the policy's budget to health - 1 |
| `dig_budget` | more than `DIG_WAY_MAX_BLOCKS` 12 blocks a goto, or a block slower than `DIG_WAY_MAX_TICKS` 200 | 4096 blocks (`RELAXED_DIG_BLOCKS`), `PathRelax.slow` |
| `place` | placing a block (a pillar, a bridge): `!goto` never places | `allowPlace` with 64 throwaway blocks (`RELAXED_THROWAWAY`) |

A player's line says what a rule forbids, never its name (Track RF55: `rule protected_area + built: ...` read as code to
a player; the names stay in `cause` for the queue, the panel and the tests). `!goto`'s end line carries a short form
for the game chat (`ruleTagShort`, `RULE_SHORT`: the words without the setting names in brackets), so a reply of two
rules fits 80 bytes whole: `goto: unreachable (no digging in the base; no breaking built blocks)`, the panel the whole
line. A `falls` cause names the fall (`reach.ts fallOnPath`, `fallWords`): `a 20-block fall (16 HP) over the fall
budget of 12 HP`, or `..., no fall that hurts now: <why>`, or `..., its landing refused at the step-off lately`.

With `allowBreak` the "why" answer does not count the dig way's 12-block budget (a goto that digs freely was told
`dig_budget`), and a placed block is a rule only past the throwaway blocks a goto that places carries
(`reach.ts rulesOnPath`, `navigator.ts ownerOptions`).

### How the navigator says why

`nav/reach.ts`, `GotoOptions.explain`, set by `!goto`. Where a goto would end `unreachable` after its searches (the
failures run out, the same search from the same node, an exhaustive `none`), it first asks why, from where the body
stands, towards the goto's own goal (not a corridor waypoint), the body holding still:

1. A goal cell in unloaded world: (c) at once, unless the goto's last search was exhaustive (the owner's rules close
   the loaded world round the body) or its partial plans looped: then the steps below ask for a way to the unloaded
   world (`PathOptions.frontier`: the frontier end, a "why" search's frontier before its bests). A goal cell nobody
   can stand in: open, over nothing (mid-air) and not sealed, `rule:place`, else (a), at once. A natural block the
   dig way may open is no such cell: its level digs it out. A goal under water with no air straight over its water
   column (under a flooded cave's roof) is (a) at once: the planner ends a plan at a goal under water only with air
   straight over it (the way up), and no search is asked.
2. The goal sealed (`sealedPocket`: a flood from the goal cell through everything a body could open, air, water,
   anything breakable, stops at bedrock and lava within 20000 cells (`SEALED_MAX_CELLS`), meets no unloaded cell and
   not the start): (a).
3. One search with every rule lifted: none found, exhaustive: (a). Cut by its budget: once more with `BIG_SEARCH` 4 x
   the budget (the rest of the run too); cut again: (d).
4. Found: the rules its path breaks are read off it (`rulesOnPath`: its placed blocks, its falls over the owner's
   budget, its dug cells against each break rule, its dig count). One rule is the answer.
5. None read off: the way is open under the rules, (d) (the bug is the walk's: no rule is named for a goal the owner's
   way reaches), or the open way is walked (below). Several: each alone, those first, then the rest, until one opens
   the way (named alone); none alone: the ones the path broke, together. At most `EXPLAIN_MAX_SEARCHES` 5 searches a
   goto. A rule whose lifting alone leaves the goal closed off is skipped with no search (`navigator.ts sealedWith`:
   `goalSealed`, the flood from the goal through what a body may open under the break rules with that rule lifted and
   the others kept, meets neither the start nor an unloaded cell): its search could only end `none` or cut by its
   budget. Logged `goto: why search (<rule> lifted): not needed, the goal stays closed off with it lifted (N cells
   inside)`. On the Realm a goal in a glass pocket in the base took 8 of 8.6 s in four single-rule searches, each cut
   at its 2 s budget, for the answer the first search had read off (`protected_area` + `built`); the floods stop at the
   pocket's walls (in the unit case four searches of 2 295 nodes became four floods of 2 cells), and the answer is the
   same (rf55.test.ts).

The "why" searches ask whether a way exists, not how good it is: the heuristic weighted (`EXPLAIN_WEIGHT` 8), the dig
price and the dig way's penalty off, the worker's main budget each. No plan they find is walked as it is. A goto
without `explain` (every other caller) ends as before, with no cause. While a block that passes by itself is on the
fall policy (below) and the fall rule is not on the path, the fall rule alone is asked first: the search with every
rule lifted digs for nothing and pays a fall in HP, so off a tower of planks it dug through the planks and answered
`rule built`.

The log line of each: `goto: why search (every rule lifted | <rules> lifted[, 4 x the budget]): <status>[ (cut by its
budget)], N expanded`.

### An open way is walked

`navigator.ts walkOpenWay`, `navigator.ts adoptOpenWay`, `stepExplain`. A way the "why" search finds that breaks no rule is walked
instead of answering `budget`: the goto plans on with its searches weighted (3 x the heuristic) and digs at the dig
way's price, and walks the found way itself when that goes nowhere; twice a goto at most, the failures one short of
the limit again. The found way is walked only from the node nearest the body (within a step): the weighted plans move
the body, and a way from where it stood was "off the path" at once (caves:2:6).

A goto that digs anyway (`allowBreak`) plans on weighted once more before a rule the "why" way breaks is the answer,
when its searches were cut or its walk stuck (a move timeout, stuck: the last failure). With `allowPlace` off a stair
dug up a ravine's wall is the way out where the "why" way pillars (`rule place` before); lava:1:10 (1 run in 3) had
three drops on a dug way time out, then `rule liquid`, where the oracle's way breaks no rule. This costs about 20 s
more before a rule answer.

### A fall closed for a moment

Decision 0072, points 29 to 35. The long-fall policy (decision 0049, `docs/dev/pathfinding.md "Long falls"`) turns every
fall that hurts and every clutch off while a hostile is within 16 blocks (the flee trigger's radius). Why: a fall may
leave just `fallMargin` (8), which is `fleeHealth` (8), and one hit from an enderman (7) or an armed zombie (5.2
through iron, docs/pve.md) then puts the bot under the flee line beside the mob; in a fight the FallGuard clutches
only a fall that would kill (decision 0049, review B4), so a fall planned as a clutch would land at full damage; and
the dodge on real ground took falls of 5 to 13 HP in 7 of 12 runs next to skeletons (docs/pve.md "The dodge on real
ground"). Those are the big falls; a fall of a heart at nearly full health is none of them. The rule that closes such
a fall is a moment's: the hostile leaves or is struck down.

| Case | What happens |
|---|---|
| The "why" answer is `rule falls` alone, the fall closed only by a block that passes by itself (`FallPolicy.afterBlock`: a hostile within 16, burning, the health not sent yet) and the fall fits the budget once it has passed | the goto holds where it stands (the reflex strikes what comes within reach), reads the live policy every 5 ticks, and plans again once the block has been gone 20 ticks (1 s; a hostile on the 16-block line does not flap it), at the level that takes the fall; at most `FALL_HOLD_TICKS` 600 (30 s) a goto in all, then the answer it would have given, with `; held 30 s for <what>` |
| The fall's landing was refused by the step-off check in the last 200 ticks (`FallPolicy.refused`, review L1) | named `its landing refused at the step-off lately` (the "why" search no longer keeps the refusal, which could answer `world`); held until it ages out. A refusal made only because of a passing block is dropped when the block passes |
| The "why" search with every rule lifted took another way (it digs for nothing, a fall costs its HP: through a tower of planks rather than off it) while such a block is on | the fall rule alone is asked first, so the goto holds for the fall instead of answering `rule built` |
| The block turns into one that does not pass by itself (the health falls under what the fall needs), or the fall needs more than the budget after it | no hold, or the hold ends at once: the answer as before |
| `hostileFallHp` > 0 (setting, default 0) | with a hostile within 16 the budget is min(`hostileFallHp`, health + absorption - `fallMargin` - 7) instead of 0, never a clutch; at 15 health or less (the defaults) it is closed as before. 7 (`HOSTILE_FALL_RESERVE`) is the hardest single melee hit measured on the bot (an enderman), so one more hit after the landing still leaves the flee line. A fall over the cap holds like a closed one |

Only a goto with `explain` (the `!goto` command, the walk after its flight included) holds: it is the one that knows
its cause. The PvE layer's and the chores' own walks answer as before. The hold is on by default
(`Navigator.fallHoldTicks` 0 gives the behaviour before, for the tests): it replaces the answer with a wait and then
plans under the same rules, so no fall is taken that was not allowed before. `hostileFallHp` changes the rule and
ships off; 2 is the value to try (a 5-block fall unarmoured, about 13 blocks at the armour cap). The log says `goto:
held N s for <what>; it no longer passes by itself | it did not pass`; the goto's report line `, held N ticks for a
fall`.

### Failures the reach bench found, and their fixes

Each class has a station, a unit test or both (`scripts/reach-bench.ts`, below):

| Failure class | Seen as | Cause | Fix |
|---|---|---|---|
| a search cut by its budget taken as an answer | ravine and pit pairs unreachable (level 2's fall searches are slow, 25-35 nodes/ms) | a limited no-progress search escalated, counted a failure, recorded "no retry" and said "trapped" like an exhaustive one | asked again once per node, level and waypoint with `BIG_SEARCH` 4 x the budget; a limited worker search records the no-retry only after its bigger search, and never says trapped |
| the goal's floor dug | a tower top reached by a stair cut through its own top (pits:1:13) | the dig way's stair took the goal's floor block | the goal's floor cell is in `noBreak` (station `tower3`) |
| standing on a cell the path dug | a 1-wide stair: three move timeouts, unreachable (pits:3:10) | a move's floor was a cell an earlier move of the same path digs | `astar.ts` refuses a move whose floor its own path dug (`dugOnTheWay`; the oracle has the same rule) |
| a corridor waypoint with no progress | a cliff's edge: the goto waited for chunks past the server's view, the levels never came (long:2:7) | no progress towards a waypoint "touched unloaded world", so it waited | the corridor's failure at once (no failure counted, unless the waypoint's own cell is unloaded), the raw goal with its levels next |
| a dig budget overspent | 14 blocks dug of 12 (caves:1:8) | a plan-ahead from the path's end got the whole budget left, the digs still ahead on the path not counted | a plan-ahead's budget is what is left after the path's digs still to be done |
| a lava death | the follower cut a corner over a lava cell (lava:1:12) | the corner tolerance (0.35) let the body cross the cell beside the node | beside a hazard the follower centres to 0.15 on each node and aims no farther (station `lavaRun`) |
| a turn beside lava | lava:6:0, lava:6:10, lava:7:10 dead once the bench's lava flowed | at a node beside lava the body passed its centre still moving out of a diagonal, or walked on while still turning: the arc crossed into the lava cell | beside lava a turn node is braked into and left below `HAZARD_TURN_SPEED` 0.05 blocks a tick, and no step is taken facing more than `HAZARD_AIM_ERR` 10 degrees off the aim |
| a drop beside lava | lava:11:10 dead after a drop into a cell beside lava | the fall's coast carried the body past the landing's centre | no forward press when the coast from the body's velocity puts its box in lava; a drop into a cell beside lava creeps off at 0.05 blocks a tick |
| a corner cut diagonal to lava | lava:20:9 dead at the turn after a segment's end | a new leg began at a node the body was not centred on; the straight line to the next node swept the box over the lava cell diagonal to the turn | when the line from the body to its aim sweeps the body's box through lava, the follower goes back to the leg's node's centre first |
| a drop held on its ledge | lava:2:12 unreachable after three move timeouts at a 1-block drop beside lava (the slow creep above) | the leg's end brake (within `arrive` of the landing's centre) held the body on the ledge, still standing on it | the end brake waits until the body is off the ledge above a drop |
| a jump up beside lava | lava:1:6 (`allowPlace` off) dead: the landing slid into the lava beside the node | the coast after a jump up carried the body past the node's centre | forward is released in the air once over the step when the coast would pass the node's centre (`follower.ts`) |
| a goal under a flooded cave's roof | water:7:10 `budget` after 22 s of "why" searches cut by their budget | the planner ends a plan at a goal under water only with air straight over it (the way up); the oracle counted the water over it up to the roof and called it reachable | the oracle asks for air over the water column as the planner does; the "why" asks no search for such a goal: (a) at once |
| partial ends that lead to each other | lava:14:10, lava:14:12 walking (or standing) until the goto's cap: 2000 plans, or 1247 blocks back and forth | from either of two partial ends the other was the best end of a closed search (towards a corridor waypoint and the raw goal in turn); plan-ahead segments ping-ponged and the skip-ahead held the body in each new copy of its node | a plan-ahead segment that ends on a cell the path already went through is refused (the body walks to the end first); a partial main plan that ends where an earlier partial plan of the goto began (the same level) is no progress: the corridor's failure, the next level, or a failure counted |
| a plan-ahead that comes back over the path | hills:20:13 timed out after 240 plans from the same cell, 1456 blocks walked | the partial end was a dead end; the next segment ran back along the path, then on; the skip-ahead put the body on the copy coming back, the off-path check (its window on that copy) sent it back to the start, and the same three plans came again | `OFF_PATH_LOOP` 6 partial off-path re-plans from one cell (one level) are no progress, as the loop above: the next level (the dig way) arrived in about 2750 ticks. (Splicing the segment in at the cell it comes back over fixed this pair but cost two goals far in unloaded world that arrive by that escalation: rejected) |
| partial ends at unloaded world taken for a loop | the strip of nav-v2 (chunks that come late) unreachable at once | the partial ends at the edge of the loaded world met the loop check above before the chunks came | a loop whose plan touched unloaded world first waits for the chunks, at most `unloadedWaitTicks` 200 a goto, never reset (reset by the plans in between, a far goal waited until the goto's cap) |
| the same search waited for again and again | Realm: a bow's walk to a place 6 blocks off, 9 identical searches of 234 000 nodes (no progress, `unknown touched`), 1.7 s apart, until its 15 s timeout | a search that touched unloaded world waited 10 ticks for the chunks and searched again, up to `unloadedWaitTicks` 200: the loaded world's edge, past the server's view, never loads while the body stands | Track PF2: the wait is skipped when the same search (start node, level, waypoint, no block change) comes back with no chunk section received since (`sectionGen`, `Active.unloadedSame`); the levels, the failure and the retry skip (`noProgress` with the sections seen) follow as for a closed search. Unit pf2: a place walled in glass 6 off in a 40 x 40 loaded world, unreachable after 2 plans and 31 ticks (before: 23 plans, 241 ticks) |
| a dive under a low roof | water:12:8 drowned at the mouth of a flooded tunnel two high (water, then air under its roof) | the diving body floats 0.27 over the node; its head met the roof and it stood there | under a block two over the target's feet cell the body is sunk to within 0.19 of the node first and never bobbed up (`DIVE_ROOF_ROOM`) |
| a rule named for a stuck walk | `rule:protected_area` for a goal the owner's way reached (water:8:7) | the search with every rule lifted found a way that broke no rule; the nearest rule was named | no rule on that path: (d) `budget` (the bug is the walk's) |
| an unloaded goal behind a cliff | no progress at a cliff, the way round past the loaded world (unknown:6:1) | the partial end must be 5+ blocks from the start and closer to the goal | at a goto's last level, for a goal in unloaded world, the frontier end: the node touching unloaded world with the lowest g + h (`PathOptions.frontier`, `FRONTIER_MAX_LEGS` 6 a goto) |
| a corridor's last face in the sky | the cruise ended over a cave mouth and walked at a cell in the air | a partial corridor's last leg handed the cruise its end face | the leg lands towards the trip's goal (or the standable cell nearest the face); never a walk to a cell nobody stands in |
| a "why" search cut by its budget | long trips answered `budget` (long:1:0, long:1:1) | the search with every rule lifted ran out of nodes under load | once more with `BIG_SEARCH` 4 x the budget before the answer |
| an unloaded goal from a closed pocket | `unloaded` where no walk or dig of 12 left the cave (caves:2:12) | an unloaded goal answered (c) at once, though the owner's rules closed the loaded world | after an exhaustive last search, the "why" searches ask for a way to the unloaded world (`PathOptions.frontier`, the frontier before the bests) |
| a mid-air goal | `world` for a goal over open air (caves:3:7) | a goal cell nobody stands in was (a) | open and over nothing, not sealed: `rule:place` |
| a goal cell in the rock (the cave flight's walk leg) | the corridor's walk leg unreachable at once: its end was a stone cell beside the opening | the goal-cell check said "nobody stands there" before the dig way's level; the leg handed over the portal's cell | the dig way's level digs a natural goal cell out; the walk leg ends on the standable cell nearest the portal's |
| a wide opening's centre over the rim (the cave flight) | the walk down into a pit ended on its rim | the change cell under a wide y opening was the centre column's floor | the dry floor under the opening nearest the way on (`wideOpeningCell`); an unproven window walks to its landing before the stretch's end |

### The live settings

The live settings are `allowBreak` on, `allowPlace` off, `digPenalty` 500, sprint (decision 0072, points 13 to 23;
the setting defaults are `allowBreak` and `allowPlace` off, `digPenalty` 60). Three live incidents shaped these rules,
reproduced to the block in the closed loop from fixtures cut from the bot's world cache before anything changed: a
long `!goto` that pillared 8 blocks straight up (cobblestone, then dirt) towards a corridor waypoint in the air and
answered unreachable from the top; a walk into a cave whose partial plan ended on a lake's floor with the head under
water for 208 ticks; and a `!goto` of 644 blocks from under a roof 13 high that took the corridor in pieces (each search
cut at its 500 ms: 81, then 293, then 713 blocks), pillared on its last throwaway block (one diorite), answered `place
failed: no_item` and got one failed waypoint back three times (`corridor waypoint N unreachable (no progress towards
it)`), walking on (360 blocks in 2500 ticks) until the next command replaced it.

What they showed: the corridor's mine mode lets a vertical opening without a floor be "dug or pillared", so its
waypoint was a point in the air; the bot's own placed blocks marked the corridor dirty and a new corridor arrived
mid-pillar; with `allowPlace` the pillar moves over every flat node took 65 % of a search's expansions (36 779 of
56 212 on the cave entry), so the partial plans were short and poor. In the lake one cell is passable without liquid
(a waterlogged block: the world model does not read the water layer), so the planner thought the head there was dry;
from the floor every plan's bests were dry nodes worse than the start, so every plan was "no progress" ("cut by its
budget with no progress", "no partial end 5+ blocks from the start"). The planner counted the throwaway blocks only
for a dig-down's way back up (any count above 0 allowed every pillar), and the failed mark was for the leg's mode
while the goto's corridors plan in `walk` and `mine`.

| fix | where |
|---|---|
| a passable cell without liquid that has water over it counts as water for the head (`submerged`): water over a free cell would flow into it | `NavGrid.submerged` |
| a plan from under water ends with the head out of it: the start is no best and any node with the head out counts, however near (not Baritone's 5 blocks) | `BestSoFar.reset(.., wet)`, `PathSearch` |
| a partial plan never ends standing on a lake's floor with the head under water (a walking node in still water), nor on its own pillar's top | `PathSearch` bests |
| a pillar is tried only with something other than air within `PILLAR_REACH` (8) levels over the feet in the 3 x 3 columns round it (a wall, a ledge, a ceiling, water, unloaded), or the goal over it; open-ground pillars dropped from 65 % to 19 % of the expansions, cheap through the grid's cached column tops | `PathSearch.pillarLeads` |
| the corridor never aims the fine planner at a waypoint in the air (a vertical opening without a floor): the first waypoint on a floor past it | `corridor.ts fineTarget`, `floorless` |
| no corridor re-request and no re-plan onto a new corridor while the body is between its path's pillar moves | `navigator.ts midPillar` |
| a `falls` cause names the fall | `reach.ts fallOnPath`, `fallWords` |
| a goto that digs anyway gets a level 1 when its dig price is above the dig way's (`digPenalty` 500): the same moves at 60 a block, no block budget. At 500 a block a dug way of 9 blocks costs as much as 1000 blocks of walking, past any search's budget: "no progress", `budget` | `navigator.ts digWayOn`, `applyLevel`; `digway.ts DIG_WAY_PRICE` |
| a way the "why" search finds that breaks no rule is walked (above) | `navigator.ts walkOpenWay`, `adoptOpenWay`, `stepExplain` |
| with `allowBreak` the "why" answer no longer counts the dig way's budget; a placed block is a rule only past what a goto that places carries | `reach.ts rulesOnPath`, `navigator.ts ownerOptions` |
| a column's top counts blocks built over the sections the server sent with the chunk (a sky scan started at the highest sent section and missed a build over it: the pillar rule then saw no wall, found on bds-fly) | `terrain/query.ts`, `worker-grid.ts columnTop` |
| the oracle places no block inside the protected base, as the planner does | `bench/oracle.ts` |
| the dig way of a goto without `allowBreak` prices its blocks at the dig way's price at most (60, then its own 100 on top), not `digPenalty` + 100: at 600 a block it found nothing | `navigator.ts applyLevel` |
| a path places at most the throwaway blocks the goto carries (counted per node); any count above 0 allowed every pillar before | `PathSearch.relax`, `PathOptions.throwaway` |
| a corridor waypoint the fine planner cannot reach has its portal marked failed for every mode the goto's corridors plan in | `navigator.ts corridorFailed` |
| a jump up into a node beside lava releases forward in the air (the table above) | `follower.ts` |

With `allowBreak` the level 1 and the open walks dig what the owner's rules allow, many blocks at times: the owner's
price applies first, and only a goto that would otherwise fail digs at the lower one. `allowPlace` on digs a quarter as
much but leaves its blocks in the world. Which settings to run live, measured: decision 0072, point 23 and "Measured:
the live settings".

### Long dig ways

Decision 0072, points 24 to 28. At the live settings long trips whose only way digs tens of blocks (a stair down one
wall of a ravine 19 deep and up the other, or through an escarpment) went the same way each time: the corridor's
waypoint across the ravine, the main plan towards it cut by its 2000 ms with no progress, the plan at 4 x the budget
cut too, the waypoint failed; three such and no more corridors, then plans towards a goal in the unloaded world,
frontier legs, partial plans that lead back and forth, and a "why" answer naming a rule the oracle's way avoids or
`budget`. The coarse layer could not help: its volume model sees the ravine and the air over the surface as one
volume, so its mine mode gives no dug portal there.

**Why the searches went nowhere.** The heuristic prices a block at a walk's 3.6 ticks. A way that digs pays its dig
price in full before the search looks past it, so a crossing whose stair digs 77 blocks has to expand every node
cheaper than it first: the whole loaded world, and every dig into it. The planner alone on bench pair long:1:2's rim,
from the rim to the far side 4 lower:

| dig price a block | heuristic weight | expanded | blocks dug |
|---|---|---|---|
| 500 (the owner's, level 0) | 8 | 659 000 | - |
| 60 (the dig way's, level 1) | 1 | 648 000 (9 s) | 77 |
| 60 | 3 | 537 000 | - |
| 60 | 8 | 312 000 | - |
| 60 | 16 | 103 000 | - |
| 60 | 32 | 22 000 | 89 |
| 30 | 8 | 138 000 | - |
| 20 | 8 | 70 000 | - |
| 12 | 1 | 503 000 | - |
| 12 | 3 | 252 000 | - |
| 12 | 5 | 102 000 | - |
| **12** | **8** | **31 000 (240 ms)** | **84** |
| 0 | 8 | 16 000 | 96 |

The live 2 s buy about 130 000 nodes in the Mac's worker.

**The long dig search** (`digway.ts longDigOptions`, `navigator.ts onMainResult`, `startMain`). When a goto that digs
anyway (`allowBreak`) has a main plan and its bigger retry both cut with no progress, it plans once more from that
node, at that level, towards that waypoint, with the heuristic weighted 8 x (`LONG_DIG_WEIGHT`) and every dug block
priced at 12 (`LONG_DIG_PRICE`: the planner's own default dig cost, the time a dig takes beyond its break time; never
above the goto's own price), the level's moves, rules and falls unchanged, before the corridor fails, the level goes
up or a failure counts. Once a node, level and waypoint. Only that one plan: the plan-aheads from its end and every
later plan are the level's again, so a walk that exists is still walked at the owner's price. The log says `the long
dig search found a way (N nodes, D block(s) to dig, E expanded) towards corridor waypoint K`; the goto's report counts
them (`longDigPlans`).

| rule | where |
|---|---|
| its interim answer is never walked, and a partial answer only towards a corridor waypoint (the corridor's next window re-aims it; on a loaded Mac the long crossings came as partial ways of 30 to 50 nodes and the waypoints failed without them): towards the goal itself a partial end of a greedy search that digs cheaply digs into the way (pits:12:10: into the 2 x 2 tower whose stair up had to be cut inside it; from the holes no stair was left, `rule place`). The planner's nodes do not remember what the way there dug, so a weighted search can close a node it reached the wrong way | `navigator.ts onMainResult`, `startMain` |
| not towards a goal in unloaded world: that search went nowhere for the unknown, not for a dug way (the frontier legs walk towards it); it tunnelled 54 and 132 blocks on unknown pairs a walk reaches, and caves:10:6 ran to the cap after 278 | `navigator.ts onMainResult`; `astar.ts goalUnloaded` |
| the goto's own block changes do not mark its corridor dirty (a coarse change in a chunk column the goto changed in the last 2 ticks is its own): every dug block re-planned the corridor, and the new plan from the half-dug stair aimed elsewhere | `navigator.ts attachCoarse`, `onBlock` (`ownChunks`) |
| no re-plan onto a new corridor while the path ahead still has blocks to dig (as for a pillar) | `navigator.ts midDig` |
| from the second found final answer in a row that does not meet the interim path, the re-plan walks no interim answer: it waits for its own final, the bench pacing its ticks meanwhile (the first miss re-plans as before) (lava:20:5: the interim plans led west round a hill, the finals east, 30 laps to the cap) | `navigator.ts onUpgradeResult`, `stepSearch`, `awaitingWorker` |
| a goto that digs anyway whose walk stuck plans on weighted once before a rule the "why" way breaks is the answer (the open way, above) | `navigator.ts stepExplain`, `walkOpenWay` |
| an "off the path" re-plan logs the path round the body at debug level (the nodes from 3 before the passed one to 3 after the aim) | `navigator.ts pathChecks` |

A stair dug down from open ground is planned only towards a goal below the node (`digDescend`), so a ravine crossed
towards a waypoint at or above its rim is found only when the corridor puts a waypoint lower.

### A walk starts from wherever the body stands

Decision 0072, points 36 to 41. A node is a cell whose floor is a partial block in the cell itself or a block with its
top at exactly 1 in the cell below. A fence, wall or closed gate (top 1.5) is neither, so the cell over it is never a
node. `locateNode` looks in the 3 x 3 cells under the body's footprint, at the feet's level and one up and one down,
for a node whose feet are within 0.6 of the body's. A body at the edge of a post's block overlaps the next column,
whose node may be 0.5 below the fence top (a block beside the fence, level with its base); a body near the middle of a
post on open ground has every neighbour floor 1.5 below the feet, out of reach of the 0.6, and had no start (`no
standable node` three times in two seconds, `unreachable` with no plan and no cause). Where on the post the body lands
decides it, and a flight's landing is not that precise. In the log, "in air" means only that the feet cell's block is
air.

**The perch.** When no node is found, `locatePerch` (astar.ts) looks for a top the body rests on in the same 3 x 3
columns:

- `NavGrid.perch` gives the height of the top a body stands on in a cell that is not a node. Three cases:
  - a box in the cell below with its top between 1 and 1.5 (fences, walls, gates, a composter or cauldron rim, magma,
    cactus, dripstone);
  - a box in the cell itself with its top under 1 that is not a floor (a hopper's rim, a cauldron's inside);
  - in a bowl (a box at 1 or higher in the cell), the highest box under 1 covering the centre, if nothing higher stands
    in the body's corridor (a hopper's funnel).

  In every case the body's head room up to the feet + 1.8 must be free, and liquids, scaffolding and climbers are never
  a perch.
- The body must stand on that top: its feet at most `PERCH_ABOVE` (0.05) above it and no lower, and one of the boxes
  whose top is at that height under the footprint. The boxes come from `boxesAtCell`, so a fence's arms count: a body on
  the rail between two posts is on a perch.
- The A* search starts from the perch with `startFeet` (the worker gets it too; `F_PERCH`). Only the planner's own
  moves leave it: walks (straight, diagonal, through a doorway at its level), jumps, drops and long drops, each checked
  as from any node at those feet. A perch is never "flat" (`expand`), so none of the moves that need a full floor under
  the feet starts there: no dig, pillar, parkour, sneak, hatch or climb. No move goes into a perch: it is a start,
  never a node of the graph.

So every step that leaves a perch is a step the planner already had, under the same rules: the fall policy, the fall
hold and the step-off check apply to a drop off a fence as to a drop off a cliff. A perch is used only where
`locateNode` finds nothing, so every start that worked before is the same start. It is on by default
(`Navigator.perch`), because it only lets a walk begin.

**The settling wait.** A goto asked while the body is still in the air (just set down by a flight, or knocked up) has
no start until it lands. When no start is found and the body is not on the ground and not in water or lava, or its
crouched box rests on nothing (`physics.ts restsOn`: a teleport's answer can say "on the ground" 0.5 over a top), the
navigator waits instead of counting a failure: it looks again every 2 ticks, up to `SETTLE_TICKS` 40 (2 s) a goto
(`settleTicks` 0 gives the behaviour before). 40 ticks is the fall time from rest, by the physics model (gravity
0.08, drag 0.98), of about 48 blocks:

| Fall from rest | 1.5 | 3 | 5.5 | 16 | 30 | 48 |
|---|---|---|---|---|---|---|
| Ticks to land | 7 | 10 | 13 | 23 | 31 | 40 |

A body still in the air after that, or one on the ground with no start, fails as before. The goto's line says
`, N plan(s) from a perch` and `, N ticks settling` when either was used, and the start is logged as `goto: starting from a
perch at x,y,z feet F (on <block>: no standable node there)`.

**The same start everywhere.** `Navigator.startOf` (the main search, the "why" search's start, the line drawn when no
segment is found, `Navigator.plan` from the body) and the fall note in the reply (`withFallNote`) use `locateStart`:
`locateNode`, else the perch. A plan that came back `none` with an empty path is a start the planner did not accept,
for example when the world changed between the lookup and the search. It used to end the goto at once, or fail a
corridor waypoint; it now counts a failure and plans again in 10 ticks.

**Shapes** (`test/unit/skills/nav-r5.test.ts`, the shapes table: each block on a grass floor with air around it, the
body on its top at the centre and at four offsets; 249 rows, written to `R5_SHAPES_OUT` when it is set):

| Shape | Before the perch | With it |
|---|---|---|
| fences (oak, spruce, nether brick; posts, rails), walls (cobblestone and the others), fence gates (closed) | no start | perch |
| cauldron and composter rims, a full composter, magma, cactus, pointed dripstone, hopper (rim and funnel) | no start | perch |
| panes, bars, chest, stairs, slabs, bed, anvil, lantern, rods, chain, bell, brewing stand, grindstone, stonecutter, lectern, enchanting table, daylight detector, flower pot, cake, soul sand, farmland, snow layers, carpets, honey, mud, decorated pot, candle, dragon egg, conduit, trapdoors | node | the same node |
| campfire; the inside of an empty cauldron or composter | a node in the next cell (0.31 to 0.44 lower) | the same |
| sea pickle, scaffolding, ladder, piston arm | no start (nothing to stand on, or a climber) | the same |

A full composter's top (0.9375, inside its 1-high rim) is a perch at its centre.

**Starting inside a bowl** (an empty cauldron or composter). `locateNode` takes a neighbour node 0.31 lower and the
first move needs a jump over the rim. The follower walked into the rim (at a cauldron's centre three move timeouts and
`unreachable` in 62 ticks; at 0.2 off the centre it got out, 69 to 84 ticks). The follower now jumps when the body is
on the ground, pushing forward, blocked sideways, and its feet are on the bowl's inside (`follower.ts inBowl`: the own
cell holds a box with its top at 1 or more and `NavGrid.perch` is within 0.05 of the feet). A door, gate or trapdoor
cell is never a bowl: an open trapdoor's panel reaches 1 too (see "Trapdoors": the walk beside one).

### A walk that starts where the body is held low

Decision 0072, points 51 to 54. A top with less than the full 1.8 of head room over it (a fence under a roof's eave,
the eave's block 1.5 over the top) was neither a perch nor a start: `NavGrid.perch` asks the full 1.8, as `stand` does.

**What the server does with a body there** (`test/e2e/nav-low.test.ts` probe cases, bds-pve; a spruce fence line, the
eave 3 over the fence block, four eaves: planks over the line, planks over the line and both columns beside it, a
bottom and a top stair half):

- On the top, under the eave, the server sets the player's `boundingbox_height` to 1.49 and its `sneaking` flag,
  with no sneak key from the client. The body is held crouched.
- Forward with no key: the body moves at the sneak speed (from the post's centre: 0.529, 0.575, 0.630, 0.688 ... a
  tick) and has no edge back-off. It walks off the top, drops 1.5 onto the grass, and the server stands it up again
  (1.8) once the standing box is clear.
- Forward with the sneak key: the edge rule holds the body on the top, at 0.892 from the post's block's west side.
- Teleported 0.5 over the top: the server first sends the crawl pose (0.6), then 1.49 once the body lands on the top.
- A model with a 1.8 box there disagreed with the server: 1 correction a run with the planks eave, 2 with the stairs.
  With the wide eave it stopped at 0.7 and the server accepted that within its tolerance.

**The held-low pose in the model** (`physics.ts heldLow`). A body whose standing box (1.8) meets a block and whose
crouched box (1.49) does not, with no sneak key and not gliding, moves as the server moves it. It has the 1.49 box,
the sneak speed and no sprint. It has no edge back-off, because the server gives none without the key. `BodyState.low`
marks it. `sneaking` stays false, so no `start_sneaking` is sent. `InputLoopState.poseHeight` gives the height the
server last set. With this model the four probes gave 0 corrections, with and without the key.

**The low perch** (`NavGrid.lowPerch`, `astar.ts locatePerch` / `locateStart`). A box top that is no perch only
because the head room is under 1.8 and at least 1.49 is a low perch: a start only, flagged `F_LOW` as well as
`F_PERCH`. From a low perch the planner plans only cardinal walks off and drops down. The crouched head must stay
clear on the way (the cells up to 1.49 over the top in the neighbour column). It plans no step up (it would lift the
crouched head into the eave), no diagonal, no doorway, no climb, no parkour and no pillar. Those moves would need the
full height before the body stands again. `Navigator.lowPerch` (on; `false` gives the behaviour before, for the
tests) and `GotoReport.lowStarts`. The start's log line ends `; under 1.8 of head room, the body held crouched`.

**As they are.** A body on a full floor under a ceiling between 1.49 and 1.8 is a sneak node already (`sneakFits`):
`locateNode` gives it, and `expandSneak` moves it out sneaking. A body in the crawl pose (0.6, under a ceiling lower
than 1.49) is the unprone path's (dig the head room and plan again through the navigator).

### Callers asking for a start

The rule: a caller asking with the body's own position gets `locateStart` (the perch too); a caller asking about a
cell it only considers keeps `locateNode`, because a perch is not a place to send a body to.

| Caller | Asks about | Uses |
|---|---|---|
| `Navigator.startOf` (the main search, the "why" search, the line drawn, `plan` from the body), `withFallNote` | the body | `locateStart` |
| `Navigator.plan` with an explicit `from` | a cell the caller names (no caller passes one) | `locateNode`, commented |
| `Navigator.safeHere`, the last safe spot | the retreat's target | `locateNode`, commented (no move goes into a perch) |
| `home/reach.ts probePath` | a probe `from` a point | `locateNode` by default; `{ body: true }` takes `locateStart` and plans from a perch |
| the mine's walk probe (`mine/wire.ts`), the guard's reach probe (`combat/pathReach.ts`) | the body | `probePath(..., { body: true })` |
| the mine's straight probe (`mine/wire.ts`) | the body | `locateStart`, a perch start passed on |
| `miner.ts pickReachable` | | a probe with no start says nothing: the ore stays a candidate (it used to be marked unreachable) |
| the landing probe (`fly/landprobe.ts`), the flight's site and walk-out probes (`chat/commands-fly.ts`) | landing cells it considers | `locateNode` |
| the panic run (`pve.ts`) | | no start of its own: it walks through `mover.goto`, which has the perch and the settling wait |
| the unprone path | the body, a floor with no head room | its own start, not the same case: it digs the head room and plans again through the navigator |

The other `stand(` checks outside the planner (combat, targeting, the fall plan, the farm, fire, the feller, the
portal, the surface walk) test cells to stand on or land on, never the body's start.

### A goal on a top the stand rule has no node for

Decision 0072, points 42 to 50. A player walks up to a goal on a fence, wall or closed gate top, and onto it when a
block stands beside it. Without this rule such a goal was `not standable`: `unreachable (rule place)` in 1 tick, or
with `allowBreak` on `unreachable (world)` after 28 plans and about 330 ticks.

**The perch goal** (`astar.ts perchGoal`). A goal cell is a perch goal when it is no node (no stand, no doorway) and
`NavGrid.perch` gives it a top (a fence's, a wall's or a gate's 1.5, a cauldron's or composter's inside). It is one
that a walk may end on (`enter`) when:

- the top is a box in the cell below standing over 1, so the goal's own cell is empty: a fence, a wall, a closed
  gate. A rim round a hollow (a cauldron, a composter) and a top in the goal's own cell (a hopper) are not, because a
  body centred on them drops inside or meets the rim;
- the block is no hazard (magma, cactus and dripstone are perches for a start, never a goal to stand on);
- a box with its top at that height covers a centred body's footprint (0.5 +- 0.3), so the body stops on it, not on
  an arm's edge;
- the head room over it is the full 1.8: a low top (under 1.8, a body gets onto it only crouching, and the planner has
  no crouched move up) is a perch goal never entered (`low: true`).

**Onto it.** With `PathOptions.perchGoal` (the worker gets it too), the search gets one more move, the path's last:
from a cardinal neighbour node onto the goal's top. The rise from that node's feet to the top must be 0 to
`MAX_JUMP_RISE` (1.25). Up to a step (0.5625) it is a walk; above that it is a jump, with the head room over the
start free. It is never down onto the top: a move down onto a perch would be a drop, and the fall rules, the fall hold
and the step-off check have no answer for a perch. The move ends the path (`F_PERCH`): nothing leaves the goal's top
and no other perch is a node. So every step but the last is the planner's own under the same rules, and the last one
is a step or a jump up that a player makes.

**Next to it.** When no step or jump can lead onto the top, the walk ends next to the block the top belongs to. The
navigator looks first, statically: an enterable perch with a cardinal neighbour node 0 to 1.25 under the top is
planned onto; anything else is planned beside it (`perchRing`). If the way onto it then fails (no plan, no progress, a
loop, a move that does not take; also a move timeout far from the goal), it switches to beside it once, without
counting a failure, and plans again at the same level (`perchBeside`). "Beside" is a `getToBlock` goal, as a dig or a
chest is walked to: one of the 8 columns round it, the cell at the feet or the head, in reach. For a fence, wall or
gate it is the goal's own cell (the air over the post) with no face asked, so a side cell at the post's level (the
ground beside it) and one a level higher (a deck the post stands in) both count. On the post's block a side cell over
the block is never done: a post in a deck had no end, and a walk switched to beside by a failure ended unreachable
(a fence in a deck: unreachable after 316 ticks before this rule). For a top inside its own block (a cauldron) it is
that block, with its face. It is not a radius round the top: a radius wide enough for a fence's corner (2.06 from its
top) took a column two blocks from a cauldron. The walk then ends `ok` with a note that says the goal's cell cannot be
stood on, why, and how far the body is from the top's centre (`GotoReport.perchGoal`: `on` or `beside` and the
distance). The reply to `!goto` beside the goal reads `arrived next to ... (its cell cannot be stood on: no step or jump leads onto it; stopped 1.76 blocks from it)` within `NEXT_TO_REACH` (2.5, the result `nextTo`: done) and `stopped near ...: the goal's cell x,y,z (on spruce_fence) cannot
be stood on: no step or jump leads onto it; stopped 1.76 blocks from it`; for a low top the reason is `under 1.8 of
head room: a body gets onto it only crouching`, for a rim or hazard `no move goes onto it`.

**A column goal** (a waypoint with no height such as a world spawn, a walk-out leg of a flight; no chat command gives
one). A column goal is done at any node of the column, so it is changed only when no cell of the column is a node
(`stand` or a doorway, from the cell over its top down to the world's floor: one pass, once a goto; not decided while
part of the column is not loaded). Then the highest cell with a box, if it is not a liquid, is looked at as a perch
goal: the cell over it (a fence's top), else its own cell (a cauldron's inside). Before, such a goto tried 27 plans
before `unreachable`. A column with a node under its top (a room under a roof with a fence on it, a path under a
bridge's rail) keeps the plain column goal and arrives at the same node as before (a first version of the rule sent
it onto the roof's fence: unreachable after 321 ticks and 27 plans).

**As they are.** A goal on a perch that no step reaches and nothing beside it is in reach of stays `unreachable`
without `beside` (a fence on a tower of planks 3 high: `rule place`; with `allowBreak` on it said `world` before). A
goal given as the fence block's own cell (not the cell over it) is a goal inside a block (below). On by default, no
setting; `Navigator.perchGoals = false` gives the behaviour before, for the tests. The perch answer is for every
caller: no strict caller gives a fence's top as its goal cell (the callers below give dug or digging cells, never the
air over a fence).

### A block goal nobody stands in

Decision 0072, points 55 and 56. `GotoOptions.beside` (default false; set only by `!goto`): a `block` goal a player
could walk up to ends `ok` next to it, decided before the first plan, with a note that says the cell cannot be stood
on, why, and how far the body stopped from it (`GotoReport.beside`: the kind, what is in the cell, the distance from
the feet to the cell's floor centre). Kind by kind (`Navigator.lookBeside`, `BesideKind`):

| Goal cell | With `beside` | Why |
|---|---|---|
| inside a built block (planks), a fence or a wall block's own cell | next to it: `getToBlock` on the cell, a face asked for a full cube only (`solid`) | a player walks up to it as to a chest; a fence has no face to ask for |
| inside a natural block (stone, dirt, sand, an ore) | `!goto` (`besideDig` false): next to it, like a built block. Another caller with `beside` (`besideDig` default true): dug into when `allowBreak` or the dig way is on | a cell a player names is a place, not a dig order (`!mine` digs): a waypoint on sand or an ore would lose its block while the reply says `arrived at`. A job's walk may still open the cell it wants to stand in |
| no head room (a block where the head goes, a floor under it) | next to it (`getToBlock`, no face; `no head room`) | for a caller other than `!goto`, when that block is natural and `allowBreak` is on: dug out (`besideDig`) |
| open air with its own column's node 1 to 5 under it (`BESIDE_AIR_MAX` 5), nothing between | under it, on that node (`in the air`) | the eye is at most 3.9 from the cell's centre: in reach. With `allowPlace` on, the pillar's search as before |
| open air whose own column's node has its feet less than 0.5 under the cell's floor (a path block's 0.94, farmland, soul sand, a chest's 0.875) | that node, with no note | the body stands where it was asked |
| a cell no move enters (`no entry`): a hazard with no box at the feet, or at the head over an open cell | next to it (`getToBlock`, no face) | the planner never enters it (below) |
| open air with no floor within 5 under it | unreachable, as before | nothing in reach can be stood on |
| water | as before (reached swimming or diving, `docs/dev/pathfinding.md "When the plain walk finds no way"`) | it was a goal already |
| lava | unreachable, as before | a walk is never sent up to lava to end there; how near lava a walk goes is the hazard rules' call, not the goal's |
| a perch with nothing in reach (a fence on a tower) | the near end below: within reach with the note when the eye is within 3.9 | nothing next to it is a node |

The notes read: `the goal's cell x,y,z (oak_planks) cannot be stood on: inside oak_planks; stopped 0.91 blocks from
it`; a fence block's own cell `inside spruce_fence, no room for a body in it`; an air cell `in the air: the walk ends
under it`; a portal `the goal's cell x,y,z (portal) cannot be stood on: portal: a cell the walk never enters; stopped
0.9 blocks from it`. The distance is `blocksText` (`1 block`, `0.9 blocks`). A note carries the cell's own bracket only:
`!goto`'s reply puts it after a colon (`stopped near X: <note>`) and the rules' words have none, so the line never nests
brackets (before: `stopped near X (... cannot be reached (the rest needs a block placed (a goto places no blocks)): ...)`,
three deep).

**The node under an air cell is checked.** When the searches from where the body stands find no way onto the node
under an air cell (`besideRing`), the goal becomes next to the cell instead (`getToBlock` on it, no face: one of the 8
columns round it with the cell at the feet or the head), once a goto, if one of those columns has a node at all. No
failure is counted for it. The perch goals switch the same way (`perchBeside`).

**Cells no move enters.** NavGrid's `stand`, its crossing check and the moves' head check refuse every cell
`avoidWalkingInto` names (`baritone/helper.ts`): any liquid (water only by the swim moves), and every `danger` block
of `terrain/classify.ts` (magma unless `allowMagma`). The `danger` blocks with no collision box are the ones a goal cell
can hold while looking open: nether portal, end portal, end gateway, fire and soul fire, cobweb, sweet berry bush,
powder snow and wither rose. The ones with a box (cactus, campfires, magma, pointed dripstone, a lava cauldron) are
the `solid` kind already. Liquids are not in `no entry`: water is a goal, and lava stays `unreachable`.

**Only for `!goto`.** `beside` is set only by the `!goto` command (coordinates and waypoints), and so by the `!test
goto` series, which sends that chat line. Every other caller keeps the strict answer. Seven callers give a goal cell
that may not be standable and act on being in it, so an `ok` beside the cell would mislead them:

- the branch miner's pickups (`branch.ts pickUp`, `commands-explore.ts`), whose cell is an ore hole that the planner
  digs open;
- the miner's `intoHole` fallback, which digs over the hole when the walk fails;
- the branch layout's `standOn` and the tunnel's steps (`tunnel.ts runTunnel`), which walk without digging, then dig
  if that fails;
- the quarry's stair climb (`quarry.ts walkStairs`), whose dig over the tread follows a failed walk;
- the portal's step in (`portal.ts`), which steers by hand from where the walk ends.

The rest pick their cell with `stand` or a probe, or check the body's position afterwards. `!home go`, the older `!goto`
handler of `chat/commands.ts` (`commands-nav.ts` takes the name back from it) and the flight's own walks pass no
`beside` and are strict (a low floor aside, below). The flight's wrapper of `pve.walk` passes the caller's options on,
so a `!goto` that flies part of the way keeps `beside` for its walks. The flight's glide down after a walk
(`commands-fly.ts glideFallback`) runs only on a walk that failed with no way, so an `ok` beside the cell takes no
glide; a beside goal that cannot be reached still ends `unreachable`, and the glide search runs as before.

**A low floor for every walk (Track RF53).** The low-floor row of the table above holds for every plain `block` goal,
`beside` or not (`Navigator.lookLowFloor`): an open goal cell whose own column's node just under it has its feet at most
`LOW_FLOOR_TOP` (0.5) under the cell's floor is that node. That covers a path block's 0.94, farmland, soul sand and a
bottom slab's 0.5, with no note. On a Realm check the home point was the cell over a grass path (`!home set` with
coordinates one up from the path block). The idle walk home ended `no way without a placed block ... (0 cells it could
be reached from)` after 146 ticks, one block off, while `!goto` to the same point arrived. The walk home
(`pve.returnHome`), `!home go` and every chore's walk to a block now end on the path. `!home set` with no coordinates
stores the cell of the feet (`blockOf`: feet 94.94 is cell 94, the path's own node), which every walk reached before as
well. The strict callers listed above are not affected: their cells have a full block under them, an ore hole's or a
stair's, with no low floor. e2e `rf53-home` `path` (the home point over a grass path, the walk from 12 blocks off):
before, `unreachable` at once (`goal cell ... is not standable`); now `ok`, the feet at 0.0625 under the cell.

### A `!goto` that stands as near as it gets

Decision 0072, points 60 to 66. A player sent to a spot goes as near as they can get and says where they are. Without
this rule a walk that came within 1.1 blocks of a nether portal's cell, or to a pit's edge 6 from a cell in the air
over a lone block, stood and searched for 44 to 65 s and then said `unreachable`: every search after the first started
from the same node with the goal under 8 off, and none found a partial end 5 or more blocks from the start
(`BestSoFar`'s `MIN_DIST_PATH`), so each said "no progress", and the whole ladder ran (the plan cut by its budget, 4 x
the budget, the long dig search, the dig way's level and its three searches, the hurting fall's level and its three,
a failure, `no retry`, the "why" searches with every rule lifted, cut by their budgets too).

**Which searches of the ladder can still say something new** depends on whether the search from that node was cut by
its budget:

- *Not cut* (it ran out of nodes to expand: exhaustive under its options). A bigger budget expands nothing more. The
  long dig search only prices digs lower, and a search that may dig has already looked at every dug way within its
  rules. Only a level with more options (the dig way, a fall that hurts) can find something new, and the last level
  has them all. One search at the last level, then the answer.
- *Cut by its budget.* Nothing is proven. A 2 x 2 tower 6 high with the goal on its top, 6 from its foot (bench pair
  pits:13:11), is climbed by a stair dug into the tower: the dig way's level found it within the main budget on one
  run; the falls' level, with more moves to expand, did not within the same budget; nor did the long dig search
  (weighted). So each level above the current one gets its own search at the main budget, and the last level then its
  bigger search and the long dig search once, as the ladder gives them, and the weighted open walk runs once, as
  before. What is dropped: the bigger and the long dig searches of every level but the last, the failures' three
  rounds and the "why" searches' bigger retries.

Even with all of it, the budget-cut answers depend on the host's speed.

**A near end** (`Navigator.nearNoWay`, with `beside` only). A main search from where the body stands that finds no
progress, with the feet within 8 (`NEAR_END`) of the goal cell's floor centre, the body standing safely (`safeHere`:
on the ground on a node, out of liquids) and the cell not lava, is a near end. What runs next is the list above. Each
of these searches (`PathOptions.nearEnd`) ends at the goal, or at the node of the search nearest the goal's centre by
the eye (`astar.ts`: at least 0.25 nearer than the start, out of water, no irreversible drop on the way, not on a
pillar, a swim or a climb), cut before its first dig, place or pillar. If it walks somewhere, the goto goes on from
there as usual. When nothing is left to run, it answers: the "why" searches as before, but no bigger one after a cut,
and only the rules the open way broke, each with a quarter of the main budget (they only name the rule). The log says
`no way nearer from here (...), D blocks from the goal's cell` once for every search of the near end, then
`the answer now`.

**Not near.** A goal farther than 8 keeps the whole ladder: the bigger searches there can find a way round a wall the
first search did not reach the end of (8 is about the farthest a body stands from a goal it can see and still be "at"
it). A goal whose own chunks or the 8 round it are not loaded waits as before; unloaded world farther off is no reason
to wait for a goal 8 away. A corridor waypoint's search is never a near end.

**The answer** (`Navigator.finishShort`, `GotoReport.short`). With the eye within 3.9 (`NEAR_REACH`, the reach for an
air cell 5 over a floor) of the cell's centre: `stopped near X: the goal's cell x,y,z (what) cannot be reached: why;
stopped D blocks from it`. Farther: `goto: stopped short (D blocks from the goal's cell x,y,z (what): why)`, a failure
that is not `unreachable`, since the goal was not reached and a person or a caller must be able to tell. "Why" is what
the rest of the way needs (`shortWhy`): `the rest needs a block placed, and a goto places none`, a fall over the
budget, `a built block broken, and a goto breaks no built block`; or `no walk, swim or dig gets nearer`, `the world past here is not loaded`, `no way
nearer found within the searches' budget`. `GotoReport.nearTicks` counts the ticks from the first near end.

**On by default with no setting.** It only changes when a `!goto` answers and what it says. Every move, every safety
rule, the fall budget, the hazards and the edge rule are the ones the walk had. The end is where a search under the
same rules walked the body, and `safeHere` holds there. `Navigator.nearEnds = false` gives the behaviour before, for
the tests.

**The wording** (`commands-nav.ts dimensionWords`): `waypoint X is in the End, not in the overworld (!overworld
first)`, not `in the the_end`.

### How `!test goto` counts a goto

`skills/test/series.ts`. A goto run is arrived only when its reply says so: `arrived at`, no failure line, and the
feet within 2.5 of the goal cell's floor centre (the height included) or the reply's note says how far the walk
stopped (the perch, beside and near-end notes end `stopped D blocks from it`, or `block` for 1, and a closing bracket
in `arrived next to`). A failure reply with the body within
2.5, or `goto: stopped short`, is its own end, `short`, counted in the summary line (`0/1 arrived, 1 short`) and in the
record's `end`. The record has `reply` (`ok`, `fail` or null) and `replyDistance` (the distance the reply states). (An
earlier rule counted any end within 2.5 as arrived, the note not read: a run ending 1.1 from a portal's cell with
`goto: unreachable (budget ...)` counted arrived.)

To see the near end on any world: `!goto` a portal block's cell, or a cell in the air over a single block that stands
in a hole too wide to jump.

### The bench oracle

`nav/bench/oracle.ts`. An exhaustive search, no time or node limit, written apart from the planner (it reads the
bench's voxel palette, not the terrain classes): walk, jump, the doors, drops (harmless within 3, deeper within the fall
budget, into water within 3), parkour over 1 and 2 gaps, swimming on the surface and diving within the air (a goal
under water only with air straight over its water column, as the planner has it), the dig moves (traverse, ascend,
descend) under every break rule, the dig-out of water, and pillaring only with `place` lifted; no block placed inside
the protected base. States carry (dug, damage, wet) labels with Pareto dominance; the goal's floor is never dug and no
move stands on a cell its own path dug. `verdict` runs it under the owner's rules (cumulative fall budget 12, 12 digs),
then with each rule lifted alone, then all: `reachable`, `rule` (with the rules that open it alone) or `world`. It is
checked against the planner (unit test nav-reach-oracle: hand cases for each rule and class, 80 random pairs plain and
60 that need the rules, the planner with 3 M nodes and the oracle agree on every one). The oracle digs at no extra
cost, so the long dig search digs about twice what the oracle's way does (p90 2.25 x).

### The reach bench

`scripts/reach-bench.ts`. Seeded worlds of nine classes (`nav/bench/worlds.ts`): hills and cliffs, ravines, worm caves,
water (lakes, rivers, flooded caves), lava, builds (houses with and without doors, a fenced field, a brick compound and
a bedrock vault in a protected base), pits and towers, unknown (goals 100 to 180 blocks out, 4 chunks loaded round the
body, no coarse layer) and long trips (200 to 330 blocks, the coarse layer; the oracle needs about 4 GB a world). Each
pair runs the REAL navigator closed loop (`test/unit/skills/reach-sim.ts`: a World fed chunk packets round the body,
the worker with the live budgets scaled by `--speed`, the coarse layer over a world cache, the session's dig way,
protection, avoidance and fall policy; the closed loop ticks on while the skill's goto is pending, and swims up and
retries after a goto that ended under water), and is scored against the oracle: arrived, the verdict, time, damage,
digs, the reply, the cause and whether it agrees, and a stranded check on every end (the body cannot get back to its
start without a hurting fall while it could from there before the run, its own placed blocks diggable). The headline
is the false unreachables: pairs the oracle reaches under the owner's rules that the navigator gave up on. Each pair
runs to the bench's cap of 6600 ticks at most.

    node scripts/reach-bench.ts [--classes hills,caves] [--worlds 18] [--jobs 6] [--speed 1.25] [--out f.jsonl]
    node scripts/reach-bench.ts --only pits:3:10 --detail      # one pair: the oracle's witness and the nav log
    node scripts/reach-bench.ts --config live|r1 [--place on|off] [--break on|off] [--dig-penalty n] [--speed 1] [--beside]
    node scripts/reach-bench.ts --fixture incident [--pairs cave-entry,...] [--repeat 3] [--config live] [--detail]

(The script is `bot/scripts/reach-bench.ts`, run from `bot/`.)

- `--config live`: the live settings, `allowBreak` on, `allowPlace` off (`--place on`: the settings before, 2
  cobblestone and 64 dirt carried), `digPenalty` 500, sprint, a pickaxe; the oracle with the same moves
  (`LIVE_RULES`). `--place`, `--break`, `--dig-penalty` change one switch alone. `--config r1` (the default): both
  off, `digPenalty` 60, nothing to place (the first measured configuration). `--beside`: every goto with `beside`, as
  `!goto` passes it.
- `--speed`: the worker's budgets as a share of the owner's Mac (an M4). The default 1.25 is this PC's calibration
  (about 140 000 nodes in a 2000 ms search); `--speed 1` on the Mac through `scripts/mac-run.mjs` is the live
  wall-clock budgets as the bot runs them there (2000 ms a search, 500 ms a corridor: about 130 000 nodes). A bot run
  on the Mac's efficiency cores (launchd `ProcessType Background`) expanded 28 000 to 100 000 nodes in the 2000 ms,
  about 0.35 of the bench's (incident 2 reproduced on a PC only at `--speed 0.35`); it runs on the performance cores.
  A Mac loaded by two benches and a test series bought about 58 000 nodes in 2 s. The long pairs' corridors are
  planned under a 500 ms search limit (`search limit hit (500 ms)` in their logs), so their answers move with the
  machine's load.
- Fixtures (`nav/bench/fixture.ts`): a box of the bot's world cache as a bench world, kept out of the repository in
  `bot/fixtures-private/`; nothing of the place is in the repository. `--fixture incident` runs the incident fixtures
  (`incident-resume`, `incident-base`, `incident-slope`, `cave-entry`).
- The generators' liquids: `settleLiquid` lets the lava (3 blocks) and the water class's water (7) fall and spread as
  the server's does, before the pairs are picked (a generator once left lava cells with open air beside them, and lake
  water over air a worm had carved under the lake's floor; the game keeps neither).
- Bench artefacts: hills:16:1, the body freezes at the bench world's edge, where the physics has no blocks. One worker
  can run out of memory (a 6 GB heap) in the long class.

### The reach stations

`packs/truth/src/water-layout.ts` `R1_STATIONS`, built by `truth:water build`: `lavaRun` (a path through a lava floor
with two corners: walked unhurt), `tower3` (a 2 x 2 stone column 3 high: climbed by the dig way, the goal floor kept),
`vault` (a room sealed in bedrock: `world`), `brickRoom` (a closed stone-brick room: `rule:built`). The same geometry
runs in the bench's closed loop (unit test nav-reach-stations) and on bds-fly (e2e nav-reach).

### What the reach tests cover

| Test | Covers |
|---|---|
| `test/unit/skills/nav-reach.test.ts` | the cause words, `relaxOptions`, `rulesOnPath`, `sealedPocket`, the planner's own-dig rule, and this part's rules, stations and constants |
| `test/unit/skills/nav-reach-oracle.test.ts` | the oracle against the planner |
| `test/unit/skills/nav-reach-stations.test.ts` | the stations in the closed loop |
| `test/unit/skills/nav-r2.test.ts` | the live settings' fixes (the throwaway count; the waypoint marks in every mode have no guard test) |
| `test/unit/skills/nav-r3.test.ts` | long dig ways |
| `test/unit/skills/nav-r4.test.ts`, `test/e2e/nav-hostile-fall.test.ts` (bds-pve) | the fall hold, `hostileFallHp` |
| `test/unit/skills/nav-r5.test.ts`, `test/e2e/nav-perch.test.ts` (bds-pve) | perch starts, the settling wait, the shapes table (`R5_SHAPES_OUT`) |
| `test/unit/skills/nav-r6.test.ts`, `nav-perch.test.ts` goal cases | perch goals, column goals, the bowl |
| `test/unit/mv1.test.ts`, `test/e2e/nav-planter-corner.test.ts` (bds-home) | open trapdoor panels by direction, the walk past a planter of them (no jump), the panel sides on BDS |
| `test/unit/skills/nav-r7.test.ts`, `test/e2e/nav-low.test.ts` (bds-pve) | the held-low pose and its probes, low perches, block goals nobody stands in |
| `test/unit/skills/nav-r8.test.ts`, `test/e2e/nav-near.test.ts` (bds-pve) | cells no move enters, near ends, the answer |
| `test/e2e/nav-reach.test.ts` (bds-fly) | the four stations |
| `test/e2e/nav-water.test.ts` (bds-fly) | water ways |
| `test/e2e/nav-cave-entry.test.ts` (bds-fly) | the cave entry walk on a replica of a fixture's box (moved by a multiple of 16), read from `NAV_ENTRY_DIR`; skipped without the fixture |
| `test/e2e/nav-pillar.test.ts` (bds-fly) | `allowPlace` on: a plateau climbed by a pillar, a walled yard `rule:falls` |

`R5_OUT`, `R6_OUT`, `R7_OUT` write the rows of those tests' tables, to compare two trees; `REACH_SIM_BESIDE=1` gives
every goto of the closed loop `beside` (nav-r2, nav-r3, nav-r4, nav-digway and nav-reach run under it too).

## Following a path

Per tick, from `InputLoop.onBeforeStep` (the command applies to the same tick):

- **Legs**: the path is walked in legs that end before a node with an action (or at a door to close).
  The body stops on the leg's last node, the action runs, the next leg starts.
- **Aim** (pure pursuit): the farthest node up to 6 ahead that is reachable in a straight line on the
  same feet height (footprint half-width 0.31, sampled every 0.2 blocks, on cells standable at that
  height). Doorway cells are not standable for this check, so doors are approached head on.
- **Turn** towards the aim at most 30 degrees per tick; `forward` while the aim is within 50 degrees.
- **Jump** when on the ground, facing the step within 25 degrees and within 1.4 blocks of the next
  node (or pushing against it), and still below its feet height (a body that landed off-centre on the
  step walks on instead of jumping again).
- **Drops**: approach the edge at <= 0.12 blocks/tick, release forward in the air when the drift would
  carry past the landing centre.
- **Sprint** on straight walkable runs longer than 5 blocks, never within 3 blocks of a jump, a drop or
  a stop; a sprint ends by releasing forward for one tick (BDS keeps a sprint while forward is held). A turn of more
  than 15 degrees ends it. A sprint through one-block steps and turns of up to 40 degrees was measured and dropped: the
  body model's turn while moving is not close enough for a faster turn, and the server corrected such walks 3 to 32
  times (decision 0127 "Measured: sprinting through steps and turns").
- **No double taps**: `PressGuard` delays a forward re-press within 7 ticks of the previous one.
- **Stop**: release forward when the coasting distance covers the rest; done within 0.3 of the last
  node's centre and below 0.03 blocks/tick.

**Actions** (the navigator releases the movement keys and leaves yaw / pitch to the action):

| Action | Runs | Done when |
|---|---|---|
| dig | `actions.dig(p)` per cell in the plan's break order (the higher cell first); cells already free are skipped; the whole list is re-read after every dig (a cell a falling stack refilled under `allowGravityAbove` is dug again after `DIG_SETTLE_TICKS` 12, at most `DIG_REPEATS` 8 extra digs), and a dig node that also places (pillar under a lid) places next | every cell is free; a failure marks the cell not breakable and re-plans |
| dig-down | the dig action on the block under the feet; the follower then presses nothing until the body stands in the node (`downward` target: idle) | the body is on the ground in the cell below |
| sneak | no action: the follower holds sneak while the target is a `sneak` node (into, through and out of the low cells), so the body enters the gap already 1.49 high, and until the footprint is clear of the last low cell; sprint stays off for 10 ticks after | the next node is a plain walk |
| use (door / gate) | `actions.useBlock(p)` when the cell still blocks the move's axis; an iron door's opener instead (`useBlock(opener, { look: false })`, a plate: nothing, "Iron doors") | `crossing` along the axis is clear (40 ticks at most); with `closeDoors` a close is scheduled on the first node out of the door cell (a lever it flipped: always) |
| close | `actions.useBlock(p)` on that node (an iron door: its lever) | the door / gate blocks the axis again |
| place (pillar-up) | `actions.place(p, 'down')` from standing; the action jumps and clicks the top of the block below once the feet are above the cell (the PlaceSkill: jump tick 4, feet +1.17, 6 ticks per step) | the result is ok and the body stands on the new block; landing back at the old height is a failure |

Block updates at cells the running goto's actions change never trigger re-plans.

## Segments, re-planning and stuck handling

`Navigator`:

| Trigger | Action |
|---|---|
| start, or any re-plan below | main search from the body's node (sliced; the body waits, keys released) |
| a partial segment with fewer than `aheadNodes` (64) nodes left | plan-ahead from its last node, spliced on when ready (the leg runs on, no stop) |
| the end of a partial segment, no plan-ahead coming | re-plan (`partial`) |
| the main search ends at unloaded world with no progress (path of 1 node, `unknown`, not `limited`) | wait 10 ticks and plan again, up to `unloadedWaitTicks` (200) in a row: not a failure |
| `correct_player_move_prediction` (if `replanOnCorrection`), `set_entity_motion`, a teleport | re-plan (`correction`) once on the ground; while a leg is walked, first the path check ("Off the path"): standing in a node of the leg, the leg restarts there (no re-plan) |
| the body more than 3 blocks from the path, or more than 2 for over 20 ticks | re-plan (`off_path`), no failure |
| the body stands in a node past the follower's aim | the leg restarts at that node (skip-ahead), no re-plan |
| an action runs longer than its node's cost + 100 ticks | the action fails (`overrun`): failure + 1, blacklisted like a failed action, a dig cell not dug again this goto |
| `World.onBlockUpdate` within 1 block (x / z) and y - 1 .. y + 2 of a node not yet passed, whose movement signature (boxes, floor, liquid, danger, cost factor, roof, open ...) changed | invalidate, re-plan (`block`); updates that change nothing the planner reads (grass to dirt) only invalidate the cache |
| a section of a loaded column (re)placed by a chunk packet, or a column dropped (`ChunkStore.onSection` / `onColumnUnloaded`; a re-sent `level_chunk` replaces its column with a fresh unloaded one) | once on the next tick, the grid's caches are dropped (`NavGrid.clear`): a chunk re-sent after a teleport or a server-side fill carries changes that never came as block updates, and the grid had answered from the old blocks (the nav-digmoves cave course found its shaft column "already free" that way); no re-plan by itself |
| the move under way (straight line from the last node passed to the aim) takes more than 2 x its estimate + 10 ticks | re-plan (`timeout`), failure + 1 |
| no progress (remaining path not 0.05 shorter) for 40 ticks | re-plan (`stuck`), failure + 1 |
| an action fails or times out (dig 600 ticks per block, use / place 100) | re-plan (`action`), failure + 1; the cell is not dug / pillared in / opened again during this goto; after 2 failed places the goto plans without pillaring |
| a failure while the body is not on a safe node (in water / lava, airborne, no standable node) | retreat first: steer to the last safe node (forward, jump in water or against a wall) for up to 60 ticks |
| no standable node under the body, or the best node is the start (also a `no_progress` plan, no partial end 5+ blocks out) | wait 20 ticks, failure + 1 |
| the retry after a `no_progress` plan (all loaded) would start from the same node, by the same planner (worker / in-thread), with no block change the planner reads since (`worldGen`: block updates, re-sent sections) | `unreachable` at once, no search (without this rule the same 2-second search ran 3 times per goto, every 8 s for 15 minutes). Not after the 40 ms in-thread stand-in while the worker starts (its retry runs in the worker), not for a `runAway` from a moving threat, and not once a plan with a path came back in between. Changes outside `worldGen` do not count: mob avoidance costs, a new tool or more throwaway blocks (the next goto plans with them) |
| 3 failures | `unreachable` |
| the main search says `none`, or a `block` goal is a cell nobody can stand in | `unreachable` at once |
| `HELD_CORRECTIONS` (20) corrections in a row at about one spot, none while a dig or a placement runs ("A walk the server holds in place") | `corrected` at once |
| the last `HELD_GOTOS` (3) gotos from where the body stands all ended held there ("A walk the server holds in place") | the same result at once, no plan |

### Partial-path end

Ported from Baritone's `AbstractNodeCostSearch` / `AStarPathFinder`, `nav/baritone/bestSoFar.ts`, LGPL-3.0. A search
that stops at its budget (or touched unloaded world) keeps 7 bests, best k scored `h + g / k + trap` for k in 1.5, 2,
2.5, 3, 4, 5, 10 (`h` the goal heuristic, `g` the path ticks, `trap` the irreversible-drop penalty; a best is
replaced only by a score lower by more than 0.01). The path ends at the first best (lowest k) more
than 5 blocks (straight line, y included) from the start; with none, the result is `partial`, the
start node alone, `reason: 'no_progress'`, which the navigator counts as a failed plan (the "best node
is the start" row above; the blacklist as before) instead of walking 1 to 4 blocks and re-planning.
While no best is 5+ blocks out (Baritone's `failing`), a search runs on past `maxNodes` up to 4 x it
(Baritone's failure / primary timeout, 2 000 / 500 ms); `maxMs` stays the hard cap.

With the one node with the lowest `h + trap` as the end, the bot walked into the base of a U wall and every plan from
there ended where it stood; the higher coefficients pick a node round the corner. The trade: k 1.5
prefers cheap progress, so a node-limited search past the mouth of a long open dead-end corridor
pointing at the goal can end at its far end; the next plan, from there, gets out: at 50 to 64 nodes the k 1.5 best of
a 12-long dead end pointing at the goal is its far end, walked to and back (+12 ticks, about 8 %), while at 16 / 32
nodes the old scoring's unreachable becomes ok. `g` already includes the drop penalty, so `trap` counts once more on
top of `g / k`. The bests are updated at expansion (Baritone: at relax): a partial path can end one move short of
Baritone's (only closed nodes win), `failing` clears one expansion later, and a best always carries its final
`g`. The 4 x extension also changes non-partial outcomes: a search that used to stop `partial` at
`maxNodes` can end `found`, or `none` (open set emptied), and `none` makes the navigator answer
`unreachable` at once instead of counting failures. Navigator effects: a `no_progress` result with
`unknown` and not `limited` takes the wait-for-chunks branch; a start-only worker interim is ignored
(the body stands until the final answer); a `maxMs`-cut search that only got within 5 blocks
counts as a failure. Not taken from Baritone: its time budgets (ours are `maxNodes` / `maxMs`), the
static cut-off of the last 10 % of a partial path (`pathCutoffFactor`), the bests updated when a
neighbour is relaxed (ours: when a node is expanded), `MIN_IMPROVEMENT` for re-opening nodes (found
paths are unchanged).

### Off the path

Ported from Baritone's `PathExecutor`, `nav/baritone/executor.ts`, LGPL-3.0; `NavigatorOptions.offPath`, default on
(`false` switches the checks off). Per tick, before the follower steers, and only while it walks (not during an
action: dig, use, place; not while the body is in the air: a jump, a fall, an irreversible drop, a knock; not in
water, on a swim / climb / parkour / pillar target, a parkour run-up, a glide):

- **Distance from the path**: to the polyline of node centres at feet height, from 8 nodes behind the
  last node passed to 16 past the aim (Baritone `closestPathPos`: to every block centre of the whole
  path). More than `MAX_MAX_DIST_FROM_PATH` (3) blocks: re-plan at once (`off_path`). More than
  `MAX_DIST_FROM_PATH` (2): "possibly off path", re-plan once that has held for more than 20 ticks
  (`offPathGraceTicks`; Baritone's `MAX_TICKS_AWAY` is 200: a body that is coming back is within 2
  blocks again in a few ticks, one the follower walks parallel to the path (see "Known gaps", the aim
  runaway) never comes back, and the stuck detector is 40). Not a failure; a pending re-plan of
  another reason is kept.
- **Skip-ahead**: the body stands (cell, feet within 0.6, a walk / diag / jump / drop node) in a node
  past the follower's aim (within 64): the leg restarts there (Baritone's "Skipping forward", which
  starts at pathPosition + 3; our aim is already the farthest node the follower walks to).
- **The path check after an event**: a correction (with `replanOnCorrection`), a knock
  (`set_entity_motion`) or a teleport while a leg is walked on the ground does not re-plan at once:
  from the next tick, once the body stands (in the air: up to 20 ticks; in water: at once), a body
  standing in a node of the leg behind the last node passed or past the aim restarts the leg there
  (Baritone: snap `pathPosition` back after a lag teleport, forward after a push), one between them
  walks on; a body in no node of the leg, or in water, re-plans (`correction`). The check
  runs before the tick's re-plan, so that re-plan is not a tick late. A knock re-plans at once
  unless its estimated landing (flight x 0.91 per tick, gravity, then the ground slide, flat
  ground assumed) is within 1 block of the leg and not in a liquid. Events re-plan at once during an
  action, a retreat, a main search, a glide, in water, and on a swim / climb / parkour / pillar target
  or a parkour run-up (a re-plan there on the next tick).
- **Overrun**: an action (dig, use, place) failing once it has run longer than its node's planned cost
  + 100 ticks (Baritone: `ticksOnCurrent > cost + movementTimeoutTicks`; `overrun` option `{ factor 1,
  margin 100 }`): re-plan (`overrun`), failure + 1, the action cell blacklisted as a failed action is,
  and the next dig cell not dug again in this goto (as a failed dig). Checked only while no action call
  is pending (the Digger times out on its own estimate, 1.5 x) and not when the last dig just
  succeeded: in practice between two digs of one node. For n cells the dig node's cost is the sum of
  their break times + 60 n (`digPenalty`) + the walk, so the budget is that + 100. Use and place keep
  their 100-tick timeouts (always shorter). Walking moves keep the per-move timeout (2 x the estimate +
  10, `timeout`): shorter than Baritone's cost + 100 for every move up to 90 ticks.
- **Dig timeout**: the navigator's dig timeout (600 ticks per cell) aborts the Digger's job
  (`NavigatorOptions.cancelDig`, BotSkills wires `Digger.cancel`); without it the abandoned job made the
  next dig answer `busy`.
- **Break times**: the planner's break times use the Digger's tool filter (`NavigatorOptions.toolOk`,
  BotSkills wires `Digger.toolOk`: worn tools count as an empty hand), in-thread and in the
  worker (the navigator sends the worker the filtered hotbar), so a dig is priced with the tool the
  Digger will use.

Report: `offPath` (re-plans), `skips`, `snaps` (legs restarted after an event), `overruns`. On BDS every displacement
of the body arrives as an event (a correction, `set_entity_motion`, a teleport), so the per-tick off-path re-plan is a
safety net there (a push the movement model does not explain while `replanOnCorrection` is off; a follower that
drifts); what BDS shows is the snap: one re-plan fewer, the same ticks (an in-thread re-plan of a 40-node path costs
about a tick). Measured: decision 0043 "Measured: off-path checks".

Not taken from Baritone: its per-tick cost re-check of the next 5 movements (`costVerificationLookahead`,
`maxCostIncrease`: ours re-plans on block updates near the path), the pause while the next segment's
search could backtrack (`shouldPause`), the sprint rules (ours are measured), the trim of walked path
history (`maxPathHistoryLength` 300 / `pathHistoryCutoffAmount` 50: our checks read a bounded window,
the path array of one goto is not trimmed).

### The body inside a block

Decision [0126](../decisions/0126-fire-escape-and-held-witch.md). A block whose box is where the body is (a `/fill`
over the cell it stands in, a block placed into the body, a falling block landed on it) leaves the goto no node to start
from (`no standable node`, three failures about 1 s apart, then `unreachable`), and nothing moves until the server
pushes the body out. A live server freed the body after about 12 s; a flat test server never did, and the same scene
with a witch 8 off was a death in 5 of 5 ([../pve.md](../pve.md) "A witch fought for the work and not dead").

`Navigator.digInside`, before the failure is counted: with the dig way on (the default, `digWay`) or a goto that
digs anyway (`allowBreak`), the block in the body's feet cell (a box higher than the feet stand: not a slab stood on),
else in its head cell, is dug, under the dig way's rules: natural terrain only unless the goto digs anyway, nothing the
break rules refuse (a liquid beside it, a gravity block over it, the protected area). At most `INSIDE_DIG_MAX` 2 a
goto, no failure counted while it digs, the goto then plans from the freed cell (`goto: the body is inside iron_ore at
... (no node to start from): digging it out`). A built block or the dig way off: no dig, the goto fails as above. Unit:
`nav-shut-in.test.ts` (the ore filled into the feet cell, a built block, the dig way off); e2e: `early-mine.test.ts`
`witchlive`.

### A walk the server holds in place

Decision [0072](../decisions/0072-reachability.md) "Addendum: a walk the server holds in place (2026-12-04)";
`nav/held.ts`. A model with air where the server has a block (a falling gravel it never saw land:
[../world-model.md](../world-model.md) "Blocks the server says are wrong") lets the prediction fall into that cell or
walk through it, and the server puts the body back every few ticks. Before, the goto planned again after every
correction until its budget without progress ran out (`timeout`), and the callers' loops sent the next goto from the
same spot: on the Realm one goto ran 6 000 ticks with 526 corrections, 74 container walks of a park at home timed out
after 802 ticks each, and the build's walks failed `no standable node` 1 276 times, for 68 minutes in all. Three rules,
each counted against what the server did, never a clock a long honest walk could hit:

1. **Ask for the blocks.** A goto with no standable node where the body stands (not in water or lava, after the
   settle wait of an airborne body) asks the world model for the blocks round it again (`NavWorld.repair`), once a
   goto, and plans again 10 ticks later with no failure counted. An answer that changed blocks (`NavWorld.onRepaired`)
   makes the goto plan again on them and forgets the held spot (3).
2. **Held in a goto** (`HeldRun`): `HELD_CORRECTIONS` (20) corrections in a row, each within `HELD_GAP_TICKS` (60) of
   the one before and within `HELD_NEAR_XZ` (1) / `HELD_NEAR_Y` (1.5) blocks of the run's first, end the goto
   `corrected` (`the server kept moving the bot back`) with `the server held me at X,Y,Z: N corrections in a row over S
   s with no step forward`. The server's positions are the progress: whatever the prediction walked between two
   corrections the next one undid. Corrections while a dig or a placement runs are not counted (the work is progress
   where the body stands); a correction elsewhere, or 3 s without one, starts a new run.
3. **Held across gotos** (`HeldSpots`, `Navigator.heldSpots`): a goto that ended `corrected`, or `unreachable` after a
   `no standable node` failure, with the body ending under `HELD_MOVE` (2) blocks from where it started, counts for that
   spot (where it ends, not the farthest it got: the prediction runs ahead between two corrections).
   After `HELD_GOTOS` (3) in a row the next goto that starts there ends at its first tick with the last one's reason
   and `every walk from X,Y,Z has failed the same way: N in a row over S s (why); the next real try in T s, or at once
   when a block near me changes` (`GotoReport.heldRefused`; no goal is blacklisted for it). One real try is let through
   `HELD_RETRY_TICKS` (1 200) after the last; a block change the planner reads within `HELD_BLOCK_NEAR` (4) of the
   spot, an answer that changed blocks, a goto from there that arrives or ends 2 blocks away, or a goto that
   starts elsewhere forgets the spot. A goal within 1.5 blocks of the body is never refused. The first refusal after a
   real try is logged; the next ones (a caller's loop may send many) only at debug.

The callers get a plain end at once instead of a walk that never ends: the miner, collect, the build's fetch round
and the park at home see `corrected` (not retried as a `timeout` is) or the refusal, and their own bounds take it from
there. `Navigator.heldEnds = false` is the behaviour before (tests). Unit: `nav-held.test.ts`; e2e:
`nav-falling.test.ts`.

### A walk keeps to its way

Decision [0088](../decisions/0088-a-walk-keeps-to-its-way.md); `nav/way.ts`, `Navigator.keepWay`, `onRejoinResult`,
`onKeepResult`. A goto that knows a whole way walks it to the end. It does not plan partial ways and change its mind. A
re-plan from a new position does not turn the body round onto another way unless that way is clearly shorter. A goto
taken up again after the guard goes on along the way it was on.

**Why** (decision 0088 "Context"). Walks from a flight's landing at a cave's mouth to goals deep in the cave went
farther than the landing probe's path, turned back to the landing, or wandered. The closed loop over a world-cache
extract of the cave (the reach bench's, `walk-way-bench.ts`, the live settings and budgets) explains each:

- **Farther is mostly another unit.** The goto's end line counts every tick's 3D motion: the stair steps up and down,
  the sway round the corners. The probe counts the polyline of its node centres. With nothing in the way, the walk's
  own path was 0.93 to 0.99 of the probe's, in the probe's unit; its motion was 1.26 to 1.37 of it. The plan-by-plan
  line below prints the blocks of each plan's path in the probe's unit.
- **The turn back and the wander come from hostiles round the way.** Their costs (`avoidance.ts`) pushed the walk's
  first full search past its budget (2.5 s). It ended partial, 14 nodes out. The plan-ahead from there had its smaller
  budget. It took the best partial end it had, 160 nodes down a side passage, and the next plan came back. The probe
  plans with no hostile costs, so it had the whole way.
- **The dive that timed out.** See the dive item under the rules below.

**The rules.**

- **A handed way** (`GotoOptions.way`): the flight's walk after a landing hands the goto the landing probe's path
  (docs/dev/flight.md "The walk after a landing takes the probe's way").
  - When the body stands on one of its nodes, the goto walks it from that node with no search. On a node means the
    feet are within `WAY_ON_H` 1 by the plane (its cell, or the centre of the next) and `WAY_ON_V` 0.6 by height (its
    level, the skip-ahead's number). Not a level off: a body 1 block over a node that is left by a drop of 3
    falls 4 and is hurt. With 1.1 here, a walk resumed beside its way on the cave took 1 HP in every run.
  - When the body is off the way but within `REJOIN_MAX` 8 blocks of it, a rejoin search runs in-thread. Its goal is
    any node of the way from the nearest one plus the distance, rounded up, to `WAY_AHEAD` 48 nodes past the last node
    passed. Its budget is `REJOIN_NODES` 6000 nodes and `REJOIN_MS` 120 ms. The way is walked on from the node it
    reaches.
  - Farther off, or when a node of the way can no longer be stood on (`wayBroken`: a block placed on it, a floor
    dug out), the goto plans afresh, as before.

  A handed way that is a partial path takes the walk's own plan from the way's end.
- **The search beside the way.** Once a handed or resumed way is taken at the start, the goto's ordinary search runs
  beside it, as the final answer runs beside a worker's interim answer.
  - Its plan replaces the way only when it is clearly shorter: shorter in blocks of path than the way's rest by
    `KEEP_MARGIN` 0.2 of it, and by at least `KEEP_MIN_BLOCKS` 8 blocks. It must also have no more actions (digs,
    opens) than the way.
  - When it is clearly shorter, it is spliced in where the two meet. If they do not meet, the goto re-plans from where
    the body is.
  - Why 20 %: the walk's own plans and the probe's differ by 3 to 8 % in blocks on the same ground. The probe plans
    with no surface preference and no long falls, and the walk's own plans change from search to search with their
    budget. 20 % is over twice that, so the two never take turns.
  - Why 8 blocks: on a short way, 20 % is a few blocks. The moves' own costs (a diagonal against two straights, a drop
    against a stair) make that either way.
- **Resumed.** An interrupted goto that was walking a kept way (handed or its own) remembers the rest of it for
  `RESUME_KEEP_MS` 180000 ms (3 minutes: a guard fight, a meal). The goto that `GotoProcess` asks again with `resume`
  after a pre-emption takes it as a handed way, for the same goal only. An arrival forgets it.
- **Dropped.** Any other re-plan drops the kept way and plans afresh, as before: a block changed on it, a move timed
  out, an action failed, the body stuck.
- **Its own way.** A goto's own plan that reaches the goal is kept too. After a correction or off_path it is walked on
  only when the body stands on one of its nodes, within `WAY_BACK` 4 nodes behind the last node passed to `WAY_AHEAD`
  48 ahead. Off it, the goto plans afresh, as before. A rejoin there makes a kink that the follower's pure pursuit cuts
  across, and that made a second off_path in the open (the nav-offpath shove case).
- **No corridor at the start under a handed way.** The coarse layer's corridor is asked only once the handed way is
  dropped. Its windows would cut the whole way into near goals.
- **One line a plan.** For a walk to a place (`block`, `xz`), every plan is one INFO line, for example
  `goto: plan (start, final) found, 104 nodes, 139.3 blocks, 47588 expanded, 1386 ms, ends ...`. The reason and the
  tag in brackets are one of `interim`, `final`, `ahead`, `rejoin`, `beside the way` or `the way`. The decisions are
  lines of their own:
  - `walking the handed way from node i of n`;
  - `rejoining it (nodes a to b of n)`;
  - `back onto its way at node j`;
  - `the fresh plan F blocks against the way's K ...: walking on along the way`;
  - `... clearly shorter, taken from there`;
  - `off its way by more than 8 blocks ... planning afresh`.
- **A drop beside lava.** The follower creeps off a 1-block drop with lava beside it, at 0.05 a tick, with forward
  presses spaced by the double-tap guard. That takes about 60 ticks, and the move timeout (2 x the estimate + 10) was
  34. The move timed out, and the retreat turned the body back onto the step it had left. `DROP_CREEP_TICKS` 30 is
  added to the move's estimate when the follower will creep into it (`Follower.creepsInto`). That makes it 94 ticks
  for a drop of 12.
- **The dive off a rim.** A body on dry ground at a pool's rim, over a `dive` node, sneaked (the sink rule for a body
  more than `DIVE_SINK` above the node). A sneaking body never steps off an edge, so the move timed out three times
  (seen live: `dive, est 8.0 ticks, timed out after 27 ticks`, from a spot the guard had left the body on).
  On dry ground the sink rule is skipped: the body walks off the rim and sinks once wet.

The trade: a handed way is the probe's, and the probe plans with no hostile costs. The body walks it past a hostile
that the walk's own plan would have gone round. The guard (`mobReflex`) deals with a hostile that comes close, and the
resumed walk goes on along the way. A handed way can be a little slower than the walk's own plan (the probe takes no
long falls: a stair of drops beside lava against the walk's own fall); not clearly longer, it is kept. A plain `!goto`
(no way handed) walks tick for tick as before. The search beside the way costs what the walk's own first search cost
(0.46 to 2.0 s in the worker, while the body walks); a rejoin 2 to 33 ms in-thread. A probe that runs out of its budget
hands no way, and the walk plans as before. Measured (offline, on a server, on the Realm): decision 0088 "Measured".

How to see it on any world: the log's `walk: from the landing cell along the landing probe's way (N nodes, B blocks)`,
one `goto: plan (...)` line a plan, and `walking the resumed way` after a fight.

### A near walk has a bound

Decision record: [../decisions/0127-benchmark-fixes.md](../decisions/0127-benchmark-fixes.md). Some walks are worth a
short way only: the walk to an item on the ground (collect/collect.ts, the miner's and the wood job's pickups) and the
walk to a stand cell by a tree (tree/feller.ts, the cells it fells from and the foot of a pillar). Such a walk passes
`GotoOptions.maxWay` = `nearWay(from, to)` (nav/nearway.ts): 3 x the straight line + 16 blocks, at least 24. The
navigator turns it into the planner's `PathOptions.maxCost` (the bound in blocks x the walk's cost a block, the sprint's
when the walk sprints) and the search expands no node whose cost from the start is over it.

**Why.** A goal no short way reaches (an item on the leaves, a sapling caught in a canopy, a stand cell behind the
trunk's last log, an item on a ledge) was searched for in the whole loaded world. The search ran until it touched an
unloaded chunk (130 000 to 200 000 nodes, 0.7 to 1.3 s), ended "no progress" with `unknown` set, and the navigator took
that for unloaded world in the way: it waited and searched again every 10 ticks, up to the goto's own timeout (the
collect's 300 ticks, the feller's 600). The benchmark's wood job (`!get oak_log 64`, docs/benchmarks.md) spent 6 181 of
its 8 989 ticks in such timeouts on one spot and 1 792 to 3 139 on three others; iron mining lost 426 ticks on one spot.
A player does not walk 200 blocks round for a sapling.

**What it does.** Within the bound the search is exhaustive and touches no unloaded world, so a goal out of reach ends
`none` and the goto `unreachable` within a few ticks (the closed-loop test: under 60 ticks, where the same goto without
the bound walked about 100 blocks round a wall). The callers already handle `unreachable`: the collect skips the item
(the gather walks to it again once it moved, when the leaves under it decayed: docs/dev/wood.md "Collect"); the feller tries its next stand cell, then the pillar. A goal a
short way reaches is found as before (the same path: the bound is above its cost). A walk to anything far (a `!goto`, a
tree 40 blocks off, the miner's walk to an ore) has no bound.

The sky price and the avoidance prices are never counted against the bound (Track DR2). Every node under a roof costs
`underground` (6 ticks) more and every node near a hostile its avoidance price (`PathOptions.cellCost`, up to 80 a
source; a mob below a floor within its height window counts too): a short walk through a roofed room with mobs in a
cave under it spent its whole bound on prices and planned `none`, then the next step of the ladder found the same way
(a room shut by an iron door 6 blocks off: `none` after 1 179 nodes, then found; a two-storey house's ladder 20 blocks
off: `none` after 1 078 nodes, then an unbounded walk). `Nodes.pp` sums both prices along the way and the bound's test
takes it off `g`; the prices still choose between ways inside the bound.

**After a closed level.** Decision record: [../decisions/0163-enchanting-and-brewing.md](../decisions/0163-enchanting-and-brewing.md)
"Addendum: water a level down". When the plain walk (level 0) or the dig way (level 1) ended an exhaustive `none` that
touched no unloaded world and hit no budget, the way to the goal is closed where the bot can walk; the falls that hurt
(level 2) are the last thing left, and a way down that hurts is worth a near way only. So level 2 then searches within
`PathOptions.maxRange`: a disc round the bot's column of radius `nearWay(bot, goal)` (the same 3 x the straight line +
16 blocks, at least 24). It is a horizontal range, not a cost: a fall that hurts costs its blocks plus 400 a hit point
while the dig way is on (`DIG_WAY_HP_COST`), so a cost bound would cut off the very drops this level is for. Without it, a
goal nobody could stand by (water sunk in a floor in the air: a `!brew` on the Realm) took level 2 through the whole
world below: 391 593 nodes, then 4 x the budget into unloaded chunks (1 214 456 nodes), then 264 197, about 15 s, before
`unreachable`. With it the same case (the guard test in nav-digway.test.ts) ends `unreachable` in 3 plans of under
20 000 nodes each, none touching unloaded world. A walk that passes its own `maxWay` keeps that bound instead.

**A block found near the body.** Decision record: [../decisions/0072-reachability.md](../decisions/0072-reachability.md)
point 74. The walks to an enchanting table, an anvil, a brewing stand, the mending table, a crafting table, a stash
or farm chest and a villager pass `nearBlockBound(body, block)`: `maxWay` = `nearWay` to the block's centre within
`NEAR_BLOCK_MAX = 48` blocks, no bound farther. Their failure lines say why with `nearWalk` / `nearWalkWhy`: an
`unreachable` under the bound is `no way of N blocks or less gets there: clear a way to it, or bring me closer`. A
block in a closed room 6 off: 9 692 nodes and 11 ticks instead of 1.9 to 3.3 M nodes and up to the walk's timeout.

**A spot up high** (Track RF29). A bounded search that touches unloaded world or meets its budget still answers
`partial`, and its walk goes to the plan's end. For a goal over a floor the body reaches (a torch spot in a tower top
with no stairs) that end is the floor under it: on the Realm a `!light` walk went 110 blocks in 20 s, 4 plans, and
ended 15 blocks under the spot. `GotoOptions.partialUnder` (the light walks: `SPOT_UNDER`, the hand's reach 4) ends
the goto `unreachable` at once when a plan that does not reach the goal ends more than that under the goal's block
(`the nearest a plan gets is 15 blocks under the goal (x, y, z)`). The light probe reads its own `partial` the same
way and says `none` (commands-light.ts `lightProbe`). The case: rf29.test.ts "RF29 3".

### Farmland

**No drop onto farmland** (Track RF37). The farm's walks (`GotoOptions.avoidFarmlandDrops`) set
`PathOptions.farmlandNoDrops`: a move falling more than `FARMLAND_SAFE_FALL` (0.75) onto farmland, or a jump, parkour or
swim-out landing on it (an up-jump that falls 0.75 or less from its apex excepted), is no move at all. A price is no
guard for these walks: the goal is tested before the bound, so a walk to a goal one terrace down took a priced drop
when nothing else was near (on the Realm 2 cells trampled in one `!farm` run). The farmer plans a way with the drop
priced only to find where its one step down lands (`FarmPlanOptions.drops`, docs/dev/farming.md "Terraced fields"), and
walks to the take-off and onto the landing itself.

**A landing on farmland** (Track RF38). Every other walk sets `PathOptions.farmlandDropCost` (the navigator's
`FARMLAND_DROP_COST`, 200 ticks, about 56 blocks of sprint; it crosses to the planner worker): the same moves (a fall of
more than 0.75 onto farmland, a jump, parkour or swim-out landing on it, `landsTrampling`) cost that much more. With no
rule at all (Track RF37 removed the price with the farm's last resort) a `!home go` from the top of a terraced field
trampled a cell on the Realm. The price goes to the avoidance part of the cost (`pp`, as the sky and the hostiles'
prices), never counted against a walk's bound, so a walk whose bound is under 200 ticks can still land when that is its
only way, and the goal's own cell weighs it as much as any cell past it: a goal on the landing cell is not reached by the
landing while a way round within 200 ticks exists, the same choice as for a goal beyond (unit rf38: three goals, the
landing cell, the next row and one past the field, all take the way round 24 blocks long; with the way round 120 blocks
long the two goals on the field land). Measured on BDS 1 in 4 one-terrace falls onto farmland trample whatever the pace, and the
farmland watch (docs/dev/farming.md "Terraced fields") tills and plants a cell the walk trampled, so the price buys a
short way round, not any detour.

**A step that lands where planned** (Track RF40, `GotoOptions.creepDrops`, follower.ts `DROP_CREEP`). The drop rule
lets go of forward once the body's speed is over 0.12 blocks a tick, but that speed is the velocity left after the
ground's friction (0.546 of the tick's move): 0.118 at walking pace, so a walk steps off a ledge at full pace (0.211
a tick on BDS) and touches down 1.11 past the edge, in the cell past the one planned, every time (the farm's step down
a terrace on the Realm: 225 planned, 224 landed). With `creepDrops` forward is pressed on the ledge only while the move
after the press stays at `DROP_CREEP` 0.11 or less: the body leaves the ledge at almost no speed as its box clears it
and touches down 0.33 past the edge (32 of 32 on BDS), 9 to 16 ticks slower; the move's timeout counts the creep
(`creepsInto`, `DROP_CREEP_TICKS`). Only the farm's step down sets it.

### A short walk that digs

Decision record: [../decisions/0072-reachability.md](../decisions/0072-reachability.md) "Addendum: a short walk that
digs". A goto that digs anyway (`allowBreak`: the miner's walks to ore, a `!goto` with the setting on) at a dig price
above the dig way's `DIG_WAY_PRICE` (the owner's `digPenalty` over 60) towards a goal near the body plans in two short
steps before the plain search (`navigator.ts shortStep`, `onMainResult`;
`digway.ts shortDigOptions`):

1. **The walk within the near bound.** The level's own search with `PathOptions.maxCost` = `nearWay(start, goal)`
   (nav/nearway.ts: 3 x the straight line + 16 blocks, at least 24) of walking. Within it the search is exhaustive and
   small (9 to 2 500 nodes measured); a way it finds is the best way there is (nothing cheaper lies outside the bound),
   so a walk round, or a dig the level's price allows within it, is taken as before.
2. **The short dig search.** When that found nothing: the level's moves, rules and falls with a dug block priced at
   most the dig way's `DIG_WAY_PRICE` (60), the heuristic weighted `SHORT_DIG_WEIGHT = 4`, no node farther than the
   same bound from the start's column (`maxRange`), `SHORT_DIG_SCALE = 0.25` of the main budget. Only a whole way is
   walked (a partial end of a search that digs cheaply digs into the way, as with the long dig search).

When the goal is near: its nearest member (`goalDistance`: the nearest cell of an `any`) within `SHORT_DIG_GOAL = 16`
blocks of the start node, and loaded. Not for a goto with its own bound (`maxWay`, the falls' range after a closed
level), towards a corridor waypoint, after an open way, for the long dig search or a near end's search. From a start
node where both steps found nothing (once a goto; a way they found that fails as it is walked is planned again with
them from where the body stands), the plain search and its ladder run as before
(the bigger search, the long dig search, the levels), so a goal with no way at all ends with the same result and the
same words as without the steps. Their interim answers are not walked. The log says `goto: no walk to the goal ... the
short dig search` and `goto: the short dig search found a way (N nodes, D block(s) to dig, E expanded)`; the goto's
report counts them (`shortDigPlans`). `Navigator.shortDigs = false` is the behaviour before (tests). At a dig price of
60 or less (the setting's default) the plain search digs a short way within its budget and the steps never run: the
weighted dig search's ways are worse there (on bds-dig the mine e2e's stone block at 60 took 94 to 97 s with them
against 87 s without, 29 blocks placed against 16).

**Why.** At the owner's dig price (500) an ore in a wall a few blocks off costs thousands of ticks to dig to; the
heuristic prices a block at a walk's 3.6 ticks, so the plain search expands every node cheaper than the dug way
first: the whole loaded world. It is cut by its budget, and a goal that near gives no partial end 5 blocks from the
start (`MIN_DIST_PATH`), so the ladder's bigger search and the long dig search follow: on the Realm 2 to 10 s for
walks of 3 to 12 blocks. The measurements: the decision's "Measured: a short walk that digs".

A goal a walk of the near bound does not reach but a longer walk does (a pit's far side round a ravine) is now dug to
at the dig way's price instead of walked round at the owner's: a walk 3 times the straight line and more is not worth
it for something that near, the rule of "A near walk has a bound".

**The same pattern in a walk that digs nothing.** A goto without `allowBreak` towards a cell it cannot reach has no
partial end either and searches the whole loaded world before it answers (`unreachable`). The miner's and the
quarry's climb back up (skills/mine/tunnel.ts `climbTo`) walks first, then digs a staircase or pillars: the walk and
the pillar walk carry `maxWay` = `climbWay(from, top)`, the near bound plus `CLIMB_RISE_BLOCKS = 8` blocks a block of
height (a pillar's jump and place is about 5.3 blocks of walking). The bound also cuts the dig way's levels inside that
first walk (a dug block is priced far above a walked one), which before dug the few steps out of a shallow pit; so a
quarry's staircase of at most `DIG_WAY_MAX_BLOCKS` goes before the pillar, as that dig way did, and a longer one after
it. The miner's climbs pillar before any staircase (`pillarFirst`, the quicker climb): an ore job places the throwaway
blocks its walks picked up, and a job whose own drops are throwaway blocks mines the pillar's blocks first
(docs/dev/mining.md "Direct tunnels (`tunnel.ts`)" and "A kind whose drops a pillar places"). Measured on bds-dig
(the mine e2e's `realm` case): the walk up out of the pit before the staircase 1.22 to 1.29 M nodes and 17 to 20 s,
after 27 000 nodes and 0.5 to 0.7 s, with the same answer.

**A goal only a placed block reaches** (decision 0072 "Addendum: a goal only a placed block reaches"). A goto that may
not place (`allowPlace` off, or no throwaway blocks) towards a cell on a treetop, a post or a ledge one block over any
walk paid the whole ladder before it answered: the levels, the bigger search, the long dig search, then the "why"
search found the pillar in a few dozen nodes, then the open walk dug into the tree (on the Realm 69 s for a goal 4.6 to
7 blocks off). Each search proves "no way" only by expanding every node within its budget. `goalNeedsPlace`
(nav/reach.ts) proves it in a few thousand cells: a flood back from the goal's cells (`goalCells`) through every cell a
body could stand in with any block in it dug (on the block under it, or on a slab, a carpet, a hatch in it), from the
cells a move could come from: the next column up to a jump's rise below (1.25), up to 3 columns out level or lower
(a parkour lands level or lower), any height above (a drop), and the cells over it in its own column (a dig down). No
block but bedrock and barriers walls it; any fall is taken. Without a placed block the feet never rise more than a jump
above a floor that is there already (a dig only takes blocks away), so when the flood meets neither the start nor an
unloaded or cached cell, and finds no water, ladder, vine, scaffolding, powder snow or slime block on its way (a swim, a
climb or a bounce rises without a floor), no plan of any level reaches the goal. It stops at `PLACE_MAX_NODES = 4096`
nodes or `PLACE_MAX_READS = 400000` cells read and then cannot tell. An island ringed by lava is such a goal too (only
a block placed over the lava reaches it), proved even where the plain search touches the world's edge.

The navigator (`placeEnd`, beside the sealed-goal check of point 73) asks it where a main plan found no way (the short
walk step's `none`, an exhaustive `none`, no progress with the budget spent) and at the near end's `no way nearer`,
once a start node, never towards a corridor waypoint or a goal that moves, never for a goto with `allowPlace`. Proved:
no bigger search, long dig search, level or open walk (`stepExplain` skips an open walk whose way used a place); the
goto gives up with the answer the ladder would give, the same result kind and words (`giveUp`: the "why" searches of a
`!goto`, `rule place`). A goto that stands as near as it gets (`beside`, `nearEnds`) walks as near as a near walk gets
first: its next plans look for the node nearest the goal (`nearEnd`) within the near walk's bound (`maxCost` from
`nearWay`), exhaustive and small, once from each start node, and the near end then answers where that leaves the body
(`stopped near X: ... cannot be reached: the rest needs a block placed, and a goto places none; ...` within reach,
`goto: stopped short (...)` farther). The log says `goto: no way without a placed block (...): ... (N cells it could be
reached from), and this goto places none`; the report counts the flood's nodes (`placeOnly`). `Navigator.placeEnds =
false` is the behaviour before (tests). Far from the cell the answer is the near end's too where the near walk ends
within NEAR_END (before, `unreachable` when the last walk had ended farther). What it gives up: a near end the old
ladder reached by a walk longer than the near bound.

## Long trips: the coarse layer

Decision [0066](../decisions/0066-coarse-layer.md). A goto whose goal is farther than `coarseMin` (96 blocks, straight
line; 0 = off) first asks the coarse layer ([../coarse.md](../coarse.md), `bot/src/skills/coarse`) for a corridor: a
search over the open space of every chunk the bot has ever seen (the world cache, underground included) that finds the
cave entrance 400 blocks back or the way round a ravine, which no segment of the planner above can see. The navigator
then plans towards the corridor's waypoints a window at a time (`nav/corridor.ts`: the farthest within 32 blocks of
corridor, as a `near` goal; the goto's own goal once the rest is short), re-plans the corridor when chunks near it
change or a waypoint cannot be reached (its opening is marked failed for 30 minutes), and falls back to everything
above when there is no corridor. The report has `corridor` (requests, status, waypoints passed and failed).

## Compute

Decision [0023](../decisions/0023-planner-worker.md). The question was whether the bot uses the host's compute or is
held to the server's tick. In-thread, A* runs on the main thread, sliced at 8 ms per 50 ms tick, a main plan (the body
stands and waits) 40 ms / 20 000 nodes, a plan-ahead 100 ms / 20 000 nodes. The navigator plans in a `worker_threads`
Worker with much bigger budgets, and the main thread only forwards the world to it.

```
main thread                                         planner worker (nav/worker.ts, same file)
 ChunkStore events ── column loaded ──┐              MirrorWorld (worker-grid.ts)
                   ── section re-sent ┤  MirrorOps     loaded sections (layer 0 copies)
                   ── block set ──────┼─ batched ──▶   BlockInfo per state id (each once)
                   ── column unloaded ┤  per turn      cached column summaries (corridor)
 WorldCache ───── summaries (corridor)┘              NavGrid ─▶ PathSearch (same code)
 Navigator ── plan(start, goal, options, generation) ──▶ 25 ms slices, messages between slices
          ◀── interim (best partial after mainMs) ────── peek()
          ◀── result (PathResult) ────────────────────── step()
```

| Piece | What |
|---|---|
| `nav/worker-grid.ts` | `MirrorWorld`: applies `MirrorOp`s (world bounds, BlockInfos, columns, sections, unloads, block changes, cached summaries) and exposes a `TerrainSource` that answers like `worldSource(world)`: loaded columns from the section copies (same `Layer` class), unknown runtime ids as `unknown` solid blocks, unloaded columns from the cache stand-ins, `columnTop` the same way. |
| `nav/worker.ts` | `PlannerClient` (main thread): subscribes to the chunk store, copies layer 0 of each section of a column that finishes loading (palette, runtime ids, index array: copied, the main thread keeps its own), sends the BlockInfo of each state id the first time a palette or block change references it, batches ops per event-loop turn (`setImmediate`), sends the initial snapshot of the loaded columns 5 ms per 5 ms timer, and the world cache's summaries of the unloaded columns within 1 chunk of the lines from the start to the goal's points (radius 4 chunks for goals without a place) before a request (6 ms per tick, at most 10 ticks of waiting). `WorkerSearch`: the navigator's handle (`step()` like `PathSearch.step`, `takeInterim()`, `cancel()`). The worker side (`runPlannerWorker`): one search at a time in 25 ms slices, the interim answer once `interimMs` of search has passed. |
| `nav/navigator.ts` | `attachPlanner(world, { threads })`, `plannerThreads()` read every tick (the worker starts and stops with it), `newSearch` (worker when ready and the options cross threads, else `PathSearch` in-thread), `stepSearch` (interim, upgrade, stale check, fallback), `onUpgradeResult` (splice). |

**Budgets** (`workerBudgets`, `NavigatorOptions`): main plan 500 000 nodes / 2 000 ms, plan-ahead
60 000 nodes / 300 ms; `path.maxNodes` / `path.maxMs` override both kinds, as in-thread. The
in-thread fallback keeps the small budgets (`mainMs` 40, `segmentMs` 100, `segmentNodes` 20 000).

**The body never waits longer than in-thread.** A main plan that is not done after `mainMs` (40 ms of
search) sends `PathSearch.peek()`, the best partial path so far; the navigator walks it (plan record
`interim`) while the search goes on. The final answer (`upgrade`) is spliced in at the first node of
the remaining interim path (from the last node passed, or the node of a running action) that it also
visits; without one, a `found` answer re-plans from where the body is (reason `upgrade`), a partial
one leaves the interim path (its end plans ahead as before). Plan-aheads have no interim: the body
keeps walking the current segment. Searches that finish within 40 ms have no interim answer at all.

**Stale answers.** Every block change whose movement signature differs gets a generation number
(`noteChange`); a worker answer requested before a change within the re-plan distance of its path
(1 block sideways, y - 1 .. y + 2) is dropped: a main plan re-plans (`block`), a plan-ahead restarts.

**Fallbacks.** In-thread planning while the worker is not ready (start-up: about 180 ms to the first
`ready` on bds-move; the initial snapshot; 1 s after a crash), for options the worker cannot rebuild
(a custom `path.breakTicks`; a `cellCost` that is not the survival kit's avoidance, whose function
carries its sources and costs), for `navigator.plan()` and the other one-off planners (mining probe,
tests), and when the worker has not answered within the budget + 2 s. A crash is logged once (WARN),
the worker restarts after 1 s, at most 5 times. Break times: the hotbar is sent with each request and
`chooseTool` runs in the worker. The world cache records which cells the planner read from cached
columns (a column that loads later announces the cells that changed as block updates, so a running
goto re-plans): the client reads the cells around each worker path on the main thread for that.

**Setting**: `plannerThreads` (0..1, default 1; `!set plannerThreads 0` plans in-thread). Wired in
`tasks/registry.ts` for the afk task; tests call `nav.attachPlanner(world)`. One thread: the navigator runs one search
at a time. Measured (worker against in-thread on the same terrain, the forwarding's cost, the mirror's agreement):
decision 0023 "Measured".

### Worker threads and V8's wasm code GC

[Decision 0089](../decisions/0089-worker-threads-without-wasm-code-gc.md). Every Worker the bot starts (the planner,
the route worker, the cave proof, the cave benches) goes through `startWorker` in `bot/src/threads.ts`, never
`new Worker` (a unit test, `threads.test.ts`, looks for it in `src` and `scripts`). On Node 24 (V8 13.x) it first
turns V8's wasm code GC off for the process (`--no-wasm-code-gc` through `v8.setFlagsFromString`, once).

Why: a worker runs WebAssembly while it loads its sources, because Node strips the types of each `.ts` file with
amaro (swc compiled to wasm): a worker on the planner's file compiles 759 wasm functions, one on a `.js` file none.
Node 24's V8 shares the wasm-to-JS import wrappers between all threads of the process. When a worker ends, its
wrappers die; the code GC frees them on one thread while another thread, tiering a wrapper up as it strips its own
sources, frees the same wrapper again, and V8 aborts the process (SIGTRAP, `# Check failed: end > addr.` or
`jit_page_->allocations_.erase(addr) == 1`, the stack through `Runtime_TierUpWasmToJSWrapper` and
`WasmImportWrapperCache::Free`). V8 fixed it in 9b8ca54d5a; Node 22 and Node 25+ do not abort; Node 24 has no
release with the backport yet (nodejs/node#66366, #66376). With the code GC off nothing frees a wrapper under another
thread. The unit tests hit it most: the closed-loop simulator (`reach-sim.ts`) starts and ends a planner worker for
every walk. On the test host the navigator files lost a worker in 3 of 16 runs with the guard off (all
three in `nav-r7`) and in 0 of 40 with it. The live bot keeps its planner, but ends a worker when a `!fly route`
shortcut proof is done (the route worker may be starting then), when `plannerThreads` goes to 0 and back, after a
crash and when the task stops: the same race, rarer.

What it costs (test host): dead wasm code stays allocated until its module goes (about 2 MB more after 20 workers);
a planner worker's start and end takes about 5 ms more (95 against 91 ms, +5 %); the searches are JavaScript and do
not change (the reach bench at the live settings: 161 of 161 pairs the same, ticks -0.06 %). Remove the guard when
Node 24 ships the backport (`wasmCodeGcRaces` in `threads.ts`). `BEDROCKBOT_WASM_CODE_GC=on` leaves V8's default, to
measure the race.

## Goals

Decision 0013. `Goal` (block, near, xz) is what older callers switch over; `NavGoal` adds the composite, Y-level,
run-away and surface goals, and `Navigator.goto` / `BotSkills.goto` / `plan` take any of them. A goal is a predicate on
a node (feet cell + feet height) and an estimate in blocks (`GoalTest.done` / `h`, nav/goals.ts).

| Goal | Done when | Heuristic |
|---|---|---|
| `block {p}` | the feet cell is p | `columnH`: octile to p's column, levels to p.y |
| `near {p, r}` | feet within r of p (3D) | octile - r |
| `xz {x, z}` | any cell of the column | octile |
| `any {goals}` | some member is done; `member()` says which (the first) | min over the members |
| `getToBlock {p, reach = 4.5, face = true}` | the feet cell is in one of the 8 columns around p with p at the feet or the head (feet cell y or y - 1) or, with `high` 1 (the default), one level under the feet beside it (feet cell y + 1: water sunk in a floor, a chest set into it), or right on top of p, or 2 below it; p within `reach` (eye to the closest point, plus the server's corner limit: `checkReach`, docs/digging.md); and when p has an exposed face at all (a neighbour that is not a full cube), one such face turned to the eye. From the 4 sides, on top or below, that face borders the cell the bot stands in; from a diagonal the eye sees two side faces, which walls or glass may cover. `low` (default 1) lets a side cell's feet be up to `low` blocks below p (home logistics uses 3: chests on stacks and pillars); `high` 0 leaves out the level above (an item's pickup box does not reach down a level: the collect's walks, the navigator's own beside goals) | `columnH`: octile - sqrt 2, levels to p.y - max(low, 2) .. p.y + 1 |
| `yLevel {y}` | the feet cell's y is y | difference in y |
| `runAway {from, r}` | at least r (horizontally, from the cell centre) from every threat; `from` is a point, points, or a function read at every plan | r - distance to the nearest threat |
| `surface` | sky above the head (`NavGrid.skyTop`, the sky-column cache) and the feet no more than a step (0.5625) below the local ground: the 25th percentile of the column tops in the 7 x 7 columns around, + 1. A 1 x 1 to 3 x 3 pit or a ravine floor is below it, the foot of a cliff or a tree is not | the rise to the local ground |

`twoBlocks` / `threeBlocks` (the miner's goals, decision 0043) use `columnH` too, the levels to their feet range
(p.y - 1 / p.y - 2 .. p.y).

**Levels** (`columnH`): the heuristic of a goal at a known height is max(octile, levels) plus, beyond `FREE_LEVELS`
(4), the levels priced like a staircase into the ground (`levelWeights` from the search's costs: down
`fall[1] + landing + underground` = 13 ticks, up `jump - walk` = 5.4 ticks, over `walk`; Baritone's GoalBlock adds GoalYLevel's
FALL_N_BLOCKS_COST / JUMP_ONE_BLOCK_COST the same way). Within 4 levels the heuristic stays admissible (no move costs
less than `walk` per level: a 3-block drop walk + 9 + 2, a ladder 5, a jump 9), so the short-range choices stay optimal
(the staircase over a 3-block drop, the stairs over a pillar). With octile only (no y part), a body straight above a
goal scored 0 and every node around it worse, so a search cut short by its budget had no partial end 5+ blocks out
(`no_progress`): a miner over an ore 13 blocks down failed its 64-member composites 3 x 2 s every 8 s for 15 minutes,
and `!goto` to the foot of a hand-dug staircase 119 levels down walked the surface to the column over the goal
(decision 0013 "Measured"). Callers without costs (goto.ts remaining distance, the blame of an `any` member) get unit
weights.

`goto` with an `any` goal reports the member reached in `report.reached` (`{ index, goal }`, the index
into `goal.goals`). A `runAway` whose `from` is a function is checked again when the path ends: if the
threat has followed, the navigator plans on (until `timeoutTicks`). PvE flee (tasks/pve.ts) can use it instead of its
"12 blocks away" point:

```ts
skills.goto({ type: 'runAway', from: () => (threat.alive ? entityFeet(threat) : undefined), r: 16 }, { timeoutTicks: 400, sprint: true });
```

`!top` (chat/commands-nav.ts) runs `{ type: 'surface' }` with `allowPlace` (pillars up with
throwaway blocks). Measured on bds-move (any, getToBlock, yLevel, runAway, surface): decision 0013 "Measured".

## Blacklist

`Navigator.blacklist` (nav/blacklist.ts, Baritone's blacklist; decision 0013): a key that failed `blacklistFailures`
(3) times is skipped for `blacklistTicks` (6000, 5 min of the navigator's ticks), then forgotten;
failures more than 6000 ticks apart never add up, and a success clears the count.

| Key | Counted when | Effect |
|---|---|---|
| `b:x,y,z` (block / near / getToBlock target), `xz:x,z`, `y:Y` | a goto with that goal ends `unreachable` or `timeout`; for an `any`: all its members when the last main search was exhaustive (`none`), else the member the body was heading for (lowest estimate) | the goal is refused at once (`blacklisted`), an `any` drops the member (listed in `report.skipped`) |
| `dig:x,y,z`, `place:x,y,z`, `use:x,y,z` | a dig / pillar place / door use at that cell fails or times out (every goto) | the planner never digs that cell (`noBreak`), pillars there or opens that door (`PathOptions.noAction`) |

Goals are counted and consulted only for `any` and `getToBlock` goals by default (targets of work:
logs, chests, ores), or with `{ blacklist: true }` in the goto options (`NavGotoOptions`); plain
block / near / xz gotos (home, shelter, `!goto`) never are, so a blocked home is never skipped.
`report.blacklisted` lists the keys a goto put on the list. The tree finder (`findTrees`:
`TreeOptions.skip`) starts no tree from a blacklisted log and drops a tree whose every log is
blacklisted; the feller skips blacklisted logs and counts one failure for a log no stand cell could
be reached for (or whose dig failed 3 times), so after 3 failed fells a gather stops walking back to
it. `!status` shows `blacklist <n>` (the afk task; its status JSON lists the entries). On bds-move a log in a glass
shell was blacklisted on its third failed goto and the next `any` over it and a free log reached the free one (decision
0013 "Measured").

## Status, the report and diagnostics

`BotSkills.status()`: health and food, the last 20 health drops (`falling: true` with `fallDistance`
when the body landed from more than 3 blocks within the 20 ticks before), corrections, knockback
motions, teleports, inWater / inLava, the last goto. `skills.falls.last` / `stats` for the
clutch (docs/movement.md "Falls and the water bucket clutch").

The goto report (`skills.status().lastGoto`) has each plan (reason, tick, status, nodes, expanded, ms,
slices), segments, corrections, motions, stuck and move timeouts, failures, distance, sprint ticks,
`maxTickMs` (longest tick in the navigator, planning included), `planMs`, action counts, retreats and
ticks waited for unloaded chunks; the off-path counts (`offPath`, `skips`, `snaps`, `overruns`), `closeFailed`,
`reached` and `skipped` of an `any`, `blacklisted`, `corridor`, `why`.

**The log line of an unreachable goto.** A goto that ends `unreachable` without walking a segment logs one WARN line
(an INFO line, a step, when the caller tries another way after it: `GotoOptions.retried`, set by the mine's climb back
up and its walk back along its own way, where a pillar or a staircase follows):
`goto unreachable without a segment: feet (x, y, z)[ airborne], in <block[states]>, on <block>,
start node x,y,z feet f | none, goal {...}, why <reason>, plans <reason:status/nodes/expanded/ms ...>`.
Reasons: `no path (exhaustive search, n nodes expanded)` (with 1 node expanded: `: no move
from the start x,y,z feet f: +x: <cells> ; -x: ...; +z: ...; -z: ...`, `explainStart`: per cardinal
direction the cells from one below to two above the node's level, each `blocked (<block>)`,
`doorway feet f`, `unloaded` or `feet f rise r` with `> 1.25`, `(jump)` or `(no head room in a..b)`),
`the start node is not standable`,
`no progress possible (no node closer to the goal than the start | no partial end 5+ blocks from
the start (`no_progress`); n expanded[, search limit hit][, touched unloaded world])`, `no standable node at (...)`,
`goal cell x,y,z (<block>) is not standable`.

## Tests

| Test | What |
|---|---|
| `test/unit/skills/terrain.test.ts` | shapes, classification, the physics BlockQuery |
| `test/unit/skills/physics-terrain.test.ts` | slabs, fences, carpets, ice, water, sprint rules, knockback |
| `test/unit/skills/physics-terrain-v2.test.ts` | door panels (the measured rule of the use skill), door / gate / trapdoor classes, fence and pane arms, walking along a connected fence, `crossing`, the sky cache |
| `test/unit/skills/astar.test.ts` | stand rules, every v1 move with tick costs, limits, corner rule, liquids, leaves, partial paths, `locateNode`, the 1000-path benchmark |
| `test/unit/skills/nav-sim.test.ts` | closed loop without a server: flat goals, sprint, stairs, drops, slabs, pools, lava, a wall built mid-path, stuck -> unreachable, timeout, cancel, 20 goals on a hilly world |
| `test/unit/skills/nav-v2.test.ts` | closed loop, v2: tick costs, the cave hill and the pit (also with 12-node segments), irreversible drops, 290 blocks in many spliced segments without stopping, sliced searches, unloaded world, irrelevant block updates, move timeouts, a knock into a pool (re-planned from the water), dig-through (and its safety rules), pillar-up out of a pit and onto a plateau, doors and gates (opened, closed behind) with fake actions |
| `test/e2e/nav-flat`, `nav-hill`, `nav-long`, `nav-wall`, `nav-knockback` | v1 suites, still green on v2 |
| `test/e2e/nav-costs.test.ts` | ticks per block / step / drop vs the cost table |
| `test/unit/skills/stairs.test.ts` | stairs per direction, upside down, corners, the 1.26.60 runtime ids; slabs, carpets, farmland, dirt paths, snow layers; stairs walks and jumps in the planner; `locateNode` on fractional feet; closed-loop staircase up / down with 0 jumps; starts on a stairs low half / a slab; block goal in a stairs cell; the no-segment WARN line |
| `test/e2e/nav-stairs.test.ts` | 1.26.60 stairs resolved; 6-step oak staircase up and down with 0 jumps (vs full-block steps); 3 stairs to a platform with allowPlace off / on (nothing placed); stairs facing away; carpet / farmland / dirt path / snow / slab lane; starts on a stairs low half and on a slab |
| `test/e2e/nav-surface.test.ts` | cave hill (surface only), pit on the line (never entered) |
| `test/e2e/nav-cross.test.ts` | 200-block cross-country: 0 corrections, no tick over 100 ms |
| `test/e2e/nav-dig.test.ts` | dirt wall: walked around without `allowBreak`, dug with it |
| `test/e2e/nav-fence.test.ts` | fence line: never collided with |
| `test/e2e/nav-place.test.ts` | pillar-up (cliff, pit) and door / gate; skipped with a message until the navigator has `place` / `useBlock` actions |
| `test/unit/skills/nav-goals.test.ts` | goal predicates and heuristics; closed loop: any over 10 logs, getToBlock (visible face), yLevel, runAway (also from a moving threat), surface (shaft with pillaring, cave); the blacklist (counting, expiry, keys, a walled log skipped by the next any, blame of an any member, dig cells) |
| `test/unit/skills/tree-blacklist.test.ts` | the tree finder and the feller skip blacklisted logs; 3 failed fells blacklist an unreachable log |
| `test/unit/skills/nav-partial.test.ts` | partial-path ends: the ported bests (constants, scores, MIN_IMPROVEMENT, MIN_DIST_PATH), node-limited ends next to a U wall, in a dead-end corridor and on open ground, `no_progress`, closed loops round a U and a cup with 100 to 200-node budgets |
| `test/e2e/nav-partial.test.ts` | a truth-built U wall with `path.maxNodes` 100: the first plan partial, the goal reached (worker and in-thread) |
| `test/unit/skills/nav-digmoves.test.ts` | the moves that dig: per dig move the break set and order, the cost against the rule set, the refusals (water beside, a gravity block above with and without `allowGravityAbove`, the protected area, a built block, the floor under the feet, a falling block over a head-room cell, the shaft rules: liquid / dripstone below, gravity over the head, the world floor, no floor below, the throwaway budget), the `moves` switches, the goal-below gate; sneak-through (a top-slab ceiling: 8 sneak nodes at `sneakWalk`, a carpet under it closes the lane, a goal and a start under the ceiling); closed loops with fake actions (dig-down x 2, a descend-dig into the shaft column then dig-downs, ascend with head-room breaks, descend with a break, pillar under a lid, the sneak passage with the 1.49 sneak box); a dig-heavy goto with the worker-sized budget keeps every tick under 100 ms |
| `test/e2e/nav-digmoves.test.ts` | the moves that dig, bds-bari, planner worker attached: a tunnel through a roofed dirt hill, a shaft down to a cave beside a lava pocket, a cliff under a lintel, a goal 8 blocks inside stone, a gravel-topped barrier (refused, then dug with `allowGravityAbove`), a 1.5-high passage under top slabs crossed sneaking; each with the "before" plan (dig-through only) |
| `test/unit/skills/nav-offpath.test.ts` | off the path: the ported executor rules (constants, distance from the path, states, overrun, nodeAt / skipAhead); closed loops: a 3.2-block shove re-plans within 2 ticks, 1.5 and a 2.5 that comes back do not, a body held 2.5 off re-plans after the grace, a push forward along a zigzag skips ahead, a teleport onto a later node snaps (without the checks it re-plans), a teleport off the path re-plans, knocks on / off the leg, in a parkour run-up and into water (no later than without the checks), an overrun between two digs, a dig timeout cancelling the digger, 20 hilly goals with no off-path re-plans |
| `test/e2e/nav-offpath.test.ts` | truth tp 3 blocks sideways off a 30-block lane, and forward onto a later node of a zigzag, checks off and on |
| `test/unit/skills/nav-held.test.ts` | a walk the server holds in place: 20 corrections at one spot end a goto `corrected`, a walk corrected along its way arrives, 3 held gotos from one spot make the next end at once (a block changed near it, the retry time, a free walk), failures for another reason never count; a body in a gravel the model kept in its cell asks for the blocks once and arrives |
| `test/e2e/nav-falling.test.ts` | a body on a gravel that fell into a hole under it, a walk through a gravel column that falls across its way, each `before` / `repair` / `after`; the column with the model left wrong and the held bounds on: `corrected`, then the gotos after it from that spot |
| `test/unit/skills/nav-heuristic.test.ts` | heuristic weights 1 / 1.5 / 3.563 on 20 dig-heavy queries (measurement; `NAV_HEURISTIC_BENCH=1`) |
| `test/unit/skills/nav-way.test.ts` | a walk keeps to its way: the helpers (blocks, a node on the way and its window, the nearest node, a broken node, "clearly shorter", the found ways' lookup); closed loops through a wall with gaps: a handed way walked with no search and kept against a fresh plan that is not clearly shorter, replaced by one that is, not walked from a far start or with a node built over, rejoined after a teleport 4 to 6 off, the own way after a teleport planned afresh, beyond `REJOIN_MAX` planned afresh, a resume after a cancel (on or rejoined, through the same gap); the plan INFO line; the dive off a pool's rim (no sneak, in the water within 20 ticks) and in water (still sneaks); the creep into a drop beside lava; guards (the guide and the decision name the constants with their values, no place of the owner's world) |
| `test/e2e/nav-way.test.ts` (any server with the truth pack's `cave` command, `FLY_BDS_PORT` / `FLY_BDS_CONTAINER`) | a walk keeps to its way: a private world-cache extract of a cave rebuilt (skipped without it), the landing probe from the cave's mouth, then the goto to each goal before (no kept way) and after (the probe's way handed), `NAV_WAY_GUARD=1` with the walk interrupted at 0.3 of the way and resumed; blocks walked against the probe, turns back, plans, seconds, damage |
| `test/unit/skills/nav-worker.test.ts` | the worker's mirror vs the main grid on 200 random cells (loaded, after block updates and a re-sent column, cached after an unload); 20 random start / goal pairs in a real worker thread vs in-thread (same status, cost, expansions); the navigator walking an interim answer and splicing in the final one; a crash logged once, its search failed, the worker restarted; the rule strip (every helper rule compared between the mirror and the main grid); 20 dig-heavy pairs (goals 3 blocks inside the stone, `allowBreak`, `allowPlace` / `throwaway` and `allowGravityAbove` varied): identical status, cost, expansions, path length and break sets; the worker plans under water as the thread does (dive nodes, the air budget) |
| `test/unit/skills/nav-baritone-helper.test.ts` | the shared rule set, one test per rule (see "Rules"), the planner's dig cost against `getMiningDurationTicks`, the grid's stand rules against `canWalkOn` / `canWalkThrough` |
| `test/e2e/nav-rules.test.ts` | bds-bari: magma strip, berry bushes, ice over lava, gravel over a dig (and the control without it), soul sand, slabs and stairs (see "Rules") |
| `test/e2e/nav-compute.test.ts` | worker vs in-thread on the same terrain: the house walk (1 segment, 0 corrections), 120 blocks of the cross-country course, 120 blocks through staggered walls (fewer plans, no partial segments with the worker), a sealed goal 100 blocks away with allowPlace (a 300 000+ node search, navigator tick under 20 ms) |
| `test/e2e/nav-goals.test.ts` | any over 10 logs, getToBlock, yLevel, runAway, surface from a 4-deep shaft, a log walled in glass blacklisted after 3 failures and skipped by the next any |
| `test/unit/skills/nav-variety.test.ts` | movement variety: the measured water / climbing / sneak-edge physics; planner swims a river (never below the surface), swimming off, ladder up and down, vines, 1- and 2-block gaps (never over lava or a deep drop), ladder cells passable and scaffolding an obstacle; closed loops: river, ladder up and down, vine wall, both gaps, a 1-wide bridge (no fall) |
| `test/e2e/nav-swim.test.ts` | a 6-wide river (0 corrections, health 20), an 18-block lane (swim ticks per block), a 1-deep ditch |
| `test/unit/skills/nav-water.test.ts` | water: the water rules (air budget, air clock, in water / head under water, dive nodes, a point under the surface), the sneak physics; the planner over every `truth:water` station (pool2 on the surface only, pool6 from its floor, the column, the waterfall, the lip refused and the step taken, the tunnel's sump and a 20-long one refused, a low-air start, `near` goals in and under water, never under a roof); closed loops over every station (air kept, 0 stuck) |
| `coarse.test.ts`, `follow.test.ts` (water cases) | walk corridors through a flooded cave 3 and 2 high, not 1; treading water in follow (settled, close, the bob's hysteresis, out of water, the target swimming off) |
| `test/unit/skills/nav-water-guards.test.ts` | the air budget keeps the SurfaceProcess out of a planned dive, the coarse swim price within the fine planner's water prices, the guide names every station and every water cost |
| `test/e2e/nav-water.test.ts` (bds-fly, `WATER_BDS_PORT` / `WATER_BDS_CONTAINER`) | every water station from its start, pool6 from its floor and to a point on its floor, a follow behind a second client moved through a pool; completion, ticks, air low-point, damage, corrections, the bot's water against the layout; the dig-out pools with the inventory set per run (`lipDirt` by hand, `lipStone` by hand: trapped, with a wooden pickaxe: dug, `bank3` by hand, `lipBuilt` with an iron pickaxe: trapped), blocks broken; the dig-way stations |
| `test/unit/skills/nav-digout.test.ts` | digging out of water: the step into a lip (from the surface only, its price), a stone lip by hand refused (no tool) and dug with a wooden pickaxe, a built rim, the protected area, the gravity rule (a sand lip dug, a 2-high sand bank refused), a near swim exit beats the dig and a far one does not, the stair up `bank3` without `allowBreak` (nothing dug off it, nothing dug from dry ground), the trapped report; closed loops (the dig's break conditions, the re-plan after the break, the stair, the trapped reason); guards (the guide and the decision name the constants with their values, the no-tool threshold between a wooden pickaxe and the hand on stone) |
| `test/unit/skills/nav-digway.test.ts`, `nav-shut-in.test.ts` | the dig way's levels and guards; shut in, the body inside a block |
| `test/e2e/nav-ladder.test.ts` | a 10-block ladder in a 1 x 1 shaft up and out, back down and out; a vine wall (climb ticks per block) |
| `test/e2e/nav-parkour.test.ts` | 1-block, 2-block and 2-block-1-lower gaps over a 4-deep pit with water, 20 crossings each (`PARKOUR_RUNS`); a 1-wide bridge with a turn, edge sneaking off / on (`BRIDGE_RUNS`) |
| `test/unit/skills/fall.test.ts` | long falls: the measured fall damage model (heights, soft landings, enchantments), the waterloggable table and the clutch target, the live policy, long drops in the planner (a 12-block plateau: none without a policy, the drop with its cost, refused over the budget / with maxDrop 1 / health unknown, Feather Falling, the staircase preferred, hay without a budget, the clutch drop, refused onto a top slab / in the no-water area / over clutchMax), the note on a refused fall, closed loops (the drop walked, the note at health 12, the clutch with a fake server), the scan's planner cost on 300 random paths; no plannable drop beyond the budget with a bucket, the clutch pricing and its tie, a ladder column, `acceptsDrop`, the drop re-checked before the step off (health 20 -> 12 on the way: no drop, the note), `shouldClutch` (margin, kill, creative, base, fight), no clutch through ladders / cobwebs / with Slow Falling, the guard bounded when the bucket never empties, finish on an exception and on dispose |
| `test/e2e/fall-long.test.ts` | bds-gaunt: a 12-block tower with no way down but the fall: walked and arrived (8 HP, the model's), and at health 12 unreachable with the note, twice each |
| `test/unit/skills/nav-irondoor.test.ts` | Track DR1: which openers count (support from the state, powered support, idle, the walk side, a plate under the body); the planner through a room's iron door with a button outside (a wall without `ironDoors`, and from inside), an opener only inside, plates on both sides, the airlock rule (no stop in a buttoned doorway), an iron trapdoor with its lever (a button is none); closed loops on a small redstone model (stone and wooden button pulses, a lever flipped back, plates in and out, a lever already on left alone, a button inside only, a lever that drives another door: flipped back, the way round through a wooden door, a hatch down and up, a hatch dropped through into water: the lever left on with a line) |
| `test/e2e/act-irondoor.test.ts` (bds-act) | Track DR1: a stone and a wooden button beside a room's iron door (the door's opening against the body clear of its cells), a lever flipped back, plates in and out, a button inside only (unreachable, no click), an iron trapdoor over a ladder with its lever; `DR1_TRACE=1` prints the keys and the body per tick |
| `test/unit/skills/nav-trapdoor.test.ts` | panels and `hatch` states; the planner down / up through a hatch for every facing and half (never out through the panel side), without `allowOpen`, open (no use), iron / `noAction` / `moves.trapdoor` false, the roof-layer hatch (down only), drops to a floor and into water, a panel in a doorway; closed loops with fake actions (open, closed behind, `closeTrapdoors` false) |
| `test/e2e/nav-hatch.test.ts` | bds-move: a farm-style hatch (walking-layer trapdoor, ladder to the floor layer, a 3-high room under it); clicks from the ladder while sneaking with an empty hand, a pickaxe, a sword, a block, a shulker box (raw: rejected with an item; UseSkill: opened); with a pickaxe, a block, a shulker box held: down and up twice each, both panel sides, opened and closed behind every time, no pillar or dig (allowPlace / allowBreak on) |
| `test/e2e/nav-trapdoor.test.ts` | bds-move: truth-built shafts under a platform: closed hatch down and up (panel opposite the ladder and on its side), open top-half hatch down and up with no action, the roof-layer hatch (down, no plan up), a ladderless hatch over a pool (fall of 8); 0 corrections |

The e2e tests use `bds-move` (udp/19146). The v1 layouts (`nav-worlds.ts`: `flat`, `hill`, `long`, `wall`)
have fixed areas; every v2 suite builds in its own random chunk-aligned area (`privateOrigin()`, x 2048
to 10 000, z -8000 to 8000), so two runs on one server never share terrain:

```sh
node scripts/bds.mjs --profile move up                       # from the repo root; `... pack` deploys the truth pack
cd bot
BDS_E2E=1 pnpm exec vitest run --project e2e test/e2e/nav-  # every nav suite, v1 and v2 (about 7 minutes)
BDS_E2E=1 pnpm exec vitest run --project e2e test/e2e/nav-cross --silent=false   # one suite, with its summary
```

Env: `MOVE_BDS_HOST`, `MOVE_BDS_PORT` (19146), `MOVE_BDS_CONTAINER` (`bds-move`), `MOVE_SEED` (random goals,
the cross-country layout; default 7), `MOVE_AREA=x,z` (pin a v2 suite's area to reproduce a run),
`MOVE_VERBOSE=1` (corrections, teleports, navigator decisions). `nav-rules` runs on bds-bari
(`node scripts/bds.mjs --profile bari up`, then `pack`; `BARI_BDS_HOST` / `BARI_BDS_PORT` 19206 /
`BARI_BDS_CONTAINER`), and the other nav suites run there too with `MOVE_BDS_PORT=19206 MOVE_BDS_CONTAINER=bds-bari`.

## Known gaps

Each in full, with its numbers, in the decision named.

- The follower's aim runs away on open straight runs: a body shoved sideways less than 2 blocks walks parallel to the
  path until the next turn or the leg's end (decision 0043 "Open points: pathfinding").
- No bridging; pillar-up needs a full-block floor; no descend by digging more than one block at a time, no dig of a
  diagonal's corner cells (decision 0043 "Open points: pathfinding").
- The goal-below gate: a same-level goal behind a built wall is not reached by digging under it (decision 0043
  "Open points: pathfinding").
- `allowGravityAbove` stays off: BDS sends no block update when a falling block lands (decision 0043 "Open points: pathfinding").
- The dig-down drop is server-timed: a vertical correction per shaft block in some runs (decision 0043 "Open points: pathfinding").
- Dig-heavy searches cost 10 to 20 us per expansion and need the worker's budget (decision 0043 "Open points: pathfinding").
- Soul sand and honey are only penalised by the planner, not slowed in the physics; honey stays a floor so a body on it
  has a start node; a body on magma or another hazard has none (decision 0043 "Open points: pathfinding").
- A partial-blocks lane gave a correction after stepping off the last slab (decision 0022 "Open points").
- A run of four 1-block terraces gave a correction after the last landing (decision 0009 "Open points").
- A hatch in the roof layer is down only; a closed trapdoor in a corridor is not toggled to walk through (decision 0048
  "Open points").
- Iron doors ("Iron doors"): only an opener touching the door (or through the block it is on) counts, no wire is
  traced; an iron trapdoor opens with a lever only; two buttoned iron doors in a row are a wall; a button's margin on a
  far server is its pulse less 10 ticks less the round trip.
- Swimming, ladders, parkour, water and digging out: the limits under "Movement variety", "Water" and its parts.
