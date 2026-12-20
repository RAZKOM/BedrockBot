// docs/dev/pathfinding.md "Reachability"; decisions/0072-reachability.md: why a goto is unreachable.
// A `!goto` says "unreachable" only with its cause, one of four classes:
//
//   (a) world     the world closes the way: no walk, swim or dig gets there even with every owner's rule lifted
//   (b) rule      an owner's rule closes it, named: lifted alone (or with others, named too) the way opens
//   (c) unloaded  the goal is in unloaded world (the body walks towards it and plans again as it loads)
//   (d) budget    the search ran out of nodes or time before it could tell: a bug the bench (scripts/reach-bench.ts) hunts
//
// The navigator (nav/navigator.ts `explain`) runs the "why" searches when a goto with `explain` (the `!goto` command) is
// about to give up: one with every rule lifted first (none found: the world; cut by its budget: the budget); then the
// rules its path needed (`rulesOnPath`): one rule alone is the answer; several are tried alone each, the first that
// opens the way is named, none alone: all of them, joined. The searches only explain: no plan they find is walked.
//
// The rules (the bench oracle's names, nav/bench/oracle.ts RuleName):
//   protected_area  nothing is dug inside the base sphere (home, `protectRadius`)
//   built           a player's built block is never broken; the dig way digs natural terrain only
//   liquid          nothing with water or lava beside it is dug
//   gravity         nothing under a gravity block or beside an unsupported one is dug
//   falls           no fall leaves less than `fallMargin` HP (none that hurts while a hostile is near, burning, the
//                   health unknown; a goto whose only way is such a fall holds for it to pass, navigator.ts startHold)
//   dig_budget      at most DIG_WAY_MAX_BLOCKS blocks a goto, none slower than DIG_WAY_MAX_TICKS
//   place           a goto never places a block (no pillar, no bridge)
import { fallDamage } from '../fall/damage.ts';
import { isNaturalTerrain } from '../place/scaffold.ts';
import { isBuiltBlock } from '../terrain/classify.ts';
import type { PathNode, PathOptions, PathRelax } from './astar.ts';
import { DIG_OUT_MAX_BLOCKS, DIG_WAY_MAX_BLOCKS, DIG_WAY_MAX_TICKS } from './digway.ts';
import { avoidBreaking, isUnbreakable, type BreakRuleOptions } from './baritone/helper.ts';
import type { NavGoal } from './goals.ts';
import { cellKey, type NavGrid } from './grid.ts';
import { DOOR_OPENERS, findOpener } from './redstone.ts';

export type ReachRule = 'protected_area' | 'built' | 'liquid' | 'gravity' | 'falls' | 'dig_budget' | 'place';
export const REACH_RULES: readonly ReachRule[] = ['protected_area', 'built', 'liquid', 'gravity', 'falls', 'dig_budget', 'place'];
export type ReachClass = 'world' | 'rule' | 'unloaded' | 'budget' | 'door';

export interface ReachCause {
  cls: ReachClass;
  /** (b): the rules named (one, or several that only open the way together). */
  rules: ReachRule[];
  /** Track DR2 ('door'): the closed iron door the way needs and that opens from the far side only (ironDoorPocket). */
  door?: IronDoorBar;
  /** with `falls` named: the worst fall of the open way and why the owner's policy refuses it (`fallOnPath`). */
  fall?: RefusedFall;
}

/** the fall a `falls` cause names: its height, the damage it would do, the policy's budget and the reason it is closed. */
export interface RefusedFall {
  blocks: number;
  /** Damage in HP (after the armour's factor). */
  damage: number;
  /** The HP the policy may give to a fall (0 when blocked). */
  budget: number;
  /** FallPolicy.blocked: why no fall that hurts is taken now (a hostile near ...). */
  blocked?: string;
  /** within the budget, but the step-off check refused its landing lately (FallPolicy.refused: back within 200 ticks). */
  lately?: boolean;
  /** the fall's landing cell (grid.ts cellKey). */
  cell?: number;
}

/** The heuristic's weight in a "why" search (weighted A*: is there a way at all, found fast, not the best one). */
export const EXPLAIN_WEIGHT = 8;
/** Blocks a "why" search may dig with `dig_budget` lifted (no limit in practice). */
export const RELAXED_DIG_BLOCKS = 4096;
/** Throwaway blocks a "why" search pretends to carry with `place` lifted. */
export const RELAXED_THROWAWAY = 64;

/** What the relaxed options need from the body. */
export interface RelaxContext {
  /** Health + absorption now (undefined: 20). `falls` lifted: a fall may cost all but 1 HP. */
  hp?: number;
  /** Blocks the goto's dig way dug so far. */
  dug: number;
}

/**
 * The owner's options with `rules` lifted. `base` is the last level's options (the dig way and the falls that hurt
 * as the levels allow); every "why" search digs (the dig way's budget unless `dig_budget` is lifted).
 */
export function relaxOptions(base: PathOptions, rules: readonly ReachRule[], ctx: RelaxContext): PathOptions {
  // (whether a way exists, not how good it is: digs and placed blocks cost their time only, the heuristic weighted)
  const o: PathOptions = { ...base, allowBreak: true, digWay: { left: Math.max(0, base.digWay?.left ?? (base.allowBreak ? RELAXED_DIG_BLOCKS : 0)) }, costs: { ...base.costs, dig: 0 } };
  const relax: PathRelax = { ...base.relax, weight: EXPLAIN_WEIGHT };
  for (const r of rules) {
    switch (r) {
      case 'protected_area':
        delete o.protectedArea;
        break;
      case 'built':
        relax.built = true;
        break;
      case 'liquid':
        relax.liquid = true;
        break;
      case 'gravity':
        relax.gravity = true;
        break;
      case 'falls':
        if (o.falls) {
          // (and the landings the step-off check refused lately: they come back within 200 ticks)
          const { blocked: _b, afterBlock: _a, hostileCap: _h, refused: _r, ...p } = o.falls;
          o.falls = { ...p, hpBudget: Math.max(p.hpBudget, (ctx.hp ?? 20) - 1) };
        }
        break;
      case 'dig_budget':
        o.digWay = { left: RELAXED_DIG_BLOCKS };
        relax.slow = true;
        break;
      case 'place':
        o.allowPlace = true;
        o.throwaway = Math.max(o.throwaway ?? 0, RELAXED_THROWAWAY);
        break;
    }
  }
  o.relax = relax;
  return o;
}

const SIDES: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];
const NEIGHBOURS: readonly (readonly [number, number, number])[] = [...SIDES.map(([dx, dz]) => [dx, 0, dz] as const), [0, 1, 0], [0, -1, 0]];

/**
 * The owner's rules a path found with every rule lifted breaks, read off the path against `owner` (the options the
 * goto planned with): its placed blocks (place), its falls that cost more than the owner's budget (falls), the cells
 * it digs (built, protected_area, liquid, gravity, a slow block or more than the dig way's budget: dig_budget).
 */
export function rulesOnPath(grid: NavGrid, path: readonly PathNode[], owner: PathOptions): ReachRule[] {
  const used = new Set<ReachRule>();
  const budget = owner.falls?.blocked ? 0 : (owner.falls?.hpBudget ?? 0);
  // a goto with allowBreak digs without the dig way's count or its slow-block limit (the planner's break
  // rules only); the dig way's budget is the dig_budget rule of a goto without it
  const free = owner.allowBreak === true && !owner.digWay;
  const left = free ? Infinity : (owner.digWay?.left ?? DIG_WAY_MAX_BLOCKS);
  const ticks = free ? undefined : owner.breakTicks;
  const area = owner.protectedArea;
  let dug = 0;
  let placed = 0;
  for (let i = 1; i < path.length; i++) {
    const n = path[i]!;
    const prev = path[i - 1]!;
    if (n.act?.place || n.move === 'pillar') placed++;
    const fall = prev.feet - n.feet;
    if (fall > 3 + 1e-6 && grid.cls(n.x, n.y, n.z)?.liquid !== 'water') {
      const floor = grid.cls(n.x, Math.floor(n.feet - 1e-6), n.z);
      const dmg = fallDamage(fall, floor?.name, owner.falls?.factor ?? 1);
      if (dmg > budget + 1e-9 || (dmg > 0 && refusedLately(owner, n))) used.add('falls'); // or its landing refused lately
    }
    for (const d of n.act?.dig ?? []) {
      const c = grid.cls(d.x, d.y, d.z);
      if (!c || (c.boxes.length === 0 && !c.liquid)) continue;
      dug++;
      const slow = ticks !== undefined && ticks(c) > DIG_WAY_MAX_TICKS;
      if (c.protect && isBuiltBlock(c.name)) used.add('built');
      else if (!isNaturalTerrain(c.name)) used.add(slow ? 'dig_budget' : 'built'); // obsidian: natural to the eye, slow to the dig way
      else if (slow) used.add('dig_budget');
      if (area && Math.hypot(d.x + 0.5 - area.x, d.y + 0.5 - area.y, d.z + 0.5 - area.z) <= area.r) used.add('protected_area');
      for (const [dx, dy, dz] of NEIGHBOURS) if (grid.cls(d.x + dx, d.y + dy, d.z + dz)?.liquid) used.add('liquid');
      if (gravityRefuses(grid, d.x, d.y, d.z)) used.add('gravity');
    }
  }
  if (dug > left) used.add('dig_budget');
  // a goto that places blocks places up to the throwaway blocks it carries
  if (placed > 0 && (!owner.allowPlace || placed > (owner.throwaway ?? 0))) used.add('place');
  return REACH_RULES.filter((r) => used.has(r));
}

/** the worst fall of `path` that the owner's fall policy refuses (more damage than its budget), or undefined. */
export function fallOnPath(grid: NavGrid, path: readonly PathNode[], owner: PathOptions): RefusedFall | undefined {
  const budget = owner.falls?.blocked ? 0 : Math.max(0, owner.falls?.hpBudget ?? 0);
  let worst: RefusedFall | undefined;
  for (let i = 1; i < path.length; i++) {
    const n = path[i]!;
    const fall = path[i - 1]!.feet - n.feet;
    if (fall <= 3 + 1e-6 || grid.cls(n.x, n.y, n.z)?.liquid === 'water') continue;
    const floor = grid.cls(n.x, Math.floor(n.feet - 1e-6), n.z);
    const dmg = fallDamage(fall, floor?.name, owner.falls?.factor ?? 1);
    const over = dmg > budget + 1e-9;
    const lately = !over && dmg > 0 && refusedLately(owner, n);
    if ((over || lately) && (!worst || dmg > worst.damage)) worst = { blocks: Math.round(fall * 10) / 10, damage: Math.round(dmg * 10) / 10, budget, ...(owner.falls?.blocked ? { blocked: owner.falls.blocked } : {}), ...(lately ? { lately } : {}), cell: cellKey(n.x, n.y, n.z) };
  }
  return worst;
}

/** the landing of path node `n` is one the step-off check refused lately (FallPolicy.refused). */
function refusedLately(owner: PathOptions, n: PathNode): boolean {
  return owner.falls?.refused?.includes(cellKey(n.x, n.y, n.z)) === true;
}

/** a refused fall in words (`a 9-block fall (6 HP) over the fall budget of 2 HP`, `..., no fall that hurts now: <reason>`). */
export function fallWords(f: RefusedFall): string {
  const what = `a ${f.blocks}-block fall (${f.damage} HP)`;
  if (f.blocked) return `${what}, no fall that hurts now: ${f.blocked}`;
  if (f.lately) return `${what}, its landing refused at the step-off lately`;
  return f.budget > 0 ? `${what} over the fall budget of ${f.budget} HP` : `${what}, no fall that hurts allowed (fallMargin / health)`;
}

function gravityRefuses(grid: NavGrid, x: number, y: number, z: number): boolean {
  if (grid.cls(x, y + 1, z)?.gravity) return true;
  for (const [dx, dz] of SIDES) {
    if (!grid.cls(x + dx, y, z + dz)?.gravity) continue;
    const under = grid.cls(x + dx, y - 1, z + dz);
    if (under?.boxes.length === 0) return true;
  }
  return false;
}

/** Cells `goalSealed` floods at most before it says "not sealed". */
export const SEALED_MAX_CELLS = 20_000;

/**
 * (a) at a glance: the goal's cell lies in a pocket the world seals: a flood from it through every cell a body could
 * ever open (air, water, anything breakable) stops at unbreakable blocks (bedrock, barriers) and lava within
 * SEALED_MAX_CELLS cells, touches no unloaded cell and does not hold `start`. No search with any rule lifted gets in
 * (nor out: the pocket is closed both ways). False whenever it cannot tell.
 */
export function sealedPocket(grid: NavGrid, goal: { x: number; y: number; z: number }, start: { x: number; y: number; z: number }, maxCells = SEALED_MAX_CELLS): boolean {
  const minY = grid.source.minY ?? -64;
  const maxY = grid.source.maxY ?? 320;
  const seen = new Set<number>();
  const queue: number[] = [goal.x, goal.y, goal.z];
  seen.add(cellKey(goal.x, goal.y, goal.z));
  const startKey = cellKey(start.x, start.y, start.z);
  for (let q = 0; q < queue.length; q += 3) {
    const x = queue[q]!;
    const y = queue[q + 1]!;
    const z = queue[q + 2]!;
    for (const [dx, dy, dz] of NEIGHBOURS) {
      const nx = x + dx;
      const ny = y + dy;
      const nz = z + dz;
      if (ny < minY || ny >= maxY) continue;
      const k = cellKey(nx, ny, nz);
      if (seen.has(k)) continue;
      const c = grid.cls(nx, ny, nz);
      if (!c) return false; // unloaded: cannot tell
      if (c.liquid === 'lava' || (c.boxes.length > 0 && !c.liquid && isUnbreakable(c))) continue;
      if (k === startKey || seen.size >= maxCells) return false;
      seen.add(k);
      queue.push(nx, ny, nz);
    }
  }
  return true;
}

/** A getToBlock goal's feet cells lie within this box round its block (goals.ts: the 8 columns, on top, 2 below). */
const GET_TO_DOWN = 2;

/**
 * The cells a body's feet may be in when `goal` is done, or a set holding them all (a getToBlock's box round its
 * block); undefined for a goal with no small set of cells (a column, a height, the surface, a flight from something,
 * a `near` wider than 4).
 */
export function goalCells(goal: NavGoal): { x: number; y: number; z: number }[] | undefined {
  const at = (p: { x: number; y: number; z: number }) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) });
  switch (goal.type) {
    case 'block':
      return [at(goal.p)];
    case 'twoBlocks':
    case 'threeBlocks': {
      const p = at(goal.p);
      const n = goal.type === 'twoBlocks' ? 2 : 3;
      return Array.from({ length: n }, (_, k) => ({ x: p.x, y: p.y - k, z: p.z }));
    }
    case 'getToBlock':
    case 'near': {
      const p = at(goal.p);
      const r = goal.type === 'near' ? Math.ceil(goal.r) : 1;
      if (r > 4) return undefined;
      const down = goal.type === 'near' ? r : Math.max(GET_TO_DOWN, goal.low ?? 1);
      const up = goal.type === 'near' ? r : 1;
      const out: { x: number; y: number; z: number }[] = [];
      for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) for (let dy = -down; dy <= up; dy++) out.push({ x: p.x + dx, y: p.y + dy, z: p.z + dz });
      return out;
    }
    case 'any': {
      const out: { x: number; y: number; z: number }[] = [];
      for (const m of goal.goals) {
        const c = goalCells(m);
        if (!c) return undefined;
        out.push(...c);
      }
      return out;
    }
    default:
      return undefined;
  }
}

/** What `goalSealed` reads of a cell: a wall to every goto, open to some, or not known. */
function sealCell(grid: NavGrid, x: number, y: number, z: number, rules: BreakRuleOptions): 'wall' | 'open' | 'unknown' {
  const c = grid.cls(x, y, z);
  if (!c) return 'unknown';
  if (c.liquid === 'lava') return 'wall';
  // (a cell the body may stand in or pass: no box, water, a slab, a fence, a door or a hatch)
  if (c.boxes.length === 0 || c.liquid || !c.fullCube || c.openable) return 'open';
  const why = avoidBreaking(grid, x, y, z, rules);
  if (why === undefined) return 'open';
  return why === 'unknown' || why === 'unknown_block' ? 'unknown' : 'wall';
}

/**
 * decisions/0072-reachability.md "Addendum: a goal with no way at all": the goal's cells lie in a pocket no goto
 * that digs gets into. A flood from them through every cell a body could be in or dig open (no box, water, a block
 * that is not a full cube, a door or a hatch, a full block the break `rules` let a goto dig) stops at lava and at full
 * blocks no goto digs (bedrock and barriers; under the rules, a block beside water or lava, under sand or gravel, a
 * built block, one in the base). It touches no unloaded cell, does not reach the `start` cell and floods at most
 * `maxCells`: then no plan of any level, the bigger budgets or the long dig search included, reaches the goal (they all
 * dig under the same rules; a body cannot pass between two full blocks that meet at an edge). The size of the pocket
 * (0 when no goal cell can hold the feet), or undefined when it is not sealed or cannot tell.
 */
export function goalSealed(grid: NavGrid, goal: NavGoal, start: { x: number; y: number; z: number }, rules: BreakRuleOptions, maxCells = SEALED_MAX_CELLS): number | undefined {
  const seeds = goalCells(goal);
  if (!seeds) return undefined;
  const minY = grid.source.minY ?? -64;
  const maxY = grid.source.maxY ?? 320;
  const startKey = cellKey(start.x, start.y, start.z);
  const seen = new Set<number>();
  const queue: number[] = [];
  const visit = (x: number, y: number, z: number): boolean => {
    if (y < minY || y >= maxY) return true;
    const k = cellKey(x, y, z);
    if (seen.has(k)) return true;
    const s = sealCell(grid, x, y, z, rules);
    if (s === 'unknown') return false;
    if (s === 'wall') return true;
    if (k === startKey || seen.size >= maxCells) return false;
    seen.add(k);
    queue.push(x, y, z);
    return true;
  };
  for (const p of seeds) if (!visit(p.x, p.y, p.z)) return undefined;
  for (let q = 0; q < queue.length; q += 3) {
    const x = queue[q]!;
    const y = queue[q + 1]!;
    const z = queue[q + 2]!;
    for (const [dx, dy, dz] of NEIGHBOURS) if (!visit(x + dx, y + dy, z + dz)) return undefined;
  }
  return seen.size;
}

/** Track DR2: a closed iron door no walk from this side opens (ironDoorPocket). */
export interface IronDoorBar {
  /** the door's lower half. */
  x: number;
  y: number;
  z: number;
  /** a button, lever or plate opens it from the other side (else nothing near it does from either side). */
  otherSide: boolean;
}

/**
 * Track DR2, decisions/0072-reachability.md "Addendum: an iron door that opens from the other side": the goal's cells
 * (or the start) lie in a pocket whose only ways out are closed iron doors, and no door of it has a button, lever or
 * plate the walk could use from the outside. The flood is goalSealed's (the same break `rules`; `digs` false: a goto that
 * digs natural terrain only, the dig way's, so every other full block is a wall) with each closed iron door cell a wall;
 * a door met side-on (the flood came to it along the axis its panel closes) is kept with the cell in front of it on
 * the far side. When the flood holds neither end, touches nothing unloaded, stays within `maxCells` and met at least one
 * such door, none of which opens from its far side for a body standing in front of it (redstone.ts findOpener, as
 * the planner asks it), no plan of any level gets through: the door (one with an opener on the pocket's side first),
 * else undefined. The pocket is looked for round the goal first, then round the start (a body shut in).
 */
export function ironDoorPocket(grid: NavGrid, goal: NavGoal, start: { x: number; y: number; z: number }, rules: BreakRuleOptions, digs: boolean, maxCells = SEALED_MAX_CELLS): IronDoorBar | undefined {
  const seeds = goalCells(goal);
  if (!seeds) return undefined;
  const inner = doorPocket(grid, seeds, [start], rules, digs, maxCells, false);
  if (inner !== undefined) return inner === false ? undefined : inner;
  const out = doorPocket(grid, [start], seeds, rules, digs, maxCells, true);
  return out === false ? undefined : out;
}

/**
 * Track RF61 (Realm check 57): the iron door that shuts the body in where it stands: a flood from `start` through every
 * cell a body could be in without digging (no box, water, a door, a gate or a hatch, a block no higher than a slab; every
 * other block and lava a wall) that touches nothing unloaded, stays within `maxCells` and met at least one closed iron door
 * side-on, none of which has a button, lever or plate on the pocket's side (that one is the planner's matter). The door
 * (one that opens from the other side first), else undefined. Asked when a walk's start is judged shut in (navigator.ts
 * finish, the scan's probe from the body): on the Realm, in a room whose iron door opens only from outside, `!goto` said
 * the door's words, `!chests scan` `no way out without digging` and `!get glass 2` named no door and went to `!mine sand`.
 */
export function startDoorBar(grid: NavGrid, start: { x: number; y: number; z: number }, maxCells = SEALED_MAX_CELLS): IronDoorBar | undefined {
  const s = { x: Math.floor(start.x), y: Math.floor(start.y), z: Math.floor(start.z) };
  const bar = doorPocket(grid, [s], [], {}, 'walk', maxCells, true);
  return bar === false ? undefined : bar;
}

/**
 * a cell of the door pocket's flood: a wall, open, a closed iron door, or not known. `walk` (Track RF61, startDoorBar):
 * nothing is dug: every full block is a wall, every iron door a door.
 */
function doorCell(grid: NavGrid, x: number, y: number, z: number, rules: BreakRuleOptions, digs: boolean | 'walk'): 'wall' | 'open' | 'iron' | 'unknown' {
  const c = grid.cls(x, y, z);
  if (!c) return 'unknown';
  if (digs === 'walk') {
    if (c.openable === 'door' && (grid.redstoneCrossing(x, y, z, 0) || grid.redstoneCrossing(x, y, z, 2))) return 'iron';
    if (c.liquid === 'lava') return 'wall';
    // (a block a body walks over, a slab or a carpet, or opens; a chest, a fence or a stair in the wall is a wall: the
    // walk was judged shut in by its own searches already, this only names what closes the pocket)
    return c.boxes.length === 0 || c.liquid || c.openable || c.top <= 0.5 ? 'open' : 'wall';
  }
  if (c.openable === 'door' && (grid.redstoneCrossing(x, y, z, 0) || grid.redstoneCrossing(x, y, z, 2))) {
    // (a goto that digs and may break the door: no proof)
    return digs && avoidBreaking(grid, x, y, z, rules) === undefined ? 'open' : 'iron';
  }
  const s = sealCell(grid, x, y, z, rules);
  if (s !== 'open' || digs || c.boxes.length === 0 || c.liquid || !c.fullCube || c.openable) return s;
  return isNaturalTerrain(c.name) ? 'open' : 'wall'; // (the dig way digs natural terrain only)
}

/**
 * The flood of ironDoorPocket from `seeds`: undefined when it is no pocket (it reaches an `ends` cell, an unloaded cell
 * or `maxCells`), false when it is one no iron door bars (or a door of it opens from the walk's side: outside the
 * goal's pocket, inside the body's, `outward`), else the door.
 */
function doorPocket(grid: NavGrid, seeds: readonly { x: number; y: number; z: number }[], ends: readonly { x: number; y: number; z: number }[], rules: BreakRuleOptions, digs: boolean | 'walk', maxCells: number, outward: boolean): IronDoorBar | false | undefined {
  const minY = grid.source.minY ?? -64;
  const maxY = grid.source.maxY ?? 320;
  const endKeys = new Set(ends.map((p) => cellKey(p.x, p.y, p.z)));
  const seen = new Set<number>();
  const queue: number[] = [];
  /** the doors met side-on: their lower half, the axis and the way from the pocket into them. */
  const doors = new Map<number, { x: number; y: number; z: number; axis: 0 | 2; way: number; from: { x: number; y: number; z: number } }>();
  const visit = (x: number, y: number, z: number, from?: { x: number; y: number; z: number }): boolean => {
    if (y < minY || y >= maxY) return true;
    const k = cellKey(x, y, z);
    if (seen.has(k)) return true;
    if (endKeys.has(k)) return false;
    const s = doorCell(grid, x, y, z, rules, digs);
    if (s === 'unknown') return false;
    if (s === 'wall') return true;
    if (s === 'iron') {
      if (from?.y === y) {
        const axis: 0 | 2 = from.x !== x ? 0 : 2;
        if (grid.redstoneCrossing(x, y, z, axis)) {
          const b = grid.passageBase(x, y, z);
          const bk = cellKey(b.x, b.y, b.z);
          if (!doors.has(bk)) doors.set(bk, { ...b, axis, way: axis === 0 ? x - from.x : z - from.z, from: { x: from.x, y: b.y, z: from.z } });
        }
      }
      return true;
    }
    if (seen.size >= maxCells) return false;
    seen.add(k);
    queue.push(x, y, z);
    return true;
  };
  for (const p of seeds) if (!visit(p.x, p.y, p.z)) return undefined;
  for (let q = 0; q < queue.length; q += 3) {
    const at = { x: queue[q]!, y: queue[q + 1]!, z: queue[q + 2]! };
    for (const [dx, dy, dz] of NEIGHBOURS) if (!visit(at.x + dx, at.y + dy, at.z + dz, at)) return undefined;
  }
  if (doors.size === 0) return false;
  let bar: IronDoorBar | undefined;
  for (const d of doors.values()) {
    const cells = [{ x: d.x, y: d.y, z: d.z }, { x: d.x, y: d.y + 1, z: d.z }];
    // the cell in front of the door on the far side, and the one on the pocket's side
    const far = d.axis === 0 ? { x: d.x + d.way, y: d.y, z: d.z } : { x: d.x, y: d.y, z: d.z + d.way };
    const outside = openerFrom(grid, cells, far, d.axis, -d.way);
    const inside = openerFrom(grid, cells, d.from, d.axis, d.way);
    // the walk's side (outside the goal's pocket, inside the body's) has an opener: the planner's matter
    if (outward ? inside : outside) return false;
    const otherSide = !!(outward ? outside : inside);
    if (!bar || (otherSide && !bar.otherSide)) bar = { x: d.x, y: d.y, z: d.z, otherSide };
  }
  return bar ?? false;
}

/** the opener a body standing in cell `f` (on its floor) finds for the door's `cells` crossing along `axis` the way `sign`. */
function openerFrom(grid: NavGrid, cells: readonly { x: number; y: number; z: number }[], f: { x: number; y: number; z: number }, axis: 0 | 2, sign: number) {
  const feet = grid.stand(f.x, f.y, f.z);
  const y = feet !== undefined && !Number.isNaN(feet) ? feet : f.y;
  return findOpener({ cls: (a, b, c) => grid.cls(a, b, c), cells, eye: { x: f.x + 0.5, y: y + 1.62, z: f.z + 0.5 }, ...(Math.abs(y - f.y) < 0.01 ? { feet: f } : {}), axis, sign, kinds: DOOR_OPENERS });
}

/** Nodes `goalNeedsPlace` floods at most before it says it cannot tell. */
export const PLACE_MAX_NODES = 4096;
/** Cells `goalNeedsPlace` reads at most before it says it cannot tell. */
export const PLACE_MAX_READS = 400_000;
/** A jump's rise at most (astar.ts MAX_JUMP_RISE). */
const RISE = 1.25 + 1e-6;
/** The rise of a move longer than one column at most (parkour lands level or lower; a step's 0.5625 as margin). */
const FAR_RISE = 0.6;
/** Columns a move crosses at most (parkour over a 2-block gap lands 3 out). */
const REACH = 3;
/** Blocks under which the flood cannot tell (a bounce, a climb). */
const NO_TELL: ReadonlySet<string> = new Set(['slime', 'slime_block', 'scaffolding', 'powder_snow']);

/** The feet a body standing in a cell could have (with any block in it dug), none, or why the flood cannot tell. */
type FeetRange = { lo: number; hi: number } | null | 'unknown';

function feetIn(grid: NavGrid, x: number, y: number, z: number): FeetRange {
  const o = grid.cls(x, y, z);
  const u = grid.cls(x, y - 1, z);
  if (!o || !u) return 'unknown';
  // water lifts a body, a ladder or a vine climbs, a slime block bounces: no proof from here
  for (const c of [o, u]) if (c.liquid === 'water' || c.climbable || NO_TELL.has(c.name)) return 'unknown';
  if (o.liquid === 'lava') return null;
  let lo = Infinity;
  let hi = -Infinity;
  const at = (f: number): void => {
    lo = Math.min(lo, f);
    hi = Math.max(hi, f);
  };
  if (o.openable) {
    at(y);
    at(y + 1 - 1e-6); // a door or a hatch opened or closed: anywhere in the cell
  } else if (o.boxes.length > 0 && o.top > 0 && o.top < 1) at(y + o.top); // on a slab, a carpet, farmland in the cell
  // the cell open (air, or its block dug): on the block under it
  const solid = o.boxes.length > 0 && !o.openable && isUnbreakable(o);
  if (!solid) {
    if (u.openable) at(y);
    else if (u.boxes.length > 0 && u.top >= 1) at(y - 1 + u.top);
  }
  return lo === Infinity ? null : { lo, hi };
}

/**
 * decisions/0072-reachability.md "Addendum: a goal only a placed block reaches": no walk, jump, drop, parkour or dig
 * gets the body onto the goal's cells from `start`; only a placed block does (a pillar). Without a placed block the
 * body's feet never rise more than a jump's 1.25 above a floor that is there already: a dig only takes blocks away. So
 * the flood goes back from the goal's cells (goalCells) through every cell a body could stand in with any block in it
 * dug (the block under it, or a slab, a carpet, a hatch in it): the cells beside it (up to REACH columns out) from which
 * a move could reach it (a jump's rise from the next column, level from farther, any drop from above) and the cells over
 * it in its own column (a dig down). Every rule but `place` is lifted: any block but bedrock and barriers is dug, any fall
 * is taken. When it reaches neither `start` nor an unloaded or cached cell, finds no water, ladder, vine, scaffolding,
 * powder snow or slime block on the way (a swim, a climb or a bounce rises without a floor), and stays within
 * PLACE_MAX_NODES nodes and PLACE_MAX_READS cells read, no plan of any level reaches the goal without placing a
 * block: the number of nodes the flood found (0 when no goal cell can hold the feet). Undefined when it cannot tell.
 */
export function goalNeedsPlace(grid: NavGrid, goal: NavGoal, start: { x: number; y: number; z: number }, maxNodes = PLACE_MAX_NODES): number | undefined {
  const seeds = goalCells(goal);
  const src = grid.source;
  if (!seeds) return undefined;
  const minY = src.minY ?? -64;
  const maxY = src.maxY ?? 320;
  const startKey = cellKey(start.x, start.y, start.z);
  const memo = new Map<number, FeetRange>();
  const tops = new Map<number, number | undefined>();
  let reads = 0;
  const feet = (x: number, y: number, z: number): FeetRange => {
    const k = cellKey(x, y, z);
    const known = memo.get(k);
    if (known !== undefined) return known;
    reads++;
    const f = y <= minY || y >= maxY ? null : feetIn(grid, x, y, z);
    memo.set(k, f);
    return f;
  };
  // the highest cell a node of the column can be in (over its highest block); undefined: not loaded, or the cache's
  const topOf = (x: number, z: number): number | undefined => {
    const k = cellKey(x, 0, z);
    if (tops.has(k)) return tops.get(k);
    const t = src.cached?.(x, z) ? undefined : src.columnTop ? src.columnTop(x, z) : maxY - 1;
    const top = t === undefined ? undefined : Math.min(maxY - 1, t + 1);
    tops.set(k, top);
    return top;
  };
  const basin = new Set<number>();
  const queue: number[] = [];
  const lows: number[] = [];
  const add = (x: number, y: number, z: number, lo: number): boolean => {
    const k = cellKey(x, y, z);
    if (basin.has(k)) return true;
    if (k === startKey || basin.size >= maxNodes) return false;
    basin.add(k);
    queue.push(x, y, z);
    lows.push(lo);
    return true;
  };
  for (const p of seeds) {
    const f = feet(p.x, p.y, p.z);
    if (f === 'unknown') return undefined;
    if (f && !add(p.x, p.y, p.z, f.lo)) return undefined;
  }
  for (let q = 0, n = 0; q < queue.length; q += 3, n++) {
    const x = queue[q]!;
    const y = queue[q + 1]!;
    const z = queue[q + 2]!;
    const lo = lows[n]!;
    for (let dx = -REACH; dx <= REACH; dx++)
      for (let dz = -REACH; dz <= REACH; dz++) {
        const d = Math.max(Math.abs(dx), Math.abs(dz));
        const nx = x + dx;
        const nz = z + dz;
        const top = topOf(nx, nz);
        if (top === undefined) return undefined;
        // its own column: the cells over it (a dig down, a drop); the next column: a jump's rise; farther: level or lower
        const rise = d === 1 ? RISE : FAR_RISE;
        const from = d === 0 ? y + 1 : Math.max(minY + 1, Math.floor(lo - rise) - 1);
        for (let ny = from; ny <= top; ny++) {
          const f = feet(nx, ny, nz);
          if (f === 'unknown') return undefined;
          if (f && (d === 0 || f.hi + rise >= lo) && !add(nx, ny, nz, f.lo)) return undefined;
        }
        if (reads > PLACE_MAX_READS) return undefined;
      }
  }
  return basin.size;
}

/** What each rule forbids, in a few words (the `!goto` reply names it). */
export const RULE_WORDS: Readonly<Record<ReachRule, string>> = {
  protected_area: 'no digging in the base (protectRadius)',
  built: 'no breaking built blocks',
  liquid: 'no digging beside water or lava',
  gravity: 'no digging under sand or gravel',
  falls: 'no fall below fallMargin',
  dig_budget: `at most ${DIG_WAY_MAX_BLOCKS} dug blocks a goto (${DIG_OUT_MAX_BLOCKS} out of a pit), none slow`,
  place: 'a goto places no blocks',
};

/**
 * Track RF55 (Realm check 51): RULE_WORDS without the setting's name, for the `!goto` end line in the game chat (cut at
 * 80 bytes; the whole line, with the setting, goes to the panel and the log): `goto: unreachable (no digging in the
 * base; no breaking built blocks)`.
 */
export const RULE_SHORT: Readonly<Record<ReachRule, string>> = {
  protected_area: 'no digging in the base',
  built: 'no breaking built blocks',
  liquid: 'no digging beside water or lava',
  gravity: 'no digging under sand or gravel',
  falls: 'no fall below fallMargin',
  dig_budget: `at most ${DIG_WAY_MAX_BLOCKS} dug blocks a goto`,
  place: 'a goto places no blocks',
};

/**
 * Track RF55: a `rule:<rule>[+<rule>...]` cause tag (causeTag) in RULE_SHORT's words; undefined for any other cause and
 * for one that names `falls` (its fall has words of its own, causeWords).
 */
export function ruleTagShort(tag: string | undefined): string | undefined {
  if (!tag?.startsWith('rule:')) return undefined;
  const rules = tag.slice(5).split('+') as ReachRule[];
  if (rules.length === 0 || rules.some((r) => !REACH_RULES.includes(r) || r === 'falls')) return undefined;
  return rules.map((r) => RULE_SHORT[r]).join('; ');
}

/**
 * a failed walk in words for a caller's reply or log line: the goto's reason, and its cause when the goto
 * asked why (GotoOptions.explain): `unreachable: budget: the searches or the walk ran out before the goal` is a
 * search's limit, `unreachable: rule dig_budget: ...` an owner's rule, `unreachable: world: ...` the world.
 */
export function walkFailWords(r: { reason: string; note?: string }): string {
  return r.note ? `${r.reason}: ${r.note}` : r.reason;
}

/** Track DR2: a door cause in words (`the iron door at x y z opens only from the other side`). */
export function doorWords(d: IronDoorBar | undefined): string {
  if (!d) return 'an iron door is shut on the way';
  return `the iron door at ${d.x} ${d.y} ${d.z} ${d.otherSide ? 'opens only from the other side' : 'has no button, lever or plate on this side'}`;
}

/** The cause as a tag (SkillResult `cause`): `world`, `rule:<rule>[+<rule>...]`, `unloaded`, `budget`. */
export function causeTag(c: ReachCause): string {
  return c.cls === 'rule' ? `rule:${c.rules.join('+')}` : c.cls;
}

/**
 * The cause in words, for the `!goto` reply (`goto: unreachable (<this>)`). Short: well under the 480-byte wire limit.
 * Track RF55 (Realm check 51): a rule cause in its words alone (the tag, causeTag, names the rules for the code and the
 * log); before, `rule protected_area + built: no digging in the base ...` put the rule names in the player's line.
 */
export function causeWords(c: ReachCause): string {
  switch (c.cls) {
    case 'world':
      return 'world: no walk, swim or dig gets there';
    case 'unloaded':
      return 'unloaded: the goal is in unloaded world, walk closer';
    case 'budget':
      return 'budget: the searches or the walk ran out before the goal';
    case 'door':
      return doorWords(c.door);
    case 'rule':
      // a `falls` cause says it falls, and what the fall is
      return c.rules.map((r) => (r === 'falls' && c.fall ? fallWords(c.fall) : RULE_WORDS[r])).join('; ');
  }
}
