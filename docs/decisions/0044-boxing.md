# 0044: Boxing at the chests, the owner's `bot_loot` boxes, packing priority (wave 11, Track AV)

Date: 2026-10-30. Status: accepted. Details: [../home.md](../home.md) "Boxing at the chests (Track AV)".

## Context

The owner named the shulker boxes they give the bot `bot_loot` and asked that the bot keep those. For
unloading: when a chest is full of empty shulker boxes, the bot can find that chest, load items from a
full chest into a box, break the box and put it back in the chest (a large amount of sand will not fit in
one chest that is already partly full of sand, so an empty box can take it). Later the owner asked what
happens when the bot carries five boxes and is asked for five boxes' worth of sand after it has started
filling some of them with other items: would it put those back down and prioritise the sand?

## Decision

1. **Named boxes** are recognised by the item NBT's `display.Name` (verified on BDS 1.26.60:
   `extra.nbt.nbt.value.display.value.Name.value`, a string with colour codes kept; naming keeps the box's
   `Items`). The name is the setting `keepBoxName` (default `bot_loot`), compared without case, colour
   codes and surrounding spaces. A named box is never unloaded, stored, used for boxing, a spare, or dropped
   by `!drop all` / `!drop items`; the stash step fills it first; `!unload` empties it into the inventory
   and unloads its items; the bot keeps it. The fireworks box (Track AU) is checked first and keeps its rule.
2. **Box steps** in the unload plan (`UnloadPlan.steps`, kind `box`): a kind whose chests (rule 1: the
   chests holding it loose or in boxes) cannot take what the bot carries, with a spare empty box known
   (carried, else in a chest: `ChestRecord.boxes.empty` counts unnamed empty boxes only), gets a box at the
   chest holding most of it: its loose stacks first (27 slots freed for 1), topped up with the bot's own
   stacks, the box stored back in that chest. The planner simulates it, so the deposits after it go to the
   same chest; kinds with a home claim their room before the label / emptiest rules. At most 4 box steps a
   run; a failed step plans that kind without boxing for the rest of the run.
3. **The `compact` hook** (Track AW, crafting into blocks): `UnloadPlan.compact` (`{kind, count}[]`) and
   unloader.ts `setCompactRunner(fn)`: the logistics calls the installed runner once, under its serial
   lock, before the chest trips, and puts its reply fragment (`compacted 27 raw_iron into 3 raw_iron_block`)
   into the `!unload` reply; without a runner nothing changes. The logistics crafts nothing itself.
4. **Packing priority in the stash step**: junk that is no building block (`DROP_FIRST`: the keeper's junk, snowballs, kelp, seagrass, vines; not bones, seeds, flint, feathers, arrows) is dropped before a box is filled and never boxed; the box takes the job's
   produce, then other items of value, filler blocks (cobblestone, sand, ...) last and only when no produce
   waits. A box that already holds stash junk the job does not want while produce waits is re-packed: the
   junk taken out stack by stack into a free inventory slot (always with a second slot free), the produce
   fills the freed slots, the junk is dropped (`re-packed 1 box: dropped 1280 junk, boxed 20 stacks of sand`).

## Consequences

- Filler blocks are boxed last instead of dropped first (the get-stash regression boxes 27 stacks of
  cobblestone while getting coal, as before). The owner's wording was "drop the junk"; rotten flesh and
  string are dropped, cobblestone is kept and boxed only after the produce.
- A re-pack needs one free inventory slot besides the placed box's; with the inventory completely full the
  box is not re-packed (the survival keeper's own full-inventory drops raced the takes on bds-home).
- The home chore ignores the block updates of the stash step's own box cell (`Stash.boxAt`) while the step
  runs: its box was read as a new container and its window closed under the stash step. A container the
  owner places meanwhile is still read.
- Other behaviour changes of this track:
  - the throwaway reserve of the unload plan is the `throwawayMin` setting (was a fixed 16; default 16);
  - `unloadableStacks().fullBoxes` (the autoUnload trigger) leaves the fireworks box out;
  - rule 1 treats a chest holding the item only inside full boxes as its home;
  - `!unload all` empties full boxes through `placesExactly` / `boxToHotbar`: a box in the main inventory
    behind another box of its colour makes the bot walk to the nearest chest first to move it to the hotbar;
  - the deposit order puts the kinds with a home (rule 1) before the others, so they claim the room first;
  - a box broken by someone else while placed is picked up without a dig;
  - re-pack junk is thrown from the job's spot, looking up and away from the box cell;
  - `!bring` does not count the bot_loot and fireworks boxes as boxes already carried.
- Two later steps on the same machinery (rules in [docs/dev/home.md](../dev/home.md) "Boxing"): a full box's worth of
  one item carried (loose plus in the bot_loot boxes) is filled into a spare and stored ("Full boxes from what the bot
  carries"), and a home chest's own 27 full stacks of one item are boxed in place, also as the idle chore's `tidy` job
  ("Full boxes out of the chests").

## Measured

e2e `home-boxing` on bds-home, 2026-10-30, 6/6 green in two gate runs, 137 to 147 s per run:

| What | Result |
|---|---|
| (a) a full chest of cobblestone (27 stacks), 10 stacks carried, spares 4 blocks away: the box step (take the spare, take 25 stacks, place, fill 27, break, pick up, store) | 12.5 to 14.5 s, **1 round** (25 stacks out: the inventory's 25 free slots plus 2 own stacks fill the box); the whole `!unload` 14.3 to 16.4 s, 62 requests (66 shared), 5 chest trips |
| (b) 17 stacks of sand in the chest (10 free), 20 stacks + a bot_loot box of 27 stacks carried | 2 box steps of 10.0 to 11.6 s and 14.1 to 14.4 s, 1 round each (13 and 6 stacks out of the chest); the whole `!unload` (with emptying the named box) 36.7 to 38.7 s, 116 requests, 8 chest trips; the chest then holds 2 boxes (1728 each) + 10 stacks |
| (d) the stash step into the named box (27 stacks of cobblestone) | 3.8 s |
| (f) re-pack: 20 stacks of rotten flesh out, 20 stacks of sand in | 10.4 to 13.5 s for the stash step, 40 requests (20 takes, 20 deposits) |
| (e) a full chest, no spare | 0.2 to 0.3 s (no walk), the reply names what is left and why |
| before the fill was planned again per pass | 1 of 3 runs needed a second round: the survival keeper moved a stack during the fill (26 of 27 stacks went in) |

## Measured: full boxes

e2e `home-boxing` cases (g) and (h) on bds-home, 2026-10-30, 2 runs each:

| What | Result |
|---|---|
| (g) 4 bot_loot boxes of 10 stacks of cobbled deepslate + 2 loose stacks: the fill step (spare out of the box chest, 3 takes of 1600 deepslate out of the boxes, 1 fill of 27 stacks, store) | 23.2 / 25.7 s; the whole `!unload` (with emptying the 4 boxes' rest and the deposits) 42.6 / 46.3 s |
| (h) 30 stacks in a double chest, the bot carrying none: the tidy step (1 round of 27 takes) | 8.8 / 9.0 s; the whole `!unload` 9.2 / 9.4 s |

## Open points

- Re-pack junk dropped at the box cell was picked up again: the bot walked back over it and took 448 to 512 of 1280
  rotten flesh in 2 of 3 runs. The bot now walks back to the job's spot first, looks up and away from the box cell,
  then drops it: 1280 of 1280 on the floor in the review rerun. A job that later walks over the spot may still pick
  some up (the keeper drops it again when the inventory fills).
- `!unload` empties a named box only when the inventory has 2 free slots; a run that starts with a full inventory
  deposits first and empties the box in the next pass (up to 6 passes).
- The `!unload` reply lists every deposit; past 256 characters (the chat limit) it becomes `unloaded: 14 stacks into 3
  containers`.

## Addendum (2026-12-08): a spare taken for a failed step goes back (Track RF5)

On the live world the bot carried a second empty shulker box after an unload, with no line saying it took one. The
unload's tidy step had taken a spare out of a chest, and its place failed (the hotbar was full of kept items, and
another box of that name sat earlier in the inventory); the step's put-back matched only a box holding the item, so
the empty spare stayed carried. Decided: a box step or an overflow fill that took a spare out of a chest and did not
store it full puts one empty box back into that chest and logs it; when it cannot, the unload's line says the box was
kept and why. A step whose hotbar is full of kept items after the room is made takes no spare (it could never be
placed). The bot's own carried spares stay as they were. Measured: unit (home-logistics.test.ts, 4 cases, all fail on
the base source). Details in [../dev/home.md](../dev/home.md) "The box step".
