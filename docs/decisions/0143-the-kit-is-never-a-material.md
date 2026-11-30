# 0143: The flight kit is never a build material, and an automatic flight is never refused in silence (Track F23)

Date: 2026-11-28. Status: accepted. It builds on [0097](0097-rockets-on-hand.md), [0129](0129-builds-from-shulker-boxes.md)
and [0138](0138-rounds-for-a-furnished-part.md). There is no new setting and no new dependency. Details are in
[../build.md](../build.md) "The kit is never a material" and [../flight.md](../flight.md) "Rockets by need (Track F23)",
"No silent walk (Track F23)".

## Context

- A build that placed red shulker boxes counted the bot's fireworks box, a red shulker box of rockets, as one of
  them: the build's counts were the inventory's by name, and the placer took the first slot of the name. The fetch
  brought one box fewer than the build placed, and the kit's box, rockets inside, would have been built into the house.
  A box of a kind the build places that held items was counted the same way.
- An automatic flight (`!goto`, `!come`, a trip home, a build's trip) was refused when the loose rockets were under
  `fireworksMin` and no box held any, and the trip walked without a word. `fireworksMin` was meant as the hotbar's
  refill threshold from the box; set to 32 with 30 rockets loose, a 600-block trip walked. Other refusals in the same
  decision (a trip the elytra does not cover, no refill, a landing where the body stands, the Nether) were silent too,
  or said a line once and left the walk unexplained.

## Decision

1. **Kept slots.** `skills/build/kept.ts` names the inventory slots that are no material: the fireworks box (rockets
   only, or the `!fly box` slot), a box with the keep name, any other shulker box that holds something, the elytra, the
   rockets and anything with durability. The build counts an item without them (`keptCounts`: materials, bill, runner,
   job), the fetch's own counts leave them out (`FetchNow.kept`), the placer skips them (`PlaceOptions.skipSlot`), the
   park never moves them, and `!bring` does not count them as a carried box of their kind (`notCarriedBoxSlots`). A
   box whose wire item is unknown counts as before. The bill says what it left out:
   `red_shulker_box 6: have 5 carried (1 more is the fireworks box, kept)`.
2. **Rockets by need.** An automatic flight goes when the rockets at hand (loose, the fireworks box, the other carried
   boxes) are at least twice the energy model's estimate for the way (`rocketNeed`, the trip readiness's margin).
   `fireworksMin` stays the refill threshold and the line that asks the owner for more; under it with no box the flight
   still goes, and the owner is asked once a count.
3. **No silent walk.** A trip over `flyMin` whose automatic flight is refused says `walking to <goal> (<n> blocks), not
   flying: <why>` in the log and once in chat (not again for the same goal and reason within 60 s). The walk's own
   re-checks stay quiet.
4. **`!fly status`** says the rockets at hand, the fireworks box or that there is none, and what a `flyMin` flight and a
   1 000-block flight burn and want at hand.

## Consequences

- A build can place shulker boxes of any colour with the kit carried; it fetches every box it places.
- A flight can go with fewer rockets than `fireworksMin`, and lands with fewer still; the owner is asked for more and the
  margin of two covers the model's error measured so far (1 490 blocks: 9 to 10 fired, 8 estimated).
- A box in a home chest that holds items is still counted by the chest memory as a box of its colour.

## Measured: rockets by need

The rules are in [../dev/flight-kit.md](../dev/flight-kit.md) "Rockets by need" and "No silent walk".

On the Realm before the rule: a `!goto` 600 blocks off walked the whole way with 30 rockets loose and `fireworksMin` at
32; set back to 16, the same goto flew in 20 s on 1 rocket. A flight of 1 490 blocks fires 9 to 10.

e2e fly-need (`KIT_KEPT=1`, bds-fly2, 4 runs): 20 rockets loose, no box, `fireworksMin` 32, `!goto` 300 blocks off:
`flying (300 blocks; walking would be ~1 min)`, landed 0.15 to 0.29 from the cell with 1 or 2 rockets, there in 21 to
24 s; `fireworks low: 20 rockets left ...` at the takeoff and once more with the new count after the landing. Before,
the rule `rockets < fireworksMin and no box` refused this flight in silence.

## Measured: no silent walk

e2e fly-need, 3 runs: 64 rockets and no elytra, `!goto` 303 blocks off: `walking to <goal> (303 blocks), not flying: no
elytra (I need one in the inventory or on my back)` once in 10 s of the walk, in the log as well, no glide, 74 to 76
blocks walked. fly-wear's 99 km trip with an elytra of 58 uses and 64 rockets says the elytra's line.
