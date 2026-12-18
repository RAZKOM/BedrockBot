// Goals as pathfinder predicates and heuristics. See
// docs/dev/pathfinding.md "Goals".
//
//   block       stand in the cell                       near     feet within r of a point
//   xz          any cell of the column                  any      the first of several goals (OR)
//   getToBlock  stand next to a block, in reach, a visible face if it has one (dig, chest, door)
//   yLevel      any cell with the feet at that y        runAway  at least r away from point(s)
//   surface     sky above the head and not in a pit (`!top`)
//   twoBlocks   feet in cell p or the cell below it (the shape of Baritone GoalTwoBlocks; done test ported in baritone/goals.ts)
//   threeBlocks twoBlocks plus the cell two below p (the shape of Baritone MineProcess.GoalThreeBlocks; baritone/goals.ts)
//
// `Goal` stays the three basic goals block, near and xz (callers that switch over it stay exhaustive);
// `NavGoal` is everything `Navigator.goto` accepts.
import type { Vec3 } from '../../world/types.ts';
import { checkReach, EYE_HEIGHT } from '../dig/look.ts';
import { PHYSICS } from '../input/physics.ts';
import type { TerrainClass } from '../terrain/classify.ts';
import type { PathCosts } from './costs.ts';
import { inThreeBlocks, inTwoBlocks } from './baritone/goals.ts'; // Baritone's column goals (LGPL-3.0)

/**
 * `near`: the feet within `r` of `p`. Track RF28 `above`: and at most this far over `p.y` (a pickup: the server's box
 * reaches 0.5 under the feet, so an item in a hole a block down is not touched from its edge though it is within `r`).
 */
export type Goal = { type: 'block'; p: Vec3 } | { type: 'near'; p: Vec3; r: number; above?: number } | { type: 'xz'; x: number; z: number };

/** Composite OR: done at the first member that is done; heuristic = min over the members. */
export interface AnyGoal {
  type: 'any';
  goals: readonly NavGoal[];
}

/**
 * Stand in a cell next to block `p` (Baritone's GoalGetToBlock plus the diagonals: one of the 8
 * columns around it with the block at the feet, at the head or one level under the feet, on top of it, or 2
 * below it) with the block within `reach` (eye to the closest point, plus the server's corner limit:
 * docs/digging.md) and, when the block has an exposed face at all, an exposed face turned to the eye (from a
 * diagonal the eye sees two side faces, which walls or glass may cover).
 */
export interface GetToBlockGoal {
  type: 'getToBlock';
  p: Vec3;
  /** Default 4.5. */
  reach?: number;
  /** Require a visible face when the block has one. Default true. */
  face?: boolean;
  /** a side cell's feet may be up to this many blocks below p (a chest on a shelf or a pillar above the head; reach still decides). Default 1: p at the feet or the head. */
  low?: number;
  /**
   * a side cell's feet may be this many blocks above p: 1 (the default), the block one level under the feet beside
   * them too (water sunk in a floor, a chest set into it: the bot stands on the floor next to it and clicks its top);
   * 0, the block at the feet or the head only (an item's pickup box does not reach a level down).
   */
  high?: 0 | 1;
}

/** Any cell with the feet cell at `y`, nearest first. */
export interface YLevelGoal {
  type: 'yLevel';
  y: number;
}

export type Threat = Vec3 | readonly Vec3[];

/**
 * At least `r` blocks (horizontally, from the cell centre) from every threat. `from` may be a
 * function (an entity's current position): it is read again for every plan, and a goto that
 * arrives while the threat has followed plans on.
 */
export interface RunAwayGoal {
  type: 'runAway';
  from: Threat | (() => Threat | undefined);
  r: number;
  /** `healHome`: the goal's cells also lie within `r` (level) of this point (home: the flight keeps near it). */
  tether?: { x: number; z: number; r: number };
  /** Track RF16: the goal's feet cells hold no liquid (a flight on foot ends on land, not in a lake). */
  dry?: boolean;
}

/** Sky above the head, and the feet no more than a step (0.5625) below the local ground (the 25th percentile of the 7 x 7 column tops around): out of caves and pits. */
export interface SurfaceGoal {
  type: 'surface';
}

/**
 * Baritone GoalTwoBlocks, api/pathing/goals/GoalTwoBlocks.java: the feet cell is p (the block
 * there dug, the body in its cell) or the cell below p (p at head height). The mine process' goal for an
 * ore the body must get its feet or head into.
 */
export interface TwoBlocksGoal {
  type: 'twoBlocks';
  p: Vec3;
}

/**
 * Baritone MineProcess.GoalThreeBlocks, process/MineProcess.java: the feet cell is p, the cell
 * below it, or the cell two below it (p right above the head: mined looking up, the "vertical shaft" case).
 */
export interface ThreeBlocksGoal {
  type: 'threeBlocks';
  p: Vec3;
}

export type NavGoal = Goal | AnyGoal | GetToBlockGoal | YLevelGoal | RunAwayGoal | SurfaceGoal | TwoBlocksGoal | ThreeBlocksGoal; // twoBlocks, threeBlocks

const SQRT2 = Math.SQRT2;
export const DEFAULT_GET_TO_REACH = 4.5;
/** Feet within a step (0.5625: slabs, carpets) below the local ground count as on the surface. */
const SURFACE_SLACK = PHYSICS.stepHeight;
const SURFACE_RADIUS = 3;

/** Octile distance between columns: the cheapest horizontal walk cost (straight 1, diagonal sqrt 2). */
export function octile(dx: number, dz: number): number {
  const ax = Math.abs(dx);
  const az = Math.abs(dz);
  return ax > az ? ax + (SQRT2 - 1) * az : az + (SQRT2 - 1) * ax;
}

/**
 * Per-level weights of the heuristic's far vertical part, in blocks of walking (the search multiplies by
 * costs.walk): what one level down / up costs on top of the walk (`levelWeights`). Unit weights without costs.
 */
export interface LevelWeights {
  down: number;
  up: number;
}

export const UNIT_LEVELS: Readonly<LevelWeights> = Object.freeze({ down: 1, up: 1 });

/**
 * Levels of height difference the heuristic keeps admissible (`columnH`): a goal this close in height is
 * planned optimally (the staircase over the 3-block drop, the stairs over a pillar); beyond it the levels
 * are priced.
 */
export const FREE_LEVELS = 4;

/**
 * The weights of a search with these costs, the way Baritone's GoalYLevel prices a level (FALL_N_BLOCKS_COST
 * down, JUMP_ONE_BLOCK_COST up): down, a 1-block drop's fall and landing plus the underground penalty (a
 * staircase into the ground, walked or dug, pays it at every step); up, a jump's ticks beyond its walk.
 */
export function levelWeights(c: Pick<PathCosts, 'walk' | 'jump' | 'fall' | 'landing' | 'underground'>): LevelWeights {
  return { down: ((c.fall[1] ?? 0) + c.landing + c.underground) / c.walk, up: Math.max(0, c.jump - c.walk) / c.walk };
}

/** Levels from feet cell `y` to the feet range [lo, hi]: > 0 down, < 0 up, 0 inside. */
export function levelsOff(y: number, lo: number, hi: number): number {
  return y > hi ? y - hi : y < lo ? y - lo : 0;
}

/**
 * The heuristic (blocks) of a goal at a known height, `dy` levels off (levelsOff): the larger of octile and
 * the levels (admissible: no move costs less than `walk` per level it rises or falls: a 3-block drop walk
 * + 9 + 2, a ladder 5, a jump 9, a stairs block one level per block walked) plus, beyond FREE_LEVELS, the
 * weighted levels (Baritone GoalBlock.calculate adds GoalYLevel to GoalXZ the same way). Without the levels
 * a body straight above or below the goal scores 0, every node around it scores worse, and a partial search
 * never leaves the start (Realm 2026-10-31: coal 13 blocks under the bot, `no partial end 5+ blocks from
 * the start` for 15 minutes); priced too weakly, a goal deep under the start is approached along the
 * surface to the column over it and never down the staircase (`!goto mine`, 119 levels down). The priced
 * part is not admissible (an open stairs-block staircase costs less per level), as Baritone's is not.
 */
export function columnH(dx: number, dz: number, dy: number, w: Readonly<LevelWeights> = UNIT_LEVELS): number {
  const levels = Math.abs(dy);
  const far = levels > FREE_LEVELS ? (levels - FREE_LEVELS) * (dy > 0 ? w.down : w.up) : 0;
  return Math.max(octile(dx, dz), levels) + far;
}

/** What goals read from the grid (NavGrid has both). */
export interface GoalGrid {
  cls(x: number, y: number, z: number): TerrainClass | undefined;
  skyTop(x: number, z: number): number | undefined;
}

export interface GoalTest {
  /** The node (feet cell x, y, z with feet height) satisfies the goal. */
  done(x: number, y: number, z: number, feet: number): boolean;
  /** Admissible estimate of the remaining cost (blocks; the search multiplies by costs.walk). */
  h(x: number, y: number, z: number): number;
  /** `any`: index of the first member done at this node (-1 when none). */
  member?(x: number, y: number, z: number, feet: number): number;
}

const cell = (p: Vec3) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) });

/** Threat positions of a runAway goal now (a function is called). */
export function threatsOf(goal: RunAwayGoal): Vec3[] {
  const t = typeof goal.from === 'function' ? goal.from() : goal.from;
  if (!t) return [];
  return Array.isArray(t) ? [...(t as readonly Vec3[])] : [t as Vec3];
}

export function goalTest(goal: NavGoal, grid?: GoalGrid, levels: Readonly<LevelWeights> = UNIT_LEVELS): GoalTest {
  switch (goal.type) {
    case 'block': {
      const gx = Math.floor(goal.p.x);
      const gy = Math.floor(goal.p.y);
      const gz = Math.floor(goal.p.z);
      return {
        done: (x, y, z) => x === gx && y === gy && z === gz,
        h: (x, y, z) => columnH(gx - x, gz - z, levelsOff(y, gy, gy), levels),
      };
    }
    case 'xz': {
      const gx = Math.floor(goal.x);
      const gz = Math.floor(goal.z);
      return {
        done: (x, _y, z) => x === gx && z === gz,
        h: (x, _y, z) => octile(gx - x, gz - z),
      };
    }
    case 'near': {
      const { p, r } = goal;
      const top = goal.above === undefined ? Infinity : p.y + goal.above;
      return {
        done: (x, _y, z, feet) => feet <= top && Math.hypot(x + 0.5 - p.x, feet - p.y, z + 0.5 - p.z) <= r,
        h: (x, _y, z) => Math.max(0, octile(p.x - (x + 0.5), p.z - (z + 0.5)) - r),
      };
    }
    case 'any': {
      const members = goal.goals.map((g) => goalTest(g, grid, levels));
      const member = (x: number, y: number, z: number, feet: number): number => members.findIndex((m) => m.done(x, y, z, feet));
      return {
        done: (x, y, z, feet) => member(x, y, z, feet) >= 0,
        h: (x, y, z) => {
          let best = Infinity;
          for (const m of members) best = Math.min(best, m.h(x, y, z));
          return best === Infinity ? 0 : best;
        },
        member,
      };
    }
    case 'getToBlock':
      return getToBlockTest(goal, grid, levels);
    case 'yLevel': {
      const gy = Math.floor(goal.y);
      return {
        done: (_x, y) => y === gy,
        h: (_x, y) => Math.abs(gy - y),
      };
    }
    case 'runAway': {
      const threats = threatsOf(goal);
      const r = goal.r;
      const minDist = (x: number, z: number): number => {
        let d = Infinity;
        for (const t of threats) d = Math.min(d, Math.hypot(x + 0.5 - t.x, z + 0.5 - t.z));
        return d;
      };
      const tt = goal.tether;
      // (Track RF16: `dry`, no feet cell in water or lava)
      const wet = (x: number, y: number, z: number): boolean => goal.dry === true && grid?.cls(x, y, z)?.liquid !== undefined;
      if (tt) {
        // away from the threats and within the tether of home
        const over = (x: number, z: number): number => Math.max(0, Math.hypot(x + 0.5 - tt.x, z + 0.5 - tt.z) - tt.r);
        return {
          done: (x, y, z) => minDist(x, z) >= r && over(x, z) === 0 && !wet(x, y, z),
          h: (x, _y, z) => Math.max(0, r - minDist(x, z)) + over(x, z),
        };
      }
      return {
        done: (x, y, z) => minDist(x, z) >= r && !wet(x, y, z),
        h: (x, _y, z) => Math.max(0, r - minDist(x, z)),
      };
    }
    case 'surface':
      return surfaceTest(grid);
    // Baritone's column goals (the done tests are ported: nav/baritone/goals.ts). The y part of their
    // heuristic (GoalTwoBlocks: GoalBlock.calculate) as `columnH`'s levels to the feet range.
    case 'twoBlocks': {
      const g = cell(goal.p);
      return {
        done: (x, y, z) => inTwoBlocks(g.x, g.y, g.z, x, y, z),
        h: (x, y, z) => columnH(g.x - x, g.z - z, levelsOff(y, g.y - 1, g.y), levels),
      };
    }
    case 'threeBlocks': {
      const g = cell(goal.p);
      return {
        done: (x, y, z) => inThreeBlocks(g.x, g.y, g.z, x, y, z),
        h: (x, y, z) => columnH(g.x - x, g.z - z, levelsOff(y, g.y - 2, g.y), levels),
      };
    }
  }
}

function getToBlockTest(goal: GetToBlockGoal, grid: GoalGrid | undefined, levels: Readonly<LevelWeights>): GoalTest {
  const t = cell(goal.p);
  const reach = goal.reach ?? DEFAULT_GET_TO_REACH;
  const low = Math.max(1, goal.low ?? 1);
  const high = goal.high ?? 1;
  /** The face across which (dx, dy, dz) points is exposed: the neighbour is not a full cube. undefined = not loaded. */
  const open = (dx: number, dy: number, dz: number): boolean | undefined => {
    const c = grid?.cls(t.x + dx, t.y + dy, t.z + dz);
    if (!c) return undefined;
    return !c.fullCube;
  };
  let needFace: boolean | undefined;
  const wantFace = (): boolean => {
    if (needFace === undefined) {
      if (goal.face === false || !grid) needFace = false;
      else needFace = [open(1, 0, 0), open(-1, 0, 0), open(0, 1, 0), open(0, -1, 0), open(0, 0, 1), open(0, 0, -1)].some((v) => v === true);
    }
    return needFace;
  };
  return {
    done: (x, y, z, feet) => {
      const dx = x - t.x;
      const dz = z - t.z;
      const dy = y - t.y;
      if (Math.abs(dx) > 1 || Math.abs(dz) > 1) return false;
      if (dx === 0 && dz === 0) {
        if (dy !== 1 && dy !== -2) return false; // on top of it, or under it with the block above the head
      } else if (dy > high || dy < -low) {
        return false; // a side cell: the block at the feet, at the head, or one level under the feet
      }
      const eye = { x: x + 0.5, y: feet + EYE_HEIGHT, z: z + 0.5 };
      if (!checkReach(eye, t, reach).ok) return false;
      if (!wantFace()) return true;
      // an exposed face turned to the eye
      if (eye.x < t.x && open(-1, 0, 0)) return true;
      if (eye.x > t.x + 1 && open(1, 0, 0)) return true;
      if (eye.y < t.y && open(0, -1, 0)) return true;
      if (eye.y > t.y + 1 && open(0, 1, 0)) return true;
      if (eye.z < t.z && open(0, 0, -1)) return true;
      if (eye.z > t.z + 1 && open(0, 0, 1)) return true;
      return false;
    },
    // the feet levels done accepts: t.y - low (a side cell) or t.y - 2 (under it) .. t.y + 1 (on top of it, a side cell over it)
    h: (x, y, z) => columnH(Math.max(0, octile(t.x - x, t.z - z) - SQRT2), 0, levelsOff(y, t.y - Math.max(low, 2), t.y + 1), levels),
  };
}

/**
 * The local ground of column (x, z): feet height on top of the 25th percentile of the roof tops
 * (NavGrid.skyTop) in the 7 x 7 columns around. A 1 x 1 to 3 x 3 pit, a ravine floor or a cave are
 * below it; standing next to a cliff or a tree is not. undefined when fewer than 5 columns are known.
 */
export function localGround(grid: Pick<GoalGrid, 'skyTop'>, x: number, z: number, radius = SURFACE_RADIUS): number | undefined {
  const tops: number[] = [];
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dz = -radius; dz <= radius; dz++) {
      const top = grid.skyTop(x + dx, z + dz);
      if (top === undefined || top < -100_000) continue;
      tops.push(top);
    }
  }
  if (tops.length < 5) return undefined;
  tops.sort((a, b) => a - b);
  return tops[Math.floor(tops.length * 0.25)]! + 1;
}

function surfaceTest(grid: GoalGrid | undefined): GoalTest {
  const memo = new Map<number, number | null>();
  const ground = (x: number, z: number): number | undefined => {
    if (!grid) return undefined;
    const k = (x + 1048576) * 2097152 + (z + 1048576);
    let v = memo.get(k);
    if (v === undefined) {
      v = localGround(grid, x, z) ?? null;
      memo.set(k, v);
    }
    return v ?? undefined;
  };
  return {
    done: (x, _y, z, feet) => {
      if (!grid) return false;
      const top = grid.skyTop(x, z);
      if (top === undefined || top > Math.floor(feet + PHYSICS.height - 1e-6)) return false; // unknown, or a roof above the head
      const g = ground(x, z);
      return g === undefined || feet >= g - SURFACE_SLACK - 1e-6;
    },
    h: (x, y, z) => {
      const g = ground(x, z);
      return g === undefined ? 0 : Math.max(0, g - SURFACE_SLACK - y);
    },
  };
}
