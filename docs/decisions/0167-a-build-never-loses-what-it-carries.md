# 0167: A build never loses what it carries

Date: 2026-12-02. Status: accepted. It adds to [0129](0129-builds-from-shulker-boxes.md) (where a box goes, no box
left in the world), [0134](0134-fetch-rounds-that-fit.md) (the park) and [0144](0144-room-near-home.md) (the round for
room). No new setting, no new dependency. Details are in [../build.md](../build.md) "Shulker boxes", "Room at home"
and "Short of a kind".

## Context

On a live map art 81 blocks up a shulker box of 26 stacks was set down on a cell of a 1-wide art strip beside the bot.
Dug, its drop fell off the strip to the ground. The pickups round its cell gained nothing, yet the log said `picked up
on the second try`: the check took any inventory slot that was not in the list before as the box, and a carried box
had only changed slots. The box despawned and nothing said so. The same build later stopped a fetch round at home with
2 free slots: the kit, 11 stacks of rockets, 7 pickaxes (two worn to 9 and 10 uses, no Mending) and full boxes filled
the inventory, the park had nothing it may put away, and the chests beside it had room. The build learned it was short
of a terracotta only at a resume, after a flight home to read the chests again.

## Decision

1. **A box only where its drop stays in reach.** A box is set down only on a cell whose 8 neighbours each stop the drop
   (a block with a collision box) or have a floor at most 3 below the box's floor, with no liquid and nothing unloaded
   on the way (`boxDropSafe`). It holds for every box job (a build's, the home chores', `!bring`'s). A column top or a
   strip at height has no such cell; a wide floor at height has them in its middle. With none near, the runner walks
   down to a stand on the ground (a flood of steps up of 1 and drops of 3), or, with no walk, comes down by the job's
   way down, and tries once more.
2. **A pickup is the box gained.** A box counts as picked up only when the number of boxes carried rose and a box of
   that identity (kind, custom name, contents) is carried more often than before. A box that changed slots is no
   pickup.
3. **A box not picked up is looked for where it fell.** The item entity of a shulker box within 8 blocks sideways of
   the cell and not above it is where the pickup and the later walk go. Right after the box work the runner walks to
   a box left within 32 blocks (down first when it stands up on the build) before it places anything else.
4. **A box given up is an alert with what it held** (decision [0164](0164-which-line-goes-first.md)): the contents are
   read when the box is set down and each time it is closed. The next bill counts what is carried, and a shortage it
   leaves is said (point 6).
5. **A round at home short of room makes room before it stops**, in this order, each kind of step only while fewer
   than 5 slots are free: the park as before; the stacks of a full carried box that the next sections do not place,
   out of the box and into the home chests (then the loose build items the stretch does not place go into the room
   that made); a whole carried box that holds nothing the next sections place (never a box the build places, never
   the bot's named box), the fullest first; last, a tool carried twice or more that is worse than the best one of the
   same item and has no Mending (never the best of a kind, never a Mending item, armour, the elytra, buckets or the
   flight kit). The round says what it put away. It stops only when none of that leaves 3 slots free. The order puts
   what the build may still need last.
6. **A shortage is said once when it is known**: at the start or a resume, after each fetch round and when a box is
   lost, a kind whose need is more than the inventory, the carried boxes and the home chests hold together, and that
   the bill cannot get, is said once a job as an alert (`the build needs 260 more blue_terracotta than home and I hold:
   it will stop when those run out`). The build goes on.
7. **The scaffold still standing is the build's.** The cells no other walk, mine or direct dig breaks (decision
   [0144](0144-room-near-home.md)) are the placed cells and also the build's scaffold blocks still out and the runs it
   left hidden. The runner's own walks never dig and it takes its scaffold down with the digger, so its own work is
   not held back.

## Consequences

A build at height spends a walk down and back for its box work where it set the box beside itself before. A round
short of room puts boxes and worn tools away where it stopped before; they are in the home chests, not carried.
