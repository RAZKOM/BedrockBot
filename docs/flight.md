# Elytra flight

The bot flies with an elytra and firework rockets: it takes off, climbs once to the height its glide needs, glides to
the goal, lands on it (or near it and walks the rest) and puts its chestplate back on. `!goto` and `!come` fly by
themselves when the goal is far (200 blocks by default) and the kit is ready.

A trip of 300 blocks flies in 12 to 15 s against about 54 s of sprinting; 1 200 blocks take about 7 rockets and under a
minute. Every flight command is for the owner.

## What you need

- **An elytra**, worn or carried. Between flights the bot wears its chestplate and carries the elytra; it swaps them for
  a flight and back after. An elytra has 432 uses and wears one use a second in the air (below: "How far an elytra
  flies").
- **Firework rockets**, loose, or in a **fireworks box**: any shulker box that holds only rockets, or the box you name
  with `!fly box <slot 0..35>` (`!fly box` names the slot in the bot's hand, `!fly box none` forgets the name). The bot
  refills its hotbar from the box (it sets the box down beside it, opens it and picks it up again) when the hotbar holds
  fewer than `fireworksMin` (16) rockets: before a takeoff and after a landing, never in the air.
- The bot never drops, stores, unloads or builds with the kit. `!drop items` and `!drop all` keep it and say
  `kept the flight kit (elytra, 23 rockets, the fireworks box); !drop flightkit drops it`. `!drop flightkit` drops all
  of it, the worn elytra too.
- Carry a water bucket in the hotbar: an elytra that breaks in the air is a fall, and the bot places water under it.

## What to type

| Command | What it does |
|---|---|
| `!fly 120 70 -300` | fly there and land on that block |
| `!fly home`, `!fly <waypoint>`, `!fly <player>` | fly there, land near and walk the rest |
| `!fly stop` or `!land` | land now on the nearest safe ground; a `!fly` trip then ends there |
| `!stop` | stops the trip; a flight in the air still lands first (the chestplate then stays off) |
| `!fly status` | the kit and the flight under way (below) |
| `!fly box 12` / `!fly box none` | name the fireworks box in slot 12, or forget the name |
| `!goto`, `!come` | fly instead of walking when the goal is more than `flyMin` blocks away and the kit is ready |
| `!fly via cave_start cave_4 cave_end` | fly the named waypoints in order ("Flights from under the ground and in caves") |
| `!fly route cave [noshortcut]` | fly `cave_start`, `cave_1` .. `cave_N`, `cave_end` in order |
| `!rockets` / `!rockets 128` / `!rockets status` | get rockets up to `fireworksKeep` (64) or to a number (1 to 640) |
| `!elytra` / `!elytra status` | put on a better elytra now |
| `!repair` / `!repair status` | renew a worn elytra at an anvil ("Renewing an elytra at an anvil") |
| `!mend elytra` | gather experience until a Mending elytra is mended |
| `!learn cave_in` | record a flight you fly while the bot watches ("Learned paths") |

The bot's own trips home (at dawn, after a respawn, after a guard fight, a food job or branch mining) fly the same way
as `!goto`. A new `!goto`, `!come` or `!fly` while the bot is in the air turns the flight towards the new goal instead
of landing first. In plain words: "fly to me", "fly home", "land".

## What you see

- `flying (420 blocks; walking would be ~1 min)`: an automatic flight starts.
- `flying 980 blocks to 23 blocks from home, then walking`: the goal is no place to land; it lands near and walks.
- `flying to home (300 blocks, about 20 s, then walking 5 blocks; elytra 410/432 (on), 30 rockets (12 in the hotbar),
  box 64)`: a `!fly` starts.
- `walking 27 blocks to take off from X Y Z, then flying (420 blocks; walking would be ~1 min)`: no takeoff where it
  is; it walks to a better spot first.
- `flying on to <goal> (N blocks)`: a new command taken over in the air. In the last 15 blocks of a landing:
  `fly: too close to the landing to turn now; landing first, then going to <goal>`.
- The end: `landed at x y z, 0.0 from the aim (home); 4 rockets, 0 go-arounds, 50 s`, then `walked to <goal>` or
  `arrived at <goal>` when a walk follows.
- `fly: missed <goal> after N go-arounds; landed at x y z, N blocks from it; ...`: it came down off its spot. The log
  line `flight: ended (landed_off)` says why; `over the model's top` or `under the model's top` in it means a block the
  bot's map does not describe (a fence, a slab, an eave). Report that line whole.
- `fireworks low: 9 rockets left and the box is empty; give me more (drop them or !bring fireworks_rocket 64)`: said
  once when the rockets run low.

`!fly status` gives two lines:

```
fly: elytra 58/432 (on), 30 rockets (12 in the hotbar), box 64
fly: rockets: 30 at hand; the fireworks box holds 64; a 200-block flight burns about 1 (wants 2 at hand), a 1000-block one about 7 (wants 14 at hand)
```

The first line adds ` (worn: no flights)` or ` (set aside to be mended: no flights)`, `, box named: slot N`, and the
flight under way. The second says `no fireworks box (nothing refills the hotbar under fireworksMin 16)` when there is
none, and ` (N in my other boxes)` for rockets in other carried boxes; its first distance is `flyMin`.

## Rockets

A flight climbs once and glides; a rocket buys about 31 blocks of height, or 310 of glide. Rough costs: 300 blocks 2 to
3 rockets, 600 about 4, 1 200 about 7, 1 490 about 9 to 10. A trip often arrives a rocket's worth high and circles down
for 5 to 10 s: rockets come in whole climbs.

- **An automatic flight** (`!goto`, `!come`, a trip home, a build's trip) goes only when the rockets at hand (loose, in
  the fireworks box, in other carried boxes) are at least twice what it is expected to use: 300 blocks want 6, 600 want
  8, 1 000 want 14, 1 490 want 16. Short of that, the bot first crafts from what it carries (it never walks to storage
  for it). `!fly <goal>` flies with any rocket at all.
- **`fireworksMin`** is not a flight limit: it is when the box refills the hotbar, and when the bot asks you for more.
- **`!rockets`** gets rockets up to `fireworksKeep`, counted everywhere it carries them, cheapest first: rockets in the
  home chests (when the bot is at home), then crafting: 1 paper and 1 gunpowder make 3 rockets (no crafting table
  needed), from the inventory, the carried boxes or the home chests. Paper is made from sugar cane (3 cane, 3 paper)
  only when paper is short and a crafting table is carried or near. Crafted rockets go into the fireworks box. They are
  flight duration 1, the only recipe the server has: one climbs as far as two plain ones. With `flyKitBurn` on and
  crafted rockets, a flight's first line ends `; planned for rockets that burn 19 to 31 (flight duration 1) ticks`.
- Replies: `rockets: 40 of 64 carried; getting 24` (` (held: !resume)` when paused), then `rockets: 64 carried (60
  crafted, 6 paper from sugar cane, 60 into the fireworks box)`, or with `; N short of 64: <why>`;
  `rockets: 64 carried already (fireworksKeep 64)`; `rockets: 0 of 64 carried; 64 short: no gunpowder (carried, in the
  boxes or at home)`; `no rocket recipe yet (the server sends it at join)`.
- `!rockets status`: `rockets: 40 of 64 (12 loose, 28 in the fireworks box, 0 in other boxes; 0 at home); gunpowder 10
  carried, 0 in boxes, 0 at home; paper ...; sugar cane ...; a crafting table near or carried; autoRockets off; next:
  ...`. `!status` shows `rockets 40/64` (`rockets 0/64 (no gunpowder)` when short); the web panel has a `rockets` row.
- `!unload` keeps the materials for one refill to `fireworksKeep`: 22 paper and 22 gunpowder for 64, and sugar cane for
  the paper not carried.

### A walk instead of a flight is always explained

A trip farther than `flyMin` that walks says why, once (not again for 60 s):
`walking to home (612 blocks), not flying: 3 rockets at hand (loose, in the boxes) and the flight of 612 blocks needs
about 10`. Other reasons: `no elytra (I need one in the inventory or on my back)`, a worn elytra, `no firework rockets
(give me some, or a shulker box of them)`, a trip the elytra does not cover, the Nether, no room to set the box down
for a refill, a landing where the bot already is. The elytra is named before the rockets. Nothing is said with
`autoFly` off or under `flyMin`.

**No takeoff at a health a knock kills** (decision [0168](decisions/0168-no-takeoff-a-knock-kills.md)): under
`fleeHealth` (8), and never under 6 (with `fleeHealth` 0), no flight takes off. A trip walks and says `walking to
<goal> (300 blocks), not flying: health 3.0 is under 8: no takeoff (a knock at the takeoff or the landing would
kill)`; its walk looks again on the way and flies once the health is back. `!fly` ends with the same reason before
anything is moved. The elytra flee from a fight keeps its own rule.

## Taking off

The bot takes off where the sky is clear for `flyTakeoffRun` (12) blocks ahead. Where it is not, it tries in turn:
stepping off an edge (under an overhang, or a small platform: `flyLedgeTakeoff`), straight up an open column (a
clearing in trees, a shaft: `flyVerticalTakeoff`), a better spot within `flySiteSearch` (48) blocks that it walks to, a
floor it can walk to with a drop of 12 or more to step off, and a planned path out of a tight place (a room open on one
side with a 3-high ceiling, a hole) up to 32 blocks to the open sky (`flyRoute`).

- `fly: no open sky here (roof at y 72, 3 blocks up); walk outside first`: `!fly` under a roof.
- `fly: no open sky here (roof at y 72, 3 blocks up); walking towards <goal> and taking off outside`: `!goto` or
  `!come` under a roof; it walks and tries again every `flyRetryBlocks` (32) blocks.
- A long walk that did not fly looks again every `flyRecheckBlocks` (24) blocks, when it gets rockets and when it comes
  out from under a roof. It walks to a takeoff spot when walking the whole way would take `flyPreferRatio` (1.5) times
  longer.
- **Glide down**: a walk with no way down to a goal far below (at least `glideDownMinDrop` 10 blocks down and
  `glideDownMinDistance` 16 away) glides down with the elytra instead: `gliding down to <goal> (62 blocks, 40 down; the
  walk found no way; stepping off at x y z; ...)`, then walks the rest. It is tried only when the walk finds no way: a
  hurting drop that can be walked is walked.

## Landing

- `!fly <x y z>` lands on that block when the block is a good landing; `!fly home`, `!fly <waypoint>`, `!fly <player>`,
  `!goto` and `!come` land on the nearest good spot within `flyLandSearch` (48) blocks that has a walking path, and walk
  the rest. The log says `fly: landing 5 blocks from home (under the overhang), then walking`. At the end:
  `walked to <goal>`, or `fly: landed, but the walk to <goal> failed (...)`.
- It lands only on dry ground: never in water, on lava, cactus, magma, fire, a portal, berry bushes, powder snow, a
  wither rose, dripstone, a lily pad or scaffolding; never on a fence, a wall, a pane or a post; with `flyLandOver` on,
  never on a roof or a pillar top as an emergency landing.
- **How it comes down** (`flyLandStyle`): `flare` swoops up and settles; `brake` stops over the spot and sinks
  straight down; `auto` brakes where a flare cannot (a pillar top, a shaft, under a low roof). With roofs, trees or a
  hillside around the spot it flies in high over them and comes down straight (`flyLandOver`), a few seconds slower
  (3 to 6 s for the last blocks against 1 to 2). It sneaks through the touchdown so it does not slide off an edge; an
  exact `!fly` that slid more than 0.8 off the block walks back onto it. On a 3x3 platform it ends within about a block
  of the centre, unhurt.
- **Under an overhang**: it may land under a roof at least `flyHeadroom` (4) blocks over the feet and at most
  `flyOverhangDepth` (10) blocks in, flying in from the side.
- **Tight places** (`flyRoute`): an exact `!fly` onto a platform with another 2 blocks above it, a 1x1 or 2x1 hole, a
  1x1 shaft 10 deep, a cell under a roof 3 above or a pocket in a cliff face plans a flight path into it. Any cell of
  the same floor counts as on target. Refusing a cell that cannot be landed takes a few seconds.
- **Ground not loaded yet**: the bot circles high over the goal and looks again; after `flyHoldS` (30) seconds:
  `fly: no landing near <goal> after 30 s (its ground did not load or nothing walks there); landing on the nearest dry
  ground, then trying to walk`.
- **No walking path from anywhere near**: `fly: no landing spot near <goal> with a walking path (...); landing on dry
  ground at x y z, then trying to walk`.
- **The spot changed** (a block placed, water poured): `fly: the landing cell x y z is no longer landable (N blocks
  out): looking again`.
- **A missed approach** is flown again only when worth it: another approach costs about 7 s and a rocket, so the bot
  weighs it against the walk it saves and otherwise lands at once on another good spot. An exact `!fly x y z` goes
  around up to `flyGoArounds` (4) times, then `landed on the nearest dry ground at x y z (no landing near <goal>); ...`.
- **A cave under a mountain** (`flyWayDown`): a goal under a roof is flown to the cave's mouth under the open sky, not
  to the mountain top over it, and walked in from there. Without it, a landing given up says why at the end of its line:
  `the landing lies under a roof 22 over its floor, ... no flight comes down onto it (a landing needs the open sky over
  it, or a way in from the side)`. Turn `flyWayDown` on, or set a waypoint outside under the open sky.
- **Mobs** (`flyLandMobs`): no spot within 12 blocks of a creeper; spots near other hostiles cost a little; a creeper
  that walks under the landing in the last seconds sends the bot around to a spot clear of it; and it strikes mobs in
  reach on the way down (with a sword or other blade in hand). Log: `flight: landing look: a creeper 4.0 from the
  touchdown, ...: the landing moved to ...`.
- **Water**: after a landing in water, or any walk that ends with the head under water, the bot swims straight up and
  walks to the nearest dry ground within 24 blocks (`surface: head under water at ...: swimming up` in the log).
- A roof or wall it cannot steer around ends the flight under it (`roof` in the landing line) rather than into it.

## Flights from under the ground and in caves

- **It gets out first.** A flight that starts under the ground goes to open sky first (any direction), then turns to
  the goal; it never steers towards the goal with roof over it. Without a clear climb out it walks out and takes off
  outside. A trip from one place under the ground to another under the same ground stays underground and walks, unless
  cave flight flies it.
- **Cave flight is off by default.** `!set flyCave on` lets the bot fly underground, in short careful hops: it plans
  each hop whole before it takes off and only goes when the plan is safe for any rocket; in the air it stops and sinks
  to the floor when unsure, then flies on or walks. Expect about half of a cave flown and half walked. It needs 3 blocks
  of height; stretches under 24 blocks, passages 3 to 5 blocks across it cannot plan, and water are walked.
- **A long `!fly` into a cave** (`flyCorridor auto`, the default): `!fly <x y z>` to a goal more than 96 blocks away
  with no open sky over it (an unknown spot counts as covered) flies to the cave's mouth or a hole in the roof, lands
  just inside, flies the tunnel where it is 3 high (with `flyCave on`) and walks the rest; a tunnel more than a quarter
  unknown is walked. `!goto` and `!come` do not go this way. `flying to <goal> along a corridor (307 blocks; ...)`, then
  `arrived at <goal> along a corridor (fly 307, walk 20); 4 rockets, 1 cruise, 1 underground, 3 walks, 0 re-plans,
  40.6 s`. "bailed out" in that line counts hops that stopped and sank to the floor (no harm). A way in that fails (a
  mouth filled in) is marked and another tried, at most 4 times; a landing within 64 blocks of where it wanted walks
  the rest; the trip stops on a death or under 12 health. The elytra stays on between the flights underground; the
  chestplate goes back on at the end. `!fly stop` ends it after the step under way. A goal straight under a hole in
  the roof is reached by braking over the hole and sinking down.
- **Waypoints in order**: `!fly via a b c` flies them in order (the waypoints are hints; the way between is worked out).
  `!fly route cave` flies `cave_start`, `cave_1` .. `cave_N`, `cave_end`. A waypoint `cave_shortcut` is taken only after
  the bot has flown it safely in its own simulation with the shortest, normal and longest rocket: `fly: the shortcut
  cave_shortcut from cave_5 is proven clean (2 windows): taking it` or `... is not proven (<reason>): flying the full
  route`; `noshortcut` skips it. With `flyCave off`: `flying route cave (24 waypoints) (flyCave off: walking
  underground); ...`.
- **Rockets underground**: with fewer than 8 loose rockets a flight under the roof refills from the box first (about
  4 s), only where the box cannot slide off a ledge, float away, catch fire or be buried, and never with a hostile
  within 8 blocks. When it cannot: `fly: no rockets at hand and the refill from the fireworks box cannot be made
  here (...); walking on underground and trying again further on`. Nothing to do; or free a slot.
- **Flying parts of a cave walk** (`flyCaveWindows`): after landing at a cave's mouth and walking in, the bot flies a
  straight stretch under the roof when that saves at least 4 s and 35 % of the walk and keeps 2 rockets spare (never
  around a bend over 60 degrees, never with a hostile within 8 blocks, never under 12 health). A 152-block cave walk of
  about 46 s took about 40 s with one stretch flown. A tall part about one rocket long (25 to 50 blocks between low
  spots) is walked: the rocket would still push where the landing must slow down. That is expected.
- **Drawn ways** (no recording needed): with `flyCave on`, `flyCaveExit` flies out of a cave, `flyCaveEntry` flies into
  one and lands by the goal, and `flyCaveHop` flies from one place to another under the same roof, each along a line
  the bot works out from the blocks it has seen. It flies such a line only when every simulated flight of it (every
  rocket length, a rocket that fails) gets through; otherwise it walks. Before such a flight it waits still for one to
  five seconds while it works it out; a long cave is flown in two to four pieces, a second or two apart:
  `flying 212 blocks under the roof to <goal> along a drawn line (walking would be ~2 min)` or `... towards <goal>, a
  piece of the way along a drawn line ...`. A drawn line through a 550-block cave takes about 30 s; leaving a deep cave
  for home about 75 to 80 s, where walking out took minutes.
- **The order it tries**: leaving a cave, a hop (when the goal is under a roof too), a recorded way, a drawn way out,
  the open-sky takeoffs, else it walks out. Into a cave, a recorded way, a drawn way in, else it lands by the mouth and
  walks.
- **When a drawn way is not flown** (it walks; nothing to do): the start or goal is in water, or has only 2 blocks of
  air over it; the line is under 48 blocks (65 with crafted rockets); the cave opening lies below the goal, the goal is
  at the bottom of a pit, or a cliff is beside the spot where it lines up; no way through (water, a sealed room); the
  bot just arrived (it waits up to 3 s for the area to load); the connection is slow (rockets seen 4 game steps late
  or more). A hop is asked by `!goto` and its walk only, not by `!fly <waypoint>`.
- A flight under a roof that loses its line brakes and comes down there (`flight: ended (roof)` in the log). A `!goto`
  then asks for a flight again (at most twice a trip) or walks; a `!fly` ends `landed (no open sky ahead: a roof) at x
  y z; walk outside first; ...`.

## Learned paths

You fly a path once while the bot watches; it keeps it by name, and with the settings on later flights use it as a
line to follow out of or into a cave. It is a demonstration, not a script: the bot fires its own rockets and flies the
path only when a simulation of the whole flight comes out clean; otherwise it does what it would have done without it.

- `!learn <name> [player]`: record that player (you by default; from the panel, the one player in view):
  `learn: recording Steve as cave_in: fly it now; it ends 8 s after you land, or !learn stop` (` (replaces the saved
  one)` when the name exists). It ends 8 s after you land (once you have flown at least 2 s), or after 10 minutes.
- `!learn stop` saves now; `!learn list`, `!learn show <name>`, `!learn delete <name>`. The summary:
  `cave_in: 14.2 s, 212 blocks (180 straight), flown 11.3 s, 2 rockets, top speed 31 b/s, y 48..131, 1 gap (2.1 s out
  of my view)`.
- Paths are kept as `<config dir>/paths/<name>.json` (the settings file's folder; `BEDROCKBOT_PATHS_DIR` overrides).
  They hold the world's coordinates: keep them out of any repository. A name is letters, digits, `_` and `-`, up to 32.
- The bot sees players only in the chunks around it: a part flown out of view is a gap. Bring it near the hard part
  first (with the bot op'd, `/tp <bot> <you>`).
- **A way out** (`flyLearned`): take off within 4 blocks of where the bot will be (3 in height) and fly out through the
  mouth into open sky. Several takes are fine; it tries up to three. Out of the mouth in about 3 s, then it climbs and
  turns to its own goal (2 to 3 rockets where you used one).
- **A way in** (`flyLearnedEntry`): take off from open ground, glide in through the mouth (about 24 blocks of open air
  before the roof, at a good speed) and land within 4 blocks of the goal. The line must come down all the way. The bot
  touches down on the goal's cell or within 2 blocks of it and walks the last block or two. A flight that starts within
  about 60 blocks of the line is not offered it: `fly: the learned entry for <goal> comes too late for this flight`.
- Record again after the cave changes: a block put in the way since makes it refuse. A missed line is tried again
  once (10 to 20 s more), then given up: `flight: learned entry: <take> given up (...): the landing as without a
  recording`.
- Failures: `learn: I cannot see Steve from here (bring me near the path: /tp <bot> <you>, then fly it)`; `learn: whose
  flight? I see a, b (!learn <name> <player>)`; `learn: already recording Steve as cave_in (!learn stop first)`;
  `learn: a path name is letters, digits, _ and - (up to 32)`; `learn: cave_in: nothing recorded (I never saw Steve
  move; stay within my view)`; `learn: <summary> (not saved: no config directory)` (give the bot a settings file or
  set `BEDROCKBOT_PATHS_DIR`); `learn: could not save cave_in (...)`; `learn: no path "x" (!learn list)`.

## How far an elytra flies

The bot reads the server's count of the elytra's uses and refuses a trip the elytra does not cover; it never flies part
of the way. It keeps 30 uses for the landing (`toolWearLimit` 10 + 20), 44 with Mending (that one is set aside to be
mended). A new elytra flies about 7 200 blocks; Unbreaking I about 13 600, II about 22 400, III about 29 400.

- `walking to home (400 blocks), not flying: the elytra has 58 uses left (30 kept for the landing) and the trip of 400
  blocks needs about 43` (`!goto`, `!come`); `!fly` says `fly: the elytra has ...: not flying (walk: !goto)`. A trip no
  elytra covers says `more than a new elytra has (432; one flies about 7242 blocks)`. It adds what would help: a spare
  (`no spare that covers it`), `it has Mending: !mend elytra mends it (N experience)`, or `!repair renews it at an
  anvil (4 phantom membranes, 4 levels: 432/432)`.
- `elytra worn: 25 uses left; I will not fly until it is mended or replaced`; `elytra set aside to be mended: 40 uses
  left (it has Mending: !mend); I will not fly it until then`.
- In the air, when the uses left only just cover the way down, it lands early: `landed (the elytra is worn) at ...;
  walking the rest`. A new trip given in the air that the elytra does not cover ends `; landing here first`.
- If the glide is lost anyway: `fly: the glide was lost in the air near x y z (the elytra is at its last use: it is
  broken); I fell`. With a water bucket in the hotbar it places water under the fall and survives.
- To test: `/replaceitem entity @s slot.inventory 0 elytra 1 374` gives an elytra with 58 uses.

## An elytra on hand

Before a trip is refused for its elytra, the bot puts on the one that flies furthest (`elytraSpare`): carried loose,
from a carried box, or from the home chests when at home. Unbreaking counts: Unbreaking III with 150 uses beats a bare
one with 300. The worn one is carried.

- `!elytra` swaps now when the one at hand has fewer than 100 uses over its worn limit (about 1 500 blocks):
  `elytra: put on the spare from a carried box: 432/432 (covers about 7200 blocks); the worn one (58/432) is carried`,
  or `elytra: ... covers it already`.
- `!elytra status`: `elytra 58/432 (covers about 120 blocks); spares: 432 loose; worn limit 30; autoElytra off`.
- `!unload` stores a low elytra without Mending, but keeps the one with the most uses and any Mending one.
- A Mending elytra is mended from experience: `!mend elytra` (docs/survival.md "Mending").

## Renewing an elytra at an anvil

`!repair` renews a worn elytra at an anvil within 24 blocks: with phantom membranes (each gives back 108 of the 432
uses for 1 level), or with none, by combining it with a second elytra (both uses plus 51, for 2 levels or more). The
bot walks to the anvil; **it never places one**, even one it carries. Any anvil works, chipped or damaged too; about
one use in eight chips it, and it breaks in the end. A worn elytra is taken off, renewed and put back on.

- `!repair` (the elytra on its back, else the one it would fly with), `!repair membranes` / `!repair combine` to force
  one way, `!repair last` to allow the item's last renewal, `!repair iron_pickaxe` for another worn item, `!repair
  status`.
- `repair: elytra 132 -> 432/432 with 3 phantom membranes for 3 levels (level 30 -> 27); prior-work penalty 0 -> 1
  (the next renewal 2 levels or more, 5 more before too expensive); on my back again`.
- **The cost grows**: each renewal raises the item's penalty (0, 1, 3, 7, 15, 31, 63); four renewals of one membrane
  each cost 1, 2, 4 and 8 levels. The anvil refuses 40 levels or more. An elytra without Mending can be renewed about
  five times; the sixth is its last, so the bot refuses it unless you say `!repair last`.
- `!repair status`: the elytra's uses and penalty, `N renewals left before too expensive`, the membranes carried, boxed
  and at home, the level, `anvil at x y z` or `no anvil within 24 blocks`, and `autoRepair`.
- `autoRepair` (off): by day, idle near home with the elytra (no Mending) under 100 uses over its worn limit, it renews
  it with membranes only (it never combines an elytra away), never the last renewal; a try that changes nothing waits
  10 minutes. It shows as the goal `elytra renewal`.
- Phantom membranes come from phantoms, which appear to a player who has not slept for three nights. The bot sleeps
  and does not hunt them: store membranes at home or give them to it.

| Reply | What to do |
|---|---|
| `repair: no anvil within 24 blocks (I never place one)` | bring the bot near an anvil, or place one |
| `repair: not enough levels: it costs 3 and I have 1` | let it gather experience (smelting, ores), then again |
| `repair: my experience level is not known yet` | wait a moment after it joins |
| `repair: too expensive: it would cost 40 levels ...` | use membranes or another elytra |
| `repair: this would be its last renewal: ...` | `!repair last` if you want it anyway |
| `repair: no phantom membrane carried, ...` / `no second elytra to combine with ...` | give it membranes or a second elytra |
| `repair: no elytra on my back or carried` | give it the elytra |
| `repair: could not reach the anvil at x y z` | clear the way, or move the bot nearer |
| `repair: the anvil refused it (status 9: ...)` | the server counted a higher cost; nothing was spent |

## Settings

Change one with `!set <name> <value>`.

**Trips**

| Setting | Default | What it changes |
|---|---|---|
| `autoFly` | on | `!goto`, `!come` and the trips home fly when the goal is far and the kit is ready |
| `flyMin` | 200 | from how many blocks away they fly |
| `flyRecheckBlocks` | 24 | a walk that did not fly looks for a takeoff again every this many blocks |
| `flyPreferRatio` | 1.5 | walk to a takeoff spot when walking all the way would take this many times longer |

**Kit**

| Setting | Default | What it changes |
|---|---|---|
| `fireworksMin` | 16 | fewer rockets in the hotbar: refill from the box, and ask you when the box is empty too |
| `fireworksKeep` | 64 | rockets kept in all (0 to 640, 0 off): `!rockets` crafts to it, `!unload` keeps materials for it |
| `autoRockets` | off | by day, idle at home under `fireworksKeep`: craft rockets from the home chests into the box |
| `elytraSpare` | on | a trip the elytra does not cover first puts on a better one; off: never swaps |
| `autoElytra` | off | by day, idle at home with a low elytra: put on a better one from the boxes or home chests |
| `autoRepair` | off | by day, idle at home: renew a low elytra (no Mending) with membranes at an anvil |
| `toolWearLimit` | 10 | the elytra's worn limit is this plus 20 uses |
| `mendOnTheWay` | on | a damaged Mending piece (the elytra too) is held in the hand while experience comes |

**Takeoff, cruise and descent**

| Setting | Default | What it changes |
|---|---|---|
| `flyTakeoffRun` | 12 | how far ahead of the takeoff the sky must be clear |
| `flyRetryBlocks` | 32 | walking out from under a roof, it tries to take off again this often (blocks) |
| `flyLedgeTakeoff` | on | it may step off an edge to take off |
| `flyVerticalTakeoff` | on | it may go straight up an open column |
| `flySiteSearch` | 48 | how far around it looks for a better takeoff spot (0: never) |
| `glideDown` | on | a walk with no way down to a goal far below glides down instead |
| `glideDownMinDrop` | 10 | the goal must be at least this far below for a glide down |
| `glideDownMinDistance` | 16 | and at least this far away |
| `flyClearance` | 12 | how high it stays over everything it knows under its way |
| `flyMaxClimb` | 120 | the highest it climbs over its start; a longer trip tops up with a rocket on the way |
| `flyMargin` | 15 | spare height kept on a long glide before firing another rocket |
| `flyHighCruise` | auto | `always` flies above the build limit (costs rockets), `off` never, `auto` for very long trips over unknown ground |
| `flyDescent` | auto | from high up, dive steeply when safe (`auto`, `dive`) or always circle down (`spiral`) |
| `flyKitBurn` | off | plan the climb for the rockets carried (crafted ones push longer); saves rockets, no time |
| `flyCruise` | 25 | no longer used; kept so old settings files load |

**Landing**

| Setting | Default | What it changes |
|---|---|---|
| `flyLandStyle` | auto | `flare`, `brake` or `auto` (above); `flare` also stops coming in over what is around the spot |
| `flyLandSearch` | 48 | how far from the goal a `!goto` or `!come` may land and walk the rest (4 to 128) |
| `flyLandProbes` | 16 | walking paths tried from spots near the goal before landing on unconfirmed dry ground |
| `flyHoldS` | 30 | seconds it circles over a goal whose ground has not loaded, then lands nearby |
| `flyHeadroom` | 4 | least roof height over the feet for a landing under a roof |
| `flyOverhangDepth` | 10 | deepest landing under a roof (0: never) |
| `flySneakLand` | on | sneak through the touchdown so it stops at edges |
| `flyGoArounds` | 4 | missed approaches flown again at most this often, then the nearest safe ground |
| `flyLandOver` | on | come in over roofs and trees around the spot and straight down; never an emergency landing on a roof |
| `flyWayDown` | off | a landing must be under the open sky with a way down; a goal in a cave is reached from its mouth |
| `flyLandMobs` | off | the landing avoids creepers and other hostiles and strikes what is in reach |
| `flyRoute` | auto | lands in tight places (a 2-high gap, a hole, a shaft) and takes off from them; `off`: plain landings only |

**Caves** (all but `flyCorridor` need `flyCave on`; they ship off because a cave flight can kill the bot)

| Setting | Default | What it changes |
|---|---|---|
| `flyCave` | off | flight underground at all; off walks underground |
| `flyCorridor` | auto | a long `!fly` to a goal in a cave goes in by the mouth (the setting's "corridor"); `off` flies to the surface only |
| `flyCaveWindows` | off | the walk in from a cave's mouth flies straight stretches under the roof that save time (its "windows") |
| `flyCaveExit` | off | fly out of a cave along a line the bot draws, instead of walking out |
| `flyCaveEntry` | off | end a flight into a cave along a line the bot draws, by the goal |
| `flyCaveHop` | off | fly between two places under one roof without leaving it |
| `flyLearned` | off | fly out of a cave along a recorded path that started where the bot is |
| `flyLearnedEntry` | off | end a flight into a cave along a recorded path that ended by the goal |

No setting turns off the elytra wear rules: they stop a death.

## When it fails

| Reply | What to do |
|---|---|
| `fly: no firework rockets (give me some, or a shulker box of them)` | give rockets or a box of them; or `!rockets` |
| `fly: no rockets at hand and the refill from the fireworks box failed (no free cell next to me for the box); ...` | move it where a box can be set down beside it, or give loose rockets |
| `fly: no rockets at hand and the refill ... failed (the inventory is full: ...); make room (one free slot besides the box), ...` | free one slot |
| `fly: the fireworks box is still standing at X Y Z (...)` / `... lies on the ground near X Y Z (...)` | break it and give it back, or `!goto X Y Z` over it |
| `fly: no clear climb from here (...); walk outside first` | trees or walls all around: move it to open ground (`!goto` walks out by itself) |
| `fly: no glide down to <goal>: ...` | no safe glide down: give it rockets or bring it down another way |
| `goto: unreachable (no takeoff here (a roof 3 up) or from any floor the walk reaches (...); the walk: ...)` | shut in: open a way out (a door, a ladder to a roof with an edge) |
| `fly: I landed somewhere I cannot stand up (...); help me out` | it came down under 2 blocks of room (a canopy, a slab roof): break a block over it, or turn on `allowBreak` |
| `elytra worn: 25 uses left; ...` | `!repair`, `!mend elytra`, or give it another elytra |
| `fly: I am in water: swim up and stand on dry ground first` | let it walk out, or move it onto dry ground |
| `fly: the corridor to <goal> failed: ...` | often deep water or a half-block step on the way: walk it, or set waypoints on dry floors |
| `fly: no route cave (needs cave_start and cave_end; !wp list)` | set both waypoints |
| `fly: no waypoint "x" (!wp list)` / `fly: waypoint x has no height; set it again where you stand` | set the waypoint again |
| `fly: already flying` | `!fly stop` first, or give a new `!goto` (it turns in the air) |
| `land: not flying` | nothing to land |
| `rockets: busy already (!stop ends it)`, `elytra: busy already ...`, `repair: busy already ...` | it is on it; `!stop` ends it |

With nothing loose and only the box, `!goto` and `!come` walk when the refill cannot be made where the bot is (the
reason is in the log); `!fly` says why at once.

## What it does not do

- It never flies in the End; in the Nether only under a clear ceiling along the way. There is no wind or weather.
- It does not fly part of a trip the elytra does not cover; it walks all of it. A lost glide with no water bucket is a
  fall.
- It plans with the blocks it has seen: on a server with a short view distance a far cruise height may count as a roof.
  Unloaded ground ahead is taken as 24 blocks over the highest known ground; a taller mountain there is steered around
  late.
- `!fly stop` from high up takes a while: 100 blocks up is about 25 to 33 s down.
- A wall straight ahead at the landing is met by going around again, not by a sideways dodge.
- Skeletons and other archers are not avoided or struck from the air; a creeper that steps right under the last block
  and a half of the landing is left to the guard, and a strike does not stop a lit fuse. The mob look does not cover
  recorded or drawn ways into a cave, or a hop.
- A landing beside something more than 48 blocks higher (the foot of a high cliff) may end off its spot. A cave mouth
  whose ground has not loaded is not found. With `flyWayDown` the search can take 0.6 to 3 s while it circles.
- `!goto` and `!come` never land on a cell with only 2 blocks of room; use `!fly <x y z>`.
- It does not fly underground unless `flyCave` is on, through a passage under 3 blocks high (except a 2-high gap of at
  most 6 blocks), a slot only one to three blocks wide, or blocks it has not loaded. A trip into a cave is slower than
  one flight. It does not crawl: landed in a low gap it cannot break out of, it asks for help.
- A recorded way out must start where the bot is; it does not walk to its start or join it partway, and does not follow
  it past the mouth. A recorded way in that dips and climbs at the end cannot be copied.
- The re-check on a long walk covers `!goto` and `!come`, not `!follow`. The night shelter, the bed and the walks
  inside a job (cooking, herding, the stash chest, `!bring`) do not fly. A goal in a pond is reached by flight to the
  shore only.
- It does not farm gunpowder or sugar cane, makes only flight duration 1 rockets, never places an anvil, uses no
  enchanted books at the anvil and does not hunt phantoms.
- Not yet tried on a real server: the anvil, the spare swap and `!elytra`, a worn elytra's early landing, and the
  recorded ways out and in.

How it works: [dev/flight.md](dev/flight.md) (and [dev/flight-kit.md](dev/flight-kit.md),
[dev/flight-landing.md](dev/flight-landing.md), [dev/flight-routes.md](dev/flight-routes.md),
[dev/flight-caves.md](dev/flight-caves.md), [dev/flight-cave-learning.md](dev/flight-cave-learning.md),
[dev/flight-lines.md](dev/flight-lines.md), [flight-envelope.md](flight-envelope.md)). Decisions 0042 (elytra flight),
0047 (landing), 0054 (glide down), 0064 (tight places), 0067 (long flights into caves), 0078 and 0080 (learned ways),
0081 and 0082 (drawn ways), 0084 to 0086 (landing), 0097 (rockets), 0107 (wear), 0108 (spare), 0121 (anvil), 0143.
