# Home chests

The bot knows the chests, barrels and shulker boxes around its home, remembers what they hold and puts away what it
carries on its own. It packs full loads into spare shulker boxes, and `!bring` carries stored items back to you.

## Getting started

1. `!home set` where your storage is (the bot's home point).
2. The first time the bot stands near home it reads every container within 16 blocks of the home point
   (`homeChestRadius`). `!chests scan` reads them again at any time.
3. From then on the bot unloads by itself when it comes home with a full load (the `autoUnload` setting), and
   `!unload` does it at once.

All these commands are for the owner and need a bot that can walk.

## What to type

| Command | What it does |
|---|---|
| `!unload` | put what the bot carries into the chests at home |
| `!unload all` | the same, and empty the full shulker boxes it carries first |
| `!unload junk` | take the junk out of the chests at home and throw it away ("Junk out of the chests") |
| `!put <item> [n] in x y z` / `!put slot <0..35> in x y z` | put carried items into that one chest or barrel (within 64 blocks), nothing else moved: `!put bundle in 322 64 -56`; `!put elytra 1 in ...` puts a spare, never the elytra the bot flies with (`!put slot` names any stack) |
| `!put <item> [n] in ender` / `!put slot <0..35> in ender` | put carried items into the bot's own ender chest ("The ender chest"); a put says one line when it is done (and `putting ...` first only before a walk of more than 16 blocks) |
| `!stock [item]` | what the chests hold, from memory: `!stock coal`, `!stock shulker`; no item: the totals; what the bot's ender chest holds is counted and said apart (`5 in my ender chest`) |
| `!stock ender` | what the bot's ender chest held when it last opened one, and the ender chests it knows |
| `!chests` | the containers the bot knows, by family ("What goes where") |
| `!chests scan` | walk to every container and look inside again |
| `!chests sort` | move stored stacks so each chest holds one family, where there is room; not while a build runs |
| `!chests unreachable` | the containers the bot cannot walk to, and why |
| `!chests clear [all \| unreachable]` | bare: says what it would forget and asks again; `all` forgets every container (they are read again the next time the bot is near home); `unreachable` takes only the unreachable marks off, the reads kept |
| `!chests label x y z <text>` / `none` | give a container a label (up to 32 characters); a family word in it says which family goes in it |
| `!boxes` | the spare empty shulker boxes the bot knows and its own `bot_loot` boxes |
| `!bring <item> [n] [to <player>\|home]` | take stored items out of the chests and bring them to you ("Bring stored items") |
| `!bring <item> [n] from ender [to <player>\|home]` | take items out of the bot's ender chest and bring them to you |
| `!get ender_chest [n]` | take an ender chest out of the chests at home, else craft one from 8 obsidian and an eye of ender, carried or in the chests at home |
| `!vault` / `!vault status` | the ender vault: each theme box against its kit, the bulk boxes, the free slots ("The ender vault"); `status` adds what the emergency box lacks, the Silk Touch pickaxe and the chore |
| `!vault fill` / `!vault stop` | fill the vault from the chests at home now (a job), or stop that fill |
| `!get silk_touch_pickaxe` | put a Silk Touch book from the chests at home on a diamond pickaxe from there, at the anvil by home; with no such book, make one at an enchanting table ("The Silk Touch pickaxe") |

`!unload`, `!unload junk`, `!put`, `!chests scan`, `!chests sort`, `!bring` and `!vault fill` are jobs: `!stop` ends them, and a fight, the flight from danger
or the night interrupts them; they go on from where they were afterwards. The panel's **Storage** view searches the
same memory and sends `!bring` and `!chests scan` from its buttons ([storage.md](storage.md)).

## What you see

| You type | The bot says |
|---|---|
| `!unload` | `unloading 8 stacks into 5 known containers` (the stacks the plan moves, counted as the end line counts them: what is kept is not in it; with what it empties out of carried boxes counted: `unloading 24 stacks (19 of them out of 1 shulker box) into 90 known containers`), then `unloaded: 176 cobblestone -> double chest -3 -60 -1, 32 dirt -> barrel 0 -60 -4, 128 coal -> chest 3 -60 -2, 128 oak_log -> chest 3 -60 2 (wood); kept 16 cobblestone, 1 iron_pickaxe, 5 bread` |
| `!unload`, a long reply | in the game at most 160 bytes, in counts: `unloaded: 4 stacks into 1 container; boxed 27 stacks into 1 shulker`; the whole line (what went where, what it kept) in the web panel and the log. Something it meant to store and still carries is named: `not stored 63 carrot (still carried)`. Ended away from home (at a field's chest), the bot walks home a minute later when nothing else comes |
| `!unload`, every chest full | `unloaded: 1904 cobblestone -> shulker box (into chest -3 -60 3); 2 shulker boxes filled and stored; kept ...` |
| `!unload`, a full box's worth carried | `unloaded: 960 cobbled_deepslate -> chest 2 -60 1; boxed 1 full box of cobbled_deepslate into chest 2 -60 1; kept 4 bot_loot boxes` |
| `!unload`, a chest holding 27 full stacks of one item | `...; boxed 27 stacks of cobblestone from double chest 3 -60 -1 into a shulker (box from chest -2 -60 2)` |
| `!unload`, junk carried | `...; threw away 40 rotten_flesh, 1 iron_sword (junk)` |
| `!unload`, a long list | more than one chat message holds (256 characters) becomes `unloaded: 14 stacks into 3 containers` |
| `!stock iron_ingot` | `iron_ingot: 128 in chest 100 63 -48 (ores), 64 in barrel 90 63 -48 (192 in all)`; a tool, weapon or armour piece worn to `toolWearLimit` says so (`iron_shovel: 2 in chest 1 0 0 (1 worn: 10 uses left)`); none: `stock: no diamond in the 5 containers I know` |
| `!stock shulker` | `shulker_box: 3 in chest 1 2 3 (3 empty)` |
| `!stock torch`, some in shulker boxes | `torch: 478 in double chest 331 58 -57, 10 in boxes in double chest 334 57 -57 (488 in all)`; a chest holding both: `cobblestone: 2368 in chest 1 0 0 (1728 of them in boxes)` |
| `!chests` | `chests: 6 remembered (5 reachable, 1 unreachable: !chests unreachable): 4 chests (ores, wood), 1 barrel, 1 double chest \| 3 families, 1 mixed, 1 empty`, then one line per family with its containers, nearest first, and how full they are: `ores and ingots: 2 containers, 12 of 54 slots used: chest 3 -60 2 (ores) 4/27, barrel 0 -60 -4 8/27 (mixed)`; then `empty: ...`, `shulker boxes: ...` (the chest of spares) and, when a container holds more than one family, `1 container holds more than one family: !chests sort moves the stacks to their family's chest` |
| `!chests sort` | `chests sort: moving stored stacks so each chest holds one family`, then `chests sort: moved 128 oak_log -> chest 3 -60 2 (wood and logs), 10 bread -> chest 5 -60 2 (food)`; with no room: `...; 1 kind stay where they are (no chest of their family and no empty chest has room: add a chest; 10 bread in barrel 0 -60 -4)`; while a build runs: `chests sort: not while a build runs (it takes its blocks from these chests); after the build ends` |
| `!chests scan` | `chests: reading the containers within 16 blocks of home (walks of up to 64 blocks)`, then `chests: 181 within 16 blocks, 140 reachable within 64 path blocks, read 64 (76 pending: the home chore reads them next), 41 unreachable, in 95 s`; in chat `chests: read 64 of 181 within 16 blocks, 76 read later, 41 unreachable, in 95 s` |
| `!chests unreachable` | `chests: 3 unreachable: chest -6 -60 5: no path within 4000 nodes (0 min ago) \| chest 12 -60 0: path 38 blocks (0 min ago) \| ...`, at most 3 messages, the last ending `... and 12 more (!chests clear unreachable forgets them, !chests scan tries again)`; none: `chests: none unreachable`. It counts every mark the clear lines count, those farther than `homeChestRadius` from home too, said in the first line and listed last (`chests: 21 unreachable (2 farther than 17 blocks from home, listed last): ...`) |
| `!chests clear` | `chests: that would forget all 181 containers I know (140 read, 41 marked unreachable): !chests clear all to forget them, !chests clear unreachable for the marks only` |
| `!chests clear all` | `chests: forgot 181 containers (41 unreachable); I read them again the next time I stand near home (or !chests scan)` |
| `!chests clear unreachable` | `chests: took the unreachable mark off 41 containers; what I read of them stays (the next scan or walk tries the way again)` |
| `!chests label 3 -60 2 wood` | `chests: chest 3 -60 2 (wood) labelled` |
| `!boxes` | `boxes: 4 spare (1 carried, 3 in chest 1 2 3); carrying 2 bot_loot boxes (1 empty, 1 holding 1728 sand)`; none: `boxes: no spare empty box known (carried or in the chests I know); no bot_loot box carried` |

In the scan line a double chest counts as two blocks, and it may add `2 read less than 10 min ago`, `1 forgotten` or
`could not open 1 2 3 (open: timeout)`. Containers counted as pending are read the next time the bot is idle at home,
64 at a time.

## What goes where

Every item belongs to one **family**, and the bot keeps one family to a chest. For each stack it carries, it picks the
first of these that has room:

1. a container that already holds that item (the one with the most of it);
2. a container of the item's family (one whose label, own name or sign names the family first, then the one holding
   the most of it);
3. an empty container, which is then that family's;
4. any other container with room, so a stack is never left carried while there is room at home;
5. a spare shulker box, when every container is full ("Boxing at the chests").

Ties go to the container nearest the bot. The chest of spare shulker boxes takes loose stacks only when nothing else
has room. A build's fetch puts what it does not need back by the same rules.

**A machine's chest is never chosen.** A chest a hopper feeds (a hopper over it, or one beside it pointing into it), a
chest that feeds a hopper under it (to a furnace or anything else), and one with redstone touching it or a hopper
minecart within 2 blocks is part of a machine: no automatic deposit puts anything in it, whichever half of a double
chest the hopper touches. That is the unload, the farm's chest and its end stash, the spare shulker boxes, the sort
and a build's park. The log says it once (`home: not the chest 340 66 -45 for a deposit (part of a machine: a hopper
beside it pointing into it)`). A chest you name is used as named: `!put cobblestone in 340 66 -45`, `!farm ... <chest>`,
the `stashChest` setting.

**Which family a container is.** A container holding something belongs to the family it holds the most stacks of. A
family word on it decides instead: its label (`!chests label 3 -60 2 ores`), its own name (renamed on an anvil) or a
sign on it or right above it. The bot reads the name and the sign each time it opens the container.

| Family | Words on a chest | What belongs to it |
|---|---|---|
| ores and ingots | `ores`, `metals`, `ingots`, `gems`, a metal's name | ores, raw metals, ingots, nuggets, gems, coal, lapis, quartz and their blocks |
| wood and logs | `wood`, `logs`, `planks` | logs, wood, planks, stems, saplings, sticks, wooden slabs, stairs and fences |
| stone and building blocks | `stone`, `blocks`, `cobble`, `bricks`, `building` | stone of every kind, bricks, glass, concrete, terracotta |
| dirt and sand | `dirt`, `sand`, `gravel`, `clay`, `mud` | dirt, grass, sand, gravel, clay, mud |
| food | `food`, `meat`, `cooked` | what can be eaten |
| farming and seeds | `farm`, `crops`, `seeds`, `plants` | seeds, crops, bone meal, saplings of crops |
| redstone | `redstone`, `mechanism` | redstone, its parts and machines |
| tools | `tools`, `utility` | tools, torches, crafting and work blocks |
| weapons and armour | `weapons`, `armour`, `gear`, `combat` | swords, bows, arrows, armour, shields, totems |
| mob drops | `drops`, `mobs`, `loot` | bones, string, gunpowder, rotten flesh, pearls, membranes |
| potions and brewing | `potions`, `brewing` | potions, bottles, blaze rods and powder, brewing ingredients |
| enchanting and books | `enchanting`, `books` | books, enchanted books, the enchanting table |
| decoration | `decoration`, `flowers`, `dyes`, `wool` | flowers, dyes, wool, carpets, banners, pots, paintings |
| transport | `transport`, `rails`, `boats` | rails, minecarts, boats, saddles, the elytra and rockets |
| nether | `nether` | netherrack, nether blocks and plants |
| end | `end`, `ender` | end stone, purpur, chorus |
| misc | `misc`, `other`, `stuff` | the rest: shulker boxes and chests, creative-only items |

`!chests sort` tidies chests that were filled before, or by hand: it takes the stacks out of a container that are not
its family and puts them into their family's container, or an empty one, as far as there is room. What has no room
stays where it is and the reply says so. It never fills another family's container, never touches shulker boxes (placed
or inside a chest) or the chest of spares, and is refused while a build runs, since the build takes its blocks from
these chests. Nothing is ever sorted by itself.

**What the bot keeps.** Never put away: its best tool of each kind and its best armour, food (up to `foodReserve`, 64
items; the crops beyond it go), 32 of each seed it replants (`seedReserve`), totems, ender chests, the rockets and
their fireworks box (with no fireworks box, `fireworksKeep` loose rockets: the rest is put away), 2 milk buckets (`milkKeep`), the paper, gunpowder and sugar cane for one batch of rockets, its
best elytra, 16 throwaway blocks for pillaring (`throwawayMin`), one empty shulker box for when its inventory fills
away from home, and its `bot_loot` boxes. Worse gear and gear it has no use for (bows, crossbows, tridents, fishing
rods) are put away, unless they are junk. A piece with Mending is never put away (it mends while carried), nor what a
running build carries for itself (its pickaxes). Worn elytra without Mending are put away; a spare in good shape stays.
One pickaxe with Silk Touch always stays, whatever better pickaxe the bot carries: it is the only tool that picks its
ender chest up again ("The Silk Touch pickaxe"). Of several, the one with the most uses left stays.

While a build is under way, the bot also keeps the build's own boxes and items it carries loose (banners, the water
buckets of a water build).

## Walking distance to the chests

A container counts as home storage only when the bot can walk to it from home: within `homeChestRadius` (16 blocks) of
the home point and at most `homeChestWalk` (64) blocks of walking. The bot checks the way before it walks, so a chest
walled in or upstairs with no stairs is not walked to over and over; `!chests unreachable` lists those with the
reason (`no path within 4000 nodes`, `path 38 blocks`). It skips them for an hour, then tries again; `!chests scan`
tries them again at once. A mark says only that no walk from where the bot stood got there: one made more than 8 blocks
from where the bot stands now is tried again at once, and a bot shut in somewhere (a pit, a closed room) marks nothing
a walk from home reaches. Marks made from one spot nearer than that are tried again as a group: the nearest of them is
probed from where the bot stands, and when a way reaches it all of them are read (the bot climbed out of the trench it
marked them from, or the room was opened). A bot shut in where no walk leads out without digging (a pocket, a pit, a closed room of
any size) marks nothing at all: the scan walks once, says `I am shut in at x y z: no way out without
digging` and leaves the rest for a scan from elsewhere (`19 pending: left for a scan from elsewhere`); in the game chat
the why comes first (`chests: shut in by the iron door at x y z: read 0 of 19, in 1.2 s`); the unreachable lines say where they were judged from (`3 unreachable from x
y z`; marks from several spots name the nearest one or two, `19 unreachable from x y z and 1 more place`). The home
chore does not scan again while the bot still stands where a scan found it shut in; once it moves, it does. A chest on
a pillar or on top of a 3-high stack is read from the floor.

A build's fetch asks again only about the marked chests whose last read holds what the build lacks (the blocks
themselves first, what they are made of only while those fall short), nearest first until that is covered, and it asks by planning the way, not by walking there: a
plan that finds the way clears the mark and the last read counts. Its line comes first (`build wall 10x4 glass: 2 home
chests marked unreachable hold what it lacks: probing them before the fetch; about 40 s in all`).

A multi-floor house may need more: `!set homeChestWalk 96`. `!set homeChestWalk 0` turns the check off (the radius
alone, as the crow flies). Unreachable containers are never unloaded into; `!stock` still counts what they held when
last read.

What `unreachable` usually is, in a large storage room (a Realm home, 182 containers within 24 blocks, 92 unreachable
before Track RF54):

- **The back half of a double chest in a wall two chests deep.** A chest in a row behind a row, paired with the one in
  front of it, is one container with it: the bot reads it through the front half. Before, a front chest with a chest
  beside it and one behind it had no known other half, so every back half was counted as a container and said
  `unreachable` (about 70 of the 92). The bot now pairs the halves the way the game does (the chest's own pair record), so
  they no longer count.
- **A single chest shut in behind another**, between a front chest and the wall: no stand cell is within reach of it.
  Pair it with the chest in front (place them facing the same way, both to the side), or open the way.
- **Containers high in a wall** (4 or more blocks over every floor the bot can stand on) or in an owner's build with no
  stairs: `no path within 4000 nodes`.
- **Containers upstairs past the walk limit**: `path 46 blocks` with `homeChestWalk` 32; raise it if they matter.

`!chests scan` reads at most 64 containers each time; the rest it found reachable are read by the home chore at the
next idle moments, said as `26 read later` in the chat line and `(26 pending: the home chore reads them next)` in the
whole one. The probes are cheap (182 in 1.8 s on the Realm): the time goes on the walks and the reads.

## Boxing at the chests

**Spare shulker boxes.** Keep a chest of empty shulker boxes at home (the chest of spares: one that holds empty boxes,
or is labelled `boxes`, `shulkers` or `spares`). When a chest is too full for what the bot carries of an item, it takes
a spare, sets it down beside itself, fills it with that item from the chest and from its own load, breaks it, picks it
up and puts the full box back into that chest. When every chest is full it fills spares with the rest and stores them
(up to 3 a run). Spare empty boxes the bot carries beyond one go back to the chest of spares by themselves. A spare
it took for a box that could not be filled goes back into the chest it came from at once (`unload: put the empty
shulker box taken for cobblestone back into chest 1 2 3`); when it cannot, the unload's line says so. With every
hotbar slot holding something it keeps, it takes no spare at all: a box can only be set down from the hotbar.

While it works at a box (setting it down, filling or emptying it, breaking and picking it up) the bot eats only when it
must (food 10 or less, or health under 10); a bite already under way is finished first. When a bite cuts the box's
dig, it digs again once the bite is over. A box that still stands is said with what it holds: `a box of 16 stacks of
carrot left standing at 348 67 -32 (break: timeout); I pick it up when I am near it again`.

**Full boxes.** The bot also fills a whole box when:

- it carries a full box's worth of one item (27 stacks, loose and in its `bot_loot` boxes together): `boxed 2 full
  boxes of cobbled_deepslate into chest 2 -60 1`;
- a home chest holds 27 full stacks or more of one item: `boxed 27 stacks of cobblestone from double chest 3 -60 -1
  into a shulker (box from chest -2 -60 2)`. The bot also does this on its own when idle at home. When what it is about
  to store makes a far chest reach 27 full stacks, it takes the empty box before it walks there (`box from my
  inventory`), so it walks out once; what it took out of the chest and the box did not hold goes back in. It checks
  again at the chest of spares whether the box is still needed and takes none when not. A box it took and did not use
  goes back to the chest of spares with the next spares round, and serves the next box of that kind first.

Mixed kinds, kept items and items that do not stack are never boxed.

**Your `bot_loot` boxes.** Name a shulker box `bot_loot` in an anvil and give it to the bot (`keepBoxName` changes the
name; case and colour do not matter). The bot keeps it for good: it fills it first when its inventory fills on a job,
empties it into the chests at `!unload` and carries it on (`kept 2 bot_loot boxes`). It never stores it, never boxes
with it, and `!drop all` keeps it (`dropped 193 items of 2 kinds; kept 2 bot_loot boxes`), as does `!drop` of its
colour: `dropped 1 undyed_shulker_box; kept 2 bot_loot boxes`. `!drop bot_loot [n]` drops them, and `!drop slot
<0..35>` drops one slot whatever it holds (the panel's Drop button). A box with any other name is never used as a
spare.

**Making room in boxes.** When the bot's inventory fills on a job away from home, it drops junk first, then fills its
boxes with what the job is getting first and filler blocks (cobblestone, dirt, sand) last, and empties a box of filler
when the job's items need the room: `re-packed 1 box: dropped 1280 junk, boxed 20 stacks of sand`.

## Junk out of the chests

The bot never stores junk: rotten flesh, string, spider eyes, poisonous potatoes, the bows, swords and armour mobs drop
that are no better than its own, arrows beyond 64 and phantom membranes beyond 8 (what the chests hold counts). It
throws them away at the end of an unload, never under a roof of a build: with a built block over it (8 up) it first
walks to the nearest open cell by walk (no roof over it nor 2 blocks round it, 32 steps at most) and throws from
there; with none it keeps the junk and says why. What junk is: [inventory.md](inventory.md) "Junk". An item of the
junk list that the home chests hold 64 or more of (string kept for wool or bows, say) is a stock of yours: the unload
stores it with the rest instead of throwing it away. `!unload junk` still throws such items out of the chests.

Chests filled by hand, or before this rule, may hold junk. `!unload junk` throws away the junk the bot carries, then
visits each chest whose contents name junk, takes it out and throws it away. Shulker boxes in the chests are not
opened. Of the bows in the chests one stays when the bot has none, and 8 membranes and 64 arrows stay in all.

- First `unload junk: taking the junk out of 5 known containers and throwing it away`, then:
  `unload junk: threw away 128 rotten_flesh, 12 string, 1 iron_sword (from 2 chests), 141 in all`.
- Nothing there: `unload junk: no junk in the chests at home or carried`.
- Junk left behind: the line ends `the chests still hold ...`; run it again.

`!set keepMobGear on` keeps the mobs' bows, swords and armour (they are stored again).

## Bring stored items

`!bring` takes items already stored at home; `!get` makes new ones and never takes from a chest (but a bow and arrows: [get.md](get.md)):

| | `!get <item> [n]` | `!bring <item> [n] [to <player>\|home]` |
|---|---|---|
| what | makes new items: gathers, mines, hunts, farms | takes items already stored in the chests at home |
| from | the world | the chests the bot remembers (`!stock`) |
| ends | where the job ends; at home the bot unloads it | at the player (within 2 blocks), or home with `home`; for nobody online (or the console) home when it is within 64 blocks, else refused |
| hint | `getting 16 iron: the chests hold 128 (!bring iron 16 fetches it); mining iron_ore anyway` (`getSuggestsBring`) | `bring: no torch in the 5 containers I know (!stock torch; !get torch makes new ones)` |

The same item words work for both (`iron`, `wood`, `coal`, `diamonds`); `!bring` also knows any item the chests hold
(`!bring torches`, `!bring shulker`). With no count it brings one stack (16 ender pearls, 1 box). It uses what it
carries first, then the nearest chests. For half a box or more it brings whole shulker boxes; for less it takes the
items out of a box and puts the box back. The items stay with the bot when it arrives: `!drop torch 64` hands them
over. In plain speech, "bring me 64 torches" and "fetch some coal from home" are `!bring`; "get me coal" is `!get`.

| You type | The bot says |
|---|---|
| `!bring torch 64 to Steve` | `bringing 64 torches to Steve (from 2 chests)`, then `brought 64 torches (from 2 chests)` |
| `!bring iron 20` (8 stored) | `bringing 20 iron to Steve (from 1 chest, only 8 known: 12 short)`, `brought 8 iron_ingots (from 1 chest; 12 short: the chests hold no more)` |
| `!bring diamond 2` (only in a box of 2) | `bringing 2 diamonds to Steve (from 1 chest, a full shulker box comes along)`, `brought 1 shulker box holding 2 diamonds (from 1 chest; a full shulker box out of chest 0 -60 -4)` |
| `!bring sand 10` (a box of 1728 sand) | `bringing 10 sand to Steve (from 1 chest, some taken out of a shulker box, which goes back)`, `brought 10 sand (from 1 chest; 10 taken out of a shulker box from chest 0 -60 -4, the box went back)` |
| `!bring dirt 1000` (boxes of 1728 dirt) | `bringing 1000 dirt to Steve (from 1 chest, a full shulker box comes along)`, `brought 1 shulker box holding 1728 dirt (from 1 chest; a full shulker box out of chest 0 -60 -4)` |
| `!bring coal home` | `bringing 64 coal to home (from 1 chest)`, `brought 64 coal home (from 1 chest)` |
| `!bring status` | `bring: bring 64 torch to Steve: walking to Steve, 12 blocks of walk left (running)`, or `bring: idle (last: brought ...)` |
| `!bring stop` | `stopped bring ...`, or `bring: nothing to stop` |

A bring never starts a long walk for nobody. A plain `!bring` for a player who is not online, or from the console
(which has no position), more than 64 blocks from home is refused at once: `bring: Steve is not online and home is
500 blocks off: nobody to bring coal to (!bring coal home fetches them home)`; within 64 blocks it takes them home. A
player who goes offline on the way gets the items taken home when home is within 64 blocks (`Steve is not online, so
I took them home`), else kept where the bot stands (`Steve is not online, so I keep them here (home is 900 blocks
off)`). Either way the job is done, not partly done: everything asked for came. `!bring ... from ender` with the
asker offline or from the console keeps them where the bot stands (see "The ender chest" below); only `home` said
walks home.

A `!bring` sent while one runs waits behind it (`... (after the bring under way)`, up to 8) and starts, in its own
command's name, when that one ends; `!bring stop` ends the running one and the waiting ones.

### Room for a take

A bot home from a long job may have no free slot for what it is to take. Before it opens the chest it puts away
enough of its load to make room, so `!bring`, the milk and rocket top-ups and the preparation for a long trip all work
with a full inventory. It never puts away what it keeps (the kit, food, the reserves, its boxes) or what a running
build needs. The reply says so: `brought 2 buckets home (from 1 chest; made room: unloaded 1 stack (64 andesite))`.

It makes no room, and the take ends with a full inventory, when:

- nothing it carries may be put away: `nothing to unload (what I carry is kept, or no chest has room for it)`;
- it is away from home: `not at home: I am 60 blocks from home (they count within 24)`;
- a `!test inv` save holds the chests: `held: ...`.

## Supply: shulker boxes for every job

Every job uses the items in the bot's carried shulker boxes, not only the loose ones:

| Job | What it takes out of a carried box |
|---|---|
| eating | 16 good food when none is loose (never rotten flesh, raw chicken or golden apples); never while fighting, in water or in the air |
| the food chore | counts the food in the boxes: no hunt while they hold enough |
| `!tunnel`, `!quarry`, branch mining | 32 torches when none is loose |
| flights (`!fly`, autoFly) | 64 rockets when none is loose and there is no fireworks box |
| milk (`!milk`, a long trip) | milk buckets up to `milkKeep` (2), then from the home chests when near home; empty buckets for the cows |
| rockets (`!rockets`, a long trip that may fly) | rockets, paper and gunpowder up to `fireworksKeep` (64), then from the home chests when at home; sugar cane when the paper is short and a crafting table is near |
| `!build` | the blocks it ran out of, from a box set down beside the build; it stows the rest at the end |

The bot sets a box down beside itself, takes out just what it needs and picks the box up again. A box goes only where
its drop stays in reach when it is dug: every cell round it a wall or a floor at most 3 down, no water or lava (never on
a pillar top or a narrow ledge high up; decision [0167](decisions/0167-a-build-never-loses-what-it-carries.md)). It
counts as picked up only when the inventory gained it. A box it could not pick up is looked for where its item lies
(within 8 blocks sideways, below it) and fetched later: `left a shulker box on the ground at x y z; I pick it up when I
am near it again`; after 3 tries or 30 minutes `gave up on the shulker box left at x y z (not found)`. `!get` never takes from the chests at home (but a bow and arrows).

## A full inventory is a trip home

When a long job fills the inventory (`!mine`, `!quarry`, `!tunnel`, `!gather` without a chest, `!farm` with no chest by
the field) and the boxes and junk give no more room, the bot walks home, unloads and walks back, then goes on where it
was. It says so once: `inventory full: unloading at home, back in about 2 min`. It keeps its tools, food and kit, and
what the job uses (a tunnel's torches, a farm's bone meal). A quarry climbs out first; a gather counts the logs stored
at home toward its target. The trip walks; it does not fly. A job that already has what it was asked for (a `!mine`
at its count) ends where it stands and never makes the trip.

The job ends instead, with the reason, when:

- no home is set: `inventory full and no home is set: !home set by a chest, then run it again`;
- home is more than 1 000 blocks away (about 11 minutes home and back): `inventory full and home is 8193 blocks away: I
  only go home to unload by myself within 1000 blocks; !home go sends me home, or !drop <item> makes room`;
- the chests at home have no room: `inventory full and no home chest has room: put a chest at home, or !home set`;
- everything carried is kept: `inventory full of things I keep (tools, food, rockets, the kit): !drop what I do not
  need`;
- the walk home failed: `inventory full and the walk home failed (...): clear the way home, or unload me (!unload)`;
- a `!test inv` save holds the chests: `inventory full and the home chests are held (...)`.

## The automatic unload

With `autoUnload` on, the bot unloads by itself when it is idle within 8 blocks of home and carries more than 8 stacks
to put away, a full shulker box, or has fewer than 4 free slots. It also unloads after a `!get` job that ends at home
(its `unloaded: ...` line comes after the job's reply), but never what that job got: the count a `!get` brought
(taken from the home chests, mined, gathered or crafted) stays carried for 5 minutes, or until `!unload`, as a build
keeps its materials. Only that count is kept: the other stacks are stored, and so is the bot's own surplus of the same
item (past its throwaway reserve), so `!get dirt 192` with 51 dirt already carried keeps 192 and the 16 of the reserve,
and the 192 alone never make an unload due (Track RF60, RF61: on a Realm the chore put a `!get`'s items back a second
after the job's reply, then, after a take from home, kept only the reserve's 16 of 203 dirt). It puts spare empty boxes back into the chest of spares, and boxes
a chest's 27 full stacks of one item. An unload that left items waits 5 minutes before the next; a box job that did
nothing waits 10 minutes.

With no chest of spares the boxes stay, and the bot says once: `home chore: I keep 4 spare shulker boxes: I know no
chest of spares at home (a chest holding an empty shulker box, or one labelled boxes or shulkers; then !chests scan)`.

## The ender chest

An ender chest's 27 slots belong to each player on their own: every ender chest in the world opens onto the same
slots for the same player, and no other player sees them. The bot's ender chest is its own storage, which goes wherever
it goes.

- **What it holds.** Whenever the bot opens any ender chest, by any job, it reads the 27 slots and remembers them.
  `!stock` and `!bring` count them and say them apart (`diamonds: 5 in chest 1 2 3, 12 in my ender chest (17 in
  all)`), `!stock ender` lists them, and the panel's Storage view shows them as "in the bot's ender chest". It also
  remembers where the ender chests it knows stand, and in which dimension.
- **Getting one.** `!get ender_chest` takes one out of the chests at home when they hold one, as the home-first rule
  does for every item (Track RF57); else it crafts one from 8 obsidian and an eye of ender, from what it carries or the
  chests at home. Short of them it says what is missing; it never mines obsidian or makes an eye of ender for it. It crafts an
  ender chest only when you ask, and never uses an eye of ender for anything else.
- **Using it.** `!put diamond 12 in ender` and `!bring diamond from ender`. The bot uses an ender chest that stands at
  home when it is home, else one within 16 blocks, else it sets its carried one down beside itself, uses it and picks it
  up again. Only a Silk Touch pickaxe picks an ender chest up (any other pickaxe breaks it into 8 obsidian), so without
  one the bot leaves it standing and remembers it; the next time it uses that one with a Silk Touch pickaxe carried, it
  picks it up. `!bring` without `from ender` takes from the chests only; when they hold too few it names the ender
  chest (`12 in my ender chest: !bring diamond from ender`). A bring out of it for a player who is not online, or from
  the console, keeps the items where the bot stands (`took 5 diamonds (from my ender chest, set down and picked up
  again); I keep them here`): only `home` said walks home. A second use while one runs waits for it (up to 30 s). A
  `!put`'s line comes when it is done, and is the answer the web panel shows.
- **A full inventory far from home.** With an ender chest and a Silk Touch pickaxe carried (`stashEnder`, on), the
  stash step puts the job's finds and other items of value (ores, ingots, gems, not blocks or junk) into the ender chest
  before it fills a shulker box or walks home ([get.md](get.md) "A full inventory"). What the bot itself uses stays
  carried: all gunpowder and paper (the rockets' makings), the arrows while `mobBow` is on, the reserves the unload
  keeps (food, seeds, milk, sugar cane), the water bucket, buckets, torches, bone meal, a crafting table, ender pearls
  and 8 phantom membranes; tools, armour, elytras, food, totems and rockets never go in.
- **The Nether trip's spare elytras** may go into the ender chest instead of a chest at home (`netherEnderSpares`,
  off). They stay there. A Mending elytra and the elytra it flies with never go into the ender chest.
- **Safe for you.** Your own ender chest items are yours alone: the bot cannot see or take them, even from an ender
  chest you placed. The bot never breaks an ender chest it did not place itself: one you placed stays where it is. A
  `!build clear` over one leaves it out (`1 ender chest left standing at x y z (never dug)`), and `!mine ender_chest`
  says it leaves them alone.

## The ender vault

The vault is the bot's ender chest kept in order: its 27 slots hold one shulker box per theme, and any further boxes
are bulk storage. Since the ender inventory belongs to the bot alone, survives its death and opens from any ender
chest, the vault is the bot's kit that it can reach anywhere.

| Theme | What its box holds (setting `vaultKit`) |
|---|---|
| emergency | a full armour set, a sword, a pickaxe, an axe and a shovel (the best kind the chests at home hold), food, a stack of throwaway blocks, a water bucket and torches |
| rockets | firework rockets (256); with no loose rockets at home, made from the loose paper and gunpowder there |
| elytras | spare elytras with at least half their durability (1); never a Mending elytra unless `vaultMendingElytra` is on |
| bulk | empty boxes (3), taken out and filled away from home, then put back full |

- **What it holds.** The bot keeps a ledger of the vault: which box is in which slot, its theme and what it holds. The
  ledger is read every time any ender chest opens, and kept with the ender chest's memory. The bot labels its theme
  boxes in the ledger; it does not rename them on an anvil. `!vault` says each theme against its kit (`vault:
  emergency 10/12 (no helmet, 16 of 32 food), rockets 256/256, elytras missing, bulk 2/3 empty, 1 full; 21 slots of 27
  free (read 3 min ago)`), `!vault status` adds the Silk Touch pickaxe and the chore, and the web
  panel's Storage view shows the same card.
- **Filling it** takes only what the kit names, from what the bot carries beyond its own reserves (rockets beyond
  `fireworksKeep`, blocks beyond `throwawayMin`, food beyond the larger of `foodStock` and `foodMin` in hunger points)
  and from the chests at home, and only loose stacks: it never opens a box you stored. When what it lacks is at home
  only in boxes it says so (`rockets: only in boxes at home`) instead of `not at home`. Armour and tools for the box are
  plain ones: a chest whose last read holds only enchanted pieces of a kind is not opened for that kind. It never takes from a furnace's or smoker's chest of a machine (such as a hopper smelter), from boxes
  kept for a build, or from boxes you named. When the chests at home hold only enchanted pieces of what the box lacks, it
  says so (`emergency: leggings, boots only enchanted at home (the box takes plain ones)`) instead of `not at home`.
  Empty boxes come from the spare boxes at home. `!vault fill` fills it
  now; the chore does it by itself when `autoVault` is on (off by default): only at home, while the bot is idle, with
  no threat near, a step at a time, and any job, fight or command interrupts it. It never walks off to fill the vault.
  A threat is a hostile that can reach the bot or hurt it from where it is; a mob penned in water or in a cave under
  home with no way up is none. While the bot is still working out a mob's way to it (a second or two for each mob
  near), the chore waits and its status names that mob (`not now: a drowned 15 blocks off, its way to me not known
  yet`); a mob whose way it cannot work out within 15 seconds holds it only when it is within 6 blocks and in sight.
  The other home chores (mend, repair, elytra swap, rockets, milk, eggs, the kit's blocks) wait by the same rule.
- **Rockets it makes.** Rockets you keep in boxes stay yours, so when the rocket box is short and the chests at home
  hold no loose rockets, the vault crafts them as `!rockets` does (1 paper and 1 gunpowder make 3; paper from sugar
  cane at a crafting table when the paper is short). It takes the loose paper, gunpowder and sugar cane of the chests
  at home (never out of a box, never from a machine's chest, never what a build keeps) and what it carries beyond its
  own. It always leaves the batch the bot needs for its own rockets, a third of `fireworksKeep` in paper and in
  gunpowder (22 of each for 64), and never touches the rockets it carries. A step makes what the box lacks at most,
  as much as its inventory has room for, within 3 minutes, and puts them in as any rockets: `vault chore: made 144
  rockets for the rockets box (48 paper, 48 gunpowder)`. `!vault status` says what it can make and what limits it
  (`vault: rockets 112/256: I can make 36 (paper: 12 left)`, `... none to make (paper: none at home)`). A craft that
  made nothing (the materials did not come out, no crafting table for the paper) is logged once and not tried again
  for an hour; meanwhile the status says so.
- **After a death.** The bot respawns with nothing, but its ender inventory stays. After a death that dropped its
  things, the trip home, the pick-up of its own drops near where it died and the re-kit come before every chore
  ([survival.md](survival.md) "After a respawn"). When it respawns with no armour and no sword, pickaxe or axe, and the
  emergency box holds something, it takes the box out at an ender chest standing at home or known within 64 blocks
  (it carries none after a death), puts on the armour, keeps the tools and food, and puts the box back: `vault:
  re-kitted from my emergency box (73 items); wearing 4 pieces`. The ender chest is looked for from where the bot
  stands, from home and from where it respawned; one found from home or the respawn point is walked to. When it got
  part of its things back from the ground it takes out only what it still lacks of what it had (`vault: re-kitted from
  my emergency box (17 items: helmet, sword, food)`). When the re-kit cannot run after such a death and the vault holds
  an emergency box, it says why once: `vault: no re-kit after my death: ...`. A job that walks back for its things
  after a death goes first, and then there is no re-kit.
- **Rockets on a trip.** When a flight is short of rockets and crafting cannot make them, the bot takes rockets out of
  the rocket box and flies on: `fly: took 64 rockets out of my ender vault; going on`.
- **A full inventory far from home.** With bulk boxes in the vault and the carried ender chest and a Silk Touch pickaxe
  (or an ender chest standing within 6 blocks), the stash step puts the full shulker boxes it carries into the vault
  and takes an empty one out, which the box step then fills ([get.md](get.md) "When the inventory fills"). A box named
  `bot_loot` and the flight kit's box never go in.
- **Out of your reach.** Your ender chest items are yours and the bot's are its own: you cannot open the bot's ender
  inventory, not even from an ender chest you placed. Only `!bring <item> [n] from ender` brings things out of it: a
  loose stack by its item, a box whole with what it holds (`!bring shulker_box 2 from ender`). So keep in mind that what
  goes into the vault stays the bot's until you ask for it.
- **Later.** A bank vault (the vault holding what the bot stores for you, with a list you can browse) is not built yet.

### The Silk Touch pickaxe

The bot picks its carried ender chest up only with a Silk Touch pickaxe; any other pickaxe breaks it into obsidian.
So one Silk Touch pickaxe is part of its kit: the unload never puts it away, and nothing else stores it.

**One carried already**: `!get silk_touch_pickaxe` answers at once (`get silk_touch_pickaxe: I carry one already (slot
7)`) and starts nothing. `!vault status` says it carries one and counts the ones in the chests at home too
(`Silk Touch pickaxe: carried; 1 more in the chests at home`). `!stock silk_touch_pickaxe` counts the pickaxes with Silk
Touch in the chests it has read, whatever their kind (`silk_touch_pickaxe: 1 diamond_pickaxe in double chest 167 60
-81`; `!stock silk_touch_diamond_pickaxe` asks for one kind), and `!stock diamond_pickaxe` says which of them have it
(`diamond_pickaxe: 2 in double chest 330 60 -49, 1 in double chest 327 60 -49 (with Silk Touch) (3 in all)`). It knows
the enchantments of the loose items a chest held when it read it, not of those inside shulker boxes.

**One already in the chests at home** comes first: `!get silk_touch_pickaxe` takes it back (`getting a
silk_touch_pickaxe: the one in the chests at home`, then `get silk_touch_pickaxe: took the diamond pickaxe with Silk
Touch out of the chests at home (slot 4); it picks my ender chest up again`), and `!vault status` names it
(`Silk Touch pickaxe: none carried; 1 in the chests at home (!get silk_touch_pickaxe takes it)`). Of several, the
cheapest kind comes first, and of a kind the one with no Mending and the fewest other enchantments, so your own
Mending pickaxe with Silk Touch is the last one it takes. While the bot carries an ender chest and no Silk Touch
pickaxe, the home chore takes one back from the chests by itself when it is idle at home. It looks in every chest at
home for it, a machine's chest too (one a hopper feeds or empties, which the bot otherwise leaves alone): a pickaxe it
put away is its own wherever it lies. Only when none is stored does `!get silk_touch_pickaxe` make one from what is at
home. While one is stored where the bot cannot take it (a chest it cannot reach, or one it did not come out of), it
makes no other and says so instead, so no book or pickaxe of yours is spent on a second one:

```
get silk_touch_pickaxe: one lies in the chest at 40 64 -12, which I cannot reach (no path); I make no other one while it is there
```

Clear the way to that chest (or take the pickaxe out yourself) and ask again. `!vault status` says `Silk Touch
pickaxe: none carried; 1 in a chest at home I cannot reach (clear the way, then !get silk_touch_pickaxe)`.

**With a Silk Touch book at home**, it puts the book (the one with the lowest anvil cost) on a diamond pickaxe without
Fortune from the chests, at the anvil by home, for 4 experience levels. It reads chests that hold enchanted books not
yet read on the way. With no anvil by home it crafts one only when the chests hold at least 62 ingots' worth of iron,
and picks it up again after. It never puts an elytra on an anvil for this.

**With no Silk Touch book at home**, it makes Silk Touch at an enchanting table. It says the plan and its price first,
before anything moves:

```
!get silk_touch_pickaxe
get silk_touch_pickaxe: no Silk Touch book at home: I make an enchanting table and 15 bookshelves (needs 46 books: have 94), then roll books for Silk Touch (up to 30 levels: I have 41)
```

- **The table.** An enchanting table within 48 blocks of home is used as it stands, yours too; then the bot sets
  nothing down. With none, the bot sets up an enchanting corner of its own: the table with 15 bookshelves round it (the
  most a table counts) on flat natural ground within 48 steps' walk of home. Every block of it stays 3 blocks from your
  chests, furnaces, machines, the ender chest and anything you built, and it never stands where it would close a way
  (nor make one over its bookshelves). The table takes 4 obsidian, 2 diamonds and a book, each bookshelf 6 planks and 3
  books; the bot takes them from the chests at home and crafts them (books from paper and leather when the chests hold
  too few books). Bookshelves and an enchanting table lying in the chests at home are used first, so it makes only the
  rest. What is missing is said instead of the plan, in what to bring (`... need 28 books, 4 obsidian and 2 diamonds,
  and I lack 2 diamonds and 24 books`: books, not the paper and leather they are made of). When it stops before the
  corner stands, everything it took out of the chests or crafted for it (planks, books, a crafting table it made) goes
  back. The corner is the bot's own and stays; the `enchanting` waypoint marks it, and `!enchant <item> at enchanting`
  uses it too.
- **The rolls.** A table offers three enchantments for the item on it, and the offers change only when something is
  enchanted there. Each round the bot puts a plain diamond pickaxe from the chests at home on the table (never the one
  it digs with) and reads its offers: one with Silk Touch that its levels pay is taken, and that pickaxe is the result.
  Else it enchants a book with the cheapest offer (1 level, 1 lapis), which brings new offers for the next round. A
  lapis block counts as 9 lapis: the bot crafts it down when the loose lapis runs short. A
  book that gets Silk Touch goes onto the pickaxe at the anvil (4 levels more). A Silk Touch offer its levels do not
  pay yet is never rolled away: the bot stops and says the level it needs. On a test server it took 2 to 20 levels and as
  much lapis, 5 in the middle run, and most often the pickaxe got Silk Touch straight from the table.
- **The price.** At most `silkRollLevels` (30) levels a run go into rolls, and the end line says what was spent and
  got (`no Silk Touch at the enchanting table at x y z after 30 rolls (30 levels, 30 lapis): the cap of 30 levels is
  spent ...`; ask again to roll on). The levels are the bot's own: it never farms experience. A table of 15 bookshelves
  offers its best for level 30, so with fewer levels it says how many it has and needs; the mend chore's Nether trips
  are where its levels come from.
- **What is left.** The books the rolls enchanted go into a chest at home, and the chest memory notes their
  enchantments. The plain books, lapis and diamonds it took and did not use go back into the chests.

With `autoVault` on, the vault chore makes one once when it is at home: with a Silk Touch book there and 4 levels, and,
with no book, only when `silkByTable` is on (off until it has been checked on a Realm). Without a Silk Touch pickaxe,
`!vault status` says what makes one (`Silk Touch pickaxe: none; no Silk Touch book at home (!get silk_touch_pickaxe
makes one at an enchanting table)`), and so does the panel. While a Silk Touch pickaxe is carried, the bot digs with a
plain pickaxe whenever one does the job, so blocks still drop as they always did.

## Settings

| Setting | Default | What it changes |
|---|---|---|
| `homeChestRadius` | 16 (2 to 48) | how far from the home point a container counts as home storage |
| `homeChestWalk` | 64 (0 to 256) | the longest walk to a container from home; 0 = no check |
| `autoUnload` | on | unload by itself when idle at home ("The automatic unload") |
| `keepBoxName` | `bot_loot` | the name of the shulker boxes that belong to the bot (1 to 32 characters) |
| `foodReserve` | 64 | food kept in all; crops beyond it are put away; 0 = every crop goes |
| `seedReserve` | 32 | of each seed the bot replants, this many stay; 0 = every seed goes |
| `throwawayMin` | 16 | throwaway blocks kept for pillaring and bridging |
| `compactOnUnload` | on | craft raw iron, ingots, gems, coal, redstone or lapis into blocks when a chest cannot take them |
| `getSuggestsBring` | on | `!get` says when the chests already hold enough (`!get` still makes new ones) |
| `keepMobGear` | off | on: the mobs' bows, swords and armour are not junk |
| `milkKeep`, `fireworksKeep`, `elytraSpare` | 2, 64, on | what the unload keeps for poison, flights and a spare elytra |
| `stashEnder` | on | a full inventory away from home puts items of value into the carried ender chest (needs a Silk Touch pickaxe) |
| `netherEnderSpares` | off | the Nether trip leaves the spare elytras in the ender chest, not in a chest at home |
| `autoVault` | off | fill the ender vault by itself when idle at home, and make a Silk Touch pickaxe once ("The ender vault") |
| `vaultKit` | `rockets 256, elytras 1, emergency on, food 32, blocks 64, torches 32, bulk 3` | the vault's kit: any of the names with a number (`off` = 0); the emergency box may take 18 stacks of 64 together |
| `vaultMendingElytra` | off | on: a Mending elytra may go into the elytras box |
| `silkByTable` | off | on: the vault chore also makes the Silk Touch pickaxe at an enchanting table when no Silk Touch book is at home (`!get silk_touch_pickaxe` does it anyway) |
| `silkRollLevels` | 30 (0 to 100) | the most levels one Silk Touch run spends rolling books at the table (1 a roll) |

## When it fails

| Reply | What to do |
|---|---|
| `unload: no home set (!home set)` | `!home set` by your chests |
| `unload: I know no chest near home yet (!chests scan)` | `!chests scan` (and check the chests are within `homeChestRadius`) |
| `left 192 cobblestone (no room; chest 1 2 3 is full and no spare shulker box is known)` | add a chest, or put empty shulker boxes into a chest at home and `!chests scan` |
| `left ... (no room; chest 1 2 3 is full of boxes)` | that chest is full of full boxes: give it room or another chest |
| `left 5 dirt (no room)` | no container has room: add a chest |
| `unload: emptying a box: the box was not picked up again (left at x y z)` | the bot goes back for it: `unload: the box left at x y z: picked up on the second try` |
| `junk: kept 40 rotten_flesh: no way to drop it` | the bot cannot drop items now; it tries again on the next unload |
| `unload: ...; junk: indoors: no open sky within 32 steps to throw from` | home is deep inside a build: the junk stays carried until an unload from open ground |
| `could not open 1 2 3 (open: timeout)` in a scan | the container did not open; the next scan tries again |
| a chest you can reach is listed by `!chests unreachable` | raise `homeChestWalk`, or open the way, then `!chests scan` |
| `bring: I know no chest near home yet (!chests scan)` | `!chests scan` |
| `bring: no torch in the 5 containers I know (...)` | the chests hold none: `!get torch` makes new ones |
| `bring: found no torch: the chests held less than remembered (!chests scan reads them again; ...)` | someone took them: `!chests scan` |
| `bring: carrying 64 torches but could not get to Steve: not_found` | the bot has the items; `!come` or meet it |
| `the shulker box from chest 1 2 3 could not go back yet (...)` | the bot keeps it and tries again on the next unload or bring; after 3 tries `gave up putting the shulker box back into chest 1 2 3 (...); it stays with me` |
| `unload: ...; 3 string left the inventory meanwhile (not into a chest)` | items the bot meant to store left some other way while it walked (thrown away as junk, picked up by you); nothing to do |
| a teleport during the chest read | the chest job ends where the bot lands and it does not walk back (a log line says so) |
| `unload: not now: a !test inv full save ... waits for its restore (!test inv restore first)` | `!test inv restore` first ([inventory.md](inventory.md)) |
| `put: 5 diamond into my ender chest, left standing at x y z (no Silk Touch pickaxe to pick it up ...)` | give the bot a Silk Touch pickaxe; it picks that one up the next time it uses it |
| `put: x y z is not loaded for me (out of view): come nearer first` | the chest is too far for the bot to see; bring it within 64 blocks |
| `put: I carry no ender chest and know none near (!get ender_chest makes one)` | `!get ender_chest`, or place one near the bot |
| `get ender_chest: ... 1 eye of ender short ...` | put an eye of ender in a chest at home; `!get obsidian` for the obsidian |
| `put: a Mending elytra never goes into the ender chest` | it stays with the bot or at home |
| `get silk_touch_pickaxe: no Silk Touch book at home, and an enchanting table offers its best for level 30: I have 12 ...` | the bot needs its levels first: the mend chore's Nether trips, or a fight; then ask again |
| `get silk_touch_pickaxe: no Silk Touch book at home; an enchanting table and 15 bookshelves need 46 books, 4 obsidian and 2 diamonds, and I lack ...` | put what it lacks in a chest at home (or a table near home: then it builds nothing) |
| `get silk_touch_pickaxe: no Silk Touch book at home, and no place for an enchanting table and 15 bookshelves within 48 blocks' walk of home ...` | set an enchanting table with bookshelves near home yourself, or clear flat ground 5 by 5 there |
| `get silk_touch_pickaxe: no Silk Touch at the enchanting table at x y z after 30 rolls (...): the cap of 30 levels is spent ...` | ask again to roll on (the books it made are at home), or raise `silkRollLevels` |
| `get silk_touch_pickaxe: no Silk Touch at ...: the table offers Silk Touch on a book for level 30, and I have level 22 ...` | the offer stays until the table enchants something: once the bot has the levels, ask again and it takes it |
| `get silk_touch_pickaxe: the book costs 4 levels at the anvil and I have 2` | let the bot gather experience (`!mend` or a fight), then ask again |
| `vault: no re-kit after my death: ...` | the reason says what was missing (no ender chest near home, where it respawned or where it stands, the emergency box empty, no room) |
| `vault: ...; rockets: only in boxes at home` | the vault takes loose stacks only: put loose rockets in a chest at home, or empty a box of them |
| `vault: ...; rockets: ..., none to make (paper: none left over my own 22)` | the paper or gunpowder at home is gone or only the bot's own batch is left: put paper (or sugar cane, with a crafting table near home) and gunpowder loose in a chest at home |
| `vault: ...; making the rockets box failed: no empty shulker box carried` | put empty shulker boxes in a chest at home |

## What it does not do

- `!unload` never stores into the ender chest; only `!put ... in ender`, the stash step, the vault and the Nether trip's
  spares do.
- It does not open shulker boxes inside the chests for `!unload junk`.
- The trip home walks; it never flies.
- `!bring` picks its own chests (nearest first); you cannot choose the chest.
- It does not craft or place a chest of its own: with no chest at home it asks for one.

How it works: [dev/home.md](dev/home.md). Decisions 0028, 0035, 0040, 0044, 0052, 0096, 0137, 0175.
