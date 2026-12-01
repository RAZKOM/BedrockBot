# Waypoints, `!goto` and `!top`

Waypoints are named places the bot remembers per server, also across restarts: `!goto base` walks there. `!top`
brings the bot up out of a cave or a pit to open sky.

## What to type

| Command | Reply |
|---|---|
| `!wp` / `!wp list` | `waypoints (4): base 10 -60 20, death* 3 -60 -5, here 1 -60 2, spawn* 0 ? 0` (`*` automatic, `?` no height) or `no waypoints yet (!wp set <name>)` |
| `!wp set <name> [x y z]` | `waypoint base set to 10 -60 20`; without coordinates the bot's feet block; `!wp set home ...` also sets the home point (`(home point too)`) |
| `!wp del <name>` | `waypoint base deleted`; `!wp del home` also clears the home point (`(home point cleared)`) |
| `!wp <name>` | `waypoint death (auto): 3 -60 -5, set 2026-10-29T17:15:24.559Z` |
| `!goto <waypoint>` | `walking to base (10 -60 20)`, then `arrived at base (10 -60 20)` or `goto: <reason>`; a waypoint without a height walks to its column |
| `!goto x y z` | `walking to 10 -60 20`, `arrived at 10 -60 20`; a cell with no room for the bot (inside a block, built or natural like sand or an ore, no head room, in the air) ends next to it with a note; the bot never digs out the spot it was sent to |
| `!goto ... now` | the walk is urgent, like `!come now`: the night shelter waits for it (`walking to base (10 -60 20) now`) |
| `!top` | `going up to the surface`, then `on the surface at 3.5 -59.0 7.5` or `top: unreachable` |
| `!status` | ends with `blacklist <n>, waypoints <n>` |

```
!wp set base            (here)       !wp set mine 120 12 -40
!wp                     (list)       !wp del mine
!goto base              (a waypoint) !goto 10 -60 20   (a feet block)
!top                    (out of a cave or a pit, pillaring with cobblestone / dirt if it has some)
```

Names are case-insensitive, 1 to 32 of `a-z 0-9 _ -`. A waypoint name wins over the coordinate form. Walks (`!goto`,
`!top`) give way to a guard fight and go on afterwards, like `!home go`. A long `!goto` may fly when the bot has an
elytra (`autoFly`, docs/flight.md). `!top` pillars up out of a pit with throwaway blocks (cobblestone, dirt, cobbled
deepslate, netherrack, stone ...) when it carries some.

In the Nether and the End a waypoint set there is stored with the dimension's prefix (`portal` in the Nether is
`nether_portal`), so `!goto portal` means the portal of the dimension the bot is in. A waypoint of another dimension
is refused: `waypoint home is in the overworld, not in the Nether (!overworld first)`. `home` is an overworld point.
`!top` in the Nether says `top: there is no surface in the Nether (a bedrock ceiling at y 127); use !overworld to
leave`.

## Automatic waypoints

| Name | Set from |
|---|---|
| `death` | where the bot died: the last known feet block before the death |
| `<player>_death` | where an owner or member died, with how (`!wp steve_death` shows it); one per player, `nether_` / `end_` in front in those dimensions ([death.md](death.md)) |
| `spawn` | the player's spawn point (a bed, `/spawnpoint`), else the world spawn. On BDS the world spawn has no height: `!goto spawn` walks to its column |
| `home` | follows the home point: `--home` / the config's `home` at start, `!home set` / `!home clear`, `!wp set home` / `!wp del home`. A home chosen by a command wins over the config's `home` at the next start; `--home` on the command line wins over both; `!home clear` forgets it (the config's `home` applies again) |

## When it fails

| You see | What to do |
|---|---|
| `goto needs a task that can walk (start with --walk, --home or --target realm)` | start the bot with walking (`--walk`, `--home`, `--shelter` or `--target realm`); `!wp` still works without |
| `no waypoint "base" (!wp list)` | check the name with `!wp list` |
| `usage: !goto <waypoint> \| x y z` | three numbers, or a name |
| `usage: !wp set <name> [x y z] (name: 1..32 of a-z 0-9 _ -)` | a shorter name of letters, digits, `_` and `-` |
| `position unknown; give x y z` | the bot does not know where it is yet: give the coordinates |
| `goto: <reason>` | the walk failed (no way, timed out after 1 hour): try a closer point, or let it dig (`allowBreak`) |
| `top: unreachable` | no way up: give it throwaway blocks to pillar with |

## How it works

The decision: [0013](decisions/0013-goals-blacklist-waypoints.md) (its measurements too). The goal types and the
failure blacklist behind `!top` and the gather are in [pathfinding.md](pathfinding.md) ("Goals", "Blacklist").
Commands: `bot/src/chat/commands-nav.ts`; the store: `bot/src/waypoints`.

```sh
cd bot
node src/index.ts --task afk --walk --port 19146          # then, as an owner or from the console: the commands above
```

Walks go through the PvE layer like `!home go`; timeouts `GOTO_TICKS` 72 000 ticks (1 hour, `!goto`) and `TOP_TICKS`
24 000 (20 minutes, `!top`), with the supervisor's watchdog ending a walk that gets nowhere (`tasks/process/watchdog.ts`;
the timeouts were 6000 and 2400 ticks before the watchdog). Without the movement stack (`--walk`, `--home`,
`--shelter` or `--target realm`) `!goto` and `!top` answer `... needs a task that can walk (...)`; `!wp` still works
(the position comes from the task).

`!top` runs the `surface` goal with `allowPlace`: the bot walks out of a cave to open sky, or pillars up out of a pit
with throwaway blocks (`DEFAULT_THROWAWAY`). For that the afk task attaches the packet source and the PvE hotbar to its
skills (the PlaceSkill and UseSkill need them), which also makes the navigator's door moves work in the afk task.

### Storage

- **File**: `<config dir>/waypoints/<server id>.json`; the config dir is the directory of the config file as `index.ts`
  locates it (`--config`, `BEDROCKBOT_CONFIG`, else `%LOCALAPPDATA%\bedrockbot` on Windows, `~/.bedrockbot` elsewhere;
  the file itself need not exist). `--no-config`: in memory only (every e2e CLI run uses it, so tests never write into
  your config dir; the waypoint e2e passes its own temp config file instead).
- **Server id**: from the connection target, CLI values first, then the config file, then the defaults:
  `<host>_<port>` for a BDS (`127.0.0.1_19132`), `realm-<name>` for a Realm by name (`realm-id-<id>`,
  `realm-invite-<code>` otherwise); anything but `A-Z a-z 0-9 . _ -` becomes `_`.
- **Format**:
  `{ "version": 1, "server": "127.0.0.1_19146", "waypoints": { "base": { "x": 10, "y": -60, "z": 20, "auto": false, "at": "<ISO time>" } } }`.
  `y` is `null` when unknown; `note` (optional, at most 80 characters) says what it marks (a player's death: how they
  died, and `at` is the time of the death). Written on every change (temp file + rename); an unchanged automatic waypoint is not
  rewritten. A file that does not parse is renamed to `<file>.bad` and the store starts empty.
- **Restart**: a new run of the bot reads the file at task creation (before the connection), so every waypoint, including
  `death` and a bed `spawn`, survives a restart.
- **Dimensions**: one flat namespace per server; the other dimensions' names carry a prefix (`nether_`, `end_`;
  `dimWaypointName`, `waypointDimension` in world/dimension.ts), cut to 32 characters.

### Where the automatic waypoints come from

- `death`: the death event of tasks/respawn.ts: the last known feet block before the death.
- `<player>_death`: an owner's or member's death (tasks/death-notice.ts, [dev/death.md](dev/death.md)).
- `spawn`: `set_spawn_position` with a usable position: the player's spawn point (a bed, `/spawnpoint`) when
  `spawn_type` is `player`, else `world_position`. BDS 1.26.60.6 sends one at every join with all coordinates -2^31
  (fixtures/1.26.60/login-idle), which is ignored; until a usable one arrives the world spawn from
  `start_game.spawn_position` is used, but only when there is no `spawn` waypoint yet (a stored bed spawn wins after a
  restart). Its y is 32767 on BDS ("find the ground"): stored as `null`, `!goto spawn` walks to the column.
  `BlockCoordinates.y` is unsigned on the wire (2^32 - 60 means -60) and is converted.
- `home`: a home chosen by a command is saved with `"chosen": true` and read back into the home point at the next
  start. A home that only came from the config is rewritten from it at every start, so editing the config still works
  (before, every start put the config's `home` back and `!home set` had to be typed again).

### Implementation notes

- chat/commands.ts (the coordinate-only `!goto`) is registered by index.ts after the task is created and would replace
  the waypoint-aware one; commands-nav.ts re-registers its `!goto` from a chat line listener before every `!goto` line
  is dispatched, so the order of registration does not matter.
- The PvE layer's `walk` is typed for the basic goals (`Goal`); `!top` hands it the `surface` goal with a cast (it
  passes the goal to `skills.goto` unchanged).

### Tests

| Test | What |
|---|---|
| `bot/test/unit/waypoints.test.ts` | store (set / list / delete, names, persistence across instances, broken file), server id and file location, `set_spawn_position` / `start_game` parsing, death and spawn events, the chat commands (`!wp`, `!goto <waypoint>` winning over the coordinate-only `!goto`, `!top`, no walking, home), the afk wiring (home follows, `!status` parts, hotbar attach, the home point across restarts) |
| `bot/test/e2e/nav-waypoints.test.ts` | the CLI on bds-move: `!wp set`, `!goto <waypoint>`, the spawn waypoint, `!top` from a 4-deep shaft, `/spawnpoint`, a death, a restart with the same config dir, `!status` |

```sh
cd bot
BDS_E2E=1 pnpm exec vitest run --project e2e test/e2e/nav-waypoints --silent=false   # ~50 s on bds-move
```

Env as for the nav suites (`MOVE_BDS_HOST`, `MOVE_BDS_PORT`, `MOVE_BDS_CONTAINER`, `MOVE_AREA`, `MOVE_VERBOSE=1` also
prints the CLI's log).
