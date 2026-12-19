// Farming and legit mining wired onto the bot's movement stack:
// `createFarmer` / `createMiner` build the tasks from BotSkills, the World, the InputLoop and the
// Hotbar / Containers, the way the chat commands (chat/commands-farm.ts) and the e2e tests use them.
import type { Logger } from '../../log.ts';
import type { Containers } from '../../world/containers.ts';
import type { Hotbar } from '../../world/hotbar.ts';
import type { World } from '../../world/index.ts';
import type { PacketSource, Vec3 } from '../../world/types.ts';
import type { BotSkills } from '../index.ts';
import type { InputLoop } from '../input/inputLoop.ts';
import { breakBlocker } from '../nav/actions.ts';
import { MineTask } from '../mine/miner.ts';
import { OreMemory } from '../mine/seen.ts';
import { ItemClicker } from './click.ts';
import { FarmTask, type FarmDeps } from './farmer.ts';
import { TrampleWatch } from './trample.ts';
import { TICKS } from '../nav/costs.ts';

export interface FarmParts {
  skills: BotSkills;
  world: World;
  loop: InputLoop;
  source: Pick<PacketSource, 'queue'>;
  hotbar?: Hotbar;
  containers?: Containers;
  /** The bot can act (spawned, loop ready, alive). Default: loop ready and health > 0. */
  ready?: () => boolean;
  /** seeds out of the home chests (FarmDeps.takeHome; the home logistics' takeLoose). */
  takeHome?: FarmDeps['takeHome'];
  /** A full inventory with no chest near: the trip home (FarmDeps.tripHome). */
  tripHome?: FarmDeps['tripHome'];
  /** Track RF44: a bite under way (the survival kit's EatController.busy): the farm's hand waits for it (FarmDeps.eating). */
  eating?: () => boolean;
  /** Track RF46: the containers the home logistics remember (FarmDeps.chests); default the world cache's. */
  chests?: FarmDeps['chests'];
  log?: Logger;
}

function readyOf(p: FarmParts): () => boolean {
  return p.ready ?? (() => p.loop.state.ready && p.world.self.health > 0);
}

/**
 * FarmTask with its bone-meal clicker. `useBoneMeal` is read every round (default true); `keepRules` (Track FD1: the
 * unload chore's settings) at every deposit.
 */
export function createFarmer(p: FarmParts, settings: { useBoneMeal?: () => boolean; keepRules?: FarmDeps['keepRules'] } = {}): { farm: FarmTask; clicker: ItemClicker; watch: TrampleWatch } {
  const { skills, world, loop } = p;
  const clicker = new ItemClicker({
    source: p.source,
    loop,
    world: { blockAt: (q) => world.blockAt(q), onBlockUpdate: (fn) => world.onBlockUpdate(fn), chunks: world.chunks, inventory: world.inventory },
    ...(p.hotbar ? { hotbar: p.hotbar } : {}),
    ...(p.containers ? { containers: p.containers } : {}),
    runtimeId: () => world.self.runtimeId,
    ...(p.log ? { logger: p.log } : {}),
  });
  // Track RF38: farmland a walk of the bot tramples is tilled and planted again from where the body stands, the walk's
  // follower held meanwhile (skills/farm/trample.ts)
  const watch = new TrampleWatch({
    world: { blockAt: (q) => world.blockAt(q), onBlockUpdate: (fn) => world.onBlockUpdate(fn), inventory: world.inventory },
    body: () => (loop.state.ready ? { pos: loop.state.pos, onGround: loop.state.onGround } : undefined),
    walking: () => skills.nav.busy,
    tick: () => Number(loop.state.tick),
    waitTicks: (n) => loop.waitTicks(n),
    till: (q, hoe) => clicker.useOn(q, hoe, { look: false }),
    plant: (q, seed) => skills.placer?.place(q, { face: 'up', item: seed, box: [], look: false }) ?? Promise.resolve({ ok: false, reason: 'no_placer' }),
    allowed: () => world.self.health >= TRAMPLE_MIN_HEALTH && !clicker.busy,
    others: () => bodiesOf(world.entities.values(), world.self.runtimeId),
    ...(p.log ? { logger: p.log } : {}),
  });
  loop.onBeforeStep(() => watch.step());
  skills.holdWalk(() => watch.busy);
  const farm = new FarmTask({
    skills,
    landing: watch,
    tick: () => Number(loop.state.tick),
    // a bound on the search (maxWay) and the way's cost in blocks; nothing dug (digWay false)
    plan: (goal, o = {}) => {
      const r = skills.nav.plan(goal, o.from, { avoidFarmlandDrops: !o.drops, digWay: false, ...(o.maxWay !== undefined ? { maxWay: o.maxWay } : {}) }); // (drops: only the why of a refusal)
      return r && { status: r.status, path: r.path, blocks: r.cost / TICKS.sprint };
    },
    take: (v, slot, n) => skills.chest?.take(v, slot, n) ?? Promise.resolve({ ok: false, moved: 0, reason: 'no containers' }),
    ...(p.takeHome ? { takeHome: p.takeHome } : {}),
    ...(p.tripHome ? { tripHome: p.tripHome } : {}),
    ...(p.eating ? { eating: p.eating } : {}),
    surfaceAt: (x, z) => world.cache?.surfaceAt?.(x, z),
    known: () => world.cache?.farm, // Track RF45: the farmland seen by any run, kept by the world cache across restarts
    chests: p.chests ?? (() => world.cache?.chests), // Track RF46: the end's stash takes a remembered chest near the field
    stand: (x, y, z) => skills.nav.grid.stand(x, y, z),
    world,
    click: (q, item, o) => clicker.useOn(q, item, o ?? {}),
    cancelClick: () => clicker.cancel(),
    position: () => (loop.state.ready ? loop.state.pos : undefined),
    ready: readyOf(p),
    waitTicks: (n) => loop.waitTicks(n),
    ...(settings.useBoneMeal ? { useBoneMeal: settings.useBoneMeal } : {}),
    ...(settings.keepRules ? { keepRules: settings.keepRules } : {}),
    ...(p.log ? { log: p.log } : {}),
  });
  return { farm, clicker, watch };
}

/** Track RF38: below this health the farmland watch leaves a trampled cell (a walk in a fight goes on). */
export const TRAMPLE_MIN_HEALTH = 10;

/** Track RF43: entities that are no body (drops, orbs, projectiles): they never stand on farmland. */
const NO_BODIES = new Set(['minecraft:item', 'minecraft:xp_orb', 'minecraft:arrow', 'minecraft:thrown_trident', 'minecraft:fireworks_rocket', 'minecraft:snowball', 'minecraft:egg', 'minecraft:ender_pearl', 'minecraft:fishing_hook', 'minecraft:splash_potion', 'minecraft:lightning_bolt']);

/** Track RF43: the bodies in view but the bot's own, at their feet (a player's position is its eye: 1.62 over the feet). */
export function bodiesOf(all: Iterable<{ runtimeId: bigint; type: string; pos: { x: number; y: number; z: number } }>, self: bigint | undefined): { type: string; pos: { x: number; y: number; z: number } }[] {
  const out: { type: string; pos: { x: number; y: number; z: number } }[] = [];
  for (const e of all) {
    if (e.runtimeId === self || NO_BODIES.has(e.type)) continue;
    out.push({ type: e.type, pos: e.type === 'minecraft:player' ? { x: e.pos.x, y: e.pos.y - 1.62, z: e.pos.z } : e.pos });
  }
  return out;
}

/** MineTask with its ore memory. `tunnelLen` (mineTunnelLen) is read for every target (default 32). */
export function createMiner(p: FarmParts, settings: { tunnelLen?: () => number } = {}): { mine: MineTask; memory: OreMemory } {
  const { skills, world, loop } = p;
  const memory = new OreMemory(world);
  const feetFloor = (): Vec3[] => {
    const s = loop.state.pos;
    return [{ x: Math.floor(s.x), y: Math.floor(s.y + 1e-6) - 1, z: Math.floor(s.z) }];
  };
  const mine = new MineTask({
    skills,
    memory,
    plan: (goal, opts) => skills.nav.plan(goal, undefined, opts),
    breakRule: (q) => breakBlocker(skills.nav.grid, q.x, q.y, q.z, skills.nav.breakRules(), feetFloor()),
    stand: (x, y, z) => skills.nav.grid.stand(x, y, z),
    blockAt: (q) => world.blockAt(q),
    inventory: world.inventory,
    position: () => (loop.state.ready ? loop.state.pos : undefined),
    health: () => world.self.health,
    ready: readyOf(p),
    waitTicks: (n) => loop.waitTicks(n),
    ...(settings.tunnelLen ? { tunnelLen: settings.tunnelLen } : {}),
    ...(p.log ? { log: p.log } : {}),
  });
  return { mine, memory };
}

export { FarmTask, workInReach, routeTramples, floorOf, eyeAt } from './farmer.ts';
export type { FarmOptions, FarmState, FarmStats, FarmDeps, FarmKeepRules } from './farmer.ts';
export { ItemClicker } from './click.ts';
export { CROPS, scanField, fieldCell, growthOf, isMature, cropForSeed } from './crops.ts';
export { MineTask, resolveTargets } from '../mine/miner.ts';
export { OreMemory, isExposed, lineOfSight } from '../mine/seen.ts';
