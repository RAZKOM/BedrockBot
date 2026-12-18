# Runbook: test servers and development

The local test servers (one BDS container per suite), the e2e suites and their variables, the test host that runs
them beside the live bot, the soak, the protocol behaviour measured on BDS that the connection code rests on, and the
internals behind the respawn, night safety, the Realm connection and the test harness. Running and operating the bot:
[../runbook.md](../runbook.md). The unit run, the perf project and CI: [../testing.md](../testing.md). Decisions:
[0004](../decisions/0004-protocol-pin.md) (the protocol pin and the Realm join),
[0075](../decisions/0075-test-harness.md) (the test harness), [0089](../decisions/0089-worker-threads-without-wasm-code-gc.md)
(worker threads on the test host), [0122](../decisions/0122-tests-without-the-wall-clock.md) (tests without the wall clock).

## Servers

Local BDS only: `itzg/minecraft-bedrock-server:2026.10.2`, BDS pinned to an exact build, RakNet (except
`bds-nn`), `ONLINE_MODE=false`, flat world, operator permissions, truth pack deployed (packs/truth).
Every test suite and long run has its own container so runs never share terrain or restarts. Each is
a `scripts/bds.mjs` profile; `--profile <name>` goes before or after the command, or
`BDS_CONTAINER=<container>` selects it (the e2e suites set it, so their `bds.mjs restart` restarts the
container under test).

| Profile | Container | Port | Compose file | BDS | Used by |
|---|---|---|---|---|---|
| `dev` (default) | bds-dev | udp/19132 | docker/compose.dev.yml | 1.26.65.1 | echo, chat, reconnect, keepalive e2e; the AFK CLI; quick start |
| `world` | bds-world | udp/19142 | docker/compose.world.yml (difficulty: image default) | 1.26.65.1 | world-* (BDS_WORLD_*) |
| `move` | bds-move | udp/19146 | docker/compose.move.yml (TICK_DISTANCE 10) | 1.26.65.1 | nav-*, skills-input (MOVE_BDS_* / PHYS_BDS_*); the nav v2 suites build in a random area per run (`MOVE_AREA=x,z` pins it, `MOVE_SEED` the course) |
| `dig` | bds-dig | udp/19148 | docker/compose.dig.yml | 1.26.65.1 | dig (DIG_BDS_*) |
| `wood` | bds-wood | udp/19150 | docker/compose.wood.yml | 1.26.65.1 | wood-* (gather-wood) |
| `soak` | bds-soak | udp/19152 | docker/compose.soak.yml (TICK_DISTANCE 10) | 1.26.65.1 | the 8 h AFK soak only; nothing else connects |
| `hard` | bds-hard | udp/19154 | docker/compose.hard.yml (TICK_DISTANCE 10; `BDS_HARD_DIFFICULTY`, default peaceful) | 1.26.65.1 | hard-* e2e: death/respawn, night safety (HARD_BDS_*) |
| (no bds.mjs profile) | bds-act | udp/19158 | docker/compose.act.yml (TICK_DISTANCE 10): `docker compose -f docker/compose.act.yml up -d`, then `pnpm --filter @bedrockbot/truth-pack pack:deploy --data ../../docker/data/act --world act --restart bds-act` | 1.26.65.1 | act-* e2e: placing and using blocks (ACT_BDS_*, docs/interaction.md) |
| `pve` | bds-pve | udp/19144 | docker/compose.pve.yml (TICK_DISTANCE 10; **difficulty normal**, `BDS_PVE_DIFFICULTY` overrides) | 1.26.65.1 | pve-* e2e: combat, guard, flee, follow, night (PVE_BDS_*; docs/pve.md) |
| `surv` | bds-surv | udp/19182 | docker/compose.surv.yml (TICK_DISTANCE 10; **difficulty normal**, `BDS_SURV_DIFFICULTY` overrides) | 1.26.65.1 | surv-* e2e: eating, armour, tool wear, keeper, avoidance (SURV_BDS_*; docs/survival.md) |
| `core` | bds-core | udp/19180 | docker/compose.core.yml (TICK_DISTANCE 10; **difficulty normal**, `BDS_CORE_DIFFICULTY` overrides) | 1.26.65.1 | core-* e2e: process manager, runtime settings (CORE_BDS_*; docs/processes.md); also runs hard-* / pve-* as a regression check |
| `cache` | bds-cache | udp/19184 | docker/compose.cache.yml (TICK_DISTANCE 10; **generated DEFAULT world, `LEVEL_SEED` 7**, peaceful) | 1.26.65.1 | cache-* e2e: world cache and debug map (CACHE_BDS_*; docs/world-cache.md). The suites set `gamerule falldamage false` and work in a random area 1 500 to 9 500 blocks out (`CACHE_AREA=x,z` pins it) |
| `farm` | bds-farm | udp/19186 | docker/compose.farm.yml (TICK_DISTANCE 10) | 1.26.65.1 | farm-*, mine-* e2e: farming and legit mining (FARM_BDS_*; docs/farming.md, docs/mining.md) |
| `food` | bds-food | udp/19190 | docker/compose.food.yml (TICK_DISTANCE 10; **difficulty easy**) | 1.26.65.1 | food-* e2e: hunting, cooking, the food chore (FOOD_BDS_*; docs/food.md) |
| `reg` | bds-reg | udp/19192 | docker/compose.reg.yml (peaceful) | 1.26.65.1 | world-registry e2e and the block palette dump (`node tools/bump-version/dump-palette.mjs --profile reg`) (REG_BDS_*; docs/dev/versions.md "Block states") |
| `gaunt` | bds-gaunt | udp/19188 | docker/compose.gaunt.yml (TICK_DISTANCE 10; **difficulty normal**, `BDS_GAUNT_DIFFICULTY` overrides) | 1.26.65.1 | gaunt-* e2e: flee v2, trip readiness, sleeping, the `!come` gauntlet (GAUNT_BDS_*; docs/pve.md, docs/survival.md "Sleep") |
| `get` | bds-get | udp/19194 | docker/compose.get.yml (TICK_DISTANCE 10; flat, peaceful) | 1.26.65.1 | get-* e2e: `!get`, the stash step (shulker box, stash chest) (GET_BDS_*; docs/get.md) |
| `build` | bds-build | udp/19200 | docker/compose.build.yml (TICK_DISTANCE 10; flat, peaceful; data seeded from an existing data folder) | 1.26.65.1 | build-* e2e: `!build` (fill, clear, materials, scaffolds, structure files) (BUILD_BDS_*; docs/build.md) |
| `home` | bds-home | udp/19196 | docker/compose.home.yml (TICK_DISTANCE 10; flat, peaceful) | 1.26.65.1 | home-* e2e: chest memory, `!unload`, `!stock`, `!chests`, spare shulker boxes, `!bring` (HOME_BDS_*; docs/home.md) |
| `explore` | bds-explore | udp/19198 | docker/compose.explore.yml (TICK_DISTANCE 10; **generated DEFAULT world, `LEVEL_SEED` 7**, peaceful; data seeded from docker/data/cache without its world) | 1.26.65.1 | explore-* e2e: `!explore`, branch mining (EXPLORE_BDS_*; docs/explore.md). The suites set `gamerule falldamage false` and work in random areas 2 000 to 9 000 blocks out (`EXPLORE_AREA=x,z` pins it) |
| `nether` | bds-nether | udp/19202 | docker/compose.nether.yml (TICK_DISTANCE 10; **generated DEFAULT world, `LEVEL_SEED` 7**, difficulty normal; data seeded from docker/data/explore without `worlds/` and `server.properties`) | 1.26.65.1 | nether-* e2e: portal travel (`!nether`, `!overworld`), lava / magma / fire, the End's void edge (NETHER_BDS_*; docs/nether.md). The suites set `gamerule falldamage false`, `dofiretick false`, no mob spawning, and work in random areas 4 000 to 20 000 blocks out (`NETHER_AREA=x,z` pins the overworld one); the truth pack teleports across dimensions (truth:dimtp) |
| `bari` | bds-bari | udp/19206 | docker/compose.bari.yml (TICK_DISTANCE 10; flat, peaceful; data seeded from docker/data/move without `worlds/` and `server.properties`) | 1.26.65.1 | nav-rules e2e (BARI_BDS_*) and the nav-* regression runs of the Baritone port (`MOVE_BDS_PORT=19206 MOVE_BDS_CONTAINER=bds-bari`; docs/dev/pathfinding.md "Rules") |
| `craft` | bds-craft | udp/19208 | docker/compose.craft.yml (TICK_DISTANCE 10; flat, peaceful, operator; data seeded from docker/data/dev without `worlds/` and `server.properties`) | 1.26.65.1 | craft-* e2e: `!craft` (2x2 and at a crafting table), `!compact`, the compaction step of `!unload` (CRAFT_BDS_*; docs/crafting.md). The suites work in random private areas from x, z = 12288 |
| `light` | bds-light | udp/19214 | docker/compose.light.yml (TICK_DISTANCE 10; FLAT world, **difficulty normal**, operator; on Docker's default bridge: the PC had run out of address pools for networks of their own) | 1.26.65.1 | light-* e2e: `!light`, the light levels and natural spawns of the truth pack's `light` and `spawnlog` (LIGHT_BDS_*; docs/light.md). The suites work in private areas 41 000 blocks out |
| `fly` | bds-fly | udp/19204 | docker/compose.fly.yml (TICK_DISTANCE 10; FLAT world, difficulty peaceful, operator; data seeded from docker/data/dig without `worlds/` and `server.properties`) | 1.26.65.1 | fly-* e2e: Elytra flight, the landings on truth-built platforms, the flight kit rules (FLY_BDS_*; docs/flight.md). **Fall damage stays on** (the landing damage is measured); the suites freeze the clock and work in random private areas 60 000 blocks out (`FLY_AREA=x,z` pins one) |
| `nn` | bds-nn | tcp+udp/19140, udp/19160-19167 (WebRTC), udp/7551 (discovery) | docker/compose.dev-nethernet.yml (NetherNet, TICK_DISTANCE 10) | 1.26.65.1 | `pnpm e2e:nn` |
| `dev51` | bds-dev51 | udp/19134 | docker/compose.dev51.yml (TICK_DISTANCE 10) | 1.26.51.1 | `pnpm e2e:51` (rollback to the previous version) |

Details per feature: docs/world-model.md, docs/movement.md, docs/pathfinding.md, docs/digging.md, docs/wood.md
(`--task gather`), docs/interaction.md (placing, doors), docs/waypoints.md (`!wp`, `!goto <name>`, `!top`),
docs/farming.md and docs/mining.md (`!farm`, `!mine`), docs/pve.md, docs/survival.md (eating, armour, keeper,
avoidance), docs/food.md (`!food`, `!cook`, the food chore), docs/get.md (`!get`, the stash step), docs/explore.md
(`!explore`, branch mining), docs/nether.md (`!nether`, `!overworld`, dimensions, lava), docs/flight.md (`!fly`,
`!land`, the Elytra glide, the flight kit), docs/crafting.md (`!craft`, `!compact`, the compaction step of
`!unload`), [versions.md](versions.md).

Data folders are `docker/data/<profile>` (git-ignored; `nn` uses `docker/data/nn`). All are
peaceful except where noted. `bds-dev51` replaced `bds60` (the 1.26.60 trial server); it is not called `bds51`
because tools/bump-version/run-bds.mjs uses that name on udp/19138.

```sh
pnpm bds:up                                 # start/recreate bds-dev, wait for "Server started." (~17 s; first run ~2 min)
pnpm bds:restart                            # docker restart bds-dev and wait (reconnect testing)
pnpm bds:down                               # stop and remove bds-dev (world kept)
pnpm bds:idle                               # print the effective player-idle-timeout
BDS_IDLE_TIMEOUT=1 pnpm bds:up              # recreate with a 1-minute idle kick (keepalive testing)
pnpm bds:cmd say !status                    # console command
pnpm bds:logs                               # follow the server log
pnpm pack:deploy                            # (re)deploy the truth pack into bds-dev, e.g. after wiping docker/data/dev
node scripts/bds.mjs --profile hard up      # any profile: up | down | restart | idle | cmd ... | logs | pack
node scripts/bds.mjs --profile hard pack    # deploy the truth pack into docker/data/hard and restart
BDS_HARD_DIFFICULTY=easy node scripts/bds.mjs --profile hard up   # recreate bds-hard on easy (mobs)
pnpm bds51:up                               # = node scripts/bds.mjs --profile dev51 up
pnpm bdsnn:up                               # = node scripts/bds.mjs --profile nn up
```

By hand: `docker compose -f docker/compose.<name>.yml up -d`, then
`pnpm --filter @bedrockbot/truth-pack pack:deploy --data ../../docker/data/<name> --world <level> --restart <container>`
(the path is relative to packs/truth). The full `BDS_E2E=1` e2e run needs every suite's server up; a
stopped one shows as "Ping timed out" in its suite.

`docker/compose.dev.yml` reads `PLAYER_IDLE_TIMEOUT` from `${BDS_IDLE_TIMEOUT:-0}` and `DIFFICULTY`
from `${BDS_DIFFICULTY:-peaceful}`; changing them makes `docker compose up -d` recreate the container,
the world in `docker/data/dev` is kept.

## Quick-start timing

The quick start (../runbook.md) was followed in a copy of the working tree (robocopy without `node_modules`,
`docker/data`, `.git` and the git-ignored folders, i.e. what a clone contains), with the Docker image already pulled
and the pnpm store warm, on Windows 11. Because the real servers ran on the same machine, the copy's
`docker/compose.dev.yml` and the `dev` profile in `scripts/bds.mjs` used container `bds-qs` on udp/19172 (19132 is
bds-dev's, 19160-19167 bds-nn's), the config file was written with `--path` to a temporary folder instead of
%LOCALAPPDATA%, and its `port` was edited to 19172 along with `owners`. A first attempt in a deeply nested temp folder
failed with `os error 3` from pnpm (`node_modules/.pnpm-task-run-state-v1/...` beyond the 260-character Windows path
limit).

| Step | Time |
|---|---|
| copy (stand-in for `git clone`, 6 MB) | < 1 s |
| `pnpm install` (warm store) | 7.9 s |
| `pnpm bds:up` (empty data folder: BDS 1.26.60.6 download + world creation) | 109.6 s |
| `pnpm config:init` + edit owners (scripted edit) | 0.6 s |
| `pnpm bot:afk -- --config ... --health-port 9475` to `spawned as AfkBot` | 3.0 s |
| **commands total** | **about 2 min 1 s** |

Then `/healthz` answered 200 `{"ok": true, "state": "spawned"}` and `say !status` from the console
reached the bot (`!status from console`). On a machine with a cold pnpm store and no image, add the
downloads of `pnpm install` (~1 to 2 min) and of `itzg/minecraft-bedrock-server:2026.10.2` (~1 min);
installing Node, pnpm and Docker Desktop is not included.

## Behaviour measured on BDS

1.26.51.1 unless noted; everything also held on 1.26.60.6.

- **Idle kick reason**: `disconnect` packet with reason `kicked_for_idle`,
  `hide_disconnect_reason: false` and an **empty message**; the bot logs `kicked: kicked_for_idle`
  and `kicks.byReason` counts it as `kicked_for_idle`. Seen once: with `player-idle-timeout=1`,
  a client that sent 5 standing inputs right after spawn and then nothing was kicked 63 s later.
- **The idle kick did not reproduce.** In 15+ later attempts (same probe and name pattern, 1/2/5
  initial inputs, airborne/sneak/look/gravity variants, another player sending identical or
  rotating inputs, joins, console commands, operator and de-opped players, easy and peaceful,
  container recreated and restarted, one client idle for 20 minutes) nobody was kicked. A client
  that never sends `player_auth_input` was never kicked either (5.5 min), and identical idle
  inputs (every tick or every 30 s) never led to a kick. The trigger of the one kick is unknown.
  Consequences: BDS cannot currently prove that the nudge defeats an idle kick; the soak checks
  that nudges cause no kick and no correction, and its control run accepts "no kick" unless
  `BDS_IDLE_CONTROL_STRICT=1`. The real Realm kick must be measured on the Realm (../runbook.md "Measuring the Realm
  idle kick"). The AFK task sends one standing "settle" input after each spawn, as a real client would, and
  keeps nudging regardless.
- **Mobs**: on `easy` a standing AFK bot was killed at night on the flat world; bds-dev defaults to
  `DIFFICULTY=peaceful` (`BDS_DIFFICULTY` overrides). On the Realm, expect deaths: the bot presses
  respawn automatically.
- **Death and respawn (1.26.60.6)**: on death the server sends `death_info`
  (`cause: death.attack.generic`, `messages: [name]` for `kill`), `respawn` state 0 twice (at the death
  spot, then at y 32767) and `update_attributes` health 0. The handshake that works: client `respawn`
  state 2 → server `respawn` state 1 (spawn point, random within `spawnRadius` 10 of the world spawn) →
  client `respawn` state 2 and then `player_action respawn`. Sending `player_action respawn` together
  with the first state 2 (the order that worked on 1.26.51.1) leaves the player dead on the server:
  a correction pulls the bot back to the death spot, and a later kill produces no death at all. Fixed
  in tasks/respawn.ts; any other code that presses respawn must use the same order.
- **World time (1.26.60.6)**: no `set_time` packets. The server sends `sync_world_clocks`:
  `initialize_registry` at login (clock `minecraft:overworld` with time and markers sunset 12000,
  night 13000, midnight 18000, sunrise 23000, day 1000, noon 6000), then `sync_state`
  `{clock_id, time, paused}` every 256 ticks (12.8 s) and right after `/time set`.
  `start_game.day_cycle_stop_time` holds the time at login; the `doDayLightCycle` rule arrives in
  `start_game.gamerules` and `game_rules_changed`.
- **Whispers**: `command_request` `/tell <name> <msg>` works from a non-operator offline player when
  `version` is the string `latest` and `origin.player_entity_id` is present (`'52'` is silently
  dropped); the target receives a `whisper` text packet.
- Player chat sent by the bot must use `category: 'authored'`; with `message_only` (the
  serializer default) BDS silently drops the connection.
- Relayed chat names carry a `§r` suffix (`source_name: "Steve§r"`); console `say` arrives as
  `announcement` from `Server` with message `[Server] <text>`, console `tell` as `whisper` from
  `Server`, `tellraw` as `json_whisper`, truth replies as `json`.
- `docker restart bds-dev`: BDS first sends every player `disconnect` with reason
  `host_disconnected` (empty message); the bot was back and spawned about 18 to 20 s after the
  restart started. A console `kick <name> <msg>` arrives as reason `kicked` with message
  `<msg>`; the bot is back within a few seconds.
- `disconnect()` returns before RakNet sends the packet; a process that exits right away leaves
  the session open and the next login with the same name fails. Use `disconnectAndFlush()`.
- bedrock-protocol 3.60.1 and 3.61.0 ignore the `viewDistance` createClient option; the Connection sets
  `client.viewDistance` itself (BDS answered a request of 4 with radius 5).
- Two clients that start their RakNet handshake at the same moment from one host: one of them
  sometimes times out ("Connect timed out"). Connect test clients one after another.
- NetherNet (bds-nn) and BDS 1.26.60.6: results, timings and quirks are in [versions.md](versions.md) "NetherNet
  quirks". In short: everything above holds on both; NetherNet spawns about 1 s later; BDS needs one WebRTC UDP
  port per concurrent NetherNet client (`SERVER_UDP_PORTS` range), or a second client fails with
  `connecterror:9` and blocks all later joins until a restart.

## Respawn

Every task can use the shared `RespawnController` (bot/src/tasks/respawn.ts; `ctx.respawn()` in a
TaskDefinition). It counts deaths (metrics `deaths` and `deaths.<cause>`), keeps the cause from
`death_info` (or `health_zero` when only health 0 was seen), presses respawn after `--respawn-delay`
and runs after-respawn hooks. The AFK task's hook walks back to `--home` (skipped while the night
shelter is wanted). The handshake order: "Behaviour measured on BDS". Measured on bds-hard (`hard-respawn` e2e):
respawn about 1.5 s after `truth:kill`, back home 8 to 24 blocks away within 4 to 7 s.

## World clock and night safety

`WorldClock` (bot/src/tasks/night.ts) follows the world time (`sync_world_clocks` on 1.26.60, "Behaviour measured on
BDS"); `NightSafety` walks to the shelter when the time of day is in [12000, 23000) and the bot is more than 1 block
(horizontally) from the shelter block's centre, and back home at 23000. An unreachable shelter is logged
(`night: shelter unreachable (...); staying put, retry in 60 s`): the bot stays where the attempt
ended, retries after 60 s, at most 3 times per night, then gives up until the next dusk
(`night.unreachable` in the metrics). Measured on bds-hard (`hard-night` e2e): inside a hut 12.8 blocks
away 3.5 s after `truth:time night`; a sealed hut failed after 5.5 s (`unreachable`), with no second
attempt and no movement in the following 20 s. On easy with zombies around (`HARD_EASY=1`), the bot reached the
shelter in 4.4 s but the zombies followed it through the open doorway and killed it there: an open
shelter is not safe.

## The walking stack of the AFK task

Without `--home`, `--shelter` or `--walk`, the AFK task sends its own inputs only for nudges. With any of them it
builds the movement stack (World, InputLoop, BotSkills, the same as the nav e2e tests), the InputLoop sends one input
per tick, and nudges go through it (skipped while walking).

## Realm connection options

Realm options are built in `bot/src/connection/realm.ts`: `offline: false`, `realms.pickRealm` (or `realmInvite` /
`realmId`), `authTitle` = Nintendo Switch title, `deviceType: 'Nintendo'`, `flow: 'live'` (bedrock-protocol's own
defaults), `profilesFolder`, `transport: 'nethernet'`, `nethernet: { signalling: 'services' }`. The guard rails (the
refused flags, the profiles folder, exactly one Realm selector) are in `bot/src/config/resolve.ts`; the `login`
packet is redacted in the Realm capture (unit-tested).

**The signalling fallback.** The Realms join record can name a regional signalling host
(`signal-<region>.franchise.minecraft-services.net`) that resolves in DNS but answers HTTP 404 on
`/ws/v1.0/messaging/connect`; bedrock-protocol then gives `Signal connection closed unexpectedly` five times and gives
up. `patches/bedrock-protocol.patch` (pnpm `patchedDependencies`) retries once on the default host
`signal.franchise.minecraft-services.net` and appends the WebSocket error to the message. A signalling-service restart
(`Signal connection closed (1001): Signaling server instance is shutting down`) also ends the game session in
bedrock-protocol; the reconnect covers it. Measured on the Realm: decision 0004 "Measured: the first Realm join".

## Test harness internals

The `!test` harness ([../runbook.md](../runbook.md) "The Realm as a test server", decision 0075):

- The rights: `skills/test/ops.ts` (start_game and `update_abilities` values plus the `/testfor @s` probe; only an
  `update_abilities` that changes what the server says voids a probe that worked: the Realm resends the same
  member/normal after every teleport while the commands work). Only the bot's own `update_abilities` counts: the
  server sends every player's abilities to everyone (at a join, and when a player is op'd or de-op'd), and
  `entity_unique_id` (start_game's `entity_id` for the bot) says whose they are; the others are counted in
  `othersIgnored`. A `not_op` from the server's word alone is probed once before a command is refused. The
  server's permission values are logged at every spawn (`[test] ops: start_game permission operator, commands
  operator, cheats on, achievements off`).
- The commands: `skills/test/command.ts`. Every command the bot sends and its answer is in the log
  (`[test] command /tp @s ...: ok commands.tp.success.coordinates (82 ms)`). Answers come 40 to 110 ms after the
  request; an unknown command answers `commands.generic.unknown`, bad arguments `commands.generic.syntax`.
- The run limits are constants, `TEST_LIMITS` in skills/test/series.ts: `/effect instant_health` below 14 health,
  less than 2 blocks of progress for 60 s ends a run as `stuck`, 600 s a run; a fresh elytra replaces one with fewer
  than 250 uses. They are not settings because the panel budgets leave no room for more setting rows.
- The record of a run, one JSON line in `<config dir>/tests/<yyyymmdd-hhmmss>-<series>.jsonl`: `run`, `of`,
  `command`, `start`, `goal`, `seconds`, `arrived`, `end` (arrived / failed / died / stuck / timeout / stopped /
  setup / quiet), `reason`, `endDistance`, `damage`, `deaths`, `heals`, `pathBlocks`, `flownBlocks`, `flownShare`,
  `bailouts`, `rockets`, `restore`, the last replies; then a `summary` line.
- An offline-mode BDS has no per-player permission file (`deop` of a player who is offline does not persist; the e2e
  de-ops the bot while it is online). What BDS sends for an operator and after a `deop`: decision 0075 "Measured".

**Tests**: `pnpm --filter bot exec vitest run --project unit test-` (op detection, command results, the kit, the
recovery, the run loop, `!test` on the afk registry) and on bds-fly3
`BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e test-harness --silent=false` (`T1_BDS_PORT` 19212,
`T1_BDS_CONTAINER` bds-fly3; about 1 min): op detected, no op refused cleanly (also after a death), `!test goto ... 3`
with tp and re-kit between the runs, a forced death recovered.

## End-to-end suites

```sh
pnpm -r test                                   # unit tests (bot + truth pack); the same as pnpm test, and what CI runs (testing.md)
pnpm test:perf                                 # the perf project: wall-clock bounds, an idle machine only (testing.md)
pnpm lint
BDS_E2E=1 pnpm --filter bot test:e2e           # every e2e suite (each against its own server, see Servers)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e keepalive reconnect chat echo   # the connection suites on bds-dev
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e hard                          # death, respawn and night safety on bds-hard
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e act                           # placing and using blocks on bds-act (ACT_BDS_HOST/PORT/CONTAINER, ACT_VERBOSE=1)
BDS_E2E=1 HARD_EASY=1 pnpm --filter bot exec vitest run --project e2e hard-night        # + the easy/zombie run
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e nav-                          # every nav suite on bds-move (v1 + v2, ~7 min; docs/dev/pathfinding.md "Tests")
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e nav-goals nav-waypoints       # goal types, blacklist, waypoints / !top through the CLI (~2 min)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e nav-swim nav-ladder nav-parkour  # swimming, ladders / vines, parkour 20x per gap, edge sneaking (~10 min; PARKOUR_RUNS, BRIDGE_RUNS, NAV_TRACE=1)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e nav-rules                      # the shared movement rules on bds-bari (magma, berry bushes, ice over lava, gravel over a dig, soul sand, slabs and stairs; BARI_BDS_*, ~3 min)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e pve                           # combat, guard, flee, follow on bds-pve (normal; ~9 min with the night run)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e cache-                        # world cache, debug map on bds-cache (~5 min)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e farm- mine-                   # farming and mining on bds-farm (FARM_BDS_HOST/PORT/CONTAINER, FARM_VERBOSE=1; docs/farming.md, docs/mining.md)
BDS_E2E=1 BDS_PVE_NIGHT=1 pnpm --filter bot exec vitest run --project e2e pve           # with the 5-minute night run (opt-in: flaky under load)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e surv-                         # survival on bds-surv (normal; ~2 min; docs/dev/survival.md "Tests")
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e core --silent=false           # process manager, settings on bds-core (~2 min; docs/processes.md)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e nl-core --silent=false        # !do / !yes / !no with a fake model on bds-core (~25 s; docs/natural-language.md)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e panel-core --silent=false     # the LAN control panel on a CLI bot on bds-core (token, /api/state, /api/cmd, !panel; PANEL_E2E_PORT, default a random port in 9640..9649; docs/panel.md)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e ux-core --silent=false        # !help formats, !mode, the welcome whisper, !do answers on bds-core (docs/ux.md)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e world-registry --silent=false # 1.26.60 block states vs truth on bds-reg (~40 s; REG_BDS_HOST/PORT/CONTAINER; docs/dev/versions.md)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e gaunt- --silent=false         # flee v2, readiness, sleep, the gauntlet on bds-gaunt (GAUNT_BDS_*, GAUNT_RUNS=5, GAUNT_VERBOSE=1; docs/dev/pve.md "Tests")
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e food- --silent=false        # hunting, cooking, herds, pens, breeding on bds-food (easy; ~5 min; FOOD_BDS_HOST/PORT/CONTAINER, FOOD_VERBOSE=1; docs/food.md)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e get- --silent=false         # !get, the stash step on bds-get (~2.5 min; GET_BDS_HOST/PORT/CONTAINER, GET_VERBOSE=1; docs/get.md)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e build- --silent=false       # !build fill / clear / materials, scaffolds, .mcstructure + JSON files on bds-build (~5 min; BUILD_BDS_HOST/PORT/CONTAINER, BUILD_VERBOSE=1; docs/build.md)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e light-cmd --silent=false     # !light on bds-light: a dark room and yard, spawns before and after, survival and instant (~15 min; LIGHT_SPAWN_S; docs/light.md)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e home- --silent=false        # chest memory, !unload, spare shulker boxes on bds-home (~1.2 min; HOME_BDS_HOST/PORT/CONTAINER, HOME_VERBOSE=1; docs/home.md)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e home-bring --silent=false   # !bring to a second connection 30 blocks away, the box, the shortfall, the !get hint on bds-home (~90 s)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e home-boxing --silent=false   # boxing a full chest, bot_loot boxes, !drop all, the stash step's named box and re-pack on bds-home (~140 s)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e pve-combat pve-crowd pve-creeper --silent=false # re-targeting, crowd rule, shield on bds-pve (~25 min; PVE_RETARGET_RUNS, PVE_CROWD_RUNS, PVE_SHIELD_RUNS; docs/dev/pve.md "Tests")
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e explore- --silent=false     # !explore, branch mining on bds-explore (~8 min; EXPLORE_BDS_HOST/PORT/CONTAINER, EXPLORE_AREA, EXPLORE_VERBOSE=1; docs/explore.md)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e nether- --silent=false      # portals, lava / magma / fire, the End on bds-nether (~1.5 min; NETHER_BDS_HOST/PORT/CONTAINER, NETHER_AREA, NETHER_VERBOSE=1; docs/nether.md)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e fly- --silent=false         # the glide, 5 platform landings and the other approaches (~8 min), the flight kit rules (~5 min) on bds-fly (FLY_BDS_HOST/PORT/CONTAINER, FLY_AREA, FLY_VERBOSE=1; docs/flight.md)
BDS_E2E=1 FLY_ENV=all pnpm --filter bot exec vitest run --project e2e fly-envelope --silent=false # the flight envelope measured tick by tick on bds-fly (~90 min; FLY_ENV=smoke, the default, ~1 min; FLY_ENV=snap,burn,... picks cases; FLY_ENV_N, FLY_ENV_OUT; docs/flight-envelope.md)
BDS_E2E=1 FLY_ROCKETS=crafted pnpm --filter bot exec vitest run --project e2e fly-open --silent=false # the open-air flight measured (the first top against the cruise height, the rockets, the ticks) over flat ground and a hill, 3 runs a case (~10 min) on bds-fly; FLY_ROCKETS=crafted: a player's rockets, FLY_KIT_BURN=0: flyKitBurn off, the plain rocket's burn as before Track FR5 (both for every fly- suite), FLY_OPEN_RUNS, FLY_OPEN_ONLY, FLY_OPEN_OUT=<file>; docs/dev/flight.md "The open-air flight on the burn of the rockets at hand"
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e fly-yard --silent=false     # landings on a yard between roofs and fence lines, come to from 70 over it: the search's landing by a goal under a roof, an exact cell, 5 runs a case (~12 min) on bds-fly; FLY_YARD_OLD=1: the old descent (measured, nothing asserted), FLY_YARD_RUNS, FLY_YARD_ONLY=goal,exact,mid, FLY_YARD_OUT=<file>, FLY_YARD_NOTES=<file>; docs/dev/flight-landing.md "Coming down on the chosen landing"
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e craft- --silent=false       # !craft in the 2x2 grid and at a placed table, !compact, the compaction step of !unload on bds-craft (~1.5 min; CRAFT_BDS_HOST/PORT/CONTAINER, CRAFT_VERBOSE=1; docs/crafting.md)
BDS_E2E=1 BDS_SOAK=1 pnpm --filter bot exec vitest run --project e2e test/e2e/keepalive.test.ts --silent=false
pnpm e2e:51                                    # whole e2e suite against bds-dev51 (BDS 1.26.51.1, game version 1.26.51: rollback)
pnpm e2e:nn                                    # whole e2e suite against bds-nn (NetherNet, 1.26.60)
FIXTURE_VERSION=1.26.51 pnpm --filter bot test # world unit tests on the 1.26.51 recordings (default 1.26.60)
cd bot && node scripts/e2e-profile.ts nn test/e2e/echo test/e2e/chat   # a subset
```

`scripts/e2e-profile.ts` points every suite (BDS_*, BDS_WORLD_*, PHYS_BDS_*, MOVE_BDS_*, DIG_BDS_*) at
one container and sets `BOT_VERSION` / `BDS_TRANSPORT` (read by `bot/test/e2e/env.ts`). Without it
each suite targets its own server at 1.26.60 over RakNet. The hard-* suites read `HARD_BDS_HOST`,
`HARD_BDS_PORT`, `HARD_BDS_CONTAINER` (default 127.0.0.1, 19154, bds-hard) and `HARD_VERBOSE=1`
prints the bot's log. The pve-* suites read `PVE_BDS_HOST`, `PVE_BDS_PORT`, `PVE_BDS_CONTAINER`
(default 127.0.0.1, 19144, bds-pve), `PVE_VERBOSE=1`, and for the night run `BDS_PVE_NIGHT=1` (opt-in),
`BDS_PVE_NIGHT_TICKS` (6000), `BDS_PVE_NIGHT_START` (16000). The surv-* suites read `SURV_BDS_HOST`,
`SURV_BDS_PORT`, `SURV_BDS_CONTAINER` (default 127.0.0.1, 19182, bds-surv) and `SURV_VERBOSE=1`. The core-* suites
read `CORE_BDS_HOST`, `CORE_BDS_PORT`, `CORE_BDS_CONTAINER` (default 127.0.0.1, 19180, bds-core) and `CORE_VERBOSE=1`;
the hard-* and pve-* suites run there too with `HARD_BDS_PORT=19180 HARD_BDS_CONTAINER=bds-core` /
`PVE_BDS_PORT=19180 PVE_BDS_CONTAINER=bds-core` (they set the difficulty they need). The profile containers need the
truth pack (`node scripts/bds.mjs --profile <name> pack`). Fixtures:
`cd bot && pnpm record:fixture` and `BDS_E2E=1 WORLD_RECORD=1 pnpm exec vitest run --project e2e test/e2e/world-record.test.ts`
(1.26.60 on bds-dev / bds-world); for the old version
`node scripts/record-fixture.ts --version 1.26.51 --port 19134 --bds 1.26.51.1` and
`WORLD_RECORD=1 node scripts/e2e-profile.ts dev51 test/e2e/world-record.test.ts`.

**The console queue's ready check** (Track PF2). Every truth client (`skills-truth.ts`, `world-truth.ts`,
`dig-truth.ts`) sends its first command of a test file only after a truth ping to the same container has answered
(`consoleReady`, at most `E2E_READY_MS`, default 300 000 ms; a wait over 2 s is printed: `[e2e] bds-home: its console
queue drained after 74.2 s`). BDS runs one console line a tick, and the ping is queued after every line before it, so its
answer means the server has caught up. Without it a run started while another run's long queue still drained (thousands
of setblocks on a shared server such as bds-home) had its first commands time out minutes later (`timeout waiting for
truth:tp`). A test that queues many lines itself still waits for them as MV1's does (a ping with a timeout of its own).

The keepalive soak recreates bds-dev with `PLAYER_IDLE_TIMEOUT=1`, runs the AFK CLI with a 30 s nudge
for 3 minutes (no kick, no correction), runs it again with nudges off (a kick, if any, must be
`kicked_for_idle`; see "Behaviour measured on BDS"), then restores `PLAYER_IDLE_TIMEOUT=0`. If it is
interrupted, run `pnpm bds:up` to restore the default. The reconnect e2e restarts bds-dev, so do not
run it while someone else uses bds-dev.

Unit tests of the connection and AFK code: `config`, `health`, `update` (on JSON captured from the live
sources, `bot/test/unit/fixtures/update/`), `tasks-respawn`, `tasks-night`, `tasks-registry`,
`afk`, `versionGate` (a fake server advertising another protocol, and `outdated_client`), `connection-reconnect`,
`connection-versions`; the e2e `reconnect` holds the version gate ("version gate refuses, no retry").

## Soak

The 8 h soak runs on its own server (bds-soak, peaceful, idle timeout 0), so the reconnect tests'
`docker restart bds-dev` cannot disturb it:

```sh
node scripts/bds.mjs --profile soak up
pnpm --filter bot start -- --no-config --task afk --port 19152 --username SoakBot --duration 28800 --health-port 9464 --log-dir bot/logs/soak > bot/logs/soak/soak-console.log 2>&1
```

Windows, detached:

```powershell
Start-Process cmd.exe -WindowStyle Hidden -ArgumentList '/c', 'cd /d <repo> && pnpm --filter bot start -- --no-config --task afk --port 19152 --username SoakBot --duration 28800 --health-port 9464 --log-dir bot/logs/soak > "<repo>\bot\logs\soak\soak-console.log" 2>&1'
```

Pass: exit 0 after 28800 s (`exiting (duration 28800 s elapsed)` in the console log), `metrics.json`
complete with `uptimeS` ≈ 28800, `kicks.total` 0, `reconnects` 0 on an undisturbed server,
`/healthz` 200 throughout, no `ERROR` lines. The last results: decision 0004 "Measured: the flip to 1.26.60".

## Tests on the Mac

The unit suite, the benches and the e2e suites can run on a second machine, the **test host**, instead of the
machine you work on: the Mac that also runs the live Realm bot, so the dev machine stays free and planner timings
are measured on the hardware the live bot has. Anything you can ssh to with Docker works; the defaults fit a Mac.
`scripts/mac-run.mjs` does it from a checkout or worktree on the dev machine:

```sh
export BEDROCKBOT_TEST_HOST=<ssh host>         # an alias from ~/.ssh/config; default BEDROCKBOT_DEPLOY_HOST
node scripts/mac-run.mjs -- pnpm -r test                                    # the unit suite, on the test host
node scripts/mac-run.mjs -- BDS_E2E=1 pnpm --filter bot test:e2e test/e2e/nav-reach.test.ts --silent=false
node scripts/mac-run.mjs -- FLY_BDS_PORT=19212 FLY_BDS_CONTAINER=bds-fly3 BDS_E2E=1 pnpm --filter bot test:e2e test/e2e/fly-route.test.ts
node scripts/mac-run.mjs -- FLY_BDS_PORT=19210 FLY_BDS_CONTAINER=bds-fly2 FLY_CAVE_ONLY=tripC FLY_CAVE_STYLE=1 FLY_CAVE_RUNS=1 BDS_E2E=1 pnpm --filter bot test:e2e test/e2e/fly-cave.test.ts
node scripts/mac-run.mjs -- pnpm --filter bot exec node scripts/cave-real-bench.ts    # a bench (at most 4 workers)
node scripts/mac-run.mjs --as-live -- pnpm --filter bot exec node scripts/route-speed-bench.ts   # timed as the live bot gets it
node scripts/mac-run.mjs --pull bot/reach-bench.jsonl -- pnpm --filter bot exec node scripts/reach-bench.ts   # copy a result back
node scripts/mac-run.mjs --light -- cat bot/reach-bench.jsonl               # a quick look: no wait, no slot
node scripts/mac-run.mjs status                # slots, load, the live bot's test series, the containers, the last runs, the copies
node scripts/mac-run.mjs prune --dry-run       # which old copies a prune would remove ("Disk: old checkouts")
node scripts/mac-run.mjs clean                 # remove this worktree's copy and sandbox home
```

The exit code is the command's; the output streams back as it comes (stderr stays stderr). Ctrl+C (or a dropped
connection) ends the command and everything it started on the test host. Judge gates by that exit code, as here.

### What a run does

1. **Sync.** The files git sees in the checkout (tracked and untracked, not ignored: no `node_modules`,
   `docker/data`, `bot/fixtures-private`) are compared by SHA-1 with the copy in
   `~/bbtest.noindex/checkouts/<name>/` on the test host (`<name>` is the worktree's folder; `--name` overrides), and
   only changed files go over (a tar stream through ssh); files the checkout no longer has are deleted there, files the
   tests write are left. A run without changes syncs in about 0.6 s; the first sync of a worktree (16 MB) took 0.9 s.
   One sync of a checkout at a time (a lock on the host); two runs of the same worktree see the newest files.
2. **The wait rule.** Before it starts, the run waits (and says so: `mac-run[host]: waiting: ...`) while the live bot
   runs a `!test` series (its console log, `~/.bedrockbot/logs/realm-console.log`, read only: from the series' kit
   line or a run's start to its summary line; a series that logged nothing for 12 minutes is over) and while the
   1-minute load average is above `BEDROCKBOT_TEST_MAX_LOAD` (default 7 of 10 cores). A series that starts during a
   run lowers the run to nice 20 and says so.
3. **A slot.** At most `BEDROCKBOT_TEST_SLOTS` (default 2) heavy runs at once on the host, of all worktrees
   together; a third waits for a slot (`waiting: all 2 slots taken (...)`). A slot whose holder died is freed.
4. **Install.** `pnpm install --frozen-lockfile` when the copy is new or the lockfile, a `package.json` or a patch
   changed (`--install` forces it), with one pnpm store (`~/bbtest.noindex/store`) and one pnpm cache
   (`~/bbtest.noindex/cache`, `--cache-dir` and `pnpm_config_cache_dir`) for every copy. The files come from the store
   by pnpm's default import: clones on APFS, which cost the disk nothing until a file changes, hard links where the
   file system cannot clone. `du` counts a clone in full, so judge the disk by `df`: a fresh copy's install took 23 MB
   of it in 3 s as clones, 27 MB in 13 s as hard links (`--package-import-method hardlink`), so the default stays. The
   cache holds the registry's package metadata (about 120 MB); each sandbox home held its own copy before, fetched
   again by the first install of each name. The install's last line says how long it took and how much more of the
   disk is in use (other work on the host included). raknet-native has no
   prebuild for Apple silicon and is built from source (cmake, as `deploy/update.sh` does), with
   `-fno-strict-float-cast-overflow`: without it Apple clang 21 compiles RakNet's
   `CCRakNetSlidingWindow::ShouldSendACKs` (a cast of the double -1 to an unsigned time) to a trap instruction, and
   every RakNet connection dies with SIGTRAP at its first ACK. A copy built without the flag is rebuilt. The build
   writes inside the package folder; pnpm copies a package with an install script rather than linking it, and should
   its files ever be hard links into the store, the build first gives the package a copy of its own, so it never
   changes a file the store or another copy shares.
5. **The command,** in bash, in the copy, at `nice -n 10`, in its own process group, with:
   `HOME` = `~/bbtest.noindex/homes/<name>` (a sandbox: no run reads or writes the live bot's `~/.bedrockbot`, its
   config, settings, waypoints or cache); `VITEST_MAX_WORKERS=4` (vitest reads it) and `BEDROCKBOT_MAX_WORKERS=4`
   (the benches read it through `bot/scripts/workers.ts`, whether the workers came from `--workers` / `--jobs` or the
   default); `CAVE_FIXTURE_DIR` = `~/bbtest.noindex/private/cave` when that folder is there. Variables set on the dev
   machine are passed when named with `-e NAME[=value]`, and by themselves for `BDS_E2E`, `BOT_VERSION`,
   `BDS_TRANSPORT` and the suites' `FLY_*`, `MOVE_*`, `WATER_*`, `REACH_*`, `T1_*`, ... (values with a backslash, i.e.
   Windows paths, are not); `NAME=value` in front of the command works too. `--as-live` runs the command under
   `taskpolicy -b`, the CPU policy the live bot had ("The live bot's CPU policy").

`~/bbtest.noindex/runs.log` on the host has a line per start and end (name, slot, load, exit code, seconds).
Every run, and every sync, marks its copy as used (`checkouts/<name>/.mac-run/last-used`), which the prune of old copies reads ("Disk: old checkouts").
The folder's name ends in `.noindex` because Spotlight then leaves it alone: indexing a fresh `node_modules` and pnpm
store under a plain name kept `mds_stores` at 1.2 cores and the load at 15 for minutes.

### Disk: old checkouts

Each `--name` keeps a copy (`checkouts/<name>`) and a sandbox home (`homes/<name>`) on the test host. With a
worktree per task they piled up: 188 copies and 186 homes filled the disk to 93 %. Most of the copies' node_modules
were APFS clones and freed little, and each home held 120 MB of pnpm metadata, about 21 GB in all. A **prune**
removes a name's copy and home together:

- the names not used for `--days` D (default 3: the newest of the run's mark, the last sync and the home folder);
- of the rest, all but the newest `--keep` N (default 12).

It never removes:

- `main` or `coord`, or the name of the run doing the prune;
- a name listed in `~/bbtest.noindex/keep` (one name a line, `#` comments; made once with `main`, `coord` and `b22`,
  then a person's to edit);
- a name whose copy or home changed in the last 30 minutes (its folder, `.mac-run`, `node_modules`, the marks);
- a name in use: a slot holder that is alive, a sync in progress, or a process whose working folder is in the copy or
  the home (`lsof`, or `/proc` on Linux). When it cannot see the processes' working folders it removes nothing.

Those names do not count towards N. A name is deleted in place, one at a time: the prune takes the name's own sync
lock (`checkouts/<name>/.mac-run/sync.lock`, the one a sync of that name takes, renewed while it deletes), checks the
name again under it, deletes the home and the copy, and lets the lock go last. A sync of that name meanwhile waits
and then starts a fresh copy, so a pruned name just syncs and installs again on its next run (a `--no-sync` run of a
pruned name finds no copy: run it once without).

- **By hand:** `node scripts/mac-run.mjs prune [--keep N] [--days D] [--dry-run]`. `--dry-run` lists the names it
  keeps for a reason and the ones it would remove, and removes nothing. The real one says what it removed, what it
  left and why, and how much more of the disk is free (`df`).
- **By itself:** off by default. While `~/bbtest.noindex/prune.on` exists (and `prune.off` does not), a run starts a
  prune in the background at most once an hour (the stamp `~/bbtest.noindex/locks/prune.last`, one prune at a time
  under `locks/prune`), with its log in `~/bbtest.noindex/prune.log`.
- **`status`** lists every name: its last use, its own files (the copy without node_modules), its home, and whether a
  prune would remove it and why; and whether the automatic prune is on.
- **`clean`** removes this worktree's copy and home at once.

Test a prune that removes on a test root of its own (`BEDROCKBOT_TEST_DIR=<another folder>.noindex`), and on the
shared one only with `--dry-run`: other sessions' copies are in use at any time.

Measured: deleting a fresh copy freed 49 to 53 MB of the disk (`df`) in 8 to 10 s, whether its node_modules were
clones or hard links.
### Settings of the test host

Environment on the dev machine; nothing machine-specific is in the repository:

| Variable | Default | Meaning |
|---|---|---|
| `BEDROCKBOT_TEST_HOST` | `BEDROCKBOT_DEPLOY_HOST` | the ssh host of the test machine |
| `BEDROCKBOT_TEST_DIR` | `bbtest.noindex` | the test root, relative to its home |
| `BEDROCKBOT_TEST_NODE` | `.local/node/bin` | the folder with node 24 and corepack's pnpm there (deploy/README.md installs it there) |
| `BEDROCKBOT_TEST_SLOTS` | 2 | heavy runs at once |
| `BEDROCKBOT_TEST_MAX_LOAD` | 7 | the 1-minute load average above which a run waits |
| `BEDROCKBOT_MAX_WORKERS` | 4 | vitest and bench workers of a run |

### The containers on the test host

bds-fly (udp/19204), bds-fly2 (udp/19210) and bds-fly3 (udp/19212), the dev machine's flight servers with the same
names, ports and settings (docker/compose.mac.yml), so every suite's defaults and its `FLY_BDS_PORT` /
`FLY_BDS_CONTAINER` values work unchanged. Their data is in `~/bbtest.noindex/data/<fly|fly2|fly3>`, the truth pack
deployed from the calling checkout. They restart with Docker Desktop (`unless-stopped`). BDS runs there under
emulation (the image's arm64 variant runs the x86-64 server with box64) at 20 ticks a second.

```sh
node scripts/mac-run.mjs bds up            # create / start all three (or: bds up fly2), wait for "Server started.", deploy the truth pack where missing
node scripts/mac-run.mjs bds pack fly      # redeploy the truth pack from this checkout into bds-fly and restart it
node scripts/mac-run.mjs bds status        # state, CPU, memory
node scripts/mac-run.mjs bds tps           # ticks per second of each over 30 s (`time query gametime`)
node scripts/mac-run.mjs bds restart fly3
node scripts/mac-run.mjs bds logs fly2
node scripts/mac-run.mjs bds down          # stop and remove them (the data is kept)
node scripts/mac-run.mjs private <dev-machine path>/bot/fixtures-private/cave   # the private cave fixture (copied to ~/bbtest.noindex/private/cave, mode 600)
```

The fly-cave suite builds the cave replica on bds-fly2 on its first run (`FLY_CAVE_REUSE=1` skips the rebuild
afterwards, as on the dev machine). The test host's speed against the dev machine, and the live bot's tick while
tests run beside it: [../benchmarks.md](../benchmarks.md) "The test host".

### A lost worker with no failed test

A unit run that ends with exit 1 although every test passed, with `# Check failed: end > addr.` and then `Worker
exited unexpectedly with signal SIGTRAP ... while running test file .../nav-r7.test.ts` (or `nav-r6`), is V8's wasm
code GC racing a worker that ends (Node 24 only), not a test ([decision 0089](../decisions/0089-worker-threads-without-wasm-code-gc.md)).
The bot's workers start through `bot/src/threads.ts`, which turns that GC off; the deploy's test run needs no special
case for it. Load makes the race likelier. Two tools measure it, and `BEDROCKBOT_WASM_CODE_GC=on` brings the race back
to compare:

```sh
node scripts/mac-run.mjs -- bash scripts/mac/vitest-loop.sh 780 nav-r nav-worker        # vitest again and again for 780 s: clean / lost / failed runs
node scripts/mac-run.mjs -- BEDROCKBOT_WASM_CODE_GC=on bash scripts/mac/vitest-loop.sh 780 nav-r nav-worker
node scripts/mac-run.mjs -- 'cd bot && node scripts/worker-churn.ts --procs 400 --cycles 40 --alive 2 --guard'   # planner workers started and ended in many processes
```

The nav-worker test "the navigator walks the interim answer, splices in the final one ..." fails on its own now and
then on the test host whichever the guard: a timing test, not a lost worker. The numbers: decision 0089 "Measured".

### The live bot's CPU policy

The launchd agent (deploy/launchd) has `ProcessType` `Standard` (the performance cores, priority 31); a reload of the
launch agent applies a change (`launchctl bootout` then `bootstrap` of the plist in ~/Library/LaunchAgents). It had
`Background` before: priority 4 with background QoS, which on Apple silicon means the efficiency cores and
throttling. The same work under `taskpolicy -b` against the test runs' nice 10 on the M4: SHA-256 3.5 to 3.8 times
slower, a Map-heavy JavaScript loop (planner-like) 8 times slower (2100 against 260 ms). `--as-live` still times a
planner under `taskpolicy -b`, the old policy. The live bot's tick is read with `node scripts/mac/live.mjs report`
(its tick from `GET /metrics` every 5 s against 20 a second, its CPU from `ps`, its log's `max tick` and the nudge
lines; the 20 Hz driver skips the ticks of a stall over 250 ms, so the shortfall is time lost to stalls).
