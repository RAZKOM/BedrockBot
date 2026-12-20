# Room in the inventory

The bot keeps at least 4 inventory slots free when it is idle, so the ore it digs, the loot of a fight and its own
shulker boxes are never left on the ground. It frees room the way a player would, without losing anything of worth.

## What the bot does

When the bot is idle (no command running, nothing else going on for 3 seconds, no hostile within 12 blocks) and has
fewer than 4 free slots, it frees room one step at a time until 6 are free, cheapest step first:

1. **Merges** split stacks of the same item (`inventory: merged 7 cooked_beef (slot 28 -> 5)`).
2. **Drops junk** ("Junk" below), away from home only.
3. **Moves rockets** beyond two stacks (128) into its fireworks box.
4. **Boxes loot** into a carried shulker box (a `bot_loot` box first, then one it filled earlier, then an empty one),
   away from home only. It never mixes your boxes: a box holding something else, or with another name, is left alone.
   Torches, buckets, bone meal, the crafting table and ender pearls stay loose.
5. **Compacts** redstone, lapis and emeralds into blocks when a crafting table is within reach, away from home only.
6. **Drops stone** beyond 64 of each kind (cobblestone, dirt, gravel, sand, deepslate, andesite and the like:
   `dropStone`), away from home only. It never drops what a `!get` of the last hour was getting.

It never drops or boxes its tools, armour, food, the flight kit, its 16 throwaway blocks, its milk and rocket reserves
or its elytra. When it drops something it turns to open ground, throws it and walks a few blocks away, so it does not
pick it up again.

**At home**, with chests known and `autoUnload` on, it only merges and moves rockets; the unload puts the rest away
when fewer than 4 slots are free ([home.md](home.md) "The automatic unload"). Spare empty shulker boxes beyond one go
back to the chest of spares by themselves.

Any command interrupts a step at once; the rest waits for the next quiet moment. A step that failed is not tried again
for 5 minutes; a pass that freed nothing waits 2 minutes.

**A full hotbar.** When a job needs an item from the main inventory and every slot is taken, the bot swaps it with
the least useful hotbar item in one move, so a build or the farm keeps working at 36 of 36.

## What you see

- In the log: one line a step (`inventory: 294 firework_rocket into the fireworks box`, `inventory: boxed 19 bone, 17
  redstone into the shulker box in slot 18`, `inventory: dropped 448 cobblestone (dropStone 64)`) and one a pass
  (`inventory: 0 -> 8 slots free in 14.2 s: ...`).
- In chat: one line a pass that boxed loot or dropped stone, at most every 10 minutes. Merges, junk and rockets are not
  said.
- With fewer than 4 free and nothing left to do, it asks, at most once an hour (a minute after your last command at the
  soonest, and not again when only the count of free slots changed): `inventory: 2 slots free and nothing I
  may drop or box; I know no chest at home: a chest within 16 blocks of it (then !chests scan) would let me unload; or
  give me an empty shulker box`. With chests known it says `I unload when I am home (!unload there)` away from home,
  and at home `the chests at home take none of what is left (!unload says what stays)`.
- `home chore: I keep 4 spare shulker boxes: I know no chest of spares at home (a chest holding an empty shulker box,
  or one labelled boxes or shulkers; then !chests scan)`, or `... the chest of spares at home is full`: said once.

## Junk

Junk is what the bot throws away instead of carrying or storing it:

| What | Junk | Kept |
|---|---|---|
| drops | rotten flesh, poisonous potatoes, string, spider eyes | bones and gunpowder; anything a running job wants; at the home unload, one the home chests hold 64 or more of (your stock) |
| mob gear | bows, crossbows, and wooden, stone, copper, golden and iron swords and leather, chainmail, copper, golden and iron armour, worn or not, that the bot picked up from the ground (a mob's drop) | a piece with any enchantment; every piece of the bot's own: what it carried when it started, took out of a chest or its vault, crafted, or picked up again from its own death drops or its own throws; a piece its vault's emergency box lacks (a helmet while the box has none); a piece better than everything the bot owns for that use (worn, carried, in its boxes, in the home chests); one bow when none is carried, boxed or stored; a player's things fetched by `!recover` |
| arrows | all of them with no bow; beyond 64 with one; none with `mobBow` on | up to 64, counting the home chests |
| phantom membranes | beyond 8, and only when the bot owns no elytra | all of them while it owns an elytra (worn, carried, boxed or at home): the unload stores them; else 8, counting the home chests (two elytra repairs) |

Diamond and netherite gear, tools, the shield, the trident and the elytra are never junk.

- After a fight the bot does not walk to junk on the ground, and throws away junk it picked up with the loot (`pve:
  picked up junk with the drops (...): throwing it away`; a spare bow joined into the kept one is said so: `joined 1
  bow into the bow kept`). A spare is joined only while the join pays: the kept bow worn, or little of the spare's uses
  lost past a new bow's. It judges the loot the way the unload at home does: a bow is junk there when the home
  chests or its boxes already hold one, and the arrows with it. With `mobBow` on a spare plain bow with half its uses
  or more is kept and stored as the bow kit's join stock while the home chests hold fewer than 48 bows.
- A plain bow or crossbow the bot carries is not its gear: `!inv` does not list it among the tools, and `!mend status`
  does not name it among the pieces without Mending. With `mobBow` on ([pve.md](pve.md) "The bow") the best bow carried
  (one that is not worn before a worn one) is never junk, and no arrow is, carried or in a chest, whatever bow is
  carried and however many the home chests hold; the unload keeps the bow and about 64 arrows and stores the other
  arrows; arrows on the ground are picked up until 64 are carried, and near home a bow and arrows it lacks come out of
  the chests (a worn plain bow gets plain bows from the chests joined into it, as the spares are); other bows are judged
  as before.
- Away from home it drops junk when its inventory is nearly full.
- At home `!unload` throws junk away instead of storing it: `...; threw away 40 rotten_flesh, 1 iron_sword (junk)`.
- `!unload junk` takes the junk out of the chests at home ([home.md](home.md) "Junk out of the chests").

`!set keepMobGear on` keeps the mobs' bows, swords and armour.

## Settings

| Setting | Default | What it changes |
|---|---|---|
| `dropStone` | 64 | of each stone-like block keep this many, drop the rest (idle, away from home, under 4 free); 0 = never |
| `keepMobGear` | off | on: the bows, swords and armour mobs drop are never junk (kept and stored) |
| `stashShulker` | on | off: no carried box is set down for loot |
| `stashEnder` | on | off: the stash step never puts loot into the ender chest ([home.md](home.md) "The ender chest") |
| `autoUnload` | on | unload at home when idle, also below 4 free slots |

## Test inventories: `!test inv`

On a world with cheats on where the bot is an operator (a copy of your world, a test server), with `!set testMode on`,
the bot can fill its own inventory to show what it does with it, and put everything back afterwards:

| Command | What |
|---|---|
| `!test inv full` | every free slot filled: food, drops and odds in part stacks, then full stacks of stone-like blocks: 36 of 36 |
| `!test inv early` | an early-game load: stone tools, torches, bread, a crafting table, coal, raw iron and copper, flint, bones, logs, lapis, rotten flesh, string and 19 stacks of cobblestone, cobbled deepslate, dirt, gravel, andesite, diorite, granite, tuff (36 stacks; the first ones if fewer slots are free) |
| `!test inv split` | the same kinds in split stacks (shows the merge) |
| `!test inv rockets` | 422 loose rockets in 7 stacks beside the fireworks box, the other slots full; without a fireworks box the reply says the rockets stay loose |
| `!test inv fullbar` | a hotbar of nine kinds no job asks for and a full main inventory with 32 cobblestone among it (shows the hotbar swap) |
| `!test inv status` | what the bot did since: its passes and their steps, the free slots, the counts changed |
| `!test inv restore [sweep]` | the saved inventory back; `sweep` first removes the items on the ground within 8 blocks (`/kill @e[type=item,r=8]`: the stone and junk the bot dropped, and anything else lying there) |

A try:

    !set testMode on
    !test inv full        (away from home: the stone step; at home the unload waits for the restore)
    !test inv status      (a few seconds later: `room chore 1 pass (0 -> 6 in ... s): ...`)
    !test inv restore sweep

`early` and `split` show the junk, the merges and the stone step, `rockets` the fireworks box, `fullbar` the swap (a
job right after it that needs an item from the main inventory, such as a build of cobblestone: the log line
`cobblestone moved from slot 20 to 8 (... exchanged ...)`).

What to know:

- The bot saves everything first and says what stays in place: `test inv early: saved; 23 slots cleared and given back
  exactly by !test inv restore, 5 stay in place (...); the food stays (3 stacks); ...`. Its gear, enchanted or named
  items, crafted rockets, the worn armour and every shulker box stay; the food it eats stays too.
- While a save waits, nothing of the made-up load goes into your chests: the automatic unload is held and `!unload`
  says `unload: not now: a !test inv full save from 09:30:31 UTC waits for its restore (!test inv restore first)`. A job
  that fills up ends `inventory full` instead of using your chests.
- A restore during a fight says `test inv restore: waiting for the fight to end (at most 3 min), then the restore` and
  runs when the fight ends; after 3 minutes `... still after 3 min; the save is kept (!test inv restore again)`.
- A save waits at most 10 minutes, then the bot restores it on its own and says so; `!test inv status` then says
  `restored on my own in 7 min`. The line:
  `test inv: restoring the saved inventory on my own (the save waited 10 min, the limit is 10 min)`.
- What the bot boxed from the made-up load is taken back out of the box; what could not be is said:
  `took back out of the boxes andesite 128, ... ; still in the boxes coal 20 (no free cell for the box next to the bot)`.
- A preset is refused while a trip, a flight, a fight, a test series, another job or a skill runs, or while an earlier
  save waits: run `!test inv restore` first, or wait a moment.

## When it fails

| What you see | What to do |
|---|---|
| the ask line (`... nothing I may drop or box; I know no chest at home ...`) | put a chest within 16 blocks of home and `!chests scan`, or give the bot an empty shulker box |
| `... I unload when I am home (!unload there)` | bring it home or `!home` |
| `... the chests at home take none of what is left (!unload says what stays)` | add a chest; `!unload` names what stays and why |
| `home chore: I keep 4 spare shulker boxes: ...` | put a chest with one empty shulker box in it at home (or label one `boxes`) and `!chests scan` |
| `the box is not in the hotbar: the survival kit stayed busy ...` | a box step could not bring its box to hand; it tries again after 5 minutes |
| `place: no hotbar slot for cobblestone (slot 20): the inventory is full (36 of 36) and no exchange is wired` (log) | the swap is not available; free a slot by hand |

## What it does not do

- It does not craft or place a chest of its own: with a home and no chest it asks instead.
- It cannot tell an item you just gave it from one it picked up: it drops only junk and, with `dropStone` above 0,
  stone beyond that many of a kind. (Gear you hand it with a throw is a pickup: a plain iron sword thrown to it is
  mob gear to the junk rule; one put in a chest at home and taken out is its own.) After a restart every piece it
  carries counts as its own.
- It does not put elytra into a box.

How it works: [dev/inventory.md](dev/inventory.md). Decisions 0090, 0137.
