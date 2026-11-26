# 0137: Junk is never stored (Track B12)

Date: 2026-11-26. Status: accepted. One new setting, `keepMobGear` (off). Details: [../inventory.md](../inventory.md)
"Junk", [../home.md](../home.md) "Junk is never stored" and "Junk out of the chests"; the room chore is
[0090](0090-room-in-the-inventory.md).

## Context

A long build at a site with home chests stopped for want of room. The fight reflex killed what came at night, the
collect after each fight picked up everything the kills dropped (damaged bows, iron and leather armour, iron swords,
rotten flesh, arrows, phantom membranes), and the unload stored it: the gear rule stores bows, crossbows and every
piece worse than the best of its class, and only the keeper's drop at 36 of 36 ever threw anything away. The site
chests filled, and the build's crafts found no room for their output.

## Decision

1. **One junk rule** (`skills/inventory/junk.ts`, pure). Junk is: the keeper's junk list (never bones or gunpowder,
   never what a running job wants); mob gear (bows, crossbows, swords and armour of the tiers mobs wear or hold) unless
   the piece carries Mending, Unbreaking, Protection or Feather Falling, or is the one plain piece of its class that
   ranks above everything the bot wears and carries there (the unloader's own rank, moved into this module; a bow or
   crossbow: the best one when none is carried or in the home chests); arrows beyond 64 when a bow or crossbow is kept,
   else all; phantom membranes beyond 8 (two elytra renewals), what the home chests hold counted first.
2. **The collect after a fight skips it.** Both collects of the PvE task pass a filter: an item the rule would drop
   again is not walked to. The server hands over whatever lies within reach of the bot, most of a kill's loot already
   during the fight, so the junk of every kind the inventory gained since the fight started is thrown away again
   after the collect.
3. **The unload never stores it.** The plan takes the junk out before the decision table; the unload throws it away
   at its end (`throwAway`: the bot walks clear and never picks up its own throw). The room chore's junk step uses the
   same rule, a piece of mob gear by its slot.
4. **`!unload junk`** takes the junk out of the home chests (judged against the inventory and the other chests),
   throws it away and says how much.
5. **`keepMobGear`** (off) turns the mob gear part off. Needed because an owner may keep mob gear on purpose (armour
   stands, a stock of bows for players, trading); with it on the gear rows behave as before this decision. The default
   is the junk rule, since an off switch is cheaper than chests full of iron swords.

## Consequences

- A plain bow, an iron sword or leather armour from a mob no longer reaches a chest; an enchanted or better piece
  still does, and the bot's own better gear is never junk.
- The arrow and membrane caps are chosen numbers, not measured needs.
- A bot with an armour slot empty that takes a junk piece for it out of a chest puts it on (better than none); it is
  then worn, not thrown, and not counted.
- A build's own collect after a fight (`skills/build/runner.ts`) does not pass the filter yet; its picks are dropped
  by the room chore or the unload later.
