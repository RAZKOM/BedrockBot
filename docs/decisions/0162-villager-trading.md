# 0162: Villager trading: offers read from the trade window and remembered, the best offer chosen, villagers never hit

Date: 2026-11-30. Status: accepted. It uses a job's result of [0150](0150-how-a-job-ended.md), the roles of
[0155](0155-roles-and-panel-sign-in.md) and the supply layer's route to the home chests (the one `!bring` uses). No new
setting, no new dependency. Details are in [../trading.md](../trading.md) and [../dev/trading.md](../dev/trading.md).

## Context

The bot could not trade. An owner who wanted bread for emeralds, or emeralds for a stack of wheat, had to walk to a
villager and do it by hand, and nobody knew which villager sold what without opening each one. Nothing stopped a fight
from turning on a villager or an iron golem: the reflex left them alone, but the guard took a neutral mob that hit the
bot for a threat (an iron golem defends its village), and `!kill villager` was obeyed.

## Decision

1. **Read the window a player reads.** A right click on the villager (the click that feeds an animal, never an attack)
   opens its trades; the server's `update_trade` lists every offer of every level with its price, its goods and its
   uses. The bot keeps each villager's offers by its unique id, with where it stood, its workstation when one is
   next to it and when it was read, in a file per server in the config folder (`trades/<server>.json`).
2. **`!trades` answers from memory** with the age of what it says (`read 2 min ago`); `!trades near` walks up to each
   villager within 24 blocks and reads it first; `!trades <waypoint>` lists those near a place.
3. **`!trade <item> [n]` buys from the best offer known**: the fewest emeralds an item, then the nearest villager.
   `!trade sell <item> [n]` sells to the one paying best. When none is known it reads the villagers in view first. The
   payment comes from the inventory, then the carried shulker boxes and the chests at home (the supply layer; `!get`
   never takes from chests). One villager a command; it trades until it has `n`, the offer runs out or the payment
   does, and says done, partly done with why and what to do, or failed.
4. **Careful in a village**: the walks to a villager never dig, never place, close the doors they open and plan around
   falls onto farmland. Villagers, wandering traders and iron golems are never a target: no fight, no reflex, no
   guard, and `!kill` refuses them (`PROTECTED_TYPES`).
5. **Roles**: `!trades` (memory) is everyone's; `!trades near` and `!trade` are a member's.

## Consequences

- The book can be wrong: a villager restocks, levels up or loses its job between readings. Each trade reads the window
  again first and the window wins; a refused trade marks the offer used up.
- Payment left in the trade window's slots is lost when the window closes (measured), so every session takes it back
  before it closes and reads the inventory from the server after.
- The panel has no trade list of its own (its page budget has no room); `!trades` runs at once there as a read-only
  command.

## Addendum: the Mending kit

Context: Mending gear was bought and put on by hand. Nothing said which of the bot's gear had Mending outside what it
carried, which librarian sold the book or for how much, and a Mending book put on by a careless name could land on the
wrong item, carry other enchantments with it, or meet an anvil that says "too expensive" after the emeralds were spent.

Decision: `!mending` ([../trading.md](../trading.md) "A Mending book for your gear") is built from the parts that
exist: the trade book for the offers and the trade code's own buy, the supply layer for the emeralds, the items and the
books, `!repair`'s anvil. No new rule beyond these:

- Every check is made before anything is bought or moved: the item can take it (it wears out, has no Mending, no
  Infinity), the anvil's cost (`combineOp`, the book as the sacrifice) is under 40 and within the levels, the emeralds
  and the plain book of the price are there, an anvil is within 48 blocks. The refusal says the cost or what is missing,
  with what could be sold for the emeralds from the trade book.
- A book with Mending alone is spent; one with more on it only when the owner says `extra`, and the reply names what
  else would go on. Just before the anvil the slots are checked again: the item without Mending and the book with
  exactly the chosen enchantments.
- Never an item in a box or with a kind a build uses (`buildKindsOf`); `slot <n>` is the owner's (decision 0155).
- The chest records keep, per name, how many loose items had Mending when read (`ChestRecord.mending`), so the status
  can say so for the chests at home; a record read before says "not known yet".
- An elytra that has Mending already gets no book: the reply gives `!repair`'s ways when the levels and the material
  allow, else experience (`!mend elytra`).

Measured on bds-world (BDS 1.26.60; the mending e2e, a fresh area, librarians summoned next to a lectern with
`minecraft:become_librarian` and read by the bot): a librarian selling Mending at the level it had reached came after
24, 62 and 102 summoned (99, 259 and 429 s; the books on offer are drawn at random: 180 books in one run's 102, 3 of
them Mending and 1 of those at the novice level); `!mending iron_pickaxe` (n = 2) with the price (36 and 26
emeralds), a book and level 30 bought the book, walked to the anvil and put it on in 1.9 s from the post to the end
line both times (`... for 2 levels (level 30 -> 28) and 36 emeralds (the book from a librarian); the anvil is
intact`); the server then held the pickaxe and no emeralds, book or enchanted book, and a /testfor found the bot at
level 28; `!mending status` read Mending on the pickaxe; again: `my iron pickaxe has Mending already` in 0.2 s; one
emerald short: the missing line at once, nothing spent.

Open points: no Realm run and no real village; the book from a box or the chests at home, a worn piece, `all` and the
elytra's line are run on fakes only; a chest record keeps counts by name, so the bot learns which home item has Mending
only when it takes it out.
