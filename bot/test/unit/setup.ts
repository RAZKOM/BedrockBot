// The unit project's setup (vitest.config.ts setupFiles, docs/testing.md "Time in the unit run"): the A*
// search's clock (nav/astar.ts searchClock) becomes a work clock. Its time budgets (`maxMs`: 250 for a findPath, the
// navigator's 40 ms main plan and 100 ms segment) and its per-tick slices (8 ms) were read off the wall clock, so on a
// loaded machine a search ran out of time after fewer nodes and a closed-loop test planned differently (a second plan,
// a partial path, a slower walk) and went red. The work clock moves WORK_MS at each reading; the search reads it once
// per 64 expansions (and at a slice's start and end), so a budget runs out after the same work on any machine under any
// load. WORK_MS is about this PC's idle rate (0.083 to 0.11 ms per 64 expansions, three rounds of astar.test.ts's 1000
// paths): tests see a fast idle machine. The coarse layer's search (coarse/search.ts coarseClock, a 500 ms budget by
// default, read once a volume expanded) gets the same clock at COARSE_WORK_MS a reading. A* expansions that may dig
// cost about 10 times a walking one (the break moves tried at every node), so a search that plans digs reads the clock
// with `dig` and moves it DIG_WORK_MS: at the walking step its budget bought 4 times the nodes a live machine's does,
// and nav-r3's long trip spent 84 of its 85 s in such searches (5.2 M expansions).
// The flight route search (fly/route/types.ts routeClock: its `maxMs`, and the takeoff's, the landing's and the other
// flight searches' budgets made of it) reads the same clock at ROUTE_WORK_MS a reading.
// The wall-clock bounds themselves are in the perf project (test/perf).
import { coarseClock } from '../../src/skills/coarse/search.ts';
import { routeClock } from '../../src/skills/fly/route/types.ts';
import { searchClock } from '../../src/skills/nav/astar.ts';

/** Work-clock ms per reading (about 64 expansions). */
export const WORK_MS = 0.08;

/**
 * Work-clock ms per reading of a search that plans digs (PathOptions.allowBreak; `digOut` alone adds only a few cut
 * moves and is priced as walking). This PC idle: 1.04 ms per 64 expansions over nav-r3's long trip (85 s, 80 538 readings, all its searches dig). At 0.8 the navigator's 2 500 ms
 * main plan of a reachability bench buys about 200 000 expansions (the owner's Mac about 130 000 live); at WORK_MS it
 * bought the 500 000 of its node budget.
 */
export const DIG_WORK_MS = 0.8;

/**
 * Work-clock ms per coarse volume expanded. The unit tests' plans expand up to about 4 000 volumes (fly-corridor.test.ts,
 * coarse.test.ts's mixed fly and walk request), which an idle PC does inside the 500 ms default: at most 0.125 ms each.
 * 0.05 gives them 10 000. A cold volume that builds chunk graphs costs more (coarse-perf: about 1.5 ms on this PC).
 */
export const COARSE_WORK_MS = 0.05;

/**
 * Work-clock ms per flight route search reading (once every 64 expansions, more where the search pops closed nodes,
 * and at a search's start and end). An expansion flies every edge of the library through the grid: this PC idle took
 * 3.9 to 5.4 ms a reading on the landing searches of fly-route-cap.test.ts and 7.1 on the bore of fly-corridor.test.ts
 * (16.7 ms per 64 expanded). At 4 a live 800 ms landing search gets 200 readings (about 5 000 expansions): a fast
 * idle machine. A loaded one gave the landing search a partial plan at 1 003 expanded and a different route.
 */
export const ROUTE_WORK_MS = 4;

let t = 0;
searchClock.now = (dig) => (t += dig ? DIG_WORK_MS : WORK_MS);
coarseClock.now = () => (t += COARSE_WORK_MS);
routeClock.now = () => (t += ROUTE_WORK_MS);

/** The work clock's time without moving it (reach-sim.ts paces its ticks by it). */
export const workNow = (): number => t;
