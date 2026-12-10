# 0075: The server as a test bench (op detection, commands from the bot, recovery, repeated runs)

Date: 2026-11-08. Status: accepted (Track T1; builds on [0050](0050-chat-style.md) (the bot's own slash commands and
their byte limit) and the death and respawn handling (`tasks/respawn.ts`); the trips it runs are Track F5b's cave flight,
[0069](0069-cave-flight.md), and the walks of the navigator). Guide: [../runbook.md](../runbook.md) "The Realm as a test
server (Track T1)".

## Context

The owner (2026-11-08): "I can even turn on cheats on the server so the bot can teleport itself and give itself elytra if
it dies and whatnot. That way the realm can be a final test server." Cave flight (`flyCave`) is to be turned on live and
tested on the Realm by repeated runs. Until now every repeated run was an e2e on local BDS, where the truth pack
teleports, kits and kills; on the Realm the only lever is the bot's own `command_request` once it is an operator. A cave
death on the Realm (2026-11-06) also showed what a test run must survive: the bot respawned 600 blocks away without its
kit and walked home.

## Decisions

1. **The rights are measured, not assumed** (`skills/test/ops.ts`). Two sources: what the server sends (start_game
   `permission_level`, `enable_commands`, `achievements_disabled`; every `update_abilities` with `permission_level` and
   `command_permission`, which BDS resends at once on `op` / `deop`) and a probe, `/testfor @s`, which needs the same
   operator level as `/tp`, `/give`, `/effect` and `/replaceitem` and answers with a success message. The verdict is `op`
   only after a successful probe that no later `update_abilities` contradicts; a demotion (`command_permission normal`)
   or commands off (`enable_commands false`) is `not_op` without sending anything. Rejected: the packets alone (a Realm
   may say operator while cheats are off; only the probe shows that the commands run), the probe alone (a de-op while
   online would go unnoticed for the probe's lifetime). The values are logged at every spawn (`ops: start_game ...`), so
   the first Realm session with the code says what the Realm sends.
2. **One runner sends the bot's commands and reads the answers** (`skills/test/command.ts`). `command_request` under a
   fresh origin uuid (chat/route.ts `commandRequestPacket`, now also used by the RL bridge), the `command_output` with
   that uuid is the answer (`success_count`, the first message id and its parameters). One command at a time with a
   150 ms gap, at most 60 a minute, never one over route.ts SLASH_MAX bytes (511 drops the connection), every command
   and its result in the log. A command without an answer times out after 5 s: `/tellraw` succeeds silently, so no
   answer is not a refusal.
3. **Everything that acts is behind `testMode` (default off)** and the rights. Off: `!test` only answers, no command is
   sent, a death goes exactly as before (the afk task walks home). On without the rights: the bot says "the test harness
   needs cheats on and the bot op'd" once and sends nothing. The detector's listeners and its log line run either way
   (they send nothing).
4. **A run is the owner's own command** (`skills/test/series.ts`). `!test cave` dispatches `!fly cave_end` to the chat
   handler as the owner's line (the natural-language executor's way), `!test route r1` `!fly route r1`, `!test goto`
   `!goto`. The harness adds nothing to the trip: what is tested is what the owner would type. The end of a run is the
   trip's own end line and then the bot idle (no user process, not gliding, no corridor trip open between its steps)
   for 2 s; arrival is measured by the harness (the feet within 2.5 blocks of the goal cell), the flown share from the
   gliding flag over the path, the damage from the health, the bail-outs and rockets from the corridor end line. No
   hook in the flight code was needed; a structured trip report from Track F8 would replace the end-line parsing.
5. **Recovery puts the bot back** (`skills/test/recovery.ts`). Before every run: `/effect instant_health` and
   `saturation` when health or food is short, the kit (`testKit`: what the bot carried at the series start, a kit file,
   or a list) by `/replaceitem` into an empty worn slot and `/give` for the rest (a worn slot holding something else,
   the elytra in place of the chestplate, is never overwritten), a fresh elytra by `/replaceitem` in the slot of one
   with fewer than 100 uses, then `/tp` to the run's start and a wait for the body, the chunks and the
   ground. After a death the same restore runs at the series' start once the respawn is through, and the afk task's
   walk home is skipped while a series runs (`respawnClaimed`, read by tasks/registry.ts), so a walk and a teleport
   never race. In a run: `/effect instant_health` below 14 health; no progress for 60 s ends the run (stuck) and
   teleports back; 600 s is the run's time limit. These four limits are constants (`TEST_LIMITS` in
   skills/test/series.ts), not settings: only `testMode` and `testKit` are settings, because the panel state budgets
   had about 100 bytes left (the full state went from 36 901 to 37 347 bytes with the two rows and its cap from
   37 000 to 38 000; `!help settings` from 7 to 8 messages).
6. **Records on the bot's machine**: one JSON line per run and a summary line per series in
   `<config dir>/tests/<time>-<series>.jsonl` (`~/.bedrockbot/tests/` on the Mac), a short chat line per run and the
   summary in chat (the byte limits of docs/chat-style.md hold: the lines stay under 250 characters).

## Consequences

- Cheats disable achievements in that world for good (start_game `achievements_disabled` stays true); that is the
  owner's choice and the runbook says so.
- The kit cannot carry enchantments (Bedrock's `/give` has no enchantment component) or the contents of a shulker box;
  loose rockets are given instead of the fireworks box.
- An operator bot can be ordered to run commands only through `!test` and its own restore; no chat command takes a
  free-form slash command.
- Open: what the Realm sends for an op'd bot with cheats on (logged at the next spawn); whether `/tp` into unloaded
  Realm chunks settles within 15 s; a structured trip report (flown share, bail-outs) from the flight code.

## Measured

BDS 1.26.60.6 (bds-fly3, allow-cheats on, 2026-11-08):

| | operator | after a console `deop` (online) |
|---|---|---|
| start_game | `permission_level` operator, `enable_commands` true, `achievements_disabled` true; then `set_commands_enabled` true | (no new start_game) |
| update_abilities | operator / operator (twice at login) | member / normal, within 0.2 s (and operator again on `op`) |
| available_commands | 82 commands with give, effect, replaceitem, testfor, kill (`tp` is an alias of `teleport`) | (not resent) |
| `/testfor @s` | 1, `commands.testfor.success` | 0, `commands.generic.permission.selector` |
| `/tp @s x y z`, `/give`, `/replaceitem`, `/effect`, `/clear` | 1, `commands.tp.success.coordinates`, `commands.give.success`, ... | 0, `commands.generic.permission.selector` |
| `/me`, `/tellraw` | `/me` comes back as chat, `/tellraw` as a `json_whisper` text; neither sends a command_output | `/me` still works |

Answers come 40 to 110 ms after the request; an unknown command answers `commands.generic.unknown`, bad arguments
`commands.generic.syntax`. The fresh-elytra threshold of decision 5 is 250 uses today (enough for a run of about
3 700 blocks: the takeoff refuses a trip its elytra does not cover), not 100; an elytra with Mending is kept and noted
(docs/runbook.md "The Realm as a test server").

## Addendum (2026-12-07): only a change voids the probe (Track RF4)

On the Realm the server took the bot's op flags (update_abilities member / normal) while its commands kept working, and
resent the same member / normal after every teleport. Each resend moved the signals' time past the probe, so the verdict
fell back to `not_op` and `!test cmd` was refused until `!test op` probed again. Decided: an `update_abilities` that says
what the server said before changes nothing (its time is not taken); only a change (a /deop after the probe, a /op)
counts against a probe that worked. Details in [../dev/runbook.md](../dev/runbook.md) "The Realm as a test server".

## Addendum (2026-12-09): a command that changed nothing is no refusal (Track RF6)

A `/fill` over blocks already so answers `success_count` 0 with its own success message (`commands.fill.success
[0]`); the runner logged it as a WARN `refused` and `!run` said `refused`. Decided: a 0 count answered with the
command's own `.success` message is `none` (ran, changed nothing): logged at info, counted apart, and `!run` says
`ran, changed nothing`; a 0 count with any other message stays a refusal. Measured: unit (test-command.test.ts,
fails on the base source).

## Addendum (2026-12-09): a query that matched nothing is an answer (Track RF7)

`/testfor` with no player answered a 0 count with `commands.testfor.failed` and the runner logged a WARN `refused`.
Decided: a 0 count whose message says no target matched (`commands.generic.noTargetMatch`, `commands.testfor*.failed`)
is `none` with `noMatch`: logged at info and `!run` says `ran, no match`; a permission refusal stays one. Measured: unit
rf7.test.ts (2 cases, fail on the base source).

## Addendum (2026-12-09): every plain "nothing matched" is an answer (Track RF8)

`/clear` of an item nobody carried still answered `commands.clear.failure.no.items` and was logged as `refused`.
Decided: the no-match list (skills/test/command.ts `NO_MATCH`) holds every Bedrock message that says a command found
nothing to act on: no target, `/testfor*` failed, `/clear` no items, an effect not active, `/execute if` false, a
score test failed, a tag not removed, a compare failed, a `/locate` or a list with none, a ticking area not found;
a permission, syntax or unknown-item refusal stays one. Measured: unit rf8.test.ts (fails on the base source).

## Addendum (2026-12-09): only the bot's own abilities count (Track OP2)

On the Realm the bot twice logged `update_abilities permission member, commands normal` with nothing of its own before
it, and refused every `!test cmd` (`the server gives me member rights`) until a restart; at a login three arrived in the
same millisecond (operator, member, operator). The server sends every player's `update_abilities` to every player (one
per player at a join, and again when a player is op'd or de-op'd), `entity_unique_id` saying whose; the detector read
each as the bot's. The Realm's member / normal "after every teleport" of the RF4 addendum was most likely the same.
Decided: only an `update_abilities` whose `entity_unique_id` is start_game's `entity_id` changes the signals (the others
are counted, `othersIgnored`); and a `not_op` that rests on the server's word alone (a demotion no probe has answered
since) is probed once before a command is refused, so a wrong signal cannot block the commands for hours. Cheats off is
still refused without a probe. Measured on bds-fly3: a second, raw client joined as an operator and was de-op'd: the bot
received that player's `update_abilities` (operator at the join, member / normal at the deop, its own id; its teleport
and death sent none), and the base detector fell to `not_op`; with the change it stays `op` and sends no probe. On BDS
1.26.60.6 `entity_unique_id` (li64) decodes as a 64-bit object, not a bigint: it is read by its value. A console deop of
the bot now costs one refused probe. Unit test-ops.test.ts (fails on the base source), e2e test-harness.test.ts.

## Addendum (2026-12-09): a run may start where it is told to (Track M14)

Every `!test mobs` run was healed and fed first (instant_health and saturation), so a floor that needs a weak or hungry
bot (the shell, decision 0079 decision 75) was never tried on the Realm, and armour absorbs a `/damage` meant to set the
health. Decided: `keephealth` and `keepfood` leave out their half of the restore; `health N` (1 to 20 in halves) and
`food N` (0 to 20) set them before the summons (`setVitals` in skills/test/recovery.ts): the food first, by
`/effect hunger` bursts (amplifier 255, then sized to the rest), the health after by `/damage` with the first cause in
`VITALS_CAUSES` (`override`, `void`, `starve`, `magic`) that lands 90 % of the cut; a run whose vitals were not reached
is a setup failure, not a result, and its line says why (`not run (...)`). A food under 18 is refused at once while the
bot carries something it would eat (it eats under 18: on bds-pve, bread carried, the food stood at 9 after 12 bursts). The run line starts `from health 6 food 4`. Also decided: what `!test mobs` says after
its operator check (the refusals, the start line, each run's line, the summary) is tagged `quiet`: the check is awaited,
so these lines came after the handler returned, untagged they were `verbose`, and the game channel hid every one (since
the chat levels; `pve-testmobs`'s first case failed on the base, its refusal logged `(not in the game)`). Measured: unit
m14-shell.test.ts (fails on the base source); bds-pve `pve-testmobs` (decision 0079 "Measured: Track M14").
