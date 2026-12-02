# 0016: Farming and legit mining: skills on the existing stack, an exposure rule instead of x-ray

Date: 2026-10-29. Status: accepted (PLAN.md tasks 7.13 and 7.14, Track U). Server: BDS 1.26.60.6
(`bds-farm`, flat world, peaceful, truth pack). Details and numbers: [../farming.md](../farming.md),
[../mining.md](../mining.md).

## Decisions

1. **Both are loops over existing skills, siblings of GatherWoodTask.** `FarmTask` and `MineTask`
   use the public BotSkills calls (goto, dig, place, collect, open / deposit / close) and the
   navigator's `plan` and `grid.stand`; nothing in the navigator, terrain, place, dig, tree or combat
   modules changed. They take their dependencies injected (unit tests drive them with fake worlds),
   and their settings (`useBoneMeal`, `mineTunnelLen`) as getters so a runtime settings registry
   ([0012](0012-process-manager-and-settings.md)) can drive them without a restart.

2. **Planting is a placement; bone meal is its own small click.** Verified on BDS: a seed is
   planted by PlaceSkill's packet unchanged (`inventory_transaction` item_use / click_block on the
   farmland's top face, `held_item` = the seed; the server answers with the crop at growth 0 and a
   `playerPlaceBlock` event). PlaceSkill refuses non-replaceable targets and UseSkill knows only
   doors and the like, so bone meal on a crop goes through a 150-line sibling (`skills/farm/click.ts`,
   same transaction, resolves on the crop's `update_block`) rather than widening another track's
   module.

3. **Trampling is avoided by choosing where to stand, not by a planner hook.** Measured: walking
   never tramples farmland, falls of 0.75 or less never did, 0.9 to 1.25 sometimes, 1.5 and more
   always; a jump in place on farmland usually does. The planner has no per-cell rule this wave, so
   the farmer picks standing cells off the farmland when they reach the work (with a planning margin
   for the 0.3-block stop tolerance), plans the route first (`nav.plan`) and refuses one whose drop
   lands on farmland, and never jumps itself. A field with a raised rim would still be crossed by
   walking, never by dropping in.

4. **Legit mining = an exposure rule the bot keeps itself.** BDS sends every block of a loaded chunk
   (no anti-xray), so the bot could see every buried ore. A block becomes a target only once a face
   of it is open (a loaded neighbour without a collision box that is not a liquid) or next to a block
   the bot dug; buried blocks are counted but never stored. Exposure is not visibility (a sealed air
   pocket counts); a line-of-sight rule would forget ores the bot walked past and was rejected for
   targeting, but it is applied to the dig itself: the bot digs only blocks on its line of sight to
   the target (and under the navigator's break safety rules).

5. **Safety before reach.** A target is checked with the navigator's own `breakBlocker` (never next
   to water or lava, never under sand or gravel, never the block under the feet) before any walking;
   a failing target is blacklisted at once, a target that fails 3 times too. The planned route's dig
   count is checked against `mineTunnelLen` before walking. Mining stops below health 8 and when no
   pickaxe is carried for a block that needs one.

## Consequences

- No planner change was needed, but a per-cell "do not drop here" rule (and a get-to-block goal,
  7.10) would make the trampling rule exact instead of route-checked.
- Ore memory lives in memory only; the world cache ([0015](0015-world-cache.md)) can persist it.
- `!stop` (PvE) does not stop `!farm` / `!mine`; the process manager (7.8) will unify that.

## Measured: mining

Server for this and "Measured: farming": BDS 1.26.60.6 (container `bds-farm`, udp/19186, RakNet, offline, flat world,
peaceful, survival, operator, `server-authoritative-block-breaking` on, TICK_DISTANCE 10), bedrock-protocol
`c9e1fbf2` / minecraft-data 3.117.0 + the 1.26.60 patch.

e2e `mine-cave`. Layout: stone 21 x 7 x 13 with a 3 x 3 x 17 corridor sealed by 2 blocks of stone at its west end; 9
exposed coal ores in the corridor walls at feet, head and ceiling height, one with a lava source right behind it; 4
coal ores buried two blocks deep; the bot starts outside with a stone pickaxe.

| Measure | Result |
|---|---|
| `mine coal_ore` x 9 | `none_left` after 46.2 s (first run), 71.4 s (run A, while the farm suite ran on the same server), 41.9 s (run B): the 8 safe ores mined, the lava one skipped (`next_to_liquid`), the 4 buried never targeted and still there (truth), 8 coal in the inventory (truth), 0 corrections, 0 failures |
| drops | run B: 3 pickup walks next to the holes; before that fix a run ended with 4 of 8 coal in their holes |
| tunnel | 4 blocks (the 2 x 2 seal, by the navigator's dig-through); 0 line-of-sight digs |
| coal ore, stone pickaxe | 22 to 23 ticks (table 23: hardness 3 x 30 / speed 4) |
| scan (radius 32, flat world + cave) | 1.96 to 2.18 ms per scan |
| `!mine stop` | heard by the bot 3 ticks after the console command; stopped **0 ticks** after hearing it, mid-dig; the ore being dug was still there 40 ticks later |
| the cave case with `mineSeenOnly` on (decision 0021) | `none_left` after 48.0 s, the same 8 mined, buried 4 never targeted, 4 pickup walks |
| unreachable skip (decision 0021) | 2 floating ores skipped, 1 failed goto each, run 12.9 s, probes 92 to 101 ms in total |
| a buried ore behind 6 blocks of stone (a 10-thick wall, never exposed; decision 0021) | `mineSeenOnly` on: `none_left`, not targeted, still there; off: `done` after 16.8 to 17.1 s, 5 blocks tunnelled (3 of them line-of-sight digs), the ore gone, coal in the inventory |

## Open points: mining

- Seen targets in unloaded chunks are remembered but not approached; with `mineSeenOnly` off the cache's marks of
  unloaded columns are candidates (approached through cached terrain), not covered by an e2e yet.
- A floating / walled-off ore still costs one failed goto when the probe plan was cut short and the bot first walks
  under it.
- Not tested in a natural cave (deepslate, gravel ceilings, water): the rules are the navigator's.
- Once open: the Digger chose tools from the hotbar only, so a pickaxe in the main inventory counted for `no_pickaxe`
  but was not used (`no_tool` blacklisted the target). The Digger now pulls a main-inventory pickaxe into the hotbar
  (docs/dev/mining.md "The loop in mode `baritone`", step 2).

## Measured: farming

`farm-field` on bds-farm (random ticks off), 9 x 9 wheat, grass rim, chest 4 blocks west of the field, 16 wheat seeds to
start. Two consecutive green runs (A, B). The first attempts failed and gave two rules (docs/dev/farming.md
"Trampling", "Rejected plantings and the pickup race"): the planner's 0.0625 step from grass down onto farmland counts
as a `drop`, so a check on every drop refused every route into the field (0 harvests); and plantings next to the body
or right after harvests came back `rejected` (`stats.plantRetries` 4 to 5 per cycle).

| Measure | Run A | Run B |
|---|---|---|
| cycle 1: 81 mature -> harvested / replanted | 72.2 s, 81 / 81, 4 stands, 0 corrections | 71.5 s, 81 / 81, 5 stands, 0 corrections |
| cycle 1 truth | farmland 81, wheat 81 all growth 0; wheat drops 81 = 81 in the inventory; seed drops 139, inventory 74 = 16 + 139 - 81 | farmland 81, wheat 81 all growth 0; wheat drops 81 = 81 in the inventory; seed drops 136, inventory 71 = 16 + 136 - 81 |
| cycle 2 (inventory filled up to 2 free slots) | 68.2 s, 81 / 81, 1 deposit trip (149 wheat, 51 seeds into the chest), cobblestone never deposited; wheat in inventory + chest = 162 | 62.0 s, 81 / 81, 1 deposit trip (128 wheat, 18 seeds), wheat in inventory + chest = 162 |
| bone meal (3 x 3 at growth 0, 16 bone meal) | 9.9 s: all 16 used, 5 crops grown to maturity, harvested and replanted; off with `useBoneMeal()` false (0 used) | 8.5 s: 16 used, 6 crops grown, harvested and replanted; off: 0 used |
| trampling | 0 farmland lost in any run; 0 routes refused (the field is flat) | |
| harvest | 1 tick median (0 to 2), table 0 (hardness 0) | |
| planting | 4 ticks median (3 to 4) from the call (2 look ticks + 1 to 2 for the answer) | |

About 0.9 s per crop for a full harvest-and-replant cycle of a 9 x 9 field, walking and collecting included.

## Open points: farming

- Sweet berries: click implemented (`ItemClicker`), not in the loop.
- Till and water exist only in `!farm new` (decision 0102); `!farm` itself re-tills a trampled cell and works the field
  as it is.
- While it waits for crops the farm keeps the user-process slot (a later command stacks on top and the farm resumes
  after it); a "farm in the background" mode would need a lower priority.
- The trampling rule is a route check plus the planner's farmland drop cost (`avoidFarmlandDrops`), not a per-cell
  planner rule.

## Addendum (2026-12-02): a reach of crops at once, the drops in rows

The farm ran at about a third of a player's pace: per crop about 6 ticks to harvest (the look, the break, the answer
and the 5-tick break delay after it), about 5 to plant, and about 12 to pick its drops up (a walk to each drop and a
wait there). Points 1 and 2 change: the farmer uses two more BotSkills calls, and the break delay is not paid between
instant blocks.

6. **Every ripe crop in reach in one batch** (`Digger.breakMany`, 8 a tick): the instant break of `dig()` with no look
   and no break delay between two. Measured on BDS: the server checks neither for an instant block (80 of 80 broken at
   1 to 16 a tick, none put back); 80 in one input disconnected the player, so the Digger sends at most 16 a tick. The
   farmer lists only crops read mature just now; the Digger sends only blocks instant with the held item.
7. **Seeds in one batch** (`PlaceSkill.placeMany`, decision 0128, 8 a tick) onto the farmland's top face only, after
   the wait for pickups about to land in the held stack; a click the server refuses is counted and tried again later,
   as before.
8. **The drops in rows**: one straight walk per band 3 wide along the field, to and fro, then a cell next to each drop
   the rows left; the plain collect only for what no walk covers. The walks keep the farm's rules (no fall onto
   farmland, no dig).

The rules stay: no trampling, no unripe crop broken, every harvested cell replanted where its seed is carried, the
seeds a field needs kept, the counts and the end line from the server's answers. Measured: docs/benchmarks.md "The
fixes, before and after" (the farm at a player's pace).
