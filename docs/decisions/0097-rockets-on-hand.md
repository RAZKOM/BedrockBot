# 0097: Rockets on hand (Track R9)

Date: 2026-11-17. Status: accepted. `fireworksKeep` 64 by default; the background craft (`autoRockets`) ships off.
Details and numbers: [../flight.md](../flight.md) "Rockets on hand (Track R9)".

## Context

The bot flies on firework rockets. It refills the hotbar from a carried fireworks box (`fireworksMin`) and takes rockets
out of other carried boxes before a takeoff, but it never made rockets: once the box ran dry every trip was walked. The
materials are cheap and often in storage. On the live world every rocket is a crafted one (flight duration 1), and
the flight already reads a rocket's duration from its NBT.

The bot's recipes are the server's (`crafting_data`). BDS 1.26.60.6 sends for the firework rocket one recipe without a
firework star, `paper_sulphur_recipeId`: shapeless, 1 paper and 1 gunpowder for 3 rockets (it fits the inventory's
2 x 2 grid), its output's NBT `Fireworks {Explosions: [], Flight: 1}`; and paper as 3 sugar cane in a row (3 x 1, a
crafting table). Durations 2 and 3 are only in the multi recipes, which the recipe index does not keep.

## Decision

1. **A target count, `fireworksKeep` (default 64, 0 to 640).** Rockets count once in every carried place: loose, the
   fireworks box, the other carried boxes. `fireworksMin` stays the hotbar's refill line; the refill is the flight's own.
2. **The stock rule (`planRockets`, skills/fly/rockets.ts), the cheapest source first:** rockets out of the home chests
   (at home only), then crafts: gunpowder and paper loose, out of the carried boxes, out of the home chests (at home),
   each through the Supply layer (ADR 0052). Paper from sugar cane only when there is not enough paper and a crafting
   table is carried or near (the crafter places a carried one and picks it up, or uses one standing near).
3. **Gunpowder is never farmed.** With none, nothing is crafted, and `!rockets`, `!rockets status` and `!status` say what
   is missing.
4. **Duration 1.** The one plain recipe the server has; measured against the script API's plain rockets on the same
   400-block flight (flat400, 3 a side, `flyKitBurn` off): 2 rockets a flight against 1, 1 and 2, 499 to 515 ticks against
   441, 441 and 620, all landed within 0.7 with no damage. No measured reason for a longer burn.
5. **The crafter writes the output's NBT.** The recipe output's wire extra data is kept (`RecipeOutput.extra`, `flight`)
   and written onto the slot a craft fills, so the model knows a crafted rocket's duration and a use echoes the item
   whole; a crafted stack never merges onto a stack of another duration (`destinationSlot`).
6. **Crafted rockets go into the fireworks box** when one is carried (`Supply.putInto`, the box rules as they are); with
   none they stay loose. The trip readiness leaves them loose for the flight.
7. **Where it runs.** `!rockets [n] | status` (a user process); the rockets chore (auto, chore priority, `autoRockets`,
   default off): by day, idle, within 16 of home, no hostile within 16, under the target with a step to take; 30 s after
   a pass that gained rockets, 10 minutes after one that did not; it walks home after. The trip readiness gains a
   `rockets` phase: before a long trip that may fly (`autoFly`, an elytra above its worn limit, farther than `flyMin`)
   with fewer rockets than the flight's need (twice the energy model's estimate, never under `fireworksMin`, at most
   `fireworksKeep`) and the materials for a craft carried, it crafts from what is carried. It never walks to storage.
8. **The unloader keeps one craft round** (keep reason `rocket_reserve`): ceil(`fireworksKeep` / 3) paper and gunpowder
   and the sugar cane for the paper of that round not carried; the rockets stay as the flight kit, the rest is stored.
9. **Shown.** `!status` has `rockets N/K (...)`; the web panel's vitals a `rockets` row.

## Consequences

- An idle bot at home with `autoRockets` on keeps its box full from the home chests' paper and gunpowder; a bot away
  from home crafts from what it carries before a long flight.
- `fireworksKeep` is on by default, so `!unload` and the room chore now keep up to 22 paper and 22 gunpowder (and sugar
  cane for the paper missing) that they stored before; 0 turns that off. Nothing that moves the body runs by default:
  the chore is off, `!rockets` runs only when asked, and the readiness step crafts in place from what is carried.
- The trip readiness's stock steps are a list (`PveController.addTripStock`): the milk and the rockets each add one,
  and each is asked with the trip's goal.
- `!status` carries one more part (`rockets 40/64`, the reason short); the web page grew by 1 467 bytes (the two setting
  rows and the vitals row), the page budget is 141 500.
- Proven on the test servers only (bds-home, bds-fly3): the chore, the paper from sugar cane at a table standing near,
  the refusal with no gunpowder, and a flight on crafted rockets. Not proven: a crafting table placed from the
  inventory for the paper, the readiness's craft before a real trip, rockets in other carried boxes counted and taken,
  anything on the Realm.
- Not covered: farming gunpowder or sugar cane, rockets of duration 2 or 3, buying rockets, a craft mid-flight.

## Addendum: Track REL2 (2026-11-21), shown only with something to say

A newcomer's `!status` and panel card carried `rockets 0/64 (no gunpowder; ...)` / `0 of 64 (0 loose), 0 gunpowder,
0 paper` with no elytra and `autoRockets` off: a goal they never set, from `fireworksKeep`'s default of 64.

10. **Shown** (replaces decision 9's condition): the `!status` part and the panel's `rockets` row appear while rockets
    are carried (loose or boxed), or with `fireworksKeep` over 0 while an elytra that may fly is at hand (the trip
    readiness's `canFly`) or `autoRockets` is on (`RocketsController.shown`). `!rockets status` says everything as
    before. The panel hides the row (and its label) instead of showing `-`; the `elytra` row likewise when no elytra is
    carried, boxed or at home (its `!status` part was already absent then).

## Measured

The rules are in [../dev/flight-kit.md](../dev/flight-kit.md) "Rockets on hand".

On bds-home (`test/e2e/home-rockets.test.ts`, BDS 1.26.60.6, 3 runs, 3 of 3 each):

| case | set-up | result |
|---|---|---|
| the chore | 20 paper and 20 gunpowder in the home chest, a fireworks box of 4 carried, `autoRockets` on | both taken out of the chest, 60 rockets crafted in one batch in the inventory's grid (0.4 s, 2 requests) and put into the box: 64 in the box, none loose, the chest empty; 7.0 to 8.6 s from the setting to `rockets chore: done` |
| from sugar cane | 6 sugar cane and 2 gunpowder in the home chest, a crafting table near, no paper | `!rockets 6`: 3 cane and 2 gunpowder taken, 3 paper made at the table, 6 rockets crafted, the model's stack flight duration 1; 1 paper left, 3 cane left in the chest; 3.2 s |
| no gunpowder | 30 paper in the home chest | `!rockets` at once: `rockets: 0 of 64 carried; 64 short: no gunpowder (carried, in the boxes or at home)`; `!status` has `rockets 0/64 (no gunpowder)`; no process started |

The crafted kit flown (bds-fly3, `fly-open` flat400, `FLY_ROCKETS=crafted`, the kit crafted by `!craft` and flown
without the harness's earlier "use once on the ground"): the model read flight duration 1 with the NBT on the wire item
straight after the craft, the first rocket fired at tick 10 in 3 of 3 flights (no `fired nothing`), all 3 landed within
0.11 of their cell with no damage (1 or 2 rockets, 380 to 651 ticks). Again on the final code: 3 of 3 landed 0.02 to
0.07 off their cell, no damage, 1, 2 and 1 rockets, 385 to 634 ticks, no `fired nothing`.

## Addendum: Track FR1 (2026-12-09), long trips with no box

Measured on a flat test server with crafted rockets and no fireworks box (rules and numbers:
[../dev/flight-kit.md](../dev/flight-kit.md) "Long trips with no box"): `!fly` took off on whatever it had and came
down out of rockets far from its goal, even with the paper and gunpowder for 60 more carried; a trip whose flight
came down out of rockets ended there; a body out of rockets before a solid was told as `a roof; walk outside first`;
a trip whose need was over `fireworksKeep` was readied to `fireworksKeep` and walked.

11. **Crafted for the trip.** The trip readiness crafts what is carried up to the flight's need when that is over
    `fireworksKeep`; `!fly` under its need crafts first (once a command); a trip whose flight came down out of rockets
    crafts where it stands and goes on, flying again when the rockets cover the rest, or walks saying what would help.
    Only what is carried; never in the air, never a walk to storage.
12. **The need is unchanged** (twice the plain model). The price said from 1 000 blocks uses the burn at hand
    (crafted rockets: about half the plain climb's rockets), so it says what the flight will likely burn while the go /
    no-go keeps its margin for real ground.
13. Flying part of a trip the elytra does not cover, and a need priced with the crafted burn, are the owner's to decide;
    both ship off (not built).

## Addendum: Track FR2 (2026-12-09), `!fly`'s own rule under a roof, the decision after the readiness

Context: on the Realm (round 7) a `!fly` from under a roof with 4 rockets, under the automatic need, walked 238 blocks
saying only that it walked to a takeoff site: the roofed `!fly` was handed to the automatic flight, which refused on the
need in the log. A `!goto` said `not flying: no firework rockets` and its readiness crafted 66 half a second later. A
`!fly home` to a home on a block 0.75 high ended `unreachable` 4.7 blocks from it (the goal was the cell over the block).
Rules and lines: [../dev/flight-kit.md](../dev/flight-kit.md) "Long trips with no box", [../dev/flight.md](../dev/flight.md)
"The goal's cell".

14. **`!fly` keeps its own rule on every path.** Under a roof it asks the automatic flight's decision with `own`: any
    rocket at hand (the elytra's rules unchanged), carried through the takeoff site, the walk out, the re-checks on the
    way and the retry after a short landing; a refusal is said, and a flight under its need says
    `fly: 4 rockets at hand, under the 26 I want for this flight: if they run out I come down and walk the rest`.
15. **The readiness's rockets before the decision.** A trip that would craft its rockets from what it carries crafts
    them before the flight is decided when nothing else holds the body; else its walk's reason names the craft.
16. **The rockets at hand are said once.** Under the need the price leaves them out (`about 15 rockets and 80 of the
    elytra's uses`); the warning says them. The low-fireworks line with no box carried says `no fireworks box` and
    names `firework_rocket`.
17. **A goal read from a body's feet is the cell it stands in** (floored, not rounded): a body on a slab or a 0.75
    block stands inside that block's cell.

Measured: unit `test/unit/skills/fly-fr2.test.ts` and `fly.test.ts` "Track FR2": 14 of 15 new cases fail on the base
source (the one that passes is the control: a walk cut for another reason is walked again). e2e on a flat test server
(`fly-home-partial`, a stone roof 3 over the floor and 9 each way round home, `!fly home` from 150 blocks): before,
home on an enchanting table and on a bottom slab both ended `fly: landed, but the walk to home failed (unreachable)`
11.2 and 7.8 blocks from home; after, both `walked to home`, 0.33 and 0.02 from its centre at its height, in 18.3 and
17.1 s. A `!fly` 300 blocks from under the roof on 3 rockets (want 6) walked 10 blocks to a takeoff site, said the
warning and was gliding after 5.1 s.

## Addendum: Track FR3 (2026-12-09), rockets said once a trip

The Realm's round 8: a `!fly` on 4 rockets said `fireworks low: 4 rockets left ...` beside the warning `fly: 4 rockets
at hand, under the 6 I want ...`, and `fireworks low: 0 rockets left` at the landing out of rockets before the walk's own
line: three rocket lines a trip. And 24 rockets crafted before a roofed `!fly` were never said (the price names crafted
ones only from 1 000 blocks). Now `SupplyWatch.check` takes `rocketsSaid`: a count another line of the trip says (the
warning of a `!fly` under its need, the walk after a landing out of rockets) is taken as said, so that count is not said
again. A roofed `!fly` that crafted its rockets first says them in its first line (`...: walking to a takeoff site for
<goal> (crafted 24 rockets from the paper and gunpowder I carry)`). Unit `fly-fr3.test.ts` (W4) and `fly.test.ts` "the
lines of a trip that flies"; they fail on the base source.

## Addendum: Track FR4 (2026-12-09), out of rockets wherever it came down; the rockets said at one level

The Realm's round 9: a `!fly` of 4 031 blocks on 3 rockets came down out of rockets on a ledge under an eave the
flight's model did not hold, 3 363 blocks short, and said `fly: missed <goal> ...`; the 3 363-block walk after it was
not said. Nothing in the flight had ended it (the cruise's own out-of-rockets landing and the path check's both look at
what the model holds), so it was a plain touchdown off the landing: `landed_off`.

18. **A flight that ran out of rockets ends `no_rockets` wherever it came down.** It fired rockets, has none at hand,
    stands more than `APPROACH_DISTANCE` (56) from its landing, and nothing else ended it: the end is `no_rockets`
    (brain.ts `ranOut`), so the trip says `landed (out of rockets) ...` and the walk or the craft for the rest
    (`outOfRockets`, `!fly`'s own branch). A flight that started with none (a glide down) and a miss inside the
    approach's reach stay as they were.
19. **The rockets are said once a trip, at one level.** The warning of a flight under its need is said at the level of
    the flight's own line (a roofed `!fly`'s was verbose, the open one's normal), and the flight it warned for says no
    `fireworks low` at its landing (`FlyProcess.rocketsSaid`).

Measured: unit `fly-fr4.test.ts` (F3: a glide out of rockets over ground the flight does not see, 1 and 2 rockets over
1 500 blocks: `landed_off` before, `no_rockets` now; controls: 64 rockets lands on the goal, the plain out-of-rockets
landing stays `no_rockets`) and `fly.test.ts` "Track FR4" (W3). The glide's landing was looked at, not changed: offline
(a ridge, steps of 10, a plateau 30 high) the glide out of rockets lands before the rise with no impact, and on ground
it does not see it sets down at about -0.15 blocks a tick (the Realm's touchdown: -0.19, no damage).

## Addendum: Track FR5 (2026-12-09), part of a trip the elytra does not cover

Point 13 left two things to the owner; the brief of Track FR5 decided one: a trip past the elytra's range is flown as
far as the elytra safely covers and walked the rest. Before, it was refused and walked whole (decision 0107, point 4),
so an elytra with 150 uses walked all of a 3 000-block trip of which it covers more than half. Rules and lines:
[../dev/flight-kit.md](../dev/flight-kit.md) "Part of a trip the elytra does not cover".

20. **The part** (`wear.ts tripPart`): the longest flight the uses over the worn limit cover by the takeoff's first ask,
    counted with a hold over the stop. Under `flyMin` there is none: the trip is refused and walked as before.
21. **The stop** is the point that far along the straight way, decided as any automatic flight is (`commands-fly.ts
    coverShort`, `autoFlyFrom` with `part`): the takeoff or a takeoff site, a landing on confirmed dry ground round it,
    the elytra asked again with the landing and the cruise known (refused there: the part a fifth shorter, four times
    at most), and the preparation's ask with the elytra on the back. So no part is a flight that could end in the air
    with the elytra broken: it is a whole trip the rules of decision 0107 allow.
22. **One line says the split**: `flying 1714 of the 3000 blocks to rc2 and walking the rest (1286 blocks; the elytra
    has 150 uses left, 30 kept for the landing: enough for about 1714; ...)`. The rest is the trip's walk, re-checked on
    the way (it flies again where the elytra still covers a part worth a flight). `!fly` goes the same way (its own
    rocket rule; a player is not flown to in part), also when its preparation's ask is the one that falls short.
23. **The trip home after a respawn** flies no part that leaves more than `walkMax` on foot (decision 0168: flown or not
    made).
24. **The hook for a mend first**: `coverShort` is the one place a trip the elytra does not cover chooses what to do
    instead; a mend-then-fly choice (Track XP1) goes there, before the part is planned. (Used since Track XP2: decision
    0110, its Track XP2 addendum: the part, mending first and the walk, the fastest wins.)

## Addendum: Track FR7 (2026-12-09), the rest of a part walked; the price not low

Seen on the Realm: a `!fly` part landed on its stop and never walked the rest. With `flyCave` on and the goal's
ground not loaded, the rest went to the corridor, whose one leg was a 1 265-block cruise the elytra refused on each of
its five plans; `fly: done` was said at the landing. The part priced 72 of the elytra's uses for 1 716 blocks and used
80. Rules: [../dev/flight-kit.md](../dev/flight-kit.md) "Part of a trip the elytra does not cover" (point 5) and "Long
trips with no box"; [../dev/flight-routes.md](../dev/flight-routes.md) (the corridor's stretches).

25. **The rest is walked.** The rest of a trip the elytra does not cover from where the body stands is the trip's walk
    (re-checked on the way, point 22), for `!fly` as for `!goto`: never a corridor.
26. **A corridor never flies what the elytra refuses.** A sky stretch asks the elytra's cover before its takeoff; a
    cruise refused by it (there or by the flight's own ask) is walked to its cell, and a walk that gets nowhere ends the
    trip at the next plan that draws the same leg, not five plans later.
27. **The part's landing is a step of the trip**: no end line while it walks on; a stop in the walk names the walk.
28. **The uses said are not low**: the flight's seconds with 15 % (`priceUses`), the measured flights 2 under to 5
    over on the Realm. The takeoff's ask is unchanged and over every measured flight, so the part is the same.

## Addendum: Track FR8 (2026-12-09), the part keeps its way down; no hops

On the Realm a 636-block part planned with a flat 30 uses kept came down worn 227 blocks short of its stop: 203 over
the ground there the brain's worn limit asked 68 (its lowest ground a cave floor read from a column whose higher
subchunks were never received). The walk after another part re-checked and flew hops of 183, 60, 60 and 94 blocks; one
came down 1 block from its start and was flown again from there. Rules: [../dev/flight-kit.md](../dev/flight-kit.md)
"Part of a trip the elytra does not cover" (points 1, 4, 5 and 6).

29. **The part keeps its way down.** The uses a part may spend are those over the worn limit less what the brain's limit
    asks as it comes in to the stop: the way down from the planned cruise over the lowest ground within 32 blocks of the
    stop, with that ground's relief (the brain's own reading). A stop that asks more than the uses over the limit is
    no part.
30. **A partly received column is no ground.** A live column with subchunks not received above its highest solid is
    the cache's top, or unknown, never the deepest solid received.
31. **A part is worth a flight**: 200 blocks or more and 30 s saved on walking it, the takeoff and landing counted.
    A part that comes down off its stop is not flown again from there.
32. **A part's end for wear is a step**: the worn landing or the cover refusal of a leg is no job's failure.
33. **The part is said once**: a takeoff from a site says `part of` the trip; the flight's own line names the blocks.
34. **A near rest is the navigator's walk**: no corridor plan for a rest within `CORRIDOR_MIN` (96) blocks.

Measured: unit skills/fly-fr8.test.ts (fails on the base source); the e2e in the track's commit.
