# 0152: A watchdog for stuck jobs, a brake after repeated trouble, alerts on by default

Date: 2026-11-30. Status: accepted. It builds on [0150](0150-how-a-job-ended.md) (one result per job),
[0115](0115-job-queue-and-standing-goals.md) (the job queue) and [0116](0116-away-mode.md) (the away notes). Two new
settings (`stallMinutes`, `brake`), `notify` on by default, no new dependency. Details are in
[../processes.md](../processes.md) "The watchdog", [../queue.md](../queue.md) "The brake" and
[../away.md](../away.md) "Alerts".

## Context

The bot is left working for hours with nobody watching:

- A job that got nowhere kept the body until someone looked (a farm with a full inventory waits for good), and every
  queued job behind it waited as long.
- A fault that kills the bot, fails every job or drops the connection repeated as often as the queue fed it work.
- A failed or partly done job was in the timeline, but no note told the owner: only deaths, kicks and lost
  connections notified, and `notify` was off by default.

## Decision

1. **A watchdog in the process manager.** Every tick it reads the user process in control: its own signal
   (`stallSignal()`: a build's counts, a furnace's count, a walk's best distance to its goal) and, unless the signal
   says it alone counts, the body moving a block or the inventory changing. Nothing for `stallMinutes` (10; 0 = never)
   stops it: `failed`, ended by the watchdog, with what it was doing and since when nothing changed. The clock stands
   still while the process does not have the body (a fight, the flee, the night, a flight, `!pause`, dead or away) and
   while it says it waits on purpose (`waitingFor()`: crops growing, standing by the player it follows).
2. **A brake.** It trips on 3 deaths in 30 min, 3 queued jobs in a row that failed or ended partly done, or 6
   reconnects in 10 min. Tripped, it ends the running queued job and every command (`failed`, ended by the brake),
   holds the chores, walks home, says so once in chat and records an alert. The queue starts nothing until `!brake
   release`; survival runs on, and a command the owner types still runs. Its state is kept beside the queue's file, so
   a restart keeps it on. The `brake` setting (on) turns it off.
3. **Alerts.** `job.failed`, `job.partial`, `queue.failed`, `queue.partial` and `brake.tripped` are alert-level, so
   they become notes on the open panel pages (and Discord when it is set up). Every job's end shares one note key: one
   note at once, then one summary of the others ending within the minute. A job ended by a death, a restart or the
   brake makes no note of its own. `notify` is on by default: its notes stay on the bot's machine.

## Consequences

- A stuck job ends within `stallMinutes` and the queue goes on; a slow job that gets on is never stopped. A job whose
  progress shows in none of the signals (a long wait with the body still, not marked as a wait) is stopped as
  stalled: such a process needs `waitingFor()`.
- After repeated trouble the bot stays at home doing nothing but surviving until the owner has looked. A run of bad
  luck (3 creeper deaths) stops it too: that is the intent.
- With `askOwner` on, a failed queued job gives two notes: the failure and the question.
- An owner who keeps no panel open sees no change from `notify`; Discord stays opt-in.

## Measured

On bds-core (the panel-queue e2e case `stall`, n = 2): with `stallMinutes` 1, a queued `!goto` 20 blocks off that the
test put back at its start about 400 times (as a server that rubber-bands a stuck client) was stopped 60.3 and 60.5 s
after it started, failed, ended by the watchdog; the half-way line was logged at 30 s, the note was in the away block
at once, and the next job ran 7.8 s later.

No false stall at the default 10 min: in farm-process the farm's longest still stretch was 2.3 s (the body signal;
1.1 s waited for the crops); in panel-queue's other seven cases (among them the night case's `!get
iron_chestplate`: mining, a furnace, smelting and crafting over 129 s with a night between) no process had a still
stretch of 30 s (no line in the log); core-process 4 of 4 and panel-away 3 of 3 passed. The early-game suites
(early-*, dayone-*) all run on bds-craft, not on bds-core, so none was run for this.

## Open points

- The watchdog sees only the processes' own signals, the body and the inventory: a process whose work shows in none
  of them (a long still wait it does not mark with `waitingFor()`) is stopped as stalled.
- Between the steps of a `!get` or `!mend` job no process has the body, so nothing is watched there.
