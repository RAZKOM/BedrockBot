// docs/dev/flight-routes.md "Corridor flight", decision 0067: a long `!fly` along a coarse corridor. commands-fly.ts
// hands over to `runCorridorTrip` when `corridorWanted` (skills/fly/corridor/registry.ts) says so: the task has
// a corridor provider (the coarse layer, or the e2e's stub), `flyCorridor` is not off, and the goal
// is far and covered. The executor (skills/fly/corridor/executor.ts) gets its ports here: the cruise (the
// FlyProcess built as `!fly` builds it, passed in by commands-fly), the underground windows (UnderFlyProcess on
// the chain of trackers, the worker's planner), the walk (the navigator's unwrapped walk), the live model's
// cells and chunks. The chestplate goes back on at the end.
// docs/dev/flight-routes.md "A window refills its rockets from the box": a window whose loose rockets are
// low is proven on what the refill from the fireworks box will give (kit.ts rocketsForWindow) when the refill can be made
// where the body stands under a roof (kitops.ts refillCheck `under`, no hostile in reach), and refills before it flies
// when its loose rockets are fewer than its plan fires plus a reserve (kit.ts windowRefillWanted). With nothing loose and
// no refill possible here the window is not proven (the executor walks to its first goal and tries again from there).
// docs/dev/flight-routes.md "Windows beside the walk", decision 0091: `flyWayWindow` flies one window under a
// roof beside a `!goto`'s walk (commands-fly.ts wayWalk) on the same ports, with no corridor and no refill.
import type { Vec3 } from '../connection/types.ts';
import type { Logger } from '../log.ts';
import type { FlightLoop } from '../skills/fly/controller.ts';
import { readKit, rocketsForWindow, WINDOW_ROCKETS_SURE, windowRefillWanted, type FlightKitMemory, type KitInventory } from '../skills/fly/kit.ts';
import type { FlightKitOps } from '../skills/fly/kitops.ts';
import type { RocketDeps } from '../skills/fly/rocket.ts';
import type { RouteGrid } from '../skills/fly/route/grid.ts';
import type { Planner } from '../skills/fly/route/tracker.ts';
import type { CorridorProvider } from '../skills/fly/corridor/coarse-port.ts';
import { flyStretch, proofOf, windowRequest, type StretchOptions } from '../skills/fly/corridor/drive.ts';
import { CorridorExecutor, type CorridorReport, type ExecutorOptions, type SkyHint, type StepOutcome, type WindowProof } from '../skills/fly/corridor/executor.ts';
import type { RoutePlan } from '../skills/fly/route/types.ts';
import { corridorAirborne, corridorUnderFly, setCorridorAirborne } from '../skills/fly/corridor/registry.ts';
import type { Window } from '../skills/fly/corridor/stretches.ts';
import { UnderFlyProcess } from '../tasks/process/corridor.ts';
import type { ProcessManager } from '../tasks/process/manager.ts';
import { plural } from '../core/style.ts';

export interface CorridorWiring extends Omit<RocketDeps, 'loop' | 'inventory'> {
  task: object;
  loop: FlightLoop & { readonly state: { ready?: boolean } };
  inventory: KitInventory & RocketDeps['inventory'];
  memory: () => FlightKitMemory;
  kitOps: Pick<FlightKitOps, 'wearElytra' | 'rocketsToHotbar' | 'wearChestplate'> & Partial<Pick<FlightKitOps, 'refillFromBox' | 'refillCheck'>>;
  /** a hostile within REFILL_MOB_REACH of the body (the line that names it), else undefined. */
  hostile?: () => string | undefined;
  /** a line to the owner (a refill refused under a roof, a box left behind). */
  say?: (msg: string) => void;
  processes: Pick<ProcessManager, 'add'>;
  /** The live model's cell: true solid, false air, undefined not loaded (water counts as solid: no flight through or into it). */
  solid: (x: number, y: number, z: number) => boolean | undefined;
  /** a cell a body may stand on (the real solids). */
  floor?: (x: number, y: number, z: number) => boolean | undefined;
  /** Track FR3: the walk's own rule for a cell a body stands in, a partial block in the cell its floor (CorridorPorts.stand). */
  stand?: (x: number, y: number, z: number) => boolean | undefined;
  loaded: (cx: number, cz: number) => boolean;
  dim: () => number;
  /** The body's health (hotfix 2026-11-06: the trip ends on a death or below CORRIDOR_HEALTH_MIN). */
  health?: () => number | undefined;
  columnLoaded?: (fn: (cx: number, cz: number) => void) => () => void;
  /** The route grid over the live model (unknown solid) and the worker's planner over it. */
  grid: RouteGrid;
  plan: Planner;
  /** The cruise to an exact feet cell (commands-fly: the takeoff chain, planFlight, a FlyProcess); with the executor's hint (the rim over the cell). */
  flySky: (cell: Vec3, label: string, hint?: SkyHint) => Promise<StepOutcome>;
  /** Walk to a feet cell (the navigator's own walk, not the fly-wrapped one); `onward`: CorridorPorts.walk's (Track FR2). */
  walk: (cell: Vec3, label: string, onward?: Promise<boolean>) => Promise<StepOutcome>;
  log: Logger;
}

/**
 * no refill from the fireworks box with a hostile this near (blocks, feet to feet): the refill stands still about
 * 2 s with the box down and a window open, the time a zombie walks 4 or 5 blocks; the same 8 the eat floor keeps from every
 * mob before a bite (docs/dev/pve.md "The floors").
 */
export const REFILL_MOB_REACH = 8;

/** the refill's refusal under a roof, said once a trip for each reason. */
export function windowRefillLine(why: string, loose: number): string {
  return loose > 0
    ? `fly: ${loose} rocket${loose === 1 ? '' : 's'} at hand and the refill from the fireworks box cannot be made here (${why}); flying the windows on them and trying again further on`
    : `fly: no rockets at hand and the refill from the fireworks box cannot be made here (${why}); walking on underground and trying again further on`;
}

/** Hotfix 2026-11-06 (a Realm death in a cave): a corridor trip ends when the health falls under this, or on a death. */
export const CORRIDOR_HEALTH_MIN = 12;

const trips = new WeakMap<object, Set<{ stop(): void }>>();

/** `!fly stop` while a corridor trip runs: it ends after the step in progress (a window in the air lands first); every trip of
 * the task, should an older one still be winding down (the Realm, 2026-11-09: a stopped trip's end line came 74 s later) */
export function stopCorridorTrip(task: object): boolean {
  const t = trips.get(task);
  if (!t || t.size === 0) return false;
  for (const e of t) e.stop();
  return true;
}

/** A corridor trip of the task has not ended yet (the test harness waits for it between runs). */
export function corridorTripRunning(task: object): boolean {
  return (trips.get(task)?.size ?? 0) > 0;
}

/**
 * what the cave style adds to a trip (skills/fly/cave/style.ts): the executor's windows, each window's stretch
 * options (the margin, the goals a tracker, the rules), and the proof of a window before its takeoff (the plan from
 * standing in the route worker at the style's budget).
 */
export interface TripStyle {
  executor?: ExecutorOptions;
  stretch?: (w: Window) => Partial<StretchOptions>;
  prove?: { maxMs: number; maxNodes: number };
}

/** Follow corridors from where the bot stands to `goal` (a feet cell). */
export async function runCorridorTrip(w: CorridorWiring, provider: CorridorProvider, goal: Vec3, label: string, style: TripStyle = {}): Promise<CorridorReport> {
  let stopped = false;
  let under: UnderFlyProcess | undefined;
  // a new trip supersedes any still running (one body, one trip)
  stopCorridorTrip(w.task);
  const entry = {
    stop: () => {
      stopped = true;
      under?.stopNow();
    },
  };
  const mine = trips.get(w.task) ?? new Set<{ stop(): void }>();
  trips.set(w.task, mine);
  mine.add(entry);
  // hotfix 2026-11-06: watch the health every tick; a death or low health stops the trip (the window in the air lands first)
  let done = false;
  let unsafe: string | undefined;
  const watch = async (): Promise<void> => {
    while (!done && !stopped) {
      const h = w.health?.();
      if (h !== undefined && (h <= 0 || h < CORRIDOR_HEALTH_MIN)) {
        unsafe = h <= 0 ? 'died' : `health ${h.toFixed(1)} under ${CORRIDOR_HEALTH_MIN}`;
        w.log.warn(`corridor: stopping the trip (${unsafe})`);
        stopped = true;
        under?.stopNow();
        return;
      }
      await w.loop.waitTicks(1);
    }
  };
  // the window of a trip before this one is steered down first
  while (corridorAirborne(w.task)) await w.loop.waitTicks(1);
  const landed = setCorridorAirborne(w.task, () => under?.phase === 'flying' && (w.loop.state.gliding || !w.loop.state.onGround));
  // the refill a window's proof decided on (the next flyUnder takes it), the lines said, a box left behind
  let refillNext: boolean | undefined;
  let boxLine: string | undefined;
  const said = new Set<string>();
  const refusal = (why: string, loose: number): void => {
    const line = windowRefillLine(why, loose);
    w.log.info(`corridor: ${line}`);
    if (said.has(why)) return;
    said.add(why);
    w.say?.(line);
  };
  /** why no refill can be made where the body stands (the box, the cell, the room, a hostile), else undefined. */
  const refillBlocked = (): string | undefined => (w.kitOps.refillCheck ? (w.kitOps.refillCheck({ under: true }) ?? w.hostile?.()) : 'no refill here');
  const flyUnder = async (win: Window, l: string, plan?: RoutePlan): Promise<StepOutcome> => {
    // the proof's decision; with no proof (the style's proof off), the loose rockets under WINDOW_ROCKETS_SURE
    let refill = refillNext ?? false;
    if (refillNext === undefined) {
      const k = readKit(w.inventory, w.memory());
      refill = k.boxRockets > 0 && windowRefillWanted(k.rocketsHotbar || k.rockets) && refillBlocked() === undefined;
    }
    refillNext = undefined;
    const p = new UnderFlyProcess(win, l, {
      kitOps: w.kitOps,
      inventory: w.inventory,
      memory: w.memory,
      fly: (x) => flyStretch({ loop: w.loop, queue: w.queue, inventory: w.inventory, hotbar: w.hotbar, entities: w.entities, grid: w.grid, plan: w.plan, ...(w.columnLoaded ? { columnLoaded: w.columnLoaded } : {}), ...(w.floor ? { floor: w.floor } : {}), log: w.log }, { goals: x.goals, margin: x.margin, ...(style.stretch?.(x) ?? {}), ...(plan ? { firstPlan: plan } : {}) }),
      airborne: () => w.loop.state.gliding || !w.loop.state.onGround,
      ...(w.hostile ? { hostile: w.hostile } : {}),
      waitTicks: (n) => w.loop.waitTicks(n),
      log: w.log,
    }, { refill });
    under = p;
    w.processes.add(p);
    const r = await p.result;
    under = undefined;
    if (p.boxLeft) {
      // the box was not carried again: the trip ends here, with where it is (never on away from the kit)
      boxLine = p.boxLeft;
      w.log.warn(`corridor: stopping the trip (${boxLine})`);
      w.say?.(boxLine);
      stopped = true;
    }
    return { ...r, at: r.at ?? { ...w.loop.state.pos } };
  };
  const waitLoaded = async (points: readonly Vec3[], timeoutMs: number): Promise<boolean> => {
    const t0 = Date.now();
    for (;;) {
      if (points.every((p) => w.loaded(Math.floor(p.x) >> 4, Math.floor(p.z) >> 4))) return true;
      if (Date.now() - t0 > timeoutMs || stopped) return false;
      await w.loop.waitTicks(5);
    }
  };
  const ex = new CorridorExecutor({
    provider,
    position: () => (w.loop.state.ready === false ? undefined : { ...w.loop.state.pos }),
    dim: w.dim,
    solid: w.solid,
    ...(w.floor ? { floor: w.floor } : {}),
    ...(w.stand ? { stand: w.stand } : {}),
    loaded: (x, z) => w.loaded(x >> 4, z >> 4),
    waitLoaded,
    flySky: w.flySky,
    flyUnder,
    // the proof of a window before its takeoff: the plan from where the body stands, in the route worker
    ...(style.prove
      ? {
          proveWindow: async (win: Window): Promise<WindowProof> => {
            const from = { ...w.loop.state.pos };
            const k = readKit(w.inventory, w.memory());
            const loose = k.rocketsHotbar || k.rockets;
            // a low hand with a stocked box: proven on what the refill will give when it can be made here
            let refillable = false;
            refillNext = false;
            if (loose < WINDOW_ROCKETS_SURE && k.boxRockets > 0) {
              const why = refillBlocked();
              if (why === undefined) refillable = true;
              else {
                refusal(why, loose);
                // nothing to fly on: no plan (the executor walks to the window's first goal and tries again from there)
                if (loose === 0) return { complete: false, robust: false, reached: 0, ms: 0, clearance: 0 };
              }
            }
            const rockets = rocketsForWindow(k, refillable);
            // (the proof prices the risk and measures the way as the window's trackers will: the plan proven is the plan flown)
            const so = style.stretch?.(win) ?? {};
            const req = windowRequest(win, from, rockets, { margin: so.margin ?? win.margin, maxMs: style.prove!.maxMs, maxNodes: style.prove!.maxNodes, ...(so.riskCost !== undefined ? { riskCost: so.riskCost } : {}), ...(so.geodesic ? { geodesic: true } : {}), ...(so.pieces !== undefined ? { pieces: so.pieces } : {}), ...(so.midBurns ? { midBurns: true } : {}), ...(so.kit ? { kit: so.kit } : {}) });
            const p = await w.plan(req);
            refillNext = refillable && windowRefillWanted(loose, p.rockets);
            w.log.info(`corridor: the proof of the window to ${Math.floor(win.end.x)} ${Math.floor(win.end.y)} ${Math.floor(win.end.z)}: ${p.complete ? 'complete' : `partial (${p.why ?? '?'})`} ${p.reached}/${plural(win.goals.length, 'goal')}, ${p.ticks} ticks, ${p.rockets} rockets, clearance ${p.clearance.toFixed(2)}, ${p.expanded} expanded in ${p.ms.toFixed(0)} ms${refillable ? ` (on ${rockets} rockets: ${loose} loose and the refill from the fireworks box${refillNext ? ', refilling before the takeoff' : ', no refill needed'})` : ''}`);
            return proofOf(p);
          },
        }
      : {}),
    walk: w.walk,
    stopped: () => stopped,
    log: w.log,
  }, { ...(style.executor ?? {}), ...(corridorUnderFly(w.task) !== undefined ? { underFly: corridorUnderFly(w.task)! } : {}) }); // the cave style; the cave e2e's measured runs override
  void watch();
  try {
    const r = await ex.run(goal, label);
    return unsafe ? { ...r, ok: false, reason: `stopped: ${unsafe}` } : boxLine ? { ...r, ok: false, reason: boxLine.replace(/^fly: /, '') } : r;
  } finally {
    done = true;
    mine.delete(entry);
    landed();
    // the windows keep the elytra on between them; the walk at the end and whatever follows want the chestplate
    if (readKit(w.inventory, w.memory()).elytraWorn) await w.kitOps.wearChestplate().catch(() => undefined);
  }
}

/** a body this far (blocks) from where its window was proven at the takeoff flies without that plan (its first tracker plans from the body). */
export const WAY_PLAN_OFF = 0.5;

/**
 * docs/dev/flight-routes.md "Windows beside the walk": one window under a roof beside a walk, from where the
 * body stands, on the plan proven from there (the first tracker flies it): the elytra on, the rockets into the hotbar, no
 * refill (a window that would need one is walked: waywin.ts wayGate keeps a reserve), the flight, the touchdown. The
 * fall watch takes the window's air as intended; a death or the health under CORRIDOR_HEALTH_MIN ends it as it ends a
 * corridor trip (the window in the air lands first). The chestplate goes back on before the walk goes on.
 */
export async function flyWayWindow(w: CorridorWiring, win: Window, label: string, plan: RoutePlan, from: Vec3, stretch: Partial<StretchOptions>): Promise<StepOutcome> {
  let done = false;
  const p = new UnderFlyProcess(win, label, {
    kitOps: w.kitOps,
    inventory: w.inventory,
    memory: w.memory,
    fly: (x) => {
      // (the plan proven from `from`: a body moved off it meanwhile, by the guard's fight before the takeoff, plans from where it stands)
      const at = w.loop.state.pos;
      const off = Math.hypot(at.x - from.x, at.y - from.y, at.z - from.z);
      if (off > WAY_PLAN_OFF) w.log.info(`fly: the window's start moved ${off.toFixed(1)} off its proof before the takeoff: planned again from where the body stands`);
      return flyStretch({ loop: w.loop, queue: w.queue, inventory: w.inventory, hotbar: w.hotbar, entities: w.entities, grid: w.grid, plan: w.plan, ...(w.columnLoaded ? { columnLoaded: w.columnLoaded } : {}), ...(w.floor ? { floor: w.floor } : {}), log: w.log }, { goals: x.goals, margin: x.margin, ...stretch, ...(off > WAY_PLAN_OFF ? {} : { firstPlan: plan }) });
    },
    airborne: () => w.loop.state.gliding || !w.loop.state.onGround,
    waitTicks: (n) => w.loop.waitTicks(n),
    log: w.log,
  });
  const landed = setCorridorAirborne(w.task, () => p.phase === 'flying' && (w.loop.state.gliding || !w.loop.state.onGround));
  const watch = async (): Promise<void> => {
    while (!done) {
      const h = w.health?.();
      if (h !== undefined && (h <= 0 || h < CORRIDOR_HEALTH_MIN)) {
        w.log.warn(`fly: stopping the window (${h <= 0 ? 'died' : `health ${h.toFixed(1)} under ${CORRIDOR_HEALTH_MIN}`})`);
        p.stopNow();
        return;
      }
      await w.loop.waitTicks(1);
    }
  };
  void watch();
  try {
    w.processes.add(p);
    const r = await p.result;
    return { ...r, at: r.at ?? { ...w.loop.state.pos } };
  } finally {
    done = true;
    landed();
    if (readKit(w.inventory, w.memory()).elytraWorn) await w.kitOps.wearChestplate().catch(() => undefined);
  }
}

/** The chat line of a finished corridor trip. */
export function corridorEndLine(r: CorridorReport, label: string): string {
  const legs = r.legs.map((l) => `${l.how} ${l.blocks}`).join(', ');
  const stats = `${r.rockets} rocket${r.rockets === 1 ? '' : 's'}, ${r.cruises} cruise${r.cruises === 1 ? '' : 's'}, ${r.windows} underground${r.bailouts ? ` (${r.bailouts} bailed out)` : ''}, ${r.walks} walk${r.walks === 1 ? '' : 's'}, ${r.replans} re-plan${r.replans === 1 ? '' : 's'}, ${r.seconds} s`;
  return r.ok ? `arrived at ${label} along a corridor (${legs}); ${stats}` : `fly: the corridor to ${label} failed: ${r.reason ?? '?'} (${legs || 'no legs'}); ${stats}`;
}
