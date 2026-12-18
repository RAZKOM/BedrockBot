# 0028: Home logistics: chest memory, a decision table for unloading, spare shulker boxes

Date: 2026-10-29. Status: accepted (PLAN.md Phase 7 wave 9, Track AG).
Server: BDS 1.26.60.6 (`bds-home`, flat, peaceful). Details and numbers: [../home.md](../home.md).

## Context

The owner asked for the bot to learn the chests at home within a radius, look inside them, decide
where to unload its stuff, and use a chest of empty shulker boxes when a chest fills up of regular item
stacks. Until now a job's produce went to one configured chest
(`--chest`, `stashChest`) or stayed in the inventory; the bot had no idea what any chest held. Track AD
(0025) left two open points this track depends on: the item_stack_request slot type per window
(shulker boxes `shulker`, barrels probably `barrel`), and the shulker box names being added to the
chest skill at load time from stash.ts.

## Decisions

1. **A chest memory, persisted beside the world cache.** One record per container block (chest,
   trapped chest, barrel, shulker box) within `homeChestRadius` (16) of home: position, kind, owner
   label, size, free slots, contents by name, room on partial stacks, empty / full shulker boxes, double
   chest partner, read time. It is a sidecar of the world cache directory (`chests.json` per dimension,
   flushed with the cache, like Track AF's herd marks), so it survives restarts and never mixes
   servers; without a cache it lives in memory. Every container the bot opens for any home job
   refreshes its record.

2. **Discovery from the world model plus the cache's marks.** Loaded columns are searched block by
   block, unloaded ones through the cache's marks; shulker boxes became marks (one line in
   `isInteresting`). Scans run on `!chests scan`, once per session when the bot first stands within 8
   blocks of home, and for a container that appears within the radius (a block update); a disappeared
   one is forgotten without a walk. Containers read in the last 10 minutes are not opened again. A
   window of 54 slots is a double chest: one record, the other half its `partner`.

3. **A pure decision table.** `planUnload` maps the inventory and the memory to (slot, count, chest)
   moves: (1) a chest that holds the item (most first), (2) a chest whose label names the item's
   category or the item, (3) the emptiest unlabelled chest; full chests are skipped, stacks split as
   chests fill. Never unloaded: what `!drop items` keeps (food, tools, armour, totems, ender chests),
   16 throwaway blocks, one empty shulker box. The executor walks to the nearest chest with moves,
   opens it, plans again with what it really holds, deposits, and repeats, so a stale memory costs one
   wasted trip, not a wrong deposit.

4. **Spare shulker boxes from the box chest.** When items are left and every chest is full, the bot
   takes an empty box from the chest holding the most boxes, places it next to itself (Track AD's
   `boxSpots`), fills it, breaks it, picks it up and stores the full box back (the slot it came from is
   reserved for it in the plan). `!unload all` empties full boxes it carries first.

5. **Slot types per window, set by the opener.** Every container opens as window_type `container`,
   but the request's `container_id` depends on the block: chests `container`, barrels `barrel`
   (verified: `container` is refused with status 50), shulker boxes `shulker`. `Containers.setSlotType`
   keeps it per open window and the chest skill sets it from the block it clicked; the stash step's
   switch of the Containers' private option is gone, and the shulker box names live in the chest skill.

6. **Model fixes found on the way.** A whole stack moved into an empty slot keeps its wire item (the
   NBT that says a shulker box is full), an ok response keeps it too, a refused request no longer
   undoes a slot the server rewrote meanwhile, and an ok response refills a slot it filled that
   another request's rollback emptied: the e2e caught the survival keeper's hotbar restock racing the
   box take and pickup and wiping a full box (or the kept cobblestone) from the model.

7. **Processes: a user job and a chore.** `!unload` and `!chests scan` are user processes (40); the
   automatic scans and unloads are one auto process at chore priority (30), only with no user process
   and the bot within 8 blocks of home. `autoUnload` (default on) unloads above 8 stacks of unloadable
   items or with a full box; a `!get` job that ends at home is followed by an unload whose line goes to
   chat. Both run on one `HomeLogistics` that serialises jobs.

## Consequences

- The owner can label chests (`!chests label x y z ores`) and ask `!stock coal` without the bot
  walking anywhere; the answers are as fresh as the last visit (shown as minutes in `!chests`).
- With `autoUnload` on, a bot that comes home loaded empties itself into the chests by itself; on the
  Realm the first scan of a session walks to every container near home once.
- Two chests set by commands do not pair in Bedrock; the e2e builds its double chest with the bot.
- Open: an ender chest step, a box pre-empted while placed stays standing (and is then read as a
  container at home), and with `all` the placer may pick a same-coloured empty box from the hotbar
  instead of the full one in the main inventory.

## Measured

e2e on bds-home (flat, peaceful), 2026-10-29. Final code: two gate runs of `home-chests` + `home-shulker` (5/5 green
each, 75.4 s per run with both files in parallel) and six runs of `home-shulker` alone (6/6); the figures span those
and the earlier runs of the same scenarios:

| What | Result |
|---|---|
| `!chests scan`, 5 containers (6 blocks) within 7 blocks | read in 5.9 to 6.1 s; memory equals truth:container for every container (counts, free slots, size) |
| `!unload`, 8 stacks into 4 containers (coal, logs, double chest, barrel) | 5.4 to 5.6 s, 4 chest trips, 12 requests (12 on the shared Containers) |
| autoUnload chore, 10 stacks after a 12-block `!goto` home | the unload itself 2.2 to 2.9 s (17 to 18 requests); done 5.8 to 6.9 s after the `!goto` |
| spare boxes: 30 stacks, every container full, 3 empty boxes in the box chest | 1904 cobblestone into 2 boxes (1728 + 176) in 14.1 to 16.4 s, 7 chest trips, 34 requests (37 to 39 shared: the survival keeper restocking the hotbar and the placer fetching the box); both boxes back in the box chest (NBT `Items` read from the chest window's inventory_content), 16 cobblestone kept (truth and model agree) |

The model fixes these runs led to (a whole stack keeps its wire item, a rollback restores only the slots the server has
not rewritten; the keeper's hotbar restock had left the model wrong in 3 of about 12 runs) are in
[docs/dev/home.md](../dev/home.md) "Model fixes (world/containers.ts)".

## Open points

- The placer picks the first hotbar box of the wanted name: with `all` and a full box that is not in the hotbar while an
  empty box of the same colour is, the empty one may be placed (it is then just picked up again; the full box stays
  carried).
- A pre-emption while a spare box stands placed left it there, where it counted as a container at home and the next
  scan read it. Superseded by decision 0052: a cancel breaks and picks the box up again (`placeBox`, the shared box
  state's `standing` and `recover`).
- No ender chest support (the slot type is unverified).

## Addendum (2026-12-09): a teleport ends a chest job; the unload names what left another way (Track RF7)

After each teleport during the home chore's chest read the bot walked home again to the next chest, and an unload line
counted stacks while some of the planned items had left the inventory another way (the keeper's throw) and were named
nowhere; its log read `unload: unload:`. Decided: a chest job seeing the bot moved more than 16 blocks by a teleport
ends where the bot is, with a log line and no walk back; the unload line adds `N <item> left the inventory meanwhile
(not into a chest)` for planned kinds that are neither carried nor stored. Measured: unit rf7.test.ts (3 cases, fail on
the base source). Details in [../dev/home.md](../dev/home.md) "One job at a time, but never for good".

## Addendum (2026-12-18): the ender chest (Track EC1)

The ender chest is no longer missing: decision [0175](0175-ender-chest.md) adds `!put ... in ender`, `!bring ... from ender`,
`!get ender_chest` and an ender step in the stash step (`stashEnder`, after the chest, before a shulker box), and the
chest skill opens ender chests (their window takes the chest's slot type, `container`). An ender chest is still no home
container: no scan, unload or tidy step uses it.
