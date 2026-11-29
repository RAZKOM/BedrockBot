# 0147: A round never undoes itself; a craft's room; a mine near home stays quiet (Track B18)

Date: 2026-11-29. Status: accepted. It builds on [0129](0129-builds-from-shulker-boxes.md),
[0131](0131-fetch-builds-that-run-by-themselves.md), [0136](0136-upper-floor-with-a-real-kit.md) and
[0144](0144-room-near-home.md). There is no new setting and no new dependency. Details are in
[../build.md](../build.md) "A round never undoes itself" and [../mining.md](../mining.md) "The loop in mode
`baritone`".

## Context

- A round for 2 campfires (3 sticks, 1 coal and 3 logs each) with 3 free slots parked 3 kinds, took the logs and
  planks out of a box, ran `!get cobblestone 20`, stowed the coal and the logs, took them out again and stopped the
  build on the same stow: `stow into my boxes: coal, oak_log: nothing moved`. Nothing was crafted.
- The craft never fitted: a chunk counted each output of its chain as a slot of its own and nothing used up, so 2
  campfires asked for 5 free slots beyond the 3 kept free, where 3 in all do (the logs, the planks and the coal are used
  up as the sticks, the table and the campfires come).
- With the craft out of reach the round fell through to its gets. A running section that places no scaffold still
  asked a round for 16 scaffold blocks (a floor in `roundNeed`): the bill's scaffold short and the throwaway reserve's
  shortfall became `!get cobblestone 20`.
- The fallback stow for a craft that does not fit put away the craft's own inputs, and the next plan took them out
  again. The repeated stow was then caught as a step planned twice with the same inventory, and its stop said it had
  moved nothing.
- The mine beside home logged one line for each block its rules refused: 80 253 `mine: skipping stone at x y z:
  protected_area` lines in 10 s, and the `waits: gravity_above` lines. A cobblestone item lying on a build cell headed
  a composite; its re-plan said `air there now`.

## Decision

1. **No undo in a round.** The fetch keeps the kinds it took out of the carried boxes (`FetchNow.unboxed`). No stow or
   park of that fetch puts them back; the fetch checks each stow before it runs (`stowUndoes`). A stow planned again
   with the same inventory is planned away once at that fill, like a park; the next plan goes on without it or stops
   with why.
2. **A craft's room is its fullest point.** The craft chain says what each step uses up (`ChainPlan.uses`). A chunk's
   slots are the peak of the inventory followed through the chain: the materials taken out first, then each step's
   output on and its inputs off. A craft of what is carried keeps `CRAFT_FREE_MIN` (1) free; a chunk taken out of a box
   keeps `FETCH_FREE_MIN` (3).
3. **The crafts that wait keep their inputs.** The fallback stow (nothing else fits) leaves loose what the waiting
   crafts use; only the rest goes into a box.
4. **The stuck line says why.** `cannot craft 2 campfire yet: 2 campfire needs 2 free slots and I have 1` (`craftWhy`).
5. **No scaffold blocks for a section that places none.** `roundNeed` asks none when the running section's steps left
   place no scaffold; 16 at least while they place some, 24 at a section's start.
6. **A mine's skips are counted.** One line a scan: `mine: skipped N blocks: protected_area N, gravity_above (waits)
   N (3 examples)`. A drop that went says `the drop is gone`, and the composite line names a drop as one.
7. **A get of a throwaway kind says what it is for:** the throwaway blocks carried, the scaffold short and the reserve's.

## Consequences

- A round crafts in tighter inventories than before: a craft whose inputs are carried runs with as little as its peak
  plus one slot free. The crafter itself counts the slots its fill empties.
- A round no longer moves the same items in and out of its boxes; when it cannot go on, the stop names the craft and
  the slots, not `nothing moved`.
- A job's round for a section without scaffolds gets no cobblestone, and so no mine near home for it.
- A mine near a protected home writes a few lines a scan instead of one a block. The blocks themselves are still
  scanned and kept in `stats.unsafe`.
- Left open: the log floor's cells skipped `pillar: no stand that gives its states` on the Realm plan offline from a
  stand on the floor; the cause is not found.
