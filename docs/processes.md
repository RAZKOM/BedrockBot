# Process manager and runtime settings

Everything that moves the bot on the AFK task is a **process**, and one **ProcessManager** gives
control to exactly one of them at a time. The knobs those processes read (guard radius, flee health,
may the planner dig, ...) are **runtime settings** that the owner changes from chat with `!set` and
that survive a restart. Decision record: [decisions/0012-process-manager-and-settings.md](decisions/0012-process-manager-and-settings.md);
how a job ended: [decisions/0150-how-a-job-ended.md](decisions/0150-how-a-job-ended.md); the watchdog:
[decisions/0152-watchdog-brake-alerts.md](decisions/0152-watchdog-brake-alerts.md).
Model: Baritone's `PathingControlManager` (every tick the highest-priority process that wants
control gets it).

## Files

| Path | What |
|---|---|
| `bot/src/tasks/process/manager.ts` | `ProcessManager`, the `Process` interface, `BaseProcess`, `PRIORITY`, `formatStack` |
| `bot/src/tasks/process/result.ts` | `JobResult` and its helpers (`counted`, `stopped`, `skillResult`, `lineState`, `obtainResult`, `buildResult`): how a job ended ("How a job ended") |
| `bot/src/tasks/process/watchdog.ts` | `Watchdog`: the stall clock per user process, its signals and waits ("The watchdog", decision 0152); `WorkWatch`: the work clock per job ("Working without getting anywhere") |
| `bot/src/tasks/job-alerts.ts` | `JobEnds` (a job's end line where its lines go, and a long job that ended short told to the owners: "When a long job ends short"), the work clock's lines (`workLine`), `registerJobAlerts` |
| `bot/src/tasks/process/goto.ts` | `GotoProcess` (`!goto`, `!home go`, the home return), `settingsMover`, the ETA (`navRemaining`, `etaFor`) |
| `bot/src/tasks/process/night.ts` | `NightProcess` around `NightSafety` (tasks/night.ts) |
| `bot/src/tasks/process/gather.ts` | `GatherProcess` and `AfkGather`: `!gather N [x y z]` on the afk task |
| `bot/src/tasks/process/deps.ts` | `CommandDeps`: what every command registration of the afk task receives |
| `bot/src/tasks/process/stand.ts` | `StandProcess` (`stand`: the body held while a flight under a roof is decided), `addedSince` (the process a call added) |
| `bot/src/tasks/process/recover.ts` | `RecoverProcess` (`recover`: the walk back to a death spot and the drops), `WorkProcess` (a job's own short work as a user process: the obtain job's `tables` sweep) |
| `bot/src/tasks/pve.ts` | `PveController` and its processes: flee, guard, follow, come, kill |
| `bot/src/tasks/registry.ts` | the afk task: builds the manager, the processes, the settings wiring and the command registration list |
| `bot/src/config/settings.ts` | `RuntimeSettings`, `SETTING_DEFS`, the settings file location and start-up precedence |
| `bot/src/chat/commands.ts` | `!pause`, `!resume` (`registerProcessCommands`), `!set` (`registerSettingsCommands`), the `!status` stack line |
| `bot/src/chat/commands-pve.ts` | `!stop` (with `!follow` `!come` `!guard` `!kill`) |
| `bot/test/unit/process-manager.test.ts`, `afk-processes.test.ts`, `settings.test.ts`, `tasks/watchdog.test.ts`, `tasks/job-alerts.test.ts` | unit tests on fakes |
| `bot/test/e2e/core-process.test.ts`, `core-settings.test.ts`, `job-alerts.test.ts`, `core-truth.ts` | e2e on bds-core |
| `docker/compose.core.yml` | `bds-core`, udp/19180, flat, difficulty normal |

## Processes and priorities

| Priority | Process | Kind | Wants control while | Pre-empted (pause) | Resumed |
|---|---|---|---|---|---|
| 102 | `inwall` (docs/dev/survival.md "Out of a block the body is inside") | auto | the server's in-wall damage within 1.5 s with the body inside a full block: a step into a free cell beside it, else the block at the eyes dug, then the feet's; at most 12 steps and 20 s | never | - |
| 101 | `flight` (docs/flight.md) | auto | a flight is in the air (from the takeoff to the body standing again): nothing pre-empts a glide; the controller itself lands when the health drops under `fleeHealth`, when the elytra nears `toolWearLimit` + 20 uses, on `!fly stop` / `!land` / `!stop` | never | - |
| 100 | `flee` | auto | health < `fleeHealth` with a hostile within 16, or a creeper within 8 with health < 10 (not while night safety walks to the shelter; a lone melee mob the bot can still take 3 hits from is duelled instead); runs away to 16 blocks first, then home or the shelter when the threat is not in the way (`followRun`: with no blade not while an archer follows within 24), eating once 8 blocks clear; recovery until `fleeHealth` + 6 for up to 60 s (docs/dev/pve.md "The flight on foot"); after a flight a cooldown keeps it from starting again at once, except an urgent one: a hard trigger with the threat within 6 blocks (`FLEE_URGENT`), away from home / the shelter and not after a cornered end, bypasses the cooldown | (only a death) | walks again to the same place |
| 90 | `blade` (`PveRules.craftBlade`, off by default; docs/dev/pve.md "Losing a following archer") | auto | no blade carried, a lone archer in sight (no other hostile within 24), health 14 or over, no melee mob within 8 and the materials for a sword: it crafts one where the body stands (a table placed from planks is left standing); held while the health stays 10 or over; the flight on foot from that archer waits for it | the craft is cancelled, not tried again for 30 s | - |
| 85 | `guard` defending in place | auto | a hostile within reach while inside the night shelter or while the health is low | fight cancelled | a new target is picked |
| 80 | `night` | auto | dusk to dawn with a shelter set: walking there, a retreat due, or inside (it holds the bot there) | the retreat is cancelled, not counted as a failed attempt (`waiting`) | the retreat is planned again |
| 60 | `guard` fight | auto | guard on and a hostile within `guardRadius` of home (of the bot while a command runs); not while a kill job exists | fight cancelled (the episode ends) | a new target is picked |
| 40 | `fly` (the sky check before the jump: `fly: no open sky here (roof at y 72, 3 blocks up); walk outside first`) | user | the ground work of a flight: the refill from the fireworks box, the elytra on, the takeoff; the landing's chestplate swap and refill | the ground step is cancelled (the flight itself is the `flight` process above) | the ground step runs again |
| 40 | `stand` (docs/dev/flight-lines.md "A flight under a roof is decided standing") | user (for the home return: auto, 20) | while a flight under a roof is decided (the hop, a drawn way out: a line proven from where the body stands): the body stands, so that no chore's walk and no older command moves it under the proof; it ends with the decision, after 45 s at the latest | flee, the guard and the night shelter take the body; the decision then asks once more, standing | holds the body again |
| 40 | `milk` (`!milk [far] [n] \| status`) | user | until the buckets are full, no bucket is left, no mob gives milk, or a hostile within 16 can reach the bot or shoot it (Track CT1); `far` goes to the mobs within `milkRange`, in view or seen, by day only (a walk beyond 24 stops at night or for a hostile within 16 that can reach the bot or shoot it), and walks home after a far walk | the milking (or the walk) is cancelled | planned again from what is carried |
| 40 | `rockets` (`!rockets [n] \| status`, docs/dev/flight-kit.md "Rockets on hand") | user | until `n` (default `fireworksKeep`) rockets are carried in all places or nothing more can be got or crafted (no gunpowder, no paper, no table for the sugar cane); guard and flee pre-empt it | the take or the craft is cancelled | planned again from what is carried |
| 40 | `recover`, `tables` (docs/dev/early-game.md "Wear and setbacks") | user | the obtain job's own steps: `recover` walks back to a death spot and picks the drops up within 8 (`deathReturn`), `tables` walks back to the crafting tables the job left standing (within 24) and picks them up | the walk or the pick-up is cancelled | planned again from where the bot stands |
| 40 | `blocks` (docs/dev/early-game.md "The shell's blocks") | user | the obtain job's own step with `shellBlocks` on: digs the night shell's blocks near the bot until 10 are carried (before dusk, after a death the job goes on from, before its end line); dusk or the owner ends it | the walk or the dig is cancelled | digs what is still short |
| 40 | the `!mend` steps (`!mend [<piece>] [minutes] \| status \| stop`, docs/dev/survival.md "Mending") | user | the job is no process of its own: it dispatches `!smelt`, `!cook`, `!mine` and the furnace collect (the `smelt` process) one after the other until the damaged Mending pieces are mended, the bound (default 15 min) or no source; `!stop` and every command that moves the bot end it | as each step's process | as each step's process |
| 40 | `farmnew` (`!farm new [n]`, docs/farming.md "A starter farm") | user | the plot's work after the site is chosen and a hoe is carried: seeds from grass, the water, the covers, the till, the planting, then (after the obtain job got them) the fences and the gate | the step's skill is cancelled, the farmer's loop stops | goes on with the step it was in (each step looks at the world again) |
| 40 | `goto` `follow` `come` `kill` `gather` | user | until done or stopped | navigator / follower / fight cancelled, gather paused (`GatherWoodTask.pause`) | goto planned again, follow restarted, come re-aimed, kill looks for its next target, gather goes on from find-tree |
| 30 | `room` chore (docs/inventory.md) | auto | idle (no user process, nothing else in control for 3 s, no hostile within 12) with fewer than 4 free inventory slots and a step to take: a merge, the junk, rockets into the fireworks box, loot into a carried box, compaction, stone beyond `dropStone`; at home it waits while the home chore's unload is due | the step's skill is cancelled, the pass ends | a new pass after the next quiet |
| 30 | `milk` chore (docs/pve.md "Milk on hand") | auto | `autoMilk` on (default off), by day, idle (no user process, no respawn or save hold), in the home area (docs/dev/home.md "The home area"; Track RF23: out of it with work due, `not here: ...` in its status), no hostile within 16 that can reach the bot or shoot it (Track CT1: docs/dev/survival.md "The mend chore"), fewer than `milkKeep` milk buckets carried and a step to take: milk or empty buckets out of a carried box or (in reach: within `homeChestRadius` + 8 of home) the home chests, one bucket crafted, or an adult cow, mooshroom or goat within `milkRange` (default 24) of home (4 up or down within 24, 16 beyond it; not in water or lava) | the milking is cancelled | planned again from what is carried; 30 s after a job that gained milk, 10 min after one that did not or when no mob is near; walks home after |
| 30 | `rockets` chore (docs/dev/flight-kit.md "Rockets on hand") | auto | `autoRockets` on (default off), by day, idle (no user process, no respawn or save hold), in the home area (docs/dev/home.md "The home area"; Track RF23: out of it with work due, `not here: ...` in its status), no hostile within 16 that can reach the bot or shoot it (Track CT1: docs/dev/survival.md "The mend chore"), fewer than `fireworksKeep` rockets in all carried places and a step to take: rockets out of the home chests, or paper and gunpowder (sugar cane with a table near) carried, out of a carried box or the home chests, crafted 1 + 1 for 3 into the fireworks box | the take or the craft is cancelled | planned again from what is carried; 30 s after a pass that gained rockets, 10 min after one that did not; walks home after |
| 30 | `elytra` chore (docs/flight.md "An elytra on hand") | auto | `autoElytra` on (default off), by day, idle (no user process, no respawn or save hold), in the home area (docs/dev/home.md "The home area"; Track RF23: out of it with work due, `not here: ...` in its status), no hostile within 16 that can reach the bot or shoot it (Track CT1: docs/dev/survival.md "The mend chore"), the elytra at hand under 100 uses over its worn limit and a better one carried loose, in a carried box or (in reach) in the home chests | the box or the walk to a chest is cancelled | planned again from what is to hand; at once after a pass that put a better one on, 10 min after one that did not; walks home after |
| 30 | `mend` chore (docs/dev/survival.md "Mending") | auto | `autoMend` on (default on), by day, idle (no user process, no `!mend` running, no fight, the survival kit idle, no respawn or save hold), in the home area (docs/dev/home.md "The home area"; Track RF23: out of it with work due, `not here: ...` in its status), no hostile within 16 that can reach the bot or shoot it (docs/dev/survival.md "The mend chore"), a Mending piece at or under 75 % of its uses, fewer than 32 items smelted by it in the last hour | the job is stopped (its walk, the furnace) | the cheap sources only: the output of the furnace a smelt left its input in (a smelt stopped by a flee, a fight, a death), then raw iron, gold or copper out of the home chests in reach smelted on a furnace already standing where the cooker looks (it never crafts or sets one down) (at most 32 items an hour, `MEND_CHORE_ITEMS_HOUR`); never carried stock, food, the ore near or the post; again at once after a pass that mended, 10 min after one that did not |
| 30 | `food` chore (docs/food.md) | auto | by day, with no user process, while the food carried is below `foodMin` and a target is in range; not while the bot's own farm can feed it (`farmFood` on and the ripe crops and wheat carried make a loaf, or a farm run going) | the hunt or the cooking is cancelled, the job remembers its progress | continues the job; backs off 10 min after an empty attempt |
| 30 | `blockschore` (docs/dev/early-game.md "The shell's blocks") | auto | `shellBlocks` on (default off), by day, no user process, no obtain job, nothing but the walk home in control, no hostile within 16 that can reach the bot or shoot it (Track CT1: docs/dev/survival.md "The mend chore"), fewer than 10 of the night shell's blocks carried: digs them near the bot, outside the base (it walks out of the base first) | the walk or the dig is cancelled | digs what is still short; 5 min before the next look after a refill that ended short |
| 30 | `farmchore` (docs/farming.md "A starter farm") | auto | `farmFood` on (default off), by day, no user process, the food chore idle, the `farm` waypoint (set by `!farm new`) within 64: 16 crops ripe (or a quarter of the crops), or the food carried below `foodMin` with the ripe crops and wheat carried making a loaf (3); with nothing to harvest, 8 or more farmland cells bare, at most once every 10 min (the seed top-up) | the farmer's loop, the bread craft or the seed pass is cancelled | harvests and replants the plot (the farmer's loop), walks out of it and crafts all the wheat into bread; the top-up breaks plants within 40 of the plot for up to 60 s for seeds and plants them; 5 s before the next look after a run that harvested, 5 min after one that did not; walks home after |
| 20 | `home` | auto | requested (after a guard fight with nothing else queued, at dawn, after a respawn; `backHome`: after a flight on foot from near home with no blade carried, once nothing runs and no hostile is near the bot, home or the way, docs/dev/pve.md "After the flight") and not yet home | navigator cancelled | planned again |
| - | idle | | nothing wants control: the bot stands; the keepalive nudge runs | | |

User processes **stack**: a new command pre-empts the running one, which resumes when the new one
ends (`!come` while following: come, then follow again). A new command with the same name replaces
the old one (`!goto` while walking somewhere else; the old promise ends `interrupted`). Any new
command drops a pending home return (the owner moved the bot on purpose).

**The home return judges "home" on loaded world** (`pve.returnHome`, `homeLoaded`; decision 0115's seen rule, for
blocks). Whoever asks for it (a chore after its job, the respawn hook, a guard fight, dawn, the brake), with home
within `HOME_LOAD_NEAR` (96) of the bot it first waits up to `HOME_LOAD_MS` (10 s) for the columns within 8 blocks of
home and of the bot; right after a spawn, a respawn or a teleport they are still being sent, and a walk planned then
can find no way to a home 1.5 blocks off. Then a bot within `HOME_AT` (2 blocks level, 1.5 of height) of the home
point is home and does not walk, and a walk that fails with the body ended that near is home too (`done`). Home farther
off: no wait, the walk loads the world as it goes.

The keepalive nudge (tasks/afk.ts) is not a process: it runs while no process moves the bot (no
active process, or the night process holding the bot inside the shelter).

### Pre-emption matrix

Row: the process in control. Column: a process that starts wanting control.

| running \ arriving | flee | guard in place | night | guard fight | new command | home return |
|---|---|---|---|---|---|---|
| **flee** | - | waits | waits | waits | waits (queued) | waits |
| **guard in place** | pre-empts | - | waits | - | waits | waits |
| **night** (going / sheltered) | pre-empts (not while going) | pre-empts | - | not wanted (on the way: no fight; inside: in place only) | waits until dawn | waits |
| **guard fight** | pre-empts (the fight is dropped; a kill job is stopped) | - | pre-empts | - | waits | waits |
| **command** (goto, follow, come, kill, gather) | pre-empts | pre-empts | pre-empts | pre-empts (not a kill job) | stacks on top (same name: replaces) | not requested (guard), else waits |
| **home return** | pre-empts | pre-empts | pre-empts | pre-empts | drops it | replaces it |
| **idle** | starts | starts | starts | starts | starts | starts |

### Deaths, kill jobs, the guard's centre, the night

- **Death**: every process is paused while the bot is dead and until the chunks around the respawn
  point are in (`settling`); follow, come, kill, goto, a home return and the current fight / flight
  are dropped at the death, a gather survives it (paused, resumed, the death is counted). The
  after-respawn hook then requests the home return (unless night safety wants the shelter).
- **Kill**: guard does not fight while a kill job exists (the kill job fights already); a flight
  stops the kill job; `!kill` ends a running guard fight.
- **Guard radius centre**: home while no command runs, the bot itself while a command runs or when
  no home is set.
- **Night**: while unreachable or given up (docs/dev/runbook.md "World clock and night safety") the night process does
  not want control, so guard and the owner's commands run.

### Commands

| Command | Effect |
|---|---|
| `!pause` | holds every user process (the active one stops where it is); guard, flee and night keep running. `paused: walking to 10 -60 3 (!resume to continue)`. Commands given while paused wait too. |
| `!resume` | releases them; the newest continues. `resumed: walking to 10 -60 3`. After `!stop` it ends the wait for the chores (below) |
| `!stop` | stops every user process (the active one and those it pre-empted), a pending home return and the chore running now (the home unload, the food or farm chore, the blocks chore); guard stays on, night keeps running. For 5 minutes after it no chore and no walk home starts by itself (`STOP_QUIET_MS`); a new command that starts work, `!resume` or a death ends the wait. The one exception is the flight kit a stopped Nether trip left in a home chest: the bot walks home for it and takes it back at once (Track RF21, decision 0012 addendum; the reply ends `; the elytra stays in the chests at home: I take it back first`); stopping that very walk holds it too. `stopped (was walking to 10 -60 3, 31 blocks of walk left); guarding r=16; no chore or walk home for 5 min (new work or !resume ends the wait)`. An interrupted walk stays quiet: only the `!stop` reply names it |
| `!status` | the status line (with `behaviour ...`) and a second line with the stack: `processes: [active] walking to 10 -60 3, 31 blocks of walk left, eta 6 s; [paused] gather 3/8 logs (paused, 1 tree), eta 40 s`; `[held]` while `!pause` holds them; `processes: idle`. An auto process that holds the body for another's step names that one (`Process.holdsFor`, Track FR4): the flight in the air says its trip's line (`flying to <goal>: cruise, N blocks left, N rockets`) and who asked for it, not `in the air ... (by itself)`, and the trip is not listed again as next |
| `!gather N [x y z]` / `!gather stop` / `!gather` | gather N logs (into the chest at x y z, else the `--chest`, else keep them) as a user process |

**A stop stops the whole trip** (decision 0012, Track FR6). A trip that flies (`!fly`, a `!goto` or `!come` that flies,
the trips home) is a chain of steps: the takeoff decision, a walk to a takeoff site or out to open sky in legs, the
flight (a part of the way the elytra covers too), a corridor's legs, the walk after it. Between two steps no process
holds the body (the trip owns it: `ProcessManager.own`), so the chain runs inside a trip (`core/trip-stop.ts`): every
step asks whether its trip was stopped before it starts, and the walks it adds and the trip's hold on the body are the
trip's. `!stop` (chat, Discord, the panel), `!fly stop` and the test harness all use the one stop (`TripStops.stop`):
the trips are marked stopped, their walks end, the hold is released, the flight lands and a corridor trip ends.
`!fly stop` ends only the trips that may fly (a `!fly`, the trip home, a `!goto` or `!come` that decided a flight, a
walk to a takeoff site or out to open sky); a plain walk to a block (a short `!goto`, a build's walk) goes on. With no
process running at that moment the reply names the trip and its step: `stopped the trip to home (walking out to open
sky to take off)`, `fly: stopped the trip to home (walking to the takeoff site 12 70 40)`. A walk that ended
`interrupted` is never a corridor leg's end, however near it stood. A flight stopped once the elytra was on puts the
chestplate back when the body stands (tasks/process/fly.ts `chestBack`), unless a newer flight wears the elytra.

**A command taken over by something else says so.** When control moves from one process to another, the one losing it
cancels its own work before the new one starts (`ProcessManager.onHandover`: the home trip and the stash step cancel
there, not in `onControl`, which runs after the new start), and closing a chest window stops no other skill
(`BotSkills.closeContainer`): on a live world a `!goto` sent while the home chore read the chests was lost without a
word, the chore's window close cut the new walk after 1 tick. A walk that is cut short while it still has control (not
by `!stop`, `!pause` or a death) ends with the cause `outside` (tasks/process/goto.ts `CUT_OUTSIDE`) and `!goto` and
`!top` answer `goto: the walk stopped before it got there (not by a command); send it again`.

### Chores and the queue

The job queue (`tasks/queue.ts`, [queue.md](queue.md), decision 0115) is not a process: it sends the
owner's queued command lines through the chat handler, one at a time, and the processes they start take the body
by the table above. The queue only chooses when to send the next one. The chores (30) and the queue share the body
like this:

- A queued job's work is a user process (40), and a chore wants the body only with no user process. So no chore
  runs during a job.
- The next job starts only when the bot is free:
  - no user process;
  - no obtain or mend job;
  - nothing auto in control;
  - and free for 5 s.

  A chore that is due starts in that gap (they look every second or so). The queue waits for it to end, then waits
  out the 5 s again. On bds-core a chore started within 0.3 s of a job's end, and the next job 6.8 to 8.3 s after
  the chore (decision 0115 "Measured: a chore between two jobs").
- A chore or the walk home (20) that holds the body for 20 min is pre-empted by the next job, as a typed command
  pre-empts it. The flight, the flee, the blade, the defence, the night and the guard fight are never pre-empted by
  the queue: the next job waits for them.
- A command the owner types that does work holds the queue until it has ended, then the queue goes on by itself
  ([queue.md](queue.md) "A command typed meanwhile"; a bare `!stop` pauses it). Its process stacks over the job's or
  replaces it, by the rules above.
- A trip owns the body from its start to its end (`ProcessManager.own`, Track RF11): a `!fly`, a `!goto` or `!come`
  that may fly, a `!fly via` route and the trip home (to its flight, or to its walk). Between two of its steps (a walk
  to a takeoff site, then the flight; a flight, then the walk in) no process holds the body while the trip decides,
  and the chores (auto, from the chore rank up to under the commands) do not start then; `!status` says nothing new.
  The trip's end releases them at once: nothing waits after a trip. Survival (the flee, the defence, the night, the
  guard) and the walk home are never held. The mend chore started in the 64 ms between a walk and its flight and lost
  the body to it at once; Track FR3 then held the chores 5 s after each step, which delayed a chore after the last.
- A chore that lost the body mid-way (to a command, a trip, a fight, held by a trip) remembers where the body stood;
  when it would take the body back more than 32 blocks from there (`CHORE_DROP_R`) it is dropped instead of resumed:
  its episode is forgotten (`stop('dropped')`, a reset for a chore) and it judges again from where the body is, by its
  own rules (the food chore hunts only near home). A chore whose episode ended forgets the place. Track RF12: on the
  Realm `!fly 880 80 -85` paused the food chore at home; at the goal the chore went on there, found nothing and flew the
  bot 697 blocks home. The owner's goal wins until the next command or the usual idle return.
- Two chores of one rank: the newer wins a tie, so one chore can cut another (the mend chore cut the home chore's
  chest reading on the Realm and ended in no time with nothing done). Since Track RF10 a chore asks whether it has
  work before it takes the body (the mend chore: a source of experience; with none it waits, the reason in `!mend
  status`), the mend chore waits while another chore is at work (not idle), and a home chore job another chore cut
  runs again first once the body is free, at home, with no user process.
- In creative (the server's game mode for the bot: `start_game`, then `set_player_game_type` or its own
  `update_player_game_type`), every automatic process but the walk home and a flight under way rests
  (`ProcessManagerOptions.creative`, `CREATIVE_RUNS`, Track B33): no flee, defence, night shelter,
  guard fight, mend or other chore takes the body, since nothing hurts, tires or wears a creative player; the commands
  run as before, and back in survival the automatic processes go on by their own rules. The bot never changes its game
  mode itself. The builder in creative: [build.md](build.md) "Creative mode".
- The standing goals (`tasks/goals.ts`, `!goals`, the panel's Settings) list the chores with their settings and
  their last runs, taken from `onControl`. A chore that gives the body back to idle emits no control event, so the
  list also closes a run when the chore is no longer `active`.

### ETA

A walk's status says that length as `N blocks of walk left` (Track FR3): the way, not the straight line a flight's
`N blocks short of <goal> in a straight line` counts. `!status` (its `doing:` line) says it too since Track RF10, with
the ETA: `doing: walking to rc2 for the panel, 3282 blocks of walk left, eta 9 min 45 s` (a process's `walkLeft`: the
`goto`, `home` and the `bring` walk; before, `!status` said the label alone and only `!status all` the rest).

`goto`, `come`, `home`, `flee` and the night retreat: the remaining length of the navigator's plan
from the bot (`navRemaining`: the polyline from the bot through the nodes not yet passed, plus the
octile distance from a partial plan's last node to the goal) divided by the speed measured in this
goto (distance / ticks of the navigator's report, once it ran 40 ticks; before that the steady
sprint or walk speed, 1/3.564 or 1/4.633 blocks per tick), at 20 ticks per second. `gather`: logs
left times the time per log so far (paused time excluded). The navigator has no public accessor for
its plan yet; `navRemaining` reads its `active` record read-only.

## How a job ended

Decision [0150](decisions/0150-how-a-job-ended.md). A process that ends hands out one result beside its old `result`
promise: `outcome`, a `JobResult` (tasks/process/result.ts) with

- `state`: `done` (the goal reached), `partial` (it got some of it, or skipped some, and stopped by itself),
  `failed` (it got none of it, or something other than the owner ended it) or `cancelled` (the owner or a newer command
  stopped it);
- `by`: who or what ended it when it did not end by itself: `owner`, `newer command`, `death`, `disconnect`,
  `restart`, `time limit`, `watchdog` (below), `brake` ([queue.md](queue.md) "The brake");
- `wanted`, `got`: the counts, when the job counts something;
- `why`: one plain sentence that says what would let the job finish (`got 3 of 8 iron_ore: no more iron_ore known
  near: explore further, or mine elsewhere`), at most 200 characters;
- `step`: the result of a step of a larger job (a build's fetch hand-over, its box work), which never decides the job
  over a non-step result;
- `trip`: the command a walk is the last step of (Track FR3: `fly`): a failed walk in after a `!fly` landing, or a
  corridor walk the trip gave up after, is told as that job (`job fly failed`), not as `goto`.

How the manager's stop maps: `stopped` (`!stop`, `!queue remove`) is cancelled by the owner; `replaced` and `dropped`
are cancelled by a newer command; `death` fails, by death; `dispose` (the bot exiting) fails, by restart; `stalled`
fails, by the watchdog, with the watchdog's why; `brake` fails, by the brake. A process that throws fails with the
error's message. `BaseProcess.outcomeFrom` does this for every process; each one gives only its
own mapping of its old result.

| Process | done | partial | failed |
|---|---|---|---|
| `gather`, `mine`, `quarry`/`tunnel` | the count reached; every cell dug | some got, then none left, no tool, full inventory, or cells skipped | none got, or a death |
| `farm` | its rounds ended | - | the farmer's error |
| `food` (hunt, cook) | the food wanted | some got or cooked, then the cause | nothing got, nothing raw to cook |
| `smelt` | all smelted | some, then out of fuel or input | none |
| `goto`, `come`, `fly`, `home` | arrived, or next to a goal cell nobody stands in, within 2.5 blocks (`!goto`'s `arrived next to ...`) | only near such a cell: under it high in the air, or within reach of a cell it could not get onto (`!goto`'s `stopped near ...`: the note says where and why; decision 0150 addendum) | why not, in words (`no way there was found: pick a nearer place, or open a way`) |
| `bring` | all brought | fewer in the chests than asked, or brought home instead of to the player | none in the chests, or the walk failed |
| `unload`, `!chests scan` | all stored, every container read | items left carried, containers not read | nothing done |
| the `!mend` job | every Mending piece mended | some uses mended, then the bound or no source | none mended |
| the `!get` job | its end line done | stopped after a step gained something, or `short:` / `got nothing` in its line | stopped with nothing gained, or `failed (` |
| `build` (an adapter over the build's end) | every cell placed | cells skipped, or stopped by a cause (`cannot get`) after placing some | stopped by a cause with none placed |

A build is read through its end and its progress line only (`buildResult` in result.ts, used by
tasks/process/build.ts): a build stopped by a cause other than the manager is never a cancel by the owner. The build's
fetch hand-over (`restock`) and its box steps are steps.

### When a long job ends short

A job is everything one command started: every process added in its scope (a build's sections, its fetch rounds, its
box work and the steps it dispatched), a `!get` or `!mend` job with the processes of its steps, or the processes of no
command together (a build resumed after a restart). It ends when none of its processes is left for 3 s; how it ended is
its multi-step job's result, else its last result that is not a step (the queue's rule).

- **Its end line goes where its lines go**, at the quiet level ([chat-style.md](chat-style.md) "Levels and channels"):
  a whisper to the player who typed it, the chat for a command from the panel, Discord, the queue or none. The job
  layer says it only when none of the job's own lines reached the game since its result came: a job that tags its end
  line `quiet` says it itself (the builder does since decision 0164). A job whose end line is untagged (`verbose`), or
  whose lines the game did not take, gets `mine: partly done: got 3 of 8 iron_ore: ...` from the job layer.
  A job stopped by a person, a death or a restart gets no such line (the `!stop`, the death, the restart say it).
- **A long one is told to the owners.** A job that ran 10 minutes or more and ended partly done or failed, not stopped
  by a person and not by a death, a restart, a lost connection or the brake (each of those says it itself), gets one
  line to the owners: a whisper to each owner in the game, the public chat only while no owner is in the game
  (`tellOwners`, [survival.md](survival.md) "When the bot is in danger"): `build ended partly done after 3 h 12 min:
  stopped at 212 of 640 placed: fetch round 4: ...: nothing moved`, `goto stalled after 11 min: ...`. An owner who
  already got the job's end line in the game is not whispered again, and the public chat does not get it twice. The
  event `job.long` is a note on the panel and Discord and shows in the alert slot ([panel.md](panel.md) "The alert
  slot"); the job's own process and queue notes give way to it, a stall keeps its own `stalled` note.
  A job that reached a time bound it was given (a `!mend` at its minutes, 15 by default) ended by `time limit`: no
  alert, no note (the panel's Activity has it).

On the Realm a map art build ended at 12:19 with `fetch round 4 ... nothing moved` and nobody knew for 6 hours: its
end line was untagged (`verbose`), the build had been resumed after a restart (no command's scope: the chat, at
`quiet`, hid it), and the owner was not on.

The old shapes stay readable (`events/jobs.ts` `outcomeOf`): `{ok, reason}`, a state word, `{state, reason}` and free
text. Free text is read by its words (`lineState`); a lone reason word is a failure in plain words. A process with an
`outcome` is read from it, never from the words.

A job that counts also says how far it got while it runs: `jobCounts()`, `{got, wanted}` (`!mine`'s blocks, `!gather`'s
logs). The queue keeps it in its file, so after a restart the next try asks only for the rest (decision
[0153](decisions/0153-retries-and-resume.md), [queue.md](queue.md) "Resume").

## The watchdog

Decision [0152](decisions/0152-watchdog-brake-alerts.md). A user process (a typed or queued command) that has the body
and gets nowhere for `stallMinutes` (10 min; 0 = never) is stopped by the manager: `failed`, ended by the watchdog,
with what it was doing and since when nothing changed. The bot says it in chat (`goto: stopped, nothing changed for 10
min since 14:02 (walking to 120 64 -40, 37 blocks of walk left): see what holds it up, then run it again`), the job's events
carry it (`job.failed` / `queue.failed` with `endedBy: watchdog`), and it is a note on the panel
([away.md](away.md) "Alerts"). `tasks/process/watchdog.ts` keeps one clock per process; the manager reads it every tick.
So a job that gets nowhere no longer holds the body until someone looks, and the queued jobs behind it go on.

### What counts as getting on

Any of these sets the clock back to 0:

- the process's own signal (`stallSignal()`), a value that changes whenever the work gets on;
- with no own signal, or one without `only`: the body a block away from where it last got on, or the inventory
  changing (any slot, a container window).

| Process | Signal |
|---|---|
| `goto` and the walks of `!come` / `!goto` trips (`only`) | its best straight distance to the goal and its best plan length left, in whole blocks: a walk to and fro, or round a pillar, gets nowhere; a detour that shortens the plan gets on |
| the readiness of a trip (the kit, the rockets) | its line, then the walk's signal |
| `build` | the runner's counts (placed, dug, replaced, scaffolds, skipped, processed, refills) and its step's line; the body and the inventory count too |
| `smelt` | its phase and the furnace's (the count going down); the body and the inventory count too |
| `food` (hunt, cook) | its line (what it got, what the furnace holds); the body and the inventory count too |
| every other one (`gather`, `mine`, `quarry`, `farm`, `kill`, `come`, `bring`, `unload`, `milk`, `rockets`, ...) | the body and the inventory |

### Waiting is not stalling

The clock runs only while the process is in control:

- pre-empted (the flight, the flee, a fight, the defence, the night, the food stock), held by `!pause`, the bot dead
  or not in the game: the clock stands still and goes on from where it was;
- a process that waits on purpose says so (`waitingFor()`) and the clock stands still: `!farm` waiting for the crops
  to grow, `!follow` standing by the player (close, or waiting for them to move), `!smelt` in the shell by night
  until it is safe to open;
- a multi-step job (`!get`, `!mend`) between steps, or waiting for the owner's answer, has no process with the body:
  nothing is watched;
- a tick gap (the loop stopped, the machine slept) counts at most 1 s a tick.

A farm with a full inventory is not a wait (it waits for good), and neither is a goto that keeps re-planning in place.

### Near stalls in the log

Half-way there the log says so (`watchdog: goto has had nothing change for 5 min (it is stopped at 10 min): ...`). A
process that ends with a still stretch of 30 s or more logs it (`watchdog: build ended; its longest stretch with
nothing changing was 1 min 10 s (both signal)`), and the manager keeps the last 50 ended (`watchRecords()`: the
longest stretch, the signal read, the time waited on purpose). That is how a near stall is found before it is one.

Adding a signal to a process: `stallSignal(): Progress` returning a value that changes with the work (`only: true`
when the body moving is no progress), and `waitingFor(): string | undefined` for a wait on purpose. The e2e case
`stall` of panel-queue covers the stop; the numbers are in decision 0152 "Measured".

### Working without getting anywhere

The stall clock above counts every step as getting on: a build that pillars, skips and walks for 50 minutes over 5
cells never trips it, and with `stallMinutes` 0 nothing would stop it anyway. The **work clock** only says: a job
with a count of work done (`workSignal(): number`) whose count stands still while it runs is told to the owners. It
never stops or pauses anything; `stallMinutes` and the stop are unchanged.

| Job | Its count |
|---|---|
| `build` | the cells placed and replaced (not a scaffold, a dig or a skip) |
| `mine` | the blocks mined |
| `farm` | the crops harvested |
| `quarry`, `tunnel` | the cells dug |

- **30 minutes** of the job running with the count still: one line to the owners (the same way as a long job's end),
  `the build has placed nothing for 45 min (300 blocks from home; last: build house: 212 / 640 placed, ...): !build
  status shows more, !build stop stops it`; again every 30 minutes while it lasts (`the build still has placed nothing
  after 1 h 15 min ...`); once when the count moves again (`the build is placing again after 52 min with nothing
  placed`). Why 30: a build's fetch round with a trip home runs 10 to 20 minutes with no cell placed, and the clock is
  the job's, not one process's, so the rounds count. The same 30 minutes holds for the others: a mine's trip home and its
  exploring, a farm's walk round its field, take less. No setting.
- **Held is not counted.** While a higher process has the body (the night, a flee, a fight, the food stock, the walk
  home to heal) or the bot is in danger (tasks/danger.ts), the clock stands still. A hold that itself lasts 30
  minutes is said: `the build has placed nothing for 31 min while I shelter for the night (at home): it goes on by
  itself after that; !build stop stops it`.
- **Still, and nothing said:** `!pause`, a wait on purpose (`waitingFor`: the crops growing), a newer command
  someone typed, the bot dead or away.
- The events: `job.nowork` (an alert: a note, the alert slot) and `job.working` (its end, a note too).

Adding a count to a process: `workSignal(): number`, a number that only grows with the work the job is for. A
process of the job without one (a fetch round) keeps the count read last.

## Settings

| Key | Default | Bounds | Read by |
|---|---|---|---|
| `allowBreak` | off | on/off | every walk (`settingsMover`: planner dig-through moves) |
| `allowPlace` | off | on/off | every walk (pillar-up with throwaway blocks) |
| `closeDoors` | off | on/off | every walk (close doors and gates behind) |
| `sprint` | on | on/off | every walk; follow (off = never sprint) |
| `guardRadius` | 16 | 2..64 blocks | guard (also `!guard <radius>`, `--guard <radius>`) |
| `fleeHealth` | 8 | 0..20 | flee, guard in place (also `--flee-health`) |
| `nudgeInterval` | 240 | 0..86400 s | keepalive nudge; a change nudges once now, then on the new cadence (also `--nudge-interval`) |
| `eventsDays` | 14 | 1..365 days | event history: days of files kept (docs/dev/events.md "Storage"; decision 0059) |
| `eventsMaxMb` | 64 | 1..4096 MB | event history: total size cap, the oldest days go first, today's file stays |
| `followDistance` | 3 | 1..16 blocks | follow (stop distance; a change restarts a running follow) |
| `avoidMobRadius` | 4 | 0..32 blocks | the planner's distance from hostile mobs (the survival kit's settings; the obtain job's walk out widens it); its description in settings.ts still says placeholder |
| `avoidSpawnerRadius` | 8 | 0..64 blocks | the planner's distance from spawners (`skills/nav/avoidance.ts`); its description still says placeholder |
| `toolWearLimit` | 10 | 0..2000 uses | a tool with fewer uses left is not used; the elytra's worn limit (the flight lands near it + 20) |
| `mendAt` | 10 | % | a Mending tool, weapon, armour piece or elytra at or under this share of its durability is set aside, not used until it breaks; `!mend` (docs/dev/survival.md "Mending"); 0 = off |
| `mendOnTheWay` | on | on/off | (docs/dev/survival.md "Mending", decision 0110): a damaged Mending piece only carried is held in the main hand at each furnace output take and while orbs near come with the hand free and no hostile that can hurt the bot during the hold (docs/dev/survival.md "The hold rule": a path within what it walks in the hold, a shooter with a line, strike reach, a hit; the walk to lying orbs only with no hostile within 16); off, only a `!mend` job holds it |
| `fightOrbs` | on | on/off | (docs/dev/survival.md "Where a night's kill points go", decision 0110 point 12): the guard's walk to a fight's drops holds a carried damaged Mending piece while it goes (no walk of the hold's own), and the walk home after a fight (the low-priority home return) is stopped once while orbs lie within 8: the watcher's hold and its walk to the orbs first, under the hold and walk rules, then the walk home again |
| `mendPost` | off | on/off | (docs/dev/survival.md "The post", decision 0110 point 7): `!mend` by night with no other source stands at home (within 8 of it; with no home where it is) while guard, the reflex and the flight rules kill what comes, the piece held for each kill's orbs; refused (and named in the reply) in the Nether or the End, by day, with guard off, no sword or axe, no chestplate worn, health or food under 14, or with the night shelter or the bed taking the bot in; ends at dawn, at those bounds, at the first flight on foot, after 30 s away from home, at the job's time bound |
| `autoMend` | on | on/off | the mend chore (above); since Track XP1 it chooses its source by time (docs/dev/survival.md "Choosing a source of experience"), and a trip the elytra does not cover may mend first |
| `mendTrips` | off | on/off | (decision 0110 point 20): the chore and a trip's mend may also dig the ores near and fish at water 24 to 64 blocks from home |
| `netherEnderSpares` | off | on/off | (decision 0175, Track EC1) the Nether trip's stow puts the spare elytras (no Mending, not the one flown) into the bot's ender chest instead of a chest at home; they stay there, nothing owed back |
| `mendNether` | off | on/off | (decision 0041 addendum, Track NQ1; docs/dev/nether.md "The quartz trip"): the mend planner (a typed `!mend` and the chore, never a trip's mend) may take the trip to the Nether for quartz through the overworld's `portal` waypoint when it is the fastest source; `!mend nether [<piece>] [minutes]` starts one; off, `!mend nether` says how to turn it on |
| `throwawayMin` | 16 | 0..2304 blocks | the throwaway blocks kept (a build's scaffold stock counts it) |
| `useBoneMeal` | on | on/off | farming: bone meal on crops |
| `farmRoute` | on | on/off | (docs/farming.md "The field and its route", decision 0142): `!farm` finds the whole field and works it along one planned route; off: the best stand each round |
| `mineTunnelLen` | 32 | 1..256 blocks | mining and `!explore`: the tunnel length per branch |
| `mineSeenOnly` | false | boolean | mining: only ore the bot has seen an open face of; off (the owner's choice for their own Realm) lets `!mine` tunnel to any known ore (docs/mining.md) |
| `protectRadius` | 48 | number | the base: nothing is dug or broken by a walk, a `!mine` approach or a sight-line dig within this distance of home (0 = off). Built blocks (planks, bricks, stairs, slabs, glass, doors, wool, concrete, bookshelves, tables, ...: `isBuiltBlock` in terrain/classify.ts) are never dug anywhere. Added after a `!mine` dug through the owner's house (decision 0038) |
| `digPenalty` | 60 | number | ticks added per block a route digs through, on top of the break time: a walk of about 13 extra blocks beats one dug block, so a reachable spot is walked to and digging is for the far or the enclosed |
| `guardReach` | 24 | number | guard (decision 0036): a hostile not within reach is fought only when a probe plan (4000 nodes, 300 ms, no digging) reaches a cell within 1.5 blocks of it in at most this many path blocks; no path = ignored 30 s with the reason (`!status` shows them); 0 = the old terrain rule |
| `autoFly` | on | boolean | flight (docs/flight.md): `!come` / `!goto` fly with the elytra instead of walking over `flyMin` blocks when the kit is ready |
| `flyMin` | 200 | number | flight: the distance from which they fly |
| `flyClearance` | 12 | number | flight: the cruise clears every known column under the line by this |
| `flyCruise` | 25 | number | flight: no longer used (the cruise height is what the glide down needs, capped by `flyMaxClimb`); kept so older settings files load |
| `flyGoArounds` | 4 | number | flight: approaches flown again after a miss, then the nearest safe ground |
| `fireworksMin` | 16 | number | flight: fewer rockets in the hotbar -> refill from the fireworks box; the low-supply line when the box is empty too |
| `flyTakeoffRun` | 12 | number | flight (docs/dev/flight.md "Takeoff and roofs"): the sky over the start and this many blocks along the heading must be free up to the cruise height (unknown = a roof), else `!fly` refuses and goto / come walk to open sky first |
| `flyRetryBlocks` | 32 | number | flight: goto / come walking out from under a roof try the takeoff again every this many blocks |
| `flyMaxClimb` | 120 | number | flight ("Rocket economy"): the climb's cap above the start; a longer glide is topped up on the way |
| `flyMargin` | 15 | number | flight: the cruise fires only when the glide ahead would reach the approach entry with less than this to spare (less for short glides) |
| `flyLandSearch` | 48 | number | flight ("Fly, then walk"): goto / come land on the nearest landable cell within this many blocks of the goal and walk the rest |
| `flyLandProbes` | 16 | number | flight (docs/dev/flight-landing.md "Choosing a landing near a goal"): walking plans tried from landing cells near the goal (6000 nodes, 400 ms each) before landing on unconfirmed dry ground |
| `flyHoldS` | 30 | number (s) | flight: a flight whose goal's ground is not loaded (or has no confirmed landing yet) circles high near it this long, then lands on the nearest dry ground and tries to walk |
| `flyHeadroom` | 4 | number | flight: a cell under a roof is landable when the roof is at least this high over the feet and a corridor leads in from the open side (the approach is simulated) |
| `flyOverhangDepth` | 10 | number | flight: an overhang landing flies at most this many blocks under the roof (0 = never under a roof) |
| `flySneakLand` | on | boolean | flight: sneak through the touchdown and the settle; released when the flight ends |
| `flyLedgeTakeoff` | on | boolean | flight (docs/dev/flight.md "Ledge takeoff"): step off a platform edge (sneak to the rim, release, glide as the fall begins) when the jump takeoff is refused or the start is a small platform |
| `flyVerticalTakeoff` | on | boolean | flight (docs/dev/flight.md "Vertical takeoff"): straight up the open column over the bot when the jump takeoff is refused on every heading, then the climb from above |
| `glideDown` | on | boolean | flight ("Glide down"): a goto / come that ends unreachable with the goal far below glides down when a simulated glide from a ledge lands near it (rockets optional), then walks |
| `glideDownMinDrop` | 10 | number | flight: the glide down only for a goal at least this far below the feet |
| `glideDownMinDistance` | 16 | number | flight: the glide down only for a goal at least this far away horizontally |
| `guardWhileWalking` | near | text | guard while a user process walks (decision 0036): `reach` fights only mobs within reach, `near` adds melee mobs, creepers and archers aiming at the bot within 6 path blocks, `all` the old behaviour |
| `mineBranchY` | auto | text | branch mining (decision 0030): `auto` picks the ore's best level (coal 40, iron 16, copper 48, gold -16, redstone -58, lapis 0, diamond -58, emerald 232 in mountains), a number overrides |
| `exploreRadius` | 128 | number | `!explore` without a radius: the area walked around home (16..1024) |
| `plannerThreads` | 1 | 0..1 threads | every walk: 1 plans paths in a worker thread (bigger budgets, the tick never waits for the planner), 0 on the main thread (docs/dev/pathfinding.md "Compute", decision 0023) |
| `stashChest` | none | `x y z` / none | the stash step of `!get` and the jobs: the chest a full inventory is emptied into; none = the job chest, a carried shulker box, then dropping junk (docs/get.md) |
| `stashShulker` | on | on/off | the stash step: place a carried shulker box, fill it, break it and pick it up when the inventory is full (docs/get.md); off, the room chore sets no box down for loot either |
| `stashEnder` | on | on/off | (decision 0175, Track EC1) the stash step puts the job's finds and other items of value into the bot's ender chest before a shulker box: one standing within 6 blocks, or the carried one with a Silk Touch pickaxe (set down and picked up again); never filler or junk (docs/home.md "The ender chest") |
| `dropStone` | 64 | 0..2304 blocks | the room chore (docs/inventory.md): idle away from the home chests with fewer than 4 free slots and nothing cheaper left, of each stone-like block this many are kept and the rest dropped; never what a `!get` of the last hour was getting; 0 = never |
| `keepMobGear` | off | on/off | (docs/inventory.md "Junk", decision 0137): on, the bows, swords and armour mobs drop are never junk; off, a plain piece no better than what the bot has is not picked up after a fight, is thrown away by the room chore and the unload, and is never stored |
| `milkKeep` | 2 | 0..9 buckets | (docs/pve.md "Milk on hand"): the milk buckets kept for `milkCure`: the readiness of a long trip takes the missing ones out of the carried boxes and (in reach of home) the home chests; `!unload` and the room chore keep them and the empty buckets that refill them; `!milk` and the milk chore fill to it; 0 = none kept |
| `autoMilk` | off | on/off | the milk chore (above) |
| `milkCraft` | on | on/off | with no bucket anywhere (carried, boxed, in the home chests), `!milk` and the milk chore craft one bucket from 3 iron ingots at a crafting table carried or near; at most 1 |
| `milkRange` | 24 | 24..96 blocks | (docs/pve.md "Milk on hand"): how far `!milk far` (from the bot) and the milk chore (from home) look for an adult cow, mooshroom or goat, in view or seen within the last 30 minutes, and walk to it by the normal walk, by day only, stopping for a hostile within 16; plain `!milk` stays at 24; the default changes nothing |
| `fireworksKeep` | 64 | 0..640 rockets | (docs/dev/flight-kit.md "Rockets on hand"): the rockets kept in all carried places (loose, the fireworks box, other carried boxes): `!rockets` and the rockets chore get or craft to it; with fewer rockets than a long trip's flight needs, its readiness crafts up to it from what is carried; `!unload` and the room chore keep the paper, gunpowder and sugar cane of one craft round; 0 = none of it |
| `autoRockets` | off | on/off | the rockets chore (above) |
| `elytraSpare` | on | on/off | (docs/flight.md "An elytra on hand", decision 0108): a trip the elytra does not cover first puts on a better one: carried loose, out of a carried shulker box, or (in reach of home) out of the home chests; the trip readiness takes carried ones only; the worn one is carried back and `!unload` stores it (docs/home.md); off, such a trip is refused and walked as before and every elytra stays |
| `autoElytra` | off | on/off | the elytra chore (above) |
| `deathReturn` | off | on/off | (docs/dev/early-game.md "Wear and setbacks", decision 0101): after a death in a `!get` job, the job holds the walk home after the respawn and walks back to the death spot (`recover`, above) by day, within 160 blocks of the respawn point and before the drops despawn (not after lava, fire or the void; at most 2 returns a job), picks the drops up within 8, takes what the furnace of a stopped smelt holds, and goes on with the job; off, the job ends `stopped by a death` and names the furnace |
| `jobDusk` | on | on/off | (docs/early-game.md "Dusk", decision 0104): a `!get` job ends its step at the night rule's dusk, waits out the night where the bot shelters (a bed, the shelter, home, else a roofed spot it can walk to, else walled in where it stands with `nightShell` on) and goes on at dawn by itself; with nowhere to shelter it works on. Off: the job's step waits under the night rule and its 10 minutes run on |
| `jobMorning` | off | on/off | (docs/early-game.md "The morning after", decision 0111): a `!get` job that waited out a night goes on once the sun has burned the undead on open ground (time of day 60: they burn from 23460) and no hostile is within 16 blocks, at most 3000 ticks after the night rule's dawn (2000); until then the night rule keeps the bot in its shelter (the night shell shut, no walk home). Off: the job goes on when the night rule lets go at dawn |
| `shellBlocks` | off | on/off | (docs/dev/early-game.md "The shell's blocks", decision 0104): keeps the night shell's 10 throwaway blocks: dug out of the ground near the bot (never the base, never by the shelter) by a job before dusk and at its end, and by the blocks chore (above) by day |
| `farmFood` | off | on/off | (docs/farming.md "A starter farm", decision 0102): the farm chore (above) works the farm `!farm new` made and bakes bread, and the food chore hunts only when that farm has nothing to give; off, the farm is worked by `!farm` only |
| `autoBreed` | off | on/off | the breeding chore: breed the animals of `chorePen` every 10 min while it holds fewer than 8 adults of a kind (docs/food.md) |
| `chorePen` | none | `x y z` / none | the breeding chore and the food chore: a block inside the fenced pen whose animals they may use; none = no pen (docs/food.md) |
| `stallMinutes` | 10 | 0..240 min | the watchdog (above, decision 0152): a user process that gets nowhere this long is stopped as failed; 0 = never; a live change applies to the running one |
| `brake` | on | on/off | the brake ([queue.md](queue.md) "The brake", decision 0152): off, it never trips, and turning it off releases it |

The table lists the settings the process manager and its processes read; `SETTING_DEFS` in config/settings.ts holds
every key with its default, bounds and description, and `!set` lists them all.

### Reading and changing a setting (`!set`)

`!set` lists every value (`settings: allowBreak off, ...`, split into lines of at most 240
characters), `!set <key>` shows one (`guardRadius 16 (2..64 blocks, default 16): guard: fight hostiles
within this radius of home`), `!set <key> <value>` validates, applies at once and writes the file
(`guardRadius = 8 (was 16)`; errors: `guardRadius must be a whole number 2..64, got "1"`),
`!set <key> default` goes back to the default and removes the key from the file. Keys are
case-insensitive; booleans take on/off, true/false, yes/no, 1/0. Processes call
`settings.get(key)` every time they need a value, never a copy, so a change applies on the next
tick (a walk that runs keeps the planner flags it started with; the next leg uses the new ones).

### Precedence at start-up

Default < settings.json < config.json (`"settings": { ... }`,
`nudgeInterval`, `tasks.afk.guard` radius, `tasks.afk.fleeHealth`) < command line (`--set key=value`
repeatable, `--guard <radius>`, `--flee-health`, `--nudge-interval`). Start-up values are not written
to the file. After start `!set` (and `!guard <radius>`) wins and is written, so it survives a restart
unless a flag or config.json overrides it again. A bad start-up value is one line and exit 2
(`--guard 1`: `error: guard radius must be 2..64, got 1`).

### The settings file

`--settings <file>` > env `BEDROCKBOT_SETTINGS` > `settings.json` next to the config file
(`%LOCALAPPDATA%\bedrockbot\settings.json` on Windows by default). With `--no-config` and neither of
the first two the settings live in memory only (tests, the soak). A `--settings` path inside the
repository is refused (exit 2); a config file inside the repository gives a warning and no
persistence. The file is JSON written atomically (temp file + rename); keys starting with `$` and
unknown keys are kept; an unknown key or a value out of bounds is logged and ignored; invalid JSON is
an error (exit 2).

Adding a setting: one entry in `SETTING_DEFS` (config/settings.ts) and `deps.settings.get('key')` where
it is read; `!set`, the file, `--set` and config.json pick it up.

## Adding commands and processes

The afk task builds one `CommandDeps` (tasks/process/deps.ts: chat, task, conn, metrics, mobility,
skills, world, processes, settings, pve, log, isOwner, selfName, position, parseBlock, fmtBlock,
needsWalking) and calls every registration in the list marked "command registrations" in
tasks/registry.ts. A new command module adds one import and one entry:

```ts
import { registerNavCommands } from '../chat/commands-nav.ts';
// ...
const registrations = [registerPveCommandsFor, registerProcessCommands, registerSettingsCommands, registerAfkGather,
  registerNavCommands,
];
```

A behaviour that moves the bot is a process: extend `BaseProcess` (run(token, resumed), halt(why),
status(), optionally behaviour()), check `t === this.token` in async callbacks, call `this.finish()`
when done, and `deps.processes.add(p)`. Use `settingsMover(skills, deps.settings)` (or
`deps.pve.mover`) for walking so the planner settings apply. Without walking `deps.processes` is
undefined: reply `deps.needsWalking('cmd')`.

## Tests

```sh
pnpm --filter bot exec vitest run --project unit process-manager afk-processes settings   # unit, fakes only
node scripts/bds.mjs --profile core up && node scripts/bds.mjs --profile core pack
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e core --silent=false             # core-process + core-settings (~2 min)
```

Env: `CORE_BDS_HOST` (127.0.0.1), `CORE_BDS_PORT` (19180), `CORE_BDS_CONTAINER` (bds-core),
`CORE_VERBOSE=1` (the bot's log). Every run uses its own random 256-block cell from x, z = 16384,
random truth request ids and a per-run summon tag; mobs are removed and the area cleared at the end;
the CLI runs use a temporary log dir and settings file (deleted afterwards).

- `core-process`: two trees (truth:tree), `!gather 8`, a zombie summoned 7 blocks from the bot after
  the first log: the stack is `guard:active gather:paused`, then the gather resumes and finishes with
  8 logs (truth:inv); a 40-block `!goto` with `!status` (stack line and ETA, compared with the real
  arrival); a second `!goto` with `!pause` (still for 2 s), `!status` (`[held]`), `!resume` (moving
  again), `!stop` (the `!stop` reply names the walk; the walk itself stays quiet); flee, with `mobReflex`
  off: a guard fight against an immune, slowed, weakened zombie, health set to 5: `fleeing` and home,
  health 20: the fight resumes and kills it once its resistance ends; the hold, with the reflex on (the
  default): the same fight at health 5 stays `guard:active` for 2 s with no flight (one zombie in reach is
  stood against, docs/dev/pve.md "Judging the reflex on real ground"), and a second drop within 3 s (two melee hits) starts the flight.
  The flee case runs with the reflex off because with it on the hold is the rule's choice for that setup, not
  a fault of the manager.
- `core-settings`: `--guard 1` exits 2 with one stderr line; `!set guardRadius 8` leaves a zombie 12
  blocks from home alone for 5 s, `!set guardRadius 16` makes the bot fight it; CLI run 1 with
  `--settings <tmp>` takes `!set guardRadius 8` (written to the file) and quits, CLI run 2 with the same
  file answers `!set guardRadius` with 8, ignores a zombie at 12 blocks and fights one at 5.
- The watchdog: `tasks/watchdog.test.ts` (unit) and the panel-queue e2e case `stall` on bds-core.

Measured timings of these suites: decision 0012 "Measured"; the watchdog's: decision 0152 "Measured".

## Known limits

- The night process holds the owner's commands until dawn once a shelter is set (`!follow` at night
  waits); `!shelter clear` releases them.
- A paused guard fight is dropped, not resumed: guard picks its target again when it gets control.
- The ETA reads the navigator's internal plan (no public accessor); the gather ETA assumes a constant
  rate.
- `nudgeInterval` patches `AfkTask.nudgeIntervalMs` (afk.ts has no setter); the change takes effect with
  one immediate nudge.
- The tasks still get the settings through `TaskContext.values.$settings` (base.ts has no field yet).
- The watchdog sees only the processes' own signals, the body and the inventory. A process whose work shows in none of
  them (a long still wait it does not mark with `waitingFor()`) is stopped as stalled. Between the steps of a `!get` or
  `!mend` job no process has the body, so nothing is watched there.
