# 0004: bedrock-protocol pin for the Realm join

Date: 2026-10-28. Status: accepted (PLAN.md task 1.5, Realm readiness checklist item 1). Exit taken on
2026-11-16: npm 3.61.0 (section "Exit taken" at the end).

## Question

The Realm readiness checklist (PLAN.md section 2) asks for bedrock-protocol "pinned to a commit at
or after PR #839, or to the release that contains it". Which pin does the bot use?

## Facts (checked 2026-10-28)

- npm: newest bedrock-protocol is **3.60.1** (2026-09-22). `npm view bedrock-protocol versions`
  lists nothing newer. No GitHub release after 3.60.1.
- master since the 3.60.1 release commit `69c5141f` (GitHub compare API):

  | Commit | PR | Change |
  |---|---|---|
  | `f4fe1e8a` | #835 | CI gate (`.github` only) |
  | `f0ac6151` | #834 | `nbtLoop` read size fix in `src/datatypes/compiler-minecraft.js` (affects `level_event_generic`) |
  | `c9e1fbf2` | #839 | `src/client/auth.js`: use the regional signalling host `signal-<region>.franchise.minecraft-services.net` only if it resolves in DNS, else keep the default `signal.franchise.minecraft-services.net`. Fixes #832 (Realm join fails with `ENOTFOUND` in most regions) |
  | `de199f0f` | #838 | docs spelling (head of master) |

  The `src/` difference between 3.60.1 and `c9e1fbf2` is those two files only. `package.json` still
  says `3.60.1` (no version bump), `minecraft-data` is still `^3.117.0`.
- Why #839 matters: in 3.60.1, `realmAuthenticate()` sets `options.nethernet._signallingHost` to
  `signal-<regionName>.franchise.minecraft-services.net` from the Realms join answer
  (`sessionRegionData.regionName`) unconditionally. Most regions have no such DNS name, so the
  services-signalling WebSocket fails and the join never starts. This is the most likely failure
  of a first Realm join with 3.60.1 (PLAN.md risk "Realm join over NetherNet fails").

## Options

1. **Stay on npm 3.60.1** and wait. Simple, but the first Realm join probably fails in most regions.
2. **pnpm git dependency on the #839 merge commit** (`github:PrismarineJS/bedrock-protocol#c9e1fbf2...`).
3. **pnpm patch of 3.60.1** backporting #839 (and #834), like `patches/minecraft-data@3.117.0.patch`.
   Keeps the npm tarball, but the patch is our own code to maintain and can drift from upstream.
4. Own fork on GitHub. Needs an account and pushes; out of scope for agents (playbook step 5).

## Decision

Option 2. `bot/package.json`:

```json
"bedrock-protocol": "github:PrismarineJS/bedrock-protocol#c9e1fbf21dc6abde8d89920996575791b79e66cf"
```

The pin is the #839 merge commit itself (master head `de199f0f` only adds a docs change).
`packs/truth` (dev dependency, used for its own e2e helper) and `tools/bump-version` (sandbox
verification) stay on npm 3.60.1; they never join a Realm.

## Verification (2026-10-28, pnpm 12.16.1, Node 24.22.1, Windows 11)

- `pnpm install` resolved it in under 2 s; the lockfile records
  `https://codeload.github.com/PrismarineJS/bedrock-protocol/tar.gz/c9e1fbf2...` with
  `gitHosted: true` and a sha512 integrity.
- A fresh `pnpm install --frozen-lockfile` with an empty store (a scratch copy of the workspace
  manifests, lockfile and `patches/`) installed 431 packages in 12 s. In it: `src/client/auth.js`
  contains the DNS fallback, `Options.Versions['1.26.60'] === 2225` (the minecraft-data patch
  still applies through the root `overrides`), and `raknet-native` loads its Windows prebuild
  (no build script; `allowBuilds: raknet-native: false` unchanged).
- No `prepare`/`install` script in bedrock-protocol, so pnpm needs no build step for the git
  dependency; the git tree has the same runtime files as the npm tarball.
- Unit tests: `bot/test/unit/realm.test.ts` runs the installed `realmAuthenticate()` with the bot's
  Realm options against a stubbed Realms API and stubbed DNS: a resolvable regional host is used,
  an unresolvable one falls back to the default (fails on 3.60.1).
- e2e: the whole Phase 1 suite plus world-* and skills-input passed with the pin against BDS
  1.26.60.6 (`bds60`, RakNet, game version 1.26.60) and against BDS 1.26.51.1 over NetherNet
  (`bds-nn`). See docs/versions.md for the tables.

## Risks and exit

- GitHub archive tarballs are not guaranteed byte-stable. If codeload ever serves a different
  tarball for the commit, a frozen install fails with an integrity error (it does not silently
  install something else). Fix: `pnpm install` to re-lock, after checking the diff.
- Installs need network access to codeload.github.com.
- **Exit**: when an npm release newer than 3.60.1 contains #839 (check HISTORY.md for "Fall back to
  the default signalling host"), replace the specifier with that exact version, re-lock, rerun unit
  and e2e on both transports. If that release also ships minecraft-data with 1.26.60, drop
  `patches/minecraft-data@3.117.0.patch` and its `patchedDependencies` entry in the same change.
- Rollback: set `"bedrock-protocol": "3.60.1"` and `pnpm install`. Everything except the Realm
  signalling fallback keeps working (the realm.test.ts fallback case then fails, on purpose).

## Still needed before the Realm join (not code)

The pin covers checklist item 1 only. The Realm runs the newest game version (1.26.60 today), so the
bot must speak it (`--version 1.26.60`, or flip the default, see docs/versions.md), the human signs
in once (docs/runbook.md "Realm join"), and co-players are told about the bot.

## Exit taken (2026-11-16, Track U1)

bedrock-protocol 3.61.0 (npm, 2026-10-29) contains #834 and #839 (its HISTORY.md lists both) and #842, which sets
`CURRENT_VERSION` to 1.26.60 and extends the README's version list; `src/` differs from `c9e1fbf2` only in
`options.js`. `bot/package.json` now says `"bedrock-protocol": "3.61.0"`, as do `packs/truth` and
`tools/bump-version`; `patches/bedrock-protocol.patch` applies unchanged. minecraft-data moved to 3.118.0 in the
same change (docs/dev/versions.md "1.26.65 and the npm releases", decision 0093). Rollback: the git specifier above and
minecraft-data 3.117.0 with its 1.26.60 patch.

## Measured: e2e before the flip to 1.26.60

2026-10-28, bedrock-protocol pinned to `c9e1fbf2`. Durations in ms from vitest's verbose reporter. bds-dev ran with
the defaults (`BDS_E2E=1 vitest run --project e2e test/e2e/{echo,chat,reconnect,keepalive}`); bds60 and bds-nn ran
every listed suite through `bot/scripts/e2e-profile.ts`, all suites against the one container.

| Test | bds-dev 1.26.51 RakNet | bds60 1.26.60 RakNet | bds-nn 1.26.51 NetherNet |
|---|---|---|---|
| echo: spawn at y -60, console say within 10 s | pass 2018 | pass 2017 | pass 3055 |
| echo: CLI prints the say, exits 0 | pass 2376 | pass 2440 | pass 3330 |
| chat: `say !status` reply seen by another player | pass 231 | pass 200 | pass 174 |
| chat: `tell !pos`, `say !help` | pass 507 | pass 398 | pass 288 |
| chat: owner allow-list | pass 2142 | pass 2159 | pass 2045 |
| chat: ignores `@truth` lines | pass 719 | pass 642 | pass 642 |
| chat: CLI `say !quit` exits 0 | pass 5754 | pass 5804 | pass 7997 |
| reconnect: back after `docker restart` | pass 22987 (back in 18.3 s) | pass 27713 (23.7 s) | pass 23593 (18.5 s) |
| reconnect: console kick, reason logged | pass 7117 (2.6 s)¹ | pass 7152 (2.7 s) | pass 8650 (3.4 s) |
| reconnect: version gate refuses, no retry | pass 1285 | pass 1287 | pass 1017 |
| keepalive: nudges keep position, no correction | pass 15498 | pass 15475 | pass 16556 |
| keepalive soak (2 tests, `BDS_SOAK=1`) | skipped | skipped | skipped |
| world-updates: 20 truth:set within 2 ticks | n/a² | pass 4472 | pass 3897 |
| world-updates: 5x5x5 fill, checksum = truth | n/a² | pass 494 | pass 502 |
| world-entities: spawnitem tracked and removed | n/a² | pass 1984 | pass 1944 |
| world-entities: give 5 logs = truth:inv | n/a² | pass 966 | pass 900 |
| world-chunks: flat layers within 48 blocks | n/a² | pass 435 | pass 447 |
| world-chunks: 200 random blocks = truth, 100 % | n/a² | pass 994 | pass 927 |
| world-chunks: unloaded columns undefined | n/a² | pass 0 | pass 0 |
| skills-input (a) idle 60 ticks | n/a² | pass 3952 | pass 3939 |
| skills-input 6-tick walk | n/a² | pass 3136 | pass 3050 |
| skills-input (b) walk 100 ticks, truth within 0.05 | n/a² | pass 7802 | pass 7750 |
| skills-input (c) turn and walk | n/a² | pass 5453 | pass 5400 |
| skills-input (d) 3-block jump corrected once | n/a² | pass 3904 | pass 3799 |
| skills-input (e) jump in place | n/a² | pass 2987 | pass 2850 |
| world-record (`WORLD_RECORD=1`) | skipped | pass (recorded fixtures/1.26.60/world-chunks) | skipped |

¹ The first default run failed this test because another run restarted bds-dev in the middle of it (two E2EKick
sessions in the server log); the rerun on a quiet bds-dev passed.
² bds-world and bds-phys (the default targets of these suites) were stopped during this run; the same code paths
passed against bds60 and bds-nn.

NetherNet: spawn about 1 s later (echo 3.0 s against 2.0 s), a kick-reconnect 3.4 s against 2.6 s, across `docker
restart` 18.5 s as on RakNet; once spawned, the packet timing is the same.

## Measured: the flip to 1.26.60

The default moved from 1.26.51 to 1.26.60 on 2026-10-28 as one change set (the file list is
docs/dev/versions.md "Changing the default version"). Gates, in order, all green:

| Gate | Result |
|---|---|
| `pnpm -r test` | bot 30 files / 266 tests passed, truth pack 9 passed (also green with `FIXTURE_VERSION=1.26.51`) |
| `pnpm lint` | clean (eslint + tsc) |
| `BDS_E2E=1 pnpm --filter bot test:e2e` (bds-dev, bds-world, bds-move, bds-dig at 1.26.60.6) | 14 files passed, 1 skipped (world-record); 49 passed, 3 skipped, 459 s; same counts as the 1.26.51 baseline |
| `pnpm e2e:nn` (bds-nn 1.26.60.6, NetherNet; now also nav-* and dig on bds-nn) | 14 files passed, 1 skipped; 49 passed, 3 skipped, 476 s |
| rollback: `node scripts/e2e-profile.ts dev51 test/e2e/echo test/e2e/chat test/e2e/world-chunks` | 10 passed (after a fresh world, below) |
| 30 min AFK soak on bds-dev (`--task afk --duration 1800`) | green: spawned once as AfkBot, 7 nudges, 0 corrections, 0 kicks, 0 reconnects, 0 warnings; exit 0 after 1800 s (disconnects.jsonl: spawnedMs 1800007, kind client) |
| 8 h AFK soak on bds-soak (`--task afk --duration 28800 --health-port 9464`) | green: 119 nudges, 0 corrections, 0 kicks, 0 reconnects, 0 deaths; exit 0, `bot/logs/soak/metrics.json` complete |
| Realm (1.26.60) | joined and stayed ("Measured: the first Realm join") |

The first dev51 rollback run failed `world-chunks` "flat-world layers" at (-35, -61, 4): the reused 1.26.51 world
really had dirt there (`testforblock` on the server said so; the 200-position truth comparison in the same run passed
100 %). World state left by earlier runs, not a version effect; with a fresh `docker/data/dev51/worlds/dev` all 10
tests passed. Dig break ticks stayed within 1 tick of the 1.26.51 table in docs/digging.md, server reach still
accepted at 9.85 and ignored at 10.24; reconnect took 28.2 s including the restart.

## Measured: the first Realm join

2026-10-29, game 1.26.60, commit `0411263` plus `patches/bedrock-protocol.patch`; a separate bot account on the
owner's Realm, difficulty normal, owner commands from the Realm chat.

- **Join**: `realms.pickRealm` found the Realm by name. The join record named a regional signalling host that
  resolves in DNS but answers HTTP 404 on `/ws/v1.0/messaging/connect`: bedrock-protocol gave `Signal connection
  closed unexpectedly` five times and gave up. With `patches/bedrock-protocol.patch` (one retry on the default host
  `signal.franchise.minecraft-services.net`) the bot spawned about 10 s after sign-in. Token cache: device code
  entered once; every later run (including reconnects 8 h later) signed in from the cache without a prompt.
- **Survival**: the bot was killed by a zombie 7 s after its first spawn (the world spawn is unlit). Respawn worked
  with the 1.26.60 order; `--home` plus walking (on by default for Realm targets) brought it back over 170 blocks of
  real terrain, 0 corrections.
- **24 h stay** (`--task afk --home <x,y,z> --health-port 9465 --duration 86400`): after about 7.5 h two sessions of
  1 h 13 min and 6 h 14 min, 112 nudges, 0 corrections, 0 deaths, 0 idle kicks. Session 1 ended with `Signal
  connection closed (1001): Signaling server instance is shutting down` (kind `error`): a signalling-service restart
  also ends the game session in bedrock-protocol; the reconnect spawned again 1 s later. Session 2 ended with the
  owner kicking the bot on purpose (`kicked: kicked`); back in 9 s.
- **Capture size**: the Realm packet capture grows about 45 MB/h gzipped (chunks and entity moves), about 1 GB a day.
- **Chat**: the client's profanity filter can mask digit runs as `####` in replies (`!pos`, `!home`); the server-side
  text is intact.
- **Health port**: a bind failure is fatal (exit 2) so two bots never share one `/metrics`; the local soak used 9464,
  the Realm run 9465.

## Open points: the Realm

- Whether the Realms API or the server rejects a wrong game version first, and with what message.
- The raw Realm idle-kick time and reason with nudges off (community figure 10 to 15 min); whether the client-side
  "press any button" AFK screen has a server-side counterpart. With the 240 s nudge: no kick in 6 h 14 min. How to
  measure it: docs/runbook.md "Measuring the Realm idle kick".
- Reconnect across a Realm restart and a game update, and the owner's own client joining or leaving (a
  signalling-service restart and a kick are verified).
- How long the cached tokens stay valid before a new device code is needed (8 h verified).
- Whether `/tell` (update whispers) works for a non-operator on a Realm; the notifier also logs.
- Chat style on the Realm (decision 0050): whether the bot account is an operator (`/tellraw`), whether the Realm
  relays `§` codes and newlines as BDS does, how the owner's client draws them (`!colors`), and whether a tellraw
  message avoids the `####` digit masking the client applies to player chat.
- Whether an established NetherNet session could survive a signalling-service restart (bedrock-protocol ends it;
  the reconnect covers it in about 1 s).
