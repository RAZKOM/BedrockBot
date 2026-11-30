# 0015: Persistent world cache: 2-bit cells per chunk in region files, stand-ins for the planner, corrections as block updates

Date: 2026-10-29. Status: accepted (PLAN.md tasks 7.12 and 7.15). Server: BDS 1.26.60.6 (`bds-cache`,
generated DEFAULT world, seed 7, peaceful). Details and numbers: [../world-cache.md](../world-cache.md).

## Decisions

1. **What is stored: 2 bits per cell plus a few named blocks.** Per chunk column: for every cell
   from the dimension floor to the top of the highest non-empty subchunk a class (air, solid, water,
   avoid), per column the highest solid y and the highest *roof* block (the planner's sky rule:
   any box except leaves, and liquids), and a list of marks (logs, chests, barrels, crafting tables,
   furnaces, beds, spawners, ores, farmland, doors) with name, position and an "exposed" bit. Block
   states, light, biomes and block entities are not kept. Rationale: that is what the planner and
   the finders need beyond the loaded area; it deflates to about 1 to 3 kB per chunk (below).

2. **Classes come from the planner's own classification** (`skills/terrain/classify.ts`): danger
   (lava, fire, magma, cactus, berry bushes, cobweb, powder snow, portals ...) is `avoid`, other
   liquids `water`, anything with a collision box `solid`. One source of truth, so a cached cell
   means what the planner would have concluded from the real block.

3. **The planner reads stand-ins and keeps planning past the loaded edge.** `terrain/query.ts`
   (`worldSource`) answers `blockAt` for cells of unloaded columns from the cache: air, stone,
   water, lava, or oak leaves for solid cells above the column's roof (so canopies keep their leaf
   cost and do not count as a roof). `columnTop` returns the cached roof, so the surface preference
   works on cached terrain. The physics (`blockQueryOf`) never sees stand-ins (`liveBlockAt`).
   Consequence: a plan into cached terrain is `found`, not `partial`, and the navigator walks it.
   The body never reaches a cached column because the server streams 10 chunks around the player
   (measured: 0 ticks in unloaded columns over a 300-block goto).

4. **When the cache was wrong: corrections are block updates.** When a column the planner has read
   from the cache loads, every cell whose stand-in differs from the real block by the navigator's
   movement signature (boxes, floor, liquid and its height, danger, cost factor, friction, roof,
   doors, fences, gravity, protect, climbable) is announced through `World.onBlockUpdate` with the
   stand-in as `before`. The navigator invalidates its grid and re-plans if the remaining path is
   near, exactly as for a block change. Columns the planner never read produce no events.
   Rejected: editing the navigator to end a segment at the loaded edge (not this track's module;
   see docs/decisions/0015-world-cache.md "Open points: the navigator on cached terrain").

5. **Region files of 32 x 32 chunks, one directory per server.** `<config dir>/cache/<server id>/
   r.<rx>.<rz>.bin` (other dimensions in `dim<N>/`), each chunk a raw-deflated record. The server id
   is a slug of `host:port` (BDS) or the Realm label plus 8 hex digits of FNV-1a, so caches never
   mix. Files are replaced atomically (temp file + rename); before writing, a region whose file
   changed on disk since it was read takes the other writer's chunks it did not change itself (two
   bots on one server keep each other's chunks). A corrupt file is moved aside and starts empty.

6. **When things are written and how much stays in memory.** Live summaries are built when a
   column loads and kept current by block updates; on unload they are encoded into their region
   and stay decoded in an LRU (1024 chunks, about 30 MB measured); dirty live summaries are encoded every 30 s;
   changed regions are written asynchronously on that timer and synchronously on exit. Regions are
   read lazily on the first lookup and kept in an LRU of 32. Bounds are options of `WorldCache`.

7. **The finders consult the cache.** `World.find` adds the marks of unloaded columns in range,
   flagged `cached: true` (`cached: false` opts out); `findCachedTrees` groups cached logs into
   trees with the wood skills' tree model. `BotSkills.findTrees` is unchanged (it needs real blocks
   to verify a tree; wiring it to cached candidates is a skills change, see docs/world-cache.md).

8. **Debug map on the health server.** `GET /map` (dependency-free canvas page) and `GET /map.json`
   (zod schema `health/map/schema.ts`), mounted with a `routes` hook on `HealthServer`; tiles are
   sent incrementally (`since` / `win`).

## Measured

On bds-cache (BDS 1.26.60.6, seed 7; ranges over 7 e2e runs of the `cache-` suites; how they run:
docs/world-cache.md "Tests"):

| What | Result |
|---|---|
| summary size | raw record 12.1 to 13.4 kB, deflated 1.56 to 1.94 kB per chunk (natural terrain, surface around y 60 to 150); region files 1 564 to 1 906 B per chunk on disk |
| summarize on load | 0.64 to 0.90 ms per column (369 columns at login: about 300 ms spread over the packet bursts) |
| write cost | encode 0.20 to 0.31 ms per chunk; region write (async, whole region rewritten, about 250 chunks) 3 to 11 ms; `close()` with 1 200 to 1 400 chunks 260 to 280 ms |
| reload | a fresh process (`cli.ts checksum`, node start included) read 1 233 to 1 410 chunks in 340 to 850 ms; every chunk checksum equal to the in-memory summary in every run (e.g. 1410/1410, 1233/1233) |
| memory | 1 200 to 1 500 summaries (450 to 485 live, the rest decoded): 30 to 48 MB by `approxBytes` (about 30 kB each; the mark map dominates); with 3 000 summaries seen the LRU held 1 000 to 1 020 decoded (evictions 900 to 1 430) |
| 300-block goto into remembered terrain | acceptance search (one go, 600 000 nodes / 5 s): found, 301 to 336 nodes, 12 400 to 32 100 expanded, 88 to 257 ms. First goto plan (`mainMs` 600): found, 301 to 336 nodes, 32 to 88 ms over 4 to 11 ticks, **0 columns loaded before it**; arrived in 65 to 94 s, max 8.4 to 9.2 ms per tick, **0 ticks in unloaded columns** |
| corrections | first version (whole-column diff): 52 077 cells from 44 columns, 7 `block` re-plans. Current (cells the planner read): 49 to 624 cells from 19 to 37 columns, 1 to 6 `block` re-plans |
| trees after a restart | 25 to 740 logs within 24 blocks remembered; after the restart 7 000 to 10 900 blocks away `World.find` returned all of them flagged cached in 3 to 8 ms, `findCachedTrees` 5 to 63 trees in 3 to 160 ms, the 3 planted ones always among them |
| `/map.json` | r = 12 (625 chunks, 277 to 369 known): 236 to 315 kB, 3 to 4 ms; incremental poll with nothing changed: 0 tiles |

Natural terrain limits the nav suite, not the cache: about half of the random areas have water at an end or no path
within the cached corridor, and one run (before the steepness filter) planned fine through a mountain area (start
y 152) but the walk ended `unreachable` after 3 stuck re-plans on terraces. The suite now tries up to 14 areas and
skips plans that climb more than 24 blocks.

## Open points: the navigator on cached terrain

What the navigator would need for better cached-terrain behaviour (the navigator's module, not the cache's):

1. **End the walked part of a segment at the loaded edge.** A plan through cached cells is `found` and the follower
   would walk into a cached column if the server ever lagged behind. A per-node "cached" flag (from
   `TerrainSource.cached(x, z)`, set when the search reads a stand-in) and, in `startLeg`, `to` = the node before the
   first cached node with `stopAtEnd` false and a re-plan when that column loads, would make it explicit. The cost
   would be one Set lookup per expanded column.
2. **Invalidate per column on load.** `NavGrid` has no "forget column (cx, cz)" call. With one, the cache could call
   it on load instead of announcing single cells, and the names of equal-signature stand-ins would be refreshed too.
3. **A larger main budget, or a coarse pre-plan, for long goals.** A cold 300-block plan over natural terrain expands
   12 000 to 32 000 nodes (90 to 260 ms in one go). The default `mainMs` 40 (about 5 000 cold expansions) would give
   a partial first plan; the e2e passes `mainMs: 600` (still sliced, max 9 ms per tick; `CACHE_MAIN_MS` overrides).
   With `CACHE_MAIN_MS=40` the first plan was `found`, 301 nodes in 32 ms, but only because the suite's acceptance
   search had already warmed the navigator's grid cache. Weighted A* (heuristic x 1.5) on cached cells, or a
   chunk-level pre-plan over cached column tops, would make long cold plans cheap (the coarse layer, decision 0066,
   is such a pre-plan).
4. **Expose the path in the report** (`GotoReport.path`, remaining nodes) so the debug map can draw it; the map reads
   `lastGoto.path` when present and draws the goal and the bot's trail meanwhile.
