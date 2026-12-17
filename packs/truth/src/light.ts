// Light commands (Track LT1, docs/light.md "Measured on BDS"): the server's own light levels and where mobs spawn,
// for the light model's measurements and the `!light` e2e. Stable @minecraft/server 2.10.0 only. Registered by
// main.ts through `lightHandlers(deps)`.
//
//   light x1 y1 z1 x2 y2 z2
//       Dimension.getLightLevel and Dimension.getSkyLightLevel of every cell of a box (at most 4096), in the
//       canonical order (y outermost, then z, then x innermost)
//       -> {from, to, size, order: 'yzx', light: number[], sky: number[], timeOfDay}
//   spawnlog start [x1 y1 z1 x2 y2 z2] [monsters]
//       from now on every entity spawned with the cause `Spawned` (a natural spawn, not a summon or a breed) is
//       logged with its type, its feet, the light at its feet cell and under it, whether it is a monster, and the time
//       of day; with a box, only spawns whose feet cell is inside it; `monsters`: only the monster family (the
//       others counted). Clears the log -> {started, box}
//   spawnlog read [from=0] [n=150]
//       -> {spawns: [{typeId, monster, x, y, z, cell, light, sky, below, tick, timeOfDay}] (from `from`, at most n:
//          a reply is one chat line), count, others, since}
//   spawnlog stop -> {count, others} (logging ends; the log is kept for `read` until the next start)
import { EntityComponentTypes, EntityInitializationCause, system, world, type Dimension, type Entity, type EntityTypeFamilyComponent } from '@minecraft/server';
import { TruthError, blockPos, box, iterateBox, type Box, type Vec3 } from './protocol.js';

/** What main.ts lends to these handlers. */
export interface LightDeps {
  assertLoaded(dim: Dimension, b: Box): void;
  overworld(): Dimension;
}

type LightHandler = (args: string[]) => unknown;

/** Largest box `light` reads (answered in the same tick). */
export const MAX_LIGHT_BLOCKS = 4096;
/** The most spawns the log keeps (the oldest are dropped). */
const MAX_LOG = 2000;

interface SpawnRow {
  typeId: string;
  monster: boolean;
  x: number;
  y: number;
  z: number;
  cell: Vec3;
  light: number | null;
  sky: number | null;
  below: string | null;
  tick: number;
  timeOfDay: number;
}

let logging = false;
let logBox: Box | undefined;
let log: SpawnRow[] = [];
let since = 0;
let monstersOnly = false;
/** Spawns not logged (`monsters`: the other families). */
let others = 0;
/** Rows a read gives at most (a reply is one line of the server's chat). */
const READ_MAX = 150;

const inBox = (b: Box, c: Vec3): boolean => c.x >= b.min.x && c.x <= b.max.x && c.y >= b.min.y && c.y <= b.max.y && c.z >= b.min.z && c.z <= b.max.z;

function lightAt(dim: Dimension, c: Vec3): { light: number | null; sky: number | null } {
  try {
    return { light: dim.getLightLevel(c), sky: dim.getSkyLightLevel(c) };
  } catch {
    return { light: null, sky: null };
  }
}

function isMonster(e: Entity): boolean {
  try {
    const f = e.getComponent(EntityComponentTypes.TypeFamily) as EntityTypeFamilyComponent | undefined;
    return !!f?.hasTypeFamily('monster');
  } catch {
    return false;
  }
}

world.afterEvents.entitySpawn.subscribe((ev) => {
  if (!logging) return;
  try {
    if (ev.cause !== EntityInitializationCause.Spawned) return;
    const e = ev.entity;
    if (!e.isValid || e.typeId === 'minecraft:player' || e.typeId === 'minecraft:item') return;
    const l = e.location;
    const cell = { x: Math.floor(l.x), y: Math.floor(l.y + 1e-3), z: Math.floor(l.z) };
    if (logBox && !inBox(logBox, cell)) return;
    const monster = isMonster(e);
    if (monstersOnly && !monster) {
      others++;
      return;
    }
    const dim = e.dimension;
    const lt = lightAt(dim, cell);
    let below: string | null = null;
    try {
      below = dim.getBlock({ x: cell.x, y: cell.y - 1, z: cell.z })?.typeId ?? null;
    } catch {
      below = null;
    }
    log.push({ typeId: e.typeId, monster, x: +l.x.toFixed(2), y: +l.y.toFixed(2), z: +l.z.toFixed(2), cell, ...lt, below, tick: system.currentTick, timeOfDay: world.getTimeOfDay() });
    if (log.length > MAX_LOG) log.splice(0, log.length - MAX_LOG);
  } catch {
    // never let logging break the game
  }
});

export function lightHandlers(deps: LightDeps): Record<string, LightHandler> {
  const { assertLoaded, overworld } = deps;
  return {
    light(args) {
      const b = box(blockPos(args, 0), blockPos(args, 3));
      const size = { x: b.max.x - b.min.x + 1, y: b.max.y - b.min.y + 1, z: b.max.z - b.min.z + 1 };
      const volume = size.x * size.y * size.z;
      if (volume > MAX_LIGHT_BLOCKS) throw new TruthError('volume_too_large', `box has ${volume} blocks, max ${MAX_LIGHT_BLOCKS}`, { volume, max: MAX_LIGHT_BLOCKS });
      const dim = overworld();
      assertLoaded(dim, b);
      const light: number[] = [];
      const sky: number[] = [];
      for (const c of iterateBox(b)) {
        light.push(dim.getLightLevel(c));
        sky.push(dim.getSkyLightLevel(c));
      }
      return { from: b.min, to: b.max, size, order: 'yzx', light, sky, timeOfDay: world.getTimeOfDay() };
    },

    spawnlog(args) {
      const op = args[0] ?? 'read';
      if (op === 'start') {
        const rest = args.slice(1).filter((a) => a !== 'monsters');
        monstersOnly = args.includes('monsters');
        logBox = rest.length >= 6 ? box(blockPos(rest, 0), blockPos(rest, 3)) : undefined;
        log = [];
        others = 0;
        since = system.currentTick;
        logging = true;
        return { started: since, box: logBox ?? null, monsters: monstersOnly };
      }
      if (op === 'read') {
        const from = Math.max(0, Number(args[1] ?? 0) | 0);
        const n = Math.max(1, Math.min(READ_MAX, Number(args[2] ?? READ_MAX) | 0));
        return { spawns: log.slice(from, from + n), count: log.length, others, since };
      }
      if (op === 'stop') {
        logging = false;
        return { count: log.length, others };
      }
      throw new TruthError('bad_args', 'usage: spawnlog start [x1 y1 z1 x2 y2 z2] [monsters] | read [from] [n] | stop');
    },
  };
}
