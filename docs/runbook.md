# Runbook

How to start the bot, set it up, join it to your Realm and keep it running. The test servers, the e2e suites and the
test host are in [dev/runbook.md](dev/runbook.md); a newcomer's first steps are in [getting-started.md](getting-started.md).

Everything runs against a **local BDS in Docker, offline mode**, except the Realm join, which only you run ("Realm
join (you do this)"). The default game version is 1.26.60 (protocol 2225); the test servers run BDS 1.26.65.1, which
speaks the same protocol. With no version pinned, the bot also speaks 1.26.70 (protocol 2259) to a server that takes
it (docs/versions.md). 1.26.51 stays runnable as the rollback (`bds-dev51`, `BOT_VERSION=1.26.51`). Commands run from
the repository root unless noted.

Contents: [Quick start](#quick-start-fresh-clone-to-running-afk-bot) · [Bot](#bot) ·
[Realm join (you do this)](#realm-join-you-do-this) · [Operations](#operations)

## Quick start (fresh clone to running AFK bot)

The commands below take about 2 minutes with warm caches, most of it BDS's first download and world creation; expect
5 to 10 minutes on a new machine including reading (timings: dev/runbook.md "Quick-start timing"). Needs:

- **Node 24** (`.nvmrc`; `node --version` prints v24.x) and **pnpm** through corepack
  (`corepack enable` once; the repo pins pnpm 12 in `package.json`),
- **Docker Desktop** running (Linux containers),
- about 1 GB free disk (BDS download ~100 MB per server, node_modules ~400 MB),
- UDP port 19132 free on 127.0.0.1,
- a short clone path on Windows (e.g. `C:/code/BedrockBot`): pnpm's task-state files under
  `node_modules` fail beyond the 260-character path limit (`os error 3`).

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

`--walk` turns on walking (the example config has `"walk": true`); without it the bot stays where it is
and `!come`, `!goto` and `!get` answer that they need a task that can walk.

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

The local server, day to day (every test server and profile: dev/runbook.md "Servers"):

```sh
pnpm bds:up                                 # start/recreate bds-dev, wait for "Server started." (~17 s; first run ~2 min)
pnpm bds:restart                            # restart bds-dev and wait
pnpm bds:down                               # stop and remove bds-dev (world kept)
pnpm bds:cmd say !status                    # a console command
pnpm bds:logs                               # follow the server log
pnpm pack:deploy                            # (re)deploy the truth pack into bds-dev, e.g. after wiping docker/data/dev
```

bds-dev is peaceful (`BDS_DIFFICULTY` overrides it); on `easy` a bot left alone on the flat world was killed at night.

**When it fails:** `Ping timed out` = the server is not up (`pnpm bds:up`, `pnpm bds:logs`);
`kicked: outdated_client` / exit code 3 = the bot and BDS speak different game versions (keep the
compose pin and `--version` in step, docs/versions.md); `EADDRINUSE` on the health port = pick another
`--health-port`.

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
recording flags can also be set in the config file (next part); the flag wins.

| Option | Default | Meaning |
|---|---|---|
| `--task <name>` | `echo` | `afk` (stay online), `echo` (print chat), and whatever else is registered (`gather`; `--help` lists them) |
| `--config <file>` / `--no-config` | see Configuration | config file to read / read none |
| `--nudge-interval <s>` | 240 | AFK keepalive: a look around and a brief sneak; 0 = never |
| `--heartbeat` | off | also send an idle `player_auth_input` every game tick (20 a second) |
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
| `--version <ver>` | `auto` (env `BOT_VERSION`) | game version. `auto` (or unset): per connection, the version the server advertises; on a Realm, the version that joined last time (kept in `<config dir>/versions/`), else 1.26.60, then the next one after a refusal (docs/versions.md). A version pins it: `1.26.60`, `1.26.70` (the preview), `1.26.51` for the rollback server |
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
nudges. With any of them it walks: it sends one input every game tick, and nudges are skipped while it walks. On a
Realm target walking is on by default.

### Configuration

`--config <file>`, else env `BEDROCKBOT_CONFIG`, else `%LOCALAPPDATA%\bedrockbot\config.json` on
Windows (`~/.bedrockbot/config.json` elsewhere). A missing default file means "all defaults"; a missing
file named by `--config` or the env variable is an error. `--no-config` ignores the file (tests and the
soak use it). `pnpm config:init [--path <file>] [--force]` writes a commented example and refuses
paths inside the repository; `pnpm config:init --print` prints it.

Format: JSON with `//` and `/* */` comments, checked when the bot starts (bot/src/config/config.ts; unknown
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

Precedence: command-line flag > config file > built-in default. Safety rules (decision 0007):

- `"target": "realm"` is refused in the file. Joining the Realm always takes `--target realm` on the
  command line (`pnpm bot:realm`), so neither a forgotten config nor a test run can go online.
- The Realm block holds names only (Realm name, the token-cache label, the token folder). Tokens stay
  in `realm.profilesFolder` (default `%LOCALAPPDATA%\bedrockbot\profiles`), which is refused when it
  resolves inside the repository, from the file or from the flag.
- The bot warns when it reads a config file with a Realm block from inside the repository.

**When it fails:** the bot exits with code 2 and one line that names the field; `pnpm bot:check` says the same with
its fix (`create it with pnpm config:init --path ...` for a missing file named by `--config` or `BEDROCKBOT_CONFIG`).

### Chat commands

Typed in chat by an owner, or from the server console (`say !status`, `tell AfkBot !pos`).
Replies are player chat from the bot. Two tiers (docs/ux.md): `front` commands are what `!help`
shows, `more` ones are in `!help all` / `!commands`; `!help <command>` gives the syntax, an example and
what the bot also does on its own. A "job" below is work the bot keeps doing until it is done: guard, flee and night
safety interrupt it and it goes on afterwards, `!pause` holds it, `!stop` ends it, `!status` lists it.

| Command | Tier | Reply |
|---|---|---|
| `!status` | front | `status: up 1h02m, session 12m03s, reconnects 0, kicks 0, pos 0.50 -60.00 0.50, version 1.26.60, tick 14460, task afk, nudges 15, corrections 0, deaths 0` |
| `!pos` | more | `pos 0.50 -60.00 0.50` (feet) |
| `!health` | more | `health 20 of 20 (healthy), food 20 of 20 (fed); deaths 1 (last: generic)` |
| `!home [show]` / `!home set [x y z]` / `!home clear` | front | the home point (`set` without coordinates = where the bot is); needs walking |
| `!shelter [show]` / `!shelter set [x y z]` / `!shelter clear` | more | the night shelter and its state (`day`, `going`, `sheltered`, `unreachable`, `gave_up`, `returning`); needs walking |
| `!quit` | more | `bye (quit by console)`, then a clean disconnect and exit 0 |
| `!help` | front | `front door: go: !follow (follow a player; default you), !come (...) \| work: !get (...) \| ...` (at most 4 messages, the last `more: !mode careful\|normal\|bold, !help settings, !help all, !help <command>`) |
| `!help all` / `!commands` | front / more | `all commands (35): go: follow come wp goto top; work: get gather farm mine food cook breed; ...` (every command by group, at most 4 messages) |
| `!help <command>` | front | `!cook: cook the raw food carried in ... [work, more]`, `example: !cook`, `also on its own: after every hunt ...`; `no command !x; !help all lists every command` |
| `!help settings` | front | `settings: mode normal (!mode careful\|normal\|bold); safety: fleeHealth 8, guardRadius 16, ...` (the settings by group with their values) |
| `!mode careful \| normal \| bold \| status` | more | `mode careful: fleeHealth 12, guardRadius 8, avoidMobRadius 8, avoidSpawnerRadius 16, allowBreak off, allowPlace off (was normal)`; `!mode status`: `mode careful (...)` or `mode custom (careful but fleeHealth 9 instead of 12) (...)` (docs/ux.md "Modes") |
| `!panel` | more | `panel: http://192.168.1.20:9464/ http://127.0.0.1:9464/ (the page shows a code: whisper it to me with !panel login <code>, ...)` or `panel is off: set healthPort (or panel.port) ...`: the control panel URLs and how to sign in, never the token; `!panel login <code>`, `!panel devices`, `!panel revoke <name>` (docs/panel.md "Sign-in") |
| `!follow [name]` | front | `following Steve`: follows the player (default: the sender; the console must name one) until `!stop`; needs walking |
| `!come [name] [now]` | front | `coming to Steve`, then `here (Steve)`: one walk to within 2 blocks of the player (also beyond the entity range, through the locator bar). Food or health below 14 and more than 16 blocks: `coming to Steve (eating first)`; at night without a chestplate refused unless `now` (docs/dev/pve.md "Trip readiness"; `!follow` and `!kill` likewise) |
| `!sleep [on \| off \| status]` | more | `going to bed at x y z`, `sleeping (bed x y z)`, `good morning (slept 5 s)`: to bed now (night only; a bed within 8 of the shelter, home or the bot, or the `bed` waypoint); the bot also sleeps by itself at night (`!sleep off`); docs/dev/survival.md "Sleep" |
| `!stop` | front | `stopped (was following Steve); guarding r=16`: stops every command (goto, follow, come, kill, gather) and what it interrupted, plus a pending home return; guard and night keep running |
| `!pause` / `!resume` | more | `paused: walking to 10 -60 3 (!resume to continue)` / `resumed: walking to 10 -60 3`: hold the owner's commands where they are (guard, flee, night keep running), then continue |
| `!set` / `!set <key>` / `!set <key> <value\|default>` | more | runtime settings (allowBreak, allowPlace, closeDoors, sprint, guardRadius, fleeHealth, nudgeInterval, followDistance, ...): list, show one with bounds and description, change it live and save it to settings.json (`guardRadius = 8 (was 16)`); docs/processes.md. `plannerThreads` 1 (default) works out paths in a background thread with budgets of 500 000 search steps and 2 s, `!set plannerThreads 0` on the main thread (docs/dev/pathfinding.md "Compute") |
| `!gather <n> [x y z]` / `!gather stop` / `!gather` | more | on the afk task with walking: gather n logs into the chest (else `--chest`, else keep them) as a command; a guard fight pauses and resumes it |
| `!guard [status]` / `on` / `off` / `<radius>` | front | `guard on, radius 16`: fight hostiles within the radius of home (of the bot without a home), pick up the drops, walk back home |
| `!kill <type> [n] [pen]` | more | `killing 3 zombie`, then `kill zombie: 3/3 done`: up to n mobs of that type within 32 blocks, nearest first. `!kill player` or any player's name: `refused: I never attack players (PvE only)`. Animals in pens only with `pen` (`kill sheep: 0/1, the 4 sheep near are in pens (...)`) |
| `!goto <waypoint>` / `!goto x y z` `[now]` | more | `walking to base (10 -60 20)`, then `arrived at base (10 -60 20)` or `goto: unreachable` (with the reason when a long fall was the only way: `goto: unreachable (the way down is a 12-block drop (8 HP), refused: it would leave 4 HP, the margin is 8)`; docs/dev/pathfinding.md "Long falls"): a waypoint name first, else a feet block; needs walking (docs/waypoints.md). A trailing `now` (`walking to base (10 -60 20) now`) marks the walk urgent like `!come now`: night safety lets it go first |
| `!wp [list]` / `!wp set <name> [x y z]` / `!wp del <name>` / `!wp <name>` | more | `waypoints (3): base 10 -60 20, death* 3 -60 -5, spawn* 0 ? 0`: this server's waypoints (`*` = automatic: `death`, `home`, `spawn`; `?` = no height known); `set` without coordinates = the bot's feet; `!wp set home` / `del home` also set / clear the home point |
| `!top` | more | `going up to the surface`, then `on the surface at 3.5 -59.0 7.5` or `top: unreachable`: out of a cave or a pit (the `surface` goal; pillars up with throwaway blocks such as cobblestone); needs walking |
| `!eat` | more | `ate bread: food 12 -> 17`: eat the best food now (`eat: no food`, `eat: not hungry (food 20)`) |
| `!equip` | more | `equip: wearing chest iron_chestplate`: the best armour from the inventory (`equip: nothing better (...)`) |
| `!inv` | more | `inv 12/36, held 0 iron_sword x1; armour head iron_helmet, ...; food 18 (best bread); throwaway 64 in hotbar; tools ...; items ...` |
| `!drop <item> [n]` / `!drop all` / `!drop items` | more | `dropped 10 stone`: n (default all) of an item; `all` empties the 36 inventory slots and sheds the worn armour and the offhand (`; worn: dropped iron_helmet, ...`); `items` drops everything except food, armour, elytra, tools and weapons (anything with durability), totems, shulker boxes and ender chests, replying `dropped 120 items of 7 kinds`. The bot also eats, wears armour and drops junk by itself (docs/survival.md) |
| `!farm [radius]` / `!farm stop` / `!farm status` | more | `farming r=8 around 10 -60 3`: harvest mature crops, replant, bone meal, deposit into the nearest chest, re-check every minute until `!farm stop` or `!stop`; a job (docs/farming.md); needs walking |
| `!mine <block> [n]` / `!mine stop` / `!mine status` | more | `mining 8 coal_ore/deepslate_coal_ore`, then `mine coal_ore: 8/8 done` (or `no seen coal_ore left`): any ore the bot knows (loaded chunks and the world cache), tunnelling to it; with `!set mineSeenOnly on` only ore it has seen a face of (remembered across restarts); never next to lava or water; an ore it finds no way to is skipped after one try; a job like `!farm` (docs/mining.md); needs walking |
| `!do <text>` / `<botname>, <text>` / `@<botname> <text>` | front | `plan: goto home, then guard on (!yes to run, !no to drop)`: plain words to a plan of the commands above, made by a model (`nl` config block: the Claude API or a local Ollama, off by default; docs/natural-language.md). Unclear requests get a question (`I know no waypoint "castle" (known: home, spawn). Which one, or which x y z?`); `natural language is off (...)` without a provider |
| `!yes` / `!no` | more | run the waiting plan (within 60 s; steps one by one, each after the previous finished; `plan done (2 steps)`) / `plan dropped` (also drops the rest of a running plan). `!set nlConfirm off` runs plans without asking |
| `!food [n]` / `!food status` | more | `gathering 6 food items (cow 4+1 baby within 48; wild animals, pens left alone)`, then `food: 6/6 items from 2 cow; cooked 6 cooked_beef`: hunt cows, pigs, sheep, chickens, rabbits, mooshrooms within 48 blocks (adults only, never below `foodLeave` of a kind), pick up the drops, cook at the furnace near home when fuel is carried; a command (`!stop` ends it). With `autoFood` on the bot does this by itself by day when it carries fewer than `foodMin` hunger points (docs/food.md) |
| `!food [n] pen` / `!food herds` | more | nothing left within 48 blocks: the hunt walks to the nearest remembered herd within 200 blocks (`food: 4/4 items from 2 cow (1 walk to remembered herds)`); animals inside a fenced pen are taken only with `pen` or in the `chorePen` pen, never below 2 adults of a kind; `!food herds` lists the remembered herds (`food: 2 herd(s) remembered: 120 -60 4 (118 blocks, 3 min ago): cow 4 \| ...`) (docs/dev/food.md "Herd memory", docs/food.md "Pens") |
| `!breed [type] [n]` | more | `breeding 1 cow pair`, then `breed: fed 1/1 cow pair, 1 baby so far, 2 wheat used`: feed n pairs (default 1, up to 8) of adults within 16 blocks with their food (cow / sheep / mooshroom wheat, pig carrot / potato / beetroot, chicken seeds, rabbit dandelion / carrot), walk out of the pen closing the gate, wait up to 10 s for the babies; `breed: no wheat for the cows (2 per pair)`, `breed: no two cows ready within 16 blocks (...)`. `!set autoBreed on` + `!set chorePen x y z`: a chore breeds that pen every 10 minutes while a kind has fewer than 8 adults (docs/dev/food.md "Breeding") |
| `!get <item> [n]` / `!get stop` / `!get status` | front | `getting 16 oak_log: gathering wood` (then the replies of the command it runs): one front door for gather / mine / food / farm, the item decides (`wood`, `oak_log`, `coal`, `iron`, `diamonds`, `stone`, `dirt`, `sand`, `flint`, `beef`, `string`, `wheat`, ...; defaults 16 logs, 8 ore or blocks, 6 food, one harvest of a field); `get: I do not know how to get bread; I can get: ...` otherwise. When the inventory fills during mining, gathering or hunting the bot empties it into `stashChest`, the job's chest, its ender chest (`stashEnder`, with a Silk Touch pickaxe), or a carried shulker box (`stashShulker`), then drops junk; still full: the job ends `inventory full` (docs/get.md); needs walking |
| `!build fill\|clear\|replace\|wall\|floor\|pillar\|file ... [fetch]` / `!build materials [...]` / `!build files` / `!build status` / `!build stop` / `!build resume` | front | `building fill 5x3x5 cobblestone: 75 to place`, then `build fill 5x3x5 cobblestone: done, 75 / 75 placed, 0 skipped in 56 s (80 blocks/min)`: builds from the inventory as a job (bottom layer first, far side first, never on a cell it fills later; temporary scaffold blocks for cells it cannot reach or click, removed again; `buildScaffold`); the throwaway reserve is never built with; missing blocks: `build: ...; need 40 more cobblestone (add fetch to get, craft and smelt them first)` and the bill (what it has, makes and gets; `fetch` runs `!bring`, `!get`, `!craft`, `!furnace`, `!smelt` for it); structure files (`.mcstructure`, JSON layers, Java `.schem`, `.schematic`, `.litematic`, `.nbt`; `!build files` lists them; a Java block with no Bedrock block refuses the file unless `skip unknown`) from `builds/` next to the config file, and the built-in files that ship with the bot (`razkom`, a map art; docs/build.md "Formats"); up to 262 144 blocks, a part at a time, the blocks fetched in batches, scaffold columns up to `buildColumnMax` (6), progress kept in `<config dir>/build/` (`!build resume`; a build running at a restart goes on by itself, `buildResume`); needs walking |
| `!fly <x y z> \| <waypoint> \| <player> \| home \| stop \| status \| box [<slot>]` / `!land` | front | `flying to home (420 blocks, about 23 s; elytra 410/432, 23 rockets (16 in the hotbar), box 64)`, then `landed at 120.4 45 -30.2, 0.8 from the aim (home); 4 rockets, 1 go-around, 19 s`: puts the elytra on in place of the chestplate (back afterwards), takes off from flat ground, climbs with rockets to a cruise height clear of every known column under the line, glides in and lands on the target block with a flare (the touchdown under 0.35 blocks per game tick), goes around when an approach misses (at most `flyGoArounds`); `!fly stop` / `!land` land now on the nearest safe ground; `!fly box <slot>` names the fireworks box; `!fly status` the kit and the rockets a `flyMin` and a 1000-block flight want; a goal it cannot land on (a block in a room, under an overhang) is landed near on a cell it can walk from and walked to (`walked to X`), never in water (docs/dev/flight-landing.md "Choosing a landing near a goal"). `!come` / `!goto` fly by themselves over `flyMin` blocks when `autoFly` is on and the kit is ready (`flying (420 blocks; walking would be ~1 min)`); the rockets at hand need only cover the way (twice the estimate), and a trip that walks says why (`walking to home (612 blocks), not flying: no elytra ...`). The flight kit (elytra, rockets, the fireworks box) is never dropped, stashed or unloaded; `!drop flightkit` drops it (docs/flight.md); needs walking |
| `!craft <item> [n]` / `!compact [kind]` | more | `crafting 4 iron_block (36 iron_ingot, crafting table)`, then `crafted 4 iron_block (36 iron_ingot used) in 0.7 s; crafting table placed and picked up`: the inventory's 2x2 grid, or a crafting table within reach, else the carried one placed next to the feet and dug again (with planks one is crafted first); fewer possible: `crafting 1 iron_block (9 iron_ingot, crafting table; 891 iron_ingot short for 100)`; refusals `craft: no diamond for diamond_block (need 9, have 0)`, `craft: no recipe for elytra I can use (...)`. `!compact`: `compacting 45 raw_iron -> 5 raw_iron_block`, then `compacted 45 raw_iron into 5 raw_iron_block` (raw metals, ingots, gems, coal, redstone, lapis, 9 -> 1). `!unload` compacts a kind first when its chest cannot take the load (`compacted 27 raw_iron into 3 raw_iron_block` before `unloaded: ...`; `compactOnUnload`). Never consumed: tools, armour, food, totems, shulker boxes, the flight kit, `craftReserve` counts. Jobs (`!stop` ends them); needs walking (docs/crafting.md) |
| `!nether` / `!overworld` / `!portal [status]` | more | `going to the nether (portal 9235 151 15856)`, then `in the nether at the portal 1154 118 1982 (left through 9235 151 15856), 4.1 s in the portal`: through the overworld's `portal` waypoint, else the nearest portal block within `portalRadius` (64): walks in front of it, steps in, waits for the server (about 4 s), records both ends as the `portal` / `nether_portal` waypoints and steps out. `!overworld` goes back through `nether_portal`. No portal known: `nether: no nether portal known in the overworld: ...` (`!portal build` makes one). `!portal` shows the dimension, both waypoints, the last change and the portals it knows; `!portal build ...` then `!portal yes` builds and lights one (docs/nether.md "Building a portal"). Outside the overworld: no night shelter or sleeping, home is not walked to, `!top` refuses in the Nether, lava is kept 2 blocks off, fire is escaped (docs/nether.md); needs walking |
| `!explore [radius] [now]` / `!explore stop` / `!explore status` | front | `exploring r=128 around home (10 64 3)`, then `explore r=128: 14 cells visited (2 over water), 312 new chunks cached; remembered there: 2140 ores, 9 forests, 2 herds, 0 containers; 3 min 5 s`: walks the 16-block squares within the radius (default `exploreRadius` 128, 16..1024) of home, else of where it is, nearest first, wherever the view would show ground the world cache does not know yet; skips squares over water or lava; eats first when food or health is below 14; at night without a chestplate only with `now`; a job; needs walking and the world cache (docs/explore.md). `!mine <ore> n` also branch-mines when it knows no such ore: `branch mining iron_ore: none known, digging down to y 16 (...)`, a staircase to the ore's best Y (`mineBranchY`), a tunnel with 16-block branches every 3 blocks, then back to the surface and home (docs/mining.md "Branch mining") |
| `!unload [all]` / `!stock [item]` / `!chests [scan \| unreachable \| clear [all\|unreachable] \| label x y z <text>\|none]` | front (unload) / more | `unloading 8 stacks into 5 known containers`, then `unloaded: 128 coal -> chest 3 -60 -2, 176 cobblestone -> double chest -3 -60 -1, 32 dirt -> barrel 0 -60 -4; kept 16 cobblestone, 1 iron_pickaxe, 5 bread`: each stack goes to a chest that holds the item, else one labelled for it (`!chests label x y z ores`), else the emptiest unlabelled one; food, tools, armour, 16 throwaway blocks and one empty shulker box stay (of harvested crops only `foodReserve` (64) food in all and `seedReserve` (32) of each seed kind); chests full: an empty shulker box from the box chest is filled and stored there. `!stock coal` (`coal: 20 in chest 3 -60 -2`) and `!chests` answer from memory; `!chests scan` reads every container within `homeChestRadius` of home not read in the last 10 minutes, only those within `homeChestWalk` (32) blocks of walking (`0` = radius only), at most 64 per scan (`chests: 181 within 16 blocks, 140 reachable within 32 path blocks, read 64 (76 pending: the home chore reads them next), 41 unreachable, in 95 s`), the unreachable ones remembered for an hour and listed by `!chests unreachable`; `!chests clear` forgets everything. With `autoUnload` on (default) the bot unloads by itself when idle at home with more than 8 stacks (docs/home.md); a full chest is boxed (`boxed 27 stacks of cobblestone from chest 98 64 -49 into a shulker (box from chest 100 64 -47)`), `bot_loot` boxes (`keepBoxName`) are emptied and kept (`kept 2 bot_loot boxes`), `!boxes` lists spares and named boxes; needs walking |
| `!bring <item> [n] [to <player>\|home]` / `!bring stop \| status` | front | `bringing 64 torches to Steve (from 2 chests)`, then `brought 64 torches (from 2 chests)`: takes stored items out of the chests at home by the chest memory (carried items count first; nearest chest first; half a shulker box or more of the item comes as whole boxes, less is taken out of a box next to the chest and the box goes back, the reply says which; `only 8 known: 12 short`) and walks to the player (come's walk, within 2 blocks); `home`: carried home; the console or a player who is not online: home when within 64 blocks, else refused (from the ender chest: kept where the bot stands); a second `!bring` waits behind the running one. `!get` never takes from chests (but a bow and arrows); with enough in stock its reply names `!bring` (`getSuggestsBring`). A job; needs walking (docs/home.md "Bring") |
| `!cook` | more | `cooking 4 beef`, then `cooked 4 cooked_beef in the furnace at 7 -60 3 (41 s, fuel 1 coal); food carried 32 points`: furnace or smoker within 16 blocks of home (`cook: no furnace or smoker within 16 blocks of home`, `cook: no fuel (...)`) |

`!status` names what the bot is doing when it can walk: `behaviour idle`, `guarding r=16`, `following Steve`,
`fighting zombie`, `fleeing`, `walking to 10 -60 3`, `returning home`, `going to the shelter`,
`sheltered`, `gathering 3/8 logs`, `paused (...)`; a second line lists the jobs with their times:
`processes: [active] walking to 10 -60 3, 31 blocks of walk left, eta 6 s; [paused] gather 3/8 logs
(paused, 1 tree)`. PvE details: docs/pve.md; jobs, priorities and settings: docs/processes.md. The afk task adds
`blacklist <n>` (goals, logs and cells the bot skips for now, docs/dev/pathfinding.md "Blacklist") and `waypoints <n>`
(docs/waypoints.md).

Everyone else is ignored (logged as "not an owner"). Truth-pack lines (`@truth ...`), json/system
messages and the bot's own echo are never taken as commands.

#### Chat style: colour, multi-line help, /tellraw

Off by default (docs/chat-style.md, decision 0050). Turn it on in game, in this order, after each step looks right in
your client:

1. `!colors`: a specimen of the colours and the headed layout, plus which route replies take. If you see
   `§` characters or run-together lines instead of colours, stop here: your client does not draw them.
2. `!set chatColor on` (coloured replies), `!set chatLines on` (`!help` / `!set` as a few headed blocks).
3. `!set chatVia me` (replies as `/me`: `* Bot text`, works without operator rights), `say` (`[Bot] text`, operator) or
   `tellraw` (no name in front, operator). The first reply after the switch (or after a restart with a route on) is the
   test: if the server refuses the command, the same text goes out as chat and the bot says in chat that it was refused
   and why (`chatVia tellraw: refused by the server (commands.generic.permission.selector), so replies stay in chat ...`).
   Make the bot an operator and type `!colors`: that tries the route at once (otherwise it retries by itself after a
   minute, quietly). Making the Realm bot an operator is your decision; nothing depends on it. Try them and keep the one
   whose look you like; whether one avoids the `####` masking of digits is not known yet.

The settings live in `settings.json` in the config folder (`~/.bedrockbot/settings.json` on a Mac) and apply to the
next reply (no restart). A server limit worth knowing: a chat message over about 510 BYTES is dropped silently and a
command of 511 bytes or more disconnects the bot (a colour code is 2 bytes); the bot keeps every message to 480 bytes
(docs/chat-style.md "Limits").

### Death, respawn and home

When the bot dies it presses respawn after `--respawn-delay` (2 s) and walks back to `--home` (not while the night
shelter is wanted). On BDS it is back on its feet about 1.5 s after the death and home again from 8 to 24 blocks away
within 4 to 7 s. Deaths are counted in the metrics (`deaths`, `deaths.<cause>`). How it works: dev/runbook.md
"Respawn".

### Night safety

With `--shelter` the bot walks to the shelter at dusk (time of day 12000) when it is more than 1 block from the
shelter block's centre, and back home at dawn (23000). A shelter it cannot reach is logged
(`night: shelter unreachable (...); staying put, retry in 60 s`): the bot stays where the attempt ended, tries again
after 60 s, at most 3 times a night, then gives up until the next dusk (`night.unreachable` in the metrics).

**An open shelter is not safe:** on easy with zombies around, the bot reached its shelter in 4.4 s but the zombies
followed it through the open doorway and killed it there. Use a shelter the mobs cannot enter. How it works:
dev/runbook.md "World clock and night safety".

### Files

- `bot/logs/disconnects.jsonl`: one line per session end: `ts`, `username`, `server`,
  `gameVersion`, `reason`, `kind` (`kick`, `closed`, `error`, `ping`, `timeout`, `version`,
  `client`), `kick` (`{reason, message}` from the server's disconnect packet), `willReconnect`,
  `retryInMs`, `spawnedMs`.
- `bot/logs/metrics.json`: rewritten every `--metrics-interval` and on exit (Operations).
- `<config dir>/waypoints/<server id>.json` (afk task): the waypoints of one server, e.g.
  `%LOCALAPPDATA%\bedrockbot\waypoints\127.0.0.1_19132.json` or `realm-<name>.json`; in memory
  only with `--no-config` (docs/waypoints.md).

## Realm join (you do this)

Only you run this: it signs in to a Microsoft account and connects to a public service. It works on a real Realm
(game 1.26.60: a 24-hour stay, decision 0004). Statements marked *unverified* come from reading bedrock-protocol's
source, not from a measurement.

To keep the bot running on a server machine (a launchd agent on macOS, a systemd user unit on Linux), see
`deploy/README.md`; the sign-in and loading the service stay with you. That machine runs the bot from its own clone
(`deploy/`), updated by `pnpm deploy:server` with `BEDROCKBOT_DEPLOY_HOST` set to its ssh host, which lints and tests
before it restarts the bot, so work in your own checkout cannot break a running stay.

### Prerequisites

1. **bedrock-protocol at or after PR #839**: done. `bot/package.json` pins npm 3.61.0, which contains it
   (docs/decisions/0004-protocol-pin.md). Check with
   `pnpm --filter bot exec node -e "console.log(require('fs').readFileSync(require.resolve('bedrock-protocol/src/client/auth.js'),'utf8').includes('dns.promises.lookup'))"` (prints `true`).
2. **Game version equal to the Realm's**: a Realm runs the current release (26.60 = `1.26.60`; 1.26.61 to 1.26.65
   speak the same protocol, 2225). `1.26.60` is the bot's default (docs/versions.md). There is no ping for a Realm,
   so the bot cannot compare versions before joining. A mismatch shows up as a kick (`outdated_client` /
   `outdated_server`) on BDS; on a Realm it is *unverified*, and a Realms API error is possible. With no pinned
   version the bot then tries its next version (1.26.70) once, 1 s later; with a pinned one, or when every version
   was refused, the kick is not retried (exit code 3). `pnpm update:check` (Operations) tells you when a newer game
   version is out; run the playbook (`tools/bump-version/playbook.md`) before rejoining.
3. **A separate Microsoft account that owns Minecraft Bedrock**, invited to your Realm and with the
   invite accepted (or use `--realm-invite <code>`). You sign in once through the device-code flow.
   The token cache lives outside the repo; the bot never sees a password.
4. **Keepalive**: the AFK task nudges every 240 s (`--nudge-interval`). Verified: 6 h 14 min on the
   Realm without a kick. The idle kick with nudges off is still unmeasured (community figure
   10 to 15 min); measuring it is optional (below).
5. **Reconnect**: on by default (backoff 1 s doubling to 60 s, 20 % jitter). Each attempt signs in
   from the cache and asks the Realms API for the join address again. Verified after a signalling
   service shutdown (back in 1 s) and after a kick (back in 9 s). *Unverified across a Realm restart
   and a game update.*
6. **Tell everyone who plays on the Realm** that a bot account is there. Minecraft's EULA and Usage Guidelines
   say nothing about bots or automation; tools are allowed as long as they do not look official.

### Commands to join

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
one Realm selector, and `"target": "realm"` in the config file. What the bot sends to the Realms service:
dev/runbook.md "Realm connection options".

**First run**: the bot logs `Microsoft sign-in needed: ... https://www.microsoft.com/link ...
<code>`. Open the page, enter the code and sign in **with the bot's account** within 15 minutes
(device codes expire; the attempt is abandoned after 15 min with `no Realm sign-in/join within
900000 ms` and retried). Token files then appear in the profiles folder and later runs do not
prompt (*refresh lifetime unverified*; 8 h verified). To sign the bot out, stop it and run `pnpm bot:signout`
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
  redacted)`, `joining realm ...`, then `spawned as <gamertag>` (about 10 s after the sign-in).
- `bot/logs/disconnects.jsonl`: one line per session end with `reason`, `kind`, the server's
  `kick` (`{reason, message}`) and `spawnedMs`. `bot/logs/metrics.json` (or `/metrics`): uptime,
  reconnects, kicks by reason, deaths.
- `bot/logs/realm-*.jsonl.gz`: every packet; the `login` packet (identity chain and tokens) is
  replaced by `[redacted]` and stores no bytes. It still contains gamertags, XUIDs and
  chat of everyone on the Realm: keep it private (bot/logs is git-ignored) and delete it when done. It grows about
  45 MB an hour gzipped (about 1 GB a day): use `--no-record` for stays of several days unless you need the packets.
- The world spawn of a Realm may be unlit: expect a death soon after the first spawn. The bot presses respawn by
  itself and walks back to `--home`.
- A client's profanity filter can mask digit runs as `####` in the bot's replies (`!pos`, `!home`); the text the
  server has is intact. Turn the filter off in your client's settings if it matters.
- A health port that is taken is fatal (exit 2), so two bots never share one `/metrics`: give each bot its own
  `--health-port` (for example 9464 for a local bot, 9465 for the Realm bot).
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
  | `Signal connection closed unexpectedly (Unexpected server response: 404)` | the regional signalling host answers 404; the pnpm patch falls back to the default host by itself (dev/runbook.md "Realm connection options") |
  | `Signal connection closed (1001): Signaling server instance is shutting down` (kind `error`) | the signalling service restarted, which also ends the game session; the bot is back about 1 s later |

  Run with `--log-level debug` for bedrock-protocol's connection log, and `DEBUG=minecraft-protocol,nethernet`
  for signalling and WebRTC details (prints no tokens as far as read; still keep it private). Never add
  `prismarine-auth` to `DEBUG`: its debug lines print the access and refresh tokens.

### Measuring the Realm idle kick (optional)

1. Join with nudges off: `pnpm bot:realm -- --nudge-interval 0` (the AFK task still sends one
   standing input right after spawn, like a real client). Do not move the bot from your own client.
2. Wait. When the kick comes, `disconnects.jsonl` records `kick.reason` (on BDS it was
   `kicked_for_idle` with an empty message), and `spawnedMs` is the idle time plus about one
   second. With `--no-reconnect` the bot exits 1 instead of rejoining.
3. If nothing happens within 30 minutes, record "no kick within 30 min".
4. Then run with the default 240 s nudge (or half the measured kick time, whichever is shorter)
   for at least twice the measured time: `metrics.json` must show `kicks.total` 0.

Write the result into decision 0004 ("Open points: the Realm").

### What is not known yet

- Whether the Realms API or the server refuses a wrong game version first, and with what message.
- The Realm's own idle kick with nudges off (with the 240 s nudge: no kick in 6 h 14 min).
- Reconnect across a Realm restart and a game update, and your own client joining or leaving.
- How long the cached tokens stay valid before a new device code is needed (8 h verified).
- Whether `/tell` (update whispers) works for a bot that is not an operator on a Realm; the notifier also logs.
- How the Realm passes on the chat style (decision 0050): operator rights for `/tellraw`, `§` codes and new lines.

The list with the details: decision 0004 "Open points: the Realm".

### The Realm as a test server

With cheats on and the bot an operator, the bot runs test trips again and again by itself: it teleports
to the start, gives itself its kit back, heals, runs the trip as you would type it, records the run, and after a death
respawns, re-kits and teleports back (decision 0075). Everything is behind the `testMode` setting (default off); with
it off nothing changes and no command is ever sent.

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
| `!test cavestart [n] [from <x y z \| wp>]` | n runs (default 1, up to 50): /tp to the start (default: where the bot is now), `!fly cave_start` |
| `!test cave [n]` | /tp to the `cave_start` waypoint, `!fly cave_end` |
| `!test route <prefix> [n] [noshortcut]` | /tp to `<prefix>_start`, `!fly route <prefix> [noshortcut]` (docs/dev/flight-caves.md "Cave flight") |
| `!test goto <x y z \| wp> from <x y z \| wp> [n]` | /tp to the start, `!goto <goal>` (walks, or flies over `flyMin` with `autoFly`) |
| `!test mobs <set> [n] [<s>s] [force] [bare] [keephealth] [keepfood] [health N] [food N]` | at least 150 blocks from home, n runs of a mob set summoned around the bot under one name tag, each until they are dead, the bot dies or `<s>` (60) seconds; only its own mobs are removed, at the end and on `!test stop`. `force`: a creeper set under mobGriefing; `bare`: the hotbar's swords and axes move into the main inventory for the series (a free slot, else in exchange with a stack that is no weapon) and back to their slots at its end (in exchange with whatever took the slot), so the floors for a bot without a blade (the elytra flee first) run; `keephealth` / `keepfood`: each run starts at the health / food the bot has, `health N` / `food N`: brought down to N first (hunger, then `/damage` with a cause armour does not soften) ([pve.md](pve.md) "`!test mobs`": the sets and what a good run prints) |
| `!test inv <full \| early \| split \| rockets \| fullbar>` | save the inventory, clear the slots a command can give back exactly and fill them with a preset, so the bot's chore that makes room in the inventory can be watched; gear, the elytra, boxes, items with NBT and the food stay in place ([inventory.md](inventory.md) "Test presets"). While the save waits nothing is unloaded, deposited or stashed, the food chore restores first, and after 10 minutes the bot restores on its own ("While a save waits") |
| `!test inv restore [sweep]` / `!test inv status` | the saved inventory back, the preset's items the room chore boxed taken back out of the boxes (`took back out of the boxes ...`) (`sweep`: the items on the ground within 8 first; during a fight it waits up to 3 minutes for the guard to hand back, and says so); what the room chore did since the preset and when the bot restores on its own |
| `!test cmd </command ...>` | one slash command sent as the bot, its answer said back (`test cmd: ok (1): commands.replaceitem.success.entity`): for a check that needs a state no chat command makes, such as an elytra with a set wear on the back in the air. Needs `testMode` and the bot's operator rights like a run. Never sent: commands that change players, their rights or the server (`/op`, `/deop`, `/kick`, `/ban`, `/permission`, `/allowlist`, `/ability`, `/stop`, `/save`, `/changesetting`, `/transfer`), also not as the command an `/execute ... run` ends in |
| `!test stop` | end the run in progress (the flight lands first) and start no more |

The first reply of `!test inv ...` comes before the command returns, so the panel's command box shows it (`test inv
early: started; the plan line follows in chat`, or the refusal); later lines are in the panel's chat. Every refusal is
one INFO line in the log: `test inv: refused: test inv: not now: guard has control`.

Cave flight runs need `!set flyCave on` (else the underground is walked; the start line says so). Each run ends at the
trip's own end line (`arrived at ...`, `landed at ...`, `fly: the corridor to ... failed ...`) once the bot is idle; a
chat line per run (`test cave 2/5: arrived in 41 s; damage 2.5, flown 82%, 1 bail-out`) and a summary at the end
(`test cave: 4/5 arrived, 44.2 s a run, damage 6.5, 1 death, flown 79%, 2 bail-outs; ends arrived 4, died 1`).

**Before every run** the bot heals (`/effect instant_health` and `/effect saturation` if health or food is short),
takes its kit back (`/replaceitem` into an empty armour or offhand slot, `/give` for the rest; a worn slot holding
something else, such as the elytra in place of the chestplate, is never overwritten), puts a fresh elytra in the slot
of one with fewer than 250 uses (enough for a run of about 3 700 blocks: the takeoff refuses a trip its elytra does
not cover), except one with Mending, which is kept and noted (a fresh one has no enchantments; `!mend elytra` mends
it), teleports to the start (`/tp`) and waits for the ground to load. **In a run**: `/effect instant_health` below
14 health; less than 2 blocks of progress for 60 s ends the run as `stuck` and teleports back; 600 s is a run's time
limit. **After a death** (in testMode): the respawn as always, then the kit back and the /tp to the run's start; while
a series runs the walk home after the respawn is skipped. Outside a series a death gets the kit back only (the walk
home goes as before).

**Settings** (`!help settings`, group `test`): `testMode` (off), `testKit` (`start`: what the bot carried when the
series began, shulker boxes left out; `file`: `tests/kit.json`; or a list such as
`!set testKit diamond_chestplate @chest, elytra, firework_rocket 64, cooked_beef 32`).

**Files** on the bot's machine, in `tests/` next to `settings.json` (`~/.bedrockbot/tests/` on the Mac,
`%LOCALAPPDATA%\bedrockbot\tests\` on Windows; env `BEDROCKBOT_TESTS_DIR` overrides): one file per series,
`<yyyymmdd-hhmmss>-<series>.jsonl`, one JSON line per run and a `summary` line (the fields: dev/runbook.md "Test
harness internals"). `kit.json` (for `testKit file`): `["diamond_chestplate @chest", "elytra",
"firework_rocket 64"]`.

**When it fails:** `the test harness needs cheats on and the bot op'd`: turn cheats on and make the bot an operator,
then `!test op`. A run that ends `stuck` or `timeout` is teleported back and the series goes on.

## Operations

### Health endpoint and metrics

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

### Debug map and world cache

With `--health-port`, a walking task (`--walk`, `--home`, `--shelter`, gather) also serves:

- `GET /map`: a page (no dependencies) that draws the remembered chunks top-down (colour by surface
  type, shade by height; chunks that are only remembered fade toward pale grey with age, loaded ones outlined), the
  bot and its trail, the last goto's goal (and its path), entities (players, hostiles, passive mobs, items), home,
  shelter and waypoints when the task's status has them. Refreshes every second; drag to pan, wheel to zoom, "follow"
  re-centres.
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

### Event history

The bot records what it does (connections and kicks, deaths, fights, jobs and why they failed, items,
chests, low resources, owner commands) in `<config dir>/events/<server id>/YYYY-MM-DD.jsonl` (UTC
days, one JSON event per line), next to the world cache (decision 0059). `!set eventsDays` (default 14) and
`!set eventsMaxMb` (default 64) bound it; env `BEDROCKBOT_EVENTS_DIR` moves the root,
`BEDROCKBOT_EVENTS=0` keeps it in memory only (also the case with `--no-config`). Deleting the
directory is always safe. With the panel on, `GET /api/events?min=notable` and
`GET /api/events/summary?hours=8` answer behind the panel's sign-in (a signed-in device, or the token as a Bearer). Details: docs/events.md.

### LAN control panel

With `--health-port` (or `panel.port`) the same server also serves the control panel; details,
what it exposes and the safety rules: docs/panel.md.

| Item | Value |
|---|---|
| Page | `GET /`: the sign-in page until this browser signs in; then the Now strip (where, the job, health and food, Pause and Stop), the alert slot, the map with the command bar, and Activity, Items, Settings and Advanced; every action opens one preview with the exact command (docs/panel.md "Layout"); a command runs with the signed-in person's role |
| API | `GET /api/state` (JSON, polled every 2 s); `POST /api/cmd` `{"text":"!wp set base"}` -> `{"ok":true,"replies":[...]}`, 5 per second (429 beyond) |
| Config | `panel.host` (default `127.0.0.1`; `0.0.0.0` = the LAN), `panel.port` (default `healthPort`; another port keeps `/metrics` open on 127.0.0.1 without a sign-in), `panel.token` (optional: the scripts' route and the recovery link; `pnpm config:init` writes a random 24-character one and prints it once; env `BEDROCKBOT_PANEL_TOKEN` wins) |
| Auth | every path except `/healthz` and the sign-in page needs a signed-in device, on the loopback as on the LAN: each browser signs in once with a code (`!panel login <code>` in the game, by Discord, or approved from a signed-in device; docs/panel.md "Sign-in"). Scripts send `Authorization: Bearer <token>` while `panelTokenLogin` is on (the default); `/?token=<token>` in a browser is the recovery link that makes it an owner's device |
| Never | port-forward it or expose it beyond the LAN; it can make the bot walk, fight and quit |

```sh
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:9464/api/state | head -c 400
curl -s -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" -d '{"text":"!status"}' http://127.0.0.1:9464/api/cmd
```

### Update check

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

The bot refuses to log in when the server advertises a protocol (each game version has its number) that none of its
versions speaks (`kind: version` in `disconnects.jsonl`, exit code 3, never retried). With a pinned version that is
any protocol other than the pinned one's; with `auto` it picks the version of the protocol the server advertises. It stops reconnecting when the server answers
`outdated_client` / `outdated_server` (or `play_status failed_client/failed_spawn`). With no ping (a Realm) and
`auto`, it first tries each version not refused yet, once, 1 s apart (docs/versions.md). What to do: run a server
of a version the bot speaks, or update the bot (`pnpm update:check`, then `tools/bump-version/playbook.md`).

How it works: [dev/runbook.md](dev/runbook.md) and [dev/versions.md](dev/versions.md); decisions 0004, 0007, 0059,
0075.
