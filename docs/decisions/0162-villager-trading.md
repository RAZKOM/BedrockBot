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
