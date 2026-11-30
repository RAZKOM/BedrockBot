# Runbook

Everything runs against a **local BDS in Docker, offline mode**, except the Realm join, which only you
run ("Realm join (you do this)"). The default game version is 1.26.60 (protocol 2225) since
2026-10-28; the test servers run BDS 1.26.65.1, which speaks the same protocol, since 2026-11-16
(docs/versions.md). With no version pinned, the bot also speaks 1.26.70 (protocol 2259) to a server that takes it
(docs/versions.md "One build, two protocols"). 1.26.51 stays runnable as the rollback (`bds-dev51`, `BOT_VERSION=1.26.51`). Commands run from the repository root unless noted.

Contents: [Quick start](#quick-start-fresh-clone-to-running-afk-bot) · [Servers](#servers) ·
[Bot](#bot) · [Tests](#tests) · [Realm join (you do this)](#realm-join-you-do-this) ·
[Operations](#operations)

## Quick start (fresh clone to running AFK bot)

Measured on 2026-10-29: the commands below took about 2 minutes on Windows 11 with warm caches, of
which BDS's first download and world creation was 110 s ("Quick-start timing" at the end of this
section); expect 5 to 10 minutes on a new machine including reading. Needs:

- **Node 24** (`.nvmrc`; `node --version` prints v24.x) and **pnpm** through corepack
  (`corepack enable` once; the repo pins pnpm 12 in `package.json`),
- **Docker Desktop** running (Linux containers),
- about 1 GB free disk (BDS download ~100 MB per server, node_modules ~400 MB),
- UDP port 19132 free on 127.0.0.1,
- a short clone path on Windows (e.g. `C:/code/BedrockBot`): pnpm's task-state files under
  `node_modules` fail beyond the 260-character path limit.

```sh
git clone <this repository> BedrockBot
cd BedrockBot
corepack enable                 # once per machine; provides the pinned pnpm
pnpm install                    # ~1 min on a fresh machine; applies patches/minecraft-data@3.119.0.patch
pnpm bds:up                     # bds-dev: BDS 1.26.65.1 on udp/19132; first run downloads BDS (~2 min)
pnpm config:init                # optional: writes %LOCALAPPDATA%\bedrockbot\config.json (~/.bedrockbot elsewhere)
pnpm bot:check                  # optional: checks Node, the install, the config; add --ping to ask the server
pnpm bot:afk -- --walk --health-port 9464
```

`--walk` turns on the movement stack (the example config has `"walk": true`); without it the bot stands still
and `!come`, `!goto` and `!get` answer that they need a task that can walk. A newcomer's own guide is
[getting-started.md](getting-started.md).

`pnpm bds:up` ends with `bds-dev: Server started (...) on udp/19132`. The bot logs
`spawned as AfkBot (runtime id 1)` within a few seconds and then a `nudge` line every 4 minutes. Check it
from a second terminal:

```sh
curl http://127.0.0.1:9464/healthz        # {"ok": true, "state": "spawned", ...}  (HTTP 200)
pnpm bds:cmd say !status                  # the bot answers in chat (visible to players; see Bot)
```

Stop with Ctrl+C (clean disconnect, exit 0). `pnpm bds:down` stops the server (the world in
`docker/data/dev` is kept).

What `pnpm config:init` writes: a commented JSON file outside the repository (it refuses a path inside
it). Edit `owners` to your gamertag so you can use chat commands; everything else has working defaults.
Values in it are overridden by command-line flags. The file never holds passwords or tokens. See
"Bot", "Configuration".

Troubleshooting: `Ping timed out` = the server is not up (`pnpm bds:up`, `pnpm bds:logs`);
`kicked: outdated_client` / exit code 3 = the bot and BDS speak different game versions (keep the
compose pin and `--version` in step, docs/versions.md); `EADDRINUSE` on the health port = pick another
`--health-port`.

### Quick-start timing

On 2026-10-29 the steps above were followed in a copy of the working tree (robocopy without
`node_modules`, `docker/data`, `.git` and the git-ignored folders, i.e. what a clone contains), with
the Docker image already pulled and the pnpm store warm. Deviations, because the real servers were
running on the same machine: the copy's `docker/compose.dev.yml` and the `dev` profile in
`scripts/bds.mjs` used container `bds-qs` on udp/19172 (19132 is bds-dev's, 19160-19167 bds-nn's), the
config file was written with `--path` to a temporary folder instead of %LOCALAPPDATA%, and its `port`
was edited to 19172 along with `owners`. A first attempt in a deeply nested temp folder failed with
`os error 3` from pnpm (`node_modules/.pnpm-task-run-state-v1/...` beyond the 260-character Windows
path limit): clone into a short path such as `C:/code/BedrockBot`.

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
| `wood` | bds-wood | udp/19150 | docker/compose.wood.yml | 1.26.65.1 | wood-* (gather-wood, Track H) |
| `soak` | bds-soak | udp/19152 | docker/compose.soak.yml (TICK_DISTANCE 10) | 1.26.65.1 | the 8 h AFK soak only (task 5.4); nothing else connects |
| `hard` | bds-hard | udp/19154 | docker/compose.hard.yml (TICK_DISTANCE 10; `BDS_HARD_DIFFICULTY`, default peaceful) | 1.26.65.1 | hard-* e2e: death/respawn, night safety (HARD_BDS_*) |
| `rl` | bds-rl | udp/19156 | docker/compose.rl.yml | 1.26.65.1 | RL bridge (Track J) |
| (no bds.mjs profile) | bds-act | udp/19158 | docker/compose.act.yml (TICK_DISTANCE 10): `docker compose -f docker/compose.act.yml up -d`, then `pnpm --filter @bedrockbot/truth-pack pack:deploy --data ../../docker/data/act --world act --restart bds-act` | 1.26.65.1 | act-* e2e: placing and using blocks, task 7.3 (ACT_BDS_*, docs/interaction.md) |
| `pve` | bds-pve | udp/19144 | docker/compose.pve.yml (TICK_DISTANCE 10; **difficulty normal**, `BDS_PVE_DIFFICULTY` overrides) | 1.26.65.1 | pve-* e2e: combat, guard, flee, follow, night (PVE_BDS_*; docs/pve.md) |
| `surv` | bds-surv | udp/19182 | docker/compose.surv.yml (TICK_DISTANCE 10; **difficulty normal**, `BDS_SURV_DIFFICULTY` overrides) | 1.26.65.1 | surv-* e2e: eating, armour, tool wear, keeper, avoidance, task 7.11 (SURV_BDS_*; docs/survival.md) |
| `core` | bds-core | udp/19180 | docker/compose.core.yml (TICK_DISTANCE 10; **difficulty normal**, `BDS_CORE_DIFFICULTY` overrides) | 1.26.65.1 | core-* e2e: process manager, runtime settings (CORE_BDS_*; docs/processes.md); also runs hard-* / pve-* as a regression check |
| `cache` | bds-cache | udp/19184 | docker/compose.cache.yml (TICK_DISTANCE 10; **generated DEFAULT world, `LEVEL_SEED` 7**, peaceful) | 1.26.65.1 | cache-* e2e: world cache and debug map, tasks 7.12 / 7.15 (CACHE_BDS_*; docs/world-cache.md). The suites set `gamerule falldamage false` and work in a random area 1 500 to 9 500 blocks out (`CACHE_AREA=x,z` pins it) |
| `farm` | bds-farm | udp/19186 | docker/compose.farm.yml (TICK_DISTANCE 10) | 1.26.65.1 | farm-*, mine-* e2e: farming and legit mining, tasks 7.13 / 7.14 (FARM_BDS_*; docs/farming.md, docs/mining.md) |
| `food` | bds-food | udp/19190 | docker/compose.food.yml (TICK_DISTANCE 10; **difficulty easy**) | 1.26.65.1 | food-* e2e: hunting, cooking, the food chore, task 7.16 (FOOD_BDS_*; docs/food.md) |
| `reg` | bds-reg | udp/19192 | docker/compose.reg.yml (peaceful) | 1.26.65.1 | world-registry e2e and the block palette dump (`node tools/bump-version/dump-palette.mjs --profile reg`), wave 8 Track AC (REG_BDS_*; docs/versions.md "Block states") |
| `gaunt` | bds-gaunt | udp/19188 | docker/compose.gaunt.yml (TICK_DISTANCE 10; **difficulty normal**, `BDS_GAUNT_DIFFICULTY` overrides) | 1.26.65.1 | gaunt-* e2e: flee v2, trip readiness, sleeping, the `!come` gauntlet; wave 7 Track W (GAUNT_BDS_*; docs/pve.md, docs/survival.md "Sleep") |
| `get` | bds-get | udp/19194 | docker/compose.get.yml (TICK_DISTANCE 10; flat, peaceful) | 1.26.65.1 | get-* e2e: `!get`, the stash step (shulker box, stash chest), wave 8 Track AD (GET_BDS_*; docs/get.md) |
| `build` | bds-build | udp/19200 | docker/compose.build.yml (TICK_DISTANCE 10; flat, peaceful; data seeded from an existing data folder) | 1.26.65.1 | build-* e2e: `!build` (fill, clear, materials, scaffolds, structure files), wave 9 Track AL (BUILD_BDS_*; docs/build.md) |
| `home` | bds-home | udp/19196 | docker/compose.home.yml (TICK_DISTANCE 10; flat, peaceful) | 1.26.65.1 | home-* e2e: chest memory, `!unload`, `!stock`, `!chests`, spare shulker boxes, wave 9 Track AG; `!bring`, wave 10 Track AS (HOME_BDS_*; docs/home.md) |
| `explore` | bds-explore | udp/19198 | docker/compose.explore.yml (TICK_DISTANCE 10; **generated DEFAULT world, `LEVEL_SEED` 7**, peaceful; data seeded from docker/data/cache without its world) | 1.26.65.1 | explore-* e2e: `!explore`, branch mining, wave 9 Track AI (EXPLORE_BDS_*; docs/explore.md). The suites set `gamerule falldamage false` and work in random areas 2 000 to 9 000 blocks out (`EXPLORE_AREA=x,z` pins it) |
| `nether` | bds-nether | udp/19202 | docker/compose.nether.yml (TICK_DISTANCE 10; **generated DEFAULT world, `LEVEL_SEED` 7**, difficulty normal; data seeded from docker/data/explore without `worlds/` and `server.properties`) | 1.26.65.1 | nether-* e2e: portal travel (`!nether`, `!overworld`), lava / magma / fire, the End's void edge, wave 10 Track AT (NETHER_BDS_*; docs/nether.md). The suites set `gamerule falldamage false`, `dofiretick false`, no mob spawning, and work in random areas 4 000 to 20 000 blocks out (`NETHER_AREA=x,z` pins the overworld one); the truth pack teleports across dimensions (truth:dimtp) |
| `bari` | bds-bari | udp/19206 | docker/compose.bari.yml (TICK_DISTANCE 10; flat, peaceful; data seeded from docker/data/move without `worlds/` and `server.properties`) | 1.26.65.1 | nav-rules e2e (BARI_BDS_*) and the nav-* regression runs of the Baritone port, wave 11 Track BB (`MOVE_BDS_PORT=19206 MOVE_BDS_CONTAINER=bds-bari`; docs/pathfinding.md "Rules") |
| `craft` | bds-craft | udp/19208 | docker/compose.craft.yml (TICK_DISTANCE 10; flat, peaceful, operator; data seeded from docker/data/dev without `worlds/` and `server.properties`) | 1.26.65.1 | craft-* e2e: `!craft` (2x2 and at a crafting table), `!compact`, the compaction step of `!unload`, wave 11 Track AW (CRAFT_BDS_*; docs/crafting.md). The suites work in random private areas from x, z = 12288 |
| `rl-N` | bds-rl-N | udp/19170+N | docker/compose.rl-n.yml (`N=1 docker compose -p bedrockbot-rl-1 -f docker/compose.rl-n.yml up -d`) | 1.26.65.1 | extra RL envs for SubprocVecEnv (rl/scripts/throughput.py); remove after use |

Per-track details: docs/world-model.md, docs/movement.md, docs/pathfinding.md, docs/digging.md, docs/wood.md (`--task gather`), docs/rl.md, docs/interaction.md (placing, doors), docs/waypoints.md (`!wp`, `!goto <name>`, `!top`), docs/farming.md and docs/mining.md (`!farm`, `!mine`), docs/pve.md, docs/survival.md (eating, armour, keeper, avoidance), docs/food.md (`!food`, `!cook`, the food chore), docs/get.md (`!get`, the stash step), docs/explore.md (`!explore`, branch mining), docs/nether.md (`!nether`, `!overworld`, dimensions, lava), docs/flight.md (`!fly`, `!land`, the Elytra glide, the flight kit), docs/crafting.md (`!craft`, `!compact`, the compaction step of `!unload`), docs/versions.md.
| `fly` | bds-fly | udp/19204 | docker/compose.fly.yml (TICK_DISTANCE 10; FLAT world, difficulty peaceful, operator; data seeded from docker/data/dig without `worlds/` and `server.properties`) | 1.26.65.1 | fly-* e2e: Elytra flight, the landings on truth-built platforms, the flight kit rules, wave 11 Track AU (FLY_BDS_*; docs/flight.md). **Fall damage stays on** (the landing damage is measured); the suites freeze the clock and work in random private areas 60 000 blocks out (`FLY_AREA=x,z` pins one) |
| `nn` | bds-nn | tcp+udp/19140, udp/19160-19167 (WebRTC), udp/7551 (discovery) | docker/compose.dev-nethernet.yml (NetherNet, TICK_DISTANCE 10) | 1.26.65.1 | `pnpm e2e:nn` |
| `dev51` | bds-dev51 | udp/19134 | docker/compose.dev51.yml (TICK_DISTANCE 10) | 1.26.51.1 | `pnpm e2e:51` (rollback to the previous version) |

Data folders are `docker/data/<profile>` (git-ignored; `nn` uses `docker/data/nn`). All are
peaceful except where noted. `bds-dev51` replaced `bds60` (the 1.26.60 trial server) on 2026-10-28; it
is not called `bds51` because tools/bump-version/run-bds.mjs uses that name on udp/19138.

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

## Bot

```sh
pnpm bot:afk                                         # = pnpm --filter bot start -- --task afk
pnpm bot:afk -- --health-port 9464 --owner YourName  # with the health endpoint and a chat owner
pnpm --filter bot start -- --task afk --home 14,-60,-9 --shelter -30,-60,28   # walks: home and night shelter
pnpm --filter bot start -- --task afk --nudge-interval 30 --duration 300
pnpm --filter bot start -- --task echo               # print chat and position
pnpm --filter bot start -- --help                    # every option and every registered task
```

Relative paths on the command line (`--log-dir`, `--record`, `--config`, ...) are relative to the
directory you ran the command in (pnpm's `INIT_CWD`), not to `bot/`.

### Options

Every option except `--target`, `--config`, `--no-config`, `--duration`, `--exit-on-chat` and the
recording flags can also be set in the config file (next section); the flag wins.

| Option | Default | Meaning |
|---|---|---|
| `--task <name>` | `echo` | `afk` (stay online), `echo` (print chat), and whatever else is registered (`gather`, `rl`; `--help` lists them) |
| `--config <file>` / `--no-config` | see Configuration | config file to read / read none |
| `--nudge-interval <s>` | 240 | AFK keepalive: look-around + one-tick sneak toggle; 0 = never |
| `--heartbeat` | off | also send an idle `player_auth_input` every tick |
| `--home <x,y,z>` | none | feet block to walk back to after each respawn and at dawn (turns on walking) |
| `--shelter <x,y,z>` | none | night shelter: walk in at dusk (time of day 12000), leave at dawn (23000) (turns on walking) |
| `--walk` | off | walking without home/shelter, so `!home set` and `!shelter set` work |
| `--guard <radius>` | off | afk task: start with guard mode on (fight hostiles within the radius of home; `on` = radius 16); config `tasks.afk.guard` (docs/pve.md) |
| `--flee-health <h>` | 8 | afk task: below this health, with a hostile near, run to the shelter (else home); config `tasks.afk.fleeHealth` |
| `--chest <x,y,z>` | none | afk task: default chest for `!gather N` (walking only); config `tasks.afk.chest` |
| `--settings <file>` | `<config dir>/settings.json` | runtime settings file (`!set` writes it; env `BEDROCKBOT_SETTINGS`); with `--no-config` and no `--settings`: in memory only; refused inside the repository (docs/processes.md) |
| `--set <key=value>` | | a runtime setting at start-up, repeatable (`--set allowBreak=on`); wins over settings.json and config `settings` |
| `--respawn-delay <s>` | 2 | press respawn this long after dying; negative = stay on the death screen |
| `--owner <name or xuid:N>` | none | allowed to run chat commands (repeatable; env `BOT_OWNERS`; config `owners`) |
| `--no-console-owner` | | refuse commands typed into the server console |
| `--health-port <port>` | off | `GET /healthz` and `GET /metrics` on 127.0.0.1 (Operations) |
| `--update-check-hours <h>` | 24 on a Realm, else 0 | in-bot update check (Operations) |
| `--log-dir <dir>` | `bot/logs` | `disconnects.jsonl` and `metrics.json` (git-ignored) |
| `--metrics-interval <s>` | 60 | how often `metrics.json` is rewritten |
| `--no-reconnect` | | exit (code 1) instead of reconnecting |
| `--version <ver>` | `auto` (env `BOT_VERSION`) | game version. `auto` (or unset): per session, the version of the protocol the server advertises; on a Realm, the version that last spawned, else 1.26.60, then the next one after a refusal (docs/versions.md "One build, two protocols"). A version pins it: `1.26.60`, `1.26.70` (the preview), `1.26.51` for the rollback server |
| `--host`, `--port` | 127.0.0.1, 19132 | the BDS to join |
| `--transport nethernet` | `raknet` | NetherNet with LAN signalling (local BDS); `--port` is then ignored |
| `--username <name>` | per task (`AfkBot`, `EchoBot`) | offline name |
| `--target realm` | `bds` | see "Realm join (you do this)"; only selectable on the command line |

Examples: `node src/index.ts --task echo --port 19134 --version 1.26.51` (bds-dev51, rollback),
`node src/index.ts --task echo --transport nethernet` (bds-nn), both run from `bot/`.

Exit codes: 0 on `!quit`, SIGINT/SIGTERM or `--duration`; 1 when the connection is lost for good
(or with `--no-reconnect`); 3 when the server and the bot speak different game versions (never
retried); 2 for bad arguments, a bad config or settings file, or a task option the task refuses
(one line, e.g. `error: guard radius must be 2..64, got 1` for `--guard 1`).

**Walking.** Without `--home`, `--shelter` or `--walk`, the AFK task sends its own inputs only for
nudges (as since Phase 1). With any of them it builds the movement stack (World, InputLoop, BotSkills,
the same as the nav e2e tests), the InputLoop sends one input per tick, and nudges go through it
(skipped while walking). Use walking where the terrain around the bot is simple; it has not run on the
Realm yet.

### Configuration

`--config <file>`, else env `BEDROCKBOT_CONFIG`, else `%LOCALAPPDATA%\bedrockbot\config.json` on
Windows (`~/.bedrockbot/config.json` elsewhere). A missing default file means "all defaults"; a missing
file named by `--config` or the env variable is an error. `--no-config` ignores the file (tests and the
soak use it). `pnpm config:init [--path <file>] [--force]` writes a commented example and refuses
paths inside the repository; `pnpm config:init --print` prints it.

Format: JSON with `//` and `/* */` comments, validated with zod (bot/src/config/config.ts; unknown
keys are errors, messages name the field). Relative paths in the file are relative to the file.

```jsonc
{
  "task": "afk",
  "host": "127.0.0.1", "port": 19132, "transport": "raknet",
  "realm": { "realmName": "Your Realm", "accountName": "bot", "record": true },  // used only with --target realm
  "owners": ["YourGamertag"],
  "nudgeInterval": 240, "home": [14, -60, -9], "shelter": [-30, -60, 28],
  "healthPort": 9464, "metricsInterval": 60, "updateCheckHours": 24,
  "tasks": { "gather": { } },  // free-form per-task options, read by that task
  "settings": { "allowBreak": false, "guardRadius": 16 },  // runtime settings at start-up (!set lists the keys; docs/processes.md)
  "nl": { "provider": "ollama", "url": "http://127.0.0.1:11434", "model": "qwen2.5:7b", "timeoutMs": 60000 }  // !do (docs/natural-language.md); default provider "none"; or { "provider": "anthropic" } with the key in env ANTHROPIC_API_KEY or anthropic-api.key next to the config
}
```

Precedence: command-line flag > config file > built-in default. Safety rules:

- `"target": "realm"` is refused in the file. Joining the Realm always takes `--target realm` on the
  command line (`pnpm bot:realm`), so neither a forgotten config nor a test run can go online.
- The Realm block holds names only (Realm name, the token-cache label, the token folder). Tokens stay
  in `realm.profilesFolder` (default `%LOCALAPPDATA%\bedrockbot\profiles`), which is refused when it
  resolves inside the repository, from the file or from the flag.
- The bot warns when it reads a config file with a Realm block from inside the repository.

### Chat commands

Typed in chat by an owner, or from the server console (`say !status`, `tell AfkBot !pos`).
Replies are player chat from the bot. Tier (Track AM, docs/ux.md): `front` commands are what `!help`
shows, `more` ones are in `!help all` / `!commands`; `!help <command>` gives the syntax, an example and
what the bot also does on its own.

| Command | Tier | Reply |
|---|---|---|
| `!status` | front | `status: up 1h02m, session 12m03s, reconnects 0, kicks 0, pos 0.50 -60.00 0.50, version 1.26.60, tick 14460, task afk, nudges 15, corrections 0, deaths 0` |
| `!pos` | more | `pos 0.50 -60.00 0.50` (feet) |
| `!health` | more | `health: health 20, food 20, deaths 1, last death.attack.generic, alive, healthy` |
| `!home [show]` / `!home set [x y z]` / `!home clear` | front | the home point (`set` without coordinates = where the bot stands); needs walking |
| `!shelter [show]` / `!shelter set [x y z]` / `!shelter clear` | more | the night shelter and its state (`day`, `going`, `sheltered`, `unreachable`, `gave_up`, `returning`); needs walking |
| `!quit` | more | `bye (quit by console)`, then a clean disconnect and exit 0 |
| `!help` | front | `front door: go: !follow (follow a player; default you), !come (...) \| work: !get (...) \| ...` (at most 4 messages, the last `more: !mode careful\|normal\|bold, !help settings, !help all, !help <command>`) |
| `!help all` / `!commands` | front / more | `all commands (35): go: follow come wp goto top; work: get gather farm mine food cook breed; ...` (every command by group, at most 4 messages) |
| `!help <command>` | front | `!cook: cook the raw food carried in ... [work, more]`, `example: !cook`, `also on its own: after every hunt ...`; `no command !x; !help all lists every command` |
| `!help settings` | front | `settings: mode normal (!mode careful\|normal\|bold); safety: fleeHealth 8, guardRadius 16, ...` (the settings by group with their values) |
| `!mode careful \| normal \| bold \| status` | more | `mode careful: fleeHealth 12, guardRadius 8, avoidMobRadius 8, avoidSpawnerRadius 16, allowBreak off, allowPlace off (was normal)`; `!mode status`: `mode careful (...)` or `mode custom (careful but fleeHealth 9 instead of 12) (...)` (docs/ux.md "Modes") |
| `!panel` | more | `panel: http://192.168.1.20:9464/ http://127.0.0.1:9464/ (token required: config panel.token)` or `panel: http://127.0.0.1:9464/ (this machine only; ...)` or `panel is off: set healthPort (or panel.port) ...`: the control panel URLs, never the token (Track AE, docs/panel.md) |
| `!follow [name]` | front | `following Steve`: follows the player (default: the sender; the console must name one) until `!stop`; needs walking |
| `!come [name] [now]` | front | `coming to Steve`, then `here (Steve)`: one walk to within 2 blocks of the player (also beyond the entity range, through the locator bar). Food or health below 14 and more than 16 blocks: `coming to Steve (eating first)`; at night without a chestplate refused unless `now` (docs/pve.md "Trip readiness"; `!follow` and `!kill` likewise) |
| `!sleep [on \| off \| status]` | more | `going to bed at x y z`, `sleeping (bed x y z)`, `good morning (slept 5 s)`: to bed now (night only; a bed within 8 of the shelter, home or the bot, or the `bed` waypoint); the bot also sleeps by itself at night (`!sleep off`); docs/survival.md "Sleep" |
| `!stop` | front | `stopped (was following Steve); guarding r=16`: stops every command (goto, follow, come, kill, gather) and what it pre-empted, plus a pending home return; guard and night keep running |
| `!pause` / `!resume` | more | `paused: walking to 10 -60 3 (!resume to continue)` / `resumed: walking to 10 -60 3`: hold the owner's commands where they are (guard, flee, night keep running), then continue |
| `!set` / `!set <key>` / `!set <key> <value\|default>` | more | runtime settings (allowBreak, allowPlace, closeDoors, sprint, guardRadius, fleeHealth, nudgeInterval, followDistance, ...): list, show one with bounds and description, change it live and save it to settings.json (`guardRadius = 8 (was 16)`); docs/processes.md. `plannerThreads` 1 (default) plans paths in a worker thread with 500 000-node / 2 s budgets, `!set plannerThreads 0` plans on the main thread as before (docs/pathfinding.md "Compute") |
| `!gather <n> [x y z]` / `!gather stop` / `!gather` | more | on the afk task with walking: gather n logs into the chest (else `--chest`, else keep them) as a command; a guard fight pauses and resumes it |
| `!guard [status]` / `on` / `off` / `<radius>` | front | `guard on, radius 16`: fight hostiles within the radius of home (of the bot without a home), pick up the drops, walk back home |
| `!kill <type> [n]` | more | `killing 3 zombie`, then `kill zombie: 3/3 done`: up to n mobs of that type within 32 blocks, nearest first. `!kill player` or any player's name: `refused: I never attack players (PvE only)` |
| `!goto <waypoint>` / `!goto x y z` `[now]` | more | `walking to base (10 -60 20)`, then `arrived at base (10 -60 20)` or `goto: unreachable` (Track BI: with the reason when a long fall was the only way: `goto: unreachable (the way down is a 12-block drop (8 HP), refused: it would leave 4 HP, the margin is 8)`; docs/pathfinding.md "Long falls"): a waypoint name first, else a feet block; needs walking (docs/waypoints.md). A trailing `now` (`walking to base (10 -60 20) now`) marks the walk urgent like `!come now`: the night process yields to it (Track AK) |
| `!wp [list]` / `!wp set <name> [x y z]` / `!wp del <name>` / `!wp <name>` | more | `waypoints (3): base 10 -60 20, death* 3 -60 -5, spawn* 0 ? 0`: this server's waypoints (`*` = automatic: `death`, `home`, `spawn`; `?` = no height known); `set` without coordinates = the bot's feet; `!wp set home` / `del home` also set / clear the home point |
| `!top` | more | `going up to the surface`, then `on the surface at 3.5 -59.0 7.5` or `top: unreachable`: out of a cave or a pit (the `surface` goal; pillars up with throwaway blocks such as cobblestone); needs walking |
| `!eat` | more | `ate bread: food 12 -> 17`: eat the best food now (`eat: no food`, `eat: not hungry (food 20)`) |
| `!equip` | more | `equip: wearing chest iron_chestplate`: the best armour from the inventory (`equip: nothing better (...)`) |
| `!inv` | more | `inv 12/36, held 0 iron_sword x1; armour head iron_helmet, ...; food 18 (best bread); throwaway 64 in hotbar; tools ...; items ...` |
| `!drop <item> [n]` / `!drop all` / `!drop items` | more | `dropped 10 stone`: n (default all) of an item; `all` empties the 36 inventory slots and sheds the worn armour and the offhand (`; worn: dropped iron_helmet, ...`); `items` drops everything except food, armour, elytra, tools and weapons (anything with durability), totems, shulker boxes and ender chests, replying `dropped 120 items of 7 kinds`. The bot also eats, wears armour and drops junk by itself (docs/survival.md) |
| `!farm [radius]` / `!farm stop` / `!farm status` | more | `farming r=8 around 10 -60 3`: harvest mature crops, replant, bone meal, deposit into the nearest chest, re-check every minute until `!farm stop` or `!stop`; a user process (guard / flee / night pre-empt it, `!pause` holds it, `!status` lists it; Track Z) (docs/farming.md); needs walking |
| `!mine <block> [n]` / `!mine stop` / `!mine status` | more | `mining 8 coal_ore/deepslate_coal_ore`, then `mine coal_ore: 8/8 done` (or `no seen coal_ore left`): any ore the bot knows (loaded chunks and the world cache), tunnelling to it; with `!set mineSeenOnly on` only ore it has seen a face of (remembered across restarts); never next to lava or water; an unreachable ore is skipped after one plan; a user process like `!farm` (Track Z) (docs/mining.md); needs walking |
| `!do <text>` / `<botname>, <text>` / `@<botname> <text>` | front | `plan: goto home, then guard on (!yes to run, !no to drop)`: plain words to a plan of the commands above, made by a model (`nl` config block: the Claude API or a local Ollama, off by default; docs/natural-language.md). Unclear requests get a question (`I know no waypoint "castle" (known: home, spawn). Which one, or which x y z?`); `natural language is off (...)` without a provider |
| `!yes` / `!no` | more | run the waiting plan (within 60 s; steps one by one, each after the previous finished; `plan done (2 steps)`) / `plan dropped` (also drops the rest of a running plan). `!set nlConfirm off` runs plans without asking |
| `!food [n]` / `!food status` | more | `gathering 6 food items (cow 4+1 baby within 48; wild animals, pens left alone)`, then `food: 6/6 items from 2 cow; cooked 6 cooked_beef`: hunt cows, pigs, sheep, chickens, rabbits, mooshrooms within 48 blocks (adults only, never below `foodLeave` of a kind), pick up the drops, cook at the furnace near home when fuel is carried; a command (`!stop` ends it). With `autoFood` on the bot does this by itself by day when it carries fewer than `foodMin` hunger points (docs/food.md) |
| `!food [n] pen` / `!food herds` (Track AF) | more | nothing left within 48 blocks: the hunt walks to the nearest remembered herd within 200 blocks (`food: 4/4 items from 2 cow (1 walk to remembered herds)`); animals inside a fenced pen are taken only with `pen` or in the `chorePen` pen, never below 2 adults of a kind; `!food herds` lists the remembered herds (`food: 2 herd(s) remembered: 120 -60 4 (118 blocks, 3 min ago): cow 4 \| ...`) (docs/food.md "Herd memory", "Pens") |
| `!breed [type] [n]` (Track AF) | more | `breeding 1 cow pair`, then `breed: fed 1/1 cow pair, 1 baby so far`: feed n pairs (default 1, up to 8) of adults within 16 blocks with their food (cow / sheep / mooshroom wheat, pig carrot / potato / beetroot, chicken seeds, rabbit dandelion / carrot), walk out of the pen closing the gate, wait up to 10 s for the babies; `breed: no wheat for the cows (2 per pair)`, `breed: no two cows ready within 16 blocks (...)`. `!set autoBreed on` + `!set chorePen x y z`: a chore breeds that pen every 10 minutes while a kind has fewer than 8 adults (docs/food.md "Breeding") |
| `!get <item> [n]` / `!get stop` / `!get status` | front | `getting 16 oak_log: gathering wood` (then the replies of the command it runs): one front door for gather / mine / food / farm, the item decides (`wood`, `oak_log`, `coal`, `iron`, `diamonds`, `stone`, `dirt`, `sand`, `flint`, `beef`, `string`, `wheat`, ...; defaults 16 logs, 8 ore or blocks, 6 food, one round of a field); `get: I do not know how to get bread; I can get: ...` otherwise. When the inventory fills during mining, gathering or hunting the bot empties it into `stashChest`, the job's chest, or a carried shulker box (`stashShulker`), then drops junk; still full: the job ends `inventory full` (docs/get.md); needs walking |
| `!build fill\|clear\|replace\|wall\|floor\|pillar\|file ... [fetch]` / `!build materials [...]` / `!build files` / `!build status` / `!build stop` / `!build resume` | front | `building fill 5x3x5 cobblestone: 75 to place`, then `build fill 5x3x5 cobblestone: done, 75 / 75 placed, 0 skipped in 56 s (80 blocks/min)`: builds from the inventory as a user process (bottom layer first, far side first, never standing in a cell it fills later; temporary scaffold blocks for cells it cannot reach or click, removed again; `buildScaffold`); the throwaway reserve is never built with; missing blocks: `build: ...; need 40 more cobblestone (add fetch to get, craft and smelt them first)` and the bill (Track B2: what it has, makes and gets; `fetch` runs `!bring`, `!get`, `!craft`, `!furnace`, `!smelt` for it); structure files (`.mcstructure`, JSON layers, Java `.schem`, `.schematic`, `.litematic`, `.nbt`; `!build files` lists them; a Java block with no Bedrock block refuses the file unless `skip unknown`) from `builds/` next to the config file (docs/build.md); Track B3: up to 262 144 blocks in sections with fetch rounds, scaffold columns up to `buildColumnMax` (6), progress kept in `<config dir>/build/` (`!build resume`; a build running at a restart goes on by itself, `buildResume`); needs walking |
| `!fly <x y z> \| <waypoint> \| <player> \| home \| stop \| status \| box [<slot>]` / `!land` (Track AU) | front | `flying to home (420 blocks, about 23 s; elytra 410/432, 23 rockets (16 in the hotbar), box 64)`, then `landed at 120.4 45 -30.2, 0.8 from the aim (home); 4 rockets, 1 go-around, 19 s`: puts the elytra on in place of the chestplate (back afterwards), takes off from flat ground, climbs with rockets to a cruise height clear of every known column under the line, glides in and lands on the target block with a flare (the touchdown under 0.35 blocks per tick), goes around when an approach misses (at most `flyGoArounds`); `!fly stop` / `!land` land now on the nearest safe ground; `!fly box <slot>` names the fireworks box; `!fly status` the kit (Track F23: and the rockets a `flyMin` and a 1000-block flight want); Track BF: a goal it cannot land on (a block in a room, under an overhang) is landed near on a cell with a confirmed walking path and walked to (`walked to X`), never in water (docs/flight.md "Landing v3"). `!come` / `!goto` fly by themselves over `flyMin` blocks when `autoFly` is on and the kit is ready (`flying (420 blocks; walking would be ~1 min)`); Track F23: the rockets at hand need only cover the way (twice the model's estimate), and a trip that walks says why (`walking to home (612 blocks), not flying: no elytra ...`). The flight kit (elytra, rockets, the fireworks box) is never dropped, stashed or unloaded; `!drop flightkit` drops it (docs/flight.md); needs walking |
| `!craft <item> [n]` / `!compact [kind]` (Track AW) | more | `crafting 4 iron_block (36 iron_ingot, crafting table)`, then `crafted 4 iron_block (36 iron_ingot used) in 0.7 s; crafting table placed and picked up`: the inventory's 2x2 grid, or a crafting table within reach, else the carried one placed next to the feet and dug again (with planks one is crafted first); fewer possible: `crafting 1 iron_block (9 iron_ingot, crafting table; 891 iron_ingot short for 100)`; refusals `craft: no diamond for diamond_block (need 9, have 0)`, `craft: no recipe for elytra I can use (...)`. `!compact`: `compacting 45 raw_iron -> 5 raw_iron_block`, then `compacted 45 raw_iron into 5 raw_iron_block` (raw metals, ingots, gems, coal, redstone, lapis, 9 -> 1). `!unload` compacts a kind first when its chest cannot take the load (`compacted 27 raw_iron into 3 raw_iron_block` before `unloaded: ...`; `compactOnUnload`). Never consumed: tools, armour, food, totems, shulker boxes, the flight kit, `craftReserve` counts. User processes (`!stop`); needs walking (docs/crafting.md) |
| `!nether` / `!overworld` / `!portal [status]` (Track AT) | more | `going to the nether (portal 9235 151 15856)`, then `in the nether at the portal 1154 118 1982 (left through 9235 151 15856), 4.1 s in the portal`: through the overworld's `portal` waypoint, else the nearest portal block within `portalRadius` (64): walks in front of it, steps in, waits for the server (about 4 s), records both ends as the `portal` / `nether_portal` waypoints and steps out. `!overworld` goes back through `nether_portal`. No portal known: `nether: no nether portal known in the overworld: ...` (this bot does not build portals). `!portal` shows the dimension, both waypoints and the last change. Outside the overworld: no night shelter or sleeping, home is not walked to, `!top` refuses in the Nether, lava is kept 2 blocks off, fire is escaped (docs/nether.md); needs walking |
| `!explore [radius] [now]` / `!explore stop` / `!explore status` | front | `exploring r=128 around home (10 64 3)`, then `explore r=128: 14 cells visited (2 over water), 312 new chunks cached; remembered there: 2140 ores, 9 forests, 2 herds, 0 containers; 3 min 5 s`: walks the 16-block cells within the radius (default `exploreRadius` 128, 16..1024) of home, else of where it stands, nearest first, wherever the view would show columns the world cache does not know yet; skips cells over water or lava; eats first when food or health is below 14; at night without a chestplate only with `now`; a user process (`!pause`, `!stop`, guard / flee / night pre-empt and resume it); needs walking and the world cache (docs/explore.md). Wave 9 Track AI also made `!mine <ore> n` branch-mine when it knows no such ore: `branch mining iron_ore: none known, digging down to y 16 (...)`, a staircase to the ore's best Y (`mineBranchY`), a tunnel with 16-block branches every 3 blocks, then back to the surface and home (docs/mining.md "Branch mining") |
| `!unload [all]` / `!stock [item]` / `!chests [scan \| unreachable \| clear \| label x y z <text>\|none]` (Track AG, AN) | front (unload) / more | `unloading 8 stacks into 5 known containers`, then `unloaded: 128 coal -> chest 3 -60 -2, 176 cobblestone -> double chest -3 -60 -1, 32 dirt -> barrel 0 -60 -4; kept 16 cobblestone, 1 iron_pickaxe, 5 bread`: each stack goes to a chest that holds the item, else one labelled for it (`!chests label x y z ores`), else the emptiest unlabelled one; food, tools, armour, 16 throwaway blocks and one empty shulker box stay (Track BJ: of harvested crops only `foodReserve` (64) food in all and `seedReserve` (32) of each seed kind); chests full: an empty shulker box from the box chest is filled and stored there. `!stock coal` (`coal: 20 in chest 3 -60 -2`) and `!chests` answer from memory; `!chests scan` reads every container within `homeChestRadius` of home not read in the last 10 minutes; Track AN: only those within `homeChestWalk` (32) path blocks (probe plans first, `0` = radius only), at most 64 per scan (`chests: 181 within 16 blocks, 140 reachable within 32 path blocks, read 64 (76 pending), 41 unreachable, in 95 s`), the unreachable ones remembered for an hour and listed by `!chests unreachable`; `!chests clear` forgets everything. With `autoUnload` on (default) the bot unloads by itself when idle at home with more than 8 stacks (docs/home.md); Track AV: a full chest is boxed (`boxed 27 stacks of cobblestone from chest 98 64 -49 into a shulker (box from chest 100 64 -47)`), `bot_loot` boxes (`keepBoxName`) are emptied and kept (`kept 2 bot_loot boxes`), `!boxes` lists spares and named boxes; needs walking |
| `!bring <item> [n] [to <player>\|home]` / `!bring stop \| status` (Track AS) | front | `bringing 64 torches to Steve (from 2 chests)`, then `brought 64 torches (from 2 chests)`: takes stored items out of the chests at home by the chest memory (carried items count first; nearest chest first; Track BJ: half a shulker box or more of the item comes as whole boxes, less is taken out of a box next to the chest and the box goes back, the reply says which; `only 8 known: 12 short`) and walks to the player (come's walk, within 2 blocks); `home`, the console or a player who is not online: carried home. `!get` never takes from chests; with enough in stock its reply names `!bring` (`getSuggestsBring`). A user process; needs walking (docs/home.md "Bring") |
| `!cook` | more | `cooking 4 beef`, then `cooked 4 cooked_beef in the furnace at 7 -60 3 (41 s, fuel 1 coal); food carried 32 points`: furnace or smoker within 16 blocks of home (`cook: no furnace or smoker within 16 blocks of home`, `cook: no fuel (...)`) |

`!status` names the active behaviour with walking: `behaviour idle`, `guarding r=16`, `following Steve`,
`fighting zombie`, `fleeing`, `walking to 10 -60 3`, `returning home`, `going to the shelter`,
`sheltered`, `gathering 3/8 logs`, `paused (...)`; with walking a second line shows the process stack
with ETAs: `processes: [active] walking to 10 -60 3, 31 blocks left, eta 6 s; [paused] gather 3/8 logs
(paused, 1 trees)`. PvE details: docs/pve.md; processes, priorities and settings: docs/processes.md. The afk task adds `blacklist <n>` (goals / logs / action cells the
navigator skips for now, docs/pathfinding.md "Blacklist") and `waypoints <n>` (docs/waypoints.md).

Everyone else is ignored (logged as "not an owner"). Truth-pack lines (`@truth ...`), json/system
messages and the bot's own echo are never parsed as commands.

#### Chat style: colour, multi-line help, /tellraw (decision 0050, docs/chat-style.md)

Off by default. Turn it on in game, in this order, after each step looks right in your client:

1. `!colors`: a specimen of the colours and the headed layout, plus which route replies take. If you see
   `§` characters or run-together lines instead of colours, stop here: your client does not draw them.
2. `!set chatColor on` (coloured replies), `!set chatLines on` (`!help` / `!set` as a few headed blocks).
3. `!set chatVia me` (replies as `/me`: `* Bot text`, works without operator rights), `say` (`[Bot] text`, operator) or
   `tellraw` (no name in front, operator). The first reply after the switch (or after a restart with a route on) is the
   test: if the server refuses the command, the same text goes out as chat and the bot says in chat that it was refused
   and why (`chatVia tellraw: refused by the server (commands.generic.permission.selector), so replies stay in chat ...`).
   Make the bot an operator and type `!colors`: that tries the route at once (otherwise it retries by itself after a
   minute, quietly). Making the Realm bot an operator is your decision; nothing depends on it. Try them and keep the one
   whose look you like; whether one avoids the `####` masking of digits is open.

On the Mac the settings live in `~/.bedrockbot/settings.json` and apply to the next reply (no restart). A
server limit worth knowing: a chat message over about 510 BYTES is dropped silently and a command of 511 bytes
or more disconnects the bot (a colour code is 2 bytes); the bot keeps every message to 480 bytes (docs/chat-style.md "Limits").

### Death, respawn and home (task 5.1)

Every task can use the shared `RespawnController` (bot/src/tasks/respawn.ts; `ctx.respawn()` in a
TaskDefinition). It counts deaths (metrics `deaths` and `deaths.<cause>`), keeps the cause from
`death_info` (or `health_zero` when only health 0 was seen), presses respawn after `--respawn-delay`
and runs after-respawn hooks. The AFK task's hook walks back to `--home` (skipped while the night
shelter is wanted). Measured on bds-hard (`hard-respawn` e2e): respawn about 1.5 s after
`truth:kill`, back home 8 to 24 blocks away within 4 to 7 s.

### Night safety (task 5.2)

`WorldClock` (bot/src/tasks/night.ts) follows the world time; `NightSafety` walks to the shelter
when the time of day is in [12000, 23000) and the bot is more than 1 block (horizontally) from the
shelter block's centre, and back home at 23000. An unreachable shelter is logged
(`night: shelter unreachable (...); staying put, retry in 60 s`): the bot stays where the attempt
ended, retries after 60 s, at most 3 times per night, then gives up until the next dusk
(`night.unreachable` in the metrics). Measured on bds-hard (`hard-night` e2e): inside a hut 12.8 blocks
away 3.5 s after `truth:time night`; a sealed hut failed after 5.5 s (`unreachable`), with no second
attempt and no movement in the following 20 s. **On easy with zombies around**, the bot reached the
shelter in 4.4 s but the zombies followed it through the open doorway and killed it there: an open
shelter is not safe. Use a shelter the mobs cannot enter (the bot cannot open doors or place blocks
yet).

### Files

- `bot/logs/disconnects.jsonl`: one line per session end: `ts`, `username`, `server`,
  `gameVersion`, `reason`, `kind` (`kick`, `closed`, `error`, `ping`, `timeout`, `version`,
  `client`), `kick` (`{reason, message}` from the server's disconnect packet), `willReconnect`,
  `retryInMs`, `spawnedMs`.
- `bot/logs/metrics.json`: rewritten every `--metrics-interval` and on exit (Operations).
- `<config dir>/waypoints/<server id>.json` (afk task): the waypoints of one server, e.g.
  `%LOCALAPPDATA%\bedrockbot\waypoints\127.0.0.1_19132.json` or `realm-<name>.json`; in memory
  only with `--no-config` (docs/waypoints.md).

### Behaviour measured on BDS

1.26.51.1 (2026-10-28) unless noted; everything also held on 1.26.60.6.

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
  `BDS_IDLE_CONTROL_STRICT=1`. The real Realm kick must be measured in task 1.7 (fact 8b).
  The AFK task sends one standing "settle" input after each spawn, as a real client would, and
  keeps nudging regardless.
- **Mobs**: on `easy` a standing AFK bot was killed at night on the flat world; bds-dev defaults to
  `DIFFICULTY=peaceful` (`BDS_DIFFICULTY` overrides). On the Realm, expect deaths: the bot presses
  respawn automatically.
- **Death and respawn (1.26.60.6, 2026-10-29)**: on death the server sends `death_info`
  (`cause: death.attack.generic`, `messages: [name]` for `kill`), `respawn` state 0 twice (at the death
  spot, then at y 32767) and `update_attributes` health 0. The handshake that works: client `respawn`
  state 2 → server `respawn` state 1 (spawn point, random within `spawnRadius` 10 of the world spawn) →
  client `respawn` state 2 and then `player_action respawn`. Sending `player_action respawn` together
  with the first state 2 (what the AFK task did before 2026-10-29) leaves the player dead on the server:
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
- NetherNet (bds-nn) and BDS 1.26.60.6: results, timings and quirks are in docs/versions.md. In
  short: everything above holds on both; NetherNet spawns about 1 s later; BDS needs one WebRTC UDP
  port per concurrent NetherNet client (`SERVER_UDP_PORTS` range), or a second client fails with
  `connecterror:9` and blocks all later joins until a restart.

## Tests

```sh
pnpm -r test                                   # unit tests (bot + truth pack); the same as pnpm test, and what CI runs (testing.md)
pnpm test:perf                                 # the perf project: wall-clock bounds, an idle machine only (testing.md)
pnpm lint
BDS_E2E=1 pnpm --filter bot test:e2e           # every e2e suite (each against its own server, see Servers)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e keepalive reconnect chat echo   # Phase 1 suites on bds-dev
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e hard                          # task 5.1/5.2 suites on bds-hard
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e act                           # task 7.3 suites on bds-act (ACT_BDS_HOST/PORT/CONTAINER, ACT_VERBOSE=1)
BDS_E2E=1 HARD_EASY=1 pnpm --filter bot exec vitest run --project e2e hard-night        # + the easy/zombie run
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e nav-                          # every nav suite on bds-move (v1 + v2, ~7 min; docs/pathfinding.md "Tests")
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e nav-goals nav-waypoints       # task 7.10: goal types, blacklist, waypoints / !top through the CLI (~2 min)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e nav-swim nav-ladder nav-parkour  # Track AJ, task 7.7: swimming, ladders / vines, parkour 20x per gap, edge sneaking (~10 min; PARKOUR_RUNS, BRIDGE_RUNS, NAV_TRACE=1)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e nav-rules                      # Track BB: the shared movement rules on bds-bari (magma, berry bushes, ice over lava, gravel over a dig, soul sand, slabs and stairs; BARI_BDS_*, ~3 min)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e pve                           # tasks 7.4-7.6 on bds-pve (normal; ~9 min with the night run)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e cache-                        # tasks 7.12 / 7.15 on bds-cache (world cache, debug map; ~5 min)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e farm- mine-                   # tasks 7.13 / 7.14 on bds-farm (FARM_BDS_HOST/PORT/CONTAINER, FARM_VERBOSE=1; docs/farming.md, docs/mining.md)
BDS_E2E=1 BDS_PVE_NIGHT=1 pnpm --filter bot exec vitest run --project e2e pve           # with the 5-minute night run (opt-in: flaky under load until 7.11 adds armour and food)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e surv-                         # task 7.11 on bds-surv (normal; ~2 min; docs/survival.md "Tests")
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e core --silent=false           # tasks 7.8/7.9 on bds-core: process manager, settings (~2 min; docs/processes.md)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e nl-core --silent=false        # task 7.18 on bds-core: !do / !yes / !no with a fake model (~25 s; docs/natural-language.md)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e panel-core --silent=false     # wave 8 Track AE on bds-core: the LAN control panel on a CLI bot (token, /api/state, /api/cmd, !panel; PANEL_E2E_PORT, default a random port in 9640..9649; docs/panel.md)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e ux-core --silent=false        # wave 9 Track AM on bds-core: !help formats, !mode, the welcome whisper, !do answers (docs/ux.md)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e world-registry --silent=false # wave 8 Track AC on bds-reg: 1.26.60 block states vs truth (~40 s; REG_BDS_HOST/PORT/CONTAINER; docs/versions.md)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e gaunt- --silent=false         # wave 7 Track W on bds-gaunt: flee v2, readiness, sleep, the gauntlet (GAUNT_BDS_*, GAUNT_RUNS=5, GAUNT_VERBOSE=1; docs/pve.md "Tests")
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e food- --silent=false        # task 7.16 + Track AF (herds, pens, breeding) on bds-food (easy; ~5 min; FOOD_BDS_HOST/PORT/CONTAINER, FOOD_VERBOSE=1; docs/food.md)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e food- --silent=false        # task 7.16 on bds-food (easy; ~2 min; FOOD_BDS_HOST/PORT/CONTAINER, FOOD_VERBOSE=1; docs/food.md)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e get- --silent=false         # wave 8 Track AD on bds-get: !get, the stash step (~2.5 min; GET_BDS_HOST/PORT/CONTAINER, GET_VERBOSE=1; docs/get.md)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e build- --silent=false       # wave 9 Track AL on bds-build: !build fill / clear / materials, scaffolds, .mcstructure + JSON files (~5 min; BUILD_BDS_HOST/PORT/CONTAINER, BUILD_VERBOSE=1; docs/build.md)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e home- --silent=false        # wave 9 Track AG on bds-home: chest memory, !unload, spare shulker boxes (~1.2 min; HOME_BDS_HOST/PORT/CONTAINER, HOME_VERBOSE=1; docs/home.md)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e home-bring --silent=false   # wave 10 Track AS on bds-home: !bring to a second connection 30 blocks away, the box, the shortfall, the !get hint (~90 s)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e home-boxing --silent=false   # wave 11 Track AV on bds-home: boxing a full chest, bot_loot boxes, !drop all, the stash step's named box and re-pack (~140 s)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e pve-combat pve-crowd pve-creeper --silent=false # wave 9 Track AH on bds-pve: re-targeting, crowd rule, shield (~25 min; PVE_RETARGET_RUNS, PVE_CROWD_RUNS, PVE_SHIELD_RUNS; docs/pve.md "Tests")
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e explore- --silent=false     # wave 9 Track AI on bds-explore: !explore, branch mining (~8 min; EXPLORE_BDS_HOST/PORT/CONTAINER, EXPLORE_AREA, EXPLORE_VERBOSE=1; docs/explore.md)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e nether- --silent=false      # wave 10 Track AT on bds-nether: portals, lava / magma / fire, the End (~1.5 min; NETHER_BDS_HOST/PORT/CONTAINER, NETHER_AREA, NETHER_VERBOSE=1; docs/nether.md)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e fly- --silent=false         # wave 11 Track AU on bds-fly: the glide, 5 platform landings and the other approaches (~8 min), the flight kit rules (~5 min) (FLY_BDS_HOST/PORT/CONTAINER, FLY_AREA, FLY_VERBOSE=1; docs/flight.md)
BDS_E2E=1 FLY_ENV=all pnpm --filter bot exec vitest run --project e2e fly-envelope --silent=false # flight v2 Track F0 on bds-fly: the flight envelope measured tick by tick (~90 min; FLY_ENV=smoke, the default, ~1 min; FLY_ENV=snap,burn,... picks cases; FLY_ENV_N, FLY_ENV_OUT; docs/flight-envelope.md)
BDS_E2E=1 FLY_ROCKETS=crafted FLY_KIT_BURN=1 pnpm --filter bot exec vitest run --project e2e fly-open --silent=false # flight v2 Track F10 on bds-fly: the open-air flight measured (the first top against the cruise height, the rockets, the ticks) over flat ground and a hill, 3 runs a case (~10 min); FLY_ROCKETS=crafted: a player's rockets, FLY_KIT_BURN=1: flyKitBurn on (both for every fly- suite), FLY_OPEN_RUNS, FLY_OPEN_ONLY, FLY_OPEN_OUT=<file>; docs/flight.md "The open-air flight on the burn of the rockets at hand"
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e fly-yard --silent=false     # flight v2 Track F11 on bds-fly: landings on a yard between roofs and fence lines, come to from 70 over it: the search's landing by a goal under a roof, an exact cell, 5 runs a case (~12 min); FLY_YARD_OLD=1: the descent as it was before the track (measured, nothing asserted), FLY_YARD_RUNS, FLY_YARD_ONLY=goal,exact,mid, FLY_YARD_OUT=<file>, FLY_YARD_NOTES=<file>; docs/flight.md "The flight comes down where it planned to"
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e craft- --silent=false       # wave 11 Track AW on bds-craft: !craft in the 2x2 grid and at a placed table, !compact, the compaction step of !unload (~1.5 min; CRAFT_BDS_HOST/PORT/CONTAINER, CRAFT_VERBOSE=1; docs/crafting.md)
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
`SURV_BDS_PORT`, `SURV_BDS_CONTAINER` (default 127.0.0.1, 19182, bds-surv) and `SURV_VERBOSE=1`. The core-* suites read `CORE_BDS_HOST`,
`CORE_BDS_PORT`, `CORE_BDS_CONTAINER` (default 127.0.0.1, 19180, bds-core) and `CORE_VERBOSE=1`; the
hard-* and pve-* suites run there too with `HARD_BDS_PORT=19180 HARD_BDS_CONTAINER=bds-core` /
`PVE_BDS_PORT=19180 PVE_BDS_CONTAINER=bds-core` (they set the difficulty they need). The profile containers need the truth pack (`node scripts/bds.mjs --profile <name> pack`). Fixtures:
`cd bot && pnpm record:fixture` and `BDS_E2E=1 WORLD_RECORD=1 pnpm exec vitest run --project e2e test/e2e/world-record.test.ts`
(1.26.60 on bds-dev / bds-world); for the old version
`node scripts/record-fixture.ts --version 1.26.51 --port 19134 --bds 1.26.51.1` and
`WORLD_RECORD=1 node scripts/e2e-profile.ts dev51 test/e2e/world-record.test.ts`.

The keepalive soak recreates bds-dev with `PLAYER_IDLE_TIMEOUT=1`, runs the AFK CLI with a 30 s nudge
for 3 minutes (no kick, no correction), runs it again with nudges off (a kick, if any, must be
`kicked_for_idle`; see "Behaviour measured on BDS"), then restores `PLAYER_IDLE_TIMEOUT=0`. If it is
interrupted, run `pnpm bds:up` to restore the default. The reconnect e2e restarts bds-dev, so do not
run it while someone else uses bds-dev.

Unit tests of the hardening code: `config`, `health`, `update` (on JSON captured from the live
sources, `bot/test/unit/fixtures/update/`), `tasks-respawn`, `tasks-night`, `tasks-registry`,
`afk`, `versionGate` (a fake server advertising another protocol, and `outdated_client`).

### Tests on the Mac (Track I1)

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
node scripts/mac-run.mjs status                # slots, load, the live bot's test series, the containers, the last runs
```

The exit code is the command's; the output streams back as it comes (stderr stays stderr). Ctrl+C (or a dropped
connection) ends the command and everything it started on the test host. Judge gates by that exit code, as here.

**What a run does.**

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
   changed (`--install` forces it), with its own pnpm store (`~/bbtest.noindex/store`). raknet-native has no
   prebuild for Apple silicon and is built from source (cmake, as `deploy/update.sh` does), with
   `-fno-strict-float-cast-overflow`: without it Apple clang 21 compiles RakNet's
   `CCRakNetSlidingWindow::ShouldSendACKs` (a cast of the double -1 to an unsigned time) to a trap instruction, and
   every RakNet connection dies with SIGTRAP at its first ACK. A copy built without the flag is rebuilt.
5. **The command,** in bash, in the copy, at `nice -n 10`, in its own process group, with:
   `HOME` = `~/bbtest.noindex/homes/<name>` (a sandbox: no run reads or writes the live bot's `~/.bedrockbot`, its
   config, settings, waypoints or cache); `VITEST_MAX_WORKERS=4` (vitest reads it) and `BEDROCKBOT_MAX_WORKERS=4`
   (the benches read it through `bot/scripts/workers.ts`, whether the workers came from `--workers` / `--jobs` or the
   default); `CAVE_FIXTURE_DIR` = `~/bbtest.noindex/private/cave` when that folder is there. Variables set on the dev
   machine are passed when named with `-e NAME[=value]`, and by themselves for `BDS_E2E`, `BOT_VERSION`,
   `BDS_TRANSPORT` and the suites' `FLY_*`, `MOVE_*`, `WATER_*`, `REACH_*`, `T1_*`, ... (values with a backslash, i.e.
   Windows paths, are not); `NAME=value` in front of the command works too. `--as-live` runs the command under
   `taskpolicy -b`, the CPU policy the live bot has (below).

`~/bbtest.noindex/runs.log` on the host has a line per start and end (name, slot, load, exit code, seconds).
The folder's name ends in `.noindex` because Spotlight then leaves it alone: indexing a fresh `node_modules` and pnpm
store under a plain name kept `mds_stores` at 1.2 cores and the load at 15 for minutes.

**Settings** (environment on the dev machine; nothing machine-specific is in the repository):

| Variable | Default | Meaning |
|---|---|---|
| `BEDROCKBOT_TEST_HOST` | `BEDROCKBOT_DEPLOY_HOST` | the ssh host of the test machine |
| `BEDROCKBOT_TEST_DIR` | `bbtest.noindex` | the test root, relative to its home |
| `BEDROCKBOT_TEST_NODE` | `.local/node/bin` | the folder with node 24 and corepack's pnpm there (deploy/README.md installs it there) |
| `BEDROCKBOT_TEST_SLOTS` | 2 | heavy runs at once |
| `BEDROCKBOT_TEST_MAX_LOAD` | 7 | the 1-minute load average above which a run waits |
| `BEDROCKBOT_MAX_WORKERS` | 4 | vitest and bench workers of a run |

**The containers on the test host:** bds-fly (udp/19204), bds-fly2 (udp/19210) and bds-fly3 (udp/19212), the dev
machine's flight servers with the same names, ports and settings (docker/compose.mac.yml), so every suite's defaults
and its `FLY_BDS_PORT` / `FLY_BDS_CONTAINER` values work unchanged. Their data is in `~/bbtest.noindex/data/<fly|fly2|fly3>`,
the truth pack deployed from the calling checkout. They restart with Docker Desktop (`unless-stopped`).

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
afterwards, as on the dev machine).

**Measured** (2026-11-08/09; Apple M4, 10 cores (4 performance, 6 efficiency), 16 GB; Docker Desktop's VM 10 CPUs,
7.65 GB; the dev machine's numbers from its logs of the same days):

| BDS under emulation (the image's arm64 variant runs the x86-64 server with box64) | test host |
|---|---|
| ticks per second, idle (`bds tps`, 31 s) | 19.98 / 20.00 / 20.01 (bds-fly / fly2 / fly3) |
| ticks per second while two e2e suites ran | 19.98 / 20.00 / 19.98 |
| CPU (`docker stats`, share of one core), idle / during a suite | about 9 % each / 5 to 18 % |
| memory | 1.7 to 2.1 GB each (three of them take 6 of the VM's 7.65 GB) |
| first start (BDS download included), then the truth pack and a restart | 20.7 s, 12 s |
| the fly-cave replica build (9.8 M cells, 54 447 boxes) | 47.2 s, of it 31.2 s (312 ticks) building; dev machine 27.3 s (10.7 s, 201 ticks) |

| Suite (exit code 0 on the test host) | test host | dev machine (its logs) |
|---|---|---|
| `pnpm -r test` (bot: 205 files, 2 337 tests; 4 workers) | 66.1 s (90.0 s the first time) | 82 to 84 s (198 files, its default workers) |
| `pnpm lint` | 21 s | |
| nav-water (17 tests) | 274.4 s | 289.6 s |
| nav-reach (4) | 108.7 s | 122.3 s |
| fly-route (3) | 134.8 s | 144.1 s |
| fly-land (5) | 193.6 s | 187 to 223 s |
| fly-corridor (5) | 369.0 s | 403.2 s |
| fly-cave trip C, `FLY_CAVE_STYLE=1`, 1 run (the replica built first; arrived, 125 s, 9 rockets) | 471.5 s | (no like run) |

The six e2e suites ran as three queues at once against two slots: 16 minutes for all of them, the third queue's
run waiting 131 to 312 s for a slot each time. A sync without changes takes 0.5 to 0.9 s; a fresh copy's
`pnpm install` 7.9 s plus about 20 s for raknet-native.

**The live bot meanwhile** (`node scripts/mac/live.mjs report`: its tick from `GET /metrics` every 5 s against 20 a
second, its CPU from `ps`, its log's `max tick` and the nudge lines; the 20 Hz driver skips the ticks of a stall
over 250 ms, so the shortfall is time lost to stalls):

| Window (UTC) | ticks a second | worst 5 s | its CPU, mean / max | load, mean / max |
|---|---|---|---|---|
| earlier that day, before any of this (from the nudges, 204 gaps of 240 s) | 19.79 (lowest 19.28) | | | |
| test host idle, containers up (03:10 to 03:16) | 19.82 | 13 ticks | 27 % / 41 % | 2.4 / 3.7 |
| the unit suite (03:04 to 03:06) | 19.83 | 12 | 7 % / 29 % | 3.8 / 4.7 |
| the six e2e suites, two at a time (03:16 to 03:32) | 19.57 | 64 | 23 % / 147 % | 3.0 / 7.8 |
| after (03:32 to 03:40) | 19.73 | 12 | 27 % / 40 % | 2.6 / 3.1 |
| BDS's first start with Spotlight indexing the test folder under its old name (02:57 to 03:04) | 19.18 | 66 | 17 % / 55 % | 10.9 / 15.6 |

In the e2e window the only stalls (27 to 64 ticks per 5 s, 03:29:10 to 03:29:40, the load at 7.8) were a deploy of the
live bot (deploy/update.sh runs its lint and unit suite on the host, with no cap) and its restart at 03:30:09; outside
those 40 s the window matches the idle one. The live bot's walks in the window logged `max tick` 6.8 ms at most (90
walks; 76.7 ms the day before, p99 of all its walks 38.5 ms). A `!test` series the owner started at 03:30:27 lowered
the run then going (fly-land) to nice 20, and the next run waited until the series ended.

**A lost worker with no failed test** ([decisions/0089](decisions/0089-worker-threads-without-wasm-code-gc.md)).
Until 2026-11-15 the unit suite on the test host ended with exit 1 about one run in four although every test passed:
`# Check failed: end > addr.`, then `Worker exited unexpectedly with signal SIGTRAP ... while running test file
.../nav-r7.test.ts` (or `nav-r6`). That is V8's wasm code GC racing a worker that ends (Node 24 only; the bot's
workers now start through `bot/src/threads.ts`, which turns that GC off), not a test. The deploy's test run needs no
special case for it. Two tools measure it, and `BEDROCKBOT_WASM_CODE_GC=on` brings the race back to compare:

```sh
node scripts/mac-run.mjs -- bash scripts/mac/vitest-loop.sh 780 nav-r nav-worker        # vitest again and again for 780 s: clean / lost / failed runs
node scripts/mac-run.mjs -- BEDROCKBOT_WASM_CODE_GC=on bash scripts/mac/vitest-loop.sh 780 nav-r nav-worker
node scripts/mac-run.mjs -- 'cd bot && node scripts/worker-churn.ts --procs 400 --cycles 40 --alive 2 --guard'   # planner workers started and ended in many processes
```

Measured on the test host (2026-11-15, 4 vitest workers):

| Run | guard off (`BEDROCKBOT_WASM_CODE_GC=on`) | guard on |
|---|---|---|
| the navigator files (nav-r2 to r8, the three reach files, nav-worker: 11 files, about 110 s), load 6 to 10 | 3 of 16 runs lost a worker, all in nav-r7 | 0 of 40 |
| nav-r7 alone (111 tests, about 93 s), load 1.7 to 4 | 0 of 9 | 0 of 9 |
| the whole unit suite (240 files, about 160 s) | (the deploys: 3 of 5 first tries) | 0 of 18 lost; 16 exit 0, 2 failed by the nav-worker timing test below |
| `worker-churn.ts`, 40 planner workers a process, 2 at a time | 5 aborts in 1 769 processes | 0 in 476 |

Load makes it likelier: nav-r7 alone on a quiet host did not abort in 9 runs; with ten other files beside it and the
host's load at 6 to 10 it aborted in 3 of 16. The nav-worker
test "the navigator walks the interim answer, splices in the final one ..." fails on its own now and then on the test
host whichever the guard (3 of 16 navigator runs with it off, 2 of 40 and 2 of 18 suite runs with it on): a timing
test, not a lost worker.

**The live bot's CPU policy.** The launchd agent (deploy/launchd) has `ProcessType` `Background`: the bot runs at
priority 4 with background QoS, which on Apple silicon means the efficiency cores and throttling. The same work
under `taskpolicy -b` against the test runs' nice 10 on the M4: SHA-256 3.5 to 3.8 times slower, a Map-heavy
JavaScript loop (planner-like) 8 times slower (2100 against 260 ms). **Since 2026-11-09 the agent has `ProcessType`
`Standard`** (the performance cores, priority 31): a reload of the launch agent applies it (`launchctl bootout` then
`bootstrap` of the plist in ~/Library/LaunchAgents). `--as-live` still times a planner under `taskpolicy -b`, the old policy.

## Realm join (you do this)

PLAN.md tasks 1.6 and 1.7. Agents never run this: it signs in to a Microsoft account and connects
to a public service. **Verified on a real Realm on 2026-10-29** (game 1.26.60, commit 0411263 plus
`patches/bedrock-protocol.patch`; numbers under "Measured on the Realm" below). Statements still
marked *unverified* come from reading bedrock-protocol's source, not from a measurement.

To keep the bot running on a server (a launchd agent on macOS, a systemd user unit on Linux), see
`deploy/README.md`; the sign-in and loading the service stay with you.

### Prerequisites (PLAN.md section 2 checklist)

1. **bedrock-protocol at or after PR #839**: done. `bot/package.json` pins npm 3.61.0, which contains it
   (the #839 merge commit `c9e1fbf2` until 2026-11-16; docs/decisions/0004-protocol-pin.md). Check with
   `pnpm --filter bot exec node -e "console.log(require('fs').readFileSync(require.resolve('bedrock-protocol/src/client/auth.js'),'utf8').includes('dns.promises.lookup'))"` (prints `true`).
2. **Game version equal to the Realm's**: a Realm runs the current release (26.60 = `1.26.60` on
   2026-10-28; 1.26.61 to 1.26.65 speak the same protocol, 2225). `1.26.60` is the bot's default since
   2026-10-28 (minecraft-data 3.119.0 with its block data since 2026-11-16, decision 0094; 3.118.0 and a patch on 3.117.0 before; verified against BDS
   1.26.60.6 on RakNet and NetherNet and against BDS 1.26.65.1 on RakNet,
   docs/versions.md). There is no ping for a Realm, so the version gate cannot compare protocols before
   joining. A mismatch shows up as a kick (`outdated_client` / `outdated_server`) on BDS; on a Realm it is
   *unverified*, and a Realms API error is possible. With no pinned version the bot then tries its next
   version (1.26.70) once, 1 s later; with a pinned one, or when every version was refused, the kick is not
   retried (exit code 3). `pnpm update:check` (Operations) tells
   you when a newer game version is out; run the playbook (`tools/bump-version/playbook.md`) before
   rejoining.
3. **A separate Microsoft account that owns Minecraft Bedrock**, invited to your Realm and with the
   invite accepted (or use `--realm-invite <code>`). You sign in once through the device-code flow.
   The token cache lives outside the repo; the bot never sees a password.
4. **Keepalive**: the AFK task nudges every 240 s (`--nudge-interval`). Verified: 6 h 14 min on the
   Realm without a kick. The raw idle threshold (nudges off) is still unmeasured (community figure
   10 to 15 min, PLAN.md fact 8b); measuring it is optional (below).
5. **Reconnect**: on by default (backoff 1 s doubling to 60 s, 20 % jitter). Each attempt signs in
   from the cache and asks the Realms API for the join address again. Verified after a signalling
   service shutdown (back in 1 s) and after a kick (back in 9 s). *Unverified across a Realm restart
   and a game update.*
6. **Tell everyone who plays on the Realm** that a bot account is there.

### Commands

Put the Realm details into your config file once (`pnpm config:init`, then edit the `realm` block and
`owners`), so nothing private is typed on a command line:

```jsonc
"realm": { "realmName": "Your Realm", "accountName": "bot" },
"owners": ["YourGamertag"]
```

Then, from the repo root:

```sh
pnpm bot:realm                                  # = pnpm --filter bot start -- --task afk --target realm
pnpm bot:realm -- --health-port 9464            # plus the health endpoint
```

Without a config file the same works with flags:
`pnpm --filter bot start -- --task afk --target realm --realm-name "Your Realm" --account bot --owner YourGamertag`.

| Option (config key) | Meaning |
|---|---|
| `--realm-name <name>` (`realm.realmName`) | Realm as listed for the bot account (exact, else unique case-insensitive match). Or `--realm-invite <code or link>` (`realm.realmInvite`), or `--realm-id <id>` (`realm.realmId`); exactly one. A selector on the command line replaces the file's |
| `--account <label>` (`realm.accountName`) | cache key for the token files (any short label, e.g. `bot`); **not** the gamertag. The in-game name is the bot account's gamertag |
| `--profiles-folder <dir>` (`realm.profilesFolder`) | token cache; default `%LOCALAPPDATA%\bedrockbot\profiles` (`~/.bedrockbot/profiles` off Windows). Refused if it resolves inside the repo |
| `--owner <gamertag>` (`owners`) | who may use the chat commands in Realm chat (a Realm has no server console) |
| `--no-record` (`realm.record: false`) | turn the packet capture off (on by default for a Realm) |
| `--update-check-hours <h>` (`updateCheckHours`) | default 24 on a Realm: whispers the owners when a newer game version, BDS build or library appears |

Guard rails (exit code 2 before anything touches the network): `--host`, `--port`, `--username`,
`--transport raknet` and `--signalling lan` are refused with `--target realm`; so is a
profiles folder inside the repository (from the flag or the config file), a target without exactly
one Realm selector, and `"target": "realm"` in the config file. Realm options are built in
`bot/src/connection/realm.ts`: `offline: false`, `realms.pickRealm` (or `realmInvite` / `realmId`),
`authTitle` = Nintendo Switch title, `deviceType: 'Nintendo'`, `flow: 'live'` (bedrock-protocol's own
defaults), `profilesFolder`, `transport: 'nethernet'`, `nethernet: { signalling: 'services' }`.

**First run**: the bot logs `Microsoft sign-in needed: ... https://www.microsoft.com/link ...
<code>`. Open the page, enter the code and sign in **with the bot's account** within 15 minutes
(device codes expire; the attempt is abandoned after 15 min with `no Realm sign-in/join within
900000 ms` and retried). Token files then appear in the profiles folder and later runs do not
prompt (*refresh lifetime unverified*). To sign the bot out, stop it and run `pnpm bot:signout`
(`--account <label>`, `--profiles-folder <dir>`, `--config <file>` or `--no-config`; `--yes` skips the
question): it prints the label's token file names (never their contents), asks, and deletes them; other
labels' files stay.

**The token cache.** Plain JSON files, `<sha1(accountName), 6 hex>_<kind>-cache.json`, five after a join
(`live`, `xbl`, `bed`, `mcs`, `pfb`); what each holds, what it allows and the hosts contacted are in
docs/getting-started.md "What the bot can do with its account". The bot makes a missing folder with mode 0700
off Windows (`ensureProfilesFolder` in `bot/src/connection/realm.ts`; an existing folder is left as it is).
`pnpm bot:check` adds a `token cache` line for a usable realm block: the folder's mode bits on macOS and Linux,
its ACL as `icacls <folder>` lists it on Windows (read only: entries other than you, SYSTEM, Administrators and
CREATOR OWNER that can read are named), and a synced cloud folder found from the path (OneDrive by its
environment variables or a folder name, iCloud Drive, `~/Library/CloudStorage`, Dropbox, Google Drive, and on
macOS `~/Desktop` and `~/Documents`). Each warning has its one-line fix (`chmod 700 '<folder>'`, an `icacls`
line, or the default folder to move to). The cache is not encrypted at rest.

Stop with Ctrl+C or `!quit` from an owner (clean disconnect, exit 0).

### What to look for

- Log lines, in order: `config: <path>`, `realm target: realm "Your Realm" (nethernet/services),
  account "bot", token cache ...`, `recording packets to bot/logs/realm-<time>.jsonl.gz (login
  redacted)`, `joining realm ...`, then `spawned as <gamertag>`.
- `bot/logs/disconnects.jsonl`: one line per session end with `reason`, `kind`, the server's
  `kick` (`{reason, message}`) and `spawnedMs`. `bot/logs/metrics.json` (or `/metrics`): uptime,
  reconnects, kicks by reason, deaths.
- `bot/logs/realm-*.jsonl.gz`: every packet; the `login` packet (identity chain and tokens) is
  replaced by `[redacted]` and stores no bytes (unit-tested). It still contains gamertags, XUIDs and
  chat of everyone on the Realm: keep it private (bot/logs is git-ignored) and delete it when done.
- Expected failure messages and their first suspects:

  | Message | Suspect |
  |---|---|
  | `no Realm called "..." for this account (Realms: ...)` | name typo, or the invite is not accepted |
  | `Couldn't find a Realm to connect to` | the account is not owner or member |
  | `getaddrinfo ENOTFOUND signal-...` | the #839 fix is missing (wrong bedrock-protocol) |
  | `Signalling connection timed out` | services signalling WebSocket blocked, or token problem |
  | `connecterror:<n>` | NetherNet/WebRTC negotiation failed (codes in `nethernet/src/signalling.js`; 9 = InactivityTimeout, 37 = identity not allowed) |
  | `kicked: outdated_client` / `outdated_server` | game version mismatch (prerequisite 2) |
  | `no Realm sign-in/join within ...` | device code not entered in time, or the Realms API hung |
  | `only "bds" is allowed in the config file` | put `--target realm` on the command line (`pnpm bot:realm`) |
  | `health endpoint on 127.0.0.1:<port> failed: listen EADDRINUSE` (exit 2 before joining) | another bot (e.g. a local soak) holds that `--health-port`; pick a free one |
  | `Signal connection closed unexpectedly (Unexpected server response: 404)` | the regional signalling host answers 404; the pnpm patch falls back to the default host by itself (below) |

  Run with `--log-level debug` for bedrock-protocol's connection log, and `DEBUG=minecraft-protocol,nethernet`
  for signalling and WebRTC details (prints no tokens as far as read; still keep it private). Never add
  `prismarine-auth` to `DEBUG`: its debug lines print the access and refresh tokens.

### Measured on the Realm (2026-10-29, game 1.26.60)

A separate bot account on the owner's Realm, difficulty normal, owner commands from the
Realm chat. The Realm bot runs on a server machine from its own clone (`deploy/`, updated by `pnpm deploy:server` with
`BEDROCKBOT_DEPLOY_HOST` set to the server's ssh host, which lints and tests before it restarts), so work in this tree cannot break a running stay; the earlier
`../BedrockBot-realm` worktree on the Windows machine is no longer used.

- **Join**: `realms.pickRealm` found the Realm by name; the join record names the regional
  signalling host `signal-southcentralus.franchise.minecraft-services.net`, which resolves in DNS
  but answers HTTP 404 on `/ws/v1.0/messaging/connect`, so bedrock-protocol gave `Signal connection
  closed unexpectedly` five times and gave up. `patches/bedrock-protocol.patch` (pnpm
  `patchedDependencies`) retries once on the default host `signal.franchise.minecraft-services.net`
  and appends the WebSocket error to the message; with it the bot spawned about 10 s after sign-in.
  Token cache: device code entered once; every later run (including reconnects 8 h later) signed in
  from the cache without a prompt.
- **Survival**: the bot was killed by a zombie 7 s after its first spawn (world spawn is unlit).
  Respawn works with the 1.26.60 order (docs/versions.md); `--home` plus walking (on by default for
  Realm targets) brought it back over 170 blocks of real terrain, 0 corrections.
- **24 h stay** (`--task afk --home 100,64,-50 --health-port 9465 --duration 86400`, started
  06:41:55Z): at 14:15Z two sessions of 1 h 13 min and 6 h 14 min, 112 nudges, 0 corrections,
  0 deaths, 0 idle kicks. Session 1 ended with `Signal connection closed (1001): Signaling server
  instance is shutting down` (kind `error`): a signalling-service restart also ends the game
  session in bedrock-protocol; reconnect spawned again 1 s later. Session 2 ended with the owner
  kicking the bot on purpose (`kicked: kicked`); back in 9 s.
- **Capture size**: the Realm packet capture grows about 45 MB/h gzipped (chunks and entity moves),
  about 1 GB a day. Use `--no-record` for multi-day stays unless you need the packets.
- **Chat**: the client's profanity filter can mask digit runs as `####` in replies (`!pos`,
  `!home`); the server-side text is intact. Turn the filter off in the client settings if it matters.
- **Health port**: a bind failure is fatal (exit 2) so two bots never share one `/metrics`; the
  local soak used 9464, the Realm run 9465.

### Measuring the Realm idle kick (task 1.7, optional)

1. Join with nudges off: `pnpm bot:realm -- --nudge-interval 0` (the AFK task still sends one
   standing input right after spawn, like a real client). Do not move the bot from your own client.
2. Wait. When the kick comes, `disconnects.jsonl` records `kick.reason` (on BDS it was
   `kicked_for_idle` with an empty message), and `spawnedMs` is the idle time plus about one
   second. With `--no-reconnect` the bot exits 1 instead of rejoining.
3. If nothing happens within 30 minutes, record "no kick within 30 min".
4. Then run with the default 240 s nudge (or half the measured kick time, whichever is shorter)
   for at least twice the measured time: `metrics.json` must show `kicks.total` 0.

Write the result into PLAN.md fact 8b and this runbook.

### Known unknowns

- Whether the Realms API or the server rejects a wrong game version first, and with what message.
- Raw Realm idle-kick time and reason with nudges off; whether the client-side "press any button"
  AFK screen has a server-side counterpart. (With the 240 s nudge: no kick in 6 h 14 min.)
- Reconnect across a Realm restart and a game update, and your own client joining or leaving
  (a signalling-service restart and a kick are verified).
- How long the cached tokens stay valid before a new device code is needed (8 h verified).
- Whether `/tell` (update whispers) works for a non-operator on a Realm; the notifier also logs.
- Chat style on the Realm (docs/chat-style.md): whether the bot account is an operator (`/tellraw`), whether the
  Realm relays `§` codes and newlines as BDS does, how the owner's client draws them (`!colors`), and whether a
  tellraw message avoids the `####` digit masking the owner's client applies to player chat (seen 2026-10-29).
- Whether an established NetherNet session could survive a signalling-service restart (today
  bedrock-protocol ends it; reconnect covers it in about 1 s).

### The Realm as a test server (Track T1)

Decision 0075. With cheats on and the bot an operator, the bot runs test trips again and again by itself: it teleports
to the start, gives itself its kit back, heals, runs the trip as you would type it, records the run, and after a death
respawns, re-kits and teleports back. Everything is behind the `testMode` setting (default off); with it off nothing
changes and no command is ever sent.

**What you turn on, in this order** (Realm settings in your client, as the Realm's owner):

1. **Cheats** ("Activate cheats" in the world settings). Lets operators run commands such as `/tp`, `/give`, `/effect`
   and `/replaceitem`. **It disables achievements in that world for good**, also for you, also after cheats are off
   again (the server then reports `achievements_disabled`).
2. **Make the bot's account an operator** (Realm settings, Members, the bot's account: Operator). Without it every
   command is refused with `commands.generic.permission.selector`; the bot says "the test harness needs cheats on and
   the bot op'd" and sends nothing. Taking it away while the bot is online works at once (the server tells the bot).
3. **keepInventory** (`/gamerule keepinventory true`, or "Keep inventory" in the world settings). Not required (the
   harness gives the kit back after a death either way), but it keeps the bot's real items (enchanted ones, the
   fireworks box) and stops a pile of dropped items at every death spot.
4. In game: `!test op` (the bot probes with `/testfor @s` and says `op: commands work (...)`), then
   `!set testMode on`, then a short run: `!test goto <x y z> from <x y z>` over 30 blocks of flat ground.

To stop: `!test stop` (ends the run in progress), `!set testMode off`. The bot stays an operator until you change it.

**Commands** (owner only, like every command):

| Command | What it does |
|---|---|
| `!test` / `!test status` | `test: testMode on; op: commands work (...); test cave: run 2/5, 1 arrived so far` |
| `!test op` | probe the rights now |
| `!test kit` | the kit the runs restore: `test kit (start): diamond_chestplate @chest, elytra, firework_rocket 64, ...` |
| `!test cavestart [n] [from <x y z \| wp>]` | n runs (default 1, up to 50): /tp to the start (default: where the bot stands now), `!fly cave_start` |
| `!test cave [n]` | /tp to the `cave_start` waypoint, `!fly cave_end` |
| `!test route <prefix> [n] [noshortcut]` | /tp to `<prefix>_start`, `!fly route <prefix> [noshortcut]` (docs/flight.md "Cave flight") |
| `!test goto <x y z \| wp> from <x y z \| wp> [n]` | /tp to the start, `!goto <goal>` (walks, or flies over `flyMin` with `autoFly`) |
| `!test mobs <set> [n] [<s>s] [force] [bare]` | Track M1: at least 150 blocks from home, n runs of a mob set summoned round the bot under one name tag, each until they are dead, the bot dies or `<s>` (60) seconds; only its own mobs are removed, at the end and on `!test stop`. `force`: a creeper set under mobGriefing; `bare` (Track T2): the hotbar's swords and axes move into the main inventory for the series (a free slot, else in exchange with a stack that is no weapon) and back to their slots at its end (in exchange with whatever took the slot), so the floors for a bot without a blade (the elytra flee first) run ([pve.md](pve.md) "`!test mobs`": the sets and what a good run prints) |
| `!test inv <full \| early \| split \| rockets \| fullbar>` | Track T3: save the inventory, clear the slots a command can give back exactly and fill them with a preset, so the room chore of Track V1 can be watched; gear, the elytra, boxes, items with NBT and the food stay in place ([inventory.md](inventory.md) "Test presets"). While the save waits nothing is unloaded, deposited or stashed, the food chore restores first, and after 10 minutes the bot restores on its own ("While a save waits") |
| `!test inv restore [sweep]` / `!test inv status` | the saved inventory back, the preset's items the room chore boxed taken back out of the boxes (`took back out of the boxes ...`) (`sweep`: the items on the ground within 8 first; during a fight it waits up to 3 minutes for the guard to hand back, and says so); what the room chore did since the preset and when the bot restores on its own |
| `!test cmd </command ...>` | one slash command sent as the bot, its answer said back (`test cmd: ok (1): commands.replaceitem.success.entity`): for a check that needs a state no chat command makes, such as an elytra with a set wear on the back in the air. Needs `testMode` and the bot's operator rights like a run. Never sent: commands that change players, their rights or the server (`/op`, `/deop`, `/kick`, `/ban`, `/permission`, `/allowlist`, `/ability`, `/stop`, `/save`, `/changesetting`, `/transfer`), also not as the command an `/execute ... run` ends in |

The first reply of `!test inv ...` comes before the command returns, so the panel's command box shows it (`test inv
early: started; the plan line follows in chat`, or the refusal); later lines are in the panel's chat. Every refusal is
one INFO line in the log: `test inv: refused: test inv: not now: guard has control`.
| `!test stop` | end the run in progress (the flight lands first) and start no more |

Cave flight runs need `!set flyCave on` (else the underground is walked; the start line says so). Each run ends at the
trip's own end line (`arrived at ...`, `landed at ...`, `fly: the corridor to ... failed ...`) once the bot is idle; a
chat line per run (`test cave 2/5: arrived in 41 s; damage 2.5, flown 82%, 1 bail-out`) and a summary at the end
(`test cave: 4/5 arrived, 44.2 s a run, damage 6.5, 1 death, flown 79%, 2 bail-outs; ends arrived 4, died 1`).

**Before every run**: `/effect instant_health` and `/effect saturation` if health or food is short; the kit back
(`/replaceitem` into an empty armour or offhand slot, `/give` for the rest; a worn slot holding something else, such as
the elytra in place of the chestplate, is never overwritten); a fresh elytra in the slot of one with fewer than
250 uses (enough for a run of about 3 700 blocks: the takeoff refuses a trip its elytra does not cover), except one with
Mending, which is kept and noted (Track K5: a fresh one has no enchantments; `!mend elytra` mends it); `/tp` to the start, then the wait for the chunks and the ground. **In a run**: `/effect instant_health`
below 14 health; less than 2 blocks of progress for 60 s ends the run as `stuck` and teleports back; 600 s is a run's
time limit (these four are constants, `TEST_LIMITS` in skills/test/series.ts: the panel budgets leave no room for
more setting rows). **After a death** (in testMode): the respawn as always, then the kit back
and the /tp to the run's start; while a series runs the walk home after the respawn is skipped. Outside a series a
death gets the kit back only (the walk home goes as before).

**Settings** (`!help settings`, group `test`): `testMode` (off), `testKit` (`start`: what the bot carried when the
series began, shulker boxes left out; `file`: `tests/kit.json`; or a list such as
`!set testKit diamond_chestplate @chest, elytra, firework_rocket 64, cooked_beef 32`).

**Files** on the bot's machine, in `tests/` next to `settings.json` (`~/.bedrockbot/tests/` on the Mac,
`%LOCALAPPDATA%\bedrockbot\tests\` on Windows; env `BEDROCKBOT_TESTS_DIR` overrides): one file per series,
`<yyyymmdd-hhmmss>-<series>.jsonl`, one JSON line per run (`run`, `of`, `command`, `start`, `goal`, `seconds`,
`arrived`, `end`: arrived / failed / died / stuck / timeout / stopped / setup / quiet, `reason`, `endDistance`,
`damage`, `deaths`, `heals`, `pathBlocks`, `flownBlocks`, `flownShare`, `bailouts`, `rockets`, `restore`, the last
replies) and a `summary` line. `kit.json` (for `testKit file`): `["diamond_chestplate @chest", "elytra",
"firework_rocket 64"]`. Every command the bot sends and its answer is in the log (`[test] command /tp @s ...: ok
commands.tp.success.coordinates (82 ms)`); the server's permission values are logged at every spawn (`[test] ops:
start_game permission operator, commands operator, cheats on, achievements off`).

**Measured on BDS 1.26.60.6** (bds-fly3, allow-cheats on, 2026-11-08; the Realm's values are logged at its next spawn):

| | operator | after a console `deop` (online) |
|---|---|---|
| start_game | `permission_level` operator, `enable_commands` true, `achievements_disabled` true; then `set_commands_enabled` true | (no new start_game) |
| update_abilities | operator / operator (twice at login) | member / normal, within 0.2 s (and operator again on `op`) |
| available_commands | 82 commands with give, effect, replaceitem, testfor, kill (`tp` is an alias of `teleport`) | (not resent) |
| `/testfor @s` | 1, `commands.testfor.success` | 0, `commands.generic.permission.selector` |
| `/tp @s x y z`, `/give`, `/replaceitem`, `/effect`, `/clear` | 1, `commands.tp.success.coordinates`, `commands.give.success`, ... | 0, `commands.generic.permission.selector` |
| `/me`, `/tellraw` | `/me` comes back as chat, `/tellraw` as a `json_whisper` text; neither sends a command_output | `/me` still works |

Answers come 40 to 110 ms after the request; an unknown command answers `commands.generic.unknown`, bad arguments
`commands.generic.syntax`. An offline-mode BDS has no per-player permission file (`deop` of a player who is offline
does not persist; the e2e de-ops the bot while it is online).

**Tests**: `pnpm --filter bot exec vitest run --project unit test-` (op detection, command results, the kit, the
recovery, the run loop, `!test` on the afk registry) and on bds-fly3
`BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e test-harness --silent=false` (`T1_BDS_PORT` 19212,
`T1_BDS_CONTAINER` bds-fly3; about 1 min): op detected, no op refused cleanly (also after a death), `!test goto ... 3`
with tp and re-kit between the runs, a forced death recovered.

## Operations

### Health endpoint and metrics (task 5.4)

`--health-port <port>` (config `healthPort`) serves, on 127.0.0.1 only:

- `GET /healthz`: 200 `{"ok": true, "state": "spawned", "sessionUptimeS": ..}` while the bot is spawned
  and alive; 503 while connecting, reconnecting, on the death screen or closed.
- `GET /metrics`: 200 JSON = `summary` plus the full metrics snapshot. `summary` holds `healthy`,
  `state`, `uptimeS`, `sessionUptimeS`, `correctionsPerMin` (10-minute window), `reconnects`,
  `kicksByReason`, `deaths`, `nudges`, `logsPerHour` (from the task's status; `null` for tasks that
  gather nothing), `gameVersion`, `server`, `task`.

`metrics.json` (every `--metrics-interval` s and on exit) has the same snapshot: `uptimeS`, `session`,
`spawns`, `reconnects`, `disconnects`, `closesByKind`, `kicks.byReason`, `lastDisconnect`,
`counters` (`nudges`, `corrections`, `deaths`, `deaths.<cause>`, `home.returns`, `night.retreats`,
`night.unreachable`, `chat.run`, `update.checks`, ...), `rates` (`correctionsPerMin`,
`correctionsLastMin`, `deathsPerHour`, `reconnectsPerHour`), `position`, `taskStatus` (the task's
`status()`: AFK state, respawn, clock, night, home), `updateCheck` when the notifier runs.

```sh
curl -s http://127.0.0.1:9464/healthz
curl -s http://127.0.0.1:9464/metrics
```

### Debug map and world cache (tasks 7.12, 7.15)

With `--health-port`, a walking task (`--walk`, `--home`, `--shelter`, gather) also serves:

- `GET /map`: a page (no dependencies) that draws the remembered chunks top-down (colour by surface
  class, shade by height; chunks that are only remembered fade toward pale grey with age, loaded ones outlined), the
  bot and its trail, the last goto's goal (and its path once the navigator report exposes one),
  entities (players, hostiles, passive mobs, items), home, shelter and waypoints when the task's
  status has them. Refreshes every second; drag to pan, wheel to zoom, "follow" re-centres.
- `GET /map.json?r=<chunks>&cx=&cz=&since=<rev>&win=<cx0,cz0,cx1,cz1>`: the data (schema in
  `bot/src/health/map/schema.ts`); with `since` / `win` only tiles that changed are sent.

The world cache lives in `<config dir>/cache/<server id>/` (default
`%LOCALAPPDATA%\bedrockbot\cache\` or `~/.bedrockbot/cache/`; env `BEDROCKBOT_CACHE_DIR` overrides the
root, `BEDROCKBOT_CACHE=0` turns it off). It is written every 30 s and on exit; deleting a server's
directory is always safe (the bot only forgets terrain). Inspect it with
`cd bot && node src/world/cache/cli.ts info|checksum <dir>` or `... chunk <dir> <cx> <cz>`.
Details: docs/world-cache.md.

```sh
curl -s "http://127.0.0.1:9464/map.json?r=4" | head -c 600
start http://127.0.0.1:9464/map            # Windows; open the URL in any browser
```

### Event history (decision 0059)

The bot records what it does (connections and kicks, deaths, fights, jobs and why they failed, items,
chests, low resources, owner commands) in `<config dir>/events/<server id>/YYYY-MM-DD.jsonl` (UTC
days, one JSON event per line), next to the world cache. `!set eventsDays` (default 14) and
`!set eventsMaxMb` (default 64) bound it; env `BEDROCKBOT_EVENTS_DIR` moves the root,
`BEDROCKBOT_EVENTS=0` keeps it in memory only (also the case with `--no-config`). Deleting the
directory is always safe. With the panel on, `GET /api/events?min=notable` and
`GET /api/events/summary?hours=8` answer behind the panel token. Details: docs/events.md.

### LAN control panel (Track AE)

With `--health-port` (or `panel.port`) the same server also serves the control panel; details,
what it exposes and the safety rules: docs/panel.md.

| Item | Value |
|---|---|
| Page | `GET /`: status and process stack, health / food / position / dimension / time, the last 50 log lines, the bot's chat replies, quick buttons (`!status`, `!home go`, `!stop`, `!guard on/off`, `!eat`, `!equip`, `!inv`), a command box (any `!command`, run as the first owner), the `!set` table (editable), the map (`/map`) on demand |
| API | `GET /api/state` (JSON, polled every 2 s); `POST /api/cmd` `{"text":"!wp set base"}` -> `{"ok":true,"replies":[...]}`, 5 per second (429 beyond) |
| Config | `panel.host` (default `127.0.0.1`; `0.0.0.0` = the LAN, needs the token), `panel.port` (default `healthPort`; another port keeps `/metrics` token-free on 127.0.0.1), `panel.token` (`pnpm config:init` writes a random 24-character one and prints it once; env `BEDROCKBOT_PANEL_TOKEN` wins) |
| Auth | with a token every path except `/healthz` needs it: `Authorization: Bearer <token>`, or `/?token=<token>` once in the browser (sets an HttpOnly cookie, redirects to `/`). Without a token: 127.0.0.1 only; a LAN host is refused with `panel: refusing to serve on 0.0.0.0 without panel.token; serving on 127.0.0.1 only ...` |
| Never | port-forward it or expose it beyond the LAN; it can make the bot walk, fight and quit |

```sh
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:9464/api/state | head -c 400
curl -s -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" -d '{"text":"!status"}' http://127.0.0.1:9464/api/cmd
```

### Soak (task 5.4)

The 8 h soak runs on its own server (bds-soak, peaceful, idle timeout 0), so the reconnect tests'
`docker restart bds-dev` cannot disturb it:

```sh
node scripts/bds.mjs --profile soak up
pnpm --filter bot start -- --no-config --task afk --port 19152 --username SoakBot --duration 28800 --health-port 9464 --log-dir bot/logs/soak > bot/logs/soak/soak-console.log 2>&1
```

Windows, detached (what was run on 2026-10-29):

```powershell
Start-Process cmd.exe -WindowStyle Hidden -ArgumentList '/c', 'cd /d <repo> && pnpm --filter bot start -- --no-config --task afk --port 19152 --username SoakBot --duration 28800 --health-port 9464 --log-dir bot/logs/soak > "<repo>\bot\logs\soak\soak-console.log" 2>&1'
```

Pass: exit 0 after 28800 s (`exiting (duration 28800 s elapsed)` in the console log), `metrics.json`
complete with `uptimeS` ≈ 28800, `kicks.total` 0, `reconnects` 0 on an undisturbed server,
`/healthz` 200 throughout, no `ERROR` lines.

### Update check (task 5.3)

```sh
pnpm update:check                 # one line per item; NEWER lines and "update available: ..." when something is newer
pnpm update:check --json --out bot/logs/update-check.json
pnpm update:check --fail-on-update   # exit 10 when something is newer (pnpm itself reports it as exit code 1)
```

It compares the pins (game version 1.26.60, BDS build from docker/compose.dev.yml, the installed
bedrock-protocol and minecraft-data) with the npm registry (`/latest`, what `npm view <pkg> version`
reads), minecraft-data master's `bedrock/common/protocolVersions.json` (newest game version with
protocol data) and the BDS links API (newest BDS release and preview). Previews are listed as info
only. It never changes a pin: on `NEWER`, follow `tools/bump-version/playbook.md`.

Inside the bot: `--update-check-hours 24` (default on a Realm target) runs the same check 60 s after
start and then every 24 h, logs it, adds `updateCheck` to the metrics and whispers each new finding
once to the named owners (`/tell`).

Daily on Windows without the bot (Task Scheduler):

```powershell
schtasks /Create /SC DAILY /ST 09:00 /TN "BedrockBot update check" /TR "cmd /c cd /d <repo> && pnpm update:check --out bot\logs\update-check.json >> bot\logs\update-check.log 2>&1"
```

### Version gate

The Connection refuses to log in when the server advertises a protocol that none of its versions speaks
(`kind: version` close, exit code 3, never retried). With a pinned version that is any protocol other than the
pinned one's; with `auto` it picks the version of the advertised protocol. It stops reconnecting when the server
answers `outdated_client` / `outdated_server` (or `play_status failed_client/failed_spawn`). With no ping (a
Realm) and `auto`, it first tries each version not refused yet, once, 1 s apart (docs/versions.md "One build, two
protocols"). Unit: `versionGate`, `connection-reconnect`, `connection-versions`; e2e: `reconnect` ("version gate
refuses, no retry").
