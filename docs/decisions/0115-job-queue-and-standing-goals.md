# 0115: The job queue and the standing goals (Track P4, panel programme step 4)

Date: 2026-11-20. Status: accepted. No new setting: the queue is used only when the owner adds a job, and its
failure policy is kept in the queue's file (`!queue onfail`). The standing goals change no chore. They list the
chores' existing settings and record their runs. Guide: [../queue.md](../queue.md); the view:
[../panel.md](../panel.md) "Activity"; the body's sharing: [../processes.md](../processes.md) "Chores and the queue".

## Context

The owner can give one command at a time. Work that takes an evening (a kit, a smelt, a trip, a refill) needs
someone to type the next command when the last one ends. The chores (food, milk, rockets, the farm, the shell's
blocks, the unload, breeding) each have their own setting, scattered across the settings card, with no one place
that says what they keep, when they last ran, or whether they are waiting for the owner's work. Step 4 of the panel
programme asks for both: a queue of jobs and a list of standing goals, with a Jobs view.

## Decision

1. **A job is a chat command line (`tasks/queue.ts` `JobQueue`).**
   - It is run through the chat handler as the first owner, so it does what the typed command does.
   - Nothing new can be done through the queue that a typed line cannot do.
   - The queue never moves the body. The process manager's priorities stay as they are: the flight, the flee, the
     blade, the defence, the night, the guard and the reflex under them.
   - Rejected: a job type per skill (a second way into every skill, and every new command needing a queue adapter).
2. **One job at a time; the next starts when the bot has been free for 5 s.** Free means:
   - no user process and no obtain or mend job;
   - nothing auto in control;
   - spawned, ready and alive.

   The gap is where a due chore takes its turn. A chore or the walk home that holds the body for 20 min is
   pre-empted, as a typed command pre-empts it. Safety processes are waited for with no limit.
3. **How "ended" is known, by kind.**
   - The user processes the dispatch added: gone for 2 s, so that a command's own next step is the same job. The
     state is the last process's result (`outcomeOf`).
   - The obtain or mend job: until its end line.
   - A command that only answers: its reply, then 1 s of quiet, its state from the words (`lineState`).
   - Every refusal is given when the job is added, with its reason. These are the commands that never end by
     themselves (`!follow`, `!farm`), act on the running work (`!stop`, `!pause`, `!resume`), end the bot (`!quit`),
     need the owner (`!learn`, `!do`/`!yes`/`!no`), or run their own series (`!test`).
4. **A typed command pre-empts.** A command the owner types that does work (`Chat.handle(line, typed)`; the panel's
   `POST /api/cmd` counts) pauses the queue and says so. The running job is left to the process manager (replaced
   when the command has the same name, stacked otherwise) and watched to its end, its end line frozen at the typing.
   Nothing resumes the queue but `!queue resume`.
   - Rejected: auto-resume after the typed command ends. The owner took the bot for a reason the queue cannot know.
5. **The night is not a failure.** The night process pauses a walking job like any process does, and the queue waits
   for the job. A `!get` job with `jobDusk` waits out the night inside the job and ends `done` with `paused for 1
   night`. No new job starts while it waits.
6. **The failure policy: `next` by default, `stop` on request.** `next` suits a list of unrelated chores. `stop`
   suits a chain where each step needs the last.
7. **The restart: the running job is not run again.** It may have half done its work (half a trip, items moved, a
   furnace loaded), and running it again could repeat a take or a craft. It ends `cancelled` with the reason and
   `!queue retry <id>` in the line. The waiting jobs, the pause and the policy are kept (`<config dir>/queue/<server>.json`
   or `BEDROCKBOT_QUEUE_DIR`, written atomically).
8. **Standing goals (`tasks/goals.ts`).**
   - One list of the chores with their setting, target, last run (from `onControl`, and a sweep for the hand-backs
     that emit no event) and their relation to the queue: running, queue waits, waits for the queue, idle, off.
   - A chore joins with one line: `registerGoal(d.task, {id, label, setting, process, target, last})`.
   - The switches are the settings path (`!set <setting> on|off`).
   - Chores and jobs share the body by the existing rule: a chore wants it only with no user process. So a chore runs
     between jobs, in the gap, and the queue waits for it.
9. **The panel's Jobs view and `jobs` topic (`health/panel/jobs.ts`, `client/jobs.ts`).**
   - A fourth view. Every control sends a command line through `/api/cmd`.
   - "Add to queue" sits beside the map sheet's Send, the storage view's Bring and the Bring picker.
   - The topic has budgets of its own: a snapshot 24 000 (worst case 20 216) and a delta 2 000 (worst case 480).

## Evidence

On bds-core through the panel's API (`test/e2e/panel-queue.test.ts`, three runs of six cases; numbers in
[../queue.md](../queue.md) "Measured"):

- four jobs ran in order, with a gap of 5.4 to 7.9 s;
- a failed walk was followed by the next job, and with `onfail stop` the queue paused;
- a typed `!goto` paused the queue and replaced the queued walk;
- a restart ended the running walk `cancelled`, the bot did not walk on, and the next job ran;
- a queued `!get iron_chestplate` with `jobDusk` waited out the night at the shelter, with its follower waiting, and
  both ended after dawn;
- the milk chore, switched on through the panel, ran between two jobs.

## Consequences

- A command that fails with none of the failure words reads as `done` (the reply-only kind). The processes' results
  and the obtain job's end line decide where they exist.
- A multi-step job of another track that drops its processes between steps for over 2 s must register a
  `JobHolder` in `chat/commands-queue.ts`, else the queue ends it early.
- The `html` budget rose to 152 500 (151 208 measured on its base, 151 922 with Track E9's `jobMorning` row) and the `modules` total holds (195 255 of 200 000).

## Addendum (Track D2, 2026-11-21): a job reads only its own lines

**Context.** The queue knew a reply-only job's end (`!pos`, `!craft`, a `!goto` to a waypoint that does not exist) by
the lines the bot said while it ran: 1 s with none ended it, and the words of the last decided `done` or `failed`.
Every line counted, so a `!discord status` sent from the panel during a queued `!goto zzqxtest` became that job's end
line, and a chore's `cannot ...` could fail a job that had said nothing wrong, or keep its window open.

**Decision.** Each job runs in a command scope of its own (`chat/scope.ts`, ADR 0118 addendum): the queue dispatches
its line inside the scope, so the replies, the timers and the user processes it starts carry it, and the watch
(`observeReply`) keeps only lines said in it. The other end rules are unchanged: START_MS, the 1 s quiet, the 20 s
cap, the processes and SETTLE_MS, a multi-step job's holder and end line, the frozen job of a typed command.

**Evidence.** Unit (tasks/queue.test.ts): a reply-only `!goto zzqxtest` with a panel `!discord status` line and a
chore's line said during it ends `failed` with its own `no waypoint` line, not paused; a walk job's end stays
`arrived at 1 2 3` with a panel line said in its settle; both fail with the scope check taken out. e2e
(discord-bot.test.ts "own lines", bds-core): a queued `!goto zzqxtest` with the panel's `!discord status` sent as it
ran ended `failed` after 5.4 s with `no waypoint "zzqxtest" (!wp list)`.

**Consequences.** A job's end line is always something the job said. A line its work says outside the scope (an
automatic process such as a flee, or a reconnect) no longer reaches the job's watch; the process results still do.

## Addendum (2026-11-30): "none here" only for an area seen

**Context.** The goal case of panel-queue failed in about half of the full runs of one merge: the milk chore looked for
a cow before its view reached home, found none, decided "no cow within 24 blocks of home" and waited 10 minutes, so the
goal never ran in the test's window. The same shape was in the food chore (nothing to hunt round a bot that had just
spawned or been moved), the breeding chore (a pen within the loaded columns but beyond the mobs the server sends
counted as `no animals in the pen`), the food stock (nothing to hunt within 48 of a home the bot at work could not
see) and the home chore's session scan (containers searched in half-loaded columns ended the session's search).

**Decision.** A "none in an area" verdict holds only for an area the bot has seen (`world/seen.ts`,
[../world-model.md](../world-model.md) "Seen areas"): for mobs, the area's columns loaded and all of it within 64
blocks of the bot, both for 2 s without a break; for blocks, the columns loaded. A chore that finds none in an area it
has not seen does not back off: it looks again at its next check, or walks there first (the breeding chore with no
herd remembered at the pen). With the area seen and nothing there it keeps its back-off and says it in one line at the
normal level. Something found counts at once. A guard test lists every chore of `tasks/` as one that judges an area
(and looks through the rule) or one that judges none.

**Evidence.** Unit: the rule (`test/unit/world/seen.test.ts`), each chore's wait and its back-off once seen (milk,
food, breeding, the food stock, the home chore's scan), the guard. e2e on bds-core: see "Measured: a chore between two
jobs".

## Measured: a chore between two jobs

On bds-core (n = 3): the milk chore started 0.0 to 0.3 s after a queued walk ended and ran 1.6 to 3.0 s. The next
job started 6.8 to 8.3 s after the chore ended (docs/processes.md "Chores and the queue").

With the seen-area rule (2026-11-30, on bds-core): the goal case alone 5 of 5 and the full suite 2 of 2 (11 of 11
each). The chore started -0.1 to 0.7 s after the walk ended and ran 1.0 to 3.7 s; the next job started 6.2 to 8.4 s
after it; the cow was in view at every check, so no run waited for the area, and no run said a 10-minute back-off.

## Addendum (2026-12-07): kept end lines shown plain (Track RF4)

On the Realm `!queue` showed `#21 !help done (§7========§r §6§lcommands§r ...)`: end lines kept before the plain-words
rule (decision 0150) were shown as kept, colour codes and a cut frame rule included. `!queue` and the panel now read
every kept end line and why through the same plain-words rule, which also takes a frame rule cut short as the block's
title (`answered with commands in the chat`). Details in [../queue.md](../queue.md).
