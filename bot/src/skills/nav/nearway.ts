// decision 0127, docs/dev/pathfinding.md "A near walk has a bound": how long a way a walk to something near is
// worth. A pickup or a stand cell by a tree that no short way reaches is not worth a search of the whole loaded world:
// the benchmark's wood runs spent 6 of every 10 seconds in such searches (135 000 to 200 000 nodes each, repeated while
// the navigator waited for far chunks), until each walk's timeout. Bounded (GotoOptions.maxWay), the search answers in a
// few ticks and the caller goes on (the next drop, a pillar, the next tree).
//
// The same holds for a walk to a block the caller found near the body (a chest, a crafting table, an anvil, an
// enchanting table, a villager: `nearBlockBound`), with its failure in a player's words (`nearWalk`).
import type { Vec3 } from '../../world/types.ts';
import { plural } from '../../chat/style.ts';

/** The bound: at least `min` blocks of flat walking, else `factor` x the distance + `plus`. */
export const NEAR_WAY = Object.freeze({ min: 24, factor: 3, plus: 16 });

/** The `maxWay` (blocks of flat walking) for a walk from `from` to something at `to`. */
export function nearWay(from: Vec3, to: Vec3): number {
  const d = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
  return Math.max(NEAR_WAY.min, Math.ceil(NEAR_WAY.factor * d + NEAR_WAY.plus));
}

/** Track RF15 (F2): the columns a build stands on (x minX..maxX, z minZ..maxZ), which a near walk may go round. */
export interface NearFoot {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** Does the straight line from `a` to `b` (x, z) meet the columns of `f` (an end in them, or across them)? */
export function lineMeetsFoot(a: { x: number; z: number }, b: { x: number; z: number }, f: NearFoot): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  for (const [p, q] of [
    [-dx, a.x - f.minX],
    [dx, f.maxX + 1 - a.x],
    [-dz, a.z - f.minZ],
    [dz, f.maxZ + 1 - a.z],
  ] as const) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 > t1) return false;
  }
  return true;
}

/**
 * Track RF15 (F2): `nearWay` for a walk to something near with a build's footprint `foot` in the way: plus the way round
 * it (its width and its depth: round to a door on its far side and back in) when the straight line meets the footprint
 * (an end in it, or across it). RC15: the builder's short walk from outside a house of 11 x 11 to the ladder foot
 * inside, 2.2 blocks off through its wall, had the bound 24 and the way in by the door on the far side was 31 to 34
 * blocks: its plan ended `none` (370 to 409 nodes, exhaustive within the bound) and the walk of any length found the
 * way 0.1 s later.
 */
export function nearWayRound(from: Vec3, to: Vec3, foot: NearFoot | undefined): number {
  const way = nearWay(from, to);
  return foot && lineMeetsFoot(from, to, foot) ? way + (foot.maxX - foot.minX + 1) + (foot.maxZ - foot.minZ + 1) : way;
}

/**
 * A block within this many blocks (straight line) is near: the walk to it is bounded by `nearWay`. Farther (a table by
 * a waypoint across the map) the walk keeps no bound: the coarse layer takes walks from 96 blocks.
 */
export const NEAR_BLOCK_MAX = 48;

/**
 * GotoOptions for a walk to a block the caller found near the body (a chest, a table, an anvil, a villager):
 * `{ maxWay: nearWay(from, to) }` within NEAR_BLOCK_MAX, else none. A block a short way does not reach is answered
 * `unreachable` within a few ticks instead of after a search of the whole loaded world (seconds, a minute at worst).
 */
export function nearBlockBound(from: Vec3 | undefined, to: Vec3): { maxWay?: number } {
  if (!from) return {};
  const centre = { x: Math.floor(to.x) + 0.5, y: Math.floor(to.y) + 0.5, z: Math.floor(to.z) + 0.5 };
  if (Math.hypot(centre.x - from.x, centre.y - from.y, centre.z - from.z) > NEAR_BLOCK_MAX) return {};
  return { maxWay: nearWay(from, centre) };
}

/** A near walk's end for a job: arrived, or why not in a player's words. */
export type NearWalk = { ok: true } | { ok: false; why: string };

/**
 * A walk's result (SkillResult-like) as a NearWalk. `maxWay` is the bound the walk had (nearBlockBound): an
 * `unreachable` with it says no way that short reaches the block, and what the player can do.
 */
export function nearWalk(r: { ok: boolean; reason?: string; note?: string }, maxWay?: number): NearWalk {
  return r.ok ? { ok: true } : { ok: false, why: nearWalkWhy(r, maxWay) };
}

/** Why a walk failed, in a player's words (nearWalk). */
export function nearWalkWhy(r: { reason?: string; note?: string }, maxWay?: number): string {
  switch (r.reason) {
    case 'unreachable':
      return maxWay !== undefined ? `no way of ${plural(maxWay, 'block')} or less gets there: clear a way to it, or bring me closer` : 'no way there was found: clear a way to it, or bring me closer';
    case 'stopped short':
      return r.note ? `I stopped short of it (${r.note})` : 'I stopped short of it';
    case 'timeout':
      return 'the walk there took too long';
    case 'interrupted':
      return 'interrupted';
    default:
      return r.reason ? r.reason.replace(/_/g, ' ') : 'the walk failed';
  }
}
