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
