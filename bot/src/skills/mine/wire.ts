// MineTask wired onto the bot's movement stack with these additions (docs/mining.md): a cheap
// bounded probe plan per candidate (PROBE_NODES / PROBE_MS), the navigator's blacklist for
// unreachable ores, and the ore memory persisted through the world cache (`World.cache`, read at call
// time). chat/commands-farm.ts uses it; skills/farm/index.ts `createMiner` stays the plain version.
// decision 0038: the walk probe (home/reach.ts probePath: 4 000 nodes / 300 ms, no digging,
// sliced), the tunnel planner's world view (the navigator's grid and break rules without the under-feet
// rule: tunnel.ts checks the floor itself), throwaway blocks for a pillar back up, the entities for the
// floor sweep, and the `mineDirect` setting.
import type { FarmParts } from '../farm/index.ts';
import { breakBlocker, DEFAULT_THROWAWAY } from '../nav/actions.ts';
import { findPath, locateStart } from '../nav/astar.ts';
import { cellKey } from '../nav/grid.ts';
import { probePath } from '../home/reach.ts';
import type { ItemStack, Vec3 } from '../../world/types.ts';
import { MineTask } from './miner.ts';
import { OreMemory } from './seen.ts';
import { noteStanding } from './trail.ts';
import { shaftHazard, tunnelCell, type TunnelWorld } from './tunnel.ts'; // tunnelCell; shaftHazard

/** Node / time budget of a probe plan (the navigator's own main plan allows 40 000 nodes / 250 ms). */
export const PROBE_NODES = 6000;
export const PROBE_MS = 40;

export interface MinerSettings {
  tunnelLen?: () => number;
  seenOnly?: () => boolean;
  /** setting `mineDirect` (default true). */
  direct?: () => boolean;
  /** setting `mineMode` (`v3` | `baritone`; the setting's default is baritone, without this option the miner runs v3). */
  mode?: () => string;
  /** ticks between re-scans on the way in mode baritone (default MINE_GOAL_UPDATE_TICKS, 40). */
  rescanTicks?: () => number;
  /** The survival kit's tool rule (worn, set aside for mending). */
  toolOk?: (item: ItemStack) => boolean;
}

/** The floor under the feet at `pos` (breakBlocker's `feetFloors`: never dug from under the bot). */
export function feetFloorOf(pos: Vec3): Vec3[] {
  return [{ x: Math.floor(pos.x), y: Math.floor(pos.y + 1e-6) - 1, z: Math.floor(pos.z) }];
}

/**
 * The tunnel planner's world view: the navigator's grid and break rules without the
 * under-feet rule (tunnel.ts checks the floor itself). Shared with `!quarry`'s climb out.
 */
export function minerTunnelWorld(p: Pick<FarmParts, 'skills' | 'world'>): TunnelWorld {
  const nav = p.skills.nav;
  return {
    // the navigator's break rules (the base, a build's placed and kept cells) plus its kept cells (a quarry's stair
    // treads, which no walk digs): a tunnel, a staircase back up (climbTo) never digs what a walk would not
    breakRule: (q) => (nav.keptCells.has(cellKey(q.x, q.y, q.z)) ? 'protected' : breakBlocker(nav.grid, q.x, q.y, q.z, nav.breakRules(), [])),
    cell: (q) => {
      const c = nav.grid.cls(q.x, q.y, q.z);
      return c && tunnelCell(c); // the shared rule set (helper canWalkThrough / canWalkOn)
    },
    blockAt: (q) => p.world.blockAt(q),
  };
}

const THROWAWAY = new Set<string>(DEFAULT_THROWAWAY);

/** Throwaway blocks in the main inventory (a pillar back up). */
export function throwawayCount(slots: readonly (ItemStack | null)[]): number {
  return slots.slice(0, 36).reduce((a, s) => a + (s && THROWAWAY.has(s.name) ? s.count : 0), 0);
}

/** the hold after each ore (MineDeps.afterOre), by the world the miner works in (set by chat/commands-mend.ts). */
const afterOreHooks = new WeakMap<object, () => Promise<void>>();

/** set (or clear) the miner's afterOre hook for the miners of this world. */
export function setAfterOre(world: object, fn: (() => Promise<void>) | undefined): void {
  if (fn) afterOreHooks.set(world, fn);
  else afterOreHooks.delete(world);
}

export function createMinerFor(p: FarmParts, settings: MinerSettings = {}): { mine: MineTask; memory: OreMemory } {
  const { skills, world, loop } = p;
  const memory = new OreMemory(world);
  const feetFloor = (): Vec3[] => feetFloorOf(loop.state.pos);
  const nav = skills.nav;
  const tunnelWorld = minerTunnelWorld(p);
  const mine = new MineTask({
    skills,
    memory,
    plan: (goal, opts) => nav.plan(goal, undefined, opts),
    // both probes plan from the body's own feet: a body on a top the stand rule has no node for (a fence's)
    // starts from that perch, as its goto does; before, every candidate was marked unreachable from there
    probe: (goal, opts) => {
      const start = locateStart(nav.grid, loop.state.pos);
      return start ? findPath(nav.grid, start, goal, { ...nav.planOptions(opts), maxNodes: PROBE_NODES, maxMs: PROBE_MS, ...(start.perch ? { startFeet: start.feet } : {}) }) : undefined;
    },
    walkProbe: (goal) => probePath(nav, goal, loop.state.pos, { body: true }),
    tunnelWorld,
    throwaways: () => throwawayCount(world.inventory.slots),
    entities: () => world.entities,
    blacklist: nav.blacklist,
    breakRule: (q) => breakBlocker(nav.grid, q.x, q.y, q.z, nav.breakRules(), feetFloor()),
    stand: (x, y, z) => nav.grid.stand(x, y, z),
    blockAt: (q) => world.blockAt(q),
    inventory: world.inventory,
    position: () => (loop.state.ready ? loop.state.pos : undefined),
    health: () => world.self.health,
    ready: p.ready ?? (() => loop.state.ready && world.self.health > 0),
    waitTicks: (n) => loop.waitTicks(n),
    afterOre: async () => afterOreHooks.get(world)?.(),
    ...(settings.tunnelLen ? { tunnelLen: settings.tunnelLen } : {}),
    ...(settings.seenOnly ? { seenOnly: settings.seenOnly } : {}),
    ...(settings.direct ? { direct: settings.direct } : {}),
    ...(settings.mode ? { mode: settings.mode } : {}),
    ...(settings.rescanTicks ? { rescanTicks: settings.rescanTicks } : {}),
    belowRule: (q) => shaftHazard(tunnelWorld, q), // the shaft hazards under a candidate below the feet
    ...(settings.toolOk ? { toolOk: settings.toolOk } : {}),
    ...(p.log ? { log: p.log } : {}),
  });
  // the run's way, cell by cell while it runs (pre-emptions and the trips home included: the way stays joined),
  // standing cells only (trail.ts: the way back walks along it)
  loop.onBeforeStep(() => {
    if (mine.running) noteStanding(mine.trail, loop.state);
  });
  return { mine, memory };
}
