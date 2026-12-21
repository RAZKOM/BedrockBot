# 0012: one process manager with fixed priorities; runtime settings read live and persisted next to the config

Date: 2026-10-29. Status: accepted (PLAN.md tasks 7.8 and 7.9, Track Q). Server: BDS 1.26.60.6
(`bds-core`, flat world, difficulty normal, truth pack). Details and numbers:
[../processes.md](../processes.md).

## Decisions

1. **One active process, chosen every tick by priority (Baritone's model).** Every behaviour that
   moves the bot is a `Process` with `wants()`, `start / pause / resume / release / stop`, `tick()` and
   `status()`. The manager gives control to the highest-priority process that wants it and pauses
   (never stops) the one it replaces. This replaces the ad hoc cooperation of wave 5
   (`PveController.ownsMovement()` as night safety's `inactive`, the AFK task's `busy`, the
   foreground / episode split inside pve.ts) with one rule set that later tracks can join.

2. **Fixed priorities: flee 100 > guard in place 85 > night 80 > guard fight 60 > user commands 40 >
   home return 20.** Guard has a state-dependent priority: defending in place (inside the shelter or at
   low health) does not leave the shelter, so it may pre-empt the night process; a normal guard fight
   may not (on the way to the shelter the bot does not stop for fights, as before). A change from wave
   5: night now outranks the owner's commands, so a `!follow` at night waits until dawn instead of
   keeping the bot outside (the Realm goal is surviving the night on normal).

3. **User commands stack; same name replaces.** A new command pre-empts the running one, which
   resumes when the new one ends; `!stop` ends all of them. A new command drops a pending home return
   (the owner moved the bot on purpose). `!pause` holds only user processes: guard, flee and night keep
   protecting the bot.

4. **Pre-emption cancels the skill, keeps the intent.** Processes carry a token bumped on every
   pause / stop; async results with an old token are ignored, so a goto cancelled by a guard fight does
   not report `interrupted` to the owner. Resume re-plans (goto), restarts (follow), re-aims (come) or
   continues the state machine from find-tree (gather). A paused guard fight is dropped and re-picked.

5. **Death and settling are manager-wide.** While dead or until the chunks around the respawn point
   are in, nothing runs. At a death the user processes are dropped except gather (as `--task gather`
   resumes after a death); the after-respawn hook requests the home return process.

6. **Night safety keeps its state machine.** NightSafety (tasks/night.ts) still owns the clock, the
   attempt budget, the retry delay and dawn; in process-manager mode it only walks while its process
   has control (`canMove`), a pre-emption cancels a retreat without counting it as failed, and the dawn
   walk home goes through the home return. Standalone use (unit tests) is unchanged.

7. **Runtime settings: one typed registry, read through a getter.** `SETTING_DEFS` holds every key
   with default, bounds and description (including placeholders for later tracks). Processes call
   `settings.get(key)` whenever they need a value; walking goes through `settingsMover`, which merges
   `allowBreak`, `allowPlace`, `closeDoors` and `sprint` into every goto. Precedence: default <
   settings.json < config.json < CLI at start-up (start-up values are not written), `!set` afterwards
   (written). The file lives next to config.json (`--settings`, `BEDROCKBOT_SETTINGS` override),
   never inside the repository; with `--no-config` and no explicit file, settings are in memory.

8. **Task-creation errors are one line, exit 2.** index.ts catches what `TaskDefinition.create`
   throws (`--guard 1`) and prints `error: <message>`.

9. **One registration point for chat commands.** The afk task builds one `CommandDeps` and calls a
   list of registrations; other tracks add one import and one list entry. The settings reach the task
   through `TaskContext.values.$settings` because base.ts/context.ts were not part of this track; a
   later cleanup can add a typed `ctx.settings`.

## Rejected

- **A priority queue of requests without `wants()` polling**: guard, flee and night are conditions
  over the world, not requests; polling them every tick is cheap (one entity scan) and keeps them
  stateless.
- **Stopping a pre-empted process and letting the owner re-issue it**: the e2e gather run shows the
  value of resuming (the half-felled tree is finished after the fight).
- **Settings in config.json written back by the bot**: config.json is hand-edited with comments; a
  separate machine-written settings.json keeps both readable.

## Measured

On bds-core (BDS 1.26.60.6, flat, difficulty normal), from the two gate runs of the `core` suites (6 of 6 each, 108 s
per run) plus earlier runs (`core-process.test.ts`, `core-settings.test.ts`; how they run: docs/processes.md "Tests"):

| What | Result |
|---|---|
| Guard pre-empts a gather (zombie 7 blocks from the bot after 4 of 8 logs) | `fighting zombie` 61 to 122 ms after the summon; stack `guard:active gather:paused`; zombie dead after 3.2 to 4.0 s; gather resumed 3.3 to 12.2 s after the summon (the fight's drop pickup runs up to 10 s first); done with 8 logs (truth:inv) after 13.7 to 23.4 s in total, 0 corrections |
| `!goto` 40 blocks, `!status` 1.7 to 1.8 s after the command | `[active] walking to ..., 31-32 blocks left, eta 6 s`; arrived 6.5 s after the `!status` (chat round trip included) |
| `!pause` / `!resume` / `!stop` during a goto | 0.00 blocks moved in 2 s while held (`[held]` in the stack); 12.0 to 12.3 blocks in the 2 s after `!resume`; 0.00 blocks in 2 s after `!stop`, 34 blocks short of the goal; only the `stopped (was walking to ...)` reply, no `goto:` line (an interrupted walk stays quiet, like `!come`) |
| Flee pre-empts a guard fight (health set to 5 mid-fight) | `fleeing` 229 to 247 ms later, stack `flee:active guard:paused`; home 12 blocks away after 2.9 to 3.0 s; with health 20 again the fight restarted after 124 to 184 ms; 0 damage taken. With `mobReflex` off for this case (BDS 1.26.60, 5 runs): `fleeing` 174 to 324 ms later, home after 5.2 to 5.5 s, the fight again 121 to 184 ms after health 20, 0 damage taken |
| The hold, the same fight with the reflex on (5 runs) | no flight for the 2 s watched at health 5, stack `guard:active`; a second drop (health 4) within 3 s: `fleeing` 185 to 533 ms later, stack `flee:active guard:paused`, 8.6 to 10.5 blocks from the zombie |
| `!set guardRadius 8` live | a zombie 12 blocks from home left alone for 5 s; `!set guardRadius 16` -> fighting 230 to 276 ms after the console command |
| Restart of the bot process | `!set` answered in 230 to 354 ms and written to settings.json; the second process read 8, ignored a zombie at 12 blocks for 5 s and fought one at 5 blocks 506 to 537 ms after the summon |
| `--guard 1` | exit 2, stderr exactly `error: guard radius must be 2..64, got 1` |

Regression on bds-core with the manager in place (hard-respawn, hard-night, pve-combat, pve-follow: 11 passed,
1 skipped (`HARD_EASY`), 232 s): guard fight 0.3 s after the summon, home after 6.2 s; flee 0.8 s, shelter after
3.4 s; follow max 3.04 blocks; `!come` 4.1 s; night shelter after 3.0 s, home 4.4 s after sunrise; respawn and home
after 6.1 / 4.5 s.

The flee case ran with the reflex on until it was split into the flee (reflex off) and the hold (reflex on) and
failed there: the hold is the rule's choice for that setup, not a fault of the manager.

## Addendum (2026-12-09): `!stop` stops the chores too, and starts nothing for 5 minutes (Track RF6)

On the live world `!stop` during a home chore answered `stopped (was returning home); reading the chests at home`
and the chore went on reading the chests; after each teleport of 60 to 70 blocks the bot walked home again (162
blocks once). `!stop` ended the user processes and the pending home return only: the chore running (the home chore,
auto, under the user priority) was never asked, and every rule that sends the bot home by itself (the idle walk home
after a job, the guard's way home, the home return) started again within seconds.

Decided: `!stop` ends the user processes and the home return as before, and also holds the auto processes under the
user priority for `STOP_QUIET_MS` (5 minutes): the chore running now is paused and named in the reply, and no chore
and no walk home starts until a user process is added (a new command that starts work), `!resume`, or a death. The
idle walk home after a job and the guard's walk home are disarmed by `!stop`. Guard, flee and night (above the user
priority) are not held: what keeps the bot alive keeps running. The reply ends `no chore or walk home for 5 min (new
work or !resume ends the wait)`. Rejected: "until the next command" for any command (a `!status` would end it);
holding the chores until `!resume` alone (an owner who forgets would lose the unloads for good).

Measured: unit (process-manager.test.ts, m10-rules.test.ts: the quiet held, each of its ends, the idle walk home
after `!stop`; both fail on the base source). Details in [../processes.md](../processes.md) "Commands".

## Addendum (2026-12-09): the process losing control cancels only its own work, before the new one starts (Track RF7)

On the live world a `!goto` sent while the home chore read the chests was lost without a word: the chore's cancel
closed the open chest through `BotSkills.run('container')`, whose `begin()` stops every skill, and the walk the new
`!goto` had started a tick earlier ended `interrupted after 1 tick`. The home trip and the stash step cancelled from
`onControl`, which runs after the new holder's start, with the same effect. Decided: a window close stops no other
skill (`closeContainer` closes only), and work a process must give up when it loses control is cancelled from
`ProcessManager.onHandover`, which runs after the old holder is paused or released and before the new one starts. A
walk cut short while it still has control ends with the cause `outside` and `!goto` / `!top` say `the walk stopped
before it got there (not by a command); send it again`; a `!stop`, `!pause` or a death stay as they were. Measured:
unit rf7.test.ts (3 cases, fail on the base source); e2e core-process `a !goto sent while the home chore reads the
chests`. Details in [../processes.md](../processes.md) "Commands".

## Addendum (2026-12-09): the chores wait between a trip's steps (Track FR3)

A trip's next step (the flight after the walk to a takeoff site, the walk in after a flight) is decided with no process
holding the body, and a chore that was due took it in that gap: the mend chore started 64 ms before the flight and lost
the body to it at once. The end of a trip's step now holds the chores (auto, from the chore rank up to under the
commands, not the walk home) for `TRIP_STEP_GAP_MS` (5 s) or until a user process is added (`ProcessManager.bridge`,
called by commands-fly.ts after each walk and each flight). Survival and the walk home are not held. Unit
`test/unit/skills/fly-fr3.test.ts` (W6); fails on the base source. Details in [../processes.md](../processes.md)
"Chores and the queue".

## Addendum (2026-12-09): a trip owns the body from start to end (Track RF11)

Track FR3's timed gap (the chores held for `TRIP_STEP_GAP_MS`, 5 s, after each step, `ProcessManager.bridge`) is gone:
it guessed how long a trip decides and held a due chore up to 5 s after a trip's last step. A trip now owns the body
from its start to its end: `ProcessManager.own(why)` returns a release, and while one is held the chores are held as
under `!stop` (auto, the chore rank up to under the commands; never survival, never the walk home). commands-fly.ts
takes it around every trip that may fly (`!fly`, the `!fly via` route, a `!goto` / `!come` with an automatic flight,
the trip home) and releases it in a `finally`, so nothing waits after a trip and a throw out of a step frees the body.
Unit `test/unit/rf11.test.ts` (W1); fails on the base source. Details in [../processes.md](../processes.md) "Chores and
the queue". Track RF36: `own(why, lets)` names chores the hold lets run; the hold after a death that lost the bot's things
(tasks/after-death.ts) lets the pick-up of its own drops (`drops`) run before the walk home ([../dev/death.md](../dev/death.md)
"The bot's own death").

## Addendum (2026-12-09): `!status` says what is left of a walk; a chore asks before it takes the body (Track RF10)

`!status` said `doing: walking to rc2 for the panel` while `!status all` said `walking to rc2, 3282 blocks of walk
left, eta 9 min 45 s`: its line was the process's behaviour, the bare label. A process may now say what is left of its
walk (`Process.walkLeft`: `goto`, `home`, the `bring` walk), and `!status` adds it with the ETA.

Two chores of one rank share the body by the newest wins: on the Realm the mend chore cut the home chore's chest
reading, ended in no time with no source, and the reading was not taken up again. Decided: the mend chore asks for its
source before it takes the body (with none it waits 10 minutes, the reason in `!mend status`) and waits while another
chore is at work (not idle); a home chore job another chore cut runs again first once the body is free, at home, with
no user process. The rank and the tie rule are unchanged. Unit `test/unit/rf10.test.ts` (fails on the base source).
Details in [../processes.md](../processes.md) "Chores and the queue" and "ETA".

## Addendum (2026-12-09): a chore paused far away is dropped (Track RF12)

A chore paused by a trip went on where the trip ended: on the Realm `!fly 880 80 -85` paused the food chore at home,
at the goal the chore ran there, found nothing and flew the bot 697 blocks home. Decided: a chore (auto, the chore rank
up to under the commands, never the walk home) that loses the body mid-way remembers where the body stood; when it
would take the body back more than `CHORE_DROP_R` (32 blocks) from there it is dropped instead (`stop('dropped')`, a
reset: its episode is forgotten and it judges again from where the body is). The owner's goal wins until the next
command or the usual idle return. Unit `test/unit/rf12.test.ts` F6 (fails on the base source). Details in
[../processes.md](../processes.md) "Chores and the queue".

## Addendum (2026-12-09): a stop stops the whole trip (Track FR6)

A trip (`!fly`, `!goto` or `!come` that flies, the trips home) is a chain of steps: a decision (seconds of takeoff
simulations), a walk to a takeoff site or out to open sky in legs, a flight, a corridor's legs, the walk after. `!stop`
ended the user processes, and between two steps there was none: on the Realm `!stop` between two legs of a walk out
left legs 8 to 14 going on, `!fly stop` there said `fly: not flying`, and a corridor took a walk stopped a block short
of its leg's end as the leg walked and began the next leg 30 ms after the stop.

Decided: a trip runs inside one trip context (`core/trip-stop.ts` `TripStops.run`, carried by AsyncLocalStorage as the
command scope is); each step asks `stopped()` before it starts and the walks it adds are its own (`tripOwn`). One stop
(`TripStops.stop`, wired as `pve.tripStop` and `FlyControl.stop`) serves every source: `!stop` (chat, Discord, the
panel), `!fly stop` and the test harness. It marks the trips stopped, ends their walks, releases the trip's hold on the
body (Track RF11's `ProcessManager.own`), supersedes the flight chains and stops a corridor trip; `!fly stop` ends only
the trips that may fly (a `!fly`, the trip home, a walk that decided a flight, a takeoff site or a walk out), not a plain
walk to a block. A reply with no process running names the trip and its step (`stopped the trip to home
(walking out to open sky to take off)`). A walk that ended `interrupted` is never a leg's end, however near it stood.
A flight stopped once the elytra was on puts the chestplate back when the body stands, unless a newer flight wears it.
Rejected: a process for the whole trip (the steps are processes of their own, with their own priorities and
pre-emption). Unit `test/unit/skills/fly-fr6.test.ts` (fails on the base source). Details in
[../processes.md](../processes.md) "Commands".

## Addendum (2026-12-14): the flight kit a Nether trip left at home outranks `!stop`'s quiet (Track RF21)

On a Realm a `!stop` ended a trip to the Nether on its walk to the portal after it had parked the real elytra in a home
chest; the return chore (an auto process at chore rank) was held by the 5-minute quiet, and the bot stood elytra-less
until the quiet and the idle walk home were over. Decided: a process may say it outranks the quiet
(`Process.outranksQuiet`); the quiet then does not hold it, unless it was the one in control at the `!stop` (the owner
stopped that very work: `quietHeld`). Only the return chore says so (tasks/process/nether-owed.ts `ParkedReturn`: the
items are the bot's own flight kit); it stays at chore rank, so a command or a job still outranks it, and it waits for
no user process as before. Rejected: no exemption (the 5 minutes without the elytra the Realm showed); ranking the
chore over the user priority (it would cut the owner's commands). Unit `test/unit/rf21.test.ts` (fails on the base
source). Details in [../processes.md](../processes.md) "Commands".
