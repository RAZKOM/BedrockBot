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
| `!fly stop` or `!land` | land now on the nearest safe ground; a `!fly` trip then ends there. `!fly stop` also stops a trip between its steps (walking out to open sky, walking to a takeoff site, between a corridor's legs): `fly: stopped the trip to home (walking out to open sky to take off)` |
| `!stop` | stops the whole trip in any step; a flight in the air still lands first, then the chestplate goes back on |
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

- `flying (420 blocks; walking would be ~1 min)`: an automatic flight starts (at the same level as the trip's
  `walking to ...`, so whoever saw the walk sees the flight too). A walk under a minute is said in seconds
  (`walking would be ~45 s`).
- `flying 980 blocks to 23 blocks from home, then walking`: the goal is no place to land; it lands near and walks.
- `flying to home (300 blocks, about 20 s, then walking 5 blocks; elytra 410/432 (on), 30 rockets (12 in the hotbar),
  box 64)`: a `!fly` starts.
- `walking 27 blocks to take off from X Y Z, then flying (420 blocks; walking would be ~1 min)`: no takeoff where it
  is; it walks to a better spot first. A `!fly` from under a roof says `no open sky here (...): walking to a takeoff
  site for <goal>`, with `(crafted 24 rockets from the paper and gunpowder I carry)` when it crafted them first.
  Between the walk and the flight no chore (mending, the chests) takes the bot.
- Under Slow Falling the way down from the climb's top is slow (it sinks about 0.6 blocks a second): `!fly` says the
  time with it (`about 58 s under Slow Falling`), and a short automatic trip that a walk does sooner walks and says
  `not flying: a flight would save no time (under Slow Falling its way down is slow)`.
- `flying on to <goal> (N blocks)`: a new command taken over in the air. In the last 15 blocks of a landing:
  `fly: too close to the landing to turn now; landing first, then going to <goal>`.
- The end: `landed at x y z, 0.0 from the aim (home); 4 rockets, 0 go-arounds, 50 s`, then `walked to <goal>` or
  `arrived at <goal>` when a walk follows.
- `landed (out of rockets) at x y z, N blocks short of <goal> in a straight line; ...`: the rockets ran out on the way
  and the glide came down wherever it reached, on a ledge or a hillside too; the walk for the rest is said next
  (`fly: walking the rest ...`, or the rockets it crafts first).
- `fly: the elytra I wore (263/432) does not cover this trip: flying on another (432/432)`: a better elytra was put on
  after the flight's first line named the one worn.
- `!status` while a `!goto`, `!come` or `!fly` flies names that trip (`flying to <goal>: cruise, N blocks left, N
  rockets`) and who asked for it, not `in the air ... (by itself)`.
- `fly: missed <goal> after N go-arounds; landed at x y z, N blocks from it; ...`: it came down off its spot. The log
  line `flight: ended (landed_off)` says why; `over the model's top` or `under the model's top` in it means a block the
  bot's map does not describe (a fence, a slab, an eave). Report that line whole.
- `fireworks low: 9 rockets left and the box is empty; give me more (drop them or !bring firework_rocket 64)`: said
  once when the rockets run low; not when another line of the trip already said the rockets (the warning of a `!fly` on
  fewer than its need, the walk after a landing out of rockets): a trip says its rockets once. That warning comes at
  the level of the flight's own line, from under a roof as in the open.

`!fly status` gives two lines:

```
fly: elytra 58/432 (on), 30 rockets (12 in the hotbar), box 64
fly: rockets: 30 at hand; the fireworks box holds 64; a 200-block flight burns about 1 (wants 2 at hand), a 1000-block one about 7 (wants 14 at hand)
```

The first line adds ` (worn: no flights)` or ` (set aside to be mended: no flights)`, `, box named: slot N`, and the
flight under way; an elytra renewed at an anvil before shows its renewals left (`elytra 235/432 (on, 1 renewal left)`,
see "Renewals are kept for when they are needed"). The second says `no fireworks box (nothing refills the hotbar under fireworksMin 16)` when there is
none, and ` (N in my other boxes)` for rockets in other carried boxes; its first distance is `flyMin`.

## Rockets

A flight climbs once and glides; a rocket buys about 31 blocks of height, or 310 of glide. Rough costs: 300 blocks 2 to
3 rockets, 600 about 4, 1 200 about 7, 1 490 about 9 to 10. A trip often arrives a rocket's worth high and circles down
for 5 to 10 s: rockets come in whole climbs.

- **An automatic flight** (`!goto`, `!come`, a trip home, a build's trip) goes only when the rockets at hand (loose, in
  the fireworks box, in other carried boxes) are at least twice what it is expected to use: 300 blocks want 6, 600 want
  8, 1 000 want 14, 1 490 want 16. Short of that, the bot first crafts from what it carries (it never walks to storage
  for it). For a trip whose need is over `fireworksKeep` (past about 6 000 blocks) it crafts up to the need.
  `!fly <goal>` flies with any rocket at all; short of the need, it first crafts from the paper and gunpowder it
  carries, and with nothing to craft from it adds `fly: 4 rockets at hand, under the 26 I want for this flight: if
  they run out I come down and walk the rest`. From under a roof `!fly` walks out to a takeoff site and keeps this
  rule: it flies on the rockets it has and says so, or says why it walks.
- **Rockets out of the ender vault.** When `!fly` starts short of its need, or a flight comes down out of rockets
  short of its goal, and crafting from what it carries leaves it short, the bot takes rockets out of the vault's rocket
  box (at least 64, at most what the box holds) through an ender chest standing within 16 blocks or its carried one
  with a Silk Touch pickaxe; it never walks for them: `fly: took 64 rockets out of my ender vault; going on`
  ([home.md](home.md) "The ender vault").
- **A long flight says its cost**: from 1 000 blocks the first line ends with the rockets it will likely burn and the
  elytra uses (about one a second of flight): `flying to home (3000 blocks, about 119 s; ...; about 9 rockets of the
  64 at hand and 119 of the elytra's uses)`, with `(60 crafted from what I carry)` when it crafted them first (under
  the need the rockets at hand are left out of it: the warning above says them). Crafted
  rockets climb further than plain ones: 3 000 blocks is priced 9 crafted, 13 plain (measured on flat ground: 9).
- **Out of rockets in the air**, a flight glides down to safe ground short of its goal and says `landed (out of
  rockets) at ...`; the trip does not end there. It crafts rockets where it stands from what it carries and goes on
  (`fly: crafted 30 rockets from the paper and gunpowder I carry; going on`: the walk flies again once they cover the
  rest), or walks the rest and says what would help (`fly: walking the rest (no rockets left and nothing to craft
  them from: give me rockets, or paper and gunpowder)`; the walk says nothing more). It never crafts in the air. The
  flight's end is a step of the trip: no `job fly failed` note for it.
- **`fireworksMin`** is not a flight limit: it is when the box refills the hotbar, and when the bot asks you for more.
- **`!rockets`** gets rockets up to `fireworksKeep`, counted everywhere it carries them, cheapest first: rockets in the
  home chests (when the bot is at home), then crafting: 1 paper and 1 gunpowder make 3 rockets (no crafting table
  needed), from the inventory, the carried boxes or the home chests. Paper is made from sugar cane (3 cane, 3 paper)
  only when paper is short and a crafting table is carried or near. Crafted rockets go into the fireworks box. They are
  flight duration 1, the only recipe the server has: one climbs as far as two plain ones. With crafted rockets (and
  `flyKitBurn` on, its default), a flight's first line ends `; planned for rockets that burn 19 to 31 (flight
  duration 1) ticks`.
- Replies: `rockets: 40 of 64 carried; getting 24` (` (held: !resume)` when paused), then `rockets: 64 carried (60
  crafted, 6 paper from sugar cane, 60 into the fireworks box)`, or with `; N short of 64: <why>`;
  `rockets: 64 carried already (fireworksKeep 64)`; `rockets: 0 of 64 carried; 64 short: no gunpowder (carried, in the
  boxes or at home)`; `no rocket recipe yet (the server sends it at join)`.
- `!rockets status`: `rockets: 40 of 64 (12 loose, 28 in the fireworks box, 0 in other boxes; 0 at home); gunpowder 10
  carried, 0 in boxes, 0 at home; paper ...; sugar cane ...; a crafting table near or carried; autoRockets off; next:
  ...`. `!status` shows `rockets 40/64` (`rockets 0/64 (no gunpowder)` when short); the web panel has a `rockets` row.
- `!unload` keeps the materials for one refill to `fireworksKeep`: 22 paper and 22 gunpowder for 64, and sugar cane for
  the paper not carried.
- With no fireworks box carried, `!unload` (and the unload chore) keeps `fireworksKeep` loose rockets, the hotbar's
  stacks first, and stores the rest at home like loot; with a fireworks box, or `fireworksKeep` 0, every loose rocket
  stays. 480 loose rockets are 8 slots; `!rockets` takes them back out of the home chests up to `fireworksKeep`. To
  carry them all in one slot instead, give the bot an empty shulker box and name it with `!fly box <slot>`: the room
  chore moves the loose rockets beyond two stacks into it and `!rockets` crafts into it.

### A walk instead of a flight is always explained

A trip farther than `flyMin` that walks says why, once (not again for 60 s):
`walking to home (612 blocks), not flying: 3 rockets at hand (loose, in the boxes) and the flight of 612 blocks needs
about 10: give me 7 more, or 3 paper and 3 gunpowder`. Other reasons: `no elytra (I need one in the inventory or on my back)`, a worn elytra, `no firework rockets
(give me some, or a shulker box of them)`, a trip the elytra does not cover even in part worth a flight, the Nether, no room to set the box down
for a refill, a landing where the bot already is. The elytra is named before the rockets. Nothing is said with
`autoFly` off or under `flyMin`. A trip that will craft its rockets from what it carries does that before it decides,
so it does not say it walks for want of them; when something else is using the bot at that moment, it says `not
flying: I craft rockets from the paper and gunpowder I carry first (none at hand), then fly if they cover the way`.

**A flight that saves little is not flown.** When the goal is no place to land (under a roof, in a house), the flight
lands on the nearest open ground and the bot walks the rest. Such a trip flies only when it saves at least 10 s against
walking the whole way and the walk after the landing is at most half of that walk. Otherwise it walks and says
`walking to home (57 blocks), not flying: a flight would save no time (the landing would leave 22 blocks to walk)` (or
`only 6 s`, or `little: most of the way would still be walked`). A short flight to a landing among trees or roofs is counted
with its way down: its first rocket climbs some 30 to 40 blocks, and coming straight down over what stands round the
landing can take longer than the flight itself. A walk the bot cannot plan ahead is counted at its shortest, so an unknown walk never makes a flight look good.
When the only clear takeoff heads away from the landing (trees or a wall that way), the trip walks and says `the only
clear takeoff here heads away from it`. To fly anyway, use `!fly home`; to land nearer, give the goal open ground nearby.

A trip's flight that comes down short (off its landing, under a roof) and walks on to the goal is part of the trip: the
trip's end says how it went, and the short flight leaves no away note of its own.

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
  `!come` under a roof; it walks and tries again every `flyRetryBlocks` (32) blocks. Once out under the sky with no
  takeoff where it stands, it looks once for a spot nearby to take off from and walks there in one go (`walking 12
  blocks to take off from X Y Z, then flying ...`); with none, it walks on in legs of half `flyRetryBlocks` or more.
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
  the rest. The log says `fly: landing 5 blocks from home (under the overhang), then walking` (`landing by home` when
  it is less than a block). At the end: `walked to <goal>`, or `fly: landed, but the walk to <goal> failed (...)`; a
  `!fly` whose walk in failed leaves one away note, `job fly failed`, under the command you typed. A goal on a slab, a
  carpet or an enchanting table is walked onto, the trip in by the underground ways (`flyCave` on) too.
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
  that walks under the landing in the last seconds sends the bot around to a spot clear of it (`fly: the landing moved
  (a hostile by the first spot): landing 22 blocks from <goal>, then walking`); and it strikes mobs in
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
  `flying 212 blocks under the roof to <goal> along a drawn line (walking would be ~40 s)` or `... towards <goal>, a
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

The bot reads the server's count of the elytra's uses. A trip the elytra does not cover whole is flown as far as the
elytra covers: the bot lands on safe ground on the way and walks the rest. It keeps 30 uses for the landing
(`toolWearLimit` 10 + 20), 44 with Mending (that one is set aside to be mended), and more for a part whose stop is
high over its ground (the way down from the cruise wears it too). A new elytra flies about 7 200 blocks;
Unbreaking I about 13 600, II about 22 400, III about 29 400.

- `flying 1714 of the 3000 blocks to rc2 and walking the rest (1286 blocks; the elytra has 150 uses left, 30 kept for
  the landing: enough for about 1714)` (`!goto`, `!fly`): the flight lands near a point on the straight way, then the
  walk goes on (it flies again if the elytra still has uses for more). `!stop` in that walk ends the trip (`stopped
  (was the trip to ... (walking the rest))`). The trip home after a respawn does not fly a part that leaves more than
  its walk limit on foot.
- With a Mending elytra and a source of experience near (`autoMend` on), mending it first and flying the whole way may
  be faster: `mending the elytra first (about 4 min of fishing for 96 uses), then flying the 3000 blocks: about 6 min
  against 9 min flying 1147 and walking the rest` (docs/survival.md "Mending"). `!stop` during the mend ends the trip.
- When the part is too short to be worth a flight (under about 200 blocks, or saving less than half a minute on walking
  it):
  `walking to home (400 blocks), not flying: the elytra has 58 uses left (30 kept for the landing) and the trip of 400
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
- `!elytra status`: `elytra 58/432 (covers about 120 blocks); spares: 432 loose; worn limit 30; autoElytra off`. An
  elytra renewed at an anvil before adds its renewals left: `elytra 235/432 (Unbreaking III, covers about N blocks, 1
  renewal left)`. An elytra in the chests at home is said by its uses when the bot read it there (`58 at home`), else
  as `1 at home (wear unknown)`; only one whose uses are known to be under its worn limit is a `worn spare`. One a
  trip to the Nether left at home is the bot's own, not a spare: `no elytra; no spare (carried, in the boxes or at home
  in reach); 58 at home (out of reach); left at home by a trip: 432/432 (taken back when I am home)`. Before, that case
  read `worn spares: 2 at home (out of reach)`. The elytras at home are said from any dimension: in the Nether they
  are out of reach (`58 at home (out of reach)`); before, the line there left them out.
- `!unload` stores a low elytra without Mending, but keeps the one with the most uses and any Mending one.
- A Mending elytra is mended from experience: `!mend elytra` (docs/survival.md "Mending").

## Renewing an elytra at an anvil

`!repair` renews a worn elytra at an anvil: with phantom membranes (each gives back 108 of the 432 uses for 1 level),
or with none, by combining it with a second elytra (both uses plus 51, for 2 levels or more). The bot walks to the
anvil; **it never places one**, even one it carries. Any anvil works, chipped or damaged too; about one use in eight
chips it, and it breaks in the end. A worn elytra is taken off, renewed and put back on.

- **Which anvil**: one within 24 blocks of the bot, else the one by home, else one it has seen or remembers within 48
  blocks of it (the world cache keeps anvils in the columns it no longer has loaded). When the membranes are at home
  and the bot is not, the one by home comes first. It walks to an anvil up to 48 blocks away.
- **The anvil by home** is the nearest within the home chest radius (`homeChestRadius`, at least 24) of home's centre,
  measured flat, and up to 16 blocks above or below home's floor, in the loaded world or among the anvils the world
  cache remembers, so it is found from any distance once the bot has seen it. Measured: an anvil 23.4 blocks from
  home's centre flat and 7 blocks higher is 24.5 away counting the height; from 9 600 blocks off, `!repair status` said
  `no anvil within 24 blocks of me or of home` until the height stopped counting.
- **From anywhere**: the membranes and the second elytra count wherever the storage index knows them: carried, in a
  carried box, or in the chests at home, boxed ones too, near or far. When what the renewal needs is at home (the
  membranes, the anvil by home, or a remembered second elytra) and the bot is out of reach of the home chests, it goes
  home first, says so with the trip's price, and renews there: `repair: going home first (197 blocks, about 52 s
  walked: the elytra does not cover it) for 4 phantom membranes in the chests at home and the anvil at x y z by home`;
  the reply then ends `...; went home first (197 blocks in 55 s)`. The trip is flown when `autoFly` and the elytra at
  hand allow it (`about 34 s flown`), else walked. One trip at most; a trip that fails ends the repair
  (`repair: could not get home for the repair: ...`). With no anvil known and home out of sight it goes home to look
  (`... and an anvil looked for by home (home is out of sight)`). Out of sight means any column within 24 blocks of
  home not loaded or without ground: from 200 blocks a server keeps some of home's columns and not others, so an anvil
  4 blocks from home can be missing from the bot's world while home's own column is there.
- **A box at home with no more than what is needed** (a box of 4 membranes for a renewal that takes 4) comes along
  whole, as `!bring` takes a full box; its items are then taken out where the bot stands, and the empty box stays
  carried until an unload stores it. A box with more is opened in place and put back.
- Only `!repair` travels; the chore and the upkeep below use what is in reach.
- **Measured** on a flat test server: the bot 200 blocks from home, the elytra (Mending, Unbreaking III) at 54 uses,
  4 membranes in a shulker box in a barrel at home, an anvil 4 blocks from home, 30 levels: before, `repair: no phantom
  membrane ... in reach` after 0.2 s and nothing renewed; after, the trip home walked in 37 s (priced 53 s walked: the
  elytra did not cover it), the box unpacked, 54 -> 432/432 for 4 levels, 43 s from the command. A worn elytra (30
  uses) in a home chest, the swap before a trip of 200 blocks: before, `fewer there than remembered` and `1 at home` in 3
  lines of the way back; after, `the 1 there: 30/432, none better than the one at hand for it` and none on the way back.
- **A remembered second elytra at home that is not there**, or is there but no better than the one at hand, is said
  once, the memory corrected, and the next way taken: `repair: no phantom membranes and no second elytra ...: get more
  phantom membranes, or give me a second elytra; the elytra I remembered at home was not there`. Before a trip, the
  swap to a better elytra says what it found at the chest: `the chests at home gave none that covers it (the 1 there:
  30/432, none better than the one at hand for it)`, and that one is not counted as a spare again until the chests
  change.

- `!repair` (the elytra on its back, else the one it would fly with), `!repair membranes` / `!repair combine` to force
  one way, `!repair anyway` to renew a Mending one above half (below), `!repair last` to allow the item's last renewal
  (it implies `anyway`), `!repair iron_pickaxe` for another worn item, `!repair status`.
- `repair: elytra 132 -> 432/432 with 3 phantom membranes for 3 levels (level 30 -> 27); prior-work penalty 0 -> 1
  (the next renewal 2 levels or more, 5 more before too expensive); on my back again`.
- **The cost grows**: each renewal raises the item's penalty (0, 1, 3, 7, 15, 31, 63); four renewals of one membrane
  each cost 1, 2, 4 and 8 levels. The anvil refuses 40 levels or more. An elytra without Mending can be renewed about
  five times; the sixth is its last, so the bot refuses it unless you say `!repair last`.
- `!repair status`: the elytra's uses, `N renewals left before too expensive`, what a renewal now would be as
  `!repair` treats it (`full with 7 phantom membranes for 10 levels`; a Mending elytra above half: `Mending mends it
  (!mend elytra); !repair elytra anyway renews it (...)`; its last renewal: `its 1 renewal left is kept for when it is
  worn (!repair elytra last spends it: 1 phantom membrane for 32 levels)`), the membranes carried, boxed and at home,
  the level, `anvil at x y z` (`by home`, `N blocks away: !repair goes home first`) or `no anvil within 24
  blocks of me or of home` (`... or 32 of home` with a home chest radius past 24), and `autoRepair`.
- A renewal with fewer membranes than would fill the elytra says what would: `...; 2 more phantom membranes would fill
  it: get more phantom membranes`.
- `autoRepair` (off): by day, idle near home with the elytra under 100 uses over its worn limit, it renews it with
  membranes only (it never combines an elytra away), never the last renewal; a Mending one only as a last resort
  ("A Mending elytra goes to an anvil last" below); a try that changes nothing waits 10 minutes. It shows as the goal
  `elytra renewal`. In a build it also keeps up the elytra and set-aside pickaxes when that saves the build time.
  `repairSpares` (off) renews the worn spares too ("A worn spare renewed" below).
- Phantom membranes come from phantoms, which appear to a player who has not slept for three nights. The bot sleeps
  and does not hunt them: store membranes at home or give them to it. While it owns an elytra (worn, carried, boxed or
  at home) it never throws membranes away as junk: the unload stores them.

| Reply | What to do |
|---|---|
| `repair: no anvil within 24 blocks of me or of home, nor one I remember within 48 blocks (I never place one)` | place an anvil by home, or bring the bot near one |
| `repair: the anvil I know at x y z is 70 blocks away (I walk to one within 48): ...` | bring the bot nearer, or `!repair` from home |
| `repair: not enough levels: it costs 3 and I have 1` | let it gather experience (smelting, ores), then again |
| `repair: my experience level is not known yet` | wait a moment after it joins |
| `repair: too expensive: it would cost 40 levels ...` | use membranes or another elytra |
| `repair: this would be its last renewal: ...; !repair elytra last spends it` | `!repair elytra last` if you want it anyway, or mend it |
| `repair: the elytra has Mending and 235/432 uses: mend it rather than renew it (...)` | `!mend elytra 25`, or `!repair elytra anyway` |
| `repair: the elytra has Mending and 100/432 uses, and autoMend keeps it up: mend it rather than renew it (...)` | `!mend elytra`, or `!repair elytra anyway` |
| `repair: the elytra has Mending and 432/432 uses: it needs nothing (autoMend keeps it up)` | nothing: it is full |
| `repair: the elytra cannot be renewed any more: its prior-work penalty is 63, ...` | mend it (Mending), or use another elytra |
| `repair: no phantom membranes carried, boxed or in the chests at home: get more phantom membranes` / `no second elytra to combine with (...): give me one` | store membranes at home or give it them, or a second elytra |
| `repair: could not get home for the repair: ...` | clear the way home, or bring the bot home |
| `repair: no elytra on my back or carried` | give it the elytra |
| `repair: could not reach the anvil at x y z` | clear the way, or move the bot nearer |
| `repair: the anvil refused it (status 9: ...)` | the server counted a higher cost; nothing was spent |

### Renewals are kept for when they are needed

A renewal's real price is the prior-work penalty it leaves for good: each one doubles it (0, 1, 3, 7, 15, 31, 63) and the
item has about five or six before the anvil refuses every operation as too expensive. A Mending piece is mended by
experience with nothing that lasts, so a renewal is kept for when mending cannot do it: no experience source where the
job runs, a trip that needs the item now, or no Mending.

- **`!repair` on a Mending piece above half** (more than half its uses) does not renew it. It says what mends it and how
  to renew it anyway, and nothing moves: `repair: the elytra has Mending and 235/432 uses: mend it rather than renew it
  (a renewal now costs 17 levels and leaves 1; each one raises the next one's cost for good)`, then `!mend elytra 25
  mends it (99 experience points, about 24 min at a furnace); !repair elytra anyway renews it now`. The minutes come
  from `!mend` smelting at a furnace (about 4.2 points a minute; a point mends 2 uses); the bound is asked for when its
  15-minute default is short. At or under half, or without Mending, `!repair` renews as before.
- **One renewal left** (penalty 31): that renewal is the item's last, so it is refused unless `last`, and the reply
  says how to spend it and what mends it: `...; !repair elytra last spends it; !mend elytra 45 mends it (...)`. A
  Mending piece above half with one left says `(its 1 renewal left is kept for when it is worn)` and `!repair elytra
  last spends it now`.
- **None left** (penalty 63): said before anything moves (no trip home first, no walk to the anvil): `repair: the
  elytra cannot be renewed any more: its prior-work penalty is 63, so any renewal would cost 64 levels or more and the
  anvil refuses 40 or more`, then what mends it, or `use another elytra`.
- The takeoff's refusal names the command that would do it: `!repair last renews it at an anvil (..., its last
  renewal)`, or `!repair anyway` for a Mending one above half.
- **Status**: where the bot says a piece's wear it adds its renewals left once it has a penalty: `!elytra status` and
  `!status` (`..., 1 renewal left)`), `!fly status` (`elytra 235/432 (on, 1 renewal left)`), `!mend status` (`elytra
  235/432 (worn) (1 renewal left)`), `!repair status` (`N renewals left before too expensive`) and the panel's item
  details (`durability 235 of 432 (54%), 1 anvil renewal left`). A piece never renewed shows nothing more.
- **Measured** on a flat test server (BDS 1.26.60), a Mending Unbreaking III elytra at 300 uses, 4 membranes, an anvil,
  30 levels. Before, `!repair elytra` renewed it at once (2 membranes, 2 levels, penalty 0 -> 1). After, it said what
  mends it in 0.2 s and nothing changed. `!repair elytra anyway` renewed it as before, and every status line said `5
  renewals left`.

### A Mending elytra goes to an anvil last

Mending keeps an elytra up with nothing that lasts; every anvil renewal raises its prior-work penalty for good, and after
five or six nothing renews it. On the live world the bot's Mending elytra reached penalty 31 (`1 renewal left`)
while the mend chore kept it near 432. So the bot itself takes a Mending elytra to an anvil only as a last resort:

- **Never while something keeps it up**: with `autoMend` on (the mend chore) or `mendOnTheWay` on (the orbs of its own
  work), the renewal chore and the upkeep in a build leave it to the mending, whatever time the anvil would save; a
  trip it does not cover is walked. `!repair status` offers `Mending mends it (!mend elytra); !repair elytra anyway
  renews it (...)`.
- **Never while it still flies**: with nothing to mend it, only once it is worn to its limit (44 uses or under, where
  it is set aside anyway).
- **Never its last renewal**: the renewal it makes always leaves one more (`!repair elytra last` spends that one).
  The chore's log line says the penalty and the renewals left before it.
- **`!repair` asks first**: on a Mending elytra that `autoMend` or `mendOnTheWay` keeps up it says what mends it, at
  any uses, and renews only with `anyway`: `repair: the elytra has Mending and 100/432 uses, and autoMend keeps it up:
  mend it rather than renew it (...)`. With neither setting on, as before (above half only).

### A worn spare renewed

`repairSpares` (off): idle at home by day, as the `autoRepair` chore, the bot renews a worn spare elytra: one other
than the elytra at hand, without Mending, under 100 uses over its worn limit, carried or in the chests at home in reach
with its uses known (read there by the bot); never one a trip left at home, never a Mending one (it is mended).

- **With phantom membranes** (carried, boxed or in the chests at home) and an anvil within 24 blocks of it or of
  home: the most worn spare is taken out of its chest, renewed with the membranes it needs at the anvil, and put back
  into the chests at home. Never its last renewal; the levels and the cost are checked first, as for `!repair`. It
  says what it cost: `renewed a spare elytra: 58 -> 432/432 with 4 phantom membranes for 4 levels (5 renewals left);
  back in the chests at home`.
- **Without membranes, two plain worn spares** (no enchantment) are joined in the crafting grid, which costs no levels
  and resets the prior-work penalty, but keeps no enchantment and leaves one elytra: `joined two worn spare elytras (40
  and 58/432) in the crafting grid: one at 119/432, no levels; back in the chests at home`. An enchanted spare is never
  joined this way; two worn elytras with enchantments are combined at an anvil only by `!repair combine`.
- **No anvil**: it says once `an anvil within 24 blocks of home would let me renew the spare elytra (58/432: 4 phantom
  membranes, 4 levels)` and does nothing. **It never places an anvil**, nor crafts one.
- **Hostiles**: only one that can come to the bot or shoot it holds the pass off, as for the mend chore: a walker with
  a way to the bot, a shooter with a line on it, a flying mob in sight. Drowned in water under the floor, a zombie
  behind a wall or in a pit do not. A hostile whose way the bot has not worked out yet keeps a pass from starting, not
  one under way. The same holds for the `autoRepair` chore. `!repair status` says what holds it, next to the setting
  whose work is due, and only when some is: `repairSpares on (not now: a husk 9 blocks off with a way to me (9 path
  blocks))`; at night `repairSpares on (not now: night)`.
- **Turned off, or `!stop`**: a pass planned or under way is dropped; the chore looks again afresh later, from where
  the bot is then.
- **Out of reach**: a worn spare at home with the bot too far from the chests is said so (`spares: the worn spare
  elytra at home (58/432) is out of reach`) and looked at again once the bot is home, with no 10-minute wait.
- `!repair status` adds `repairSpares on: worn spares 58/432 at home; last: ...` (`at home (out of reach)` when the
  chests are out of reach).
- **Measured** on a flat test server (BDS 1.26.60): a plain spare at 58/432 and 8 membranes in a chest 3 blocks from
  home, an anvil 3 blocks the other side, level 30. Before, nothing in 60 s. After, renewed and back in the chest in
  6.3 and 6.8 s (2 runs): 432/432 with penalty 1, 4 membranes left, level 26. Two plain spares at 58 and 40 and no
  membranes: one at 119/432 back in the chest in 3.9 and 3.6 s, level unchanged. With three drowned penned in water
  under the floor about 4 blocks below and a husk 9 blocks off with a way: no pass in 40 s while the husk stood there
  (4 runs); with the husk gone, before nothing in 65 s; after, the pass started in 0.5 to 1.0 s and the spare was
  renewed and back in the chest 8.3 to 9.1 s after (4 runs).

## Upkeep by time

With `autoRepair` on, a worn or set-aside piece a job relies on (the elytra for its trips, a pickaxe for its digs) is
kept up in whatever way costs the job the least time. It is decided at a job's natural points, never in the middle of a
step:

- a build's fetch round, at home after the take and before the trip back (the anvil by the home chests is in reach only
  there: once the bot is on its way back it is too far);
- a build's start at home (a `clear` or a `replace` prices its digs, a far build its first trip);
- the renewal chore, idle at home by day.

### The rule

Each option is priced in seconds over the use the job still expects:

| Option | What it costs the job |
|---|---|
| go without | the trips the elytras to hand do not cover, walked; the digs the usable tools do not cover, made with the stone pickaxes a build makes as it goes (else by hand) |
| renew at an anvil | the walk to an anvil within 24 blocks of the bot or of home and back, the material made loose (carried, out of a carried box, out of the home chests), the operation, and the renewal itself (below); then the trips flown, or the digs at the renewed tool's speed |
| combine two pieces | tools only: two pieces of one kind that are both set aside or worn, when the result keeps every enchantment of both (one of the two is spent) |
| mend by experience | the points needed over the points a minute the sources at hand pay; a build site pays none, so never there |
| park (carry or park) | a fetch round only: the set-aside Mending pieces nothing else chose and, with no fireworks box, the rocket stacks beyond what the trips need, put into the home chests in one visit; against the fetch rounds their slots cost |

The bot takes the cheapest when it saves at least 30 s on going without; otherwise nothing changes and nothing is said.

- **A renewal costs time too**: 300 s over the renewals the item has left after it (5 left: 60 s; 1 left: 300 s), so
  a few are kept. The last renewal is never taken. Levels are not time: an operation the levels do not cover, or one
  the anvil refuses (40 levels or more), is not taken.
- **A renewal is spent when a trip needs it.** While the elytras to hand cover the next two trips (the one back now and
  the next one home, where the next round decides again), the elytra is not renewed, whatever renewing now would save
  over walking the far trips: spent early a renewal gains less (on a live map art a Mending elytra renewed at 235/432
  gained 197 uses and its penalty went 15 -> 31, one renewal left; spent at about 60 uses the same renewal gains about
  370). The log says `renew ... [the elytra covers the next 2 trips: renewed when a trip needs it]`. An elytra above
  half that does not cover them (very long trips) is renewed: the trip needs it now.
- **The last renewal kept is said.** When the renewal now would be the item's last and spending it would save the job 3
  minutes or more (priced at 300 s for the renewal), the build says it once: `the elytra has 1 renewal left (prior-work
  penalty 31) and I keep it: spent now it would save about 9 min on this build; !repair elytra last spends it, or !mend
  elytra mends it`. The upkeep never spends it.
- **A long build renews more than once.** A renewed elytra flies about 30 trips of 210 to 270 blocks before it is
  worn again, so the price of renewing now counts the renewals after it: before a trip out from home that the elytras
  to hand no longer cover there and back, another renewal while the membranes to hand (carried, boxed, the home chests
  in reach) last, the levels left after the earlier ones pay it (no experience is counted on the way) and it is not the
  last; each costs what the first does, and its prior-work penalty rises (4 membranes: 4, 5, 7, 11, 19 levels, and the
  6th, 35 levels, would be the last, so it is kept). The trips after the last renewal it can make are walked, and that
  is priced too. Each fetch round decides again with what is really left.
- **A tool's material is spent sparingly**: only the units the job's digs need (a netherite ingot is dear); of two
  renewals that save the same, the one with fewer units. A usable piece is never spent, and the bot is never left
  without a pickaxe that harvests what the job digs.
- **What a build expects**: the fetch rounds left from what its cells still need beyond what it carries after the take
  (a round brings about as much again); the trips are the one back now and two for each round left, each as long as
  the way from home to the build's nearest edge (a build within `flyMin` is walked anyway); the scaffold blocks left to
  dig from those dug so far per cell done.
- **Carry or park**: a Mending piece set aside to be mended (under its mending reserve) is never used, so carried it
  only takes a slot the build's blocks could fill, and slots cost fetch rounds. Where nothing mends it (a build site:
  no experience), a round at home puts all such pieces into the home chests in one visit when the rounds their slots
  save are worth more than the visit and 30 s: the blocks still needed over what a round brings, with and without
  the pieces' slots (a stack of 64 each), each round its two trips as they go now (flown or walked). The mend chore
  (`autoMend`), idle at home, takes them back out one at a time before it mends. The elytra, worn armour and usable
  pieces are never parked.
- **Rockets beyond the trips** go in the same visit when no fireworks box is carried (with one, the box holds them in a
  slot): the bot keeps `fireworksKeep` or what the build's trips still burn plus what one flight wants at hand
  (the flight's own rocket estimate for the way home, twice over for the one at hand), whichever is more, the hotbar's
  stacks first, and the whole stacks beyond that are slots for the blocks. They are not taken back: `!rockets` and
  the flight's own checks fetch rockets when short.
- **A Mending elytra only as a last resort** ("A Mending elytra goes to an anvil last" above): never while `autoMend`
  or `mendOnTheWay` keeps it up, and with nothing to mend it only once it is worn to its limit, whatever time the anvil
  would save the build. Before, the upkeep and the chore renewed one whenever the anvil was quicker
  than experience, which it nearly always is.
- **A stop is held to its price.** A renewal or a combine the upkeep takes was priced with its stop (the walk to the
  anvil and back, the material, the operation); one that runs past twice that and 30 s more (a walk that wanders, an
  anvil not reached) is given up, the build goes on, and one line says so: `upkeep: the elytra renewal was given up
  after 75 s (its stop was priced at 21 s; walking to the anvil at x y z): this build goes on without it`. The chore
  never stops a build: it starts only with no job running, and any command preempts it.
- **The anvil by home counts from anywhere at home**: within 24 blocks of the bot, or within the home chest radius (at
  least 24) of home, remembered ones too; the walk to it is priced.
- **The anvil is never placed.** With none in reach and a renewal there worth 3 minutes or more, a build says it once:
  `an anvil within 24 blocks of home would let me renew the elytra (4 phantom membranes, 4 levels) and save about 10
  min on this build`. The chore says once `... would let me renew the elytra (4 phantom membranes, 4 levels) and fly
  the trips I walk now`. Both are requests to the owner, so they are `quiet` lines: the public chat shows them
  (docs/chat-style.md "Levels and channels").
- The lines, each within a chat reply (256 characters): `upkeep: renewed the elytra with 4 phantom membranes (4
  levels): the 5 trips left on this build fly in about 2 min less than walking` (on a long build `...; 1 more renewal
  expected (4 membranes; 5 levels)`, or `...; then 28 trips walked (no phantom membranes left: get more)`), `upkeep: combined two
  netherite pickaxes set aside (184 + 198 -> 625/2031, 2 levels): the 432 cobblestone left to dig on this build go in
  about 2 min less than the digs with stone pickaxe`, `upkeep: put 3 netherite pickaxes set aside for mending (nothing
  mends them here; the mend chore takes them back) and 192 rockets over the 64 kept (no fireworks box) into the home
  chests: 6 more slots, about 3.6 fewer fetch rounds, about 3 min less`. The log has every option with its seconds and
  why one was not taken (`upkeep: the elytra 51/432 for 5 trips of 203 blocks: renew 4 phantom membranes (4 levels)
  (saves 72 s): ...`).

### The time model

One model (bot/src/skills/items/upkeep.ts `UPKEEP`), each value with where it was measured:

| Value | Used | Measured |
|---|---|---|
| a trip walked | 3.8 blocks a second over the straight line | a live map art: trips of 215 to 221 blocks walked in 41 to 72 s (mean 56 s) |
| a trip flown | the flight's own estimate (1.35 blocks a tick and 8 s) and 8 s | live: 272 blocks in 26 to 27 s against an estimate of 18 s; bds-fly: 400 blocks in 24 to 34 s |
| a trip's wear | the takeoff's own need for the trip (wear.ts `tripUses`: the flight's seconds with its slack and a go-around, 1.2 uses a second at the Unbreaking level's share, 4 on top): 12 uses for 216 to 240 blocks with Unbreaking III, so a renewal flies about 32 such trips | live: a renewed elytra (Mending, Unbreaking III) worn again after about 380 uses over trips of 210 to 270 blocks, 12 to 13 a trip; on a flat test server 2 to 8 a trip of 300 blocks |
| the operation | 4 s | live: 3.6 s after the fetch; the repair e2e 3 to 5 s |
| the material | loose 0 s, out of a carried box 6 s, out of the home chests 9 s | live: 4 membranes out of a box in a barrel in 8.7 s |
| a dig | the break table by tier (the digger uses no Efficiency) | cobblestone: a stone pickaxe 0.75 s, a netherite one 0.35 s |
| a stone pickaxe made | 8.5 s, spread over its uses | 13 to 21 s for 2 in a fetch round |
| experience | 0 points a minute at a site; the mend chore 0.375; `!mend` at a furnace 4.2 | docs/survival.md "Mending" |
| a renewal | 300 s over the renewals left after it | a choice: it keeps a margin |
| a park | 9 s for all the slots (one chest visit at home), a slot carrying 64 blocks | the build e2e (below) |
| rockets a trip burns | the flight's estimate (plan.ts `estimateRockets`, the climb as `!goto` counts it) | docs/flight.md "Rockets" |

### Measured

On a flat test server (BDS 1.26.60), before (`autoRepair` off) and after:

- **The elytra, idle at home** (a Mending Unbreaking III elytra at 51 uses, 8 phantom membranes in a home chest, an
  anvil 3 blocks from it, 30 levels; 6 trips of 300 blocks, out and home): every trip walked, 54.8 s each, 329 s in
  all -> the chore renewed it (51 -> 432, 4 membranes, 4 levels), every trip flown, 20.7 s each, 124 s in all.
- **No anvil**: the same trips walked (54.9 s each) and the chore's line said once.
- **The pickaxes in a `clear`** (432 cobblestone, two Mending netherite pickaxes set aside at 184 and 198 uses, no
  usable pickaxe, 30 levels, an anvil by the home chest): dug with stone pickaxes made on the way, 558 s (45 blocks a
  minute) -> combined at the start (184 + 198 -> 625 of 2 031, 2 levels), 293 to 314 s (79 to 85 blocks a minute).
  The decision priced 324 s without against 217 s with the combine; the run saved 244 to 265 s.
- **A build fetched in rounds** (a strip of 384 cells 200 to 390 blocks from home, 2 free slots, the elytra at 51 uses,
  membranes and an anvil by the home chest, 30 levels, three Mending netherite pickaxes set aside and 256 loose rockets
  with no fireworks box): 7 fetch rounds, all 16 trips walked (37 to 70 s each), 977 s from the command, 3 free slots
  at each round's start -> the first round renewed the elytra (the decision: 328 s against 583 s walked) and parked
  the pickaxes and the 192 rockets beyond the 64 kept (6 slots, priced at 3.6 fewer rounds): 4 fetch rounds, every
  trip after the renewal flown (7 trips, 13 to 29 s), 9 free slots at each later round's start, 393 s.

### Still missing

- Only a build (its fetch rounds and its start) and the idle chore decide; `!mine`, `!quarry` and the other jobs keep
  their own rules.
- A spare elytra at home counts only through the swap before a trip (`elytraSpare`), not as an option priced here.
- The piece a combine spends is not priced (it is set aside, so it does nothing for the job either way).
- The scaffold blocks a build still digs are a guess from those dug so far per cell done.
- A trip's wear is the live one (12 uses for 240 blocks with Unbreaking III); on a flat test server the trips wore 2
  to 8, so there the price expects more renewals than happen. The levels gained on the way are not counted.
- A park at a round's end frees its slots from the next round on; a slot is taken to carry 64 blocks.
- The pieces parked are remembered while the bot runs: after a restart they stay in the chests until a mend or a
  person takes them out.
- An anvil farther than a short walk from where the bot stands at home may be refused by the walk; then one line says
  why (`upkeep: the elytra was not renewed: ...`) and the job goes on without.
- The chore and the upkeep never travel for a renewal: from away they wait for the bot to be at home. A worn elytra is
  not renewed before a long trip out that it does not cover; the trip flies what it covers and walks the rest, or is
  walked when that part is too short to be worth a flight ("How far an elytra flies"), and
  `!repair` from anywhere renews it.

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
| `fireworksKeep` | 64 | rockets kept in all (0 to 640, 0 off): `!rockets` crafts to it, `!unload` keeps materials for it and, with no fireworks box, stores the loose rockets beyond it |
| `autoRockets` | off | by day, idle at home under `fireworksKeep`: craft rockets from the home chests into the box |
| `elytraSpare` | on | a trip the elytra does not cover first puts on a better one; off: never swaps |
| `autoElytra` | off | by day, idle at home with a low elytra: put on a better one from the boxes or home chests |
| `autoRepair` | off | by day, idle at home: renew a low elytra with membranes at an anvil (a Mending one when quicker than experience); in a build, the elytra and set-aside pickaxes when it saves time |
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
| `flyKitBurn` | on | plan the climb for the rockets carried (crafted ones push longer); off: plan as for plain rockets |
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
| `fly: no takeoff from here: the climb would go into terrain not loaded yet (...)` | the ground round it has not reached the bot yet: wait a moment and send it again; `!goto` walks and takes off on the way |
| `fly: no takeoff from here: too few rockets for the climb (2 at hand: ...)` | give it rockets; `!goto` walks and takes off on the way where the climb is cheaper |
| `landed (out of rockets) at ...`, then `fly: walking the rest (no rockets left and nothing to craft them from: ...)` | it walks on by itself; give it rockets, or paper and gunpowder, and the walk flies again |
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
- It does not mend or renew an elytra on the way: a trip past the elytra's uses flies what they cover and walks the
  rest (10 000 blocks is past a new elytra: about 7 200 flown, the rest on foot). It does not land midway to craft while
  rockets remain; it crafts before the takeoff and where the rockets ran out. A lost glide with no water bucket is a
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
