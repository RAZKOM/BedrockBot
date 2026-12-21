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
- A build's own pickups (`skills/build/runner.ts`) pass the same filter (`buildPickupFilter`, the build's items
  protected), added after this track.

## Measured

e2e `home-junk` on a flat, peaceful test server, 2026-11-26, 3 runs in a row of 3 cases each, all green; the counts of
one run:

| Case | Seen |
|---|---|
| a pig killed by `!kill pig 1` beside a mob's loot (a plain iron sword, a leather chestplate, 5 rotten flesh, 6 arrows, coal, bones, gunpowder); a diamond sword carried, no armour worn | the coal, bones, gunpowder, porkchop and the leather chestplate (put on) taken; the junk picked up with them thrown away again (`picked up junk with the drops (1 iron_sword, 5 rotten_flesh, 6 arrow)` in 2 runs, without the arrows in the third); on the ground after: the iron sword, the 5 rotten flesh, the 6 arrows, none carried; the kill done in 9 to 10 s |
| `!unload` at home with a diamond sword, a plain and a Mending iron sword, 20 rotten flesh, 5 string, 30 arrows (no bow), 12 membranes, coal, bones | the chests gained 16 coal, 6 bones, 8 membranes and the Mending sword only; `threw away 1 iron_sword, 20 rotten_flesh, 5 string, 30 arrow, 4 phantom_membrane (junk)`, all of it on the ground, none carried; 8.8 s |
| `!unload junk` with 128 rotten flesh, a plain iron sword, 12 string, a leather and a golden chestplate (an iron one worn) and 12 more membranes in 3 chests | `threw away 12 string, 1 leather_chestplate, 1 golden_chestplate, 128 rotten_flesh, 1 iron_sword, 12 phantom_membrane (from 3 chests), 155 in all`; left in the chests: the Mending sword, 8 membranes, the coal and bones; 14.2 s |

Before the throw after the collect, the iron sword and the rotten flesh were carried after the kill; with the throw
judged by the collect's own count (what it gained) 3 of 3 runs still carried some, because the bot had picked them up
during the fight: in each passing run the collect's count held none of the junk (in one, nothing at all). The first
clean-up, with no chestplate worn, took the leather chestplate out and the bot put it on (better than none), so it was
neither thrown nor counted.

## Addendum (2026-12-07): phantom membranes while an elytra is owned (Track RF4)

On the live world the home unload threw 2 phantom membranes away as junk: the surplus over `MEMBRANE_KEEP` (8), with
240 at home counted first. Membranes are the elytra's renewal material (decision 0121), and they are scarce: phantoms
come only to a player who has not slept. Decided: while the bot owns an elytra (worn, carried, in a carried box or in
the home chests: junk.ts `ownsElytra`), no phantom membrane is junk; the unload stores them like any other item, and
the collect after a fight picks them up. With no elytra the cap stays. Details in [../inventory.md](../inventory.md)
"Junk" and [../dev/inventory.md](../dev/inventory.md) "The junk rule".

## Addendum (2026-12-08): the pickup judges as the unload, copper is mob gear (Track RF5)

On the live world mob gear was picked up after fights and carried for hours: a copper helmet, a bow and its arrows.
The bow was listed among the bot's tools in `!inv` and as a piece without Mending in `!mend status`. Three causes: a
copper helmet was no mob gear (copper armour and the copper sword came with Bedrock 1.21.110); the collect after a
fight judged its loot against the inventory alone, so the first bow was the one bow kept, while the home chests held
one and the next unload would have thrown it; and the status lines named every carried tool. Decided: copper armour
and the copper sword are mob gear (ranked between stone and iron); the pickup and its throw judge with the same view
as the unload (the home chests read and the carried boxes), and a player's things fetched by `!recover` are never junk
there; a bow or crossbow the bot does not use is not named as its gear in `!inv` or `!mend status`. Kept: a bow is
still kept when none is carried, boxed or at home (the unload stores it), and anything enchanted is never junk.
Measured: unit (inventory-junk.test.ts, 6 cases, all fail on the base source). Details in
[../inventory.md](../inventory.md) "Junk" and [../dev/inventory.md](../dev/inventory.md) "The junk rule".

## Addendum (2026-12-09): the unload says what left the inventory, and a throw is not walked over (Track RF6)

On the live world an unload said `threw away 1 spider_eye, 3 arrow (junk)` and both were carried again 8 minutes
later: the throw was real, but the walks keep off a throw for 2 minutes only and a `!goto home` 161 s later went
over the stacks. Another unload kept 4 rotten flesh and 1 string, both junk: the keeper had dropped them at the
bot's feet (a full inventory, at the start of a walk) and picked them up again, and the home throw skips any kind
that came back after a throw within 8 blocks and 2 minutes, saying nothing.

Decided: the walks keep off the bot's own throws for as long as the stacks lie (`THROWN_KEEP_MS`, 5 minutes); the
unload's line counts what left the inventory (the count before minus after, never more than asked) and names what
came back; the home throw skips a kind only when a throw that walked away from it came back (a drop at the feet does
not count), and says so in the line (`kept 4 rotten_flesh: it came back after the last throw here`). Measured: unit
(thrown.test.ts, the new cases fail on the base source). Details in [../dev/inventory.md](../dev/inventory.md)
"A drop stays dropped".

## Addendum (2026-12-09): plain bows of one kind combine (Track RF11)

Skeleton fights fill the inventory with worn bows, and the rule kept one and threw the rest, uses and all. Decided:
before a junk throw the spare plain bows are joined into the kept plain bow in the 2 x 2 crafting grid while it is
worn (the game's grid repair, a multi recipe: both bows' uses left and 5 % of the whole), and only the rest is
thrown. A join loses every enchantment, so an enchanted bow is never joined, as the kept one or as a spare. A plain bow
on the ground is picked up while the kept one is worn. Checked on BDS first (e2e bow-combine.test.ts on bds-core: the
server takes the join and the wear is as predicted, 3 of 3 pairs); unit rf11.test.ts W5 fails on the base source.
Details in [../dev/inventory.md](../dev/inventory.md) "Bows of one kind combine".

## Addendum (2026-12-09): spare bows join each other (Track RF12)

With a bow in the home chests every carried bow is a spare, so no kept one took the joins and two worn plain bows were
thrown whole on the Realm. Decided: with no plain bow kept, the spare plain bows join each other, into the least worn,
before the throw; the joined bow is then judged as any. An enchanted bow is still never joined. Unit rf12.test.ts F4
(fails on the base source).

## Addendum (2026-12-18): only mob loot is junk (Track RF36)

On the Realm (check 36) the rule threw away the bot's own crossbow twice (the unload at home, then the farm's deposit
trip: it despawned) and, after a re-kit from the vault, the emergency kit's golden chestplate, chainmail helmet and
iron sword: each was spare against what the home chests hold. B12 meant the worn, plain bows, crossbows, swords and
armour a kill drops and a collect picks up. Decided: mob gear is junk only when the bot picked it up from the ground and
it was not its own (not its own throw coming back, not a stack its own death dropped); everything else it carries is
its own and never junk (skills/inventory/owned.ts `LootMarks`, as the rule's `keep`): what it carried when it started,
took out of a chest or its vault, crafted. A name the vault's emergency box lacks is never junk while the vault is in
use (`protect`). An enchanted piece was never junk and stays so. After a restart every piece carried counts as its
own. Details in [../dev/inventory.md](../dev/inventory.md) "Own gear and loot"; unit rf36.test.ts, e2e
home-after-death.test.ts (both fail on 961aac72).
