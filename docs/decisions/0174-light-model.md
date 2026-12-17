# 0174: `!light`: the bot's own light model and Bedrock's spawn rule, measured on BDS

Date: 2026-12-17. Status: accepted. It adds `!light` (Track LT1, [../light.md](../light.md)) and the truth pack's
`light` and `spawnlog` commands. No new setting, no new dependency.

## Context

On the Realm, hostiles kept spawning inside the buildings of a base in daylight; any base the bot builds does the
same. Lighting an area needs two things the bot did not have: the light level of every cell, and the rule that says
where a hostile may spawn. The server sends no light levels to a client, and Bedrock's rules are not Java's.

## Decisions

1. **The bot computes light itself, from the blocks it knows.** Block light is a flood fill from every source
   (minecraft-data's `emitLight`, with the states that switch a source off), sky light goes down each column and then
   spreads. A step loses the entered block's filter or 1, whichever is larger: measured, Bedrock does not take 1 plus
   the filter (ice and a hopper 3 a step, leaves and water 1, as air). Full sky light goes straight down for nothing,
   once less than 15 it spreads like block light. A cell the bot does not know stops light (it errs on the dark side:
   more torches, never a spot wrongly called lit). The model gives the server's level in every open cell of the
   measured scenes; the unit test holds them (`bot/test/unit/fixtures/light-scenes-1.26.65.json`).
2. **The spawn rule is measured, not taken from Java: a hostile needs block light 0.** With natural spawning logged
   by the truth pack (`truth:spawnlog`), 240 s by day and 240 s by night round a torch in a dark room and an open
   yard: 110 hostile spawns by day and 1 627 by night, every one at block light 0, none within the torches' 13
   blocks (43 would have been there if light did not count). By night the open yard spawned too (its sky light reads 4
   at midnight): the night's sky light keeps nothing out; by day only roofed cells spawned. `!light` lights every spawn spot (a
   whole floor that is not glass, leaves or stairs, two open cells) to at least 1 and plans for the night.
3. **As few torches as light every dark spot, by a greedy cover.** Each allowed place is tried with its own light (a
   flood fill through the world as it is); the place that lights the most spots still dark goes next; a torch no spot
   needs any more is dropped. Ties go to a wall torch, then a post, then a floor. Floor places are tried on every other
   cell first (x + z even), all of them only when a spot is left: the same torches, half the time (a radius 64 area
   plans in under a second).
4. **Never next to redstone or a machine, never on a farm.** A torch is a power source: no torch in, on or within the
   26 cells of a redstone part, a hopper, a rail, a lever or a button, or a door, trapdoor, gate or cooker one of those
   touches; none on farmland, in crops or where someone stands. A spot only such a cell would light stays dark and is
   said.
5. **Survival and instant, one plan.** Survival gets torches like the builder gets blocks (carried, the carried
   boxes, the home chests, crafted from coal or charcoal and sticks) and places them in walking order; a resume plans
   again from the world as it is. Instant turns the plan into `/setblock ... torch [...] keep`, run as an operator
   plan ([0157](0157-operator-mode.md)): saved for `!undo`, previewed, the owner's.

## Consequences

- `!light` needs no server help in survival: any world, any server, the Realm included.
- Slimes spawn in slime chunks below y 40 whatever the light, and endermen were seen at light 15 by day: torches do
  not keep those out, and the guide says so.
- The model is only as good as the bot's world model: a block it never saw (a chunk unloaded, a block of an unknown
  state) stops light, so an area half loaded is refused, not lit by guess.
