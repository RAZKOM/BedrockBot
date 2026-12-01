# 0150: How a job ended: one result, done, partial, failed or cancelled, with why

Date: 2026-11-29. Status: accepted. It builds on [0115](0115-job-queue-and-standing-goals.md) (the job queue) and
[0116](0116-away-mode.md) (the away block, askOwner). There is no new setting and no new dependency. Details are in
[../processes.md](../processes.md) "How a job ended", [../queue.md](../queue.md) "How ended is known" and
[../events.md](../events.md) "Jobs".

## Context

Each process handed out its own result shape (`{ok, reason}`, a state word, `{state, reason}`, a line), and each
reader guessed the job's end from it or from the reply words:

- A build stopped by `cannot get 16 snow_layer` was filed `cancelled`: its `{state: 'stopped', reason}` read as a stop.
- A shortfall counted as done. The queue's word rule tried the success words before the failure words, so `get kit:
  done ...; short: bed` was done; a food run that got nothing was done; a reply with no failure word was done.
- There was no partial state: a mine with none left after 3 of 8 was either done or failed.
- Free text was failed: a box step's success line `took 64 stone out of 2 chests at home` was logged `job.failed`.
- A restart was `cancelled`, as if the owner had stopped the job.

## Decision

1. **One result.** A process that ends hands out `outcome`, a `JobResult` (tasks/process/result.ts): `state` (done,
   partial, failed, cancelled), `by` (owner, newer command, death, disconnect, restart, time limit), `wanted`, `got`,
   and `why`, one plain sentence that says what would let the job finish. A step of a larger job (a build's fetch
   hand-over, its box work) is marked `step` and never decides the job over a non-step result.
2. **Cancelled only by the owner or a newer command.** The manager's `stopped` is the owner; `replaced` and `dropped`
   a newer command; `death` and `dispose` fail, by death and by restart. A process stopped for any other cause fails
   (or is partial when it got some of the way).
3. **Partial is its own state.** A job that got some of what it was asked for, or skipped some cells, and stopped by
   itself is `partial`. For the queue it counts as failed: `onfail stop` pauses after it and `askOwner` asks about it.
   The events add `job.partial` and `queue.partial`; the away timeline, the summary, the panel's Jobs view and the
   Discord notes (which read the events) show it as `partly done` with its why.
4. **The result first, the words last.** The queue reads the result of a job's processes, of the `!mend` job, and of
   the `!get` job's end line with what its steps gained. The reply words decide only for a command that only answers.
   There an explicit shortfall (`; short: `, `short of`, `N skipped` over 0, `got nothing`, `took nothing`, `0 of N`) is
   never done: partial when the line also says it got somewhere, else failed.
5. **Every converted process gives its own mapping.** gather, mine, quarry and tunnel, farm, food, smelt, goto, come,
   fly, bring, unload and the chests scan, mend; the build through an adapter over its end and progress line
   (tasks/process/build.ts), so the builder itself is unchanged. The old shapes stay readable (`outcomeOf`).
6. **A restart fails the running job, ended by the restart.** It is not run again, as before, and it does not ask the
   owner.

## Consequences

- The queue, the events and the panel agree on how a job ended, and the why says what to do next.
- A job that ended partly done pauses the queue under `onfail stop` where it used to run on as done.
- The `!get` job is still read from its end line (with the gained counts): its builder is not converted here.
- A command that only answers and fails without a failure word still reads as done.

## Addendum (2026-12-01): a walk next to its goal says so, one that only got near is partly done; lines are cut at a word

**Context.** On a test world a queued `!goto` to a waypoint whose cell had a block where the head goes ended `done`:
decision 0072 (R7, R8) ends such a walk next to the cell with a note, as `ok`, and `skillResult` read every `ok` as
done. The reply said `arrived at woods (...)` although the bot stood a block off, and a walk that ended under a cell
high in the air, or within reach of a cell it could not get onto, was filed done the same way. In `!queue` the same job's why was
cut to 60 characters in the middle of a bracket (`... cannot be stood on (no`), and a farm's end line in the middle
of a word (`120 whea`). `!chests scan` with no home said `chests: no home set` and was filed done.

**Decision.**

1. **Done means the goal was reached, or stood next to.** The navigator ends a walk to a cell nobody stands in `ok`
   with a note (`besideArrival`, `perchArrival`, `finishShort`); each ending is judged by what its note means.
   - **Done:** `besideArrival` and `perchArrival` with the feet within `NEXT_TO_REACH` (2.5 blocks) of the cell's floor
     centre: next to a block, beside a fence top (its corner 2.06 off), under a cell 1 or 2 over the floor. The note only
     says why the body stands beside the goal; the result carries it as `nextTo`. The reply is `arrived next to <goal>
     (its cell cannot be stood on: <why>; stopped <d> blocks from it)`, never `arrived at`. People set waypoints on
     chests, trees and fences all the time: a left-alone bot must not pause its queue or ask over them.
   - **Partial:** `besideArrival` farther than that (under a cell high in the air) and `finishShort` within reach (a cell
     a body could be in but the walk could not get onto: the rest needs a block placed, no walk gets nearer). The reply
     is `stopped near <goal> (<note>)`: how far off and why. The queue counts it as a failure under `onfail stop` and
     `askOwner`, as every partial job. `finishShort` beyond reach stays a failure (`goto: stopped short`).
   - `!test goto` and the plan steps count all three replies as the end of the walk.
2. **A reply that says nothing was set or known fails.** `<x>: no home set` and `<x>: I know no ...` are failure
   words for a command that only answers.
3. **One way to shorten a line** (`chat/style.ts cutWords`): after a whole word, or a whole list item (`, ` or `; `)
   when that loses at most 24 characters more, then `...` and every bracket the cut left open closed. The chat's reply
   limit, the wire limit (in bytes), the job's why and end line (200), the events' texts, the panel's notes, the
   Discord messages and buttons, the watchdog's and the retries' words, the help lines and the plan's lines all use
   it. `!queue`'s ended jobs share one line of at most 250 characters: a short why whole, the long ones share the rest.

**Evidence.** Unit: `cutWords` at every length of a farm line, the list item rule, bytes, surrogate pairs and
brackets (`test/unit/chat/style.test.ts`); `skillResult` with a note, the new failure words
(`test/unit/tasks/result.test.ts`); `!queue`'s ended line (`test/unit/tasks/queue.test.ts`). e2e on bds-core: see
"Measured: the lines a job ends with".

## Measured: the lines a job ends with

On bds-core (the job-lines e2e; a hut with a double chest and a barrel at home, an 11 x 11 wheat field, a pond, 7
trees placed by command 10 to 25 blocks off, all inside the base round home). Before the addendum: a queued `!goto`
to a waypoint with a block where the head goes ended `done` in 6.5 s, 0.99 blocks from the cell, and said `arrived at
woods (...)`; `!queue`'s ended line read `#2 !goto woods done (the goal's cell ... cannot be stood on (no)`; `!chests
scan` read `read 2 of 3`; `!queue add !farm` was refused. After (3 full runs, 7 of 7 cases in the last two; the last
with the next-to rule): the walk ended `done` in 6.8 s, 1.01 to 1.05 blocks from the cell, its reply `arrived next to
woods (17812 -60 18299) (its cell cannot be stood on: no head room: oak_planks over it; stopped 1.05 blocks from
it)` and its why whole in `!queue` and the panel (the run before it, with every note partial: `partial`, `stopped near
woods (...)`); `!chests scan` `read 2 of 2`; a queued `!farm` ended `done` in 128 to 184 s (119 to 120 harvested);
`!queue`'s ended line held all three jobs whole (216 to 223 characters).
