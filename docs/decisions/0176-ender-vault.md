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
