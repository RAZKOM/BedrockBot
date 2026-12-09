// A trip's stop (Track FR6, decision 0012 addendum "a stop stops the whole trip"). A trip (`!fly`, `!goto`, `!come`)
// is a chain of steps: a decision (seconds of takeoff simulations), a walk to a takeoff site or out to open sky, a
// flight, the walk after it. Between two steps no process holds the body, so a stop that ends the processes left the
// chain going on with its next step (the Realm, round 10: `!stop` between two legs of a walk out, and legs 8 to 14
// went on). The chain runs inside its trip (`TripStops.run`): its steps ask `stopped()` before they start, and the
// walks it adds are its own (`tripOwn`): a stop ends them too.
//
//   const trips = new TripStops();
//   await trips.run('home', async () => {
//     trips.stage('walking out to open sky to take off');
//     if (trips.stopped()) return INTERRUPTED; // before every step
//     ...
//   });
//   trips.stop();                              // every trip running: ['the trip to home (walking out ...)']
//
// The trip rides on Node's AsyncLocalStorage (as chat/scope.ts does with the command), so every await and timer of
// the chain carries it. What runs in another command's scope or in none (chat/scope.ts inScope / outsideScope: the
// process manager runs every process there) leaves the trip: a chore the chain's walk resumed is no part of it.
import { AsyncLocalStorage } from 'node:async_hooks';

/** One trip: its label (the goal, as said), what it does now and whether it was stopped. */
export interface TripRun {
  readonly label: string;
  stage: string | undefined;
  stopped: boolean;
  /** the trip may fly (a `!fly`, the trip home, a walk that decided a flight): `!fly stop` ends only these. */
  flies: boolean;
  /** the stops of the processes the trip added (its walks), until each ends. */
  readonly owned: Set<() => void>;
}

const store = new AsyncLocalStorage<{ run: TripRun; owner: TripStops }>();

/** The trips of one task (a bot): run, asked, stopped together. */
export class TripStops {
  private readonly live = new Set<TripRun>();

  /**
   * Run `fn` as the trip to `label`; a call made inside a trip of this task is part of that trip (a `!fly`'s own walk).
   * `flies`: the trip may fly from its start (else it says so with `mayFly` once it decides a flight).
   */
  run<T>(label: string, fn: () => Promise<T>, o: { flies?: boolean } = {}): Promise<T> {
    const cur = store.getStore();
    if (cur?.owner === this) {
      if (o.flies) cur.run.flies = true;
      return fn();
    }
    const run: TripRun = { label, stage: undefined, stopped: false, flies: o.flies === true, owned: new Set() };
    this.live.add(run);
    return store.run({ run, owner: this }, fn).finally(() => this.live.delete(run));
  }

  /** The running code belongs to a trip of this task (a step of a trip, not a trip's start). */
  inside(): boolean {
    return store.getStore()?.owner === this;
  }

  /** The trip the running code belongs to was stopped (false outside every trip of this task). */
  stopped(): boolean {
    const cur = store.getStore();
    return cur?.owner === this && cur.run.stopped;
  }

  /** What the running code's trip does now (`!stop`'s and `!fly stop`'s line says it). */
  stage(s: string): void {
    const cur = store.getStore();
    if (cur?.owner === this) cur.run.stage = s;
  }

  /** The running code's trip decided a flight (a takeoff, a walk to a takeoff site or out to open sky): `!fly stop` ends it. */
  mayFly(): void {
    const cur = store.getStore();
    if (cur?.owner === this) cur.run.flies = true;
  }

  /** The trips running now. */
  running(): readonly TripRun[] {
    return [...this.live];
  }

  /**
   * Stop every trip running (`flying`: only those that may fly, `!fly stop`; a plain walk to a block goes on): its next
   * step starts nothing and its walks end. The lines of what was stopped.
   */
  stop(o: { flying?: boolean } = {}): string[] {
    const lines: string[] = [];
    for (const r of [...this.live]) {
      if (r.stopped || (o.flying && !r.flies)) continue;
      r.stopped = true;
      lines.push(tripLine(r));
      for (const s of [...r.owned]) s();
      r.owned.clear();
      this.live.delete(r);
    }
    return lines;
  }
}

/** `the trip to home (walking out to open sky to take off)`. */
export function tripLine(r: Pick<TripRun, 'label' | 'stage'>): string {
  return `the trip to ${r.label}${r.stage ? ` (${r.stage})` : ''}`;
}

/**
 * A process the running trip added (a walk): `stop` ends it when the trip is stopped, until `done` settles. Outside
 * every trip: nothing. (tasks/pve.ts walk and come: the walks of a trip's steps.)
 */
export function tripOwn(stop: () => void, done: Promise<unknown>): void {
  const cur = store.getStore();
  if (!cur) return;
  const run = cur.run;
  if (run.stopped) {
    stop();
    return;
  }
  run.owned.add(stop);
  const off = (): void => {
    run.owned.delete(stop);
  };
  void done.then(off, off);
}

/** Run `fn` outside every trip (chat/scope.ts: code run in a command's scope or in none is no trip's). */
export function outsideTrip<T>(fn: () => T): T {
  return store.exit(fn);
}
