# 0030: Exploring by information gain, and branch mining as the miner's fallback

Date: 2026-10-30. Status: accepted (Track AI, wave 9). Server: BDS 1.26.60.6 (`bds-explore`, generated
DEFAULT world, seed 7, peaceful, truth pack). Details and numbers: [../explore.md](../explore.md) and
[../mining.md](../mining.md) "Branch mining". Builds on [0015](0015-world-cache.md) (world cache),
[0021](0021-farm-mine-processes-ore-memory-forests.md) (mine process, ore memory) and
[0025](0025-get-front-door-and-stash.md) (stash step).

## Context

`!mine iron 20` ended `none_left` whenever the bot knew no iron, and the world cache only grew where
the bot happened to walk. The owner wants the bot to find ore and land by itself.

## Decisions

1. **A cell counts by what standing there would show, not by whether its own column is cached.**
   The server streams a disc of chunks around the player (10 chunks on BDS, 369 columns), so every
   cell within 128 blocks of the bot is cached the moment it logs in; "walk to the nearest cell whose
   column is not cached" would do nothing for any radius below the view distance. The frontier
   instead scores a 16-block cell (= chunk column) by its *gain*: the columns within the view radius
   of its centre that the cache does not know yet. The view radius is measured from the loaded columns
   (`floor(sqrt(loaded / pi))`), so a Realm with a smaller view works the same. A cell below 3 columns
   of gain is covered for good (the cache only learns more). Among the cells with gain the cheapest
   wins: distance from the bot minus 24 blocks for a cell next to a visited one, so the walk spirals
   outwards around the start and, for radii below the view distance, effectively walks the ring at the
   edge. Over water or lava (the cached surface class of the cell's sample columns): skipped, no walk.

2. **Explore is a user process with trip readiness, and stops when nothing new is in reach.** It
   uses the normal walk (`settingsMover`, so allowBreak / allowPlace / sprint apply), the process
   manager pre-empts and resumes it on the same cell, `!explore stop` / `!stop` end it. Six failed
   walks in a row end the run (unreachable land, e.g. an island).

3. **Branch mining hooks into the miner at its one dead end.** The only change to miner.ts is one
   line where the loop would return `none_left`: `branchMore(task, skills)` digs one step of a layout
   and returns true, so the loop scans again and the normal mine loop (ranking, approach, line of
   sight, pickup, the stash step of the mine process, pause / resume) mines whatever the new cells
   exposed or brought into the 32-block scan. The layout lives in absolute coordinates (staircase,
   main tunnel, branches), so it continues after the miner walked off to an ore or after a pre-emption.
   It is wired per bot through `attachBranch(skills, host)` from the explore registration (a WeakMap
   keyed by the skills object), so commands-farm.ts and wire.ts stay untouched.

4. **Dig rules are the navigator's.** Every layout cell passes `breakBlocker` (not next to water or
   lava, no gravity block above, not under the feet, not protected) and every new feet cell needs a
   solid dry floor; a blocked staircase or main-tunnel step turns right, then left; a blocked branch
   ends. The staircase clears 3 cells per step (the next column at the old head, the old feet and the
   new feet) so the body never moves straight down and the planner can climb back up the same way.

5. **The Y comes from the vanilla 1.18+ distribution** (`mineBranchY auto`: coal 40, iron 16, copper
   48, gold -16, redstone -58, lapis 0, diamond -58, emerald 232 only when the bot stands at or above
   232, i.e. in the mountains; a number overrides). The stop rules: n ore (the miner), `mineTunnelLen`
   tunnel blocks at that Y without a find, health below 10, no pickaxe, blocked on every side. At the
   end of a run that ended by itself the bot walks back to the staircase's top and then home
   (`!stop` leaves it where it is).

6. **An ore cell of the layout is left to the miner once.** Digging it as a tunnel block would drop
   the item uncounted and uncollected; the step returns to the loop instead, the scan finds the ore in
   the corridor wall and mines it. If it is still there the next time (unsafe for the miner), the
   layout digs it.

## Consequences

- With `mineSeenOnly` off (the default) the 32-block scan sees buried ore through the rock, so the
  staircase is mostly a way into the ground: the run mines the first ore that comes within 32 blocks,
  which can be above the best Y. Branch mining in the classic sense happens with `mineSeenOnly on`
  (only the faces the tunnels open count); the e2e runs that way.
- `mineTunnelLen` now also bounds a branch run (default 32 = about one branch pair without a find);
  the owner raises it for rare ores.
- The explorer needs the world cache (`BEDROCKBOT_CACHE=0`: `!explore` refuses).
- New settings: `mineBranchY` (text), `exploreRadius` (number). New container bds-explore (udp/19198).

## Measured: branch mining

`explore-mine`, bds-explore (BDS 1.26.60.6, seed 7). Setup: `mineSeenOnly on`, `mineTunnelLen 64`, a diamond pickaxe
(an iron one, 250 uses, wore out after about 270 blocks in one run: `stopped at 0/3, no pickaxe`); a start whose
staircase is clear of the dig rules' hazards, with no exposed iron near the way down and iron touching the planned
tunnel (the e2e picks it; see the test file). Staircase from y 64 to 73 down to y 16.

| What | Result |
|---|---|
| staircase | 47 to 60 steps, y 16 reached after 100.9 to 131.1 s (2.1 to 2.3 s per step of 3 blocks, the walk onto the step included); 0 turns in the selected starts |
| tunnel to 3 iron | 3 + 3 to 6 + 36 blocks of tunnel (1 to 4 branches; branches ended early under gravel twice), finds after 6 to 42 tunnel blocks |
| blocks dug by the layout | 163 to 263; cells opened in all (the miner's own tunnels to ore it saw in caves within 32 blocks included) 141 to 404 |
| whole run | `mine iron_ore: 3/3 done` 117 to 274 s after the command; back on the staircase's top 26 to 62 s later (163 to 330 s in all; the two gate runs 163.6 and 231.9 s) |
| dig rules (truth) | no water or lava next to any of the 141 to 404 opened cells in every run checked |
| drops | the miner's collect left drops in their holes in 2 of 7 runs before the hole walk existed (0 to 3 iron in the inventory); with it 3 to 6 raw iron in every later run |

Iron along a branch tunnel at y 16 (unbiased: every layout the e2e start search checked with truth:find, 26 layouts of
60 tunnel blocks = 120 blocks dug): 2.65 iron blocks in or next to the tunnel cells on average (4.4 per 100 blocks of
tunnel, 2.2 per 100 blocks dug), 5.3 counting the rest of the veins those belong to (what mining them uncovers); 10 of
26 layouts touched a vein of 3 or more. With `mineSeenOnly off` the 32-block scan sees much more than that (every
buried iron block in a sphere of 32).

The benchmark of decision 0127: before the blocked staircase backed up and turned, each blocked `!mine diamond_ore 4`
run was over 39 to 93 s after the command, 18 to 42 steps down.

## Open points: branch mining

- Seen in the e2e: exposed ore in a cave 15 blocks below the tunnel cost the miner about 10 minutes of failed gotos
  (each target 3 failed gotos of 3 plans each; closed by decision 0038); the bot fell into a pocket off the miner's own
  tunnel and the plain walk up failed (the return walk now allows digging).

## Measured: explore

`explore-walk`, bds-explore (BDS 1.26.60.6, udp/19198, RakNet, offline, generated DEFAULT world, `LEVEL_SEED` 7,
peaceful, TICK_DISTANCE 10). Each run starts on dry land above sea level in a random far area (spawn y 64 to 102) with
an empty cache directory; the server sends 10 chunks around the player (369 columns at the start). Ranges over the 7
development and gate runs (the two gate runs: 44 cells / 288 columns / 4 min 25 s and 42 cells / 319 columns / 7 min 11
s) (`!explore 64`, 52 cells in the radius):

| What | Result |
|---|---|
| cells visited | 25 to 47 of 52 (covered without a walk 2 to 18, over water 0 to 8, unreachable 0 to 11) |
| new chunk columns in the cache | 239 to 328 (counted on the cache: 369 to 396 -> 608 to 707 columns) |
| marks in them | 73 827 to 218 086 ore marks (every ore of those chunks, about 350 per column), 2 655 to 11 566 log marks in 16 to 102 forests, 0 to 31 containers; herds 0 (peaceful test world without passive mobs near the paths) |
| time | 4 min 16 s to 7 min 11 s; 634 to 908 blocks walked, 34 to 48 walks |
| per cell | 4 to 6 s per walk of 14 to 25 blocks (look-around included); jumps of 78 to 107 blocks when the neighbourhood is done |
| `!pause` after the first cell | 0.000 blocks moved in 2 s in every run; the walk went on after `!resume` |
| `!explore stop` during a walk | `stopped; ...` at once, no process left; 0.000 to 0.467 blocks moved in the 2 s after it (the body settling on a slope; the navigator idle) |
| failure seen | a mountain start (y 102): 11 cells unreachable, the run ended after 10 failed walks in a row with 25 cells and 239 columns done (the test still passes: the cache learnt the columns) |

The run ends after `MAX_FAILED_WALKS` (10) failed walks in a row, not six as decision 2 above says (the code and
docs/explore.md have 10).
