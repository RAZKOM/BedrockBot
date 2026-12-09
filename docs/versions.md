# Game versions

Which Minecraft Bedrock versions the bot can join, how it picks one, and what you see when the server and the bot do
not speak the same version. With the defaults there is nothing to set: the bot speaks whichever of its versions the
server takes.

## Which versions the bot speaks

| Game version | Protocol | What it is |
|---|---|---|
| 1.26.60 | 2225 | the default; 1.26.61 to 1.26.65 speak the same protocol, so a server or Realm on 1.26.65 takes it |
| 1.26.70 | 2259 | the preview; spoken when the server takes it (a release may still change its protocol) |
| 1.26.51 | 2193 | the rollback, for an older server (`BOT_VERSION=1.26.51`, server `bds-dev51`) |

Mojang brands releases "26.xx" (26.60); the protocol, BDS and this repository say `1.26.xx` (1.26.60). The bot's
`!status`, its disconnect log and the panel show the version the server advertises (`1.26.65` on such a server); a
Realm advertises `*`, so the bot cannot tell which build a Realm runs, and it does not need to.

The bot joins over RakNet (a local BDS, the default) or NetherNet (`--transport nethernet`: a local BDS with LAN
discovery on udp/7551, and every Realm, which is NetherNet only). Both work the same once the bot is in; NetherNet
takes about 1 s longer to join.

## Choosing a version

With nothing set (or `auto`), the bot picks the version for each connection:

- a server that answers a ping (a local BDS) gets the version of the protocol it advertises;
- a Realm, which has no ping, gets the version that joined it last time, else 1.26.60. If the Realm refuses it, the
  bot tries its next version (1.26.70) once, 1 s later, without waiting for a reconnect. So a Realm that moves to
  1.26.70 on release day is joined again about 2.3 s later, with no change and no restart.
- The version that joined is kept per server in `versions/<server>.json` next to the config file (none with
  `--no-config`), so after a restart the bot speaks it first and no login is refused. The Realm's start line says so:
  `game version 1.26.70 first (it joined last time), else 1.26.60, 1.26.51`. When the server moves again,
  the refusal and the next version follow as above, and the new one is kept.
- A refusal the bot answers by itself with its next version is not an incident: one INFO line in the log, no
  `the bot was kicked` note, no Discord message. A real kick, or the last version refused, still notes.

To force one version, pin it: `--version 1.26.70`, `BOT_VERSION=1.26.60`, or `"version": "1.26.60"` in the config file.
A pinned version is the only one tried. A pin left in a config file, an environment variable or a service definition
turns the automatic choice off: remove it, or set `auto`. `--version 1.26.60` gives exactly the behaviour before the
automatic choice existed.

When the bot speaks a version you did not set, the log says so once: `speaking 1.26.70 (protocol 2259; refused:
1.26.60)`, then `spawned as ... speaking 1.26.70`.

## When the versions do not match

| What you see | What it means | What to do |
|---|---|---|
| `kicked: outdated_client` or `kicked: outdated_server`, exit code 3 | the server refused every version the bot tried (or the pinned one) | run a server of a version the bot speaks, or update the bot (below) |
| `server refused game version 1.26.60 (kicked: outdated_client); trying 1.26.70 in 1000 ms` (INFO) | a Realm refused the version tried first; the next one follows, and the one that joins is tried first at the next start | nothing |
| a refusal before login: `server speaks protocol ... but 1.26.60 is protocol 2225`, exit code 3 | a pinned version, and the server advertises another | remove the pin, or pin the server's version |
| `pnpm bot:check -- --ping`: `this build speaks 1.26.60 (2225), ...` with a fail | no version of the bot speaks the server's | run a server of a version the bot speaks (this page), or update the bot |

A version refusal is never retried as a reconnect: the bot exits with code 3 (docs/runbook.md "Version gate").

## A new game version

`pnpm update:check` (and, on a Realm, the bot itself once a day) tells you when a newer game version, BDS build or
library is out (docs/runbook.md "Update check"). It never changes anything by itself. A new release that keeps the
protocol (1.26.61 to 1.26.65 did) needs nothing. One that changes it needs the bot updated before it can join; the
steps are `tools/bump-version/playbook.md`. With no version pinned, a deployed bot that already knows the next
version joins on release day without a change.

## When a packet cannot be read

Rarely the server sends a packet the bot's protocol data cannot read. The bot logs one WARN line,
`unreadable packet 148 item_stack_response (51 bytes): <error>; bytes saved to <file>`, keeps the packet's bytes in
`bot/logs/read-errors/` (at most 20 files and 4 MiB; the login packet is never written) and asks the server for the
whole inventory again, so its view of the inventory is right again within a moment. Keep such a file: it is what the
read gets fixed from. It holds no account tokens.

## What it does not do

- 1.26.70 is proven on a local preview server only, not on a Realm and not over a Realm's signalling.
- Blocks newer than the bot's block data (1.26.70's calcite, packed ice brick and snow brick sets) are walked on and
  around, but the bot does not dig them.

How it works: [dev/versions.md](dev/versions.md); decisions 0004, 0024, 0092, 0093, 0094, 0095.
