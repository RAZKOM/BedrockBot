# 0153: Queued jobs are tried again after a restart, a death or a passing fault, and go on from what they had done

Date: 2026-11-30. Status: accepted. It builds on [0150](0150-how-a-job-ended.md) (one result per job, with who ended
it), [0152](0152-watchdog-brake-alerts.md) (the brake) and [0115](0115-job-queue-and-standing-goals.md) (the job
queue). Two new settings (`retryMax`, `resumeTyped`), no new dependency. Details are in [../queue.md](../queue.md)
"Retries", "Resume" and "A typed command cut short".

## Context

A queued job that a restart, a lost connection or a death cut short was over: the queue ended it failed and went on
with the next one. A restart for an update in the middle of a long `!mine` lost the job, a creeper death lost a walk,
and a chest that did not open in time failed a `!bring` for good. The owner found out later and had to add the job
again, by hand, with the count worked out by hand. A command the owner typed outside the queue was lost the same way,
with no word about it.

## Decision

1. **Retries live in one place beside the queue** (`tasks/retry.ts`). A try is tried again when it was ended by a
   restart, a lost connection, a death (once the bot is back and free), or a fault whose words say it passes (a chunk
   not loaded yet, the server not answering in time). It is never tried again when it was cancelled, ended by the
   brake, the watchdog or the time limit, refused for usage or permission, or fell short in a way a new try would not
   change. At most `retryMax` (2) more tries, 10 s then 60 s apart.
2. **A retry is the same job going on**: the same id and place, `try 2 of 3`, one start and one end event. Only its
   last try counts for the brake, `askOwner` and `onfail stop`.
3. **Resume, for a few kinds done well.** Each kind keeps what lets it go on safely: a walk its goal, `!mine` and
   `!gather` into a chest the count still wanted (kept in the queue file while they run), `!bring` and `!get` what is
   carried, a build its own progress (`!build resume`, or the build that went on by itself). A kind that may have half
   done its work (a quarry dug from where the bot stands, a furnace loaded) is not tried again.
4. **A typed command cut short is told of, not run.** The bot says once what it was doing and the command that goes
   on. `resumeTyped` (off) puts it in the queue and goes on instead.

## Consequences

- A restart or a death in the middle of a queued job costs about 10 s and a walk, not the job.
- A job that keeps failing for a reason that looks passing (a walk that times out because it is stuck) takes up to
  two more tries and 70 s before it fails; the brake and the owner's question see it once.
- A new kind that should resume needs a line in `resumePlan` and, when it counts, `jobCounts()` on its process.
- A typed command is never started again by itself unless the owner asked for it with `resumeTyped`.
