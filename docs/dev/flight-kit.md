# Flight kit: rockets and the elytra, how it works

What a flight carries and spends: the flight kit (the elytra, the firework rockets, the fireworks box), how the cruise
spends rockets, how the bot keeps rockets and a flyable elytra on hand, how it renews an elytra at an anvil, how a
flight is kept within the uses its elytra has left, and why the first rocket after the kit moved rockets fires. The
user guide is [../flight.md](../flight.md); the other developer files of the flight are listed in
[flight.md](flight.md); what the server does with an elytra, tick by tick, is
[../flight-envelope.md](../flight-envelope.md). Decisions: [0042](../decisions/0042-elytra-flight.md) (the kit, the
rocket economy), [0097](../decisions/0097-rockets-on-hand.md) (rockets on hand),
[0143](../decisions/0143-the-kit-is-never-a-material.md) (rockets by need, no silent walk),
[0108](../decisions/0108-an-elytra-on-hand.md) (an elytra on hand), [0110](../decisions/0110-mending.md) (mending),
[0121](../decisions/0121-renewing-an-elytra-at-an-anvil.md) (the anvil),
[0107](../decisions/0107-a-flight-never-outlasts-its-elytra.md) (a flight never outlasts its elytra),
[0049](../decisions/0049-long-falls-and-clutch.md) (the fall guard's water bucket clutch).

## The kit

The flight kit is the elytra, the firework rockets and **the fireworks box**: any shulker box whose contents (NBT
`Items`) are firework rockets only, or the box the owner named with `!fly box <slot>` (`!fly box` alone names the held
slot, `!fly box none` forgets the name). Code: `skills/fly/kit.ts` (`readKit`, `kitReady`, `kitLine`, `SupplyWatch`,
the lines), `skills/fly/kitops.ts` (the refill, the swaps). Test: `bot/test/e2e/fly-kit.test.ts`.

- **Never lost.** Never dropped by the keeper (`neverDrop`), never stashed by the stash step (`depositable`; the box is
  never the stash box), never unloaded by `!unload` (the box is kept as `flight_kit`, the rockets by
  `keepOnDropItems`; with no fireworks box only `fireworksKeep` loose rockets, the hotbar's first: unloader.ts
  `looseRocketKeep`, decision 0121 addendum point 14), kept by `!drop items` **and** `!drop all` (`kept the flight kit (elytra, 23 rockets, the fireworks
  box); !drop flightkit drops it`); `!drop flightkit` drops it, the worn elytra included.
- **Never a build's material.** A build never counts, places, parks or stows into the fireworks box, the elytra or the
  rockets, even when it places shulker boxes of the box's colour (docs/build.md "The kit is never a material", decision
  0143); `!bring` never counts the fireworks box as a carried box of its kind.
- **The armour.** The armour pass leaves a worn elytra alone (the flight swaps the chestplate back itself); `!fly` never
  starts without the elytra in the chest slot (`ArmourController.wear`, confirmed by the server's `inventory_slot`). An
  elytra or chestplate worn by hand (`!equip slot <n>`, the panel's **Wear this**) is pinned against the armour pass,
  and the flight's own swaps end that pin (docs/survival.md "Armour worn by hand"): after a landing the chestplate goes
  back on as usual.
- **The refill.** Fewer than `fireworksMin` (16) rockets in the hotbar and some in the box: the box is placed next to
  the bot (`boxSpots`), opened, rockets are taken until the hotbar holds a stack, the box is closed, broken (the
  Digger) and picked up again; before a flight and after a landing, never in the air. Rockets left in the main
  inventory move into the hotbar, and a full hotbar first parks its least useful item (a block or shulker box before
  food before a tool; never the elytra) in a free main slot (a hotbar of tools and shulker boxes used to be refused with
  `no free hotbar slot for the rockets`). With no loose rockets the takeoff is decided on what the refill will give
  (`rocketsForFlight`: the loose rockets, else up to a stack from the box, else from the other carried boxes), the refill
  always runs, and a refill that fails or leaves the box on the ground ends the flight with a line that says so
  (docs/dev/flight.md "A flight from the box alone").
- **The supply lines** (`SupplyWatch`), each once per count: `fireworks low: 9 rockets left and the box is empty; give
  me more (drop them or !bring firework_rocket 64)` when the box is empty and the rockets are under `fireworksMin`
  (with no box carried: `... 9 rockets left and no fireworks box; ...`);
  `elytra worn: 25 uses left; I will not fly until it is mended or replaced` at or under the worn limit,
  `toolWearLimit` (10) + 20 = 30 uses (an elytra has 432 and breaks in the air); a Mending elytra is set aside at its
  mending reserve (`mendAt`, 44 uses): `elytra set aside to be mended: 40 uses left (it has Mending: !mend); I will not
  fly it until then`. `!fly` refuses with the same line. The other refusals of the kit (`kitReady`): `fly: no elytra (I
  need one in the inventory or on my back)`, `fly: no firework rockets (give me some, or a shulker box of them)`.
- **In the air** the controller lands when the uses reach the limit; the limit in the air grows with the height over
  the ground, the takeoff asks whether the elytra covers the trip, and the uses are the server's own count ("A flight
  never outlasts its elytra" below).
- **`!fly status`** says the kit (`kitLine`: `fly: elytra 58/432 (on), 30 rockets (12 in the hotbar), box 64`, with
  ` (worn: no flights)` or ` (set aside to be mended: no flights)`, the named box's slot, the flight under way) and a
  second line on the rockets ("Rockets by need").

## Rocket economy

The model (`GLIDE_RATIO` 10, `ROCKET_CLIMB` 18, `ROCKET_CRUISE_CLIMB` 31; the table under docs/dev/flight.md "Physics"): a
flight of D blocks needs about D / 10 blocks of height; a rocket in the climb buys about 18 blocks (15.7 while burning,
the last one's momentum on top), a rocket fired from a level glide at −38 about 31 (310 blocks of glide), a level boost
about 25 blocks of distance. So the cheapest flight climbs **once** to what the glide needs and glides. Code:
`skills/fly/plan.ts` (`cruiseHeight`, `glideMargin`, `estimateRockets`), `skills/fly/brain.ts` (the cruise's top-ups).
Test: `bot/test/e2e/fly-economy.test.ts`.

- **`cruiseHeight`** = the glide line at the top of the climb (the approach entry, 10 above the target at 56 blocks
  out, plus the remaining distance / 10, with the climb's own run of 1.25 blocks per block taken off) plus the margin
  plus 2, capped `flyMaxClimb` (120) above the start and never under `flyClearance` above the highest known column. The
  older `flyCruise` cap of 25 above the ends is no longer read (the setting stays so older settings files load): it
  made every long flight cruise low and boost level every 100 blocks, 17 rockets for the Realm's flight of 1 490
  blocks.
- **The margin (`glideMargin`)**: `flyMargin` (15) from 600 blocks on, `distance / 30 − 5` under it, 0 under 150 blocks
  (the glide ratio's error grows with the distance flown; a short flight's climb overshoots by its momentum anyway, and
  the planner wants the body low: arriving 15 above the entry at 300 blocks cost a go-around in the offline trips).
- **The cruise fires** only when `height + momentum < glideLine(distance) + margin − 3` (the climb hands over within 3
  of its height: that is on the margin, not under it) **and the body glides at 1.1 or more** (a slow body after the
  climb or a circle sinks while it regains its speed; that sink is not a shortfall: judged while slow it fired two
  needless top-ups at 600 blocks), pitched for the height the rocket should buy (`rocketPitchFor`: the whole 31 at −38
  while more than 310 blocks of glide are ahead, else just enough to arrive about 8 over the margin). While a rocket
  burns the pitch is held: the climb's last one at the climb pitch (levelled off, the boost kills the climb), a top-up
  at its own. The cap bounds the climb's rockets, not a top-up's run-out. Since decision 0107 the cruise also has a
  ceiling ("The cruise's cap" below).
- **Arriving high** (the quantised rockets: up to a rocket's worth over the line) costs time, not rockets: the descent
  geometry (docs/dev/flight.md "Descent geometry"), from 12 above the entry.

The offline model's trips on flat ground against the code before this economy (measured on bds-fly in `fly-economy`
with `FLY_ECON_BASELINE=1`; the bds-fly numbers of the economy itself are in decision 0042):

| Flight | Before (bds-fly) | After, offline model | Climb / top-ups / go-arounds (model) |
|---|---|---|---|
| 300 blocks, flat ground | 1 rocket | 2 | 2 / 0 / 0 (the climb to 36 up: the second rocket's quantum) |
| 600 | 5 | 4 | 4 / 0 / 0 |
| 1200 | 13 | 7 (9 with 12-tick rockets) | 7 / 0 / 0 (the cap: 120 up) |
| 1490 (the Realm's flight) | 17 (the Realm) | 9 | 7 / 2 / 0 |
| 150 to the 3x3 at 40 up | 3 to 5 | 3 | 3 / 0 / 0 |
| 300 to a 5x5 at 20 up | 2 to 4 | 3 | 3 / 0 / 0 |

## Rockets on hand

The rocket economy spends rockets; this keeps them coming. Decision 0097. Code: `skills/fly/rockets.ts` (the rules:
`planRockets`, `rocketRecipe`, `rocketCounts`), `tasks/process/rockets.ts` (the job, `!rockets`, the chore, the
readiness pass, `rocketsReply`, the status lines), `chat/commands-rockets.ts` (the wiring). Tests:
`bot/test/unit/skills/rockets.test.ts`, `bot/test/e2e/home-rockets.test.ts`.

- **The target, `fireworksKeep` (default 64, 0 to 640, 0 = off).** Rockets are counted once in every carried place:
  loose (hotbar and main slots), the fireworks box, the other carried boxes (the flight takes those out before a
  takeoff). `fireworksMin` is not changed by it: it stays the hotbar's refill line before a flight and after a landing,
  and the refill is the flight's own. `!rockets n` takes 1 to 640 (`MAX_ROCKETS`).
- **The recipe.** The server's own `crafting_data` decides: BDS 1.26.60.6 sends one firework rocket recipe without a
  firework star, `paper_sulphur_recipeId`, shapeless, 1 paper and 1 gunpowder for 3 rockets, so it fits the
  inventory's 2 x 2 grid (no table); its output's NBT is `Fireworks {Explosions: [], Flight: 1}`. The 20 recipes with a
  star are never used (`rocketRecipe`). Paper is shaped, 3 sugar cane in a row (3 x 1) for 3 paper: it needs a crafting
  table. Flight durations 2 and 3 exist only as the game's multi recipes, which the recipe index does not keep. Without
  the recipe the plan says `no rocket recipe yet (the server sends it at join)`.
- **The duration: 1.** The only one the recipe gives, and the measurement agrees (400 blocks over flat ground,
  `fly-open` flat400, 3 flights a side, `flyKitBurn` off as on the live bot): the script API's plain rockets 2 rockets a
  flight (2 in the climb), 499 to 515 ticks; crafted rockets of duration 1, 1, 1 and 2 rockets (1 in the climb; the
  third flight topped 28 over its cruise and took a cruise rocket), 441, 441 and 620 ticks. Every flight within 0.7 of
  its cell, no damage. One crafted rocket climbs as far as two plain ones; a longer burn is not needed.
- **The flight knows what it carries.** The flight reads a rocket's duration from the item (`ItemStack.flight`, the
  NBT's `Fireworks.Flight`; docs/dev/flight.md "The open-air flight on the burn of the rockets at hand"). The
  crafter writes the recipe output's wire extra data onto the slot it crafts into (`RecipeOutput.extra`), so the model
  has the NBT at once (a stack the crafter made used to have no wire item until the server sent the slot, read as a
  plain rocket, and its first use echoed an item without NBT and was refused once: "The first rocket after the kit
  moved rockets" below), and a crafted stack never lands on a stack of another flight duration (the server refuses
  that merge; `destinationSlot`).
- **The stock rule (`planRockets`), the cheapest source first:** rockets out of the chests at home (in reach of home:
  within the milk's `homeChestRadius` + 8 across and 16 up or down, wider than the home logistics' 8 blocks; docs/home.md
  "Room for a take", which also unloads loot first when every slot is full); then crafts, ceil(missing / 3) of them:
  gunpowder and paper loose, out of the carried boxes (`Supply.ensure`), out of the home chests (in reach); paper from
  sugar cane only when there is not enough paper and a crafting table is carried or near. A material taken from home
  keeps one free slot for the crafted stack (two for sugar cane: the paper, then the rockets). Gunpowder is never
  farmed: with none anywhere the plan, `!rockets` and `!rockets status` say so (`rockets: 0 of 64 carried; 64 short: no
  gunpowder (carried, in the boxes or at home)`), and `!status` in short (`rockets 0/64 (no gunpowder)`).
- **Where the rockets go.** The chore and `!rockets` put the crafted rockets into the fireworks box when one is carried
  (any room it has; a box of rockets only, so it stays the fireworks box, `Supply.putInto`); with no fireworks box they
  stay loose. The room chore's rule (loose rockets beyond two stacks into the box) is unchanged.
- **Where it runs.** `!rockets [n] | status` (a user process, priority 40); the rockets chore (auto, priority 30,
  `autoRockets`, default off): by day, idle, in the home area (docs/dev/home.md "The home area"; Track RF23, before: within 16 blocks of home), no hostile within 16 that can reach the bot or
  shoot it (`ROCKETS_THREAT`, Track CT1: docs/dev/survival.md "The mend chore"; `not now: ...` in `!rockets
  status`), under
  the target with a step to take; 30 s after a pass that gained rockets, 10 minutes after one that did not; it walks
  home after. The trip readiness (docs/dev/pve.md "Trip readiness"): before a long trip that may fly (`autoFly` on, an
  elytra above its worn limit, farther than `flyMin`) with fewer rockets than the flight's need (twice the energy
  model's estimate for the way out, never under `fireworksMin`, at most `fireworksKeep`; an unknown goal wants
  `fireworksMin`) and the materials for one craft carried: a `rockets` phase crafts from what is carried (loose and in
  the carried boxes; never the chests at home, never a walk to storage) and leaves the rockets loose for the flight.
- **The unload keeps one craft round.** `!unload` and the room chore's box step keep the rockets (the flight kit) and
  the materials for one round to `fireworksKeep` from nothing: ceil(keep / 3) paper and gunpowder (22 each for 64),
  and sugar cane (a multiple of 3) for the paper of that round not carried (keep reason `rocket_reserve`); the rest is
  stored like loot.
- **Shown.** `!status` has a `rockets N/K (...)` part while rockets are carried, or with `fireworksKeep` over 0 while an
  elytra that may fly is at hand or `autoRockets` is on (`RocketsController.shown`: a bot with neither never set the
  goal); the web panel's vitals a `rockets` row on the same rule, hidden otherwise:
  `40 of 64 (12 loose, 28 in the box), 10 gunpowder, 4 paper`. `!rockets status`: `rockets: 40 of 64 (12 loose, 28 in the fireworks box, 0 in other
  boxes; 0 at home); gunpowder N carried, N in boxes, N at home; paper ...; sugar cane ...; a crafting table near or
  carried; autoRockets off; next: ...`. The job's reply (`rocketsReply`): `rockets: 64 carried (60 crafted, 6 paper from
  sugar cane, 60 into the fireworks box)`, with `N short of K: <why>` when it fell short.

## Rockets by need

Decision 0143. Code: `skills/fly/kit.ts` (`rocketNeed`, `rocketsAtHand`, `rocketsShortLine`, `rocketsStatusLine`),
`chat/commands-fly.ts` (`flightNeed`, `kitWhy`). Tests: `bot/test/e2e/fly-need.test.ts`,
`bot/test/unit/skills/kit-kept.test.ts`.

`fireworksMin` is no flight threshold: it is the hotbar's refill threshold from the box, and when the owner is asked
for more (its help says so). An automatic flight (`!goto`, `!come`, the trip home, a build's trip, the walk's
re-check, the floor search) is decided by the rockets the way needs.

- **The need.** An automatic flight of D blocks goes when the rockets at hand, loose, in the fireworks box and in the
  other carried boxes, are at least `ROCKET_NEED_MARGIN` (2) times the energy model's rockets for D (plan.ts
  `estimateRockets`, with the climb the trip readiness counts: `min(flyMaxClimb, D / 10 + 12)`), at least 1. The margin
  is the trip readiness's (twice the estimate): crafted rockets burn shorter, a go-around or the climb out of a valley
  costs more, and the Realm's 1 490 blocks fired 9 to 10 where the model says 8. With `flyMaxClimb` 120: 300 blocks
  want 6, 600 want 8, 1 000 want 14, 1 490 want 16.
- **Under `fireworksMin` with no box**, the flight still goes when the rockets cover it, and the owner is asked for
  more once a count (`fireworks low: 20 rockets left and the box is empty; give me more ...`, the `SupplyWatch` line,
  also after the landing). The refill rules are unchanged: under `fireworksMin` in the hotbar and rockets in the box,
  the box refills the hotbar before the takeoff and after the landing.
- **Too few for the way**: the trip walks and says so (`walking to home (612 blocks), not flying: 3 rockets at hand
  (loose, in the boxes) and the flight of 612 blocks needs about 10: give me 7 more, or 3 paper and 3 gunpowder`; "No
  silent walk"; the tail is `rocketsShortLine`'s, 3 rockets a craft). The elytra is asked first (an
  elytra at all, worn, then the trip's cover): a 99 km trip with 64 rockets and an elytra of 58 uses says the elytra,
  not the 646 rockets.
- `!fly <goal>` itself flies with any rocket at hand (the owner's command), after crafting up to the need from what
  it carries ("Long trips with no box").
- **`!fly status`** has a second line: the rockets at hand, the fireworks box or that there is none (nothing refills the
  hotbar then), and what a flight of `flyMin` blocks and one of 1 000 burn and want at hand: `fly: rockets: 30 at hand;
  no fireworks box (nothing refills the hotbar under fireworksMin 16); a 50-block flight burns about 1 (wants 2 at
  hand), a 1000-block one about 7 (wants 14 at hand)`. Rockets in other carried boxes add ` (N in my other boxes)`; a
  carried box says `the fireworks box holds N`.

## Long trips with no box

Decision 0097 addendum (Track FR1). Code: `tasks/process/rockets.ts` (`tripNeed`, `tripRun`, `craftFor`),
`tasks/process/readiness.ts` (`TripStock.craftFor`), `chat/commands-fly.ts` (`priceRockets`, `priced`, `craftHere`,
`outOfRockets`, the `!fly` craft before the takeoff), `skills/fly/kit.ts` (`rocketsShortLine`, `tripPriceLine`,
`PRICE_SAID_FROM`), `skills/fly/plan.ts` (`LONG_BURN_PER`), `skills/fly/brain.ts` (the end reason of a body out of
rockets before a solid). Tests: `bot/test/unit/skills/fly-long.test.ts`, `bot/test/unit/skills/fly.test.ts` "long
trips with no box", `bot/test/e2e/fly-long.test.ts`.

With no fireworks box the rockets at hand are all a trip has. The rules:

- **The need stays the plain rocket's, twice over** ("Rockets by need"). Crafted rockets (flight duration 1) climb
  about twice as far, so a flight on them burns 0.4 to 0.7 of the plain estimate on flat ground; the margin is kept for
  real ground (the Realm's 1 490 blocks fired 9 to 10, where flat ground fires about 5).
- **The readiness crafts to the trip's need.** The trip readiness's rockets step crafts from what is carried up to
  `fireworksKeep`, or up to the flight's own need when that is more (`tripNeed`: past about 6 000 blocks with
  `flyMaxClimb` 120: 7 000 blocks want 52, 10 000 want 72). It used to stop at `fireworksKeep` and the trip walked.
- **`!fly` crafts before the takeoff.** Under its need, with paper and gunpowder carried, `!fly` crafts first
  (`craftFor`: up to the need or `fireworksKeep`, what is carried only, the rockets left loose), once a command, then
  runs again. With nothing to craft from it flies and says, in a line of its own, that it may come down and walk:
  `fly: 4 rockets at hand, under the 26 I want for this flight: if they run out I come down and walk the rest`.
- **`!fly` keeps its own rule under a roof.** From under a roof `!fly` walks to a takeoff site as a trip does, but asks
  the decision with its own rule (`autoFly` `own`: any rocket at hand, the elytra's rules unchanged, and on with
  `autoFly` off), carried through the takeoff site, the walk out to open sky, the re-checks on the way and the retry
  after a short landing. A refusal is said (`walking to X (N blocks), not flying: ...`), and a flight under its need
  says the warning above with its first line. It used to ask with the automatic rule: refused on the need, logged and
  not said, it walked the whole way.
- **A trip that crafts first decides after.** A trip whose readiness would craft rockets from what is carried
  (`TripStock.needed`) crafts them before the flight is decided when nothing else holds the body (`rocketsFirst`), so
  the decision sees them. While a chore holds the body the readiness crafts them in the walk as before and the walk's
  reason names it: `not flying: I craft rockets from the paper and gunpowder I carry first (none at hand), then fly if
  they cover the way`. A trip said `not flying: no firework rockets` and crafted 66 half a second later.
- **The price, from 1 000 blocks** (`PRICE_SAID_FROM`): the first line of a flight ends `about N rockets of the M at
  hand and U of the elytra's uses`. N is the energy model with `LONG_BURN_PER` (climb 36, cruise top-up 42) when the
  rockets at hand are crafted, else the plain model; U is the flight's seconds (one use a second) with 15 % on them
  (`wear.ts priceUses`: `flightSeconds` times `WEAR.tripSlack`, times the share an Unbreaking elytra wears), and the
  seconds said are the same (`priceSeconds`). Under the need the price leaves the rockets at hand out (`about N rockets
  and U of the elytra's uses`): the warning says them, once.
- **The price is not low** (Track FR7). `flightSeconds` (the distance over 27, and 8) was under every trip the Realm
  flew on crafted rockets, by 4.3 s on average (296 blocks: 21.5 s against 19; 1 716: 80.8 against 72, a go-around
  after a phantom's hit in it); with the 15 % the six trips are priced 2 under to 5 over (1 716 blocks: 83). On the
  flat test server's trips (500 to 3 000 blocks) it is 2 under to 30 over (the flat 3 000-block trips flew 107 to 116
  s). The takeoff's ask (`tripUses`, with its hold) stays over every measured flight, so the part's margin is
  unchanged.
- **Out of rockets in the air.** A body gliding down with no rocket left before a solid it cannot clear ends
  `no_rockets` (it ended `roof`, and the line said `no open sky ahead: a roof; walk outside first`); the landing is
  the same. A trip whose flight ended `no_rockets` no longer ends there: the rest of the way over `flyMin` gets rockets
  crafted where the body stands, and the trip goes on through the flying walk, which flies again once the rockets
  cover the rest; with nothing to craft from it walks and says what would help. `!fly` does the same, for a player
  too. The walk then says nothing of its own (the line `fly: walking the rest (...)` said why: one walk line, not
  two), and the flight's end is a step of its trip (`flyResult`: `no_rockets` on a leg is `onward`), not `job fly
  failed`.
- **Out of rockets is what ended it, wherever it came down** (Track FR4). A flight that fired rockets, has none at
  hand and stands more than `APPROACH_DISTANCE` (56) from its landing with nothing else having ended it (the glide set
  down on ground the flight's model did not hold: a ledge under an eave, columns not loaded) ends `no_rockets`, not
  `landed_off` (brain.ts `outcome`, `ranOut`); the log keeps the `why` of the touchdown. It used to be told as `fly:
  missed <goal> ...`, its long walk unsaid (the Realm: 3 363 blocks). Inside the approach's reach the landing
  families own the touchdown and a miss stays a miss. The glide itself is unchanged: offline (a ridge, steps, a plateau
  30 high, 1 or 2 rockets over 1 500 blocks) the out-of-rockets glide lands before the rise with no impact; on
  ground the flight does not see it sets down at about -0.15 a tick, a soft touchdown (the Realm's -0.19).
- **The rockets said once a trip, at one level** (Track FR4). The warning of a flight under its need is said at the
  level of the flight's own line (`sayFlight` at `flightLevel`: a roofed `!fly`'s was at the default verbose level,
  the open one's at normal), and the flight takes the rockets as said (`FlyProcess.rocketsSaid`, set by `start` for a
  target whose warning `sayFlight` just said, and by the open `!fly` after its warning): its landing says no `fireworks
  low` for the rockets that are left.
- **A walk for want of rockets says what would help**: `...: give me 10 more, or 4 paper and 4 gunpowder`.
- Lines over the chat's byte limit are cut by the server: the warning and the out-of-rockets line are their own
  messages after the flight's line (a joined line was cut on bds-fly2).

### The planner, by distance

`flyMaxClimb` 120, a new Mending elytra (432 uses), the plain model:

| distance | estimate | need at hand | readiness target | flight s | walk min | elytra uses | covered |
|---|---|---|---|---|---|---|---|
| 500 | 4 | 8 | 16 | 27 | 1.5 | 49 | yes |
| 1 000 | 7 | 14 | 16 | 45 | 3.0 | 74 | yes |
| 3 000 | 13 | 26 | 26 | 119 | 8.9 | 176 | yes |
| 7 000 | 26 | 52 | 52 | 267 | 20.8 | 380 | yes |
| 10 000 | 36 | 72 | 72 | 378 | 29.7 | 533 | no: walked |

A new elytra flies about 7 000 blocks (Mending; 7 200 plain); a trip past that walks all the way.

### Measured

bds-fly2 (flat, peaceful), crafted rockets, `flyKitBurn` off, no box; before (base, one run) and after (two runs):

| case | before | after |
|---|---|---|
| `!goto` 500, 64 rockets | flown 33 s, 2 rockets, 29 uses | flown 27 and 38 s, 2 rockets, 24 and 32 uses |
| `!goto` 1 000, 64 rockets | flown 48 s, 3 rockets, 44 uses | flown 47 and 58 s, 3 and 4 rockets, 44 and 52 uses; priced 4 and 45 |
| `!goto` 3 000, 64 rockets | flown 115 s, 9 rockets (4 climb, 5 cruise), 113 uses | flown 111 s, 9 and 10 rockets, 109 and 106 uses; priced 9 and 119 |
| `!goto` 3 000, 16 rockets, nothing to craft from | walked: `needs about 26` | walked: `needs about 26: give me 10 more, or 4 paper and 4 gunpowder` |
| `!fly` 3 000, 4 rockets, nothing to craft from | down about 1 340 short as `a roof; walk outside first` (a solid on the way), then walked | warned up front; down 1 578 and 1 423 short as `landed (out of rockets)`, then `walking the rest (...: give me rockets, or paper and gunpowder)` and walked |
| `!fly` 3 000, 4 rockets, 22 paper and 22 gunpowder | took off on 4, down 1 413 short, then crafted 62 on the ground and walked 1 413 blocks | crafted 60 first, flown 111 and 119 s on 9 rockets, landed on the goal, 55 left |

The 3 000-block flights on crafted rockets climbed to about 240 over the ground where 60 was planned (`flyKitBurn`
off plans for plain rockets' burn).

## No silent walk

Decision 0143. Code: `chat/commands-fly.ts` (`decline`, `sayWalk`, `tripFly`, `WALK_SAY_MS`). Test:
`bot/test/e2e/fly-need.test.ts`.

A trip farther than `flyMin` whose automatic flight is refused says why, in the log and once in chat:
`walking to <goal> (<blocks> blocks), not flying: <why>`. The reasons are the refusal's own words: no elytra, the
elytra worn or set aside to be mended, no rockets, too few rockets for the way, a trip the elytra does not cover (the
cover line, with the spare's note), the Nether ceiling, no refill where the body stands (nothing loose and the box
cannot be set down), and a landing that is where the body stands. A closed sky and a refused takeoff are said by their
own lines (the takeoff site's line,
`fly: no open sky here ...; walking towards ... and taking off outside`).

- The trips that say it: `!goto` and every walk through the flying walk (a build's trips go that way), `!come`, the
  trips home the bot makes by itself (they say a closed sky too: they do not walk out of one), and each takeoff try of
  the walk out.
- The same line for the same goal is not said again within `WALK_SAY_MS` (60 s: the calls one trip makes in a row); the
  walk's own re-checks every `flyRecheckBlocks` say nothing. `autoFly` off, a trip under `flyMin` and a flight already
  in the air say nothing.
- The cover line (`noCover`) is the trip's reason (`coverWhy` drops its `fly: ` and its own `: not flying`): it used to
  be said and then the walk said nothing more, and on the trip home not at all.
- A build's trip line reads the last reason (`walkWhy`): `not flying: <why>`.

## An elytra on hand

A flight wears its elytra about one use a second ("A flight never outlasts its elytra" below), and a trip the elytra
does not cover is walked. This keeps a flyable elytra on hand from what the bot already has. Decision 0108. Code:
`skills/supply/elytra.ts` (the rules: `chooseElytra`, `elytraPieces`, `elytraToStore`, the lines),
`tasks/process/elytra.ts` (the job, `!elytra`, the chore, the takeoff's question `forTrip`, the readiness pass),
`chat/commands-elytra.ts` (the wiring); the hooks in `chat/commands-fly.ts` (`spareFor`) and `tasks/process/fly.ts`
(`FlyDeps.elytra`). Tests: `bot/test/unit/skills/elytra-spare.test.ts`, `bot/test/e2e/fly-elytra-spare.test.ts`
(`K4_BEFORE=1` runs with `elytraSpare` off: every hook then returns before it does anything).

A swap at the takeoff's checks (`spareFor` with the flight's shape, after the flight's first line named the elytra
worn) is said at that line's level: `fly: the elytra I wore (263/432) does not cover this trip: flying on another
(432/432)` (Track FR4, kit.ts `spareOnLine`; `forTrip` returns the uses before and after). `!fly`'s own swap before its
reply needs no line: the reply names the one put on.

The flight kit reads one elytra: the one on the back, else the best carried (`elytraAtHand`, Track SB2): Mending first
(the bot's own elytra, kept up by experience), then the most uses left, then the one flown last (its mark kept as it
came off the back after a landing: the uses, the enchantments, the prior work and the name; the kit memory), then the
first slot. The stock rule's "elytra at hand" (`elytraPieces`) and the repair chore read the same one. Before, it was
the first carried in slot order: on a Realm a worn plain elytra (62/432) given into an earlier slot became the one at
hand, and the repair chore renewed it as the elytra in use (RC24). The kit looks in no box or chest; the stock rule
below is what finds the others.

### Choosing a spare

- **When.** The elytra at hand (on the back, else the one the kit puts on) does not cover the trip (`tripCover`), or,
  for `!elytra` and the chore, has fewer than `ELYTRA_LOW_USES` (100) uses over its worn limit (about a flight of 1 500
  blocks). A trip no new elytra covers asks nothing: the cover line already says "more than a new elytra has".
- **The cheapest source first.** Loose in the inventory (one inventory request), then in a carried shulker box (the box
  placed beside the bot, opened, the one elytra taken out, the box broken and picked up again, as every box take of the
  Supply layer, `Supply.takeFromBox`; a box that gave none is not asked again for `ELYTRA_BOX_RETRY_MS`, 2 minutes),
  then the chests at home, only while they are in reach (the milk's and the rockets' rule: within `homeChestRadius` + 8
  of home, docs/home.md "Room for a take"). The trip readiness never takes from home.
- **Which one.** Of those in a source that cover the need, the one with the most uses left (by what it flies: below).
  Every swap is a body action, and the most uses give the most trips before the next one; a worn spare is not wasted by
  this, it is taken once it is the best left. The best fit (the fewest uses that still cover the trip) was weighed and
  not taken: it keeps a new elytra back for a long trip, but the one it puts on covers this trip only, so the next trip
  swaps again. A spare that does not cover the need, or flies less than the one at hand, is never put on. In a home
  chest the uses are read at the chest (the chest memory keeps counts only; `WithdrawRequest.pick`): only a stack that
  covers the need is taken, the most uses first.
- **The swap.** With the worn one on the back: one armour swap, the worn one into the spare's slot. With no elytra worn
  (the chestplate on, as between flights): the spare goes on the back in place of the chestplate (Track SB2: the kit
  chooses by worth, not slot, so a slot exchange no longer chooses; the chestplate goes back on after the landing, and
  the armour pass leaves a worn elytra on till then). From a box or a chest the elytra comes loose first, then the same
  swap (none is needed when it is the best carried). The worn one stays carried.
- **The keep rule** (`elytraToStore`, `UnloadSlot.store`). `!unload` stores every carried elytra that is low (under 100
  uses over its worn limit, by what it flies) and has no Mending, beside the one with the most uses, which always
  stays: the only flyable elytra is never stored, a better spare is kept (the cheapest source away from home), a
  Mending one is kept to be mended (docs/home.md).
- **It says what it needs.** A refused trip: `fly: the elytra has 58 uses left (30 kept for the landing) and the trip of
  400 blocks needs about 43: not flying; no spare that covers it (carried, in the boxes or at home in reach); walking`
  (with the spares' uses when some are short, `the spare carried: 40/432`, and `N at home, out of reach`); `!fly` says
  the same before `(walk: !goto)`, and its `no elytra` and worn-elytra lines carry the same tail. A damaged Mending
  elytra adds `; it has Mending: !mend elytra mends it (N experience)`.
- **Where it runs.** The takeoff: `!goto`, `!come`, the trip home and `!fly` ask the rule before a trip is refused for
  its elytra, and the flight's preparation asks it again before the kit check (a walk's re-checks only look: nothing
  moves while a walk runs); the trip readiness (docs/dev/pve.md "Trip readiness") an `elytra` phase before a long trip that
  may fly, carried sources only; `!elytra [status]` (a user process, priority 40); the elytra chore (auto, priority 30,
  `autoElytra`, default off): by day, idle, in the home area (docs/dev/home.md "The home area"; Track RF23, before: within 16 blocks of home), no hostile within 16 that can
  reach the bot or shoot it (`ELYTRA_THREAT`, Track CT1: docs/dev/survival.md "The mend chore"; `not now:
  ...` in `!elytra status`). It runs before the rockets in the registration order, since the rockets' trip step asks whether
  the kit flies. `elytraSpare` (default on) switches the takeoff's and the readiness's swap and the keep rule; off, the
  bot does none of it.
- **Shown.** `!elytra status`: `elytra 58/432 (covers about 120 blocks); spares: 432 loose; worn limit 30; autoElytra
  off` (`no spare (carried, in the boxes or at home in reach)` when none; `worn spares: ...` for those that fly less).
  The elytras at home are split by what is known of them (`homeSplit`, decision 0121 addendum 6): the chest memory
  keeps each loose elytra's wear at every read (`ChestRecord.elytra`: uses, Mending, Unbreaking, the number of
  enchantments, the prior-work tag; skills/home/logistics.ts `remember`, supply/elytra.ts `elytraWearOf`), so one is
  said by its uses (`58 at home`); the memory's count beyond those is `N at home (wear unknown)` (a chest read before
  the wear was kept); and the elytras on a Nether trip's park note (tasks/process/nether-owed.ts `ParkedReturn.owed`,
  matched out of the known ones by `sameWear`) are the bot's own: `left at home by a trip: 432/432 (taken back when I
  am home)`, never a spare. Only a known wear under the worn limit is a `worn spare`. RC21 read `worn spares: 2 at
  home (out of reach)` for the real 432/432 elytra, parked by a trip, and a spare at 58. The home's records come from
  the overworld's memory in any dimension (skills/home/logistics.ts `homeRecords(dim)`; the chest memory is per
  dimension, so in the Nether `records()` is the Nether's), out of reach there (Track RP1: RC22's `!elytra status` in
  the Nether left out the spare at home). `chooseElytra` still counts
  every elytra at home (it reads the uses at the chest).
  `!status` has an `elytra` part; the web panel's vitals an `elytra` row (`410/432 on, spares 432 (box), 1 at home`). The
  `!elytra` reply (`elytraReply`): `elytra: put on the spare from a carried box: 432/432 (...); the worn one (58/432) is
  carried`, `elytra: ... covers it already`, or what is missing.

### What an elytra flies: Unbreaking in the stock rule

- **A piece is worth what it flies, not its uses.** Every rule of the stock reads a piece's Unbreaking level (the
  item's enchantment 17 and its level; in a carried box the NBT `ench` list) and spends its uses over the worn limit at
  that level's share (`spendable`: uses over the limit over the share, the table in "Unbreaking at the takeoff" below).
  `covers`, the choice within a source, the "never a piece worse than the one at hand" rule, the home pick and the keep
  rule all compare that. An Unbreaking III elytra with 150 uses is put on before a bare one with 300 (120 over the
  limit at 0.26 is about 460 bare uses); one with 100 is kept and a bare 120 stored as low.
- **A trip no bare elytra covers** is asked of the best level to hand before it is called never covered: 12 000 blocks
  are more than a new bare elytra flies, a new Unbreaking III one carried covers them and is put on.
- The status and stock lines name the level: `60/432 (Unbreaking III, covers about 1600 blocks)`.

### The second cover check asks for a spare too

The flight's preparation checks the cover again with the climb known and the elytra on the back, where the count is
the server's. The first ask (before anything moved) does not always see what this one sees: the model's count can be
ahead of the server's (232 against 170 once on the Realm, before the count was the server's), and a climb of more than
120 blocks is known only here. When this check fails, the stock rule is asked again with the trip's hold and climb
(carried sources only, as the readiness); a spare that covers it is put on and the trip flies; else the refusal
carries the rule's tail (`...: not flying; no spare that covers it ...`) and the chestplate goes back on. Unit tests: a
case where the model's 232 became the server's 170 and a carried spare of 432 was put on; the same with no spare,
refused with the tail.

### Other ways to renew an elytra

- **Mending.** On bds-fly, 3 runs, a Mending elytra at 132 uses and 10 experience orbs summoned at the feet: worn on the
  back +20 uses (152), held in the main hand +20, carried in the inventory +0; `/xp 200` with it worn +0 (the command
  gives levels, no orbs). So a Mending elytra is mended only while worn or held. Between flights the bot wears its
  chestplate and carries the elytra, so it is not mended on the ground without help, and a Mending elytra is set aside
  at its mending reserve (`mendAt`, 44 uses), not flown. Decision 0110 mends it from the experience the bot gathers
  itself (the rules, the numbers and `!mend`: docs/dev/survival.md "Mending"): at every furnace output take and
  whenever orbs come near with the hand free and no hostile able to reach the bot during the hold (`mendOnTheWay`,
  default on; docs/dev/survival.md "The hold rule") the bot holds the carried elytra in the main hand for that moment (the
  offhand refuses an elytra) and gives the hand back after; the chestplate stays on. `!mend elytra` gathers experience
  on purpose (the furnaces' outputs, a smelt of what is carried or in the home chests in reach, coal or other ore
  near). `!elytra status` and the takeoff's refusal add `it has Mending: !mend elytra mends it (N experience)` for a
  damaged Mending elytra (`USES_PER_XP`: 2 uses a point), and the test harness keeps a Mending elytra instead of
  replacing it with a plain fresh one. Wearing it at an experience farm (a walk there, the elytra on instead of the
  chestplate) would move the body and give up the chestplate: not built.
- **Two worn elytra in the crafting grid.** The server sends no grid recipe that makes or repairs an elytra (0 of the
  3 287 shaped and shapeless recipes); it sends 14 multi recipes (recipes whose output the server computes itself, the
  grid repair of two worn items being of that kind in the game; the packet gives only a uuid and a network id each, so
  which is which is not known). The recipe index keeps shaped and shapeless recipes only (`RecipeIndex.multi` records
  the uuids). The crafter would have to send a multi recipe's network id and predict an output the server computes (the
  sum of both uses and a bonus); whether BDS takes that request was not measured. Since Track RF11 the join is
  measured on bows (docs/dev/inventory.md "Bows of one kind combine": BDS takes it, the wear is both uses and 5 %) and
  `Crafter.combine` sends it. Track EL1 measured two elytras through it on BDS 1.26.60 (e2e home-elytra-renew `grid`):
  58 + 40 uses -> one elytra at 119/432 (both and 5 % of 432, 21) in 0.4 s, no levels; an Unbreaking III elytra with a
  prior-work penalty of 1 joined with a plain 40 -> 301/432 with no enchantment and no penalty (read back after a
  resync). So the grid keeps no enchantment (Mending and Unbreaking lost) and resets the penalty. The spare pass joins
  two plain worn spares this way ("Worn spares" below); a Mending elytra never goes into the grid.
- **The anvil**: phantom membranes or a second elytra ("Renewing an elytra at an anvil" below).

## Renewing an elytra at an anvil

An elytra has 432 uses. One with Mending is mended from experience (decision 0110); one without is renewed at an anvil:
`!repair`, and the `autoRepair` chore (default off). Decision 0121. Code: `bot/src/skills/items/anvil.ts` (the rules,
pure: `planRepair`'s parts `materialOp`, `combineOp`, `chooseBase`, `checkOp`, `penaltyLine`), `bot/src/skills/items/anvil-use.ts`
(one operation over the protocol, `AnvilUser`), `bot/src/tasks/process/repair.ts` (the plan, the job, the chore, the
takeoff's hint, the replies), `bot/src/chat/commands-repair.ts` (the command, `parseRepairArgs`, its wiring). Tests:
`bot/test/unit/skills/anvil-repair.test.ts`, `bot/test/e2e/repair.test.ts`.

### The anvil's rules, as measured

Measured on BDS 1.26.60.6 with `test/e2e/repair.test.ts` (`REPAIR_PROBE=ops`: runs of operations on a flat, peaceful
test server, the levels paid read from the experience attribute, the item read back from the server after each one;
`REPAIR_PROBE=wire` the packets). Phantom membranes still repair an elytra in Bedrock.

| What | Measured |
|------|----------|
| A phantom membrane | gives back 108 uses (a quarter of 432, `UNIT_SHARE` 0.25) for 1 level (`UNIT_LEVELS`). 1 membrane on 100 damage: 0 damage, 1 level; 4 at once on 431 damage: 0 damage, 4 levels |
| The units taken | exactly `ceil(damage / 108)`: 4 placed on 300 damage, 3 taken and 1 left in the material slot; a request that consumes 4 there is refused (`error`) and nothing moves |
| Two elytras combined | the uses of both plus 51 (12 % of 432, `COMBINE_BONUS` 0.12), at most 432: 300 damage + 350 damage -> 167 damage, 2 levels (`COMBINE_LEVELS`); onto a full target the repair itself costs nothing |
| Enchantments, combined | merged into the result. One the sacrifice brings and the target lacks costs its level x a multiplier: Mending 4 (a plain target + a Mending sacrifice: 6 levels, the other way round 2), Unbreaking 2 a level (Unbreaking III: 8 levels, the other way round 2); the same enchantment at the same level on both costs nothing (Mending + Mending, Unbreaking III + Unbreaking III: 2 levels) |
| A Mending book on a plain elytra | 2 levels (the book's multiplier is half), the uses unchanged, the tag 1 |
| The prior-work penalty (NBT `RepairCost`) | 0, then 2 x the larger tag of the two + 1 after each operation (`nextPenalty`): 1, 3, 7, 15, 31, 63. Every operation costs both pieces' tags too: four renewals of one membrane each cost 1, 2, 4, 8 levels; a combine of a tagged 1 and an untagged piece 3, of two tagged 1 pieces 4 |
| Too expensive | 40 levels or more (`TOO_EXPENSIVE`) refused with status 9 (the status of too few levels; nothing moves): 15 + 15 + Mending 4 + Unbreaking III 6 = 40 refused; with Unbreaking II 38 paid, with a rename on top 39 paid |
| Too few levels | status 9; the levels and the items stay |
| A rename | 1 level, the tag unchanged (six renames in a row: the tag stayed 0). An operation that does not send the item's name back clears it and costs 1 more; one that sends it keeps it at no cost |
| The worn elytra | not a source while the anvil is open: with the elytra on the back the request is refused (status 9) |
| The anvil | wears down by chance as it is used (the game's documented chance is 12 % a use; in the probes a fresh anvil went `chipped_anvil` after its 1st to 3rd use in 3 of the groups of operations) and breaks in the end; a chipped anvil worked alike (`damaged_anvil` not tried). `ANVIL_BLOCKS`: `anvil`, `chipped_anvil`, `damaged_anvil` |

### How the bot drives the anvil

1. The chest click on the anvil block opens it (`container_open`, window type `anvil`); no screen of the bot's own.
2. **Fill**: one `item_stack_request` of `place` actions: the target (count 1) from its player slot into
   `anvil_input` slot 1; the material (exactly the units the repair takes) or the second piece into `anvil_material`
   slot 2. The response gives the stack ids there.
3. **Craft**: one request: `{ type_id: 'optional', legacy_type_id: 15 (BDS's CraftRecipeOptional), recipe_network_id: 0,
   filtered_string_index: -1 }` (`OPTIONAL_WIRE_TYPE` 15; or `0` with the item's name as `custom_names[0]` and cause
   `anvil_text`: the name kept), `consume` 1 from `anvil_input`, `consume` the units from `anvil_material`, `place` 1
   from `creative_output` slot 50 (stack id: the request's own id) into the target's slot. On ok the response's slot
   has the new stack id and `durability_correction` (the damage after); no `inventory_slot` follows, so the result's
   NBT (the tag, the name) is read back with a resync. The levels drop in `update_attributes` right after.
4. **Back**: what the anvil still holds (material the server did not take; the target after a refusal) is placed back
   in the slots it came from; then the screen closes.
5. **A worn elytra** is taken off first (the inventory screen: `place` from the armour slot to an empty slot) and put
   on again afterwards (the armour's own move).

Request ids run from -500001 down (the other ranges: world/containers.ts from -1, survival/screen.ts -100001,
food/cook.ts -200001, combat/shield.ts -300001, craft/crafter.ts -400001).

### What `!repair` renews and how

- **What is renewed**: the elytra at hand (on the back, else the one the flight kit puts on), or with `!repair <item>`
  the most worn carried piece of that item.
- **How**: the item's repair material first (phantom membranes for the elytra), as many as the damage needs and there
  are: they cost a level each and spend no second elytra. From the inventory, the carried boxes or the chests at home
  in reach (the Supply's route, the walk to the chests included). Without any, a second one combined: carried, out of
  a carried box or out of the chests at home in reach (the elytra stock's sources). `membranes` or `combine` forces
  one.
- **The base of a combine** is the piece whose enchantments the other lacks: the result has both pieces' uses and
  enchantments either way round, so the enchanted one as the base is cheaper (a Mending elytra: 2 levels against 6).
  Every way round of every second piece is planned; the most uses wins, then the most enchantments, then the fewest
  levels. The reply names the base and the levels both ways.
- **The checks before it pays** (`checkOp`), in order, each a plain refusal with nothing moved: nothing to gain; too
  expensive (40 levels or more: the bot does not try); the levels not known yet or short; the item's **last renewal**
  (an operation that leaves the tag at 63, after which every operation would cost 40 or more) unless the command says
  `last`. The plan is made again on what is carried after a fetch (the true tags of a piece taken out of a box).
- **The anvil**: one within 24 blocks of the bot (`ANVIL_NEAR`), walked to (reach 4.5, `ANVIL_REACH`). **It never
  places one**: an anvil is 31 iron and a block in the owner's base; the refusal says `no anvil within 24 blocks (I
  never place one)`.
- **Where the result goes**: a worn elytra is taken off, renewed and put on again (`on my back again`); otherwise the
  result is in the base's slot. The item's anvil name is sent back so it stays and costs nothing.
- **The reply** names the operation, the levels before and after, and the penalty with what the next renewal costs:
  `repair: elytra 132 -> 432/432 with 3 phantom membranes for 3 levels (level 30 -> 27); prior-work penalty 0 -> 1 (the
  next renewal 2 levels or more, 5 more before too expensive); on my back again`. A long reply is two lines (chat
  replies are cut at 256 characters; the parts are packed under `REPLY_MAX`, 240). `!repair status`: the elytra, its
  tag and the renewals left, what a full renewal costs, the membranes carried, boxed and at home, the level, the anvil
  and the chore.
- **The chore** (`autoRepair`, default off; a goal row, `elytra renewal`): by day, idle in the home area
  (docs/dev/home.md "The home area"; Track RF23, before: within 16 blocks of home, `REPAIR_HOME`; out of it with the
  elytra at hand or a worn spare due, `not here: 43 blocks from home, out of the home area` in `!repair status`, its
  goal row and once in the log; Track SB2: a worn spare's under `repairSpares on (not here: ...)` and logged as
  `repair chore: spares: not here: ...`, the elytra at hand's under `autoRepair`), no hostile within 16 that can reach the bot or shoot it (`REPAIR_THREAT`, "Hostiles" below), an
  anvil within 24, the elytra at hand under 100 uses over its
  worn limit (the stock rule's line), a Mending one only as a last resort (`mendingLastResort`, below), membranes to
  hand and the levels. It uses membranes only (a combine spends an elytra: the owner's call) and never the last
  renewal; a pass that changed nothing, or a refusal, waits 10 minutes (`REPAIR_BACKOFF_MS`). With `repairSpares` on
  it also runs the spare pass ("Worn spares" below) when the elytra at hand needs nothing or was refused.
- **The takeoff's refusal** for the elytra (the trip needs more uses than the elytra has: "A flight never outlasts its
  elytra") adds `; !repair renews it at an anvil (4 phantom membranes, 4 levels: 432/432)` when the renewal `!repair`
  would pay covers the trip, or `; !repair at an anvil would cover it with 4 levels (I have 2)` when only the levels
  are short (`repairHintFor`, `tripHint`).
- **Other items** (`!repair iron_pickaxe`): carried pieces only, combined with another carried one or repaired with the
  game's documented material (iron ingots, diamonds, planks for wood and the shield, ...). Those materials and the
  multipliers of enchantments an elytra cannot carry are not measured; a wrong estimate costs a refusal by the server
  (it computes the cost itself), never levels the bot did not count. An item with no uses is refused at once (`repair:
  <item> has no uses to renew; usage: ...`).

### Why membranes first, and the guard on the last renewal

- **Membranes before a combine**: an elytra is rare (an End city's ship); a membrane is a level.
- **The guard on the last renewal**: each renewal doubles the penalty; an elytra without Mending can be renewed about
  five times (the tag is then 31, and a membrane renewal costs 32 to 35 levels), and after the sixth nothing renews it.
  The owner hears the penalty and the next cost before the bot spends that one.
- **A Mending elytra is left to the mending** (decision 0121 addendum 6, `mendingLastResort` in tasks/process/repair.ts):
  experience mending never raises the penalty and keeps the anvil's renewals for when they are needed. The chore and
  the upkeep take one to the anvil only with no Mending source on (`mendingSource`: `autoMend`, else `mendOnTheWay`)
  and worn to its limit (`elytraWornLimit` with Mending, 44 at `toolWearLimit` 10), and `checkOp` keeps its last
  renewal, so a renewal it makes always leaves one more: the penalty after it is at most 31, never 63. The upkeep's
  decision gets the refusal as `ElytraUpkeepInput.noRenew`: the renew option is refused and neither the no-anvil ask
  nor the kept-last-renewal line is said for it. `!repair` on one kept up by a source is refused with what mends it
  (`mendFirstWhy` with the source named) unless `anyway` or `last`, before any process starts (Track RF23:
`RepairController.refusal`, the job's own `precheck`; on the Realm a refused `!repair elytra` started a `repair`
process that cut the home chest scan and left `job repair failed` as an away note); `!repair status` and the takeoff's hint offer
  `anyway` alike. From Track K9 to EL1 the chore renewed a Mending elytra whenever the anvil was quicker than the
  chore's mending (decision 0121 point 10), and the upkeep whenever it saved the build time.
- **Levels, not points**: the anvil takes whole levels, and a level is more experience the higher the bot is (7 points
  for the first level, 107 for the one from 29 to 30, the game's table), while Mending takes 54 points for the 108 uses
  a membrane gives. The chore's renewals are small (1 to 8 levels for the first four with membranes); the levels the
  bot has are gathered anyway (the mending's furnaces and ores, decision 0110).

### Worn spares (`repairSpares`)

Decision 0121 addendum 6. Code: `skills/supply/elytra.ts` (`wornSpares`, `homeSplit`, `wearOf`), `tasks/process/repair.ts`
(`planSpare`, `SpareJob`, the chore's `lookSpare`), `chat/commands-repair.ts` (`spareFromHome`: the elytra controller's
home take with the wear matched at the chest; `gridJoin`: `Crafter.combine`). Tests: `bot/test/unit/el1.test.ts`,
`bot/test/e2e/home-elytra-renew.test.ts`.

- **Which spares**: elytras other than the one at hand, without Mending, under `ELYTRA_LOW_USES` uses over their worn
  limit by what they fly; carried loose (read from the slot), or in the chests at home in reach with their wear known
  from the chest memory, never one on a trip's park note; the most worn first.
- **Membranes first**: the most worn spare is renewed when the membranes to hand (carried, boxed, in the chests at home
  in reach) bring it over that line, the levels pay it, it is not its last renewal (`checkOp`) and an anvil is within
  `ANVIL_WALK` (+2) of the bot (the one by home counts). The spare comes out of its chest by the elytra controller's
  home take, the stack matched by its wear (`sameWear`) at the chest; a `RepairJob` on its slot (`mode: membranes`,
  `anyway`, `units` the plan's) fetches the membranes and drives the anvil; the spare goes back by the home logistics'
  park.
- **Else the grid**: the two most worn spares with no enchantment are joined by `Crafter.combine` (both uses and 5 %,
  no levels, the penalty reset; measured above), when the result has more uses than either; the result goes back.
- **What it took out goes back**, renewed or not: the slots taken out of the chests are the chore's (`fromHome`), and a
  pass cut after a take puts them back on its next turn (a `return` plan) before it plans again.
- **No anvil**: `planSpare`'s `ask` is said once a session (quiet, topic `repair`) and nothing moves. The anvil is never
  placed or crafted (point 4): no home chore leaves a block of the bot's own at home (a box step picks its box up
  again, a shell is opened), and an anvil is 31 iron and a lasting block in the owner's base, so placing one stays the
  owner's call.
- **The lines**: the start in the log (`repair chore: a worn spare elytra (58/432, in the chests at home): renewing it
  with 4 phantom membranes for 4 levels; prior-work penalty 0 -> 1 (...)`); the end said quietly with what it cost
  (`renewed a spare elytra: 58 -> 432/432 with 4 phantom membranes for 4 levels (5 renewals left); back in the chests at
  home`, `joined two worn spare elytras (40 and 58/432) in the crafting grid: one at 119/432, no levels; back in the
  chests at home`); a refusal waits `REPAIR_BACKOFF_MS` and shows in `!repair status` (`spares: ...`), except a worn
  spare at home out of reach (`planSpare`'s `far`: `the worn spare elytra at home (58/432) is out of reach`), looked at
  again at the next check (Track RP1: RC22 refused it far from home as `no worn spare elytra` and waited 10 minutes, the
  reason left next to `worn spares 58/432 at home`). A look with nothing to say clears the last reason.
- **Hostiles** (Track RP1, RC22 F1): the chore, its renewal and its spare pass alike, count a hostile by the mend
  chore's rule (tasks/mend-threat.ts `choreThreat` within `REPAIR_THREAT`, wired in chat/commands-repair.ts with the
  fight's mob tracker, the planner's grid and the guard's path probes; docs/dev/survival.md "The mend chore"): one with a way to the bot of at most 32 path blocks, a shooter with a line, a flying mob in sight, a lit
  creeper, one that hit the bot. `RepairDeps.threat` gives `pending` for a walker not probed yet: it keeps a pass from
  starting and does not cut one under way. On the Realm three drowned in water 3 to 6 blocks under the home floor (no
  way out) kept both chores off for good under the old rule (any hostile within 16 in 3D), and cut a pass 4 to 5 blocks
  short of the chest twice (`withdraw ended (interrupted)`). `!repair status` shows `not now: ...` while one holds it.
- **Not now** (Track RF24): by night, or with a hostile that holds it off, the chore says `not now: night` or `not now:
  <the hostile>` where its work is due: under `autoRepair` for the elytra at hand, under `repairSpares` for a worn spare
  (`repairSpares on (not now: night): worn spares 62/432 carried`), nowhere with nothing due (Track RF42: a probe still
  running gives its own `not now: ... its way to me not known yet`; before, it kept the last). Before, a hostile's was set under `autoRepair` with nothing due (Realm checks 24 and 25: `autoRepair on (not
  now: a drowned 6 blocks off, its way to me not known yet)` at home with the elytra and the spares renewed), and the
  chore returned on the night before any reason, so a worn spare due at night said nothing.
- **Planned work dropped** (Track RP1, RC22 F2): the renewal or the pass the chore planned is dropped (`dropWhy`) when
  its setting is turned off (`autoRepair`, `repairSpares`) or a `!stop` came since it was planned
  (`ProcessManager.quiets`, the `!stop` count: the quiet holds a chore without asking it). Before, a planned pass ran
  as it was made: `wants()` asked only the day and the threat, and `run()` planned again without the setting; on the
  Realm it ran after a `!stop` with the bot 41 blocks from home. The next look plans afresh with every check.
- **Measured** on bds-home (BDS 1.26.60, e2e home-elytra-renew `spare` and `join`; base d8de8cda with the same test
  file): a plain spare at 58/432 and 8 membranes in a chest 3 east of home, an anvil 3 west, level 30, the bot idle at
  home: base, nothing in 60 s; after, the pass took it, renewed it and put it back in 6.3 and 6.8 s (2 runs; 432/432, penalty 1, 4
  membranes left, level 26). Two plain spares at 58 and 40 and no membranes: base nothing in 60 s; after, one at 119/432
  back in the chest in 3.9 and 3.6 s, level 30. `penned` (Track RP1, base e3bb3e44 with the same test file): the
  `spare` case on easy with three drowned in a 3 x 3 pool 2 deep under the grass floor south of home (4 blocks off, no
  way out) and a husk 9 blocks north on open ground held by slowness, the guard off: with the husk there no pass in
  40 s, base and after (4 runs after; `!repair status` after: `autoRepair off (not now: a husk 9 blocks off with a way
  to me (9 path blocks))`); the husk moved 110 blocks off, base nothing in 65 s, after the pass started in 1.0, 0.5,
  0.5 and 1.0 s and was done in 9.1, 8.6, 8.3 and 9.1 s (432/432 penalty 1 back in the chest, 4 membranes left, level
  26).

### Phantom membranes

Phantoms come at night to a player who has not slept for three nights (in-game days) and drop a membrane now and then.
The bot sleeps when it can (`autoSleep`, docs/survival.md "Sleep"), so it sees few; it does not hunt them. It reports
what it has: `!repair status` counts the membranes carried, in the carried boxes and in the chests at home.

## A flight never outlasts its elytra

An elytra loses a use for every second of gliding, and at one use left the server ends the glide in the air and starts
no other. The rules: the bot reads the server's count of the uses, the takeoff asks whether the elytra covers the trip,
the worn landing begins while the uses still cover the way down and comes down by a dive, the cruise has a ceiling,
and a glide lost anyway hands the fall to the fall guard. No setting (decision 0107: a switch would only turn a death
back on). A trip the elytra covers is tick for tick what it was without these rules (the bench in decision 0107). The
falls that led to it, the reproduction and every measurement: decision 0107.

### Files

| File | What |
|---|---|
| `bot/src/skills/fly/wear.ts` | `WEAR` (the numbers), `tripUses` / `tripCover` / `tripCoverLine` (the takeoff's question), `tripPart` / `tripPartLine` (the part of a trip it covers), `useShare` (Unbreaking), `arrivalOver` (where a held flight comes in), `descentUses` / `wornLimitAt` (the limit in the air), `diveTicks`, `UsesCount` (the brain's own count) |
| `bot/src/world/inventory.ts`, `packets.ts`, `index.ts` | `handleArmorDamage`, `armourIndex`: `player_armor_damage` sets a worn piece's damage in the inventory model |
| `bot/src/skills/fly/brain.ts` | `wornAt`, `groundRound`, `topAhead`, the worn dive (`beginWornDive`, `flyWornDive`), the rocket held back (`landAsk`), the cruise's cap (`CRUISE_OVER`); `BrainOptions.wornCover` / `cruiseCap` (code switches for the tests), `elytraUnbreaking`; `FlightStats.worn` |
| `bot/src/skills/fly/controller.ts` | the flight's end on a glide lost at the elytra's last use (`glide_lost`) |
| `bot/src/skills/fly/glide.ts` | `simulateFlight`'s `elytra` (the uses as the server counts them, the glide's end at one, what the brain is told) |
| `bot/src/tasks/process/fly.ts` | `FlyProcess.prepare` asks before anything is moved and again with the elytra on the back; `plannedCruise`, `plannedArrival` |
| `bot/src/chat/commands-fly.ts` | `coverOf`, `noCover` (the reply, once a goal and a count), the question in `autoFly`, `!fly` and a new trip in the air; `coverShort` (the part flown to a stop on the way, or mending first: `mendFirst`, `mendThenFly`); the walk after a refusal and after a worn landing; `flyEndLine`'s `glide_lost` |
| `bot/src/skills/test/kit.ts` | the test kit's line for a replaced elytra (it names the count as the old one's) |
| `bot/scripts/open-burn-probe.ts` | `--wear off`: the flights without these rules; `--hash`: a hash of every tick's position |
| `bot/test/unit/skills/fly-wear.test.ts`, `bot/test/e2e/fly-wear.test.ts` | the guards and the server cases ("Tests" below) |
| `bot/test/unit/skills/fly-fr7.test.ts`, `bot/test/e2e/fly-long.test.ts` (`rest`) | Track FR7: a `!fly` part's rest walked with the corridor on, a corridor cruise the elytra refuses walked, the stop's stage in the walk, the cruise ceiling, the price against the measured flights |
| `bot/test/unit/skills/fly-fr5.test.ts`, `fly.test.ts` "Track FR5", `bot/test/e2e/fly-long.test.ts` (`part`) | the part of a trip: the rule, the hop-loop guard, the line, the trips (`!fly`, the trip home, `walkMax`) |
| `bot/test/unit/xp2.test.ts`, `fly.test.ts` "Track XP2", `bot/test/e2e/xp-sources.test.ts` (`trip`) | mending first: the three options, the sources near the start, the mend as a step of the trip ("Mending first") |

### The server's wear rule

Measured on bds-fly (BDS 1.26.60.6; the chest slot's damage read by the truth pack every 0.3 s of flights of 1 500
blocks):

| elytra | uses | seconds of gliding | uses a second |
|---|---|---|---|
| bare | 58 | 56.5 | 1.03 |
| bare | 58 | 60.4 | 0.96 |
| bare, 100 uses spent before | 66 | 64.8 | 1.02 |
| Unbreaking III | 16 | 62.8 | 0.26 |

One use a second of gliding, whatever the body does (a climb on rockets, a glide, a circle); with Unbreaking III one in
four of them counts. The glide ends when the count reaches 1, not 0. The Realm's flights read 1.17, 1.08, 0.90, 0.91,
0.92 and 1.02 uses a second (the first was hit at its takeoff, probably by a drowned's trident: a hit costs worn armour
a use too).

**The server's word.** While the body glides the server sends no armour slot. It sends `player_armor_damage`, once a
use, with one entry: the piece and its new damage value (101, 102, 103 for an elytra that began at 100). The armour
window is sent whole for the first seconds after the elytra is put on (7 to 9 times), which is all a client that does
not read the packet learns in flight. The entry's piece is a byte that is twice the armour slot (0, 2, 4, 6 for head,
chest, legs, feet), which the protocol file reads as an enum of 0 to 4: `helmet`, `leggings`, `body` and a bare `6`.

### What a use buys on the way down

The glide formula, which the server matches; 20 ticks a use:

| descent | sink a tick | blocks a use | |
|---|---|---|---|
| a level glide | 0.15 | 3.0 | |
| the cruise's circle (the look 8 down) | 0.16 | 3.2 | |
| the forced landing's circle (15 down) | 0.19 | 3.8 | what the worn landing flew before the dive |
| a circle 25 down / 30 down | 0.28 / 0.34 | 5.5 / 6.8 | |
| a dive 55 / 65 / 75 / 85 down | 1.09 / 1.78 / 2.78 / 3.74 | 21.9 / 35.6 / 55.6 / 74.8 | steady; 41 / 58 / 84 / 107 ticks to nine tenths of it |

A dive with the yaw turning 6 degrees a tick sinks as fast as a straight one and stays on a helix 3.4 blocks wide (75
down) where the straight one runs 1.6 blocks a tick along the ground. Pulled out with the look 30 up, still turning,
the fall is under 0.3 a tick after 17 ticks and 19.6 blocks, and the body is level at 1.02 a tick: no speed to bleed
before the landing (the straight dive leaves 2.1 a tick and 86 blocks of run).

The forced landing's circle from the fixed limit (offline, a body gliding level over flat ground, 30 uses when the
landing is taken):

| over the ground | 10 | 30 | 50 | 70 | 100 | 120 | 150 | 250 | 400 | 600 |
|---|---|---|---|---|---|---|---|---|---|---|
| ticks to the ground | 44 | 174 | 285 | 388 | 541 | 592 | | | | |
| uses left standing | 28 | 22 | 16 | 11 | 4 | | | | | |
| the glide lost, blocks over the ground | | | | | | 6 | 36 | 136 | 286 | 486 |

The fixed limit's 30 uses cover a landing from about 100 blocks by the circle. A trip of 2 000 blocks cruises 150 to
250 over the ground: hence the limit in the air below.

### The count is the server's

`world/inventory.ts handleArmorDamage`: a `player_armor_damage` entry sets the worn piece's damage to the value it
names. The slot is half the entry's byte; an odd byte is left alone. Every worn piece, not only the elytra (the armour
pass and the mending reserve read the same model). Where the word does not come, the brain counts itself (`wear.ts
UsesCount`): the count it is told, less a use for every 20 gliding ticks since that count last changed (20 / share
with Unbreaking: "The takeoff and the flight count the same").

### The takeoff asks whether the elytra covers the trip

`wear.ts tripCover`. The trip's uses (the first ask, before the cruise is known):

    seconds = flightSeconds(distance) x 1.15 + 6 (a go-around) + 8 (a hold, where the goal's ground is not loaded)
              + (the climb over 120 blocks) / 20
    uses    = seconds x 1.2 x share, rounded up, + 4

against the uses left over the worn limit (30, or a Mending elytra's reserve of 44). `flightSeconds` is the estimate
the bot already gives its replies (the distance at 1.35 blocks a tick and 8 s); the Realm's two long trips took 11 and
13 % longer than it says; 1.2 is the most uses a second seen (1.17), rounded up; `share` is 1 for a bare elytra
("Unbreaking at the takeoff").

| trip | uses left | needs | |
|---|---|---|---|
| 150 blocks | 70 | 31 | flown |
| 168 and 144 blocks (the Realm's short trips) | 90, 75 | 31 | flown |
| 1 500 blocks | 100 | 100 | refused (70 over the limit) |
| 2 252 blocks, the goal's ground not loaded (it cost 119 and about 110) | 323 | 147 | flown |
| the same | 100 | 147 | refused |
| 141 km | any | about 7 250 | no elytra covers it |

A new bare elytra covers about 7 200 blocks to a goal it has to hold over (`tripReach`; the line says 7 242). The
question is asked where the trip is decided (`autoFly` for `!goto`, `!come` and the trip home; `!fly`), when the flight
is prepared, and once more with the elytra on the back: the server sends the slot when a piece is put on, so that count
is the server's whatever the model had. A trip the elytra does not cover is never flown on the hope that it will: a worn
landing comes down on ground nobody chose. What the elytra does cover of it is flown as a trip of its own, to a stop on
the way ("Part of a trip the elytra does not cover" below); the refusals here are for the part too short to fly.

- `!goto`, `!come`: `fly: the elytra has 58 uses left (30 kept for the landing) and the trip of 98995 blocks needs about
  5082, more than a new elytra has (432; one flies about 7242 blocks): not flying; walking`, said once for a goal and a
  count, and the walk.
- `!fly`: the same line ending `: not flying (walk: !goto)`, and nothing more.
- A new trip sent to a flight in the air that the elytra does not cover from there: the line ending `; landing here
  first`; the flight lands and the trip starts from the ground.
- Refused with the elytra already on the back: the chestplate goes back on, and a `!goto` says the line with `;
  walking the rest` and walks.
- A spare to hand is put on first ("An elytra on hand"); a renewal at an anvil is offered when it would cover the trip
  ("Renewing an elytra at an anvil").

### Part of a trip the elytra does not cover

Track FR5 (decision 0097 addendum, points 20 to 24). A trip the elytra does not cover whole is flown as far as the
elytra safely covers and the rest is walked, said in one line:

    flying 1714 of the 3000 blocks to rc2 and walking the rest (1286 blocks; the elytra has 150 uses left, 30 kept for
    the landing: enough for about 1714; about 5 rockets of the 64 at hand and 71 of the elytra's uses)

(the price at its end is the part's, as every flight of 1 000 blocks and more says it: "Long trips with no box").

The rule (`wear.ts tripPart`, `commands-fly.ts coverShort`):

1. **The part** is the longest flight the uses over the worn limit cover by the first ask, counted with a hold over the
   stop (`tripUses(part, { hold: true })`: the stop is a point nobody chose and its ground is seldom loaded at the
   takeoff). A bare elytra with 100 uses flies 742 blocks of a long trip, 150 uses 1 714, a new one 7 249.
   **The way down at the stop is kept** (Track FR8, `tripPart`'s `keep`): the brain's worn limit rises with the height
   of the way down over the lowest ground within 32 blocks and with the ground's relief there (`wornLimitAt`), so the
   part keeps `cruiseKeep(over, share, relief)` for the stop, the height from the cruise `FlyProcess` plans to the
   lowest ground round the stop (`groundRound`, `stopShape`: the brain's own reading, an unknown column raising the
   highest by `UNKNOWN_SLACK`). The estimate is refined with the stop it gives (three rounds, the largest keep), and
   every held ask (`autoFlyFrom`, `wholeAsk`, the takeover, the preparation) counts the relief too. On the Realm a
   636-block part was planned with a flat 30 kept; 203 over the ground the way down asked 68 and the flight came down
   worn at 83 uses, 227 blocks short of its stop. A part whose stop asks more than the uses over the limit is no part
   (the walk). A live column whose higher subchunks were not received is no ground to count from (`liveColumn`:
   unknown, or the cache's top, never the deepest solid received), so the brain's lowest ground is not a cave floor
   nobody sees.
2. **The stop** is the point that far along the straight way to the goal, at its ground's height where the model or the
   world cache knows it (else the start's height: the flight holds over it until its ground loads). The flight to it is
   decided as any automatic flight is (`autoFlyFrom` with `part`): the takeoff or a takeoff site, the landing search
   round the stop (dry ground with a walking path), the fly-then-walk price, and the elytra asked again with the landing
   and the cruise known. Refused there, the part is shortened by a fifth and asked again (`PART_TRIES` 4); refused for
   anything else, the trip is walked with the elytra's line as before.
3. **Never in the air on the hope**: the part is a whole flight of its own, so the preparation's ask with the elytra on
   the back, the brain's worn limit and the worn dive guard it as they guard every flight; the flights the takeoff
   allows are flown to their landings with no worn landing (fly-wear.test.ts "(a) the invariant").
4. **No part under `partLeast`** (the trip is walked and the refusal said as before): `PART_LEAST` (200) blocks or
   more, and longer still until the flight (`flySeconds`, its takeoff and landing counted) saves `PART_SAVE_S` (30 s)
   on walking it (`walkSeconds`): 202 blocks with the upkeep's prices; never under `flyMin`. After a worn landing the
   elytra is at its limit for the height it was at, and no part of that length is left (the guard for every level and
   height: fly-fr5.test.ts), so the walk's re-checks cannot start a string of hops (the Realm, before: hops of 183, 60,
   60 and 94 blocks in 50 s, 8 to 11 uses each). A part that comes down off its stop is not flown again from where it
   came down (`retryShort` skips a target with `onward`): one came down 1 block from its start, flew again from there
   and came down there again.
5. **After the landing** the trip's walk goes on to the goal, watched as every walk after a flight is: where the elytra
   still covers a part worth a flight from there (the takeoff asks at 1.2 uses a second, the flights wear 0.9 to 1.03),
   the re-check flies it. For `!fly` too (Track FR7): with `flyCave` on and a goal whose ground is not loaded, the rest
   the elytra does not cover from the stop is walked, not handed to a corridor (its cruise legs are what the elytra
   refuses: on the Realm one 1 265-block cruise was refused five times and the trip gave up where it had landed). The
   part's landing is a step of the trip (`FlyTarget.onward`: no `fly: done` while it walks on), and `!stop` in the walk
   says `stopped (was the trip to ... (walking the rest))` and ends the trip, as after an out-of-rockets landing.
   A part that comes down for the elytra's wear (the worn landing, `elytra_worn`, or the ask with the elytra on the back
   refusing it) is a step of the trip as well (Track FR8, `flyResult`: no `job fly failed` note, no `goto: failed:
   elytra worn` after a stop in the walk). The rest is walked by the navigator where it is within `CORRIDOR_MIN` (96)
   blocks of the body: a corridor plan for a near goal under a roof searched the cache's cells (a closed door is solid
   there) for its whole 4 s budget before the navigator walked the 52 blocks.
6. **Said once.** A part that takes off from a site says `walking N blocks to take off from x y z, then flying part of
   the D blocks to <goal> and walking the rest` and the flight's own line names the part it decided (`partSiteLine`;
   the estimate's blocks were said first, then the part flown).
7. The trip home after a respawn (`walkMax`) flies no part that leaves more than `walkMax` to walk: `cannot fly: the
   elytra covers about 742 blocks of the way, and the rest is 2258 blocks of walk`. A `!fly` to a player is not flown
   in part (the player moves).

`coverShort` is the one place a trip the elytra does not cover decides what to do instead; mending first goes there
("Mending first" below).

### Mending first

Track XP2 (decision 0110, Track XP2 addendum). A trip the Mending elytra does not cover may be faster mended first and flown
whole than flown in part and walked. `coverShort` asks `tripPlan` (tasks/xp-plan.ts) for the fastest of three:

| Option | Price |
| --- | --- |
| the part, then the walk | the part decided: the walk to its takeoff site, `flySeconds` of the flight to the stop, `walkSeconds` of the rest; before it is decided, the estimate from `tripPart` |
| mend first, then fly it whole | the best offer near the start for the shortfall (`priceOffer`: its walk and setup, the points over its rate), then `flySeconds` of the whole trip |
| walk it all | `walkSeconds` (3.8 blocks a second) |

The mend wins only when it saves `XP_TRIP_SAVE_S` (30 s) on the better of the other two and its offer holds the whole
need. The order: the mend is priced against the part's estimate first (no decided part is longer, so a mend that loses
there loses to any part); then each part the decision tries is priced as it would be flown; with no part flying, the
mend is weighed against the walk alone. The plan is logged once a goal (`fly: the elytra does not cover the trip to
...: <plan line>`); a mend that wins is said up front as the trip's line:

    mending the elytra first (about 4 min of fishing for 96 uses), then flying the 3000 blocks: about 6 min against 9 min
    flying 1147 and walking the rest

(`against N min walking` when no part flies). The rules:

1. **Who may mend first.** A trip's own start only: `!goto` (pve.walk at a trip's start, not a walk nested in one) and
   `!fly` (`viaAuto` with `mend`), a typed `!fly home` too. The trips home the bot makes by itself (after a respawn: it
   may be in danger; at dawn, after a fight) and `!come` never mend first, and no trip mends first in danger (Track
   FR8, `mendDanger`): a fight on, a hostile within `MEND_FIRST_MOBS` (16) blocks or the health under
   `MEND_FIRST_HEALTH` (10); the part or the walk is decided as without a mend. `autoMend` off, `autoFly` off, no elytra, an elytra with no Mending, a carried spare that
   covers the trip (Track K4) or the rockets at hand short of the whole trip (`!goto`'s own rule) leave the choice as
   Track FR5 made it.
2. **Near the start.** The sources are those that pay within `XP_TRIP_NEAR` (64) blocks of the body: the bot's own
   furnace, the home's stock when home is that near, the ore near, water to fish in (searched round the body when it
   is far from home, a risky offer then: `mendTrips`). A trip far from home with no water near walks or flies in part
   as before. The bot's own furnace output is an offer of its own (Track FR8, `MendSourceState.output`): what the
   smelting chore left in a furnace it knows the experience of (`SMELT_XP` of the input it left, `SmeltControl.leftOutput`),
   ready or due within the trip's mend, priced with its wait (`smeltSetupS` + the seconds until smelted + `collectS`;
   before, a trip's mend weighed the chore's sources only, and 32 raw iron's 22 points on one take were no offer).
3. **One trip.** The mend runs as a step of the trip (`TripMendProcess`, a user process, through the readiness stock's
   `mendFor`): it owns the body as the trip does (RF11 `own`), survival pre-empts it and it runs again to the same
   uses, and the trip's stop (`!stop`, `!fly stop`) ends it and the trip: no flight, no walk after it (FR6's
   `tripRuns`, the stage `mending the elytra first`). The job stops at the uses the trip needs (`until`), not at full.
   The need is the whole flight's ask (`wholeAsk`: the goal held over where its ground is not loaded, the cruise
   `FlyProcess` plans), not the first ask's: on bds-farm a mend to the first ask (176 uses for 3 000 blocks) stopped
   short of the takeoff's ask (203), and the trip flew a part and walked. A trip the first ask covers and the whole
   flight's ask does not is weighed too (Track FR8: 225 uses for 3 000 blocks, 176 against 210, flew a part unweighed).
   A mend that ends short of them (the source ran dry, its time bound) leaves the flight to its own asks: the takeoff
   asks the elytra again, and a trip it still does not cover is flown in part or walked as before.
4. **`!fly`** with a trip the elytra does not cover goes ahead (no `(walk: !goto)` refusal) when mending first wins on
   the estimate; a `!fly` to a player never mends first.

Files: `tasks/xp-plan.ts` (`tripPlan`, `tripMendLine`, `XP_TRIP_NEAR`, `nearOffers`), `tasks/process/mend.ts`
(`XpOffer.walk` by source, `MendPlan.near`, `TripMendProcess`), `tasks/process/readiness.ts` (`TripMend`,
`TripStock.tripMend` / `mendFor`), `chat/commands-mend.ts` (`tripMend`, `mendFor`), `chat/commands-fly.ts`
(`coverShort`, `mendFirst`, `mendWins`, `mendThenFly`), `core/trip-stop.ts` (`inside`). Tests: unit xp2.test.ts,
fly.test.ts "Track XP2", fr8.test.ts, skills/fly-fr8.test.ts; e2e xp-sources.test.ts `XP_PROBE=trip` (bds-farm).

### Unbreaking at the takeoff

The rate per level (bds-fly, BDS 1.26.60.6; flights of 1 500 blocks on a new elytra enchanted by `/enchant`, the chest
slot's damage read by the truth pack every 0.3 s; the dates and runs are in decision 0107):

| level | n | uses / seconds of gliding | uses a second | the rule's share |
|---|---|---|---|---|
| none | 3 | 58 / 56.5, 58 / 60.4, 66 / 64.8 | 0.96 to 1.03 | 1 |
| I | 3 | 31 / 57.1, 30 / 56.8, 31 / 56.8 | 0.528 to 0.546 | 0.55 |
| II | 3 | 14 / 55.9, 18 / 57.9, 20 / 59.0 | 0.250 to 0.339 | 0.34 |
| III | 4 | 16 / 62.8, 17 / 66.0, 11 / 55.1, 15 / 59.3 | 0.199 to 0.257 | 0.26 |

The server's chance that a use counts is 1 / (level + 1), and a short flight's count scatters round it (II read 0.25
to 0.34 for 0.33). **The rule** (`wear.ts useShare`): a level's share of the bare rate is the most measured, rounded
up to the hundredth, and never under 1 / (level + 1); a level over III counts as III. The trip's need keeps every
margin and takes the share of the seconds only (the formula above).

| trip | uses left | bare | I | II | III |
|---|---|---|---|---|---|
| 600 blocks | 60 (30 over the limit) | 53: refused | 31: refused | 21: flown | 17: flown |
| 2 252 blocks, held | 100 | 147: refused | | | 42: flown |
| a new elytra flies about | 432 | 7 242 blocks | 13 613 | 22 358 | 29 405 |

The level is read from the item (enchantment 17 and its level; `readKit` gives `elytraUnbreaking`), at every place the
cover is asked (`!goto`, `!come`, the trip home, `!fly`, the preparation, the second check, the stock rule), and the
refusal names it: `fly: the elytra (Unbreaking I) has 40 uses left (30 kept for the landing) and the trip of 600 blocks
needs about 31: not flying`; a trip no such elytra covers says `more than a new one with Unbreaking III has`. An
Unbreaking elytra keeps the same fixed 30 (44 with Mending) and flies further on them.

### The takeoff and the flight count the same

Two rules must count the same elytra the same way: the takeoff's need and the flight's worn limit (`wornLimitAt` in
the brain's `wornAt`, and the rocket rule, which counts a rocket's rise of 48 and its burn). When the limit added the way
down at the bare rate while the takeoff counted at the share, an Unbreaking III elytra with 60 uses let go for 883
blocks over rough ground (the circle, no room for the dive: about 32 uses bare from 89 over and 47 from 137, a limit
of 47 and 62 for the next rocket) was landed as worn seconds after its takeoff, again at every re-check of the walk
(hops of about 70 blocks for 2 to 3 rockets each); a bare elytra at the edge has the same fault after a hold, where
the flight comes in high (the landing's spiral sinks 0.154 to 0.159 a tick offline, 100 to 400 over the goal: from 250
over about 80 s, where the first ask counts 8 s). The rules (both on, no setting):

1. **The flight counts the elytra's level** (brain option `elytraUnbreaking`, given by the flight's preparation from
   the kit): the way down of the worn limit and of the rocket rule, and a rocket's burn, cost the level's share
   (`wornLimitAt(..., share)`); the brain's own count between the server's words takes a use every 20 / share gliding
   ticks (`UsesCount(share)`; III: 77), the most the level was measured to wear. The margin of 5 and the reserve of 20
   stay whole, so an Unbreaking elytra's limit is the fixed one up to 600 over the ground (I: up to 6 more).
2. **The takeoff asks for the flight's own limit at the cruise, and for the spiral** (`wear.ts tripUses` with
   `TripShape.over`, the cruise's height over the lower of the start and the goal): on top of the trip, the uses the
   flight keeps there (`cruiseKeep`: its worn limit at the cruise and a rocket's rise beyond the fixed one, and the
   rocket's burn, at the share); after a hold, the circle from the height the flight reaches the goal at
   (`TripShape.arrive`, "Where a held flight is when its hold ends"); a trip shorter than 3.5 times that height, the
   climb and the spiral if they take longer than the trip's estimate (the short trip's spiral ends 16 over the goal).
   Asked where the cruise is known: the flight's preparation (the second check), the walk's re-check and `!goto`'s
   second question (with the cruise and the arrival the preparation will plan: `FlyProcess plannedCruise`,
   `plannedArrival`), and a new trip sent to a flight in the air. The first ask (before the cruise is known) is the
   formula above.

Both, because either alone leaves a gap: the share in the flight alone keeps the bare hold case and the short high
trip; the takeoff's extra alone would refuse every Unbreaking trip by the bare way down it no longer needs.

The second ask over flat ground (from the ground, the cruise forced at that height; in brackets the first ask's rule
and the rule before the arrival was calibrated):

| trip | cruise over the ground | arrives over the goal | bare | I | II | III |
|---|---|---|---|---|---|---|
| 883 blocks | 89 | 49 | 71 (68; 71) | 42 | 27 | 22 |
| 1 500 blocks | 200 | 97 | 111 (105; 111) | 62 | 40 | 32 |
| 2 252 blocks | 150 | 49 | 144 (139; 144) | 81 | 51 | 40 |
| 2 252 blocks, held | 250 | 78 | 162 (155; 262) | 89 | 57 | 45 |
| 600 blocks, held | 250 | 243 | 153 (70; 177) | 84 | 53 | 42 |
| 300 blocks | 200 | 210 | 107 (43; 110) | 60 | 38 | 31 |

**Two grids, kept apart** (`fly-wear.test.ts`, two tests a level; 150 / 300 / 600 / 1 500 / 3 000 blocks, cruises 20 /
60 / 100 / 200 / 300 over flat ground, the elytra with just what the takeoff asks and wearing at its level's most
measured rate, bare at the Realm's 1.17 a second):

- **(a) the invariant, the realistic case:** held as a server holds a goal (its ground loads 150 blocks out and the
  trip's next look takes the landing 64 ticks later: holds of 0 to 42 ticks, the Realm's 2 to 25) and not held: every
  trip the takeoff allows is flown to its landing with no worn landing and no glide lost, 200 of 200.
- **(b) safety, every case:** the same trips held until the trip ends the hold at `flyHoldS` (30 s) or never released
  (the body circling down from the height it came in at, up to the full cruise): no flight loses its glide, 200 of
  200; the covered worn landing may end such a flight short of its goal and the walk goes on (decision 0107's rule for
  a long hold).

The reverse stays: every worn landing from 70 to 1 000 over the ground stands with 10 uses or more, bare and at each
Unbreaking level with its own limit and rate.

**No hop loop.** A flight that took the worn landing leaves the elytra at or under the limit for the height it was at.
No takeoff of a trip of `flyMin` (200) blocks or more is allowed with that elytra again, asked with the cruise or
without, for any height up to the cruise's cap and the count up to 2 behind bare and 8 with Unbreaking (a unit test
over that grid, asked with the cruise and the arrival, with an arrival of 0, or without): the walk's re-check cannot
start the hop. The walk's re-check asks the preparation's question, so it does not start a flight the preparation
refuses either.

### Where a held flight is when its hold ends

A held flight comes in where its cruise's glide line and the terrain put it, not at its cruise: long trips cruise at
the glide's need, so the economy keeps the body just over the line to the goal and the hold, which begins 116 blocks
out (`APPROACH_DISTANCE` + 60), starts some 30 over the goal; a hill near the goal pulls the flight up (the terrain
floor: `terrain ahead: ... pulling up`). The ground loads about 150 blocks out
(`not loaded yet (152 to 157 blocks out)`), before the hold begins, so the holds are short (2 to 25 ticks on the Realm's records, decision 0107), the
landing confirmed by the trip's next look. A cruise forced well over the glide's need (the offline grid) comes in high
(1 500 blocks at 300 over: 203 over the goal at the hold's start; 600 blocks at 300: 295), and there the spiral from
near the cruise is real. The sim's world has no chunks, so the tests release a held goal as a server loads it (150
blocks out, the next look 64 ticks later), and the never-released case is grid (b).

**The rule** (`wear.ts arrivalOver`, `FlyProcess plannedArrival`, `TripShape.arrive`, `tripUses`): the takeoff's
second ask estimates the height over the goal the flight comes in at, as the brain flies:

    arrive = the highest of
      the glide line at the hold's start, with its spare, the economy's top-up (8) and 10   (49 over the goal from 600 blocks)
      and, up to the climb's top (cruise + 10):
        the climb's top glided down at 10 to 1 from the end of the climb (1.25 blocks a block climbed) to 116 out
        the highest column of the last 200 blocks before the goal (not the last 40) + 1 + clearance + 20
          (an unknown column there: the highest known there + 24; nothing known there: the climb's top)

    held:  seconds = the larger of  the first ask's (flightSeconds x 1.15 + a go-around + 8 + the climb's extra)
                                   and  flightSeconds + the circle from `arrive` down to 16 over at 0.15 a tick
                                        - 4 (the cruise's last 116 blocks it replaces) + a go-around + 3.5 + the climb's extra

Measured offline against the same flights (released at the hold's start): 1 500 blocks at 300 / 200 / 100 / 20 over
came in 203 / 81 / 40 / 37 over the goal (estimated 209 / 97 / 49 / 49); 600 blocks at 300 / 200 / 150 / 100 / 20, 295
/ 171 / 130 / 69 / 45 (299 / 187 / 130 / 74 / 49). The hold counted, 3.5 s (70 ticks): the most recorded 25 ticks, and
a trip looks for its landing every 40 ticks (`LOOK_EVERY`) with a look of up to 1.2 s (64). The circle's sink stays
0.15 a tick: the r24 circle over open ground (offline 0.154 to 0.159; the Realm's r24 landing from 71 over the goal
0.15); a home landing's r10 way down over a built-up landing sank 0.21 to 0.23, but the takeoff cannot know which the
landing will take. The first ask (the cruise not known) and the unheld trip are unchanged.

Why the ask is 1.36 to 1.92 times the long trips' cost and not tighter: the rate is the most seen, 1.2 a second, where
those flights wore 0.9 to 1.03 (one 1.17); every trip is counted with a go-around (6 s) and 4 uses; the circle is priced
at the open ground's 0.15 a tick where a home landing's way down sank 0.23; and a hill by the goal is counted at the
terrain floor's full lookahead. On the short trips the go-around, the slack, the 4 uses and the limit's part at the
cruise are about half the ask. A goal under the ground is counted down to the goal's own height. The calibration on
the recorded flights is a unit test (decision 0107).

### The way down is covered

`wear.ts wornLimitAt`, `brain.ts wornAt`. The worn landing begins when the uses left are at or under

    the fixed limit + max(0, the way down's uses + 5 - 20)

where 20 is what the fixed limit has always kept for the landing. The way down from `h` over the lowest column within
32 blocks of the body: from 64 over the highest of those columns up, the dive's ticks to the pull's height (rolled out
on the formula from the body's velocity), 24 for the pull and 180 for the landing after it, and the relief (highest less
lowest) by the circle; lower, `h` by the circle's 0.19 a tick and 60. At 1.2 uses a second, times the share. `h` is the
height the body will have reached with the rise it has and the rocket that burns.

| over flat ground | 20 | 60 | 100 | 250 | 400 | 600 | 1 000 |
|---|---|---|---|---|---|---|---|
| the limit (fixed: 30) | 30 | 38 | 30 | 34 | 38 | 42 | 51 |

No rocket is fired for height the uses left would not cover the way down from (its 48 blocks of rise and the two uses of
its burn counted): the worn landing begins instead, on that tick (`landAsk`). Not the takeoff's own rockets. A landing
forced for another reason (`!land`, `!fly stop`, the health) from high up goes on by the dive once the uses no longer
cover its circle; its reason stays its own. Over rough ground the limit is higher: the dive is pulled out over the
highest column near the body and the landing after it may have the relief still to come down on its circle (a relief of
60 blocks adds 18 uses).

### The worn dive

`brain.ts flyWornDive`. From 64 or more over the highest column within 32 blocks (`WEAR.diveFrom`; the pull at
`WEAR.pullOver`, 44): the look 75 down and the yaw turning 6 degrees a tick, a rocket that still burns dived with; from 44 over that
column the look 30 up, still turning, until the fall is under 0.3 a tick (24 ticks at the most). Then the forced landing
as it always was, its ground chosen from where the body now is. A column the model does not know stands 24 over the
highest known one for the pull; where none is known the height the flight began at is the ground. The dive's fall is
over 0.5 a tick, so the server counts it as a fall while it lasts; the pull ends that count (a glide slower than 0.5 a
tick down lands free: ../flight-envelope.md section 8). The dive from the limit, by height (offline, a body gliding
level, flat ground):

| over the ground | 70 | 100 | 150 | 250 | 400 | 600 | 800 | 1 000 |
|---|---|---|---|---|---|---|---|---|
| uses when the landing begins | 30 | 30 | 32 | 34 | 38 | 42 | 46 | 51 |
| the dive, ticks | 42 | 61 | 84 | 123 | 180 | 252 | 324 | 396 |
| out of the pull, over the ground | 33 | 28 | 25 | 25 | 22 | 22 | 22 | 22 |
| ticks to standing | 245 | 240 | 249 | 288 | 333 | 410 | 474 | 580 |
| uses left standing | 18 | 19 | 20 | 20 | 22 | 22 | 23 | 23 |

### The cruise's cap

`brain.ts CRUISE_OVER`. The cruise is flown no higher than 64 over the higher of its cruise height and y 328 (the high
cruise's). The economy buys nothing while the body is less than 31 blocks (a whole rocket's height) under that, so each
top-up stays a whole rocket; a burning rocket's look goes level as it comes to the cap (its rise carries it up to 7
past). The terrain floor and the high cruise's own floor are under the cap and are served as before. Without it the
economy fired whenever the body was under its glide line less the margin, and the glide line of a goal 141 km away lies
14 000 blocks up: a rocket each time a burn ended, with no end (offline with a fresh elytra 400 over its cruise height
after 1 500 ticks and still climbing; with the cap within 71 of it). This is the third of the three causes of a top over
the cruise height (the last climb rocket's burn, the top-up's pitch table, a whole rocket for a body a few blocks under
its margin, decision 0083) without an end, and `flyKitBurn` would not have stopped it. The highest flight on record
before the cap topped y 352.7 on a cruise of 318: 39 under its cap.

### A glide lost in the air

`controller.ts`. When the server has ended the glide in the air and the elytra is at one use, the flight ends
(`glide_lost`): nothing asks for the glide again, and the reply is `fly: the glide was lost (the elytra is at its last
use: it is broken) in the air near x y z; I fell`. That is what lets the fall guard arm (it does not while anything asks
for the glide): with a water bucket in the hotbar it places the water under the fall and picks it up again (decision
0049). Without one the body falls. A glide ended in the air on an elytra with uses left is asked for again, as before.

### The log lines

`flight: elytra worn: 39 uses left, 486 over the ground: the way down needs about 25 (landing at 40 or fewer): a dive to
44 over the ground round the body (y -16), then the landing` (with `(the server last said N)` when the brain's count
differs, and `; a rocket now would climb past what the uses left cover` when the rocket rule took it); `flight: worn
dive: from y 426 to y -38 in 225 ticks (11.3 uses), out of the pull 22 over the ground round the body at 1.02 a tick, 28
uses left: the landing from here`; the flight's end line has `descent worn dive from 486 above`; the reply `landed (the
elytra is worn) at ...; walking the rest`. A forced landing the uses no longer cover by its circle: `a landing
(<reason>) the elytra's uses no longer cover by its circle: ...`.

### `!fly stop` says the landing

`!fly stop` says the end line of the flight that `!fly` started (`landed (stopped) at ...`), not a line of a trip it
replaced or that was interrupted: an owner who stops a flight is told where it came down. (A newer trip supersedes an
old one so that an old trip's line is not said after a new one; the stop supersedes the `!fly` too, so the stop says
its line.) A `!goto` or `!come` stopped this way says its own end.

### Checking it by hand

With `!goto`, not `!test goto` (the test kit replaces an elytra under 100 uses with a fresh one before each run). On
open ground, by someone who can give items (or `!test cmd <command>` with the bot op and testMode on; it runs the
command as the bot):

- **The refusal.** An elytra with 58 uses in the inventory (`/replaceitem entity @s slot.inventory 0 elytra 1 374`: the
  last number is the damage; checked on BDS 1.26.60.6), then `!fly status` (`elytra 58/432`) and `!goto 100000 500
  100000`. The reply: `fly: the elytra has 58 uses left (30 kept for the landing) and the trip of N blocks needs about
  7247, more than a new elytra has (432; one flies about 7242 blocks): not flying; walking`. The log has that line under
  `[fly]` and no `flight:` line; the bot walks (`!stop` ends it). 100 uses and a `!goto` of about 2 250 blocks: `... and
  the trip of 2251 blocks needs about 137: not flying; walking`.
- **The count.** A trip the elytra covers (200 uses or more for those 2 250 blocks). After the landing `!fly status`
  shows the count; the next flight's first line (`elytra N/432 (on)`, written with the elytra on the back) shows the
  same number.
- **The worn landing**, over open ground only: in the cruise of a covered flight,
  `/replaceitem entity @s slot.armor.chest 0 elytra 1 392` (40 uses). The log: `flight: elytra worn: 40 uses left, N over the ground: ...: a dive
  to 44 over the ground round the body (y Y), then the landing`, `flight: worn dive: from y A to y B in T ticks ...`,
  `flight: ended (elytra_worn) ... descent worn dive from N above`; the reply `landed (the elytra is worn) at ...;
  walking the rest`; no damage; the elytra left with 10 uses or more.
- **Unbreaking** (no other elytra carried, a chestplate on): `!test cmd /replaceitem entity @s slot.weapon.mainhand 0
  elytra 1 372` (60 uses, in the held slot: what was there is gone), then `!fly <a point 600 blocks off>`: refused,
  `needs about 53`. Then `!test cmd /enchant @s unbreaking 3` (it enchants the held item) and the same `!fly`:
  `flying to ... (elytra 60/432 ...)`, landed, the elytra with about 50 uses; `!elytra status` names `Unbreaking III`.

### Tests

- `bot/test/unit/skills/fly-wear.test.ts`: the reproduction (the Realm's fall with the rules off, three seeds; the
  circle from the fixed limit at four heights); the same flight with the rules on; the grid of heights and uses; low
  landings flown as before; the brain's own count when the server says nothing; the hold under a hill before and
  after, and with the count 8 behind; `!land` from high up; `wornLimitAt`, `diveTicks`, `descentUses`, `UsesCount`; the
  cap with a fresh elytra; five trips of 300 to 2 300 blocks the same tick for tick with the rules on and off;
  `tripUses` and `tripCover` on the Realm's trips, the line, a new elytra's reach; `FlyProcess.prepare` refusing before
  anything is moved and with the elytra on the back; `armourIndex` and `handleArmorDamage` on the packets as the server
  sent them; the controller's end on a glide lost at the last use and not on one lost with uses left; the test kit's
  line. Unbreaking: the share for each level, the trip of 600 blocks at each level, the trip of 2 252 blocks, the line
  with the level, `readKit`'s level, `FlyProcess.prepare` flying with Unbreaking III what it refuses bare; "the Realm's
  hop" (ridges 75 high 24 blocks either side of the way, a cruise 89 over the ground, Unbreaking III at a use every 77
  gliding ticks, 60 uses, 883 blocks: the brain without the share came down at 96 blocks out after 3 rockets with 54
  uses; with the level told it landed on the goal, 5 rockets, 51 uses left); the two grids; no hop loop; "the
  calibration on the Realm's recorded flights".
- `bot/test/unit/skills/elytra-spare.test.ts`: the stock rule's ranking, never-covered and keep rule with a level, the
  level read in a box.
- `bot/test/e2e/fly-wear.test.ts` on bds-fly: the refusal far away, a covered flight and the count, the refusal at 1 500
  blocks, the worn landing from three heights, `unbreaking`, `retarget` (a new trip in the air: `; landing here
  first`), `wornwalk` (`landed (the elytra is worn) at ...; walking the rest`); the probe `FLY_WEAR_PROBE=1
  FLY_WEAR_ONLY=lost` (an elytra with 2 uses put on in the air over flat grass, a water bucket in the hotbar).
- `bot/scripts/open-burn-probe.ts --hash` (whole flights offline, each rocket's burn drawn from the kit's range, a hash
  of every tick's position), with `--wear off` for the flights without the rules.
- Neighbouring cases kept green: `fly-land` (`!fly stop in the air` waits for the stop's end line), `fly-kit`
  (`!unload at a chest never moves the kit`: the kit is given first and the chest set after, and the case waits for the
  bot's world to show the chest and for the scan's last line, not its first, `chests: reading ...`, so the kit's shulker
  box, dropped one block east of the feet, never lands on the chest's cell; `FLY_KIT_SCAN_FIRST=1` runs the old order),
  `test-harness` "a forced death in a run" (it waits for run 1 to be at its start and walking, and compares the record's
  end with where the server says the body died, the truth pack's `playerDie` event: 0.13 to 0.71 blocks apart). The
  flight harness's `teleport` sends the `/tp` again after 5 s (three times) and warns when the model has not come to it
  (a `!fly` 150 blocks out was once refused as a trip of 104 160 blocks, about the goal's distance from the world's
  spawn: the bot's position read as the spawn's; cause not proven).

## The first rocket after the kit moved rockets

After a request of the bot's own moved rockets (the kit's box refill, a rocket swap into the hotbar), the first rocket
of a flight used to fire nothing (`the rocket used at tick N fired nothing (no rocket entity in 5 ticks)`): on the
Realm 6 of 8 such flights, 0 of 132 that followed only a `/give` or nothing. The cause was the bot's model of the slot,
not the flight. Decision 0042 holds the measurements. Code: `world/inventory.ts`, `world/containers.ts`,
`world/hotbar.ts`, `skills/fly/rocket.ts` (`RocketHand.fire`). Tests: `bot/test/unit/world/stack-raws.test.ts`,
`bot/test/e2e/fly-first-rocket.test.ts`.

### The cause in the packets

A firework rocket carries NBT (`Fireworks {Flight 1, Explosions []}`) when it comes from `/give`, `/replaceitem` or a
crafting table, as a live world's do; the truth pack's `setslot` and `boxdrop` make rockets with none, which is why
kit tests with those never show it. The refill, rockets topped up from a box of 64 into a hotbar stack of 8 (bds-fly,
BDS 1.26.60.6):

| tick | | |
|---|---|---|
| 14 | out `item_stack_request` | `place` 56 from the box's slot 0 (stack 2556) onto hotbar slot 0 (stack 2554) |
| 16 | in `item_stack_response` | ok: the box's slot 8 (2556), hotbar slot 0 **64 (2554)**. No `inventory_slot` for the hotbar slot |
| 127 | out `mob_equipment` | slot 0, the item the Hotbar class last heard: 8 rockets, with the NBT |
| 127 | out `inventory_transaction` `click_air` | `held_item` 64 rockets, stack 2554, **`has_nbt 0`** |
| 128 | in `inventory_content` | every player window again, the slot as the server holds it: 64, 2554, with the NBT. No rocket entity |
| 134 | out `click_air` | `held_item` 64, 2554, with the NBT (from that `inventory_content`) |
| 135 | in `add_entity` `fireworks_rocket` | the second rocket fires |

`RocketHand.fire` sends `wireItemOf(slot, inventory.rawItem(0, slot) ?? hotbar.rawItem(slot))`. After the request the
Inventory had cleared its wire item for the slot (a prediction always did, except for a whole stack moved into an empty
slot) and the Hotbar class still had the 8 from before; `wireItemOf` saw the count differ and rebuilt the item from the
model, which has no NBT. The server compares the held item with its own, refuses the use, and sends the windows again;
the next use echoes that and fires. The swap (`flight kit: swapped the rockets in slot 14 with the dirt in hotbar slot
8`) is the same: the Hotbar class still had the dirt, the Inventory nothing, and the use went out as 64 rockets without
NBT.

What decides it is the held item's NBT, not the selection: in 1 of 10 moves the `mob_equipment` carried air (the Hotbar
class's copy of an empty slot) while the use carried the NBT, and the rocket fired; in 40 refills and swaps the
`mob_equipment` carried the 8 rockets or the dirt and the use had no NBT, and none fired. Anything that makes the server
send the slot again between the refill and the flight repairs the copy: a container opened (the box's own
`container_open` comes with an `inventory_content` of the player's windows), every rocket use that fired (its
`inventory_content` with the count one less), a refused use; on a live world also a chest the home chore reads, a meal, a
death. A `/give` updates the slot it lands in (a clientbound `inventory_transaction`).

### Wire items after a stack request

After an item stack request of the bot's own, the wire item it keeps for every slot the request touched is the
server's: the same NBT, the response's count and stack id.

- `Inventory.setItem` without a wire item takes the last one the server sent for the same stack (by its stack id, the
  same item) with the new count and stack id (`rawLike`); without that, for the same item kind staying in the slot (a
  count or a stack id the response changed: the crafter's own response, a merge), the slot's own. A swap's two
  predictions (the kit's `swapSlots`, the survival kit's `toHotbar`, the keeper's, the armour's) therefore keep both
  stacks' NBT with no change in their code. Why the stack id: the server's stack network ids name one stack and are not
  reused, and a swap moves stacks with their ids (measured: the response gives each slot the other's id).
- `Containers.move` predicts the wire items with the stacks: the rest in the source keeps its own, a merge the
  target's, a stack moved or split into an empty slot the source's (no stack id until the response names it); the
  response's counts and ids rewrite them; a refusal puts the old ones back.
- `Hotbar.rawItem` (and with it `select`'s `mob_equipment`) answers the Inventory's wire item first: the class only
  hears the server's slot packets, and after a request those do not come.
- A slot only the server wrote is used exactly as it sent it (the same object): a flight with no refill or swap before
  it sends what it sent before.
- A crafted stack gets the recipe output's NBT from the crafter ("Rockets on hand").

The same holds for any item with NBT the bot moves itself: a shulker box with contents (its `Items`), tools and armour
with wear (`Damage`), enchanted or named items, crafted rockets. Items with no NBT (most blocks, food) were never
affected: the item rebuilt from the model is the server's item. The cause is gone, so no guard at the takeoff was added
(a drawn line's `asked for again` repairs a flight a second late; a learned line can be lost before a second rocket's
boost comes).

### The armour and offhand windows

`item_stack_response -1000NN: 1 items in unknown slot W:1` on every elytra on and off was the response's `armor`
container applied to the open window (the inventory screen, which has no slots in the model): harmless there, but with
a chest open as the screen it would rewrite the chest's slot 1. The armour (`armor`, 6) and offhand (`offhand`, 34)
containers are their own windows (120, 119), and a slot there the requester fills after the response (armour.ts's
`place`) is not warned about: the server's `inventory_slot` confirms it.

Guards: `bot/test/unit/world/stack-raws.test.ts` (the refill's top-up, a split, a refusal, the swap, the crafter's
count, a server-written slot left as sent, the armour window; 7 of its 9 fail without the rule). e2e:
`bot/test/e2e/fly-first-rocket.test.ts` (`F12_CASES`, `F12_RUNS`, `F12_BOXSWAP`, `F12_OUT` for the packets).
