# Game versions and transports: how it works

The protocol stack and its pins, the facts the connection rests on, how a session picks its game version, the block
and item data, the block palettes dumped from BDS, the 1.26.70 preview, NetherNet's quirks and the packets the bot
cannot read. What a player sees: [../versions.md](../versions.md). Decisions:
[0004](../decisions/0004-protocol-pin.md) (the bedrock-protocol pin),
[0024](../decisions/0024-block-registry-from-bds-palette.md) (block palettes from BDS),
[0092](../decisions/0092-packets-the-bot-cannot-read.md) (unreadable packets),
[0093](../decisions/0093-protocol-bumps-keep-the-block-data.md) (protocol bumps keep the block data),
[0094](../decisions/0094-one-block-data-key.md) (one block data key),
[0095](../decisions/0095-one-build-two-protocols.md) (one build, two protocols).

The default everywhere is game version 1.26.60 (protocol 2225) over RakNet. The test servers run BDS 1.26.65.1,
which speaks the same protocol. NetherNet is selectable and verified. 1.26.51 stays runnable as the rollback
(`BOT_VERSION=1.26.51`, server `bds-dev51`, `pnpm e2e:51`, `FIXTURE_VERSION=1.26.51` for the world unit tests). The
block and item data is minecraft-data 3.119.0's 1.26.60, and a bot with no pinned version also speaks 1.26.70
(protocol 2259, the preview) to a server that takes it.

## Stack

| Piece | Pin | Notes |
|---|---|---|
| bedrock-protocol | npm 3.61.0 (= the former git pin `c9e1fbf2`, i.e. 3.60.1 + #834 + #839, plus #842: 1.26.60 support) | decision 0004; `patches/bedrock-protocol.patch`: the signalling fallback, and speaking minecraft-data entries marked `beta` (1.26.70) |
| minecraft-data | 3.119.0 + `patches/minecraft-data@3.119.0.patch` | the bot's block and item data is `bedrock_1.26.60` (1480 blocks, 23 960 states, 2080 items), [decision 0094](../decisions/0094-one-block-data-key.md) ("minecraft-data 3.119.0: the block data move"); the patch holds the local protocol fixes (`filtered_custom_name`) and 1.26.70's protocol data, derived (`tools/bump-version/derive/1.26.70.mjs`, `releaseType: 'beta'`, "1.26.70 preview"). 3.118.0 before, [decision 0093](../decisions/0093-protocol-bumps-keep-the-block-data.md) |
| World version shims | `bot/src/world/version-shims/1.26.51.ts`, `1.26.60.ts`, `1.26.70.ts` | 1.26.60 = 1.26.51 (schema-diff: only trailing fields in level_chunk, start_game, add_player, add_entity). Each names where its block states come from: 1.26.60 and 1.26.70 a BDS palette dump, 1.26.51 minecraft-data's own 1.26.51 states |
| nethernet | 1.1.2 + `patches/nethernet@1.1.2.patch` | LAN discovery accepts the type-3 packets of the 1.26.70 previews ("1.26.70 preview") |
| Fixtures | `fixtures/1.26.51/`, `fixtures/1.26.60/` (`login-idle`, `world-chunks`) | `bot/test/unit/fixture-replay.test.ts` replays both versions; the world unit tests (`test/unit/world/helpers.ts`) use `fixtures/1.26.60` unless `FIXTURE_VERSION=1.26.51` |
| Truth pack | `@minecraft/server` 2.10.0 | loads on BDS 1.26.51.1, 1.26.60.6 and 1.26.65.1 (log: `[truth] pack 0.1.0 loaded`) |

## Pins and upgrades

Every piece of the protocol stack is pinned to an exact version and moves as one set: the BDS build in every
compose file (never `LATEST`; it must speak the bot's default game version), bedrock-protocol, minecraft-data and
the prismarine packages with the lockfile committed (one minecraft-data for the whole workspace through
`pnpm-workspace.yaml`'s override), the truth pack's `@minecraft/server` at what the pinned BDS loads, the Docker
image by tag, Node by `.nvmrc` (raknet-native's prebuilds). A breaking update shows three ways: `pnpm update:check`
(docs/runbook.md "Update check") sees a newer game version or BDS build, the version gate refuses an unknown server
protocol, and the fixture replay tests fail on a changed packet schema. An upgrade: bump the set on a branch, pull
the new BDS, re-record the fixtures, run the unit and e2e suites on both transports and a 30-minute soak, merge,
and only then join the Realm with it. Keep the previous BDS build runnable to bisect (`bds-dev51`).

## Protocol facts

Checked against BDS 1.26.51.1 and 1.26.60.6 with bedrock-protocol 3.60.1, before the bot existed; the measured ones
still hold for the code that grew from them.

- **Version names.** Mojang brands releases "26.xx" (26.60); the protocol, BDS and this repository say `1.26.xx`
  (1.26.60, protocol 2225).
- **Transports.** Realms are NetherNet (WebRTC) only since 26.10; BDS defaults to NetherNet since 26.50 and
  deprecates RakNet, which it still accepts (both builds print a "TRANSPORT TYPE ERROR" banner for `TRANSPORT=raknet`
  and still accept RakNet). bedrock-protocol's NetherNet client (3.60.0 on) joined a NetherNet BDS in Docker with LAN
  signalling (discovery on udp/7551) and spawned in 2.9 s. Of its RakNet backends `raknet-native` works (prebuilt
  binaries, Node 24); the pure-JS `jsp-raknet` timed out against BDS.
- **Spawn handshake.** bedrock-protocol has no physics, no position tracking and no spawn handshake: it sends only
  `set_local_player_as_initialized`. The client must answer `respawn` state 1 with state 2 (and its runtime id) and
  send `serverbound_loading_screen` types 1 and 2 on `play_status: player_spawn`; without them the server ignores
  every `player_auth_input` (measured). The Connection does both (`bot/src/connection/connection.ts`).
- **Upstream lag.** bedrock-protocol supported each of the 11 game releases up to 1.26.51 1 to 11 days after it
  (median about 4). minecraft-data's `bedrock-version-bump` workflow generated 1.26.60's `protocol.json` one day
  after that release. An update that changes only packet shapes is a data bump: bedrock-protocol 3.60.1 with that
  file patched in logged in to BDS 1.26.60.6, spawned, decoded chunks and walked. One that changes the login, auth
  or encryption code (1.26.10 and 1.26.40 did) needs library work. The steps: tools/bump-version/playbook.md.
- **BDS in Docker.** The `itzg/minecraft-bedrock-server` image on Docker Desktop (WSL2) passes RakNet and NetherNet
  through its NAT; one idle server took about 350 MB of RAM and 1.6 % of one core. BDS refuses to start with
  `allow-list=true` and `online-mode=false`. Its own `player-idle-timeout` default is 30 minutes (0 turns it off;
  the compose files set 0).
- **Script API.** The stable `@minecraft/server` and `@minecraft/server-ui` need no experiment; `server-gametest`,
  `server-net`, `server-admin`, `debug-utilities` and `diagnostics` are beta only. `chatSend` events are beta
  only: `/scriptevent ns:id msg` from the console or an operator, received through
  `system.afterEvents.scriptEventReceive`, is the stable route the truth pack uses, and `world.sendMessage`
  reaches a client as a `text` packet of type `json`. `server-net` (BDS only) can make outbound HTTP and WebSocket
  requests but has no listener. BDS runs at 20 ticks a second of wall clock and nothing changes that (`/tick` is
  Java only). SimulatedPlayer (`server-gametest`) works on BDS with no client once `level.dat` turns on
  `experiments.gametest` (measured: spawn, an 11-node `navigateToLocation`, `breakBlock`); the bot does not use it.
- **References.** Mojang's protocol docs (https://mojang.github.io/bedrock-protocol-docs/: the movement,
  block-breaking and anti-cheat guides), GeyserMC's translators (`BedrockPlayerAuthInputTranslator`,
  `BlockBreakHandler`), df-mc/dragonfly (a Go server: break times, transactions), oomph-ac/oomph (server-side
  movement simulation), Sandertv/gophertunnel (login code for a new version), NhanAZ/BedrockDebugProxy (packet
  capture), LiteLDev/bedboo (Bedrock physics, [decision 0003](../decisions/0003-physics.md)).

## Test servers by version

All compose files pin BDS 1.26.65.1 (1.26.60.6 before; a container picks the new build up when it is next created,
and BDS upgrades its world in place), all with the truth pack. The full list of test servers: [runbook.md](runbook.md)
"Servers".

| Container | BDS | Transport | Port | Compose file | Game version for the bot |
|---|---|---|---|---|---|
| `bds-dev` | 1.26.65.1 | RakNet | udp/19132 | docker/compose.dev.yml | 1.26.60 (default) |
| `bds-world` | 1.26.65.1 | RakNet | udp/19142 | docker/compose.world.yml | 1.26.60 |
| `bds-move` | 1.26.65.1 | RakNet | udp/19146 | docker/compose.move.yml | 1.26.60 |
| `bds-dig` | 1.26.65.1 | RakNet | udp/19148 | docker/compose.dig.yml | 1.26.60 |
| `bds-nn` | 1.26.65.1 | NetherNet, LAN signalling | tcp+udp/19140, udp/19160-19167, udp/7551 | docker/compose.dev-nethernet.yml | 1.26.60 |
| `bds-dev51` | 1.26.51.1 | RakNet | udp/19134 | docker/compose.dev51.yml | 1.26.51 (rollback) |

`bds60` (docker/compose.dev60.yml) is gone: its port went to `bds-dev51` and its 1.26.60.6 world to `bds-dev`; the
old bds-dev 1.26.51 data moved to `docker/data/dev51` (its world then replaced by a fresh one). `bds-phys` (udp/19144,
`docker run`, 1.26.51.1) is stopped and no longer a default e2e target (skills-input defaults to bds-move).
How to start them and run the suites: [runbook.md](runbook.md) "Servers", "End-to-end suites".

## One build, two protocols

[Decision 0095](../decisions/0095-one-build-two-protocols.md). A bot with no pinned version speaks, per session,
whichever of its versions the server takes. One deploy covers a Realm on 1.26.60 (protocol 2225) and the same Realm
after it moves to 1.26.70 (2259), with no config change and no redeploy on release day.

**Which versions.**
- `--version`, `BOT_VERSION` and the config file's `version` unset or `auto`: the candidates are the preferred
  version (`DEFAULT_VERSION`, 1.26.60), then every other version that has a world shim and that bedrock-protocol
  speaks, newest first. Today that is 1.26.60, 1.26.70, 1.26.51 (`config/resolve.ts` `autoVersions`).
- A pinned version is the only candidate and behaves exactly as before.

**Which one a session speaks** (`connection/versionGate.ts` `pickVersion`, `Connection.sessionVersion`):
- A server that answers a ping (BDS over RakNet, the NetherNet LAN discovery response) gets the candidate with the
  protocol it advertises. When no candidate has that protocol, the connect is refused before login (`checkVersion`
  compares protocol numbers; bedrock-protocol checks only the number too).
- A Realm, which has no ping, gets the version that last spawned, else the preferred one. If the server refuses
  that version terminally, the next candidate not refused yet is tried 1 s later (`VERSION_RETRY_MS`, not a
  reconnect: no backoff, and also with reconnect off). The refused set is cleared on every spawn. When every
  candidate has been refused, the connect fails as it did before.
- The version that last spawned outlives the process (Track VP1): `connection/versionMemory.ts` keeps it per server
  in `<config dir>/versions/<server>.json` (`{v: 1, version, at}`, the server id of the waypoints, written
  atomically and only when it changes; none with `--no-config`). `index.ts` hands it to the Connection as
  `lastJoined` (ignored when it is not a candidate) and saves every spawn's version through `onJoined`; only with
  more than one candidate. Before, every start of a Realm bot on 1.26.70 logged in with 1.26.60 first and was kicked.
- A refusal answered with another version is a planned fallback, not an incident: the close carries
  `versionRetry: <next>` (`CloseInfo`), `events/wire.ts` emits no `connection.kicked` for it (no away note, no Discord
  message), `index.ts` writes no `kick reason:` warning, and the Connection logs one INFO line (`server refused game
  version 1.26.60 (kicked: outdated_client); trying 1.26.70 in 1000 ms`; the kick itself goes to debug). A non-version
  kick, and the refusal of the last candidate (`willReconnect: false`, exit code 3), are told as before. The
  disconnect log and the metrics still count it. Tests: unit `connection-version-probe`.
- The Realm's start line names the order really tried (`versionOrderText`, Track RF8): `game version 1.26.70 first (it
  joined last time), else 1.26.60, 1.26.51`; with no remembered candidate, or one already first, the configured
  order `game version 1.26.60 (else 1.26.70, 1.26.51)`. Tests: unit rf8.test.ts.
- Terminal refusals measured on local BDS:
  - 2225 against BDS 1.26.70.24: play_status `failed_client`, then the kick `outdated_client`;
  - 2259 against BDS 1.26.65.1: play_status `failed_spawn`, then `outdated_server`.
- The world model follows the session: `tasks/mobility.ts` builds the World with `version: () =>
  conn.sessionVersion`, and the registry reads it at every start_game. It picks that version's palette. State
  ids keep their meaning across sessions, because the block data is one key and palette-only states have
  process-wide ids (decision 0094).
- The log names the version only when it is not the configured one: `speaking 1.26.70 (protocol 2259; refused:
  1.26.60)`, then `spawned as ... speaking 1.26.70`.

**The version gate.** The Connection refuses to log in when the server advertises a protocol that none of its
versions speaks (`kind: version` close, exit code 3, never retried). It stops reconnecting when the server answers
`outdated_client` / `outdated_server` (or `play_status failed_client/failed_spawn`). Its refusal names the newest
version by protocol (`newest supported: ...`; it once named the oldest, 1.16.201). Tests: unit `versionGate`,
`connection-reconnect`, `connection-versions`; e2e `reconnect` ("version gate refuses, no retry").

**Switch and rollback.** Nothing changes on release day if the deployed bot has no pinned version. A pin (config
`version`, `BOT_VERSION`, a `--version` in the service definition) turns this off: remove it, or set `auto`. To
force one version, pin it: `--version 1.26.70`, or `--version 1.26.60` for exactly the behaviour before decision
0095. Measured: decision 0095 "Measured".

## 1.26.65 and the npm releases

The update check reported `bds_release 1.26.60.6 -> 1.26.65.1, bedrock_protocol 3.60.1 -> 3.61.0, minecraft_data
3.117.0 -> 3.119.0`: a new game release, and npm releases (both of 2026-10-29) that catch up with 1.26.60, which the
bot already spoke through a patch ([decision 0093](../decisions/0093-protocol-bumps-keep-the-block-data.md)).

**1.26.65 is protocol 2225, the protocol of 1.26.60.** Evidence:

- The pong of BDS 1.26.65.1 (links API release build): `version 1.26.65, protocol 2225` (`verify.mjs`,
  `report.server`).
- Mojang's protocol docs: the 1.26.65 commit (`b0c990c8`) stamps every packet file with `x-protocol-version 2225`.
  Compared with the 1.26.60 commit (`0879ab5c`) and the 1.26.62 one (`f8d1496b`), not one file differs. 1.26.61 and
  1.26.62 are 2225 as well. The 1.26.70 previews are 2259.
- No "Support Minecraft 1.26.65" issue on bedrock-protocol (nor for 1.26.61 or 1.26.62) and no 1.26.65 folder on
  minecraft-data master: with no new protocol there is nothing for upstream to add.
- The block palette BDS 1.26.65.1 sends is byte for byte the 1.26.60.6 one (`dump-palette.mjs`, 1480 types, 23 941
  network states, 1473 verified by placement; only the header's version and date differ). No new palette file.

A server or Realm on 1.26.65 accepts a client that speaks 1.26.60. The bot's `!status`, disconnect log and panel show
the version the server advertises (`1.26.65`), so the e2e cases that read the version (chat `!status`, reconnect's
disconnect record) expect the server's. The Realm reports `*` as its version (start_game's `game_version`), so the
bot cannot tell which build it runs; it does not need to.

**The npm releases.** bedrock-protocol 3.61.0 is the former git pin (`c9e1fbf2`: #834, #839) plus #842 (README,
`CURRENT_VERSION = '1.26.60'`); `patches/bedrock-protocol.patch` applies to it unchanged. minecraft-data has two:

| Release | What it changes for the bot |
|---|---|
| 3.118.0 (PR #1340) | adds bedrock 1.26.60's protocol. Every table the bot loads (`bedrock_1.26.60`, `bedrock_1.26.51`, `bedrock_1.26.30`: blocks, states, items, shapes, materials, recipes, ...) is the same as 3.117.0 with the bot's patch; the only difference is `filtered_custom_name`, still a plain string upstream |
| 3.119.0 (PR #1335) | regenerates the bedrock block and item data of every version: for 1.26.60 1480 blocks, 23 960 states, 2080 items (was 1356, 16 913, 1933, the 1.26.30 tables); `bedrock_1.26.51` moves to its own tables (22 091 states). The 1.26.30 files change too: all 1356 blocks (hardness of 59, materials of 328, harvest tools of 502, bounding boxes of 26: obsidian 50 -> 35, ladder `block` -> `empty`, iron ore `incorrect_for_wooden_tool` -> `mineable/pickaxe`), all 1933 items (stack sizes of 431, display names of 259), one collision shape. It still reads `filtered_custom_name` as a plain string |

The first bump took bedrock-protocol 3.61.0 and minecraft-data 3.118.0 with a patch that held the
`filtered_custom_name` fix alone (776 bytes, `node make-patch.mjs 1.26.60 --mcdata-ref 9c97fe50...`; the unit test
`item-stack-response-names` passes with the Realm's bytes); 3.119.0, a move of the world model to new block data,
came in a change of its own ("minecraft-data 3.119.0: the block data move"). Measured: decision 0093 "Measured".

The tools (tools/bump-version):

- `make-patch.mjs` builds patches from a minecraft-data commit (`--mcdata-ref`), not from master: master's 1.26.60
  points at the new block data, so a patch from master would carry 23 960 states. From commit `9c97fe50` it gives the
  committed patch (the fix's JSON formatted on four lines instead of one). The diff writer once overflowed the call
  stack on files of that size (fixed: `lib/gitdiff.mjs`).
- `make-patch.mjs` builds a patch for a release that already ships the version by applying only the local fixes
  (`--package-version` builds for another release than the pin).
- `dump-palette.mjs --version 1.26.65` cannot connect while minecraft-data has no 1.26.65; `--speak 1.26.60` connects
  with that protocol's name and names the file after `--version`. The dump leaves its probe strip at x, z -16..15,
  y -60: `verify.mjs` then fails at `chunk` on that server (unknown runtime ids under the spawn), with any stack.
  Dump on bds-reg, or verify first.

## minecraft-data 3.119.0: the block data move

[Decision 0094](../decisions/0094-one-block-data-key.md). minecraft-data 3.119.0 regenerated the bedrock block and
item data. The bot reads one key for all of it, `bedrock_1.26.60` (`bot/src/data/blockData.ts`, `BLOCK_DATA_KEY`):

- the world registry's state ids;
- collision shapes (`skills/terrain/shapes.ts`);
- mining data (`data/mining.ts`);
- stack sizes (`skills/container/chest.ts`);
- item names (`skills/home/search.ts`).

Up to 3.118.0 these read two keys, `bedrock_1.26.60` and `bedrock_1.26.51`. That was harmless while both pointed at
the 1.26.30 tables. In 3.119.0 each key has tables of its own, so the shapes would have been looked up by another
key's state ids. A game version's block states come from its palette: the BDS dump for 1.26.60, and minecraft-data's
own `bedrock_1.26.51` states for 1.26.51 (`paletteFromData`). States the block data lacks get process-wide ids above
its 23 960 (registry.ts `EXT`).

**How to see what a data bump changes for the bot.** Dump the bot's view of every palette state and every item
before and after, then diff:

```sh
node bot/scripts/data-view.ts dump 1.26.60 1.26.60 before.json --items 1.26.60   # palette, game version, out, items of fixtures/1.26.60
node bot/scripts/data-view.ts diff before.json after.json diff.json
```

Per state the view records:
- the name the registry resolves, and whether the state is a block data state, palette-only or unknown;
- hardness and collision boxes;
- the terrain class (top, floor, liquid, danger, climbable, ...);
- mining data, and break ticks with 12 tools.

Per item it records the registry name, stack size and display name. The diff groups changes by field and block.
What 3.119.0 changed, and the checks on BDS: decision 0094 "Measured". 3.119.0 agreed with the server wherever it was
measured, so the bot applies no Bedrock correction to it. `HARDNESS_FIXES` holds the bot's own meanings (air 0,
unknown -1), not corrections; a correction found later goes next to it, with its measurement.

**Fixes the move needed in the bot:**
- Generated test worlds: the block data's fences carry connection states whose default is a lone post, so
  `blockInfoOf('oak_fence')` lost its neighbour-derived arms. It now drops connection states that were not asked for
  (`GENERATED_CONNECT_BASE`).
- `resolveNewerState` (the stairs table of decision 0022) also holds the corner states the block data now has. It is
  only a backstop for a registry that reports a stairs id as unknown.
- `docs/storage.md`'s generated tables count the poplar items (wood 69 -> 75, logs 25 -> 27, planks 12 -> 13).

**The guard.** `bot/test/unit/world/data-pin.test.ts` pins `bedrock_1.26.60`'s counts (1480 blocks, 23 960 states,
2080 items) and the fingerprints of its blocks, states, items, shapes and materials. It also checks that every
module reads `BLOCK_DATA_KEY`. On the next bump that changes them:
1. diff the view;
2. rerun `data-truth` and `dig` on a server of the new build;
3. update the fingerprints in the same change.

The test also checks that every `NEWER_ITEM_STACKS` entry (stack sizes measured for items newer than the block
data, "1.26.70 preview") is still missing from the block data, so an entry is dropped once a move brings the item.

## 1.26.70 preview

BDS 1.26.70.24, a preview build (`run-bds.mjs 1.26.70.24 --preview --transport nethernet`), speaks protocol 2259.
minecraft-data has no 1.26.70 yet. Mojang's bedrock-protocol-docs, gophertunnel and CloudburstMC have its packets.

**Protocol data.** `tools/bump-version/derive/1.26.70.mjs` derives it from 1.26.60's by 22 named edits.
`make-patch.mjs --derive` writes them into `patches/minecraft-data@3.119.0.patch` with `releaseType: 'beta'`, and
`derive-protocol.test.ts` fails when the recipe and the patch drift apart. A hunk in
`patches/bedrock-protocol.patch` lets bedrock-protocol speak beta entries. The changes from 2225 to 2259:
- fields added to existing packets: text `queue`, command_output's per-message `raw_message`, transfer's server
  transfer settings, play_sound's start delay and attach options, structure_block_update, network_settings'
  `sctp_recovery_profile`, start_game's managed chat info, and others;
- the resource pack stack's editor flag is now a type byte;
- the data store packets were rewritten;
- new packets 0x169 to 0x16f (chat, online music, armour visibility, virtual containers); 0xa6 and 0xa7 removed.

The bot sends no packet whose layout changed. Two items rest on one source each, because no such packet was seen:
the data store's variant indices (read as varints) and MusicPlaybackState (a string, as Mojang's docs have it).

**NetherNet only.** The preview does not answer RakNet. LAN discovery on udp/7551 wraps its CONNECTRESPONSE in a
packet of type 3 that nethernet 1.1.2 dropped; `patches/nethernet@1.1.2.patch` unwraps it (tools/bump-version
playbook, "NetherNet-only servers"). The release may change the protocol number: then the 1.26.70 attempt is refused
too, and the data is derived again for the release or taken from minecraft-data's branch (playbook, "A preview's
protocol").

**Block states.** `bot/data/block-palette/1.26.70.json` was dumped from the preview:
- 1507 types and 25 028 states, against 1.26.60's 1480 and 23 941;
- 1139 of its states are not in the block data (`bedrock_1.26.60`) and get process-wide ids above it;
- 28 new block types:
  - calcite: stairs, slab and wall, calcite_pillar, and the polished_calcite and polished_calcite_bricks sets;
  - packed ice: packed_ice_bricks with its stairs, slab and wall, chiseled_packed_ice;
  - snow: snow_bricks with its stairs, slab and wall;
  - brittle_ice and chiseled_soulshale;
- disc_press is gone;
- scaffolding gained `bottom`, and both repeaters gained `locked`.

How the new blocks look to the bot:
- New walls borrow cobblestone_wall's state with the same connections (`shapeDonor`), so they are 1.5 high.
- New stairs and slabs borrow oak's.
- Other new blocks are full solid cubes. The digger refuses them (`unknown_block`), because the mining data is
  read by name from the block data.
- Two new items do not stack to 64: ice_ball 16 and music_disc_flurry 1 (`NEWER_ITEM_STACKS`, measured by
  `truth:itemmax`).

Checked on the preview, and what is not proven on 2259: decision 0095 "Measured: the 1.26.70 preview", "Open points".

## NetherNet quirks

- **bedrock-protocol with `skipPing` needs the network id.** `createClient({ transport:
  'nethernet', skipPing: true })` without `nethernet.networkId` throws `Invalid nethernet.networkId`.
  The Connection passes the id from its own discovery ping (`ServerInfo.networkId`), and lets
  bedrock-protocol discover by itself when the ping had none.
- **BDS needs one WebRTC UDP port per concurrent client.** With `SERVER_UDP_PORTS=19140` (one port) a second
  simultaneous client got an SDP answer without any ICE candidate and failed after 5 s with `connecterror:9`
  (InactivityTimeout, raised by the werift client). After that failure every new client failed the same way until BDS
  restarted, even one at a time. Sequential clients were fine. Fixed with `SERVER_UDP_PORTS=19160-19167` published
  1:1. *Unverified*: how long BDS would keep the leaked port without a restart.
- The NetherNet LAN advertisement of BDS 1.26.51.1 carries the protocol (2193), so the version gate
  works on NetherNet too.
- Discovery uses UDP 7551 on the host; only one NetherNet BDS per host is reachable that way.
- Timing: spawn takes about 1 s longer than on RakNet (WebRTC negotiation after LAN discovery; echo 3.0 s against
  2.0 s), a kick-reconnect 3.4 s against 2.6 s; once spawned, packet timing is the same (world, movement and chat
  numbers match RakNet). Reconnect across `docker restart` works on NetherNet (18.5 s, as on RakNet).

## Packets the bot cannot read

[Decision 0092](../decisions/0092-packets-the-bot-cannot-read.md). bedrock-protocol drops a packet it cannot parse:
`Client.readPacket` catches the error, emits `error` and reads on. Nothing else learns what the packet said, and the
log shows only `Read error for undefined : Missing characters in string, found size is 69 expected size was 241`,
with no packet name. On a Realm such an error came 0 to 160 ms after the bot asked to swap two shulker boxes; 2 s
later (StackRequests' 40-tick timeout) the swap was "refused (timeout)", the survival kit rolled back a swap the
server had done, and its model of the inventory stayed wrong.

**The capture** (`bot/src/connection/readErrors.ts`, on by default, no setting). The Connection wraps the client's
`readPacket` and `handle` / `onDecryptedPacket`, so on an `error` it knows whether a parse was running and which bytes
were being parsed. For a failed parse it:

- writes one JSON file to `<logDir>/read-errors/read-error-<time>-<n>-<name>.json`. The file holds the packet id (the
  low 10 bits of the first varint), its name from minecraft-data, its length, the error and its stack, the bytes
  (base64), the game version, start_game's `game_version` (`serverVersion`: a live server may run a newer patch than
  the protocol data; a Realm reports `*`), the transport, the session and the tick. It also holds the batch the packet
  came in: each packet's declared length, the failed one's index, how many bytes the batch was short, and the batch
  itself up to 512 KiB.
- caps the files at 20 and at 4 MiB in total, counting files that earlier runs left. When the size cap would be
  passed, the batch is dropped first. The login packet is never written (it carries the account's chain).
- logs one WARN line: `unreadable packet 148 item_stack_response (51 bytes): <error>; bytes saved to <file>`.
- leaves the session's end reason alone. Before, the first read error became the end reason of a close that came
  minutes later for another cause ("connection lost (error: Read error ...)").

**The resync after a lost packet** (`bot/src/world/resync.ts`, always on). When a packet is lost, the model may hold a
slot the server changed. The rules:

1. A lost packet that can change the inventory marks the model *unsure*. These are item_stack_response,
   inventory_content / _slot / _transaction, player_hotbar, mob_equipment, mob_armor_equipment, container_open / _close,
   update_equipment, and any id without a name. The bot then asks the server for the whole inventory with an
   `inventory_mismatch` inventory transaction, the vanilla client's own request. BDS answers within one tick with
   inventory_content for the inventory, armour, offhand and ui windows and a player_hotbar.
2. The next full inventory_content of window 0 makes the model sure again. Until then StackRequests and Containers wait
   for it (up to 3 s) before they build a request, because a request built on a stale slot is refused or moves the
   wrong stack.
3. A request that ended without its response after a loss ends `lost` as soon as the server's inventory is back,
   without waiting for the 40-tick timeout. The kit's exchange then judges by that inventory: a swap the server did is
   done (`hotbar: the swap of slots a and b got no response (a packet was lost); the server's inventory shows it done`).
   Other callers roll back as before, and the inventory is asked for again one tick later, so the server's own content
   undoes a wrong rollback.
4. If no inventory comes in 3 s, the bot asks again, at most 3 times. After that the model is used as it is (WARN),
   so a server that never answers cannot block the inventory for good.

**The packet, decoded.** The slot field `filtered_custom_name` of item_stack_response is an optional string: a bool,
then the string when the bool is 1. minecraft-data (3.117.0 and 3.119.0 alike) reads it as a plain string. A Realm
filters item names, so for a named item it sends `01` and the filtered name; the plain-string reader took the `01` as
a length of 1 and lost its place. BDS sends a single `00` (absent), which a plain string reads the same way as an
empty one, so a test server never shows it. The swap of two named boxes is that case (`bot_fireworks` and
`bot_loot`); rocket deposits carry no name and were read. The fix is one line of the protocol data,
`["option", "string"]`, in the minecraft-data patch (`patches/minecraft-data@3.119.0.patch`, before it
`patches/minecraft-data@3.118.0.patch`, where it was the whole patch), and `tools/bump-version/make-patch.mjs`
applies it to every version it builds (`localFixes`) until upstream reads the field that way. The unit test
`bot/test/unit/item-stack-response-names.test.ts` parses the Realm's bytes and the BDS shape and writes both back byte
for byte. Tests: e2e `read-errors` (an injected parse failure of the swap's response; `P1_BOTHNAMED=1` names both
boxes), unit `read-errors`, `world/resync`. Measured: decision 0092 "Measured".

## Changing the default version

The default moved from 1.26.51 to 1.26.60 as one change set (gates: decision 0004 "Measured: the flip to 1.26.60");
the list is the template for the next default change:

1. `docker/compose.dev.yml`: `VERSION: "1.26.51.1"` -> `VERSION: "1.26.60.6"` (and its comment
   "3.60.1 -> 1.26.51" -> "the minecraft-data patch -> 1.26.60"). Optionally the same in
   `docker/compose.dig.yml` and `docker/compose.move.yml`, and `BDS_NN_VERSION:-1.26.51.1` ->
   `1.26.60.6` in `docker/compose.dev-nethernet.yml` (plus `nn` in `bot/scripts/e2e-profile.ts`:
   `version: '1.26.60', build: '1.26.60.6'`). Then `pnpm bds:up` (BDS upgrades the world in place).
2. The default version constant: `bot/src/index.ts` `const DEFAULT_VERSION = '1.26.51';` -> `'1.26.60'` then;
   `DEFAULT_VERSION` in bot/src/config/defaults.ts today.
3. `bot/test/e2e/env.ts`: `process.env.BOT_VERSION ?? '1.26.51'` -> `?? '1.26.60'`, and
   `bot/test/e2e/world-record.test.ts`: `BDS_BUILD ?? '1.26.51.1'` -> `?? '1.26.60.6'`.
4. `bot/src/world/version-shims/index.ts`: `SHIMS = [shim_1_26_51, shim_1_26_60]` ->
   `[shim_1_26_60, shim_1_26_51]` (SHIMS[0] is the fallback for unknown versions), and in
   `bot/test/unit/world/registry.test.ts` the fallback test expects `'1.26.60'`.
5. `bot/src/world/registry.ts` (`opts.version ?? '1.26.51'`) and the doc comment in
   `bot/src/world/index.ts`: `'1.26.60'`. (`bot/src/data/mining.ts` and `bot/src/skills/terrain/shapes.ts` loaded
   `bedrock_1.26.51` data then; one key since decision 0094.)
6. Fixtures: point `bot/test/unit/world/helpers.ts` (`fixtures/1.26.51/`, `createDeserializer('1.26.51')`)
   at `1.26.60`, or parametrize it like `fixture-replay.test.ts`; check the hashed runtime ids in
   `registry.test.ts` against `fixtures/1.26.60/world-chunks.jsonl.gz`.
7. Tests that hard-code `version: '1.26.51'` and RakNet (`bot/test/e2e/dig-truth.ts`, `move-truth.ts`, `nav-*`):
   import `E2E_VERSION` / `bdsTarget` from `bot/test/e2e/env.ts` so they follow the default.
8. `bot/scripts/record-fixture.ts` defaults (`version`, `bds`).
9. Docs: the runbook's version mentions (the chat `!status` example), this file.
10. Run `pnpm -r test`, `pnpm lint`, the default e2e suite on bds-dev, `pnpm e2e:nn`, and a 30 min
    soak before using it on the Realm ("Pins and upgrades").

Unit tests that use `'1.26.51'` as sample data (connection fakes, chat, metrics, versionGate,
realm) do not need to change.

## Differences between 1.26.51 and 1.26.60

- **Respawn order.** Sending `player_action respawn` together with the first client `respawn` state 2
  (before the server's state 1) leaves the player dead on 1.26.60.6: a correction pulls the bot back
  to the death point and a later `kill` produces no death. Working order: client `respawn` state 2 →
  server `respawn` state 1 → client `respawn` state 2 + `player_action respawn`
  (`bot/src/tasks/respawn.ts`). The old order worked on 1.26.51.1.
- **World time.** 1.26.60 sends no `set_time` packets. Time arrives through `sync_world_clocks`
  (`initialize_registry` at login, then `sync_state` every 12.8 s and right after `/time set`);
  `WorldClock` in `bot/src/tasks/night.ts` handles both.
- **Whispers.** `command_request` `/tell` works only with `version: 'latest'`; with `'52'` it is
  silently dropped.
- **Items.** `item_registry` has 2080 entries instead of 2076: new `disc_press`, `frostbite_spawn_egg`, `icicle`,
  `ice_crystal`.
- Nothing else: dig break ticks are within 1 tick of the 1.26.51 table in docs/digging.md, skills-input has 0
  corrections, nav, chat, reconnect and the world checks pass with the same assertions. More protocol behaviour
  measured on BDS: [runbook.md](runbook.md) "Behaviour measured on BDS".

## Block states

[Decision 0024](../decisions/0024-block-registry-from-bds-palette.md). minecraft-data's bedrock block states once
stopped at 1.26.30; 1.26.60 changed and added states, and every runtime id the registry cannot resolve is a solid
`unknown` block to the planner. The world registry builds its runtime-id table from a palette dumped from BDS itself.
Since decision 0094 the block data is minecraft-data 3.119.0's `bedrock_1.26.60`, which holds every state of the
1.26.60 dump; the numbers and state ids below are those of the 1.26.30 tables, and the palette matters for the next
version (1.26.70) and for 1.26.51.

**Re-dump for a new BDS** (one command; the container needs the truth pack: `node scripts/bds.mjs --profile reg pack`):

```sh
node tools/bump-version/dump-palette.mjs --profile reg            # bds-reg, writes bot/data/block-palette/<version>.json
node tools/bump-version/dump-palette.mjs --container bds-x --port 19999 --version 1.26.61   # any local BDS
```

The game version defaults to the container's `VERSION` without its 4th part (1.26.60.6 → 1.26.60).
For a new version (1.26.61): re-dump into `1.26.61.json`, set `blockPalette: '1.26.61'` in its version
shim (`bot/src/world/version-shims/`), run `pnpm --filter bot test` (registry-palette) and the
world-registry e2e. A version without a file falls back to minecraft-data's states (with a warning
when the shim names a missing file).

**Where:** `bot/data/block-palette/<version>.json`, loaded by `bot/src/world/version-shims/palette.ts`
(compact format 1: interned strings; per block the sorted state names with their NBT tag and values,
the default permutation and the valid combinations as mixed-radix indices; one block per line, so a
re-dump diffs per block; writer `tools/bump-version/lib/palette-format.mjs`).

**How the dump works** (about 26 s on bds-reg): `truth:palette` (packs/truth/src/palette.ts) enumerates
`BlockTypes.getAll()`, the states of each default permutation, every combination of the states'
`BlockStates` valid values, and `BlockPermutation.resolve` (combinations that throw are skipped: 0 on
1.26.60.6). The Script API view is not the network view: it also reports flattened-away **legacy
states** that the hash leaves out (`color` on 159 types such as every `*_stained_glass_pane` and
concrete powder, `top_slot_bit` on 114 slabs next to the real `minecraft:vertical_half`, `direction`
on 52 doors and others next to `minecraft:cardinal_direction`, `wall_block_type` on the 14 walls,
`wood_type`, `stone_slab_type*`, `coral_color`, `dead_bit`, ...: 39 state names). So the dumper also
places the default permutation of every type (`truth:palettestrip`, 256 per batch, 2 blocks apart),
reads the runtime ids the server sends for them, and per type drops the smallest state subset whose
hash matches a seen id. 1473 of 1480 types are verified that way; the 7 the probe cannot hold in place
(air, bubble_column, flowing_water, flowing_lava, soul_fire, unknown, and pink_concrete_powder, whose
cell held something else by the time it was read) drop the states the verified types mostly drop (`color` on
pink_concrete_powder); the world-registry e2e places them again.

**Numbers (BDS 1.26.60.6):**

| | |
|---|---|
| block types | 1480 (minecraft-data 1.26.30: 1356, all of them still present) |
| permutations (network) | 23 941 (Script API: 66 053 with the legacy states) |
| equal to a minecraft-data state (keep its state id) | 16 277 |
| palette-only states (state ids from 16 913 up) | 7 664 (0 since decision 0094) |
| file | 95 109 bytes (JSON) |
| load | 9 to 13 ms (read + expand); hashing all states 26 ms once per process (own FNV over the NBT bytes, `fastBlockHash`, equal to `blockHash` on every state); registry build 50 ms warm, the same as without the palette (prismarine dominates) |

What changed since 1.26.30 (palette against minecraft-data, by state names):

| Change | Blocks |
|---|---|
| `+minecraft:corner` (none, inner_left, inner_right, outer_left, outer_right) | all 64 stairs |
| `+minecraft:connection_east/north/south/west` | 57: every fence (not gates), glass pane, hard glass pane, iron and copper bars, trip_wire |
| `+minecraft:connection_*` incl. up (fire) / up and down (chorus_plant) | fire, chorus_plant |
| `+redstone_east/north/south/west` (none, side, up) | redstone_wire (1296 states, was 16) |
| new block types | 124: the poplar wood set (planks, log, wood, stripped, 3 leaves, stairs, slab, door, trapdoor, fence, gate, button, plate, signs, shelf, sapling), stairs / slab / double slab of every wool and concrete colour, icicle, ice_crystal, disc_press, shelf_mushroom, red_shrub, straw_bed |

Palette-only states take hardness and collision boxes (minecraft-data blockCollisionShapes) from the
closest minecraft-data state of the same block, or of a shape donor by name suffix for new blocks
(`_stairs` → oak_stairs, `_slab` → oak_slab, `_door` → wooden_door, `_fence` → oak_fence, `_planks` →
oak_planks, ...; palette.ts `shapeDonor`). icicle, ice_crystal, disc_press, shelf_mushroom and red_shrub
had no donor: full solid cubes, as unknown ids were, but with their real names.

BDS sends `minecraft:unknown` as runtime id **-2** (not its hash); the registry maps -2 to the unknown block.

**Verification** (`bot/test/unit/world/registry-palette.test.ts`; `bot/test/e2e/world-registry.test.ts`
on bds-reg): every palette state resolves to its own name and states; every runtime id of
`fixtures/1.26.60/world-chunks` resolves (0 unknown); one of every block type placed on bds-reg resolves to the truth
name with 0 unknown runtime ids; a strip of stairs, slabs, doors, trapdoors, walls, fences, panes, bars, wire, candles,
copper and new blocks resolves to the truth name and states, 0 mismatches. The stairs special case in the terrain
layer (`resolveNewerState`, decision 0022) is redundant (no stairs id is unknown any more; the unit test checks both
give the same boxes); it stays in place. The strip, row by row: decision 0024 "Measured".
