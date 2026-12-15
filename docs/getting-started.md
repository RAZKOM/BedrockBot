# Getting started: from a fresh clone to the first commands

This guide is for someone who has never run the bot. It takes about 10 minutes on a machine that has Node and
Docker, most of it downloads. The [runbook](runbook.md) has every option; this page has the path that works first
time, and where a newcomer usually stops.

## What you need

| What | Why |
|---|---|
| **Node 24 or newer** (`node --version` prints `v24...`; `.nvmrc` says 24) | the bot is TypeScript that Node 24 runs directly, with no build step |
| **pnpm through corepack** (`corepack enable`, once per machine) | the repository pins one pnpm version in `package.json`; corepack fetches it from the npm registry the first time, so that first call needs the network |
| **git** | to clone |
| **Docker Desktop**, Linux containers (only for the local test server) | `pnpm bds:up` runs Bedrock Dedicated Server (BDS) in a container; skip it if you point the bot at a server you run yourself or at a Realm |
| about 1 GB of disk | node_modules is about 400 MB, each BDS download about 100 MB |
| on Windows, a short clone path (`C:\code\BedrockBot`) | pnpm's files under `node_modules` reach about 200 characters below the clone; past Windows' 260-character limit the install fails |
| Minecraft Bedrock on any device (optional) | to see the bot and type to it in chat; without it you can still command it from the server console or the panel |

## Install

```sh
git clone <this repository> BedrockBot
cd BedrockBot
corepack enable
pnpm install          # about a minute; applies the patches under patches/ to two libraries
pnpm bot:check        # checks Node, pnpm, the install and the patches; it says what to fix
```

`pnpm bot:check` (also `node bot/src/doctor/cli.ts`) never changes anything and never contacts any outside
service. Run it again after each step below; each problem it finds has a one-line fix under it.

## Before the first start

`pnpm config:init` writes a commented config file **outside the repository** and prints the control panel's
token once:

- Windows: `%LOCALAPPDATA%\bedrockbot\config.json`
- macOS and Linux: `~/.bedrockbot/config.json`
- elsewhere: `pnpm config:init --path <file>` and start the bot with `--config <file>` or `BEDROCKBOT_CONFIG=<file>`

It refuses a path inside the repository, because the file names your account and holds the panel token. Edit
two things in it:

1. **`owners`**: your gamertag (or `"xuid:<id>"`). Owners may use every command; the server console counts as
   an owner unless `"consoleOwner": false`. The example's `YourGamertag` matches nobody. Friends you let command the
   bot go in the `members` setting later (`!set members Alex, Sam`): they may use everything but the settings and a
   few owner's commands; everyone else only `!help`, `!status` and the other read-only commands
   ([commands.md](commands.md) "Who may do what").
2. **`host` / `port`**, if the server is not the local test server on `127.0.0.1:19132`.

`"walk": true` is already in the example: it turns on the movement stack. Without it the bot stands where it
spawns, and `!come`, `!goto` and `!get` answer `come needs a task that can walk`. The command-line flag `--walk`
does the same. With no config file walking stays off for a local server (on for a Realm): the AFK soaks and the
keepalive test run `--task afk` that way to measure the keepalive alone, and there is no flag to turn it off again.

Settings you change in the game with `!set` are saved in `settings.json` next to the config file; the world
cache, the event history and the waypoints live there too. Nothing the bot writes goes into the repository
except logs under `bot/logs/`, which git ignores.

Then:

```sh
pnpm bot:check            # the config, the owners, the panel, the secret files (present or not, never read)
pnpm bot:check --ping     # also sends the server one UDP ping and compares its game version with the bot's
pnpm bot:check -- --walk --health-port 9464   # the flags you start the bot with: read as pnpm bot:afk reads them
```

`pnpm bot:check` takes every flag of `pnpm bot:afk` and merges them with the config file the way the bot does
(a flag wins), so pass the ones you start the bot with: without them it reports what the config file alone gives.

A good setup ends with `ready: start the bot`; warnings are worth reading but do not stop the bot. A line like

```
  WARN  owners        still the example's "YourGamertag"
                      fix: replace it with your gamertag in "owners" in <your config file>
```

says what is wrong and the fix. The exit code is 0 when nothing failed, 1 otherwise, so a script can run it.

## Pick a server

The bot is a network client, like the game. Which servers it can join:

| Server | Works? | How |
|---|---|---|
| The local test server (BDS in Docker) | yes, the tested path | `pnpm bds:up`, below |
| A BDS you run yourself | yes, in offline mode only | `server.properties`: `online-mode=false`, `allow-list=false`; config `host` and `port` |
| A Realm | yes, with a separate Microsoft account | `pnpm bot:realm`, below |
| A world hosted from the game ("Visible to LAN players") | no | such a world checks every joiner's Xbox sign-in; the bot signs in only for a Realm |
| A public server or someone else's | no | not tested, and joining with a bot may break their rules |

### The local test server

```sh
pnpm bds:up        # bds-dev: BDS on udp/19132, a flat world, offline; the first run downloads BDS (about 2 min)
pnpm bds:logs      # its log, if it does not come up
pnpm bds:down      # stop it; the world is kept under docker/data/dev
```

`pnpm bds:up` ends with `bds-dev: Server started (...) on udp/19132`. Without Docker it says
`docker not found` and what to install. The world is flat and peaceful, cheats are on, and every player is an
operator, so it is a safe place to try commands. Join it from the game with *Add Server*, address `127.0.0.1`
(or the machine's LAN address from another device), port `19132`.

### A BDS you run yourself

The bot joins only servers in offline mode (`online-mode=false`): it does not sign in to Xbox Live for a
server. BDS refuses to start with `allow-list=true` in offline mode, so the allow-list must be off too.

**What that means for safety:** on an offline server anyone who reaches the port can join under any name,
including an owner's name, and then command the bot. Run it only where you control who reaches it (your own
machine or your LAN behind a router), never on a port forwarded to the internet. `pnpm bot:check` says so when
`host` is not this machine.

### A Realm

A Realm needs a separate Microsoft account that owns Minecraft Bedrock and was invited to the Realm. Put the
Realm into the config file once (so nothing private is typed on a command line):

```jsonc
"realm": { "realmName": "Your Realm", "accountName": "bot" },   // or "realmInvite" / "realmId"; accountName is a label, not the gamertag
"owners": ["YourGamertag"]
```

and start with `pnpm bot:realm` (or `pnpm bot:realm -- --health-port 9464`). Only that command line selects
the Realm; a config file alone cannot, so a test or a script never signs in by accident.

**The sign-in, as the code does it** (not shown here run against the service): the first run logs
`Microsoft sign-in needed: To sign in, use a web browser to open the page https://www.microsoft.com/link and
use the code XXXXXXXX ...`. Open the page on any device, enter the code and sign in **with the bot's account**
within 15 minutes (a code expires; the bot gives up the attempt after 15 minutes and tries again). The bot never
sees a password. The tokens are cached in a profiles folder outside the repository
(`%LOCALAPPDATA%\bedrockbot\profiles`, or `~/.bedrockbot/profiles`; `realm.profilesFolder` moves it, never
into the repository), and later runs do not ask again. To sign the bot out, stop it and run `pnpm bot:signout`.
`pnpm bot:check` says whether the cache holds files for your `accountName` (by file name only), who else can
read the folder, and whether it lies in a synced cloud folder.

Tell everyone who plays on the Realm that a bot account is there. More: runbook "Realm join (you do this)".

### What the bot can do with its account

Read from the sources the bot runs (prismarine-auth 3.1.1, bedrock-protocol 3.61.0 with the repository's patch,
prismarine-realms 1.6.0), not measured against Microsoft's services. What the sources cannot show is marked
*not verified*.

**What is cached.** One plain JSON file per kind of token, named `<6 hex characters of sha1(accountName)>_<kind>-cache.json`.
They are not encrypted: whoever can read them can use them. A Realm join writes five:

| File | What it holds |
|---|---|
| `live` | the Microsoft sign-in: an access token and a **refresh token** for one scope, `service::user.auth.xboxlive.com::MBI_SSL` (an Xbox Live sign-in ticket), issued to the title id of Minecraft for Nintendo Switch. The refresh token is the long-lived secret: it gets new tokens without a code |
| `xbl` | Xbox Live user, device and title tokens, and one Xbox Live service token (XSTS) each for the Realms service, Minecraft multiplayer and PlayFab (Minecraft's player-data service) |
| `bed` | the identity chain Minecraft's sign-in service signed for the game login |
| `pfb` | a PlayFab session for Minecraft's PlayFab title, with the account's PlayFab profile |
| `mcs` | a Minecraft services token, used to open the connection service (signalling) |

No password is asked for or stored: prismarine-auth's password sign-in is used only when a password option is
given, and the bot never gives one.

**What they allow.** What the code does with them: list the Realms the account is a member of and get a Realm's
join address, sign the game login, open the signalling connection (which hands out relay servers for the
connection), and then play as that account: chat, move, and everything the account may do on that Realm (an
operator account can run commands there). A copy of the files lets anyone do the same, and with the refresh
token keep doing it without a new code. The same Xbox Live sign-in can also ask for tokens for Xbox Live's
other services (profile, friends, messages); the bot never asks for them (*not verified* what those would allow).

**What they do not allow, as far as the sources show.** The tokens are issued for an Xbox Live sign-in only, not
for mail, OneDrive files, the Microsoft account's settings, its password or payment methods, which need other
scopes; nothing in the code calls such a service. *Not verified*: whether a copied refresh token can be traded
for other scopes, and whether the Minecraft or PlayFab tokens can spend Minecoins or Marketplace items the
account holds. So give the bot an account with no payment method, no Minecoins and nothing else you would miss.

**The hosts the bot contacts for the account.** You open `microsoft.com/link` in your own browser; the bot does not.

| When | Hosts |
|---|---|
| the sign-in with a code, and a token refresh | `login.live.com` |
| when a cached Xbox Live token has run out | `user.auth.xboxlive.com`, `device.auth.xboxlive.com`, `title.auth.xboxlive.com`, `xsts.auth.xboxlive.com` |
| each join | `pocket.realms.minecraft.net` (the Realm list and the join address), `multiplayer.minecraft.net` (the identity chain), `authorization.franchise.minecraft-services.net` (the multiplayer token), `20ca2.playfabapi.com` (only when the cached services token has run out) |
| each connection | `signal.franchise.minecraft-services.net`, or `signal-<region>.franchise.minecraft-services.net` when that name is in DNS, then the relay servers it names and the Realm itself |

The update check (runbook "Update check") and Discord, when on, use no account token.

**Who can read the files.** On Windows the default folder takes the ACL of `%LOCALAPPDATA%`: you, SYSTEM and
Administrators. On macOS and Linux the bot makes a missing folder with mode 0700 (you only); prismarine-auth
writes the files themselves with the default mode (0644 under the usual umask), so the folder is what keeps
other users out. A folder made before the bot did this, or by hand, can be 0755: `pnpm bot:check` warns, with
`chmod 700 '<folder>'` as the fix, and on Windows with an `icacls` line that removes the other readers (it only
reads the ACL; it never changes it). It also warns when the folder lies in OneDrive, iCloud Drive (on macOS
also `~/Desktop` and `~/Documents`, which iCloud may upload), `~/Library/CloudStorage`, Dropbox or Google Drive,
found from the path alone. It cannot see other sync tools or backups: a backup of your home folder copies the
files too. An administrator (or root) can read them anyway. Never share a log made with `DEBUG=prismarine-auth`:
that library's debug output prints the tokens.

**Signing out.** Stop the bot, then `pnpm bot:signout` (or `pnpm bot:signout -- --account <label>` for another
label): it lists the account's token files by name, asks, and deletes them (`--yes` skips the question). That
ends the sign-in on this machine only. A copy made before keeps working until Microsoft ends it; if one may have
leaked, sign the bot account out at its Microsoft account page or change its password (*not verified* that this
ends these tokens).

## Start the bot

```sh
pnpm bot:afk -- --walk --health-port 9464
```

Within a few seconds it logs `spawned as AfkBot (runtime id ...)` (`AfkBot` is the offline name; config
`username` changes it). `http://127.0.0.1:9464/healthz` answers `{"ok": true, "state": "spawned", ...}`.
When nothing answers it logs once, before it keeps retrying:

```
no server answers at 127.0.0.1:19132: start it (the local test server: pnpm bds:up), check --host / --port (config "host" / "port"), or run pnpm bot:check --ping
```

Stop it with Ctrl+C or `!quit` (a clean disconnect, exit code 0).

## The first commands

Type these in the game's chat as an owner, or from the server console with `pnpm bds:cmd say !status`. The
replies below are from the local test server.

| Command | What happens |
|---|---|
| `!help` | `front door: go: !follow (follow a player; default you), !come (walk to you, ...)`: the nine commands most owners need. `!help all` lists every command, `!help come` explains one. |
| `!status` | `status: up 13s, session 11s, reconnects 0, kicks 0, pos 0.50 -60.00 0.50, ...`: what runs, what waits, where it is. |
| `!come` | `coming to <you>`, then `here (<you>)` a few seconds later, next to you. |
| `!pos` | its feet position. |
| `!home set` | the point it walks back to after a death and at dawn. |
| `!get 8 oak_log` | the front door for work: it decides to gather, mine, hunt or farm. |
| `!stop` | stops every command and chore it is running; for 5 minutes it starts nothing by itself (`!resume` ends the wait). |
| `!quit` | `bye (quit by <you>)`, and it disconnects. |

The bot sends at most 8 chat lines in 10 seconds, so that it never floods the chat. Replies past that wait their
turn and arrive a few seconds later, the lines of one command joined with ` | `; only past 16 waiting does it drop
lines, and then says `(3 lines dropped: too fast)`. The full list is in [commands.md](commands.md); `!help` in the
game is always current.

## The control panel

With a health port (`--health-port 9464` or `"healthPort": 9464`) the bot serves a control panel: a map,
what the bot is doing and what happened, the jobs queue, the inventory and storage, and the settings. Open
`http://127.0.0.1:9464/`: the page shows a six-digit code. Whisper it to the bot from the game,
`/tell <bot's name> !panel login 123456`; the bot whispers back what it would sign in (the browser, its address,
when it asked), and `!panel login yes` lets the page in. The device stays signed in for 90 days with your role;
`!panel devices` lists the devices and `!panel revoke <name>` signs one out. With the Discord bot on, the page can
also send the code to you by Discord ([discord.md](discord.md)).

To open it from a phone on your network, set `"panel": { "host": "0.0.0.0" }` and sign the phone in the same way.
**Never forward the port to the internet**: the panel can make the bot walk, dig and drop items. Details:
[panel.md](panel.md) "Sign-in".

![The panel on a real world: the whole base on the map (the house, the storage room and the field, a river with a bridge, a castle, a cherry pagoda and map art), the bot farming its field, and the queue in Activity](media/panel-map.webp)

## When something goes wrong

| What you see | Why | What to do |
|---|---|---|
| `pnpm install` fails on Windows with an error about a long path | the clone path is too long for Windows | clone into a short path (`C:\code\BedrockBot`) |
| `pnpm: command not found` | corepack is not enabled | `corepack enable`, then open a new terminal |
| `docker not found` from `pnpm bds:up` | Docker is not installed or not on the PATH | install Docker Desktop and start it, or use your own server |
| `no server answers at ...` / `Ping timed out` | the server is not up, or the address is wrong | `pnpm bds:up`, `pnpm bds:logs`, `pnpm bot:check --ping` |
| `kicked: outdated_client`, exit code 3 | the bot and the server speak different game versions | [versions.md](versions.md); `pnpm bot:check --ping` shows both |
| the bot ignores your commands | your name is not in `owners` | `pnpm bot:check` |
| replies come a few seconds late, joined with ` \| ` | more than 8 lines in 10 s: they wait their turn | nothing; `(N lines dropped: too fast)` means over 16 waited |
| a busy job's step lines are missing from the chat | the chat was full: answers to you and alerts went first, and steps that waited 10 s were left out | the panel's Activity lists every line |
| `come needs a task that can walk` | walking is off | `"walk": true` in the config, or `--walk` |
| `EADDRINUSE` on the health port | another bot or program uses it | another `--health-port` |
| the panel shows a six-digit code | this browser is not signed in yet | whisper `!panel login <code>` to the bot, then `!panel login yes` |

## Next

- [README.md](README.md): every guide, grouped
- [early-game.md](early-game.md): a fresh survival world from an empty inventory
- [queue.md](queue.md) and [away.md](away.md): leaving the bot working and seeing what it did
- [discord.md](discord.md): commanding it from Discord
- [natural-language.md](natural-language.md): plain words (`!do walk home then guard`) through your own Claude API key or a local Ollama
- [runbook.md](runbook.md): every flag, server and test
- [testing.md](testing.md): changing the code: `pnpm lint` and `pnpm test` (what CI runs), and the perf project
