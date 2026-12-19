// The field and its route (decision 0142, docs/dev/farming.md "The field and its route"). Pure functions over
// callbacks, so the unit tests need no server.
//
//   floodField   from the farmland within the command's radius, everything joined to it: farmland cells next to each
//                other (8 neighbours, 1 up or down), across gaps of at most FIELD_GAP columns of other ground at the
//                field's level (a path, a water line, grass, a hole); a column with a block over the field's level (a
//                fence, a wall, a hedge, a bank) stops it, as do more than FIELD_GAP columns of other ground, the range
//                from the start and FIELD_MAX cells. Unknown columns (not loaded, not remembered) are its frontier.
//   planRoute    stands that reach every cell with work, in one sweep: the field is cut into strips STRIP wide along its
//                long side, walked strip by strip in a serpentine (boustrophedon) order from the corner nearest the bot;
//                the first uncovered cell in sweep order picks the stand that reaches it and covers the most other
//                uncovered cells (a stand on the farmland 4 cells more), near the last stand. A stand below
//                the farmland it serves (a hole) only for cells nothing else reaches.
import type { Vec3 } from '../../world/types.ts';

/** What a column of the world is to the field (classify). `y`: the soil's block y (field) or the ground's (gap). */
export type ColumnKind = { kind: 'field'; y: number } | { kind: 'gap'; y: number } | { kind: 'stop' } | { kind: 'unknown' };

/** Columns of other ground a field may cross and stay one field (a path or a water line of 1 or 2). */
export const FIELD_GAP = 2;
/** At most this many farmland cells in one field: a whole square of the largest `!farm` radius (64: 129 x 129; was 8192). */
export const FIELD_MAX = 16_641;
/**
 * How far from the start of `!farm` a field is followed along its route (horizontally). The greedy loop's
 * FARM_FOLLOW_RANGE (64) cut a 100-long field worked from one end at 64 (measured, e2e farm-route): a joined field is
 * followed twice as far.
 */
export const FIELD_RANGE = 128;
/** Width of a sweep strip across the field's short side: a stand reaches about 4 cells each way. */
export const STRIP = 7;

export interface FieldFind {
  /** Column (x, z) next to one at height `y`: farmland, other ground, a stop, or unknown. */
  classify(x: number, z: number, y: number): ColumnKind;
  /** Start of the command (the range is measured from it, horizontally). */
  origin: Vec3;
  /** No field cell farther than this from the origin. */
  maxRange: number;
  maxCells?: number;
  gap?: number;
}

export interface Field {
  /** Soil blocks by key `x,y,z`. */
  cells: Map<string, Vec3>;
  /** Unknown columns next to the field (`x,z` -> the height they were asked at): it may go on there once they load. */
  frontier: Map<string, { x: number; z: number; y: number }>;
  /** Columns that stopped the fill (a fence, a wall, a bank). */
  stops: number;
  /** The fill hit maxCells or the range. */
  capped: boolean;
}

export const cellKey = (p: Vec3): string => `${p.x},${p.y},${p.z}`;
const colKey = (x: number, z: number): string => `${x},${z}`;

export function emptyField(): Field {
  return { cells: new Map(), frontier: new Map(), stops: 0, capped: false };
}

/**
 * Flood from `starts` (soil blocks) over the columns `f.classify` describes; into `into` when given (the field grows: a
 * frontier column that is known now is asked again). Gap columns carry how many gap columns led to them; a field cell
 * resets it.
 */
export function floodField(starts: readonly Vec3[], f: FieldFind, into: Field = emptyField()): Field {
  const gapMax = f.gap ?? FIELD_GAP;
  const max = f.maxCells ?? FIELD_MAX;
  /** Column key -> the fewest gap columns it was reached with (field columns: -1). */
  const seen = new Map<string, number>();
  const todo: { x: number; z: number; y: number; run: number }[] = [];
  const push = (x: number, z: number, y: number, run: number) => {
    const k = colKey(x, z);
    const was = seen.get(k);
    if (was !== undefined && was <= run) return;
    seen.set(k, run);
    todo.push({ x, z, y, run });
  };
  for (const c of into.cells.values()) push(c.x, c.z, c.y, -1);
  for (const s of starts) {
    if (!into.cells.has(cellKey(s))) into.cells.set(cellKey(s), { ...s });
    push(s.x, s.z, s.y, -1);
  }
  /** classify once per column and height asked (a stop is counted once). */
  const known = new Map<string, ColumnKind>();
  // the frontier is asked again (it may be known now)
  const front = [...into.frontier.values()];
  into.frontier.clear();
  for (const u of front) {
    const k = colKey(u.x, u.z);
    if (seen.has(k)) continue;
    visit(u.x, u.z, u.y, 0);
  }
  function visit(x: number, z: number, y: number, run: number): void {
    if (Math.hypot(x + 0.5 - f.origin.x, z + 0.5 - f.origin.z) > f.maxRange) {
      into.capped = true;
      return;
    }
    const mk = `${x},${z},${y}`;
    const seenKind = known.get(mk);
    const c = seenKind ?? f.classify(x, z, y);
    if (!seenKind) known.set(mk, c);
    if (seenKind && c.kind === 'stop') return;
    if (c.kind === 'unknown') {
      into.frontier.set(colKey(x, z), { x, z, y });
      return;
    }
    if (c.kind === 'stop') {
      into.stops++;
      return;
    }
    if (c.kind === 'field') {
      const p = { x, y: c.y, z };
      if (!into.cells.has(cellKey(p))) {
        if (into.cells.size >= max) {
          into.capped = true;
          return;
        }
        into.cells.set(cellKey(p), p);
      }
      push(x, z, c.y, -1);
      return;
    }
    if (run + 1 > gapMax) return;
    push(x, z, y, run + 1); // a gap keeps the field's level (its own ground may be lower: a hole, a water line)
  }
  while (todo.length) {
    const n = todo.pop()!;
    const run = Math.max(0, n.run);
    for (let dx = -1; dx <= 1; dx++)
      for (let dz = -1; dz <= 1; dz++) {
        if (!dx && !dz) continue;
        const x = n.x + dx;
        const z = n.z + dz;
        const was = seen.get(colKey(x, z));
        if (was !== undefined && was <= (n.run < 0 ? 0 : run)) continue;
        // from a gap only the gap's own level goes on; from a field cell, 1 up or down (classify looks there)
        visit(x, z, n.y, n.run < 0 ? 0 : run);
      }
  }
  return into;
}

/** A standing cell and the field cells it reaches (keys). */
export interface StandOption {
  x: number;
  y: number;
  z: number;
  feet: number;
  onFarmland: boolean;
  sunk: boolean;
  reach: readonly string[];
}

export interface RoutePlan {
  /** The stands in walking order. */
  stands: StandOption[];
  /** Work cells no stand reaches. */
  uncovered: string[];
  /** The field's long side (the strips run along it). */
  axis: 'x' | 'z';
  /** The work cells' extent: along x and z. */
  size: { x: number; z: number };
  /** Straight-line length of the walk from `start` through every stand. */
  walk: number;
}

/**
 * Score per covered cell (a planting) against a stand on the farmland and a block of walk. A stand on the farmland
 * must cover 4 cells more than one off it (a rim, a path, a water edge) to be picked, and 1 more again while the cell
 * under it still has work (the body stands in its crop's block: a later stand has to come back for it).
 */
const ON_FARMLAND = 4;
const OWN_CELL = 1;
const WALK = 0.15;

/**
 * Stands for the work cells `cells` (keys -> soil) from the options, in one serpentine sweep (see the file comment).
 * `start`: where the bot is (the sweep begins at the corner nearest it).
 */
export function planRoute(cells: ReadonlyMap<string, Vec3>, options: readonly StandOption[], start?: Vec3, strip = STRIP): RoutePlan {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const c of cells.values()) {
    minX = Math.min(minX, c.x);
    maxX = Math.max(maxX, c.x);
    minZ = Math.min(minZ, c.z);
    maxZ = Math.max(maxZ, c.z);
  }
  const empty: RoutePlan = { stands: [], uncovered: [], axis: 'x', size: { x: 0, z: 0 }, walk: 0 };
  if (cells.size === 0) return empty;
  const axis: 'x' | 'z' = maxX - minX >= maxZ - minZ ? 'x' : 'z';
  const long = (p: { x: number; z: number }) => (axis === 'x' ? p.x : p.z);
  const short = (p: { x: number; z: number }) => (axis === 'x' ? p.z : p.x);
  const [l0, l1] = axis === 'x' ? [minX, maxX] : [minZ, maxZ];
  const [s0, s1] = axis === 'x' ? [minZ, maxZ] : [minX, maxX];
  // the corner nearest the bot: strips from that short side, the first strip from that long end
  const sp = start ? { x: start.x, z: start.z } : { x: minX, z: minZ };
  const shortUp = Math.abs(short(sp) - s0) <= Math.abs(short(sp) - s1);
  const longUp = Math.abs(long(sp) - l0) <= Math.abs(long(sp) - l1);
  const stripOf = (p: Vec3) => Math.floor((shortUp ? short(p) - s0 : s1 - short(p)) / strip);
  const order = [...cells].sort((a, b) => {
    const ka = stripOf(a[1]);
    const kb = stripOf(b[1]);
    if (ka !== kb) return ka - kb;
    const up = (ka % 2 === 0) === longUp;
    const d = up ? long(a[1]) - long(b[1]) : long(b[1]) - long(a[1]);
    return d !== 0 ? d : shortUp ? short(a[1]) - short(b[1]) : short(b[1]) - short(a[1]);
  });
  // which options reach each cell; a stand in a hole only for the cells no level stand reaches (and it covers only
  // those). A stand on the farmland costs ON_FARMLAND cells and the cell under it (see the score below).
  const by = new Map<string, number[]>();
  options.forEach((o, i) => {
    for (const k of o.reach) if (cells.has(k)) (by.get(k) ?? by.set(k, []).get(k)!).push(i);
  });
  const levelReached = new Set<string>();
  for (const [k, list] of by) {
    if (list.some((i) => !options[i]!.sunk)) {
      levelReached.add(k);
      by.set(k, list.filter((i) => !options[i]!.sunk));
    }
  }
  const counts = (o: StandOption, r: string) => !o.sunk || !levelReached.has(r);
  const covered = new Set<string>();
  const stands: StandOption[] = [];
  const uncovered: string[] = [];
  let at: { x: number; z: number } | undefined = start;
  let walk = 0;
  let stripNow = -1;
  /** Along the strip being swept: +1 or -1, and the long coordinate of its last stand (stands never go back). */
  let dir = 1;
  let lastLong = -Infinity;
  for (let n = 0; n < order.length; n++) {
    const [k, p] = order[n]!;
    if (covered.has(k)) continue;
    const list = by.get(k);
    if (!list?.length) {
      uncovered.push(k);
      covered.add(k);
      continue;
    }
    const strip0 = stripOf(p);
    if (strip0 !== stripNow) {
      stripNow = strip0;
      dir = (strip0 % 2 === 0) === longUp ? 1 : -1;
      lastLong = -Infinity;
    }
    const pick = (ahead: boolean): number => {
      let best = -1;
      let bestScore = -Infinity;
      for (const i of list) {
        const o = options[i]!;
        if (ahead && dir * long(o) < lastLong) continue;
        const reach = new Set(o.reach);
        let gain = 0;
        for (const r of o.reach) {
          const q = cells.get(r);
          if (!q || covered.has(r) || !counts(o, r)) continue;
          gain += stripOf(q) === strip0 ? 1 : 0.5; // the strip being swept first, the next one half
        }
        // the strip's uncovered cells this stand would leave behind it (a later stand would have to walk back)
        let behind = 0;
        for (let m = n; m < order.length; m++) {
          const [rk, q] = order[m]!;
          if (stripOf(q) !== strip0 || dir * long(q) >= dir * long(o)) break;
          if (!covered.has(rk) && !reach.has(rk)) behind++;
        }
        const d = at ? Math.hypot(o.x + 0.5 - at.x, o.z + 0.5 - at.z) : 0;
        const own = o.onFarmland ? cellKey({ x: o.x, y: o.y, z: o.z }) : undefined;
        const ownLeft = own !== undefined && cells.has(own) && !covered.has(own) ? OWN_CELL : 0;
        const score = gain - behind - (o.onFarmland ? ON_FARMLAND : 0) - ownLeft - WALK * d;
        if (score > bestScore) {
          bestScore = score;
          best = i;
        }
      }
      return best;
    };
    let best = pick(true);
    if (best < 0) best = pick(false); // nothing reaches it without going back
    const o = options[best]!;
    stands.push(o);
    lastLong = Math.max(lastLong, dir * long(o));
    for (const r of o.reach) if (cells.has(r) && counts(o, r)) covered.add(r);
    covered.add(k);
    if (at) walk += Math.hypot(o.x + 0.5 - at.x, o.z + 0.5 - at.z);
    at = { x: o.x + 0.5, z: o.z + 0.5 };
  }
  return { stands, uncovered, axis, size: { x: maxX - minX + 1, z: maxZ - minZ + 1 }, walk };
}

/**
 * Track RF43: seconds a stand costs beyond the planned walk (the walk there round the terraces, the sweep of its drops,
 * the waits for pickups) and a cell with work (its harvest and planting), measured on the Realm (check 40) on a
 * terraced field of 1 611 farmland: 19 stands and 693 cells in 361 s, 26 stands and 322 cells in 423 s. Before
 * (1.5 s a stand, 0.3 s a cell) the first line said `about 7 min` and `about 3 min` for those passes.
 */
export const STAND_SECONDS = 13;
export const CELL_SECONDS = 0.11;

/** Seconds a route takes, about: the walk at 4.3 blocks a second, CELL_SECONDS a cell with work, STAND_SECONDS a stand. */
export function routeSeconds(plan: Pick<RoutePlan, 'walk' | 'stands'>, cells: number): number {
  return plan.walk / 4.3 + cells * CELL_SECONDS + plan.stands.length * STAND_SECONDS;
}

/** `about 3 min` / `about 40 s`. */
export function aboutText(s: number): string {
  return s >= 90 ? `about ${Math.round(s / 60)} min` : `about ${Math.max(5, Math.round(s / 5) * 5)} s`;
}
