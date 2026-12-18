# Storage: how it works

The stored half of the panel's Items tab is one pure index over what the bot already knows (the chest memory in every
dimension plus the carried items), a ranked search with groups and aliases, a pushed summary topic with the details
fetched, and actions that are visible chat commands. No new scanning. The user side, with the generated groups, aliases
and actions tables, is [../storage.md](../storage.md). Decisions: [0065](../decisions/0065-storage-database.md);
[0156](../decisions/0156-panel-by-the-owners-questions.md) put it in the Items tab with the inventory. The chest memory
is filled by the home logistics ([home.md](home.md)): the unloader, `!chests scan`, and every container the bot opens.
`!stock` answers in chat from the same counting, so the chat and the panel never disagree. The panel itself is
[../panel.md](../panel.md), the map [../map.md](../map.md).

## The index

`bot/src/skills/home/storage.ts` (`buildStorageIndex`, `StorageIndex`) is pure: the same input gives the same answer,
with no bot state and no I/O. Its input:

- the chest memory per dimension (`ChestMemory.byDimension()`: dims 0, 1 and 2, plus any other that was loaded);
- what the bot carries (inventory slots 0 to 35). A carried shulker box adds its contents, read from the wire item's
  NBT, the same reading the inventory grid uses;
- the bot's ender chest as last read (`ender`: counts by item and `readAt`; world/cache/ender.ts `EnderMemory`, Track
  EC1, decision 0175); never read (`readAt` 0): left out;
- home (taken as the overworld: the home point has no dimension) and the bot's position and dimension;
- now, and the stale age (`STALE_MS`, 24 h).

What it answers:

| Question | Method | Notes |
|---|---|---|
| totals per item | `items` | `total = loose + boxed + carried + ender`; `places` = containers holding some |
| where an item is | `where(name)` | the bot first (it is at hand), then its ender chest (`where: 'ender'`, no position: every ender chest opens onto it), then containers by count, nearest home first on a tie; each place has `count`, `loose`, `boxed` (inside its full shulker boxes), `readAt`, `distHome`, `distBot` (same dimension only, else null), `unreachable` |
| totals per category | `categories()` | the unloader's categories (`categories.ts`), biggest first |
| containers by fullness | `byFullness()` | slots used / size, read containers only |
| freshness | `freshness` | `known`, `read`, `never` (found but never opened), `stale` (read over 24 h ago), `unreachable`, oldest / newest read, per dimension |
| one container | `container(dim, pos)` | with its record (slots, boxes, per-box contents) |

The second half of a double chest is never a container of its own (`partnerKeys`). The record that names a partner
counts, and the partner does not.

**Shared with `!stock`.** `skills/home/stock.ts` holds the counting: `partnerKeys`, `itemQuery`, `itemMatches`,
`stockRecords`, `stockTotals` and `stockHits`. `memory.ts` `stockLine` only words the reply, and the index counts loose
plus boxed the same way. The unit test "agrees with !stock" checks that the totals are equal. `!stock`'s replies and
its tests did not change.

## Search

`bot/src/skills/home/search.ts` (`searchStorage`) takes a query the way the owner would type it:

- item names (`diamond`, `iron_ingot`, `minecraft:coal`);
- readable names (`iron ingot`), and the game's own display names from the item registry (minecraft-data
  `bedrock_1.26.51`, the same data as `maxStackOf`): `steak` finds `cooked_beef`;
- plurals: `diamonds`, `torches`, `berries`;
- common words, through groups and a small alias table.

Ranking, then by how many the bot has:

| Score | Rule | Example |
|---|---|---|
| 100 | the exact item (any singular form) | `diamonds` -> diamond |
| 90 | an alias member, in the alias order | `iron` -> iron_ingot, raw_iron, ... |
| 80 | a group member | `ores`, `logs`, `food`, `tools`, `armour`, `shulker` |
| 60 | the name starts with the query | `diam` -> diamond |
| 50 | every word is a word of the name or of its display name | `iron` -> iron_sword |
| 35 | every word starts a word of the name | `pick` -> diamond_pickaxe |
| 20 | the query is inside the name | `ak_lo` -> stripped_oak_log |

An answer lists at most 12 items (`more` counts the rest), each with at most 8 places (`morePlaces`). When the query
names one real item exactly and none is known, `none` names it. A query that names a group also returns the group's
total and number of kinds.

### Where the groups and aliases come from

Groups come from metadata wherever it exists: the unloader's categories, the survival tables (durability, armour
slots) and name patterns over the item registry. The groups table in [../storage.md](../storage.md) "Groups" is
generated from `STORAGE_GROUPS`; the guard test compares it with that file and fails until it matches (it prints the
table to paste).

Aliases are for words that have no metadata behind them: the word maps to the items it means, most likely first. Every
name must be a real item, and the guard test checks that. The aliases table in [../storage.md](../storage.md)
"Aliases" is generated from `STORAGE_ALIASES`.

## Wire

`bot/src/health/panel/storage.ts` (`StorageLive`) owns the storage wire. Every route sits behind the panel's sign-in like
the rest of `/api/`. Other methods get 405.

| Request | Answer |
|---|---|
| `GET /api/storage` | `StorageOverview`: the summary (below), every category with all its items, every read container by fullness, the never-opened ones |
| `GET /api/storage/search?q=diamonds` | `StorageSearchAnswer`: `searchStorage`'s answer plus `recent[item]`, its last 5 deposits and withdrawals; `q` is cut to 64 characters |
| `GET /api/storage/container?x=&y=&z=&dim=0` | `StorageContainerAnswer`: one container as remembered (counts by item, inside boxes, per box, the partner); 400 for a non-integer, 404 when none is remembered there |

**Topic `storage`** (state, on `/api/stream`). The value is `StorageSummary`:

- `rev`, `staleMs`;
- `me`: who a panel command runs as (the first owner name, else null for the console);
- `containers`: the freshness counts plus slots used / size;
- `totals` (items, kinds, carried, and `ender`: what the ender chest holds) and `enderReadAt` (0: never read);
- each category with its top 4;
- the 5 fullest containers;
- the 8 newest changes.

The topic refreshes 400 ms after a change (`REFRESH_MS`), so a burst of changes is one delta. A change is any of:

- the chest memory changing: `ChestMemory.onChange`, on every `set` and every real `delete`, in any dimension;
- the bot's inventory changing (window 0);
- a `container.deposit` / `container.withdraw` event arriving.

The topic is also sampled every 5 s while a stream listens, because the stale count moves with time alone. A rebuilt
chest memory, such as the world cache opening late, is followed: the watch re-subscribes when the memory or the
inventory changes identity.

**Recent changes.** These come from the event store ([../events.md](../events.md)): `container.deposit` and
`container.withdraw`. The newest 200 are read once at start (`events.query`) and then followed live
(`events.subscribe`). The view is read-only: the event store already records every deposit and withdrawal the bot
makes, so nothing new is written.

## The view

`client/storage.ts`, phone first (360 px up), in the panel's Items tab ([../panel.md](../panel.md) "Items"). The search
covers what is carried and what is stored; results come 200 ms after the last key. Under it, one of three (`data-iv`):
**Carried** (the inventory grid, [../panel.md](../panel.md) "The inventory grid"), **Stored** (the containers'
freshness, Read them now through the preview of `!chests scan`, the totals by category) or **Changes** (the newest
deposits and withdrawals). Items is a dock tab on a desktop and a tab of the phone's tab bar (`client/views.ts`,
`views.shows('items')`). It joins the `storage` topic the first time it shows. Without a stream it fetches
`GET /api/storage` every 10 s while it shows.

## Actions

Every action that changes anything is one chat command through `POST /api/cmd`, like every panel action. The panel's
preview shows the exact command (`page.preview({ title, cmd })`), **Run now** or **Add to queue** posts it, and the
reply shows over the command bar. The actions table in [../storage.md](../storage.md) "Actions" is generated from
`STORAGE_ACTIONS` (`client/storedefs.ts`), and the guard test checks that every command is registered.

**Bring...** (`client/bring.ts`) is one picker shared by Items and the map's chest sheet; it builds the command and
opens the preview. Panel commands run as the first owner name (`chat.owners.names[0]`, the summary's `me`); with no
owner configured the panel runs as the console. `!bring` takes from the chests its own planner picks (nearest first,
loose stacks before boxes), not from a chosen chest; the picker says so. Choosing the source chest is an open point
(decision 0065 "Open points"). Run now is off in the preview while the bot is not spawned, like every action; Add to
queue still works.

**Show on map** switches to the map, turns follow off, centres on the container and zooms in to at least 6 px per
block. It draws a ring for 12 s (`HIGHLIGHT_MS`). A container in another dimension gives a toast, because the map
shows the bot's dimension.

**The map's chest sheet**: a tap next to a remembered chest with contents adds **Bring...**. It opens the picker with
what that chest holds (from `/api/marks`), and its note names the chest.

## Files

| File | What |
|---|---|
| `skills/home/stock.ts` | the counting shared by `!stock` and the index |
| `skills/home/storage.ts` | the index (`buildStorageIndex`, `StorageIndex`, `STALE_MS`, `storageKey`) |
| `skills/home/search.ts` | the search (`searchStorage`, `scoreItem`, `parseQuery`), `STORAGE_GROUPS`, `STORAGE_ALIASES`, the item registry, the generated tables |
| `world/cache/chests.ts` | the hook: `ChestMemory.onChange`, `ChestMemory.byDimension` (both optional on `ChestMemoryStore`) |
| `health/panel/storage.ts` | `StorageLive`: the routes, the `storage` topic, the recent changes, `carriedOf`, `changeOf` |
| `health/panel/index.ts` | wires `StorageLive` (memory: the running home control's, else the world cache's; the ender memory the same way; home; bot; `runAs`) |
| `health/panel/client/storage.ts`, `bring.ts`, `storedefs.ts` | the Items tab's search, Stored and Changes, the Bring picker, the actions as data |
| `health/panel/page.ts` | `itemsHtml`, `bringSheetHtml`, the CSS |
| `health/panel/budgets.ts` | `storage`, `storageDelta`, `storageSearch`, `storageFetch` |

## Recipes

### Add a search group

1. Add an entry to `STORAGE_GROUPS` in `skills/home/search.ts`: an `id`, the `words` that name it (singular and
   plural, lower case, not already a group word or an alias), the `doc` line, the `source`, and `match(name)`. Prefer
   metadata (a category, a survival table, a name pattern) to a list.
2. Run `pnpm --filter bot exec vitest run --project unit test/unit/health/storage-guards.test.ts`. It fails and prints
   the new groups table; paste it between the `storage:groups` markers in [../storage.md](../storage.md).
3. The guard also checks that the group matches at least one registry item and that its words are unique. Add a line
   to the search test in `test/unit/skills/home-storage.test.ts` if the group should find something specific.

A word with no metadata behind it goes in `STORAGE_ALIASES` instead: word to items, most likely first, every name a
real item. Then paste the aliases table the same way, between the `storage:aliases` markers.

### Add a storage action

1. Add it to `STORAGE_ACTIONS` in `client/storedefs.ts`, with its chat command words (or `''` for a local action) and
   its `doc`. Build the command with a pure helper in the same file, such as `bringCommand`.
2. Wire the button in `client/storage.ts` (or `bring.ts`). It opens the preview with the exact command,
   `page.preview({ title, cmd })`, which sends only on Run now or Add to queue.
3. Run the guard test and paste the actions table between the `storage:actions` markers in
   [../storage.md](../storage.md). The guard checks that the command is registered (a subcommand must be in that
   command's help) and that docs/storage.md names it.
4. Add a page test in `test/unit/health/panel-storage-page.test.ts`: the command in the preview, nothing posted
   before Run now, the reply shown.

## Reviewer checklist

- [ ] Counting changes go in `stock.ts`, so `!stock` and the index stay equal; `!stock`'s replies and tests do not
      change.
- [ ] The index stays pure (no bot state, no I/O) and reads only what the bot already knows: no new scanning, no
      container opened by the panel.
- [ ] A new group or alias is in the generated tables in docs/storage.md, resolves to real items, and does not reuse a
      word.
- [ ] A new action is in `STORAGE_ACTIONS` and in the table in docs/storage.md, sends one registered chat command
      through `POST /api/cmd`, and shows the exact command in the preview before it is sent.
- [ ] `!bring`'s planner is unchanged; the view never claims to choose the source chest.
- [ ] Budgets (`storage`, `storageDelta`, `storageSearch`, `storageFetch`, and `html` / `modules` for the page) hold in
      `panel-storage.test.ts` and `panel-budgets.test.ts`. A raise comes with the reason in `budgets.ts` and
      [../panel.md](../panel.md) "Budgets".
- [ ] Browser modules import only `./x.ts` and `../shared.ts`; `shared.ts` gets only `export type` and constants.
- [ ] A new `!set` setting is in `SETTING_GROUPS` (`chat/help.ts`).

## Tests

- Unit:
  - `test/unit/skills/home-storage.test.ts`: the index (totals, carried boxes, where, freshness, partners,
    categories, fullness, agreement with `!stock`), the search (plurals, the common words, ranking, none, limits,
    display names) and the chest memory hooks;
  - `test/unit/health/panel-storage.test.ts`: the routes over HTTP, the topic's snapshot and deltas after a memory,
    inventory or event change, a burst as one refresh, the stored events read at start, a replaced memory followed,
    and the budgets on a 512-container worst case;
  - `test/unit/health/panel-storage-page.test.ts`: Items on the fake DOM (the tab, the topic, Carried, Stored and
    Changes, search as you type, Bring with the exact command in the preview, Show on map, the scan's preview, the poll
    without a stream, the map chest's Bring...);
  - `test/unit/health/storage-guards.test.ts`: commands registered, the Bring commands parse as `!bring` arguments,
    the three tables in docs/storage.md equal the registries, groups and aliases resolve.
- E2E `test/e2e/panel-storage.test.ts` on bds-home: the truth pack fills two chests (one with a shulker box of
  diamonds) and the bot reads them. Then it checks:
  - search "diamonds" finds both places with the right counts (the box flagged), and the totals match;
  - a bot deposit shows on the stream and in "recently changed";
  - Bring 2 from the view's command delivers;
  - `!stock` replies unchanged.

The budgets and the live timings are in decision 0065 "Measured". The worst case (512 containers, every slot a
different registry item, a box in each) prints its sizes with:

```sh
PANEL_MEASURE=1 pnpm --filter bot exec vitest run --project unit test/unit/health/panel-storage.test.ts --silent=false
```
