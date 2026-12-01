// The stash step of a work process (the step out of MineProcess, shared with
// `!quarry` / `!tunnel`; docs/dev/get.md "Stash"): every tick in control, when fewer than 2 inventory slots
// are free, pause the job, run the stash step (chest, shulker box, drop junk) and resume it; still full:
// a trip home (skills/home/trip.ts: walk home, unload, walk back) and resume; no home or no room there:
// the job ends with why. A job that has its count (StashJob.done) skips all of it. A pre-emption cancels the step or the trip (the manager's control change,
// commands-get, commands-home) and the next tick in control checks again.
import type { TagLike } from '../../chat/levels.ts';
import { stashFor } from '../../skills/container/stash.ts';
import { homeTripFor } from '../../skills/home/trip.ts';

/** The job a stash step pauses and resumes. */
export interface StashJob {
  /** `mine`, `quarry`: the stash step's log label. */
  label: string;
  /**
   * The job has what it was asked for (a mine at its count, in its end sweep): no stash step and no trip home, the job
   * ends as it is. A job that has its count never walks off to make room for more.
   */
  done?(): boolean;
  /** The job's produce: never dropped as junk, packed first. */
  wanted(name: string): boolean;
  pause(): void;
  /** Before the step walks off (the job paused): e.g. a quarry climbs out of its pit. */
  leave?(): Promise<void>;
  resume(): void;
  /** Still full after the step and no trip home could help: end the job (`why`: the trip's reason, for its end line). */
  full(why?: string): void;
  /** Item kinds the trip home leaves with the bot besides the kit (a tunnel's torches). */
  hold?(): readonly string[];
  /** The job's own line to its owner (the trip's start line); else the chat. */
  note?(line: string, tag: TagLike): void;
}

export class StashStep {
  private busy = false;
  /** Trips home started, and those that came back with room (status, tests). */
  trips = 0;
  tripsOk = 0;

  /** The step runs (the job is paused meanwhile). */
  get running(): boolean {
    return this.busy;
  }

  /**
   * Call from the process' tick(): `manager` is the process manager (the stash is registered per
   * manager), `ready` the process' own conditions (in control, started, the job running). `alive()` is
   * asked after the step: false (stopped or paused meanwhile) = leave the job as it is.
   */
  check(manager: object | undefined, ready: boolean, job: StashJob, alive: () => boolean): void {
    const s = stashFor(manager);
    if (!s || this.busy || !ready || job.done?.() || !s.needed()) return;
    this.busy = true;
    job.pause();
    void (async () => {
      try {
        if (job.leave) {
          await job.leave();
          if (!alive()) return;
        }
        const ok = await s.ifFull({ label: job.label, wanted: (n) => job.wanted(n) });
        if (!alive()) return;
        if (ok) return job.resume();
        const trip = homeTripFor(manager);
        if (!trip) return job.full();
        this.trips++;
        const hold = job.hold?.() ?? [];
        const r = await trip.run({ label: job.label, cancelled: () => !alive(), ...(hold.length ? { hold } : {}), ...(job.note ? { note: (l: string, t: TagLike) => job.note!(l, t) } : {}) });
        if (!alive()) return; // pre-empted: the job is resumed with the body and checks again
        if (r.interrupted) return job.resume(); // the next tick checks again
        if (r.ok) {
          this.tripsOk++;
          job.resume();
        } else job.full(r.why);
      } finally {
        this.busy = false;
      }
    })();
  }
}
