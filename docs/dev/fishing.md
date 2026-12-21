# Fishing: how it works

What the player sees is in [../food.md](../food.md#fishing). All of the code is `bot/src/features/fish/`:

| File | What |
|---|---|
| `cast.ts` | the hook's flight, the stands and the look chosen by it, one cast on the wire |
| `job.ts` | `FishJob`: a stand, the rod, casts until the count or the time, the cook; its end line. `bestRod` |
| `fishing.ts` | `Fishing`, the service (`FISHING`): the rod known, the nearest place, `run(job)`; the stands given up |
| `index.ts` | `!fish`, and the food chore's fishing |
| `bot/test/unit/features/fish.test.ts` | all of it on fakes |
| `bot/test/e2e/fd1-crops-fish.test.ts` (`FD1_CASE=fish,chore`), `rf27-fish-cocoa.test.ts` (`RF27_CASE=pond,bank,next,cook,probe`), `rf62-home-cook-fish.test.ts` (`RF62_ONLY=fish`), `xp-sources.test.ts` (`XP_PROBE=fish,chore`) | on a server |

## Who fishes

Everyone runs the same `FishJob` and says what it wants with `FishWant`:

- `!fish`: n catches or m minutes within 32 blocks, then the raw fish cooked.
- The food chore (`FoodFisher`), with nothing to hunt, `foodFish` on and a rod carried: fish alone count, 5 minutes at
  most within 24 blocks, done and walked back by time of day 11000 (`fishWindow`). It wants
  `clamp(ceil((2 x foodMin - points) / 5), 3, 16)` fish. An unknown clock is a no.
- Mending, for the experience: bites count, whatever became of the catch. It stops for a hostile that can reach the bot,
  waits while the hand holds a piece, and puts the piece into the hand the tick after each reel (`MendHand.preselect`,
  `catchOrbs`), since the orbs come to the body 0.03 to 2 s later.

What it pays in experience: 0 to 5 points a catch, 3 on average, 2.8 of them into the held piece; one use of the rod.

| Rod | Bite after the cast |
|---|---|
| plain | 17 to 32 s, 24 on average |
| Lure III | 2.4 to 17 s, 8 on average; a catch every 10 s with the reel and the hold |

## The stand

`findFishSpots` finds the deep water first (2 deep, open air over it), then tries the cells of dry ground within 9 of it,
nearest first: at most 48 stands and 12 000 flights. A stand works when a cast from it comes down in the water clear of
every block and floats with 0.7 of deep water round it (`FLOAT_MARGIN`), also thrown 8 % slower or faster; the water is at
most 4 under the feet. A stand that sees water but has no cast rules out those within 2 of it and costs one try; one with
no water in reach costs none. Of a stand's casts the one with the most water round the hook wins, then the one nearest
7 blocks out.

Up to 8 stands are then ranked by a planned walk without digging (`rankStands`), because the nearest in a straight line
may be walled in. Three casts in a row that miss, or a walk that fails, give the stand up and the next one is taken, 3
stands a job. A stand given up is offered to nobody again: for an hour when its casts missed, for as long as the bot runs
when no walk reached it.

## The flight

A look at the water does not send the hook there. Measured on BDS from the hook's own packets, every position within 0.01
(`HOOK_FLIGHT`): it starts 1.24 over the feet and 0.15 ahead whatever the pitch, moves 2.63 x 0.91 along the look in its
first tick with 0.074 off its rise, then keeps 0.91 of its speed and falls 0.166 more each tick. The tick after it enters
the water it moves 0.82 of that way across, then half the last each tick, and floats up where it stops. From a bank 1 over
the water it floats 12.8 blocks out with the look level, 7.8 at 20 degrees down, 5.0 at 40, 3.3 at 60; at 75 it lands on
the bank. `castFlight` flies it over the cells, 0.15 clear of every block: a hook that passes closer is let through by some
servers and not by others.

## The cast on the wire

- The use of the rod is an `inventory_transaction` `item_use` `click_air`. It throws a `minecraft:fishing_hook` entity; the
  server's `fish_hook_hook` event on it is the bite; the same use reels in. The catch is carried 0.6 to 0.8 s later.
- The rod's slot is announced before every cast, selected or not: after a reel the server's equipment packet for the rod's
  wear can move the selection the bot knows of without moving its own.
- 3 s after the cast the hook must float (`hookInWater`); on dry ground it is reeled in, a miss.
- When the hand leaves the rod while the hook is out, the server takes the hook in: no miss of the stand. A hook still out
  is reeled in by the next cast before it throws.
