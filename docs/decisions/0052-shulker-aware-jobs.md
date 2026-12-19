# 0052: Shulker-aware jobs: one supply layer, bring extract, build refill, crop reserve (wave 12, Track BJ)

Date: 2026-10-31. Status: accepted. Details: [../home.md](../home.md) "Supply", "Bring", "Decision table";
[../build.md](../build.md) "Materials"; [../get.md](../get.md) "`!get` or `!bring`".

## Context

The owner noticed that the smart shulker box features were not applied everywhere: a request for only 10 dirt
(unlike `!get 1000 dirt`) still brought a whole shulker box, building and scaffolding ignored boxes, and
harvested crops were never unloaded because the bot counted them as food. Before this track, box handling
lived in each feature:
`HomeLogistics` had its own place / empty / break / pick-up helpers and three inline copies of the
place-deposit-pickup sequence (`viaSpareBox`, `boxStepRun`, `fillStep`); `!bring` only knew whole boxes (as the
last source); `!build` counted loose blocks only; the unload plan kept every crop as food.

## Decision

1. **One shared layer** (`bot/src/skills/supply/`):
   - `BoxOps` (boxes.ts): the box primitives, moved out of `HomeLogistics` (`place`, `takeOut` (was
     `emptyBox`), `breakAndPickUp`, `pickUpOrFetch`, `fetchLeft`, the slot helpers), plus `putIn` (place, deposit,
     break, pick up), which replaces the three inline copies. `place` takes an `avoid` predicate (a cell and the
     cell above it). The logistics' and the Supply's BoxOps share one `BoxState`: `standing` (marked before the
     place, cleared once the box is confirmed gone; the home chore ignores those cells) and the left boxes. A cancel
     never leaves a box standing; its clean-up is short (one break, one pickup within 4 blocks, no walk: the
     pre-empting process owns the bot). A box whose break was interrupted stays `standing` and `recover` breaks it,
     then fetches the left boxes, at the start of the next unload, withdrawal, ensure, stow or build run (the build:
     on the ground, never in a column phase), only within `RECOVER_RANGE` (24) blocks of the bot. Chat says where
     a box was left; one on the ground is given up after `MAX_FETCH_TRIES` (3) walks or 30 minutes (said).
   - `Supply` (supply.ts): `available(item)` (loose + carried boxes + the chest memory at home), `ensure(item, n,
     {avoid, home})` (carried boxes first, at most 4 box rounds, ending at the first round that does not end
     `emptied`; 2 free inventory slots needed; with `home` the rest through `!bring`'s withdrawal), `stow(item,
     keep)`, `room(item)` (what fits loose with 4 slots free), `recover`, `topUpThrowaway(min)`. One per task
     (`setSupply` / `supplyOf`), built by commands-home over the logistics' skills. Its box work (recover, the
     carried-box rounds, stow) runs under the logistics' serial lock (`HomeLogistics.exclusive`); the home route
     takes the lock itself.
2. **`!bring` threshold: half a box** (`halfBox` = floor(27 x stack size / 2)). Still needed at least half a box:
   whole boxes holding at least half a box, fullest first, before loose stacks. Less: loose stacks first, then
   just what is missing is taken out of one box (the smallest box holding enough, else the fullest) next to the
   bot, and the box goes back into its chest. After the loose stacks, a box holding nothing but the item comes
   whole when the need left is at least what it holds (it would be emptied anyway); a mixed box holding less than
   half a box of the item is never taken whole (`wholeOk`, shared by the plan and the withdrawal). An extract thus
   never empties a box: no empty box goes back to count as a spare. A `bot_loot` box is never taken out of. The chest record keeps every box's contents (`boxList`).
   An extract needs 3 free inventory slots, else the box comes whole; a box that cannot be placed or opened comes
   whole too; an interrupted extract or a box its chest no longer takes becomes a debt (`Debt.contents`, from the
   box's NBT: found by what it holds) that the next withdrawal or unload settles into that chest first. An owed box
   is no Supply source or stow target and is never unloaded or emptied elsewhere (`owedSlots`); a failed put-back
   (chest full, box not found) is kept, said in the reply, and given up after `MAX_DEBT_TRIES` (3), also said. Half a box keeps a big order to few chest trips and a
   whole box in the inventory (one slot) where it is worth a box, and a small order to loose items.
3. **`!build`**: materials count the carried boxes; the runner refills on the ground from a box placed off the
   build's footprint (at most what fits loose with 4 slots free, `Supply.room`), tops up a column's blocks and
   scaffold blocks before pillaring, recovers a box a paused refill left at the start of a run, and stows the rest
   at the end. Never from a column top.
4. **Crops vs food**: `CROP_FOODS` are no longer kept whole. `foodReserve` (64 items) is filled by other food
   first, then crops by food value; `seedReserve` (32) of each `!farm` seed stays; the rest is unloaded. One rule
   (`heldBack`: the throwaway reserve plus the crop / seed reserve) serves the planner and the logistics' box and
   fill steps, so no step packs what the plan keeps.
5. **`!get` stays chest-free**: it never calls `ensure` with `home`.

## What was duplicated, and what was consolidated

| Piece | Before | Now |
|---|---|---|
| place / empty / break / pick up / fetch a left box | `HomeLogistics` private methods | `BoxOps`, used by `HomeLogistics` and `Supply` |
| place-deposit-pickup | inline in `viaSpareBox`, `boxStepRun`, `fillStep` | `BoxOps.putIn` |
| items out of a box | `emptyBox` (unload only) | `BoxOps.takeOut`: unload, `!bring` extract, `Supply.ensure` |
| home stock | `stockOf` in `!bring` | the same `stockOf` in `Supply.available` |
| home route | `HomeLogistics.withdraw` | the same, as `Supply.ensure`'s `home` route |

Left duplicated, on purpose:

- `Stash.viaShulker` (container/stash.ts) keeps its own place / fill / re-pack: its packing order (drop junk
  first, re-pack), the `carveSpots` for mine shafts and its e2e-tuned timing differ from a plain `putIn`. It shares
  the cell rules (`boxSpots`, `carveSpots`). Moving it is the next step once the mine shaft cases have a fake.
- `takeSpare` and `viaSpareBox` each take a box out of a chest window (different targets: a spare for the stash
  step, a spare to fill at once).
- `BringController.hint` calls `stockOf` directly (the same function as `Supply.available`, without a Supply).

## Deferred

- **Mid-path throwaway refill**: navigation (navigator.ts bridging / pillaring), the miner's throwaway checks and
  the fall clutch read the loose inventory only; those files were owned by other tracks this wave. The top-up
  happens before a build and before each column; `Supply.topUpThrowaway` is ready for a pre-job hook.
- **Pre-job top-up for `!get` / `!mine`**: `GetController.run` dispatches synchronously; a hook there needs an
  async step first.

## Consequences

- A small `!bring` costs a box place / break next to the chest (7.8 s for 10 sand vs 2.9 s for a whole box), but
  the box stays at home and the bot carries only what was asked for.
- The home chore no longer reads a supply box near home as a new container (`standing`).
- Tests: unit `supply.test.ts` (7), `supply-recovery.test.ts` (11: the review's failure cases), `build-supply.test.ts`
  (6), `home-crops.test.ts` (4), new cases in
  `home-bring.test.ts` (6) and `bring-commands.test.ts`; e2e `home-supply.test.ts` (4) and the updated
  `home-bring` diamond case on bds-home.

## Measured

e2e `home-supply` on bds-home, 2026-10-31, 4/4 green, 131 s:

| What | Result |
|---|---|
| `!bring dirt 1000`, chest A: 640 loose dirt + a box of 1728 dirt | 2.9 s; the box carried whole, A keeps its 640 loose dirt |
| `!bring sand 10`, chest B: a box of 1728 sand | 7.8 s; 10 sand carried, the box back in B, memory `boxList [{sand: 1718}]` |
| `!build` fill 5 x 3 x 5 cobblestone, 20 loose + a carried box of cobblestone | 75 / 75 placed in 62 s; 55 out of the box (placed off the footprint), the box holds 73, 0 loose cobblestone left, the 16 dirt reserve kept |
| `!unload` with 192 carrots, 64 wheat seeds, 20 cooked beef | 148 carrots and 32 seeds unloaded; 44 carrots, 32 seeds and the beef kept |

## Addendum (2026-12-19)

Rule 5 (`!get` stays chest-free) is replaced by decision 0040's addendum of this date (Track RF42): near home `!get`
asks `ensure` with `home` for one item before it makes the rest (gear plain and loose only).
