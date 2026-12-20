# Exploring

`!explore` walks the land around home where the bot has not looked yet, so it remembers the ores, forests, animals
and chests there for later jobs. It stops by itself when a walk inside the radius would show nothing new.

## What to type

| Command | What it does |
|---|---|
| `!explore [radius]` | walks the land within radius blocks of home (16 to 1024, default `exploreRadius` 128), or of where the bot stands without a home: `!explore 128` |
| `!explore [radius] now` | the same at night without a chestplate (otherwise refused then: docs/pve.md, trip readiness) |
| `!explore status` | where it is |
| `!explore stop` | stops it (`!stop` does too) |

Before it sets out it eats to full and puts on armour when food or health is below 14 (`preparing: eating` in
`!status`). Guard, flee and the night shelter take over when they must; the walk goes on afterwards from the same
place. `!pause` holds it, `!resume` lets it go on. A death ends it.

`!mine` uses the same idea underground: with no ore of the kind known it branch-mines until it has enough
(docs/mining.md "Branch mining"), and `!status` or `!get status` says how far:
`mine iron_ore 212/1000: exploring (round 3, 420 blocks)`.

## What you see

| Command | Reply |
|---|---|
| `!explore [radius] [now]` | `exploring r=128 around home (10 64 3)` (around `here` without a home point), `, eating first` when it eats first; at the end `explore r=64: 44 cells visited, 300 new chunks cached; remembered there: 105120 ores, 28 forests, 0 herds, 30 containers; 4 min 46 s` (skipped places in brackets: `(5 over water, 2 unreachable)`; the cells seen already, cached before or seen from the cells visited, first, and the one stood in at the start: `explore r=256: 11 cells visited (794 of 805 seen already (cached before or seen from the cells visited), 1 stood in at the start), ...`; then what the cache keeps in the whole area, cached before or now: `; in the area's 14 cached chunks: 3 ores, 17 containers`); a failed run adds `; stopped: 10 walks in a row failed`. The game chat has a short form: `explore r=32: 0 of 14 cells visited, 13 seen, 1 stood in; area: 17 containers` |
| `!explore stop` | `stopped; explore r=128: ...` or `not exploring` |
| `!explore status` | `explore r=128 12 cells visited, 140 new chunks (walk, 30 cells open); explore r=128: ...` |

A cell is a 16 x 16 block square (one chunk). In the end line, `ores` counts every ore block of the new chunks,
buried ones included (about 350 a chunk), `forests` groups of 3 or more logs, `containers` chests, trapped chests,
barrels and ender chests, `herds` the animal groups seen meanwhile.

## Settings

| Setting | Default | What it changes |
|---|---|---|
| `exploreRadius` | 128 | the radius `!explore` walks when none is given (16..1024) |
| `allowBreak` | off | the walks may dig through blocks in the way |
| `allowPlace` | off | the walks may pillar up with throwaway blocks |
| `sprint` | on | sprint on long straight runs |

## When it fails

| You see | What to do |
|---|---|
| `explore: needs the world cache (it is off: BEDROCKBOT_CACHE=0)` | run the bot with the world cache on |
| `explore needs a task that can walk (...)` | start the bot with walking |
| `usage: !explore [radius 16..1024] [now] \| stop \| status` | check the radius |
| `...; stopped: 10 walks in a row failed` | the land around is cut off (an island, behind water): explore from elsewhere |

## What it does not do

- A small radius still walks most of its cells: each cell's view edge is new ground (r = 64: 44 of 52 cells, about 5
  minutes). The default 128 is about 200 cells, 20 minutes or more.
- The walk does not dig (unless `allowBreak` is on) or swim across: land behind water is skipped as unreachable after
  one failed walk, and an island start ends after 10 failed walks.
- The herd count needs the food chore's herd memory (the afk task has it): it is 0 when no animal came near.
- It counts new ground, not what is on it: a cell whose view is all ocean is walked like any other.

## How it works

The decision: [0030](decisions/0030-explore-and-branch-mining.md) (its measurements too). The world cache the walk
fills is in [world-cache.md](world-cache.md).

### Why the gain of a cell

`!mine iron_ore 20` used to end `none_left` whenever the bot knew no iron, and the world cache (ores, forests, herds,
chests) only grew where the bot happened to walk. The server streams a disc of 10 chunks around the player, so every
column within 160 blocks is cached at login; a walk to cells whose own column is unknown would do nothing for any
radius below 160. So a cell counts by its gain: what standing there would show that the cache does not know yet. With
gain, a radius below the view distance still makes the bot walk the cells whose view reaches past what it has seen.

### The walk

| Step | Rule |
|---|---|
| area | the 16-block cells (= chunk columns) whose centre lies within the radius of home, else of where the bot stood at the start |
| gain | of a cell: the columns within the view radius of its centre the cache does not know yet. The view radius is measured, `floor(sqrt(loaded columns / pi))` (10 on BDS with 369 columns loaded); a cell with gain below 3 (`MIN_GAIN`) is covered for good |
| pick | among the cells with gain, the cheapest: distance from the bot minus 24 blocks (`ADJACENT_BONUS`) when the cell touches a visited one (8 neighbours). The walk spirals around the start and jumps only when the neighbourhood is done |
| spot | a sample column of the cell (centre, then a 4 x 4 grid nearest the centre) whose cached surface is solid and open to the sky (top = roof: no canopy); water / lava surface on half the samples or more: the cell is skipped (`over water` / `over lava`) without a walk; only canopies: the ground under the centre; an uncached cell: an `xz` goal on its centre |
| walk | `near` goal r 4 on the spot's feet cell with the normal walk (settings `allowBreak`, `allowPlace`, `sprint` apply), timeout 1 200 ticks + 20 per block; failed: the cell is skipped as unreachable; 10 failed walks in a row (`MAX_FAILED_WALKS`) end the run |
| look | 20 ticks (`LOOK_TICKS`), then until the columns within 4 chunks are loaded (at most 5 s); the cell is visited; the columns the cache learnt are counted |
| end | no cell with gain left: `done` |

Summary numbers are counted on the columns the cache learnt during the run (within the area plus its view): `ores` =
ore marks (every `*_ore` and ancient debris of those chunks, buried ones included: about 350 per chunk on seed 7),
`forests` = clusters of 3+ log marks (single link 6 blocks, world/find.ts `logClusters`), `containers` = chest /
trapped chest / barrel / ender chest marks, `herds` = herd marks gained meanwhile (recorded by the food controller's
herd memory while the bot walks).

### Pausing and resuming

Before it sets out it gets ready for the trip (eats to full and puts on armour when food or health is below 14,
`preparing: eating` in `!status`), then explores. When guarding, fleeing, the night, a newer command or `!pause`
takes over, the walk stops and the bot keeps the spot it was walking to; on resume it walks there again. In the code
this is `ExploreProcess` (`tasks/process/explore.ts`) at user priority 40.
`!explore stop` and `!stop` end it; a death drops it.

### Files

| File | What |
|---|---|
| `bot/src/skills/explore/frontier.ts` | cells, `gainOf`, `pickCell`, `standSpot`, `countMarks` (pure) |
| `bot/src/skills/explore/explorer.ts` | `Explorer`: the loop, pause / resume / stop, `tally`, `summary` |
| `bot/src/tasks/process/explore.ts` | `ExploreProcess` |
| `bot/src/chat/commands-explore.ts` | `!explore`, `registerExploreCommands` (tasks/registry.ts, one line); also wires branch mining (`attachBranch`) |
| `bot/test/unit/skills/explore.test.ts`, `bot/test/unit/explore-settings.test.ts` | unit tests on fakes |
| `bot/test/e2e/explore-walk.test.ts`, `explore-truth.ts` | e2e on bds-explore |
| `docker/compose.explore.yml` | bds-explore, udp/19198, DEFAULT world, seed 7 |

### Tests

```sh
node scripts/bds.mjs --profile explore up      # bds-explore, udp/19198 (first start generates the world)
node scripts/bds.mjs --profile explore pack    # truth pack
cd bot
BDS_E2E=1 pnpm exec vitest run --project e2e explore- --silent=false    # explore-walk + explore-mine
```

Env: `EXPLORE_BDS_HOST` (127.0.0.1), `EXPLORE_BDS_PORT` (19198), `EXPLORE_BDS_CONTAINER` (bds-explore),
`EXPLORE_AREA=x,z` (pin the area), `EXPLORE_VERBOSE=1`. The suites set peaceful, noon, no mob spawning,
`falldamage false` (the hops drop the bot from y 320), work in random areas 2 000 to 9 000 blocks out, use a world cache in a temp
directory (deleted afterwards) and in-memory settings, remove drops at the end, and the mine suite fills the cells it
dug with stone again.

- `explore-walk`: a fresh spawn on dry land above sea level; `!explore 64`; `!pause` after the first visited cell (the
  bot holds still for 2 s), `!resume`; the run ends by itself; the cache (counted on the cache, not from the explorer)
  knows at least 12 more columns, which hold ore or log marks; `!explore 128` then `!explore stop` during the first
  walk: `stopped; ...`, nothing left running, the bot still.
- `explore-mine`: branch mining, docs/dev/mining.md "Tests".
