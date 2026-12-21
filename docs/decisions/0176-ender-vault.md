# 0176: The ender vault: the bot's ender chest kept as shulker boxes by theme

Date: 2026-12-18. Status: accepted. Track EV1 ([../home.md](../home.md) "The ender vault", [../dev/home.md](../dev/home.md)
"The ender vault"). Three settings: `autoVault` (off), `vaultKit` and `vaultMendingElytra` (off). No new dependency.
Builds on decision 0175 (the bot's ender chest).

## Context

The bot's ender inventory belongs to the bot alone, survives its death and opens from any ender chest. Decision 0175
made it a place for loose items of value. With 27 slots that fill fast, and with the bot's death or a long trip being
the times it needs things most, the slots are worth more as shulker boxes: one box holds 27 stacks, and a box can be
taken out where the bot is. The carried ender chest can only be picked up again with a Silk Touch pickaxe, which the bot
did not have and could not make.

## Decisions

1. **One shulker box per theme, the rest bulk.** Themes: `emergency` (a full armour set, sword, pickaxe, axe, shovel,
   food, throwaway blocks, a water bucket, torches), `rockets`, `elytras` (spares; a Mending elytra only with
   `vaultMendingElytra`), and `bulk` (empty boxes to swap for full ones away from home). The target is the `vaultKit`
   setting, editable by chat and the panel; the emergency box is limited to 27 stacks.
2. **A ledger, read on every open.** The ender memory keeps each box's contents from its NBT; the vault's own labels
   (slot to theme) are kept with it in `ender.json`. An unlabelled box takes the theme its contents say. Boxes are not
   renamed on an anvil (levels and a trip for a name only the bot reads).
3. **What fills it.** Only what the kit names, out of the bot's surplus over its own reserves and the loose stacks of
   the chests at home; never a box's contents, never a machine's chest (a hopper smelter), never what a build keeps,
   never a named box, never an enchanted armour piece or tool (the emergency kit is plain). `!vault fill` fills it now;
   the idle chore (`autoVault`, off until a Realm check) fills it at home only, by day, idle, with no threat, a step at
   a time, interruptible, never a walk off.
4. **The uses.** After a death with no gear: the emergency box out at an ender chest at home or known near, the armour
   worn, the box back. A flight short of rockets after crafting: rockets out of the rocket box. A full inventory away
   from home: the full carried boxes into the vault and an empty bulk box out, before the loose ender step and after
   each box step (up to 3 swaps a stash). Every box moves through the existing box code (`BoxOps`) and the ender session.
5. **The Silk Touch pickaxe.** `!get silk_touch_pickaxe` (and the chore once) puts a Silk Touch book from the chests at
   home on a diamond pickaxe without Fortune from there at the anvil by home (4 levels), crafting an anvil only when
   none stands near and iron is plentiful (62 ingots' worth). No enchanting table and no librarian: without a book at
   home, `!vault status` and the panel say so. Nothing but the book and the pickaxe goes on the anvil; the elytra never
   does. A carried Silk Touch tool is the dig's last choice, so blocks drop as before.
6. **Out of the owner's reach.** What goes into the vault is the bot's: no player can open another player's ender
   slots. Only `!bring <item> from ender` brings it out (a box whole by `!bring shulker_box from ender`). The docs say so
   where the vault is described.

## Consequences

- The kit a death costs is back on the bot at the first ender chest near its respawn, with no trip home.
- A job far from home fills boxes and leaves them in the vault instead of walking home; the step order is the chest,
  the vault swap, the loose ender step, junk drops, the box step (with the swap again), the trip home.
- The chore ships off; it is turned on after a Realm check with the owner's home (its books may hold no Silk Touch one).
- Later: a bank vault (the vault holding what the bot keeps for the owner, browsable) is not built.

## Addendum (2026-12-18): the re-kit comes before the chores (Track RF36)

On the Realm (check 36, keepInventory off for it) the food chore hunted bare-handed for 2 minutes right after a
respawn by home, and the re-kit then judged the ender chest from where the hunt ended: none near, no re-kit, nothing
said. Decided:

- After a death that lost the bot's things the trip home, the pick-up of its own drops near the spot and the re-kit
  come before every chore (food, bow kit, unload, farm, mend); the chores wait until the re-kit has run or said why not
  (tasks/after-death.ts, at most 6 minutes). A hunt with no weapon and no armour is no longer the first thing it does.
- The ender chest is judged from the body, from home and from the respawn point, walked to, and judged again there.
  A re-kit that still cannot run is said once, when the vault holds an emergency box.
- Its own drops come first while they lie within 8 blocks of the spot and the bot is within 32 of it; the re-kit then
  fills only what it still lacks of what it had.
- The fill opens no chest whose read holds only enchanted pieces of a plain need's kind (7 of 18 withdraws took
  nothing on the Realm), takes food from the bot's own surplus over its food keep first, and says `only in boxes at
  home` for a kind the home holds only in boxes. It still never opens the owner's boxes: a box of rockets is the
  owner's store, and taking out of it would need the same rules as a build's boxes (never a named box, never the
  flight kit's); that stays later work.
- `!get silk_touch_pickaxe` says plainly that no Silk Touch book is at home when the books read have none, and the job's
  away note carries that reason.

## Addendum (2026-12-18): a Silk Touch pickaxe with no book at home (Track ST1)

`!get silk_touch_pickaxe` with no Silk Touch book at home now makes Silk Touch at an enchanting table (decision 0163
addendum): the plan and its price are said first, then the table by home is used, or the bot's own enchanting corner is
set up, and books are rolled until Silk Touch, up to `silkRollLevels` levels. A Silk Touch book at home still goes first
(the anvil path, 4 levels). The vault chore does the table path by itself only with `silkByTable` (off) on, as a chore
that spends levels and sets blocks down should be checked on a Realm first; the command works regardless. The vault's
line without a book says what makes one: `(!get silk_touch_pickaxe makes one at an enchanting table)`.

## Addendum (2026-12-19): the Silk Touch pickaxe is kit, the chore over penned mobs (Track RF42)

On a Realm (check 40) the idle unload stored the bot's Silk Touch diamond pickaxe (a netherite pickaxe outranked it)
and left its carried ender chest with nothing to pick it up; `!vault status` then said `Silk Touch pickaxe: none` with
the pickaxe in a chest, and `!get silk_touch_pickaxe` planned a new one. The vault chore had no attempt in 13 minutes
with a gap `!vault fill` filled in 6 s, then held 16 more on a drowned killed long before. Decided:

- One Silk Touch pickaxe is always kit, whether or not an ender chest is carried: the unload never stores it (of
  several, the one with the most uses left stays). Keeping it only while an ender chest is carried would store it
  whenever the chest stands placed or is used up, and the next ender chest would again have nothing to pick it up.
- A Silk Touch pickaxe in the chests at home is taken back before one is made (`!get silk_touch_pickaxe`, the vault
  chore), counted in `!vault status`, and the home chore takes it back by itself while an ender chest is carried. Of
  several, the cheapest kind first and one with no Mending first, so an owner's Mending pickaxe is taken last.
- The home chores' threat rule probes every mob it asks about (the guard's probes as a queue), times a mob no probe
  answers out after 15 s (then it holds only within 6 blocks and in sight), and names the mob it waits for; the vault's
  `not now` gives way when nothing is due.
- `only enchanted at home` is said for a plain need whose kind lies at home only enchanted.

## Addendum (2026-12-19): the rockets box filled with rockets the bot makes (Track RF47)

On a Realm (check 42b) the rockets theme sat at 112/256 for good: every rocket at home was in the owner's boxes (the RF36
addendum: a box of rockets is the owner's store and stays closed), and the 64 the bot carried were its own reserve; the
home held about 63 000 gunpowder and 318 paper loose. The owner's idea: the vault keeps a rocket supply of its own as
an emergency store. Decided:

- When the rockets box is short after the bot's surplus and the loose rockets at home, the fill crafts the rest with
  `!rockets`'s chain (decision 0097: 1 paper and 1 gunpowder for 3, paper from sugar cane at a crafting table when the
  paper is short) and puts them in as any rocket. The materials are the loose stock of the chests at home and what the
  bot carries beyond its own; never a box's contents, a machine's chest or a kind a build keeps.
- The flight kit's own batch stays: ceil(`fireworksKeep` / 3) paper and gunpowder (decision 0097 point 8) are never
  crafted away from the carried and home stock together, and its carried part stays carried, so the bot can still make
  its own rockets. Its carried rockets never go in beyond the surplus over `fireworksKeep`.
- A step makes the box's short at most (rounded up to a whole craft), as much as the inventory has room for, within
  3 minutes. Paper is the scarce input on the Realm (318 against 63 000 gunpowder), so `!vault status` names what
  limits the make (`paper: 12 left`); with none to make the vault's reason says why (`rockets: only in boxes at home,
  none to make (paper: none at home)`).
- A craft that made nothing is logged once and not tried again for an hour (as a take from home that gave none), with
  the wait in `!vault status`. The chore (`autoVault`) and `!vault fill` both make them; the chore logs one line
  (`vault chore: made 144 rockets for the rockets box (48 paper, 48 gunpowder)`).

Measured: unit `bot/test/unit/rf47.test.ts` (14 cases; it cannot load on 5bd91b38, which has no vault-rockets module).
e2e `home-vault-rockets` on bds-home (BDS 1.26.60.6; 128 paper, 128 gunpowder and an empty box loose in a chest, an
owner's box of 1 728 rockets in another, the bot carrying 64 rockets, 22 paper and 22 gunpowder): with `autoVault` on
and the kit `rockets 96` the chore's first pass read the ender chest and logged `vault chore: read my ender chest; made
96 rockets for the rockets box (32 paper, 32 gunpowder)` 13.6 s after the setting (the craft 0.6 s, 2 batches); the
chest kept 96 of each, the owner's box was never opened, the bot still carried its 64, 22 and 22. With the paper gone
and the kit `rockets 192`, `!vault status` said `vault: rockets 96/192: none to make (paper: none left over my own 22)`
and `!vault fill` `vault: rockets: only in boxes at home, none to make (paper: none left over my own 22); rockets
96/192`, nothing crafted. 2 of 2 cases pass in each of 2 runs; on 5bd91b38 both fail (the chore only read the ender
chest and stayed at `rockets: only in boxes at home`).
