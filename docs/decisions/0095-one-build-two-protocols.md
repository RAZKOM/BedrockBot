# 0095: One build, two protocols (Track U2)

Date: 2026-11-16. Status: accepted. Details and numbers: [../versions.md](../versions.md) "One build, two
protocols" and "1.26.70 preview".

## Context

The Realm runs 1.26.60 or 1.26.65 (protocol 2225). The 1.26.70 previews speak 2259, and the Realm will move on the
day 1.26.70 is released. Up to now the bot spoke the one version it was given. A server on another protocol
refuses it (`outdated_client` / `outdated_server`), so a release-day move meant a redeploy or a config change on the
day itself. A BDS advertises its protocol in its ping; a Realm has no ping, so the bot cannot know its protocol
before it logs in. No minecraft-data release has 1.26.70 yet.

## Decision

1. **The version is picked per session.** With no pinned version (or `auto`), the bot's candidates are the
   preferred version (1.26.60), then every version with a world shim that bedrock-protocol speaks, newest first.
   A server with a ping gets the candidate of its advertised protocol. A Realm gets the version that last spawned,
   else the preferred one. After a terminal version refusal it gets the next candidate not refused yet, once, 1 s
   later. A pinned version is the only candidate and behaves as before.
2. **The world model follows the session's version** (`conn.sessionVersion`): the registry reads it at every
   start_game and loads that version's palette. Decision 0094 keeps state ids stable across sessions.
3. **1.26.70's protocol data is derived, not downloaded.** A recipe of named edits to 1.26.60's `protocol.json`
   (`tools/bump-version/derive/1.26.70.mjs`) is written from Mojang's docs and two independent implementations.
   It is marked `releaseType: 'beta'` until upstream ships the version, and bedrock-protocol is patched to speak
   beta entries. Each edit checks the form of what it changes, and a unit test ties the recipe to the patch.
4. **NetherNet LAN discovery accepts the preview's type-3 packets** (`patches/nethernet@1.1.2.patch`): the
   preview has no RakNet, and its discovery answer comes wrapped.
5. **Blocks newer than the block data** keep the safe defaults of decision 0094:
   - walls, stairs and slabs take a donor's shape;
   - other new blocks are full cubes the digger refuses;
   - measured stack sizes come from `NEWER_ITEM_STACKS`.

## Consequences

- One deploy before release day covers both protocols. On the day, a Realm that moved refuses 1.26.60 and the bot
  joins on 1.26.70 about 2.3 s later (measured against the preview with the ping removed). Every reconnect
  afterwards starts with 1.26.70, the version that last spawned.
- The 2225 path does not change: against BDS 1.26.65.1, `auto` and `--version 1.26.60` send the same packets.
- A deployed config, env or service definition that pins a version keeps the old behaviour. `auto` needs the pin
  removed.
- If the release's protocol number differs from the preview's, the 1.26.70 attempt is refused as well, and the bot
  stays refused until the data is derived again (or taken from minecraft-data) and deployed. The rest of the
  behaviour is unchanged.
- When a minecraft-data release ships 1.26.70: drop the recipe, its patch entry and the beta hunk in one change
  (tools/bump-version playbook, "A preview's protocol").
- Rollback: pin `--version 1.26.60` (no code change), or revert the change and `pnpm install`.

## Measured

Local BDS, 2026-11-16:

| Case | Result |
|---|---|
| `auto` against BDS 1.26.65.1 (RakNet) and BDS 1.26.70.24 (NetherNet) | spawned on 1.26.60 and on 1.26.70; 0 unknown runtime ids; chat came back |
| `auto` with the ping protocol removed (a Realm's case): BDS 1.26.70.24 | refused 1.26.60 (`outdated_client`), spawned on 1.26.70 about 2.3 s later |
| the same against BDS 1.26.65.1 | spawned on 1.26.60 at once |
| `auto` against `--version 1.26.60` on BDS 1.26.65.1, the packets the bot sends | the same 13 packets in the same order; the only difference was the runtime id the server assigned (inputs compared with their varying fields masked) |
| the CLI (`node src/index.ts --no-config`, no `--version`) against both servers | exit 0 |

## Measured: the 1.26.70 preview

BDS 1.26.70.24 (NetherNet LAN, flat world, truth pack; the bot on 1.26.70 through `e2e-profile.ts custom`):

| Check | Result |
|---|---|
| `verify.mjs 1.26.70 --deps self --transport nethernet --chunk 3,3` | pass: login 2.0 s, spawn 3.1 s, subchunk, 20-tick walk with 0 corrections, 0 decode errors; the server lists 2109 items (BDS 1.26.65.1: 2080) |
| e2e echo, chat, keepalive, world-chunks, world-updates, world-entities, skills-input | passed |
| e2e world-registry: one of every block type the server registers, and the strip | 0 unknown runtime ids (the strip skips disc_press, which 1.26.70 removed) |
| e2e nav-stairs, nav-fence, nav-water, nav-ladder, nav-flat | 31 of 31 |
| e2e dig: the earlier cases and the 7 blocks whose data changed | all passed; obsidian 131 ticks, white wool slab 23, white concrete slab 26, poplar log 14, stone 22, iron ore 22 (the table's 132, 24, 27, 15, 23, 23) |
| e2e data-truth: stack sizes | 1651 item types compared, 0 differ (2 before `NEWER_ITEM_STACKS`) |
| e2e data-truth: standing heights | 24 of 24: the 14 of 1.26.65.1, and 10 new blocks (snow_bricks, brittle_ice, polished_calcite, calcite_pillar, chiseled_soulshale, chiseled_packed_ice 1; calcite_wall and polished_calcite_brick_wall 1.5; packed_ice_brick_slab 0.5; snow_brick_stairs 1) |
| e2e pve-combat, the zombie fight | 2 of 2 |
| e2e read-errors with both boxes named (`P1_BOTHNAMED=1`) | 2 of 2, no unreadable packet |
| e2e test-inv | 13 of 13 |
| e2e reconnect | the bot came back after `docker restart` (30 s) and after a kick (3.3 to 3.5 s), and the refusal case passed. The tick count of the duplicate check read 43 or 44 against a limit of 42 in 2 runs, the same as on BDS 1.26.65.1 (decision 0094 "Measured") |

## Open points

What is not proven on 2259: the music and data store packets (none seen); a Realm on 1.26.70; NetherNet with
services signalling (the Realm path) on 2259; an ack for the type-3 discovery packets (none of four tried stopped the
copies; a spawn works without one). The release may change the protocol number: then the 1.26.70 attempt is refused
too, and the data is derived again for the release or taken from minecraft-data's branch (tools/bump-version
playbook, "A preview's protocol").

## Addendum (2026-12-09): the version that joined goes first, and its fallback is not an incident (Track VP1)

On a Realm on 1.26.70 every start logged in with 1.26.60 first, was kicked with `outdated_client`, waited 1 s and
joined with 1.26.70. The planned fallback logged two warnings and raised the away note `the bot was kicked`, which the
owner read as an incident. The version that last spawned lived in memory only, so a restart always began with the
preferred version.

Decided:
- The version that joined is kept per server (`connection/versionMemory.ts`, `<config dir>/versions/<server>.json`)
  and is the first one tried at the next start when no ping decides (a Realm), so a start costs no refused login.
  When the server refuses it, the fallback runs as before over the configured order, and the version that joins
  replaces it. A remembered version that is not a candidate (another configuration, a pin) is ignored.
- A terminal version refusal that the bot answers with its next version is not an incident: the close carries
  `versionRetry`, no `connection.kicked` event (no away note, no Discord message), no `kick reason:` warning, one
  INFO line. A non-version kick and the refusal of the last candidate are told as before.

Rejected: keeping the remembered version in the token cache folder (that folder holds sign-in secrets only); a probe
before the login (a Realm has no ping).

Measured: unit `connection-version-probe` (the probe refusal raises no event and no note and logs one INFO line; a
real kick and the last refusal still note; the remembered version is the only login at the next start; a remembered
version that is refused falls back and is replaced); 4 of its 6 cases fail on the base source. Details in
[../dev/versions.md](../dev/versions.md) "One build, two protocols".

## Addendum (2026-12-09): the start line says which version goes first (Track RF8)

After Track VP1 the Realm's start line still named the configured order (`game version 1.26.60 (else 1.26.70,
1.26.51)`) while the remembered version was tried first. Decided: it reads `game version 1.26.70 first (it joined last
time), else 1.26.60, 1.26.51` when a remembered version is a candidate and not already first (connection/versionMemory.ts
`versionOrderText`); otherwise the configured order as before. Measured: unit rf8.test.ts.
