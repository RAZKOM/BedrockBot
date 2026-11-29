# 0144: No stop for room near home; a build's boxes and cells stay the build's (Track B15)

Date: 2026-11-28. Status: accepted. It builds on [0134](0134-fetch-rounds-that-fit.md), [0135](0135-never-stranded.md),
[0138](0138-rounds-for-a-furnished-part.md) and [0143](0143-the-kit-is-never-a-material.md). There is no new setting
and no new dependency. Details are in [../build.md](../build.md) "Room near home" and [../home.md](../home.md) "A
build's boxes and cells".

## Context

- A house rebuilt with a kit of 3 or 4 free slots and no spare empty box stopped about 12 blocks from home chests that
  had room. The runner needed 5 free slots to take a stack out of a box, and the boxes had no room for its evict. A
  measured take of loose stacks keeps its free slot and merges partial stacks, so the take was not the cause.
- A round could not get what the runner ran out of. Asked for stone that home did not hold loose, it ran take and
  stow pairs until its 40 commands were spent: the `!get` and the smelt come after the takes. With 8 spare boxes, a
  round sized itself to the boxes' 216 slots and ran out of commands before a block was placed. A round at its limit
  stopped the build unless it had brought the one asked kind.
- The build's own `!get cobblestone` dug placed cells of the house's floor that lay outside the base's protected
  sphere.
- After a stop, the idle home chore boxed the build's items into one of the house's own boxes. An e2e showed the
  unload filling the boxes the build had placed at its site, inside the home radius.
- The first resume after a restart read a chunk the server had answered with an error as all air (`256 changed
  since, 256 air again`).

## Decision

1. **Make room near home.** The runner takes one stack out of a box with 3 or 4 free slots (`UNBOX_MIN`). With fewer,
   and a fetch, it asks a round for room once a step; that round parks what the stretch ahead does not place, the
   build's own items included. A small fetch build that does not fit the free slots runs as a job. A stop for room comes
   only when the round left fewer than `UNBOX_MIN` free slots, and it says whether the home chests are full or nothing
   more could be parked.
2. **Rounds leave the runner its room.** Takes keep `UNBOX_FREE` (5) slots free while the boxes cannot take the
   runner's evict. A round's share of the boxes' room keeps those 5 slots back and is capped at 12 take and stow pairs.
   A take that a stow follows fills every free slot.
3. **The asked kind first, and a round at its limit goes on** when it brought anything the coming cells place. Cells
   of a kind it went without wait for a later round. A step that moved nothing ends the round the same way; a step
   that brought nothing twice away from home still gets its one try at home. A take that only tops up a carried stack
   needs no free slot.
   A round's slots count the build's carried stacks once (as had), never as room to park as well. A step asks a round
   once for each of its items.
   A job keeps a carried crafting table, coal and charcoal (never parked), so no craft or smelt uses the build's planks.
   A craft's tag cell (any planks) takes the planks with the most over what the job still places
   (`PlanOptions.needed`, from `buildNeedOf`), and a furnace's fuel is a kind the build does not place first.
4. **A build's boxes, items and cells are its own while it exists** (running, paused, stopped, resumable, also after a
   restart). The home logistics:
   - take no box of a kind it places for a spare;
   - box none of its items;
   - read no container in its box as a home container.
   No walk, mine, `!get`, farm or dig breaks a cell it placed.
5. **An error answer for a subchunk is unknown, not air.** It is asked again, 3 tries, and the resume keeps unknown
   cells done.
6. **The trip line gives the recorded reason** a flight was refused (0143), or says none was asked.

## Consequences

- A build near home stops for room only when the home chests are full, or when everything carried is kit or blocks
  placed next.
- A round can end with part of its list; the build goes on and the next round brings the rest. There are more rounds
  and fewer stops.
- A finished build's boxes count as home containers again, and so does a build the owner cancels with `!build stop`
  after its progress is gone.
- Taking one stack at 3 free slots leaves the inventory with 2 free while the block is placed, and the Supply keeps 2
  for its own box.
