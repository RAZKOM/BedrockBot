# 0107: A flight never outlasts its elytra (Track F20)

Date: 2026-11-19. Status: accepted; no setting (see decision 9). Builds on [0042](0042-elytra-flight.md) (the kit rule:
the worn limit, the landing at once when the uses reach it; the cruise's rocket economy), [0055](0055-terrain-safe-cruise.md)
(the high cruise, the dive descent), [0049](0049-long-falls-and-clutch.md) (the fall guard's water bucket clutch) and
[0083](0083-open-air-kit-burn.md) (a burning rocket capped at a height: `capPitch`). A new record rather than an
addendum to 0042: the kit rule there is one fixed number, and what replaces it is a rule over the trip, the height and
the server's own count. Details and numbers: [../flight.md](../flight.md) "A flight never outlasts its elytra (Track F20)".

## Context

An elytra loses a use for every second of gliding. At one use left the server ends the glide in the air and starts no
other, whatever the client asks.

On the Realm (2026-11-18) four trips in 14 minutes took the live bot's elytra from 323 uses to 58. The owner then sent
it to a goal 141 km away. The takeoff was allowed (the worn limit is 30). The flight climbed to y 741 for a cruise of
512, took its worn landing at 30 uses about 600 over the ground, flew the forced landing's descent circle and, 27 s
later and still 460 over the ground, lost the glide: 13 glide requests refused, a fall, a death. Two days later an
ordinary trip of 2 252 blocks was started at 100 uses (it needs about 110), held over a goal whose ground had not
loaded, took the worn landing and lost the glide some 57 over the ground; it took no damage by luck.

Measured before anything was changed (bds-fly, BDS 1.26.60.6, and the glide formula):

- **The bot did not know its elytra's uses.** The server does not send the armour slot again when a worn piece takes a
  use: it sends `player_armor_damage` with the piece's new damage value, once a use, and the bot did not read that
  packet. After 58 s of flight its count was 53 uses behind; on the Realm it read 232 where the elytra had 204.
- **The fixed limit does not cover the way down.** The forced landing comes down on a circle that loses 3.8 blocks of
  height a use. From the limit's 30 uses, less the 1 the elytra cannot spend, that is about 110 blocks. A long trip
  cruises 150 to 250 over the ground. Offline, a landing begun at the limit 150 or more over the ground lost the glide
  every time.
- **The takeoff asked nothing about the trip.** Any elytra over the limit took off for any distance.
- **The cruise had no ceiling.** Its rocket economy buys height whenever the body is under the glide line to its goal.
  The glide line of a goal 141 km away is some 14 000 blocks up, so the economy bought a whole rocket at the climb
  pitch each time a burn ended: nine in 12 s on the Realm. This is none of the three causes of overshoot 0083 named;
  it is nearest its third (a whole rocket whenever the glide ahead is long), with no end to it.
- **A dive loses 56 blocks a use** (the look 75 down), fifteen times the circle, and is pulled out in 20 blocks.

## Decisions

1. **The server's count is read.** `player_armor_damage` sets the worn piece's damage in the inventory model
   (`world/inventory.ts handleArmorDamage`): every worn piece, not only the elytra, since the fault is the model's.
   The slot is half the byte the entry carries, as measured with four pieces at four damage values; an odd byte is left
   alone. This and not a count kept by the flight alone: the takeoff's decision, the status line and the supply line
   read the same model, and armour hit in a fight was stale in it too.
2. **The brain keeps its own count where the server's word is late** (`wear.ts UsesCount`): the count it is told, less
   a use for every 20 gliding ticks since that count last changed. With the packet read it is at most a use ahead of
   the server; with no word at all it is the takeoff's count less the flight's seconds; with Unbreaking it is at most
   the gap between two of the server's uses on the safe side. This and not trust in the packet alone: a lost packet
   or a server that sends less must cost a few uses of margin, not a fall.
3. **The takeoff asks whether the elytra covers the trip** (`wear.ts tripCover`): the trip's seconds as the bot
   already estimates them (`flightSeconds`), 15 % longer, a go-around, a hold where the goal's ground is not loaded,
   the part of a climb over 120 blocks, at 1.2 uses a second, and 4; against the uses left over the worn limit. Asked
   where the trip is decided (`!goto`, `!come`, the trip home, `!fly`), again when the flight is prepared, and once more
   with the elytra on the back, where the count is the server's.
4. **A trip the elytra does not cover is not flown: the bot walks, and says why.** Refused, not flown in part. A flight
   ended by the worn landing comes down on ground nobody chose, under terrain that was not loaded when the trip was
   decided, and the walk from there is the walk from the start less that part. The flights that have killed this bot
   ended on such landings. A goal no elytra covers (more than about 7 200 blocks to a held goal) gets a line that says
   so. A trip the elytra covers is decided and flown as before.
5. **The way down is always covered** (`wear.ts wornLimitAt`, `brain.ts wornAt`): the worn landing begins when the uses
   left are at or under the fixed limit plus whatever the descent from the height the body will reach needs beyond the
   20 uses that limit has always kept for the landing, with 5 of margin. The height is measured to the lowest column
   within 32 blocks; a rocket's rise still to come counts. No rocket is fired for height the uses left would not cover
   the way down from: the worn landing begins instead. A landing forced for another reason (`!land`, the health) goes
   on by the dive once its circle is no longer covered.
6. **The worn descent from 64 or more over the ground is a dive** (`brain.ts flyWornDive`): the look 75 down with the
   yaw turning 6 degrees a tick, so that the body comes down on a helix a few blocks wide over ground the model knows,
   then the look 30 up from 44 over the highest column within 32 blocks, still turning. The pull leaves the body
   level at about 1 block a tick some 24 over that ground, and the forced landing takes it from there. This and not
   the planned dive of 0055: that one needs a landing known 48 to 72 blocks ahead and gives up for the circle when it
   has none, and a worn elytra has no uses for the circle.
7. **The cruise is flown no higher than 64 over the higher of its cruise height and the high cruise's (y 328)**
   (`brain.ts CRUISE_OVER`): the economy buys nothing while the body is less than a whole rocket's height under that,
   and a burning rocket is flown no higher. Over the build limit nothing is cleared by height; a glide held at a ceiling
   costs the rockets a climb to the glide line would (a rocket buys 31 blocks of height or 310 of glide either way).
   The highest flight on record before the track was 39 under the bound.
8. **A glide lost in the air on an elytra at its last use ends the flight** (`controller.ts`, `glide_lost`): nothing
   asks for the glide again. Each request was predicted for ten ticks and taken back (the local body up to 37 blocks
   from the server's), and the fall guard of 0049 arms only when nothing asks for the glide. With a water bucket in
   the hotbar the guard then clutches the fall. Nothing else is done for a body that falls: steering to water was not
   built.
9. **No setting.** These are rules that stop a death, they change no trip the elytra covers (the offline bench flies
   the same ticks on both trees), and a switch would only be a way to turn the death back on. The brain has two code
   switches (`wornCover`, `cruiseCap`) for the tests' reproduction.

## Consequences

- A trip started with an elytra near its limit is walked where it used to be flown and, sometimes, ended in the air.
  With 100 uses a flight of 1 500 blocks is refused; the same elytra still flies 500.
- An elytra's last 30 uses (44 with Mending) are never flown, as before; of the rest, one trip may leave up to its own
  margin unused (a go-around, a hold and 15 % it did not need).
- Over rough ground the limit is higher: the dive is pulled out over the highest column near the body and the
  landing after it may have the relief still to come down on its circle. Counted, not avoided.
- The inventory model's armour wear is right for every worn piece. Code that reads it (the armour pass, the mending
  reserve) now sees the server's values.
- The test kit's line for a replaced elytra names the count as the old one's.
- Not on the Realm yet. An upkeep rule (a mended or a fresh elytra before a trip) can ask `wear.ts tripUses` for what
  a trip needs.

## Addendum, 2026-11-20 (Track F21): Unbreaking at the takeoff

Decision 2 counted every elytra as bare, so an Unbreaking elytra was refused trips it covers. The rate was measured on
the test server for each level (docs/dev/flight-kit.md "Unbreaking at the takeoff": I 0.528 to 0.546 uses a second,
II 0.250 to 0.339, III 0.199 to 0.257, three flights or more each; the server's chance that a use counts is
1 / (level + 1)).

- **The need of a trip takes the level's share of the bare rate** (`wear.ts useShare`): the most measured for that
  level rounded up to the hundredth, never under 1 / (level + 1) (I 0.55, II 0.34, III 0.26; over III as III). The
  other margins (15 %, a go-around, a hold, the climb, 1.2 uses a second, 4 on top) are those of decision 2. The level
  is read from the item (enchantment 17), wherever the cover is asked, and the refusal names it.
- ~~**The worn limit is unchanged** (decision 3): the descent's uses are counted bare, which with Unbreaking holds more
  than the way down costs.~~ Wrong; corrected the same day (below).
- **The stock rule of 0108 compares pieces by what they fly** (uses over the limit over the share), and the flight's
  second cover check, with the climb known and the elytra on the back, asks that rule for a spare before it refuses.

### Correction, 2026-11-20 (Track F21, the follow-up): the takeoff and the flight count the same

On the Realm an Unbreaking III elytra with 60 uses was let go for 883 blocks and landed as worn 4 s after its takeoff,
again at every re-check of the walk (hops of about 70 blocks). The flight's worn limit (decision 3) and its rocket rule
added the way down at the bare rate (over rough ground the circle: 47 uses from 137 over the ground, so a limit of 62
for the next rocket), while the takeoff counted the trip at the share; the brain's own count also ran a use a second.
A bare elytra has the same fault after a hold: the held flight comes down from the cruise by the landing's spiral (0.15
blocks a tick, offline), which decision 2 counted as 8 s. Offline, 30 of 200 trips the takeoff allowed (levels 0 to 3,
150 to 3 000 blocks, cruises 20 to 300 over flat ground, held and not) ended on the worn landing.

- **The flight counts the level** (brain option `elytraUnbreaking`): the way down of the worn limit and of the rocket
  rule, and a rocket's burn, at the level's share; the brain's own count between the server's words at the share (a
  use every 20 / share gliding ticks). The margin and the reserve stay whole.
- **The takeoff asks for the flight's limit at the cruise and for the spiral** (`TripShape.over`, the cruise's height
  over the ground): the flight's worn limit there beyond the fixed one (`cruiseKeep`), after a hold the spiral from the
  cruise, and for a trip shorter than 3.5 times that height the climb and the spiral where they take longer. Asked
  wherever the cruise is known: the preparation, the walk's re-check and `!goto`'s second question (the cruise the
  preparation will plan), a new trip in the air.
- **The invariant, as a unit test over that grid:** a trip the takeoff allows, the elytra wearing at its level's most
  measured rate, is flown to its landing with no worn landing: 200 of 200. The F20 grid (no glide lost from 70 to 1 000
  over the ground) holds, at every level. After a worn landing no trip of `flyMin` or more is allowed with that elytra:
  no hop loop.
- ~~Consequence: held trips at height ask much more (2 252 blocks held 250 over: 262 bare, was 155)~~ (calibrated the
  same day, below); over rough ground the limit still grows with the relief the takeoff does not know, so a trip at the
  edge over mountains can end on the covered worn landing.

### Calibration, 2026-11-20 (Track F21): the spiral from where the flight comes in, not from its cruise

The correction counted the spiral after a hold from the cruise's height: the Realm's trip home (2 261 blocks, cruise 226
over home) asked 247 over the limit where it cost 104, and a new elytra would have flown two such trips instead of
three. The Realm's held flights (2026-11-18 to 20) came in 27 to 119 over their goals from cruises 183 to 226 over
them (the cruise is the glide's need, so the flight comes in on the glide line; the trip home higher over a hill near
home), and their holds lasted 2 to 25 ticks (the ground loads some 150 blocks out, before the hold begins at 116). The
offline grid had looked otherwise because it forces the cruise over the glide's need and held each goal 8 s.

- **The takeoff counts the circle from the arrival** (`wear.ts arrivalOver`, `FlyProcess plannedArrival`,
  `TripShape.arrive`): the highest of the glide line at the hold's start with its spare, and up to the climb's top, the
  climb's top glided down and the highest column of the last 200 blocks before the goal plus the terrain floor's
  clearance and lookahead; a held trip asks the larger of decision 2's and the trip, the hold as recorded (3.5 s) and
  the circle from there at 0.15 a tick, less the cruise's last stretch it replaces. The Unbreaking rules above are
  unchanged.
- **Two grids, kept apart:** (a) the invariant, held as a server holds a goal (its ground loads 150 out): a trip the
  takeoff allows lands with no worn landing, 200 of 200 (decision 2's ask: 25 of 200 worn); (b) safety, held until
  `flyHoldS` or never: no glide lost, 200 of 200, the covered worn landing allowed (decision 2's rule for a long hold).
- **The calibration as a test on the recorded flights:** the ask is at or over each one's cost, 1.36 to 1.92 times it
  on the long trips and 2.1 to 2.2 on the short ones, within 25 of decision 2's ask but for a goal under the ground; a
  new elytra flies the three trips the Realm flew on one, as before the correction.

## Addendum, 2026-12-09 (Track FR5): the covered part is flown

Decision 4 is narrowed: a trip the elytra does not cover is still never flown on the hope that it will (no flight is
taken off that a worn landing would have to end), but the part of it the elytra does cover, `flyMin` or more, is flown
as a trip of its own to a stop on the straight way, landed on ground the landing search confirms, and the rest walked.
The stop's flight is asked by every rule here (the first ask with a hold over the stop, the second with its landing
and cruise, the preparation's with the elytra on the back), so the invariant (grid (a)) holds for it. The rules and
lines: decision [0097](0097-rockets-on-hand.md) addendum (Track FR5, points 20 to 24) and
[../dev/flight-kit.md](../dev/flight-kit.md) "Part of a trip the elytra does not cover". The open point "A trip is
refused, not flown in part" is closed by it.

## Measured

The rules are in [../dev/flight-kit.md](../dev/flight-kit.md) "A flight never outlasts its elytra". Servers: bds-fly,
BDS 1.26.60.6 (2026-11-19 and 2026-11-20), and the Realm's logs (2026-11-18 to 20).

### The two Realm flights

2026-11-18: four trips in 14 minutes (two of about 2 250 blocks, two short ones), then a fifth. The elytra's uses when
it was put on the back for each, where the count is the server's: 323, 204, 90, 75, 58. Between the first two the bot's
own count read 232: 28 too many.

| | |
|---|---|
| the fifth trip | `!goto` to a goal 141 km away at y 500 |
| the takeoff | allowed at 58 uses (the worn limit is 30) |
| the plan | cruise y 512 (the goal's height and 12), the high cruise |
| the climb | 15 climb rockets and 9 cruise rockets in 34 s; the top y 741.5 |
| the worn landing | taken at 30 uses by the bot's count, about 600 over the ground; the forced landing's descent circle (radius 24) |
| 27 s later | at y 588 `glide ended by the server`; 13 glide requests refused; the local body up to 37 blocks from the server's |
| the end | a fall of about 460 blocks, `died (cause death.fell.accident.generic)` |

2026-11-20: a trip of 2 252 blocks that had cost 119 uses two days before was started at 100. The cruise went as
planned (the top y 352.7 for a cruise of 318). The goal's ground was not loaded, so the flight began to hold over it at
y 183; the worn landing was taken two ticks later, and 21 s after that the server ended the glide some 57 over the
ground. No damage. The trip ended `landed (the elytra is worn)` 100 blocks from its goal and did not go on.

### The server's count against the bot's, before the packet was read

| | the server's count | the bot's |
|---|---|---|
| after 58 s of flight (432 at the takeoff) | 374 | 427 (53 behind) |
| after 65 s (332 at the takeoff) | 266 | 326 (60 behind) |
| four iron pieces at damage 10 / 20 / 30 / 40, hit three times | 13 / 23 / 33 / 43 | 10 / 20 / 30 / 40 |

### The fall, reproduced

Offline (`fly-wear.test.ts`: the brain on the physics, an elytra with 58 uses that loses one every 20 gliding ticks and
ends the glide at 1, a goal 141 km away 435 over the start, crafted burns, 3 seeds) and on bds-fly (the same command,
the test kit's plain rockets):

| | offline | bds-fly | the Realm |
|---|---|---|---|
| the top over the cruise height | 150 | 37 | 230 |
| rockets, climb + cruise | 14 to 16 + 5 to 6 | not read | 15 + 9 |
| the worn landing taken at | 30 uses | 30 uses by the bot's count (it still read 30 when the glide ended at 1) | 30 uses by the bot's count |
| the glide lost over the ground | 480 to 483 | 491 | 460 |
| the fall's end | 3.8 blocks a tick | fall damage 494, died | died |

The climb itself ended where it should (15 rockets to y 512 and the last one's run-out); the nine after it were the
cruise's (decision 7).

### Offline, with the rules (`fly-wear.test.ts`)

| | before | after |
|---|---|---|
| the Realm's fall (58 uses, 141 km, 3 seeds) | the glide lost 480 over the ground | the worn landing at 39 to 41 uses, 368 to 410 over the ground; a dive of 185 to 201 ticks; standing with 22 to 24 uses; the top under the cruise height |
| the same, the brain told 58 all the way (no word from the server) | the glide lost in the cruise, no landing begun | standing with 10 uses or more |
| a worn landing from 70 to 1 000 over the ground at the limit for the height, and 2 uses under it (16 flights) | from 150 up the glide is lost | every one stands with 16 to 23 uses, by the dive |
| a hold 157 over the ground, the uses running out in it (the second Realm case) | the landing at 30, the glide lost 20 or more over the ground | it leaves the hold and stands with 10 uses or more; also with the count 8 behind |
| `!land` 400 over the ground with 45 uses | the glide lost 150 or more over the ground | the dive once the circle is no longer covered; standing, the reason `stopped` |
| a fresh elytra to the far goal, 1 500 ticks | the top 400 over the cruise height and rising | the top within 71 of it, the body as far along |

### On the server (`test/e2e/fly-wear.test.ts`)

| case | before | after |
|---|---|---|
| 58 uses, `!goto` 99 km away at y 500 | flew, the top y 548.7, the glide lost 491 over the ground, died | `fly: the elytra has 58 uses left ... not flying; walking`; no flight, no damage, 3 of 3 |
| 70 uses, `!fly` 150 blocks | with 58 uses: flown; the bot's count afterwards still 58 | flown and landed in 16 s, 3 of 3; the bot's count afterwards the server's (57, 57, 56) |
| 100 uses, `!fly` 1 500 blocks | not run (any elytra over the limit took off) | `fly: the elytra has 100 uses left (30 kept for the landing) and the trip of 1500 blocks needs about 100: not flying (walk: !goto)`, 3 of 3 |

The worn landing from three heights: a flight on its way, and the elytra on the back swapped by the truth pack for one
with the limit's uses for that height (the rule then takes the landing at once):

| swapped at, over the ground | uses | down in | the fastest sink a tick | the dive | uses left on the server | damage |
|---|---|---|---|---|---|---|
| 124 to 125 | 31 | 12.8 to 13.3 s | 2.01 to 2.08 | 72 ticks, out of the pull 28 over the ground | 17 to 18 | 0 |
| 324 to 325 | 36 | 15.3 to 15.8 s | 2.68 to 2.86 | 151 to 152 ticks | 20 to 24 | 0 |
| 484 to 486 | 39 | 17.8 to 19.7 s | 2.77 | 196 to 226 ticks | 19 to 20 | 0 |

Three runs a row, every one standing with the glide held to the ground. The third is a flight to a goal in the air that
it climbs to and holds under: the worn landing left the hold. The uses spent from the swap to standing were 12 to 20;
the limit kept 15 for the tool wear limit and the margin, and 17 or more were left.

The glide lost in the air (`FLY_WEAR_PROBE=1 FLY_WEAR_ONLY=lost`; an elytra with 2 uses put on the back in the air over
flat grass, a water bucket in the hotbar):

| the glide lost over the ground | runs | the fall guard | damage |
|---|---|---|---|
| 15 to 20 | 3 | armed, one click, the water picked up again | 0 |
| 74 to 86 | 5 | the same | 0 |
| 182 to 186 | 5 | the same | 0 |
| 293 to 332 | 5 | the same | 0 |
| 79 and 83, the flight asking for the glide on (as before the rules) | 2 | never armed | 84 and 84, died |
| 77, no water bucket | 1 | `no clutch, no water bucket in the hotbar` | 81, died |

18 of 18 with the bucket. The fall drifted 4 to 15 blocks along the ground from where the glide ended.

### A trip the elytra covers is what it was

`scripts/open-burn-probe.ts --hash` (whole flights offline, each rocket's burn drawn from the kit's range, a hash of
every tick's position), 27 cases of 30 flights: flat 400, 650, 1 000, 1 500 and 2 300 blocks, the ridge, the hill, the
step and `far`, each with crafted and plain rockets and the brain told the kit's burn or not. The base tree, the tree
with the rules, and that tree with `--wear off`:

| case | blocks | crafted rockets, the brain untold: rockets, ticks a flight | crafted, told | plain rockets |
|---|---|---|---|---|
| flat | 400 | 1.6, 388.7 | 1.6, 388.4 | 2.2, 388.5 |
| flat | 650 | 2.5, 552.7 | 2.5, 548.9 | 3.6, 555.0 |
| flat | 1 000 | 3.6, 791.9 | 3.6, 778.4 | 5.3, 794.6 |
| flat | 1 500 | 5.2, 1 128.4 | 5.2, 1 119.0 | 7.7, 1 136.9 |
| flat | 2 300 | 7.5, 1 671.4 | 7.5, 1 660.8 | 11.7, 1 671.4 |
| ridge | 650 | 3.4, 554.9 | 3.2, 566.9 | 5.3, 554.5 |
| hill | 400 | 3.0, 797.6 | 3.0, 789.8 | 3.5, 757.3 |
| step | 650 | 3.2, 561.7 | 3.2, 555.6 | 5.0, 558.0 |
| far | 1 200 | 4.1, 928.7 | 4.1, 922.6 | 6.4, 926.9 |

Every one of the 27 cases has the same hash on the three sides (on the PC, and on the test host with the rules on and
off): 810 flights fly the same ticks, so the means above are each side's. The highest of them tops 130 over its cruise
height (flat 2 300: 250 over the ground, where the cap is 452 over it).

### The gates

Each by its exit code (BDS 1.26.60.6, the PC's test servers): `pnpm lint`; the unit suite on the PC (3 612 passed, 3
skipped) and three runs on the test host, one at a time (3 613 passed, 2 skipped each); `fly-wear` on bds-fly, three
runs, 6 of 6 each; once each, passed: `fly-glide` (1 test: the plain flight), `fly-economy` (3: the rockets and seconds
of flights of 300, 600 and 1 200 blocks, where the cruise's cap sits), `fly-open` (3: the climb's top and the top-ups),
`fly-descent` (2: the circle and the dive next to the worn dive), `fly-terrain` (7: the terrain floor, the high cruise's
dive, the takeoff sites), `fly-walk` (2: `!goto` flying and walking the rest) on bds-fly; `fly-route-land` (7) and
`test-harness` (5: its expectation of the test kit's line changed; one run failed its forced-death case by where the
body was when it was killed, 24 blocks, and passed alone) on bds-fly3. Two suites ended with one red each that the tree
before had too, both fixed with the Unbreaking addendum: `fly-land` 4 of 5 (`!fly stop in the air` waited for a reply
the trip no longer said since 2026-11-09: the bot's fault, `!fly stop` now says the landing, 18.6 and 22.0 s after the
stop, limit 25, 0 damage; offline the stop landing takes the same 366 ticks with the rules on and off) and `fly-kit` 6 of 7 (`!unload at a chest never moves the kit`: `unload: I know no chest near
home yet`, the chest the test set was air: the test's fault; the kit's shulker box was dropped on the chest's cell in
every failing run, two blocks west of it in the passing one; the block updates at the chest's cell came 2 to 4 more
1.1 to 1.5 s after the set; the old order failed 3 of 6, 5 of 6 and 3 of 4, the new one passed 6 of 6). The
test-harness case's race (the kill by `docker exec`, 147 to 164 ms, longer under load, falling before or during the
run's `/tp` back to its start) is fixed the same way (docs/dev/flight-kit.md "Tests").

### Unbreaking

The rate per level (flights of 1 500 blocks on a new elytra enchanted by `/enchant`): none measured 2026-11-19, I and II
2026-11-20, III on both days (the table in docs/dev/flight-kit.md "Unbreaking at the takeoff"). On bds-fly (e2e fly-wear
`unbreaking`): 60 uses and a flight of 601 blocks, refused bare (`needs about 53`); the same uses with Unbreaking III
flown and landed on the aim, 0 damage, 53 uses left by the server's count and the bot's. `retarget`: a `!goto` of 1 495
blocks sent to a `!fly` flight in the air whose elytra was swapped for one with 80 uses: `fly: the elytra has 80 uses
left (30 kept for the landing) and the trip of 1495 blocks needs about 108: not flying; landing here first` (154 to 155
with the follow-up and its calibration: the goal is held, and the circle from the height the flight comes in at is
counted), the landing 37 blocks on, the walk towards the goal, 0 damage. `wornwalk`: a `!goto` of 703 blocks whose
elytra was swapped in the cruise, 77 over the ground, for one at that height's worn limit: `landed (the elytra is worn)
at ...; walking the rest`, 17 uses left, the walk on, 0 damage. On the Realm (2026-11-20) the status and the refusal
were as on the test server.

### The hop on the Realm, and the follow-up

The Unbreaking III elytra, 60 uses, the fixed limit 30, `!fly` 883 blocks: the takeoff let it go (the trip needs about 22
at the share), and 4 s later `flight: elytra worn: 58 uses left (the server last said 60), 89 over the ground: the way
down needs about 32 (landing at 52 or fewer; a rocket now would climb past what the uses left cover): the landing`. The
walk went on, flew again 60 blocks later with 55 uses, and was landed the same way: hops of about 70 blocks for 2 to 3
rockets each. The ground round the body was 75 blocks higher on one side than the other. Not reproduced on the test
server (flat ground: the way down is the dive and costs too little to show it; a ridge 75 high along hundreds of blocks
was not built there); reproduced offline ("the Realm's hop", docs/dev/flight-kit.md "Tests").

Offline, a bare elytra with exactly what the takeoff asked (600 blocks, a cruise 250 over the ground forced over the
glide's need, held) took the worn landing 110 over the ground short of the goal. Unheld, trips shorter than their height
(100 to 450 blocks at 1.3 to 3 times their cruise height over the goal) also come down by the spiral, up to three times
the time `flightSeconds` gives. On decision 3's ask grid (a) took the worn landing in 25 of 200 (9 bare, 6 with I, 5 with
II and III: held trips whose cruise is forced over the glide's need); on the rules before the follow-up, the first
version of the grid (a hold of 8 s) took it in 30 of 200 (with Unbreaking several at 39 uses, the bare limit 64 over the
ground).

### The calibration's records

The Realm's held flights, 2026-11-18 to 20, plain elytra, the server's count:

| trip | blocks | cruise over the goal | held | came in over the goal | ticks | uses |
|---|---|---|---|---|---|---|
| to a storage room | 2 228 | 187 | 0 ticks (loaded on the way), a go-around | 27 | 1 931 | 99 |
| to the same room | 2 255 | 183 | 0 ticks, a go-around | 30 | 1 901 | 85 |
| to the same room (11-18) | 2 252 | 183 | 25 ticks | 75 | 2 026 | 119 |
| home, from a ledge 78 over it | 2 261 | 226 | 19 ticks | 112 | 2 097 | 104 |
| home, from a ledge 78 over it | 2 261 | 226 | 18 ticks | 119 | 2 126 | 104 |
| to a mine (11-18; the goal 127 under the ground the landing took) | 2 285 | 242 | 15 ticks | 216 | 2 104 | 114 |
| to an experience farm (11-18) | 168 | 46 | no | 49 | 335 | 15 |
| home (11-18) | 144 | 54 | no | 59 | 373 | 17 |

The long trips cruise at the glide's need (the trip home's cruise is the glide's need; the room's 20 under it). The trip
home came in higher because a hill 90 over home some 156 blocks before it pulled the flight up to 134 over home. The
holds were 2, 13, 15, 18, 19 and 25 ticks. The one long trip that ended badly at 100 uses (2026-11-20, before the rules)
held 2 ticks and came down from 28 over the goal: it was the trip's own cost (about 100 uses), not a hold. The
correction's first version counted the spiral from the cruise's height (the trip home: about 75 s, 90 uses, the ask 247
over the limit).

The calibration (`fly-wear.test.ts` "the calibration on the Realm's recorded flights"; the highest column the logs name
near each goal, over the goal: 44 by the room, 90 by home, 170 by the mine, 33 and 41 for the short trips):

| trip | uses | ask now (ratio) | decision 3's ask | the correction's first version |
|---|---|---|---|---|
| to the room | 99 / 85 / 119 | 162 / 163 / 162 (1.64 / 1.92 / 1.36) | 155 / 156 / 155 | 267 / 263 / 265 |
| home | 104 / 104 | 173 / 173 (1.66) | 150 | 247 |
| to the mine | 114 | 204 (1.79) | 150 | 253 |
| to the experience farm, 168 blocks | 15 | 33 (2.2) | 31 | 39 |
| home, 144 blocks | 17 | 36 (2.1) | 30 | 39 |

The ask is at or over the cost in every row, within 25 of decision 3's ask but for the goal under the ground, and the
estimated arrival is at or over the height each held flight came in at. A new elytra flies the three trips the Realm
flew on one (to the room, home, to the room: asks 162, 173, 163 against 402, 303 and 199 usable), as on decision 3's ask,
and walks the fourth (the trip home asks 173 of the 114 left over the limit). Decision 3's ask for the trip home was 1.4
times its cost (150 for 104). The hill by home is counted at the terrain floor's full lookahead (123 over home against
112 and 119 seen). The goal under the ground is counted to its own height (203 over it), where the landing came down on
the ground 127 over it.

## Open points

- **Not on the Realm.** The dive has flown on flat ground only (bds-fly) and offline. The pull is taken 44 over the
  highest column within 32 blocks of the body: trees and hills are in that, a cliff 40 blocks away is not. No Realm trip
  was flown on the calibrated ask yet.
- **Rough ground costs uses.** After the pull the forced landing takes the nearest safe ground ahead, which may lie the
  whole relief lower, by its circle. The limit counts that (a relief of 60 blocks adds 18 uses), so over mountains the
  worn landing begins early. A landing that preferred the highest ground near it would not need them. The invariant
  (grid (a)) is proven over flat ground: over rough ground the flight's limit grows with the relief round the body (the
  circle instead of the dive), which the takeoff does not know; a trip at the edge over mountains can still end on the
  worn landing (covered: it stands with uses to spare, and the walk goes on).
- **A trip is refused, not flown in part.** An elytra with 200 uses does not fly 4 000 blocks of a 6 000-block trip; the
  bot walks all of it. Flying the covered part to a landing chosen before the takeoff is not built. (Closed: built by
  Track FR5, the addendum above.)
- **The margin of the takeoff's first ask is a guess at how long a trip takes**, from five flights on the Realm and three
  on the test server: 15 %, one go-around, an 8 s hold. A hold of `flyHoldS` (30 s) or two go-arounds are not counted;
  the worn landing ends such a flight short of its goal, on its dive, and the bot walks the rest.
- **The arrival** rests on the world cache knowing the last 200 blocks before the goal; a goal under the ground is
  counted to its own height. The circle's sink is the open ground's. A dive down after a hold would cost a tenth of the
  circle, but that is a new way of moving and was not built.
- **A glide lost with no water bucket is a fall.** Steering the fall to water was not built; the fall drifted 4 to 15
  blocks from where the glide ended in the probe's runs. The water bucket clutch was run over flat grass only.
- **The upkeep of the elytra**: a better one carried or at home is put on (decision 0108), one with Mending is mended
  (0110), one without is renewed at an anvil (0121).
- **The reason of the Realm's uses a second** over 1.1 on two long flights is not found (a hit at the takeoff explains a
  use or two, not 17).
- The cause of the flight harness's teleport not coming to the model (a `!fly` 150 blocks out once refused as a trip of
  104 160 blocks) is not proven (no verbose log of that run); the harness now sends the `/tp` again.
