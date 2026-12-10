# 0090: Room in the inventory (Track V1)

Date: 2026-11-15. Status: accepted; one new setting, `dropStone` (decision 6). Builds on
[0014](0014-survival-kit.md) (the keeper's junk and throwaway rules), the stash step of `!get` (docs/dev/get.md "Stash"),
the home unload (docs/dev/home.md "Decision table") and the Supply's carried boxes (docs/dev/home.md "Supply"). It is a new
record: none of those rules change; one more idle chore uses them, the home chore gets one more trigger, and two skills
that fetch an item into a full hotbar use the survival kit's exchange. Details and numbers: [../inventory.md](../inventory.md).

## Context

The owner asked for inventory management, "especially considering it's carrying shulkers at all times. But also
consider early game."

The live bot sat at 36 of 36 for hours: a worn netherite set, a netherite pick, shovel, sword and axe, a bow and 15
arrows, an elytra, 422 loose rockets (seven stacks) beside a fireworks box of 165, five empty shulker boxes, seven kinds
of food, 16 cobblestone and some mob drops. Why each slot stayed taken:

- Loose rockets are always kept (the flight kit). Nothing moved the ones beyond a trip into the fireworks box.
- The home chore unloaded above 8 stacks of unloadable items or with a full box. The bot carried 6 such stacks and its
  empty boxes counted for nothing, so it never unloaded, even standing at home.
- Empty boxes pile up: a fireworks box emptied by refills stops being the fireworks box (it holds no rockets) and the kit
  moves on to the next; the Supply empties carried boxes for food, torches and build blocks and keeps them; `!bring`
  loads whole boxes. Only the unload sends spares back, and it did not run.
- The keeper drops its junk at 36 of 36 only; idle, nothing else acted.

A full inventory picks nothing up: an ore's drop, a fight's loot, the box of a refill or a stash step coming back. And
two skills failed silently with it: the place skill's `selectItem` and the farm's click park a hotbar item in a free
main slot before bringing the wanted one in; with none free they returned `move_failed` and logged nothing (the same
fault the hotbar puller had, fixed in Track T2 follow-up 2).

A new bot fills the same 36 slots with stone, dirt, gravel and mob drops in an hour of mining. In a job the stash step
keeps it under 36 (it drops filler beyond 16 with no chest and no box); idle, nothing did.

## Decisions

1. **A floor of 4 free slots** (`ROOM_FLOOR`), planned on to 6 (`ROOM_TARGET`) once a pass starts. Four: a box step (the
   stash's, the Supply's, a refill's) needs one slot for the box coming back and one for what lies there with it (the
   Supply keeps two free for that: `ENSURE_MIN_FREE`); a fight's sweep and a dig's drop each bring a new kind; and the
   stash step starts below two, so the floor sits above it.
2. **The cheapest step that loses nothing, in a player's order** (`skills/inventory/room.ts planRoom`, pure):
   1. merge split stacks of one item (the same wire NBT): no box, no walk;
   2. drop the keeper's junk (rotten flesh, poisonous potatoes, string, spider eyes): before 36, not at 36;
   3. loose rockets beyond 128 (`ROCKETS_LOOSE`, two stacks; a Realm trip burns 19 to 31) into the fireworks box;
   4. below the floor only, what the unload would put away into a carried box with room: a `bot_loot` box, a box this
      chore filled, an empty unnamed box; never the fireworks box, a box it cannot read, one owed to a chest or a box
      holding anything else; never what a skill takes loose (torches, buckets, bone meal, the crafting table, pearls);
   5. with a crafting table within reach: redstone, lapis and emeralds into blocks when that frees a slot;
   6. stone-like blocks beyond `dropStone` (64) of each kind, dropped.
3. **Where.** Merge and rockets anywhere. Junk, box, compaction and stone away from the home chests: at home (home set,
   at least one container read, `autoUnload` on) the unload stores those, so the chore leaves them to it.
4. **When.** An idle chore (`tasks/process/room.ts RoomChore`, auto, priority 30): no user process (running, paused or
   held), no test series, nothing else in control for 3 s (a flight, a fight, a flee, the night shelter, the home
   return, a home job) and the inventory unchanged for as long (a pile of drops still being picked up), the kit, the
   stash and the logistics idle, no skill running, no hostile within 12 blocks, and at home no unload due. A command pre-empts it at once (priority 40 over 30) and its skill is cancelled; it never
   starts while an owner's trip or command exists, so it never delays one.
5. **The home chore unloads below the floor too** (`unloadWanted`): fewer than 4 free with anything to unload, a spare
   empty box included, as well as the old bars (more than 8 stacks, a full box). The spares go back to the chest of
   spares, all but the stash step's one, as before.
6. **`dropStone` (default 64)**: the one rule that drops something a player might keep. It is what the stash step already
   does in a job (there keeping 16); idle it keeps more, never drops what a `!get` of the last hour was getting, never
   at home, and says so in chat. 0 turns it off. No setting for the rest: merging, the junk the keeper drops anyway,
   rockets into their own box and loot into a carried box lose nothing (`stashShulker` off stops the box step).
7. **The owner sees what matters.** One `inventory: ...` log line per step and one per pass. At most one chat line per 10
   minutes, only for loot boxed or stone dropped. With the room short and no step left, one line asks (a chest at home,
   an empty box, `!set dropStone`), at most once an hour for the same reason.
8. **The bot does not craft and place a chest** of its own when it has a home and no chest. It cannot tell a build or a
   path from open ground, and a chest placed in the owner's base is worse than a line asking for one.
9. **The two silent faults use the kit's exchange.** The survival kit registers its `exchange` under the inventory model
   (`container/exchange.ts`); the place skill and the farm click, with no free main slot, swap the wanted item with the
   hotbar item they would have parked (the same choice: no durability first, the selected slot last, never a wanted
   item). With no exchange, or one refused, they say why in the log, once a minute an item and reason.
10. **Not known, left:** items the owner gave in the last minutes. The bot cannot tell a gift from a pickup; the rules
    above drop only junk and, with `dropStone`, stone beyond 64 of a kind.
11. **Spare boxes go back on their own** (follow-up after the first deploy: at home the live bot freed 5 slots by its
    room pass and kept its five empty boxes, because 5 free and 6 stacks meet neither unload bar; the owner's
    complaint was the boxes). With nothing to unload, the home chore runs a `spares` job whenever it is idle at home
    with `autoUnload` on, whatever the free slots: the empty unnamed boxes beyond the stash step's one go into the
    chest of spares (a read chest holding an empty box or labelled for boxes, with a free slot), nothing else moves.
    It reuses the unload's deposit trip (`planUnload(..., { spares: true })`, `HomeLogistics.returnSpares`). A job
    that moved no box or left one waits 10 minutes. With no chest of spares, or only full ones, the boxes stay and the
    chore says so once in the log and chat (again only after a chest with room was known in between): a box put into
    some other chest would mix the spares with the stock, and the owner may not want them there.
12. **A merge needs the same wire NBT, and a named box is the owner's** (Track V1c, found by the test presets of
    Track T3). The deposits picked the first partial stack of the same name and metadata, so rockets of another
    flight (or explosions) were sent onto it and refused with error 55; three refusals ended the rocket step with 0
    moved. Every partial-stack choice in the chest skill (deposit, depositSlots, take), the Supply's slot count and the
    refill's room now use the merge step's `stackKey` through `stacksOnto`: the same key first, else an empty slot,
    else a stack whose wire item is not known (the old rule). The loot step took any empty box, a box named by the
    owner for something else included; an empty box with a custom name other than `keepBoxName` is never a candidate.
    On the Realm the box and rocket steps then failed with `the box is not in the hotbar` (the box in the main
    inventory, the hotbar full) and a box set down once did not open. The kit's move into the hotbar now uses its
    `exchange` and returns why it failed; a box that does not open is clicked once more and the block over its lid is
    logged. The lid rule was measured on BDS (open under plants, shut under any collision box) and is the box cell's
    rule plus no snow layer or fire. Not reproduced on BDS: on bds-home a full hotbar brought the box in every time, so
    the Realm cause is left to the next run's reason line.

13. **A drop stays dropped** (Track V1 follow-up 3). On the Realm the stone step dropped 434 cobblestone three times in
    12 s: the bot stood still, the stacks lay at its feet, and the server handed them back once their pickup delay
    (about 2 s) ran out; a fight's `collect r=8` walks to the bot's own throwaways too. Bedrock picks items up on the
    server side when the player's box touches them, so the bot cannot refuse a pickup it stands in. Two rules
    (`skills/inventory/thrown.ts`): every drop request of the keeper (`!drop`, the junk and stone steps, the stash
    step's filler, the junk at 36 of 36) is announced first, and an item actor of that item spawned at the body within
    2 s is the throw; every collect skips those runtime ids for 5 minutes (an item's despawn time). By entity id, so a
    zombie's rotten flesh next to the bot's own is still picked up. And the junk and stone steps throw towards a
    direction with no block within 3 cells at the feet and the head, looking a little up, and walk at least 4 blocks
    away from what landed within 3 (`throwAway`). The keeper's own junk drop at 36 of 36 does not move the body (it runs
    during jobs; the collector rule still holds there).
14. **The box is followed by what it is, not by its slot** (Track V1 follow-up 3). Same session: the plain box in slot
    18 was brought into hotbar 2 by an exchange whose victim was the fireworks box (the only hotbar slot to give), the
    right box was placed, and the step judged it `placed another box than the one wanted`. The place check compared
    each other box's slot and name before and after the place; any move of another box in between (the fireworks box
    now in 18, a resync after the lost packet that renumbers the slots, a keeper move) read as a wrong placement. Now
    the check is a census of the boxes carried by identity (name, custom name, contents; never the stack id, which a
    resync renumbers), wherever they lie: every other box must still be carried, and the wanted one gone or still
    there (its slot update not in yet). A real wrong placement says which box went (`gone from the inventory:
    red_shulker_box 1 -> 0`). The exact Realm event between the exchange and the check is not known (the log has no
    line for it); the next one is named in the reason.

## Consequences

Measured on bds-home, the inventories set by truth (docs/decisions/0090-room-in-the-inventory.md "Measured" has the table):

- The live inventory idle away from home: 0 free -> 8 in each of 5 runs, the pass 4.0 to 5.1 s: three merges and 294
  rockets into the fireworks box (128 loose stay), nothing dropped or boxed besides, every item counted.
- An early-game inventory: from 0 to 2 free (the keeper's drop at 36 of 36) to 10 in each of 5 runs: a merge and 434
  cobblestone dropped, 64 kept; 8 more stacks given, 2 -> 10 again; nothing of worth lost.
- At home the same live inventory unloads at 0 free (7 stacks, under the old bar of 8) and 4 spare boxes go back.
- At home with 5 free (the live bot after its first pass) the spares job puts 4 boxes into the chest of spares and
  nothing else, 5 -> 9 free in 7 to 8 s, 5 of 5 (main e372ee3d: nothing in 60 s); with no chest of spares the boxes
  stay and one line says why.
- A placement or a farm click with 36 of 36 and the item in the main inventory works (the kit's exchange); before it
  failed with nothing in the log.
- A box step sets a box down next to the bot (not on a ledge, beside water or lava, or under sand or gravel: the flight
  kit's `unsafeBoxCell`) and picks it up again; no step with a hostile near.
- A drop stays dropped (decision 13; bds-home, the early preset, one run each): 434 cobblestone dropped once, 60 s idle
  with no drop again and 10 free throughout, then a fight whose collect took the zombie's 2 rotten flesh and left the 7
  thrown stacks. Main's code in the same run: the fight's collect took the 434 cobblestone back and the chore dropped
  twice more; the idle part held on BDS on main too (the Realm's pickup at the feet was not reproduced).
- The box followed through an exchange (decision 14): the Realm's hotbar on bds-home, the plain box exchanged with the
  fireworks box and filled, 165 rockets kept; also on main (not reproduced on BDS; the unit test moves another box
  during the place and fails on main).
- Not done: no chest is crafted; owner gifts are not known; the panel shows no room state; no run on the Realm.

## Measured

On bds-home (flat, peaceful, the truth pack; the inventory set slot by slot under a held user process, then the hold
released and the chore left alone), 2026-11-15, on a PC:

| Case | n | Before (main 058ae4b6, the same cases, 1 run each) | With this decision |
|---|---|---|---|
| The live inventory idle away from home: 36 of 36 (the netherite kit, 422 loose rockets in 7 stacks beside a fireworks box of 165, 5 empty boxes, 7 kinds of food, three split stacks) | 5 | 0 free after 45 s, no line in the log: nothing merges, the rockets stay loose | 0 -> 8 free in every run, the pass 4.0 to 5.1 s (7.3 to 8.4 s after the release, the 3 s quiet included): 3 merges and 294 rockets into the fireworks box (128 loose, 459 in the box); nothing dropped, every item counted loose and boxed |
| Early game away from home: stone tools, torches, bread, coal, raw iron and copper, flint, logs, lapis, 498 cobblestone in 9 stacks, deepslate, dirt, gravel, andesite, diorite, granite, tuff, rotten flesh, string | 5 | 2 free after 45 s: the keeper dropped the rotten flesh and string at 36 of 36 (`keeper: stocked 0, dropped 7`) and nothing more; the next two new kinds fill it again | from 0 to 2 free (the keeper's drop) to 10 in 5.0 to 5.2 s (the pass 1.6 to 1.7 s): a merge of 20 cobblestone and 434 cobblestone dropped (64 kept); then 8 more stacks of cobblestone given: 2 -> 10 free in 1.3 to 1.4 s, 512 dropped; no tool, food, ore, coal, torch, log, flint, bone or lapis lost |
| The place skill and the farm click with 36 of 36, the item in the main inventory (the hotbar 9 kinds no job wants, the main inventory dirt) | 5 a skill, before and after | main's code: `move_failed`, nothing in the log (not run on main; this code with the exchange taken away: `move_failed` and `no hotbar slot for cobblestone (slot 20): the inventory is full (36 of 36) and no exchange is wired`, in runs 1, 3 and 5: once a minute) | placed and clicked in 5 of 5 each: `cobblestone moved from slot 20 to 8 (bone exchanged into 20: the inventory is full)`, `stone_hoe moved from slot 20 to 7 (brick exchanged into 20: ...)`; nothing lost (one cobblestone placed) |
| The live inventory at home with chests and a chest of spares | 5 | 7 unloadable stacks, under the bar of 8, and no full box: no unload in 60 s, 0 free | the slot trigger in 5 of 5: 10 stacks into 2 containers and 4 spare boxes back to the chest of spares (one kept), 0 -> 11 free in 9 to 10 s; the kit, the rockets, the food and the reserves stay, every item counted in the chests |
| The same at home after the room pass (5 free, 7 unloadable stacks, no full box, 5 empty boxes); the spares job (decision 11) | 5, before and after | main e372ee3d, 5 runs: nothing in 60 s, 5 free, the 5 boxes carried, no unload or room line | the spares job in 5 of 5: 4 boxes into the chest of spares (one kept for the stash step), 5 -> 9 free in 7 to 8 s (the trip 1.5 to 1.9 s); nothing else left the inventory or reached a chest, no unload and no room pass |
| The same with no chest of spares (no chest holds an empty box, none is labelled for boxes) | 1 | - | the boxes stay (nothing moved in 15 s more) and one line in chat and the log: `home chore: I keep 4 spare shulker boxes: I know no chest of spares at home (...)` |

The first three cases run with every item counted: what left the inventory is in the fireworks box, in a carried box
or, for junk and stone only, on the ground.

## Measured: a drop stays dropped

On bds-home (`test-inv` e2e, the early preset away from home, 2026-11-16, one run each): the stone step dropped 434
cobblestone once (7 stacks seen thrown, the walk out of reach ok); 60 s idle after it: no drop again, 10 free before
and after, 64 cobblestone carried, the 7 stacks still on the ground. Then a zombie summoned beside the bot and killed
by the guard: its collect `gained {"rotten_flesh":2}`, the 7 stacks left lying, no drop again. On main's code the same
run: the idle part held too (BDS did not hand the stacks back to a bot standing still; on the Realm it did), but the
fight's collect took back all 434 cobblestone (`gained {"cobblestone":434,"string":2,"rotten_flesh":5}`) and the room
chore dropped twice more.

The box followed through an exchange (decision 14): the `test-inv` e2e case with the Realm's hotbar (tools in every
slot but the fireworks box's) brings the plain box in by exchanging it with the fireworks box and fills it
(`2 -> 21 slots free`, the fireworks box's 165 rockets kept). After the first deploy, a home room pass of the live bot
moved 320 rockets into the fireworks box (0 -> 5 free) and then kept its five empty boxes: the gap the spares job
(decision 11) closes. That case passed on main's code too: BDS did not reproduce the
Realm's false verdict, which the unit test reproduces by another box moving during the place.

## Addendum (2026-12-09): the stash step's box is for the field, and its contents count (Track RF8)

On the Realm a wood gather stashed 31 logs into the stash step's box and its progress went back from 31 to 0; the
`!unload all` that followed said `unloading 5 stacks` and then stored 24, the box's 19 among them. Decided, keeping
decision 11: the one unnamed empty box carried is the stash step's, and filling it in the field is what it is for;
`!unload` empties it at home and keeps it, and the spares beyond it go to the chest of spares. What changes is the
counting: a job that counts its own item counts it inside carried boxes too (tasks/gatherWood.ts `logsHeld`, from the
box's wire NBT), so a stash into the box neither lowers the gather's count nor counts twice; the unload's first line
counts the stacks it will take out of boxes by the same rule as the emptying (skills/home/unloader.ts `boxesToEmpty`,
`unloadStartLine`: `unloading 24 stacks (19 of them out of 1 shulker box) into 90 known containers`). Measured: unit
rf8.test.ts (fails on the base source).

## Addendum (2026-12-09): a box that did not open, a throw that came back, the box's count (Track RF9)

On the Realm a stash step's box got no answer to one click and the step dropped its filler instead (`moved nothing in
0 requests`); a fight's junk throw said `threw away 7 rotten_flesh` and the walk to the fight's orbs picked them back
up with no line; the unload's start said `26 stacks (23 out of 1 shulker box)` and its end `unloaded: 23 stacks`.
Decided, keeping point 13: the stash step clicks a box that did not open once more before the drop step and its line
says the box did not open; the junk throw's line counts what left the inventory; the walk to orbs keeps off the bot's
own throws; every pickup of the bot's own is logged (debug inside a collect or a job, info otherwise; no chat); the
unload's first count runs the planner's keep rules on the inventory as it will be after the boxes are emptied, so it
counts what the end counts. Measured: unit rf9.test.ts and stash.test.ts (fail on the base source).

## Addendum (2026-12-09): a home throw lands away from home, and walks keep farther off it (Track RF10)

On the Realm an unload's junk throw by a chest beside the home door flew out of the door; the walk out of reach went
3 blocks on the same way, and the next `!goto home` walked back over the stack and carried it again, with no line at
info. The planner's cost on an own throw (about 36 ticks a cell) lost to a straight way home. Decided: the home throws
name where the bot walks next (home, however far, `ThrowAwayDeps.goesTo`): the throw lands on the far side from it and
the walk out of reach keeps no farther from it than the bot stood plus a block (with no such walk, any way out); an
own throw's planner cost counts 3 times (`THROWN_WEIGHT`, about 107 ticks a cell: a detour of up to about 30 blocks a
cell wins); a pickup of an own throw logs at info whatever runs, other pickups at info with no job or on a walk and at
debug in a collect or a job that picks up as its work. The guard's collect and the mend watcher's walk to a fight's
orbs throw the junk they picked up the same way. Measured: unit rf10.test.ts (fails on the base source). Not measured:
a home throw on a real home (the e2e home is flat ground).

## Addendum (2026-12-09): every throw lands away from the next walk (Track RF11)

Track RF10 named home as where the bot walks next for the home throws only, and the walks kept off own throws only
after the first home throw had installed the cost. Decided: every junk throw (the home throws, the room chore's drop,
the stash step's drop stage) asks the process manager where the bot walks next (`ProcessManager.nextWalk`: the goal of
the running job's walk, else of the paused or queued job of the highest rank; a process tells it by `walkGoal`), home
when none walks on, and the survival kit installs the planner's cost on own throws (`THROWN_WEIGHT`) from the start.
A home throw also keeps out of the cells the chests are read from (`standCells`: beside each container within 16
blocks, the one the bot stands at too; no landing within `THROW_STAND_R`, 2.5 blocks, of one while a free direction
lands clear of them all): on the Realm an unload threw into the chest aisle and the home chore, reading the next
chest 42 s later, carried the throw again. Measured: unit rf11.test.ts W2 (fails on the base source: the throw went
along the aisle). Not measured: a throw during a job on a real world.

## Addendum (2026-12-09): off the ways the home chores walk, remembered while they lie (Track RF12)

The stand cells beside the containers were not enough: with two rows of chests 8 blocks apart, the unload's throw
from beside the second row landed in the aisle 2.8 blocks from every stand cell, and the chest reading that crossed
from row to row 6 minutes later carried the pile again (the walks no longer knew it: own throws were remembered 5
minutes, and the pile had not aged while the bot was 100 blocks off). Decided: a home throw keeps off the straight ways
between the stand cells, home and the places the chores use there (a bed, a furnace, a table, an anvil) no more than 12
blocks apart, and the cells within 2.5 of them (`walkCells`); when no free direction lands off them, the bot first walks
to the nearest cell within 12 from which one does (`clearThrowSpots`, never digging or placing), else throws where it
stands as before. Own throws are remembered 30 minutes (`THROWN_REMEMBER_MS`), each while its actor lies. Measured: unit
rf12.test.ts F3 (fails on the base source). Details in [../dev/inventory.md](../dev/inventory.md) "A drop stays dropped".

## Addendum (2026-12-10): a throw lands away from the orbs and items lying near (Track M15)

Away from home on the Realm a junk throw landed by a kill's orbs: the walk to them was refused for it, and a fight there
picked the throw back up; the walk's junk whose throw was refused was said three times in a second. Decided: every junk
throw keeps away from the experience orbs and the items (not its own throws) lying within 16 (`keepOff`), as a home
throw from the containers; a round whose throw left nothing ends the rounds, said once. Details in
[../dev/inventory.md](../dev/inventory.md) "Not onto the orbs and items lying near".
