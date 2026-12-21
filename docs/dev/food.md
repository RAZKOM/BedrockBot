# Food: how it works

Hunting, cooking, the food chore, a job's food stock, herd memory, pens and breeding: the files, the rules with their
constants, the furnace and mob packets, and the tests. The player's side is in [../food.md](../food.md). Decisions:
[0019](../decisions/0019-food-gathering.md) (hunting, cooking, the chore), [0027](../decisions/0027-food-v2-herds-pens-breeding.md)
(herds, pens, breeding), [0139](../decisions/0139-food-through-a-long-job.md) (the hunt's hours, the food stock),
[0112](../decisions/0112-early-leftovers.md) (the fuel plan), [0117](../decisions/0117-early-leftovers-round-two.md)
(the batch's time). The survival kit eats what is carried ([survival.md](survival.md)); this makes sure it carries
something. Verified on BDS 1.26.60.6 (`bds-food`, udp/19190, RakNet, offline, flat world, difficulty easy, truth pack)
with bedrock-protocol `c9e1fbf2` / minecraft-data 3.117.0 and the 1.26.60 patch.

## Files

| File | What |
|---|---|
| `bot/src/skills/food/finder.ts` | `FOOD_ANIMALS` (cow, mooshroom, pig, sheep, chicken, rabbit), `COOKED`, `fuelValue` / `fuelRank` / `isFuel`, `inventoryFoodPoints`, `foodItemCount`, `rawFoodCounts`, `babyFlag`, `BabyTracker`, `countHerd`, `pickTarget` (the leave rule), `COOKERS`, `findCookers` |
| `bot/src/skills/food/hunter.ts` | `Hunter.hunt(opts, cancelled)`: pick, `near` goal, `combat.fight`, `collect`; `peek`, `herdLine`, the 30 s ignore list |
| `bot/src/skills/food/cook.ts` | `Cooker.cook(opts, cancelled)`: furnace finder, walk (`getToBlock`), open, input / fuel / take requests, wait, close; `planFuel`, `COOK_REFUELS`, `CookRequests` (own request ids from -200001 down), slot constants |
| `bot/src/skills/food/smelt.ts`, `bot/src/skills/food/furnace.ts` | the cooker as a smelter (`!smelt`, the obtain job's smelt step), `fuelItems`; the furnace it crafts and sets down (`cookFurnace`) |
| `bot/src/skills/food/split.ts`, `bot/src/skills/food/smelter.ts` | Track SM2: a smelt of more than 8 items split across the bot's own cookers: the shares, the spot, the run (`SplitSmelt`); crafting, setting down and picking up (`Smelter`) |
| `bot/src/skills/food/walk-flood.ts` | Track RF37: the walk flood the cookers' spot is chosen with (the navigator's stand rules, cells set as cookers on an overlay) |
| `bot/src/skills/food/stock.ts` | the hunt window and the home bounds (`HUNT_TICKS`, `HUNT_BACK_BY`, `HUNT_HOME_START`, `HUNT_HOME_RADIUS`), `LONG_JOB_MS` |
| `bot/src/skills/food/pen.ts` | `detectPen` (flood fill), `PenDetector` (10 s memory per cell), `PEN_KEEP` 2, `penGates`, `penExit`, `closePenGates`, `inPenOrRim`, `insidePen`, `GATE_CROWDED`, `walkSkips`, `crowdedGate`, `GateMisses` (Track RF30) |
| `bot/src/skills/food/cross.ts` | Track RF30, past a crowded pen gate: `leavePen`, `enterPen`, `PenCrossDeps`, the lure (`lureFood`, `lurePlaces`, `lureEnd`, `LURE_FROM_GATE` 4, `LURE_REACH` 12, `LURE_STOP` 2.5, `LURE_TICKS` 100, `LURE_GATE_WAIT` 20), `canStepOver` (a step block or the lure's food: no stand at a crowded gate), the step over the fence (`stepSpots`, `stepOver`, `stepBlock`, `STEP_SOFT`, `STEP_STONE`, `STEP_CLEAR` 2, `STEP_HEAD` 3, `STEP_TRIES` 3, `STEP_WAIT_TICKS` 200, `HOP_TICKS` 40, the step's drop: `stepLitter`, `pickLitter`), `sideCells`, `gateCrowd`, `AT_START_TICKS` 40, `crossAfter` (a walk's crowded gate: `PveController.penCross`, GotoProcess `cross`) |
| `bot/src/skills/food/gate.ts` | Track RF29, the pen gate rule: `PenGateGuard` (the navigator's `gateGuard`: `pen`, `crowd`, `arrive`, `gaveUp`, `opened`, `closed`, `danger`; Track RF64: `closeLeft`, `across`, `leftOpen`, `penOf`, `GATE_DANGER_CREEPER` 6, `GATE_STEP_TICKS` 30), `GATE_CLEAR` 2, `GATE_CHECK_TICKS` 20, `GATE_LEFT_TICKS` 12, `GATE_LEFT_CLEAR` 6, `GATE_LEFT_MAX` 600, `TEMPT_ITEMS`, `penAnimal`, `withinFence`; the navigator's side: `GateGuard`, `GATE_WAIT` 100, `GATE_THROUGH` 0.75 (nav/navigator.ts `gateWait`, `doorReached`, `gateThrough`) |
| `bot/test/unit/rf29.test.ts`, `bot/test/e2e/rf29-pen-gate.test.ts` (`RF29_NOTES=<file>`, `RF29_MEASURE=1`, `RF29_RUNS`) | the guard on a fake pen, the navigator's wait, `gate_crowded`, `gateForce` and early close in a walled room with a gate, the RC29 wording; on bds-home: 10 pen runs (`!shear`, `!eggs`, `!milk`, `!breed`, `!get red_wool`, `!food 1 pen`, the eggs chore) with the animals crowded behind the gate, none out |
| `bot/test/unit/rf30.test.ts`, `bot/test/e2e/rf30-pen-cross.test.ts` (`RF30_NOTES=<file>`, `RF30_MEASURE=1`, `RF30_RUNS`, `RF30_ONLY=resting,get,hunt,measure`) | Track RF30: the way out past a resting chicken (no walk up to the gate, the lure, the step over the fence, the probed step aside, the force only with a need), the way in, the kill's pen rule, drops before a new kill, the end lines, the guard's sooner close, the hotbar put back; on bds-home: 10 pen runs with a chicken held at the inside of the gate, `!get white_wool 1` with only penned sheep, `!food 1 pen` from outside the crowded fence |
| `bot/test/unit/rf31.test.ts`, `bot/test/e2e/rf31-pen.test.ts` (`RF31_NOTES=<file>`, `RF31_MEASURE=1`, `RF31_ROUNDS`, `RF31_ONLY=eave,slot8,measure`) | Track RF31: the step's head room and its next place, the drop picked up, the lure's place and its log lines, the crowded shear line, the breed's outcome and `no_hand`, the pull owning the slots (the keeper's race, a slot taken, a milk bucket put back), no stand-clear walk over the fence, `GatePast`, the orbs behind a crowded gate; on bds-home: `!shear` from outside with the north fence under an eave of stairs 3 up, `!breed sheep 1` with slot 8 a milk bucket and 600 ms after each move's answer, the lure's range |
| `bot/test/unit/rf41.test.ts`, `bot/test/e2e/rf41-pen.test.ts` (`RF41_NOTES=<file>`, `RF41_MEASURE=1`, `RF41_ROUNDS`, `RF41_RUNS`, `RF41_ONLY=measure,lure,ids`) | Track RF41: `lureEnd`, `lurePlaces` (the gate's own corner not first, all within the reach), the lure from outside with every place 4 to 6 off walled, from inside a 5 x 5 pen (ends when the chicken is as far as it comes), `canStepOver` with a lure food, the walks after it with `gateWait` 20. e2e: `measure` (the reach and the stop of a chicken, a sheep and a cow, on open ground and across a fence), `lure` (`!shear` past a chicken at the gate with the near places walled: 3 of 3, on 21532652 the bot never got in), `ids` (Wind Burst 38, Density 39, Breach 40, Lunge 41 read back from the items) |
| `bot/src/skills/food/herds.ts` | `HerdMemory` (`observe` once a second, `next`, `liveCells`), `markOffers`, `HERD_RANGE` 200, `CLEAR_RADIUS` 32, `EMPTY_MS` 2.5 s, `TRACKED` 32 |
| `bot/src/skills/food/breed.ts` | `BREED_FOOD`, `Breeder.breed` (pairs, feed, stand clear, babies), `feedTransaction`, `breedable`, `BREED_COOLDOWN_MS` 5 min; the end line's food used and reason (`Breeder.census`, `shortWhy`, `breedDetails`) |
| `bot/src/world/cache/herds.ts` | `HerdMarks` (the herd mark store, `herds.json` beside the region files; `WorldCache.herds`) |
| `bot/src/tasks/process/food.ts` | `FoodJob` (hunt, then cook; resumable; walks to remembered herds), `FoodProcess` (user: `!food`, `!cook`), `FoodChore` (auto, `PRIORITY.chore` 30), `FoodController`, `BreedProcess` (user), `BreedChore` (auto), `parseChorePen`; `FOOD_RADIUS` 48, `DEFAULT_FOOD_ITEMS` 8, `BREED_RADIUS` 16, `COOK_NEAR` 32, `HOME_RETURN_NEAR` 64 |
| `bot/src/tasks/process/food-stock.ts` | `FoodStockProcess`: a job's food stock (auto, `PRIORITY.user + 2`) |
| `bot/src/chat/commands-food.ts` | `registerFoodCommands(deps, { containers, clock })`: `!food [n] [pen] \| status \| herds`, `!cook`, `!breed`; `isChoreTime`, `foodControllerOf(task)` |
| `bot/src/skills/food/milk.ts`, `bot/src/tasks/process/milk.ts`, `bot/src/chat/commands-milk.ts` | `!milk`, the milk chore, the stock rule (docs/pve.md "Milk on hand", decision 0096); the click on the cow is `feedTransaction` with an empty bucket held |
| `bot/src/skills/food/shear.ts`, `bot/src/tasks/process/shear.ts` | `SheepTracker` (colour and sheared flag from the actor data), `countSheep` / `shearTargets`, `bestShears` / `shearsRank`, `Shearer.shear` (walk, the shears in hand, the click, the wool picked up, the pen closed behind), `ShearJob` (the shears carried, stored or crafted), `ShearProcess` (user: `!shear`), `shearReply` (Track FD2) |
| `bot/src/skills/food/eggs.ts`, `bot/src/tasks/process/eggs.ts` | `eggCounts`, `eggRoom` (stacks of 16), `eggTargets`, `EggPicker.pick` (the pen walked into, its gate closed behind), `EggsProcess` (user: `!eggs`), `EggsChore` (auto: `autoEggs`) (Track FD2) |
| `bot/src/chat/commands-shear.ts` | `registerShearCommands(deps, { clock })`: `!shear [n] [colour] [r<radius>] \| stop \| status`, `!eggs [r<radius>] \| stop \| status`, the eggs chore and its standing goal, `shearControlOf(task)` (`canShear(colour)` for the obtain job) |
| `bot/test/unit/rf57.test.ts`, `bot/test/e2e/rf57-smelt-home.test.ts` (`RF57_ONLY=input,stocked`, `RF57_BEFORE=1`, `RF57_LOG=<file>`) | Track RF57: the split takes the cookers the home chests hold before any craft (2 blast furnaces and 14 furnaces stocked: the 2 blast furnaces, none made; stocked furnaces with no blast furnace; a carried one, one fetched, the rest crafted; the one-furnace smelt), `!smelt` takes its input out of the home chests (`smeltFromHome`, the job's fetch, `not_fetched`), `smeltEta`; on bds-home: `!smelt raw_iron 12` with the iron and coal in a chest and none carried, `!smelt raw_iron 16` with 2 blast furnaces stocked |
| `bot/test/unit/rf60.test.ts`, `bot/test/e2e/rf60-probe.test.ts` (`RF60_ONLY=probe,busy,room`, `RF60_LOG=1`, `RF60_NOTES=<file>`) | Track RF60: the build's probe of the block's own chest first; a smelt step at a busy furnace sets its own furnace down (`foreignAt`); the fuel from home and the no-fuel line; on bds-home a build of glass whose sand and glass chests are marked, a furnace holding another's coal, `!get glass` and `!chests scan` from a closed 7 x 7 room |
| `bot/test/unit/fd2.test.ts`, `bot/test/e2e/fd2-shear-eggs.test.ts` (`FD2_NOTES=<file>`) | the tracker, the choice of sheep, the shears, the Shearer on a fake pen, the job's shears, the replies, the eggs and their chore, `!get <colour>_wool`; on bds-home: a pen of 4 sheep (white, red, a lamb, a sheared one) and a chicken pen, the gates checked shut after each run |
| `packs/truth/src/food.ts` | truth commands `furnace`, `setfurnace`, `herd`, `pen` |
| `docker/compose.food.yml` | `bds-food` |
| `bot/src/skills/fish/fisher.ts` | one cast to the reel on the wire (`Fisher.cast`), `findFishSpot` (Track XP1; docs/dev/survival.md "Fishing for experience"), the hook's flight `castFlight` and the cast's plan `planCast` (Track RF27) |
| `bot/test/unit/rf27.test.ts`, `bot/test/e2e/rf27-fish-cocoa.test.ts` (`RF27_CASE=pond,bank,next,cook,cocoa`; `probe`: the hook's packets by pitch and bank height) | Track RF27: the flight against the probe, the stands by a pond under its bank, a ridge and a block beside the stand; the next stand after a dry one; the raw fish kept said and cooked at home; the cocoa planted again after the pickup walk. On bds-farm each fishing case threw 3 of 3 casts onto land on 81817900 |
| `bot/src/skills/fish/job.ts` | `FishJob` (a place, the rod in the hand, casts until n catches or m minutes, the catch counted by kind, the rod's Mending uses), `parseFishArgs`, `bestRod`, `catchKind` (Track FD1) |
| `bot/test/unit/fd1.test.ts`, `bot/test/e2e/fd1-crops-fish.test.ts` (`FD1_CASE=fish,chore`) | the fishing job and the chore's choice; on bds-farm: `!fish 8` with a plain Mending rod at a 7 x 7 pool took 2.4 min, 8 casts, 8 bites, a bite 7.6 to 28.6 s after the cast (mean 17.5), the catch carried 0.6 to 0.8 s after the bite (`fish_hook_hook` to the inventory), 48 rod uses mended; the chore case (no food, nothing to hunt, a rod, the pool, time of day 1000) chose fishing 3.7 s after `autoFood` went on and was done in 1.7 min with 4 fish (2 cod, 2 salmon; bites 8.6 to 31.8 s) |
| `bot/src/tasks/process/fish.ts`, `bot/src/chat/commands-fish.ts` | `FishProcess` (user: `!fish`), `fishResult`; `!fish [n \| <m>m] \| stop \| status`, the food chore's `FoodFisher` (`foodFish`) |

Shared files touched (one or two lines each): `tasks/registry.ts` (one import, one registration),
`tasks/process/manager.ts` (`PRIORITY.chore = 30`), `config/settings.ts` (`autoFood`, `foodMin`, `foodLeave`,
`foodStock`, `autoBreed`, `chorePen`, `cookFurnace`), `world/cache` (`herds.json`, four small lines in cache.ts, one
optional field on `CachedTerrain`), `packs/truth/src/main.ts` (one import, one `Object.assign`), `scripts/bds.mjs`
(`food` profile, two lines), `bot/scripts/e2e-profile.ts` (`FOOD_BDS_*`).

## The hunt

**Targets** (`pickTarget`, re-evaluated before every kill): cows, mooshrooms, pigs, sheep, chickens and rabbits from
the entity tracker, within 48 blocks (`FOOD_RADIUS`, horizontal; 16 up or down) of where the job started (home, for the
chore and the stock). Adults only: babies drop nothing (the `baby` actor flag, "The baby flag"). A kind is hunted only
while it has more than `foodLeave` wild adults within the radius (babies do not count towards the herd, so a herd of 2
adults and 3 calves is left alone at `foodLeave` 2); penned animals follow "Pens". With no bed where the night rule
looks and none carried, sheep are left as for `foodLeave` up to 3 less the wool carried (a bed's wool; docs/early-game.md
"A bed"). Fed animals and any mob in love are spared. Among the allowed, nearest first, worth-weighted by 2 blocks per
expected food item (cow / pig 2, sheep 1.5, chicken 1, rabbit 0.5). Players are never targets (and the combat skill
refuses them by itself); a target whose approach was unplannable or whose fight ended other than `killed` is ignored for
30 s.

**The kill** (`Hunter`): farther than 4 blocks, a `near` goal (r 2.5, 400 ticks) through the settings mover (closed
gates and doors are opened by the planner; `closeDoors` closes them behind); then `combat.fight` (it re-plans after the
fleeing mob, strikes with the best weapon); then `collect(8, 200)`. Food items are counted as the inventory delta
around each kill (leather, feathers, wool are picked up but not counted). Stops at n items or when no target is left.
Loot (Bedrock tables, seen in the runs): a cow gave 1 to 3 beef and 0 to 2 leather per kill.

**No fall that hurts** (Track RF49, `Hunter.huntWalk`): the walk to a target and the walk to a remembered herd
(`walkTo`) first plan with `hurtFalls: false`; only when that finds no way (`unreachable`) the walk goes again with the
fall rules as they are (`food: no way to x y z without a fall that hurts; walking with the fall rules`), so a herd below a
cliff stays huntable. On a Realm the walk off a ledge to the next herd, 118 blocks, fell 5.9 and 9.9 blocks (the
default rules let a fall of up to 2 HP save a walk round, `detourFallHp`). The fight's own approach reaches the target
from the eyes (docs/dev/pve.md "Path-reachable targets", the approach's goal).

**A full inventory**: before a hunt starts or resumes, fewer than 2 free slots runs the stash step (stash chest, a
carried shulker box, junk dropped; food itself is always kept); still full ends the job with reason `inventory_full`
(docs/dev/get.md "Stash"). `!get beef` / `!get food 6` start the same hunt (docs/get.md).

**After the hunt**: a `!food` started more than `HOME_RETURN_NEAR` (64) blocks from home stays where it is afterwards;
the chores and jobs near home walk home (the home-return process, when a home is set and no command is queued).

## Cooking in a furnace or smoker

`Cooker` (skills/food/cook.ts): after a hunt (when raw food and fuel are carried) and on `!cook`.

- **Which furnace.** After a hunt only a furnace or smoker within `COOK_NEAR` (32) blocks **of the bot**: a hunt far
  from home keeps its raw food instead of walking home to cook it (`cook: no furnace or smoker within 32 blocks; the
  raw food is kept (!cook cooks it at home)`). `!cook`: a furnace or smoker (lit or not; blast furnaces do not cook
  food) within 16 blocks of home (of the bot without a home), found with `World.find` (cached marks too when a world
  cache is open). The fastest that takes the input comes first, then the nearest to the bot (`cookerOrder`, Track
  SB1): a smoker before a furnace for food, a blast furnace before a furnace for raw metal and ore. The furnace a smelt
  set down or found (`prefer`) goes before the cookers no faster than it, never before a faster one.
- **Never part of a machine** (Track SB2, `cookerMachine` in skills/food/finder.ts): a furnace, smoker or blast furnace
  with a hopper over or under it, a hopper beside it pointing into it, a hopper minecart within 2 blocks (any axis) or
  redstone touching one of its six faces (dust, a repeater, a comparator, a lever, a redstone block) is no cooker:
  `findCookers` skips it, so no cook, smelt or mend chore walks to it and the mend's offers (`fastCookers`) never price
  a smelt by it. A neighbour in a chunk not loaded says nothing: the cooker looks again once it has walked there
  (`cook: the blast furnace at x y z is part of a machine (a hopper under it): left alone`). An owner's automatic
  smelter takes the input and burns its own fuel; the bot gets nothing back.
- **Only what the bot put there.** A cooker holding an input, fuel or output the bot did not put there (the owner's
  raw iron, a lava bucket in the fuel slot, cooked food in the output) is closed again and the next is tried
  (`cook: the blast furnace at x y z holds 1 lava_bucket in its fuel that is not mine: left alone`); with none left the
  run ends `furnace_busy` (`the furnaces there hold things that are not mine`). The cooker remembers what it put into
  each cooker (the input, the fuel, and the input's output as its own) until it closes that cooker empty; the furnace of
  an interrupted run (`at`) is the bot's own. A restart forgets it: a cooker the bot left something in is then anyone's.
- **A busy furnace is no refusal** (Track RF60, cook.ts `foreignAt`, tasks/process/smelt.ts): the cooker keeps the
  cookers it found holding another's things until it opens one empty. A one-furnace smelt (a build's or `!get`'s
  `!smelt` step included) whose run ended `furnace_busy` with nothing put sets the bot's own furnace down once (a
  carried or stocked one, else crafted: `Smelter.placeOne`) and smelts in it alone (`CookOptions.only`), picking it up
  at the end; the furnace the job chooses at the start (`furnaceThere`) passes over a cooker known to hold another's
  things. On the Realm a build's `!smelt sand 4` met a furnace by the demo base holding 1 coal that was not the bot's,
  ended `changed nothing (furnace busy)` and the build was refused.
- **Fuel from home** (Track RF60, `SmeltDeps.fetchFuel`, commands-smelt.ts `fetchFuel`, `noFuelWords`, smelt.ts
  `fuelNeedWords`): at home a smelt whose carried fuel is short of what the input needs takes coal, then charcoal, out
  of the home chests before its furnace step, whatever else it fetched (before, only a smelt that fetched its input
  took fuel: `!smelt raw_iron 12` with the iron carried and 746 coal at home fetched a furnace and ended `no fuel`).
  With none to be had the line names the fuel: `smelt: no fuel for 12 raw_iron: 2 coal or charcoal (or 8 planks or
  logs) wanted; none carried and none loose in the chests at home`.
- **The cook near home runs as a smelt** (Track RF62, tasks/process/smelt.ts `SmeltRequest.cook`, `cookCooker`;
  chat/commands-smelt.ts `food.d.smeltCook`, `cookPlan`, `fuelHome`; tasks/process/food.ts `SmeltCookRun`): `!cook`,
  the cook after a hunt or a fishing and the chore's later cook, within `HOME_RETURN_NEAR` (64) of home, hand the raw
  food to a `SmeltJob` of kind `smelt` with `split` and `cook: { place: cookFurnace }`. Its steps: the fuel out of
  the home chests (RF60's `fetchFuel`); more than 8 items split over the bot's own cookers ("A split smelt": smokers
  first for food); else one cooker of its own: one it set down and still standing, one of its own near home
  (`SmeltDeps.ownCooker`: `Smelter.ownCookers`, fastest first, none holding another's things), else, with fuel carried,
  `Smelter.placeOne(into, cancelled, names)`: for food a smoker carried or in the home chests first, else a furnace
  carried, stocked or crafted, set down by `smelterSpot`'s rules (2 from the owner's things, no built block beside, no
  built roof within 4, outside every build box) and picked up at the end. With no fuel carried after the take it sets
  nothing down and ends `no_fuel` with `noFuel` (`cook: no fuel for 8 beef: ...`); with no spot, no cooker item or
  `cookFurnace` off it says why (`SmeltJobResult.ownWhy`, `ownWhyWords`) and cooks in a free cooker near home,
  others' passed over (`skipForeign`), its walks near ones (`nearWalk`). Never `placeFurnace`'s old ring rule: on the
  Realm `!cook` set a furnace down inside the owner's house by it, left it standing, used none of the 14 furnaces in
  the home chests and none of the 744 coal there. Farther than `JOB_HOME_MAX` (256) from home `!cook` (`FoodJob`
  `away`) cooks in a cooker within `COOK_NEAR` of the bot and sets nothing down.
- **The plan with the fuel it takes, the stock put back** (Track RF63; commands-smelt.ts `homeFuelTake`, `plannedFuel`,
  `putBack`; smelter.ts `planWhy(inputs, n, { fuel })`, `withFuel`, `SmelterDeps.putBack`, `SmelterPickUp.back`):
  every start line's plan (`!cook`, `!smelt`, the take from home) counts the coal and charcoal the job takes out of the
  home chests before its cookers are chosen (`fetchFuel`'s rule), so the line says the split it runs (on the Realm
  `!cook` said one furnace and about 2 min, then split over 2 in 80 s). The cookers a split took out of the home
  chests (`Smelter.fromHome`, by kind) go back after its pick-up into the read home chest holding the most of that
  kind (no machine's chest, no shulker box block), as many as are carried then; a split kept standing (`smelterKeep`)
  keeps them. The fish job's end line counts the cook after it (`FishJob.cookMs`).
- **Others' cookers are no search** (Track RF62, cook.ts `CookOptions.skipForeign`, `nearWalk`, `COOK_FOREIGN_MAX`):
  a cook passes over the cookers it saw holding another's things, opens at most 2 such in a run before it leaves the
  rest alone (`cook: 2 cookers here hold things that are not mine: the other 5 left alone`), and walks to a cooker
  with a near way (`nearWay`) and no digging. On the Realm the cook after a fishing opened 7 of the owner's kitchen
  furnaces one by one (38 s of dig searches) and ended `furnace busy`.
- **The cook's fuel kept** (Track RF62, finder.ts `cookFuelKeep`, logistics.ts `HomeDeps.cookFuelKept`): while raw food
  is carried the idle unload holds 1 coal (then charcoal) for every 8 raw items, at most 4, through RF61's
  `PlanOptions.holdCount` (added to a `!get`'s count). On the Realm the chore stored the coal a cook was about to use.
- **No furnace away from home** (`cookFurnace`, on): a cook with no home crafts a furnace from 8 cobblestone and sets
  it down next to the bot (skills/food/furnace.ts, docs/early-game.md "The iron age"); `placeFurnace` walks home first
  only within `JOB_HOME_MAX` (`FurnaceDeps.walkMax`).
- **The batch.** Walk to it (`getToBlock`, reach 4), open it, take out the bot's own output left there, then per raw
  kind (largest count first): fuel for the whole batch ("Fuel for the whole batch"), then the stacks into the input
  slot (up to 64), wait 10 ticks at a time until the input slot is empty, take the output into a matching stack or an
  empty slot, close. A furnace cooks an item in 200 ticks (10 s), a smoker in 100.
- **No fuel**: the raw food stays carried (a stack already cooking that runs dry comes back out) and stays raw (the
  eat rules eat it raw when nothing better is there).
- **The input that leaves by itself** (Track SB2): smelting turns one item into one, so the batch's items in the
  cooker (its input and output, with what the bot took out since) stay as many. Fewer at two looks running (10 ticks
  apart: the input's and the output's updates may come a tick apart), or after the last item and two more looks for a
  late output, and something else takes from the cooker (a hopper or cart out of sight): what is left in it comes back
  (input and fuel), the run says where the input went (`the input left the blast furnace at x y z: something pulls from
  it (1 raw_iron gone)`), and that cooker is left alone until a restart (`Cooker.drainedAt`; not found, not opened).
  What is still carried goes on to the next cooker that takes it; with none, the run ends `drained` with that line.
- A furnace whose input holds something else is left alone: the run goes on to the next cooker that takes its input,
  and ends `furnace_busy` only when none is left. An interrupted cook (a guard fight) leaves
  the food in the furnace; the next `!cook` / hunt takes the output and goes on. The cooker waits at the furnace for the
  whole batch.
- **Smelting** uses the same cooker (`!smelt`, the obtain job's smelt step: raw ore, sand, cobblestone, logs to
  charcoal; skills/food/smelt.ts). A smoker takes food only, a blast furnace raw metal and ore only, a furnace
  everything. A run starts with the input the fastest cooker near takes (the raw iron before the sand when a blast
  furnace stands there); once that cooker has smelted all it takes, what is left goes on to the next cooker that takes
  it (`COOK_STAGES`: the sand to the furnace), one cooker at a time. A `!smelt` of more than 8 items is split across
  the bot's own cookers instead ("A split smelt" below).

### A split smelt

Track SM2 (`skills/food/split.ts`, `skills/food/smelter.ts`, the `split` phases of `tasks/process/smelt.ts`; the
user's rules in docs/build.md "A split smelt (Track SM2)"). A `!smelt` (the command, and the steps that send it) of
`SPLIT_MIN` (9) items or more goes into `splitCount` cookers: one per `SHARE_ITEMS` (8), at most `smeltCookers` (4).

- `Smelter.plan` (no world change): the bot's own standing cookers that take every input (`PlacedBlocks.near` within
  `SMELTER_OWN_NEAR` of home, minus `cookerMachine` and the drained ones), then new ones of `splitKind` (blast furnace
  for ores, smoker for food) when the craft chain makes all of them from what is carried (`canHave`, the 16
  cobblestone the night shell keeps reserved), else furnaces; at home (`homeStock`: the read home chests' loose
  cobblestone, logs, smooth stone and iron ingots, never a `cookerMachine`'s chest, a shulker box or a kind
  `buildKindsOf` keeps) the plan may take what the carried materials lack from them (`canHaveWith`: the craft chain
  over the carried and the home's stock, `SmelterPlan.make.fetch`; `Smelter.setUp` takes it with `Supply.ensure`
  home, loose stacks only, machines skipped, before the craft); new ones only with a pickaxe carried
  (`canHarvestCarried`) or `smelterKeep`; as many as `smelterSpot` finds cells for. Fastest first; `chooseShares` keeps
  the most of them whose shares the fuel covers (`fuelFor`: planFuel per share on what the shares before it left; even
  shares by weight, `sharesOf`, then whole coals, `alignedShares`). Fewer than 2: no plan, the one-furnace path.
  `Smelter.planWhy` is the same with the reason when there is no plan (the start line's `(one furnace: ...)`).
- `smelterSpot` (Track RF37): the stands in walking order from home (`WalkFlood`: the navigator's `NavGrid` stand
  rules, the 4 sides with steps up to 1.25 and drops up to 3.5, head room checked, within `SMELTER_WALK` 48 steps),
  the first `SPOT_CHECKS` (64) with cells; the cells round a stand are the crafting table's (`tableSpots`: free or a
  cover a hand clears, a natural full top under it) at the diagonals or two off, never the four beside the feet;
  `smelterCellOk`: no `ownerThing` (a container, the ender chest too, a cooker, a machine part: hopper, redstone,
  rail, piston, ...) within `OWNER_CLEAR` (2, Chebyshev: every axis, up and down too since Track RF39; `ownerClear`
  the same for the one-furnace placement) that is not the bot's own, no built block beside the cell or over it up to
  4, not within 2 of the running build's box. Each cell is set as a cooker on the flood's overlay in turn and kept only
  when the way out stays (`wayOut`): every cell walked to within `SPOT_LOCAL` (8) steps of the stand before is still
  walked to, home (the flood's start) is still reached, and each standing cooker of the run (`others`) is still walked to
  within `COOKER_REACH` (4.5 from the eyes). The first stand with all `k` cells, else the one with the most (at least
  2). Before (Track SM2) the stands were rings round home by distance within 10 blocks, with no walk measured: in the
  Realm check's hall every stand near home failed a cell rule, the first that passed was a 1-wide tunnel 81 blocks' walk
  off, and its cells `0, +-2` closed both ends of it (test/unit/fixtures/home-hall.json, rf37.test.ts).
- `Smelter.stockPlan` (Track RF57): the cookers the home chests hold loose (`SmelterDeps.homeCookers`, the home
  memory's loose stacks, no machine chest) come before any craft: per kind, fastest first and only a kind that takes
  every input, the carried ones and then the stocked ones (`SmelterStock.fetch`), as many as the cells; `makePlan`
  crafts only the rest, counting the carried ones of its kind. `setUp` fetches them (`fetch`, the home take) before the
  crafts and places each cell with its own kind; they are picked up at the end as the crafted ones. `placeOne` takes a
  stocked furnace before it crafts one. The job's fetch of the input (`SmeltRequest.fetch`, `SmeltDeps.fetchInputs`:
  the asked item up to the total, then coal or charcoal while the carried fuel's value is short) runs at the start of
  the `furnace` phase, before any plan; nothing out of the chests ends the job `not_fetched`.
- `Smelter.placeOne` (Track RF37): the one-furnace smelt's own furnace when none stands where the cooker looks
  (`SmeltDeps.furnaceThere`): a carried furnace or one crafted (`makePlan`, the home chests too), set down by
  `setUp` of a one-cooker plan and recorded in the job's `splitPlaced`; the job's `pickOne` phase picks it up after
  the smelt (`Smelter.pickUp`, left standing when it still holds something). With no spot the old `placeFurnace`
  (`tableSpots` round the body, the cells clear of the owner's things first).
- `Smelter.setUp`: crafts the new ones (`make`: the craft chain's steps, the crafter's table set down and picked up),
  walks onto the stand and sets each down (`place`, face up), recording it (`PlacedBlocks.record`, and the split's own
  list so a stopped split's cookers are picked up by the next one).
- The job fits the shares again to the cookers standing and the fuel carried after the craft (`chooseShares`, the
  inputs dealt by `assignInputs`: one kind and at most a stack a portion).
- `SplitSmelt.run`: each empty cooker with a portion waiting is filled through the cooker (`cook` with `only`: that
  cooker and no other, no next stage; `leave`: fuel for the portion, the portion, closed, `readyTicks`), then the one
  ready first is collected (`cook` with `at` and `only`, limit 0: it waits out what is left, takes the output;
  `emptyFuel` on its last collect: the fuel slot is taken back, `CookResult.fuelBack`, subtracted from the fuel the end
  line says). A cooker that fails (not reached, not opened, part of a machine once looked at) is out and its portions go
  to the least loaded of the others; `no_fuel` ends every share. The run keeps its state across a pre-emption: a resume
  collects what the cookers hold first. The cooker's `open` sends a click that brings no window in 20 ticks once more,
  with the block and the held item as they are then (on BDS the second collect clicked a blast furnace the model still
  had lit as it went out and got no window; the same click a moment later opened it).
- `Smelter.pickUp`: the cookers set down for the smelt (and a stopped split's it used) are walked to, dug and their
  drop collected, unless `smelterKeep`; one the run's last collect left something in (`SplitSmelt.holding`), one gone,
  not loaded or with no pickaxe carried is left and said.

A split waits in no smelt shell (`smeltShell` is the one-furnace path's: the split stands a quarter as long, and four
cookers round the stand are no shell's walls); guard, flee and night pre-empt it as any user process and the resume
goes on from the cookers' state.

The end line (`smeltLine`, `SmeltJobResult.split`): `smelted 64 iron_ingot in 4 of my own furnaces (166 s, fuel 8 coal);
picked up 4`; the start line names the plan (`planWords`). The label counts the cookers that smelted
(`SplitSmelt.smelters`: a cooker's `smelted`, added at each fill and collect); those out of the run with nothing
smelted are said apart (`SplitSmelt.dropped`, `SplitOutcome.out`). `!smelt` takes raw food too (`parseSmeltArgs`:
`COOKED`).

Track RF39: the `!smelt` command walks home at once after a smelt that started within `HOME_RETURN_NEAR` (64) of home
and ended farther than `JOB_HOME_AT` (8) from it (`smeltWalksHome`: the returnHome with `ifIdle`, as `!food`, `!repair`
and `!rockets` do; not after a stopped smelt). Before, only `jobHome`'s idle walk took it back, 60 s later (on the
Realm the bot stood at its stand 30 blocks off). The interrupted unload's line no longer lists a claimed kind the
reserve already held as `0 cobblestone` (`planUnload`'s `keep` skips a zero count; `unloadLine` drops one).

Track RF37: `!smelt` (and `!furnace`) claim their kinds while the job runs (`claimItems` in
skills/inventory/claims.ts: the inputs, coal, charcoal, coal blocks, the cookers, cobblestone and smooth stone); the home
logistics hold the claimed kinds in every plan (`HomeDeps.claimed`) and a deposit under way skips them (`depositSlots`
`skip`, asked before each request). `SmeltRequest.have` is what was carried when the job was asked for: a smelt that put
nothing in names what is gone (`SmeltJobResult.gone`).

### Fuel before the input

A furnace with fuel in its slot and nothing burning takes one fuel item the moment an input goes in, so a fuel move
sent right after the input names a stack the server no longer holds and is refused (status 50; the server's
`inventory_slot` for the fuel slot arrives about one tick after the input's `ok`, after the move went out). With the
input slot empty nothing burns and the fuel slot holds still, so the fuel goes in first. A stack that is cooking
already (a top-up, or the input of an interrupted run) is fuelled after: a burning furnace can take its next fuel item
at any tick. A refused move undoes only the cooker's own guess: a slot the server rewrote meanwhile keeps the server's
state, and the move is planned once more 10 ticks later from what the slot then holds (the guess put back over the
server's state made the second try name the same gone stack). Covered by `cook-race.test.ts` (a furnace whose server
state runs ahead of the model: a wrong destination answers 50, a wrong source 49).

### Fuel for the whole batch

The fuel slot holds one kind, so "fuel for the whole batch" counts one kind, not the sum of the kinds carried
(decision 0112). Summing them was the fault: with 3 planks and 2 logs carried for 6 raw beef, the obtain job counted
3 x 1.5 + 2 x 1.5 = 7.5 items of fuel, the cooker put in the 3 planks (4.5 items) and cooked 4 of 6, `cook: no fuel
(...) (cooked 4 cooked_beef first)` with 2 logs still carried. The same load now cooks 6 of 6 (decision 0112
"Measured").

- **Fuel values** (`planFuel`, `fuelValue`): charcoal / coal 8 items each, dried kelp block 20, coal block 80, planks /
  logs 1.5; nether wood does not burn. What lies in the fuel slot counts.
- **`planFuel`** takes the best-ranked kind that covers the batch alone, counting what lies in the fuel slot and at most
  one stack. When no kind covers it, it takes the kind that covers the most. For 6 items: 3 planks and 8 logs give 4
  logs; 1 coal and 10 planks for 9 items give 6 planks; 2 planks and 1 coal give the coal. While a build job runs, a
  kind the build does not place is chosen first, then one carried beyond what its cells still to place use, a build's
  block only when nothing else burns (docs/build.md "Room near home").
- **The second fuelling.** A batch whose fuel slot runs empty with input left gets fuel again from what is carried, up
  to `COOK_REFUELS` (3) times, and the log says it (`cook: the fuel ran out with 2 beef left: fuelled again`). The cook
  ends `no_fuel` only when the slot is empty, nothing burns and nothing has cooked for two items' time. The deadline
  moves on with each fuelling. So a cook step never says `no fuel` while burnable fuel is carried, as long as the slot
  can take it.

### The batch's time

A batch has `count x 200 + 200` ticks (a furnace's item time and a margin; a smoker 100 per item). When that time is up
with input left, the cooker reads why before it ends (decision 0117):

- the fuel slot empty and the furnace unlit: the fuel ran out, `no_fuel` (`cook: no fuel ... (cooked 1 cooked_beef
  first)`);
- the furnace still lit, or fuel in the slot: `timeout` (the furnace has stalled; it is not the fuel).

Either way it takes the output and the input back first, so nothing cooked is left in the furnace (the deadline used
to be read first and said `timeout` with the cooked item left inside). A true shortage whose last item runs into the
deadline (the server's cook a poll or two behind the bot's clock; the unit test's furnace lags the bot's clock by 10 or
15 ticks) says `no_fuel` with what it cooked. The case that found it: an iron kit's last step, `!cook` with 2 beef, 1
oak plank and 6 logs carried, ended `cook: timeout in the furnace` 30.9 s after the furnace opened (one beef cooked at
the normal pace, then nothing for 20 s); the plank went in as the best-ranked kind with no second fuelling, and the
bread eaten as the furnace opened was not the cause (decision 0117 "Measured"). The obtain job tries a cook or smelt step that gained nothing and said `timeout in the furnace` or `request
failed` once more (`OBTAIN_COOK_RETRIES` 1; `cooked again after a furnace timeout`); `no fuel` is not retried.

### The take mends

The furnace pays the experience it stored when its output is taken, as orbs at the furnace about 2 blocks from the bot
(8 raw iron 5 or 6 points, 8 beef 3, 8 cobblestone 1). With `mendOnTheWay` on and a damaged Mending piece only carried
(an elytra, a spare tool), the cooker brings it into a hotbar slot before the furnace opens (one swap, undone after the
furnace is closed), holds it for each output take until the orbs are picked up (at most 70 ticks), and gives the hand
back (`CookerDeps.mend`; [survival.md](survival.md) "Mending").

## The food chore

`!food` and `!cook` are user processes (40): guard (60), night (80) and flee (100) pre-empt them and they go on
afterwards with the next target; `!stop` ends them; `!pause` holds them.

The chore (`FoodChore`) is an auto process at **`PRIORITY.chore` = 30** (between user commands 40 and the home return
20). It checks every second and wants control when `autoFood` is on, **no user process exists**, it is day (time of
day 23000 to 11500; an unknown clock counts as day), the food carried totals fewer than `foodMin` points (cooked beef
8, raw beef 3, bread 5, ...; rotten flesh, spider eyes, pufferfish and poisonous potatoes do not count), the hunt may
start ("When a hunt may start") and the hunter sees a target or a remembered herd ("Herd memory"). It hunts `max(4,
ceil((2 x foodMin - points) / 3))` items (7 from nothing), then cooks if it can. A user command pre-empts it (it
resumes after); a `!food` / `!cook` replaces it. A hunt still under way at 11500 ends there (the food gathered is kept)
and the bot walks home; a cook under way then goes on to its end (the raw food is in the furnace: cut off, it stayed
there and the food carried did not count it). When an attempt found nothing (no target at the check, or 0 items
gained) the next look is **10 minutes** later; after an attempt that gained food, 30 s. `!food status` shows the
check, the last chore and its reason. "No target at the check" is a verdict only once the 48 blocks round the bot have
been seen ([../world-model.md](../world-model.md) "Seen areas": in view, loaded, 2 s without a break); before that
the check comes again each second (`looking round before a hunt (in view for 0.0 s, still looking)`). The back-off is
said once at the normal level. The food stock's "nothing to hunt within 48 of home" follows the same rule for home's
area: at work farther out than 16 blocks from home it is not judged, and the stock looks again at its next check.

### Fishing instead of a hunt

At the "nothing to hunt" verdict the chore asks its `fisher` (`FoodFisher`, set by `registerFishCommands`) first
(Track FD1). It fishes when `foodFish` is on, a rod over `toolWearLimit` is carried (it never fetches one for this),
`findFishSpot` finds open water within 24 blocks of the bot, and `fishWindow` (skills/food/stock.ts) holds: a known
clock, by day, and the fishing's time (`FISH_CHORE_MS`, 5 min) plus the walk there and back done by `HUNT_BACK_BY`
(11000). An unknown clock does not count as day here (unlike the hunt): fishing is the last choice and is kept to a
known day. The job is a `FoodJob` with `hunt: false` and a `fish` phase: it wants `clamp(ceil((2 x foodMin - points)
/ 5), 3, 16)` fish (a cooked cod is 5 points), counts only the fish (`FishJob` `fishOnly`), and cooks after as a hunt
does. A pre-emption ends that fishing's `FishJob`; the resume fishes on for the fish and time left. A stand whose casts
do not reach the water is left for the next stand of the same water inside the job (`FISH_STANDS`, 3), so a dry stand no
longer costs the chore its 10-minute back-off. Raw fish the cook step leaves (no furnace within `COOK_NEAR`, no fuel)
are said once (`food: 4 raw fish kept (no furnace or smoker within 32 blocks); I cook them at home`, `rawKeptWhy`,
`keptLine`) and set `FoodChore.cookLater` (`!fish` sets it too): the chore then starts a cook-only `FoodJob`
(`later`) as soon as the bot is within `COOK_NEAR` of home with fuel carried and nothing typed runs, any time of day,
with the after-hunt rules (a furnace near the bot; `ensureFurnace` sets one down by home only). The choice is said
once (`food: ... fishing instead at the water 6 blocks off, 4 fish or 5 min at most`); a refusal is logged once per
reason (`food chore: no fishing instead (no fishing rod carried)`) and the usual 10-minute back-off follows.

### When a hunt may start

`skills/food/stock.ts`. The chore and the food stock hunt only:

- **by day with time to come back**: a hunt started at time of day *t* must fit a minute at the herd (`HUNT_TICKS`
  1200) and the walk out and back (4.3 blocks a second both ways) before `HUNT_BACK_BY` (11000), dusk at 12000 being
  when hostiles spawn on open ground. Dawn (23000 on) counts as the start of the day; an unknown clock still counts as
  day.
- **near home**: with a home, the hunt starts only within `HUNT_HOME_START` (64) of it, the hunt's centre is home, and
  a walk to a remembered herd is made only to herds within `HUNT_HOME_RADIUS` (128) of home and back in time (`FoodJob`
  opts.trip; the herd memory's next mark is asked again, up to 8 times, when one is refused).

`!food status` says why the chore did not start (`no hunt at time of day 11400 (a hunt starts by day with time to come
back by 11000)`, `no hunt 200 blocks from home (within 64 only)`). The owner's own `!food` is not held to these rules.

## A job's food stock

A long job holds the chores: the food chore runs only with no user process at all, so a build that ran for hours ate
the food it carried and the chore ran only once the build ended, at dusk. The food stock is the job's own refill,
`tasks/process/food-stock.ts`, an auto process at `PRIORITY.user + 2` (42): when it wants the body, the job is paused
like any pre-emption and goes on afterwards. It wants it when

- `autoFood` is on and `foodStock` (default 40 hunger points, 0: off) is over 0;
- user processes have run for a minute without a break (`LONG_JOB_MS`: a short command is never held up) and the one
  in control is no flight, follow, come or portal trip;
- the food carried, loose and in the carried shulker boxes (the same count as the chore's; the bad foods do not count)
  is under `foodStock`;
- the body stands on dry ground, not gliding, not in a fight;
- one of its steps can give something now.

The steps, the cheapest first:

1. **the chests at home**, with home within 64: the food the chest memory holds there, the most nutritious kinds first
   (never golden apples, rotten flesh, spider eyes and the like), up to twice the stock (two nights' worth: fewer
   trips), at most 4 kinds, through the home withdrawal (`!bring`'s, which walks there). The carried boxes are not a
   step: they already count, and the eater takes food out of them.
2. **a cook**: raw food carried and a furnace or smoker within 16 of the bot (no furnace is set down for it).
3. **a hunt**, still under the stock, in the hunt window and near home as above, from home, then a cook; when the hunt
   ends away from the furnace (its own cook looks only near the bot) the bot walks home and cooks there (on a test
   server the raw beef was otherwise eaten raw through the night, 3 points a piece instead of 8).

A refill that leaves the stock short (nothing at home, the window closed, nothing to hunt) is not tried again for 10
minutes; the job goes on and the eater eats what is carried. The refill ends with the job it serves. Why 40: healing
costs 6 exhaustion a health point, 1.5 hunger points, so from 1 to 20 health is 28.5 points, and the bar back from
`foodMin` (10) to 20 is 10 more: a night's worth. 40 is 5 cooked beef or 8 bread. `!food status` includes the stock's
line (`foodStock 40, ...`, the last refill and its steps: `last refill 15 -> 48 (...)`). A build's fetch does not carry
food as a kit line; the stock covers the same need from outside the build.

## Herd memory

Every second (`HerdMemory.observe`, 0.15 ms mean, 1.2 ms max measured) the entity tracker's passive food mobs (cow,
mooshroom, pig, sheep, chicken, rabbit; dead ones left out) are grouped by **16-block cell** (chunk column) and each
occupied cell's **herd mark** is rewritten: mean feet position, adults and babies of each kind, split into wild and
penned, and the time. A mark is dropped when the bot is within **32 blocks** of it (`CLEAR_RADIUS`) and the tracker has
shown no food mob in its cell for **2.5 s** (`EMPTY_MS`; the tracker keeps cows up to **75 to 81 blocks** away,
measured, so 32 is safe; the 2.5 s cover the moment after an arrival or a teleport before `add_entity` comes).

Marks are kept by the world cache when one is open (the CLI; `WorldCache.herds`): one JSON file `herds.json` beside
the region files (`<cache dir>/<server id>/herds.json`, other dimensions in `dim<n>/`), written atomically with every
cache flush (30 s) and at exit, read on the first lookup, at most 2048 marks per dimension (the oldest are dropped).
Without a cache (tests, `BEDROCKBOT_CACHE=0`) the marks live in memory. Block marks (logs, ores) are rebuilt from the
chunk's blocks whenever it loads, so an animal cannot ride on them; hence the sidecar (decision 0027).

**Use**: `!food` and the food chore hunt the entity tracker within 48 blocks first. When that finds nothing more and
items are still wanted, the job asks for the **nearest mark within 200 blocks** (`HERD_RANGE`) that offers something
(`markOffers`): a kind with more than `foodLeave` wild adults, or penned adults above 2 in a pen the hunt may take (the
`chorePen` cell, or `!food n pen`). Marks of cells already visited by this job are skipped, and so is a mark within 32
blocks whose cell has no mob in the tracker now (it is stale: the mobs moved or were just killed). The bot walks there
with the normal walk (a `near` goal of 4 blocks, timeout 15 ticks per block, at least 30 s), waits 20 ticks for the
tracker, and hunts again around the mark. At most **4 walks** per job. A fight or a flight pre-empts the walk like any
user process; the resume walks on to the same mark. The reply counts the walks: `food: 4/4 items from 2 cow (1 walk to
remembered herds)`. The chore starts on a mark too (`... and no herd remembered within 200; next look in 10 min`
otherwise). A herd that moved is found again only when the bot passes within about 80 blocks; marks are not shared
between bots.

## Pens

The rule, as the owner can predict it: **an animal standing inside a fenced area is a farm animal. The bot never kills
farm animals, except in the pen named with `!set chorePen x y z` (or `!breed pen here`) or when the owner types `!food
n pen`, and even then it leaves at least 2 adults of each kind in every pen (`PEN_KEEP`). Babies are never killed. Wild
animals (outside fences) follow `foodLeave`.**

**Detection** (`detectPen`, `PenDetector`): a flood fill on the mob's feet level over the loaded blocks, 4-connected. A
cell is a wall when it holds a fence, a wall, a fence gate (**open or closed**: an open gate is still the owner's pen)
or anything 1.5 high, or a block with a collision box whose cell above has one too (a two-high wall). Everything else is
open: air, plants, water, a single solid block a cow can hop onto. The mob is penned when the fill stays within **12
blocks** of it on both axes and touched at least one fence, wall or gate (a cave pocket or a stone room is not a pen).
An unloaded block makes it unknown (not a pen). The fill visits at most 625 cells; its result is remembered for every
interior cell for 10 s. The pen's id is its interior's lowest cell, so all mobs of a pen agree. So a pen larger than
25 x 25, a pen on a slope whose fence steps up, a pen in a chunk not fully loaded, or a barn of two-high walls without
any fence, wall or gate reads as no pen (its animals count as wild).

**Counting**: the leave rule counts **wild** adults only (penned ones are protected by their own rule); penned adults
are counted per pen and kind. `!food status` and the start reply show both: `cow 2; in pens cow 2 within 48`.

**Gates**: the hunter, the breeder, the milker, the shearer and the egg picker walk into a pen with `closeDoors` and, once
inside, close the pen's open gates within reach (`useBlock want closed`; a walk that ends just inside the gate would
leave it open). After the work in a pen the bot walks out through the nearest gate to 3 blocks past it and closes every
open gate of the pen within 4.5 blocks.

**The pen gate rule** (Track RF29, skills/food/gate.ts; the user's words in docs/food.md "The pen gate"). On the Realm
(check 29) the gate stood open about 1.1 s each way with the animals right behind it, and a sheep or a chicken got out
in 3 of 4 pen runs. Every fence gate a walk opens goes through the navigator's door step (`use`), and the session sets
`Navigator.gateGuard` to a `PenGateGuard`. The step asks the guard when the walk has `closeDoors`, or when
`pen(p)` says the gate is a pen's (a fence gate with a pen, `PenDetector`, on one of its four sides). A pen's gate is
then closed behind by any walk, also a fight's chase (`combat.approach` walks without `closeDoors`; on BDS a `!get
red_wool` that fell back to `kill sheep` left the gate open and 5 animals walked out). For a guarded gate:

- First the hurry (`gateWait`): `GotoOptions.urgent` (set by the flee's legs, the creeper rise, the walk to heal at home
  and a fight's step back and to cover: pve.ts, combat.ts) or `threat(p)` (a hostile within `THREAT_RANGE` 16 of the
  gate, `THREAT_DY` 8 up or down; no reachability is read, a boxed one counts too) goes through a **clear** gate with no
  `arrive`. Track RF64: a **crowded** gate opens at once only for the guard's `danger()`: the bot's health under
  `lowHealth` (the pve's `fleeHealth`) or a creeper with its fuse lit (`fusing`: the mob tracker's `ignited`) within
  `GATE_DANGER_CREEPER` 6 of the body (`goto: the gate (x, y, z) opened at once (health 5.0, under 8), a sheep 0.8
  from it`), looked at every tick of the wait. With a hurry and no danger the walk waits like any (`arrive` too) and the
  wait line says why it stays shut (`goto: waiting at the gate (x, y, z): a sheep 1.0 from it (a zombie 6.3 off: no
  danger to me, the gate stays shut)`). Realm check 60: a chicken and a sheep got out by gates opened at once for a
  zombie 6.3 off and a phantom 6.1 off under RF29's rule. The close behind and the escape check are as for any pass.
- `arrive` once, when the body stands at the gate: a held item in `TEMPT_ITEMS` (`BREED_FOOD` and the other tempt
  items) is swapped for an empty hotbar slot, else one with no such item.
- `crowd` every tick before the click: the pen's animal (`penAnimal`: passive or neutral, not a player, fish, bat or
  villager) nearest the gate's middle within `GATE_CLEAR` 2 blocks on its level, in words (`a sheep 1.2 from it`). An
  animal of the pen is one within the fence's centre lines (`withinFence`): one pressed against the shut gate from
  inside stands in the gate's own cell. The body stands while one is there, `run.started` held so the wait is no
  overrun. After `GATE_WAIT` 100 ticks the goto ends `{ ok: false, reason: 'gate_crowded', note }` and `gaveUp` tells
  the owner (once a gate a minute); with `gateForce` it opens all the same.
- The use's result with the gate already seen open goes on in the same tick (`doorReached`), and `opened` records the
  pen's animals. The close is due on the first node past the gate as before, but it starts as soon as the body's centre
  is `GATE_THROUGH` 0.75 past the gate's middle on that side (`gateThrough`: the shut gate's box is 0.25 thick, the body
  0.6 wide, and the server reads the body a tick behind). It clicks with `look: false`, the body facing away. `closed`
  logs the ticks it was open and, `GATE_CHECK_TICKS` 20 later, says any animal of the pen at the open now outside the
  fence (`pen: a chicken got out by the gate at x y z; not chased`). Nothing chases it.
- `opened` also starts `watch` (with the deps `me` and `close`, the session's): a gate still open `GATE_LEFT_TICKS` 12
  after the walk saw it open, with the body out of the gateway (0.8 from its middle on both axes) for `GATE_LEFT_CLEAR`
  6 ticks and its eye within `GATE_LEFT_REACH` 4.5, is closed by the guard (Track RF30: 40 ticks before; RC30's collect
  walk after a kill ended just past a pen's gate and a chicken walked out in its 42 ticks open; the walk's own close is
  seen about 4 ticks after the body passes `GATE_THROUGH`, so the two never race) (`useBlock want closed, look false`), and the escape check follows. A
  goto cancelled after the open (a fight's `takeOver` of its chase), or a replan that dropped its `a.doors`, closes
  nothing itself. Out of reach for `GATE_LEFT_MAX` 600 ticks, the gate is said once (`pen: the gate at x y z was left
  open (out of reach for 30 s)`).
- Track RF64 (`closeLeft`; Realm check 60: a gate stood open 64 ticks while the guard fought in its gateway, the watch
  waiting for the body to leave it): before the guard's fight starts (pve.ts `GuardProcess.run`, the pve's `gateLeft`
  set by the registry), every gate the guard saw opened and still open (`leftOpen`) within `GATE_LEFT_REACH` + 1 of the
  eye is shut at once; a body in the gateway first steps out of it (`stepTo`, a walk of at most `GATE_STEP_TICKS` 30
  with no digging or placing) to the side its centre is on (outside the pen on the middle). Not in `danger()`: the
  fight or the flight first. None left open: the fight starts in the same tick as before.
- Track RF64 (`across`; Realm check 60: the guard's pickup after a fight walked into a pen for 3 wool, and the mend's
  walk to orbs then left it by the gate as a sheep went out): why a chore's walk from one point to another goes into
  or out of a pen that holds an animal (`penOf`: the pen whose interior holds the point, or the one beside it whose
  fence's centre lines hold it), or from one pen to another. The guard's `collectAfterFight` passes it to the collect
  (`CollectOptions.across`: such an item is given up, `not walked to (<why>): left where it lies`), and the mend
  watcher's `walkBlocked` refuses the orb walk with it. A pen job's own pickups, and the owner's commands, do not pass
  it.

The chores skip a target whose walk ended `gate_crowded` as one with no way (`walkSkips`): the sheep, cow or pair is
left for 30 s, the egg for the pass.

**Past a crowded gate** (Track RF30, skills/food/cross.ts). On the Realm (check 30) a chicken rested against the inside
of a pen's gate by itself; RF29's `leavePen` waited, stepped aside to `penAside` (the interior cell across from the gate:
inside the pen's shelter there, so each plan was cut at 67k to 182k nodes after about 12 s) and opened the gate with
`gateForce` on its last try, and the chicken was out on every exit (3 of 3). From outside the same chicken kept every
pen job out, and each job's end line named a wrong cause. `leavePen(PenCrossDeps, pen, cancelled)`:

1. The crowd at the exit's gate (`gateCrowd`: the pen's animals within `GATE_CLEAR` of its middle) is read before any
   walk; crowded, the body waits `AT_START_TICKS` 40 where it stands and does not walk up to the gate (on BDS the
   body pressed against a chicken at the shut gate left it in the gate's own cell, half outside, with the gate never
   opened). Clear, the walk out goes as before; a walk that still ends `gate_crowded` takes the steps below.
2. The lure (`lure`): a food every kind of the crowd follows (`lureFood`, `BREED_FOOD`) held (`hold`, the puller) at
   a cell of `sideCells` `LURE_FROM_GATE` 4 or more from the gate, chosen by where the animals at the gate (those within
   `GATE_CLEAR` + `LURE_MARGIN` of it) end up (Track RF41, `lurePlaces`, `lureEnd`; see "Measured" below): every one
   within `LURE_REACH` 12 of the cell, and the nearest any of them ends more than `GATE_CLEAR` from the gate's middle,
   from inside `LURE_STOP` 2.5 short of the cell on the line to it, from outside at the pen's interior point nearest the
   cell (the fence holds it there: a cell straight out from the gate leaves the animal at the gate, and on a 5 wide
   pen so does one on the gate's own side). Cells that draw every one past `GATE_CLEAR` + `LURE_MARGIN` come first,
   the soonest first (the walk at 0.25 s a block, the animals' way at 0.35 s a block), then the others, the farthest
   end first. The first the probe reaches; up to `LURE_TICKS` 100 for the crowd to clear past the margin, or past the chosen cell's end
   less 0.25 where that is nearer, the food out of the hand (`stow`: the lure's
   pull undone, `PullUndo`, so neither the seeds stay in slot 8 nor the parked item out), the walk out again with
   `gateWait` `LURE_GATE_WAIT` 20 (RC33: after a lure that cleared the gate the walk stood 3.7 to 5 s at it). A lure not
   tried is logged with its cause (`pen: no lure at the gate x y z: no wheat_seeds to lure chicken`, `no place within 12 of
   the chicken that draws it more than 2 from the gate`, `the <food> could not be put in the hand`); a gate that came clear before it
   (`pen: the gate at x y z came clear before the lure`) needs none.
3. The step over the fence (`stepSpots`, `stepOver`): a fence cell 1.5 high (not a gate, `STEP_FROM_GATE` 2 or more
   from one) with the cells either side on a floor and the fence cell and both cells beside it clear `STEP_HEAD` 3 up
   (Track RF31: the jump from the block takes the head to about 4.05 over the floor, so a block at 3 stops it; RC31's
   step was under a shelter's eave of stairs 3 over the floor and failed 3 times; a block at 4 or higher only shaves the
   arc), no animal of the pen within `STEP_CLEAR` 2
   of the cell the block goes into (none: looked for again every 10 ticks, `STEP_WAIT_TICKS` 200); the walk to that cell, the pillar (`place` at the feet: `stepBlock`, a `STEP_SOFT`
   block, or a `STEP_STONE` one with a pickaxe carried), the jump (`loop.setCommand`: towards the landing cell,
   sprinting, jump held until the body is 0.6 past the fence's middle, `HOP_TICKS` 40 at most), the block dug again
   from the far side (`digBack`, twice at most; left standing it is said). A jump that did not clear the fence walks
   back off the block and digs it. A failed place is followed by the next not yet tried (`STEP_TRIES` 3 at most, one
   `STEP_WAIT_TICKS` wait shared; no block left, a stop or a block left standing end the tries); the end line names
   each cause (`the step over the fence failed at 3 places (place, hop, place)`). The block dug from the far side drops
   there, at the edge of the pickup reach (1.425 to the item's middle, on each level axis) of the body across the
   fence: the body presses against the fence towards it (`pressForDrop`, `PRESS_TICKS` 12), which picks it up when it
   lies in the cell's half by the fence. Track RF63: the drop is told by its entity (`StepDeps.entities`: the new item
   entity of the block's kind within `DROP_CELL` 0.75 of the cell's middle, waited for `DROP_WAIT_TICKS` 6); picked up
   means that entity gone, not one more of the kind carried (on the Realm the step in's drop, lying where the step out
   landed, came in during the press and the step out's own stayed in the pen with a `picked up` line). One not picked
   up is remembered (`noteLitter`, per world, 16 at most) and picked up (`pickLitter`, `PenCrossDeps.pickup`) when
   `leavePen` or `enterPen` ends on that side, and by `leavePen` before it leaves when the bot is inside: a step's drop
   inside the pen from an earlier visit goes out with the job. A drop in the far half of a cell inside the pen cannot
   be reached from outside; it waits for the next visit.
4. The step aside: `sideCells` inside the pen 3 or more from every gate, nearest first, the first the probe reaches
   (`probe`: probePath, `PEN_PROBE_NODES` 4000, `PEN_PROBE_MS` 200, `PEN_PROBE_WAY` 16, no hurting fall), walked with
   `maxWay` 16 and 120 ticks; the crowd waited for once more, the walk out only when it is clear.
5. `need()` (`PEN_NEED_FOOD` 6 with no food carried, `PEN_NEED_HEALTH` 6): `gateForce` with one line; none: the bot
   stays in the pen and says what it tried.

`enterPen(deps, pen, r, cancelled)` is the same from outside: the lure along the fence (`sideCells` 'out'), the walk to
the cell inside the gate with `closeDoors`, else the step over the fence 'in'. The shearer, milker, breeder, egg picker
and hunter call it when an approach ends `gate_crowded`, once a pen a run, and walk again. The shearer, milker and
breeder do it through `GatePast` (pen.ts, Track RF31): the approach; on `gate_crowded` for a target in a pen the
body is not in, `enterPen` once for that pen and the approach again; a pen still shut is remembered for the run and
its next targets are not walked to (RC31: a 5 s wait at the gate for each); for a target in no pen with the body in a
pen, `leavePen` once and the approach again, the miss not counted as "behind the crowded gate" (RC31 counted a wild
sheep outside the pen so). Track RF32: into a pen not entered yet, with a step possible (`canStep`, cross.ts
`canStepOver`: the step's deps and a block carried), the first approach carries `gateWait: 0` (GotoOptions, the
navigator's `gateWait` in place of `GATE_WAIT`): it ends `gate_crowded` at once and the lure and the step come with no
5 s wait (RC32: two waits before a step in); the egg picker the same for its walk in, and an egg lying on a pen's
fence (`rimPen`: in no pen, a pen beside it) is collected with `gateWait: 0` (RC32: a 5 s wait at the gate for it).
Track RF41: `canStepOver(d, pen)` is also true with no block but a food carried that every kind of the pen's animals
at its gates follows (within `GATE_CLEAR` + `LURE_MARGIN` of one; none there: every kind in the pen), and `leavePen`'s
walk out carries `gateWait: 0` on the same rule (on BDS each walk stood 5 s at the gate before the lure).
The shearer's `woolLeft` is counted again at the end (`woolLying` at its place): wool picked up after the bot got in
is not said left; `picked up N wool` counts `*_wool` only. The
deps are wired once (`penCrossDeps`, chat/commands-food.ts) for every pen job. A `!goto` (pve.walk), the walk home
(pve.returnHome) and pve.gotoProcess cross too: their GotoProcess gets `cross` (`PveController.penCross`, set by the
food commands: `crossAfter`, leavePen for the pen the bot stands in, else enterPen for the pen behind the gate), called
once a walk on a `gate_crowded` end, the walk going on when it crossed.

Over the fence: with the bot outside the target's pen, the shearer, milker and breeder approach to `OVER_FENCE_R` /
`MILK_OVER_FENCE_R` / `FEED_OVER_FENCE_R` 2.3 (1.8 otherwise), within the 3-block reach of the eye to an animal by the
fence. A target left behind the crowded gate is counted (`GateMisses`, pen.ts: `crowdedGate` reads the gate from the
walk's note) and said in the end line (`N sheep behind the crowded gate at x y z`); a run whose only shortfall is
that is done (`shearResult`, `eggsResult`; milk's line has no `short of`; breed's reason `behind`). Wool a shearing over
the fence dropped in the pen and did not get is `woolLeft` (`woolLying`, 3 blocks round the sheep).

**Breeding past a crowded gate** (Track RF31): `BreedProcess` has its own outcome (`breedOutcome`, tasks/process/food.ts):
`behind` is done (`none fed this time: ...`; RC31's away note said `job breed failed`), `no_hand` failed. Before any
walk the kind's food is put in the hotbar (`foodInHotbar`, not selected: food in the hand draws the animals to the
gate); a refused pull ends the run `no_hand` with nothing clicked (RC31: the pull failed `bad_destination` and the
bot clicked the sheep with an empty hand), and so does `holdFood` coming back empty at a click. After a pair fed over
the fence (the bot outside their pen) there is no walk to stand clear; any stand-clear walk has `maxWay`
`STAND_CLEAR_WAY` 8 (RC31: 5 s to a cell with no way).

**Orbs behind a crowded gate** (Track RF31): the mend's orb pickup (`walkBlocked`, chat/commands-mend.ts) asks
`PenGateGuard.behindCrowded` first: orbs in a pen the body is not in, every gate of it crowded, are refused with the
gate's words and no walk (RC31: a 5 s wait at the gate).

**The kill's pen rule** (Track RF30): RC30's `!get white_wool` fell back to `!kill sheep 1` (the shear step's pickup
walk ended at the crowded gate) and `KillProcess` killed a pen sheep over the fence (`nearestOfType` had no pen rule).
`PveController.killPen` (set by the food commands: `killPenRule` with `penAround`, the pen of the feet or, for an
animal pressed into a fence or gate cell, the pen beside it whose fence lines hold it) leaves an animal of a pen alone
unless the kill asked for pens (`!kill <type> [n] pen`), and then while its pen holds `PEN_KEEP` adults of the kind or
fewer. The ones left are counted (`KillResult.penned`) and said (`killPenWords`). The finder's `penOf` uses `penAround`
too, and the obtain job's search walk does not count penned animals as found. A shear step whose reply says the sheep
or wool are behind a crowded gate ends the obtain job with that line (no hunt).

**Drops before a new kill** (Track RF30): after each kill the hunter reads the food items within `DROPS_R` 3 of where
the animal died (`dropsAt`). Still lying after the collect, with the bot outside the animal's pen: the walk to them, on
`gate_crowded` `enterPen`, and the collect again. Still lying: the hunt ends `drops_left` with `HuntResult.left`, and
kills nothing more for them (RC30: `!food 1 pen` killed a second sheep for 1 food item). A fight with a penned animal
that ends `unreachable` with the bot outside its pen (the approach's near goal met at the fence, the gate crowded)
takes `enterPen` once a pen and fights the same animal again before the 30 s skip (BDS: 4 sheep out of reach over
the fence, no kill, in one run).

**The hotbar put back** (Track RF30): a pull into a full hotbar parks the least useful hotbar item in the main inventory
(RC30: the breeding's wheat took slot 0 and the owner's cobblestone stayed out). The breeder, shearer and milker note
their pulls (`PullUndo`, breed.ts) and undo them at the end of the run (`HotbarPuller.putBack`: the parked item back
into its slot, the rest of the pulled item to the main inventory; nothing when either slot changed since).

Measured on BDS 1.26 (bds-home, `rf31-pen`, `RF31_MEASURE=1`, 3 rounds, 8 s a try): with wheat seeds held outside the
fence 4.1 to 14.3 from the chicken held at the inside of the gate, it left the gate in 17 of 18 tries (in 0.8 to
6.1 s, most in 2 to 3 s at any distance; the one miss at 7.6); with nothing in the hand it left in 1 of 3. The follow range on BDS
is thus 14 or more, and distance alone does not explain the Realm's misses (10 off from outside twice, 7.6 off from
inside once, where the same place worked three times); the lure was held near (`LURE_BEST` 5) as that never did worse.
Track RF41 measured the reach and where the animals stop (bds-home, `rf41-pen`, `RF41_MEASURE=1`, 2 rounds, 8 s a try,
the animal held at a start and the bot `d` off holding the food): on open ground a chicken (seeds), a sheep and a cow
(wheat) came within 2.5 of the bot from 3, 5, 7, 9, 11 and 13 every time (6 of 6 a kind), in 0.2 to 6.4 s (about
0.35 s a block), and from 16 in 2 of 6 (the chicken never); each stopped 1.8 to 2.5 from the bot. With the animal in a
7 x 7 pen and the bot outside beyond its fence 4, 6 or 8 off, every animal walked to the fence in line with the bot (6
of 6 a kind, 1.0 to 3.7 s). With a stick in the hand none came on open ground (0 of 6) and 2 of 6 drifted to the fence.
So the reach is 12 (`LURE_REACH`), and RC32's lures from outside (0 of 3) held the seeds where the pen's cell nearest
them was the gate's own corner; inside, a place 5 off the gate leaves the animal about 2.5 from it.
On the same server with a wait of 600 ms after each inventory move's answer (standing in for the Realm's round trips),
a pull into a full hotbar with the milk bucket in slot 8 failed `bad_destination` on 7566e669 (the keeper's
cobblestone in slot 8 between the park and the move; the breed then clicked with no wheat) and is whole now.

Measured on BDS 1.26.65 (bds-home, `rf30-pen-cross`, `RF30_MEASURE=1`): a cobblestone inside by the fence with all 10
animals put round it for 30 s let 9 and 7 of them out over the fence (the step's block stands only while the bot is on
it and the dig after the jump); seeds held 5 from the gate moved the resting chicken off it within 0.1 to 0.2 s in 3 of
3 rounds, and none was back after the walk to the gate with the seeds away.

Measured on BDS 1.26.60 (bds-home, `rf29-pen-gate`, every named animal put in the two rows behind the gate before each
run). On 024dc7da the gate stood open 21 to 22 ticks a pass (the bot's block updates), and an animal got out in 5 of
10 runs: chickens, a lamb, a sheep and a cow. With the rule the gate stands open 14 to 16 ticks a pass, and 0 of 10
runs let one out. The crowd kept the gate shut in 7 of the 10 runs: the chores worked over the fence or left the
animal for later, and the walk out of the pen opened it all the same on its last try once. The hunt's chase left the
gate open and the guard closed it after 50 ticks. A body standing in the
open gateway does not hold the animals in: with the gate held open 30 s and the crowd behind it, 3 walked out past the
bot and 6 with no body there.

Measured on BDS 1.26.60 (bds-home, `rf64-pen`, the 6 named animals put in the two rows behind the gate, the bot in the
pen): on a29b2df8 (RF29's hurry rule) `!goto` out with a zombie boxed 6.3 off the gate and the guard's fight with a
husk 4.9 off each opened the crowded gate at once, 16 ticks open (no animal got out in that run; on a Realm a chicken
and a sheep did). With Track RF64 the gate never opened in either: the walk waited 100 ticks with `no danger to me`,
then stayed in the pen (no lure, no block to step over the fence on), and the guard killed the husk over the fence
from inside.

## Breeding

`!breed [type] [n]` is a user process (40; `!stop` ends it, guard / flee / night pre-empt it and it goes on with the
pairs left). With no type: the kind with the most ready adults the bot has food for. Per pair: the nearest ready adult
of the kind within 16 blocks (`BREED_RADIUS`) that has a partner **on the same side of every fence** (both in one pen,
or both outside any pen: `samePenPair`; a pair split by a fence ate the food, made no baby and was locked out for 5
minutes), then that partner nearest to it ("ready": adult, alive, not in love, not fed within the last 5 minutes, the
vanilla breeding cooldown, `BREED_COOLDOWN_MS`). Per animal: walk to 1.8 blocks (`near`, 300 ticks), put the food in
the hand (the selected slot, else a hotbar slot, else pulled from the main inventory by the combat skill's
`HotbarPuller`; with a full inventory it exchanges, docs/dev/pve.md "Weapon pull"), look at the animal (60 % of its
height), send the click ("Feeding"), and wait up to 20 ticks for the item count to drop or the `inlove` flag; up to 3
tries per animal. Then stand clear (inside a pen: walk out and close the gate; else 4 blocks from the pair) and wait up
to 10 s for babies near the pairs. Fed animals are remembered for 5 minutes: never fed again, and the hunt spares them
(and any mob in love).

**The end line** (`breedReply`, the `fed n/m` line; `breedDetails`) adds the food used, by item (carried at the start
minus at the end: `, 2 wheat used`, `, 1 carrot, 1 potato used`) and, when fewer pairs than asked were fed, why
(`shortWhy`): `only N <kind> were ready within 16 blocks` (or `in the pen` for the chore) when fewer than two a pair
were ready at the start, with what the others of the kind there were (`not ready: 1 baby, 2 fed in the last 5
minutes, 1 already in love`, `Breeder.census`); `the other ready <kind> stand on the other side of a fence`; `N <kind>
did not take the food`; `N <kind> walked off or could not be reached`; `out of <food> (2 a pair)`. The other lines
(`no food`, `no two ... ready`, `did not take the food`, `stopped after`) are unchanged. A job paused and resumed counts
the food of all its parts (`mergeBreed` in tasks/process/food.ts adds up `used` with the rest of the result).

| Kind | Food (first preferred) |
|---|---|
| cow, mooshroom, sheep | wheat |
| pig | carrot, potato, beetroot |
| chicken | wheat seeds, beetroot seeds, pumpkin seeds, melon seeds, torchflower seeds, pitcher pod |
| rabbit | dandelion (`yellow_flower` on older data), carrot, golden carrot |

Cows and sheep (wheat) were bred in the tests; the other kinds' foods are vanilla facts.

### The breeding chore

`BreedChore`, auto, `PRIORITY.chore` 30, registered after the food chore. It wants control when `autoBreed` is on,
`chorePen` is set and within 200 blocks, it is day, no user process exists and the food chore is not running, at most
once per **10 minutes** (`BREED_PERIOD_MS`): a kind in the pen has fewer than **8 adults** (`BREED_TARGET`), at least 2
ready ones, and the bot carries 2+ of its food. It walks to the pen (a `near` goal of 3 blocks when farther than 8),
feeds `min(ready / 2, 8 - adults, food / 2)` pairs, and leaves the pen closing the gate. A pen out of view is judged by
its herd mark (its penned counts). The tracker's count of the pen (16 blocks round `chorePen`) counts only once the
pen has been seen ([../world-model.md](../world-model.md) "Seen areas"): in view and its animals still coming, the
chore looks again at its next check; out of view with no herd mark, it walks there to look (it used to say `no animals
in the pen` for a pen whose animals had not reached it, and wait 10 minutes). At the pen it waits up to 5 s for the pen
to be seen; a pass that still cannot see it looks again after 30 s, not 10 minutes. At the pen the chore only feeds that pen's animals; when `chorePen` finds no fenced
pen there (a ground block two below, a pen bigger than 25 x 25, a gap in the fence) it feeds nothing and says `no
fenced pen at chorePen ...`. Every check that finds nothing says why in `!food status` and `!breed status` (`chorePen
... (cow 8 adults (8 wanted))`, `no wheat for the cows`, `the pen is 260 blocks away (more than 200)`).

`!breed pen here` (or `!breed pen x y z`): the feet block inside the pen and the ground block under it both work
(`penNear` tries the given level, one above and one below); it checks there is a fenced pen and sets `chorePen`.

## Shearing and eggs

Track FD2. `!shear` is a user process (`ShearProcess`) around one `ShearJob`; after a pause it runs again on what is
left and sums the counts. The job gets the shears first and only then walks:

1. **The shears**: `bestShears` over the inventory: shears with more than `toolWearLimit` uses left and allowed by the
   survival kit's tool rule, ranked by Unbreaking plus Mending levels, then the least damage. None carried: `supply.ensure`
   takes the best pair from the carried boxes or (at home) the home chests with the same rank; none there and 2 iron
   ingots carried: the crafter makes a pair (the inventory grid). Else the job ends `no_shears` with the reason.
2. **The sheep**: `countSheep` over the entities: sheep, not a baby (`BabyTracker`), not sheared (`SheepTracker`),
   within an area: the bot's radius (16) and, near home, the pens within 24 of home (`penOnly`: a sheep counts there only
   when `PenDetector` puts it in a pen). A sheep whose ground is water or a drop is skipped, as is one a click was
   refused on in the last 30 s. Nearest first.
3. **One sheep**: a `near` goal of 1.8 with `closeDoors` (the navigator closes a gate it opened behind it), then, inside
   a pen, `closePenGates`; the shears to the hotbar (`HotbarPuller`), the look, `interact mouse_over_entity` and the
   click (`feedTransaction`, the same right click as a feed and the milk). The sheared flag comes in 3 to 4 ticks; with
   no flag in 20 ticks the sheep is left for 30 s. Then the wool round it is picked up (`collect` within 4 of the sheep,
   `closeDoors`, 100 ticks) and the pen's gates closed again. At the end `leavePen`.
4. A hostile within 16 that can reach the bot (the chore threat rule): Track RF64, the pass stands for it
   (`ThreatHold.hold` in food/pen.ts: asked every `PEN_THREAT_STEP` 5 ticks, up to `PEN_THREAT_WAIT` 200): gone, the
   pass goes on; the guard's fight pre-empting the process cuts the pass (`cancelled`) and the process runs it again
   after the fight; still there, or past `PEN_THREAT_WAITS` 4 stands in the job (the process keeps one hold over its
   passes), the run ends `hostile` with what it has. A caller with no hold (the obtain job's shear step) ends at once
   as before. `!milk` and `!eggs` do the same (`MilkProcess`, `EggsProcess`). Realm check 60: at night `!eggs` ended
   after 2 eggs, `!shear` after 2 of 14 and 1 of 14, each at the first hostile its pass saw after a guard fight.
5. Track RF64, the count by the world: a sheep whose sheared flag came after the click counts even when the pass was
   cut meanwhile (the flag is waited for; nothing is moved), and `ShearProcess` counts the wool by colour as what came
   into the inventory since the command (`shearWool`: never less than the passes counted). `EggsProcess` sums the
   passes the same way (`final`: the eggs that came in, every egg actor seen once in the job's `seen` map, the time
   since the command); an egg lying at the end that no look saw is `fresh` (`1 left lying, new since I looked`). The
   walk out of a pen (`leavePen`) counts its gates by the world (`gatesShut`: the gates open at its start or shut by
   its close that are shut now, the guard's watch included) and the jobs log `leaveLine`: `shear: left the pen (1
   gate closed)` or `eggs: stayed in the pen (gate_crowded; 0 gates closed)`. Realm check 60: `1 sheep sheared` for 2,
   `none picked up of 1 seen` after 2 eggs, `left the pen (ok, 0 gate(s) closed)` while the watch closed it.

`!get <colour>_wool`: the obtain job's wool leaf is a `shear <ceil(n/2)> <colour>` step when `canShear(colour)` (a
woolly sheep of the colour in the areas and shears carried, stored or 2 iron ingots to craft them), else `kill sheep
n` as before. A shear step that brought none of the colour turns shearing off for that colour for the rest of the job
(`ObtainJob.noShear`), so it hunts next. A coloured wool with no sheep of the colour but its dye carried: white wool
(sheared when it can be) and the dye in the grid (`dyeStep`); a dye is never made for it.

`!eggs` is a user process (`EggsProcess`) around `EggPicker.pick`: the egg items (`egg`, `brown_egg`, `blue_egg`) in
the areas (the bot's radius, 16; the pens within 24 of home), not ones the bot threw (`ThrownItems`), nearest first.
An egg in a pen: walk in with `closeDoors`, `closePenGates`, one pickup over the whole pen (the radius to its corners),
`closePenGates` again; a loose egg: a pickup within 3 of it. Room is `eggRoom`: a stack of the kind under 16 or an
empty slot. Eggs are not mob junk any more (`MOB_JUNK` in skills/container/stash.ts): the stash keeps them like any
item. `EggsChore` (auto, `PRIORITY.chore`): `autoEggs` on, day, no user process, idle, a home set and the bot within
the home area, eggs lying within 24 of home and room for one; after a pass 30 s (`EGG_RETRY_MS`), 10 min when it got
none (`EGG_BACKOFF_MS`).

Measured on BDS 1.26.60 (bds-home, the e2e above, 4 runs): `!shear` with 2 iron ingots and no shears crafted a pair
and sheared the white and the red sheep of a 7 x 7 pen in 12 to 13 s (4.0 to 4.4 s a sheep, the craft and the walk in
counted), 1 to 3 wool a sheep, the sheared flag 3 to 4 ticks after the click; `!get red_wool 1` with a red sheep in the
pen ran one `shear 1 red` step in 9 to 11 s; with red dye and white wool carried and no woolly red sheep it crafted the
wool in 1 s; `!eggs` picked up 5 eggs (4 in a 5 x 5 pen, 1 loose) in 9 to 11 s (1.8 to 2.1 s an egg); the chore took
2 eggs 8 to 9 s after `autoEggs` went on. The gates were shut after every run. In one run of the four a grown sheep
was missing from the pen after `!shear` (not found again; the test now lists every sheep within 40 and where it is).

## Packets

### Shearing

A sheep's colour is the actor data `color` (index 3, a byte: the dye order 0 white, 1 orange, 2 magenta, 3 light blue,
4 yellow, 5 lime, 6 pink, 7 gray, 8 light gray, 9 cyan, 10 purple, 11 blue, 12 brown, 13 green, 14 red, 15 black); a
sheep the server never sent a colour for is white. Sheared is the actor flag `sheared` (bedrock-protocol's
`flags.sheared`), set in `add_entity` and `set_entity_data`, cleared again when the sheep has eaten grass. The vanilla
sheep (BDS `entities`): `minecraft:interact` with shears in the player's hand, not a baby, `has_component
is_dyeable`; it runs `minecraft:on_sheared`, drops the `sheep_shear` loot (1 to 3 wool of its colour) and costs the
shears one use; a cooldown of 2.5 s. The click is the feed's transaction (below) with the shears selected. For tests:
`/event entity <selector> wololo` turns a sheep red, `minecraft:on_sheared` shears it, `minecraft:ageable_grow_up`
grows it, and `/summon sheep x y z 0 0 minecraft:entity_born <name>` gives a lamb.

### Furnace packets

Probe (raw requests with the truth pack reading the block inventory every second) and the e2e runs:

| Step | Packet | Server answer |
|---|---|---|
| open | the chest click (docs/wood.md): `inventory_transaction { transaction_type: 'item_use', transaction_data: { action_type: 'click_block', block_position: furnace, face, hotbar_slot, held_item, player_pos: eye, click_pos: face centre, block_runtime_id: the furnace's } }` | `container_set_data` window 2 properties 2 and 3 = 0, `container_open { window_id: 2, window_type: 'furnace'` (smoker: `'smoker'`)`, coordinates, runtime_entity_id: -1 }`, `inventory_content { window_id: 2, input: 3 items }` (also inventory, armor, ui, offhand, then window 2 again) |
| input | `item_stack_request { requests: [{ request_id, actions: [{ type_id: 'place', legacy_type_id: 1, count: 4, source: { slot_type: { container_id: 'hotbar' }, slot: 0, stack_id: 5 }, destination: { slot_type: { container_id: 'furnace_ingredient' }, slot: 0, stack_id: 0 } }], custom_names: [], cause: 'chat_public' }] }`; smoker: `container_id: 'smoker_ingredient'`; blast furnace: `'blast_furnace_ingredient'` (window_type `'blast_furnace'`, Track SB1) | `inventory_slot { window_id: 2, slot: 0, beef x4 (same stack id) }`, `item_stack_response ok` with containers `hotbar` slot 0 count 0 and `furnace_ingredient` slot 0 count 4 |
| fuel | the same with `destination: { container_id: 'furnace_fuel', slot: 1 }` (smoker too) | `inventory_slot` slot 1, response ok (hotbar count 1 left, `furnace_fuel` count 1 with a new stack id); the coal is taken at once (`inventory_slot` slot 1 empty), the block turns `lit_furnace` / `lit_smoker`, `container_set_data` property 2 = 1600 (smoker 800), property 1 counting down every tick |
| cooking | (none) | every 200 ticks (smoker 100): `inventory_slot` slot 2 (output +1) and slot 0 (input -1) |
| output | `{ type_id: 'take', legacy_type_id: 0, count: 4, source: { container_id: 'furnace_output', slot: 2, stack_id }, destination: { container_id: 'hotbar', slot: 0, stack_id: 0 } }` (smoker too) | `inventory_slot` slot 2 empty, response ok (`furnace_output` count 0, `hotbar` slot 0 count 4 with the output's stack id) |
| close | `container_close { window_id: 2, window_type: 'furnace', server: false }` | `container_close { window_id: 2, window_type: 'none', server: false }` |

A refusal names no slot: `item_stack_response { status: 50, request_id }` (a destination whose stack id is not the
server's), no containers.

So: **window slots 0 input, 1 fuel, 2 output; slot types `furnace_ingredient` (smoker `smoker_ingredient`),
`furnace_fuel`, `furnace_output`** (ContainerSlotType 25 / 46, 24, 26). The window id is the next free container id (2
for the first). Main-inventory slots (9..35) work as sources and destinations while the furnace window is open. The
response's `hotbar` / `inventory` part is applied by world/containers.ts; the cooker predicts the destination slot first
so that part lands on a known slot, and records the hotbar wire item (`Hotbar.noteRaw`) so later clicks echo the right
held item.

### The baby flag

`add_entity.metadata` / `set_entity_data.metadata` entry `{ key: 'flags', value: { ..., baby: true } }` (bedrock-protocol
decodes the actor flags into named booleans). Verified in the e2e run: a cow summoned with `minecraft:entity_born` was
the only one of five the tracker marked as a baby. A Script API `spawnEntity('minecraft:cow')` is a baby about 1 time in
20 (the cow's `entity_spawned` event), so the e2e summons its adults with `summon cow x y z 0 0
minecraft:ageable_grow_up`.

### Feeding

Verified by the food-breed e2e, 6 of 6 feeds taken:

| Step | Packet | Server answer |
|---|---|---|
| hover | `interact { action_id: 'mouse_over_entity', target_entity_id, has_position: true, position: aim point }` | none needed (sent like the client does) |
| click | `inventory_transaction { transaction: { legacy: { legacy_request_id: 0 }, transaction_type: 'item_use_on_entity', actions: [], transaction_data: { entity_runtime_id, action_type: 'interact', hotbar_slot: selected, hand: 'main_hand', held_item: the wheat as the server sent it, player_pos: eye, click_pos: aim point - mob position } } }`, the food selected and the view on the mob, eye within 3 blocks | the wheat count drops by 1 (`inventory_slot`) and `set_entity_data` carries `flags.inlove: true` within 2 to 3 ticks; the two parents walk together and `add_entity` of a cow with `flags.baby: true` follows **3.1 to 3.4 s** after the second feed |

So the right click on a mob is the attack packet with `action_type: 'interact'`. bedrock-protocol decodes the
love-mode actor flag as `inlove` (`BabyTracker.inLove`). The new count and the flag come within one tick of each
other, in either order, and a feed counts at whichever the bot reads first: in 104 feeds on bds-food (the food-breed
e2e's `BREED_REPEAT` case) every cow got the flag, 62 times 14 to 46 ms before the count, 42 times 0 to 32 ms after.
So `fed cow #N (... in love false)` in the log is the flag one packet behind, not a feed without effect (decision 0127
addendum "the breed job's short runs had a calf in the pen"). The milk click is the same transaction with an empty
bucket.

## Tests

```sh
pnpm --filter bot exec vitest run --project unit food                     # food.test.ts and food-v2.test.ts (fakes)
pnpm --filter bot exec vitest run --project unit cook-race                # a furnace whose server state runs ahead of the model
node scripts/bds.mjs --profile food up && node scripts/bds.mjs --profile food pack
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e food- --silent=false   # ~5 min (gather 3, herds 2, breed 3)
```

| File | What |
|---|---|
| `bot/test/unit/skills/food.test.ts` | the hunt, the leave rule, the cooker, the fuel table and the second fuelling (19 tests when written) |
| `bot/test/unit/skills/food-v2.test.ts` | herds, pens, breeding (20 tests when written) |
| `bot/test/unit/skills/cook-race.test.ts` | "Fuel before the input" |
| `bot/test/unit/food-safety.test.ts` | the hunt window, the food stock, rotten flesh |
| `bot/test/e2e/food-gather.test.ts`, `food-truth.ts` | `!food`, `!cook`, the chore on bds-food |
| `bot/test/e2e/food-herds.test.ts`, `food-breed.test.ts` | herd marks, pens, breeding on bds-food; `BREED_REPEAT=N` (off by default; `BREED_KIND`, `BREED_PAIRS`, `BREED_SPAWN`, `BREED_OUT`): the benchmark's breed job N times, one row a run (the herd before and after, every feed, the love flags, the food used) |
| `bot/test/e2e/gaunt-food.test.ts` | food through a long job (bds-gaunt) |
| `bot/test/e2e/early-round2.test.ts` | the cook's fuel and the batch's time (`mix`, `short`) |
| `bot/test/unit/rf62.test.ts` | the cook as a smelt (its own cooker set down and picked up, one standing used, no fuel no cooker, no spot no old ring rule, the food job's route near and away), the foreign bound, the fuel keep, the fish stands by walk |
| `bot/test/e2e/rf62-home-cook-fish.test.ts` | on bds-home: no walk home from 400 out, the cook by a planks house, the fish stand walled in (`RF62_ONLY=far,cook,fish`) |
| `bot/test/unit/rf64.test.ts` | the gate's `danger`, `closeLeft`, `across` (the collect and the guard's fight), the pen jobs' hold and counts, the quarry's shovel and stairs, the cook's estimate, the fish stand search |
| `bot/test/e2e/rf64-pen.test.ts` | on bds-home: the bot in a pen with its animals at the gate and a hostile near (a boxed zombie for `!goto` out, a husk for the guard): the gate never opened for the hostile, none out |

Env: `FOOD_BDS_HOST` (127.0.0.1), `FOOD_BDS_PORT` (19190), `FOOD_BDS_CONTAINER` (`bds-food`), `FOOD_VERBOSE=1` (bot
logs); version and transport from `bot/test/e2e/env.ts`. Every run works in its own random 256-block cell from x, z =
20480, uses random truth request ids and a run tag, and at the end removes every entity within 80 blocks of home and
resets the 71 x 71 area (pen and furnace included).

### Truth commands (`packs/truth/src/food.ts`)

| Command | Reply |
|---|---|
| `furnace x y z` | `{ x, y, z, typeId, lit, size, slots: [{slot, typeId, amount} \| null] }` (furnace, smoker, blast furnace) |
| `setfurnace x y z slot typeId\|air [n]` | the same after setting one slot |
| `herd x y z r [tag]` | `{ mobs: [{ entityId, typeId, baby, location, tags }] }`: food mobs within r (`baby` from the `minecraft:is_baby` component) |
| `pen x y z w d` | `{ from, to, gate }`: oak fence on the rim of the w x d box at feet level, air inside, a closed fence gate in the middle of the north side |
