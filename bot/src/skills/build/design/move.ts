// Track BD2 (decision 0170 addendum 7, docs/build.md "A design built somewhere else"): a saved design built at another
// place (`!build design <name> at <x y z | waypoint | here> [0|90|180|270]`) with no call. The design was drawn for the
// ground where it was asked: its structure is kept, its site work is fitted again to the ground of the new place.
//
//   the structure   kept: its blocks, its states, its turn (plus the turn asked, clockwise about its middle); the middle
//                   of its footprint goes over the x z given, seated on the ground there (Track RF56, seatDepth and
//                   groundNear): as deep into the new ground as it went into its old ground on its least buried side;
//   the surface     kept: under each column of the old structure and of its old site work, the height the old ground
//                   had once the old site work was done (the highest solid cell under the structure's lowest block:
//                   a terrace, a courtyard, the floor under an arch, a path), moved with the structure;
//   the site work   made again for the new ground: in each of those columns what stands above the kept surface is dug
//                   (a hill's top, a tree in the way; never the structure's own cells, water or what a player built,
//                   nor a tree's top over the head room: Track RF56), and the free cells under it are filled down to
//                   the ground (dirt, at most FOOTING_DEPTH deep); a block the old site work laid on the surface (a
//                   path, a step) and those it set over it (a lamp post, a wall) are laid again there.
//
// Nothing else of the old site is carried over: its digs and fills were the old ground's.
import { FOOTING_DEPTH, type SitePlace } from './answer.ts';
import { columnIn, type SiteCell, type SiteSlice } from './site.ts';
import { rotateStates } from '../states.ts';
import type { BuildBlock, Cell } from '../types.ts';

const k2 = (x: number, z: number): string => `${x},${z}`;
const k3 = (x: number, y: number, z: number): string => `${x},${y},${z}`;

/**
 * Track RF56: how far over the kept surface a tree's block is dug in a column fitted: the head room of a walk on it. A
 * tree's top over that is no ground and is left (its leaves decay once its trunk is gone); the rest of a trunk whose
 * foot the work takes is dug with it, so nothing is left floating. On the Realm a moved house's dig-out climbed 6-high
 * pillars to an oak's canopy 8 to 10 over the house's top.
 */
export const TREE_HEAD = 2;
/** Track RF56: how far up or down from the y given the ground of a moved design's footprint is looked for (groundNear). */
export const GROUND_RANGE = 48;
/**
 * Track RF56: the share of a design's floor columns buried less than its seat (seatDepth): its lower quartile. A design
 * drawn on flat ground keeps its depth (a few columns over a dip do not lift it: a quarter of them must be), one cut
 * into a slope sits on its low side (the Realm's starter house: 19 of its 49 columns on the ground, 23 one in, its east
 * wall 4 and 5 in under the step), a hole's column is no seat.
 */
const SEAT_SHARE = 0.25;
/** Track RF56: a tree's trunk block (a log, wood, a stem): the part of a tree that stands on another. */
const TRUNK_RE = /(_log|_wood|_stem|_hyphae|^log2?|^mushroom_stem)$/;

/** A cell reader in world coordinates. */
export type CellAt = (x: number, y: number, z: number) => SiteCell | undefined;

/** A slice read in world coordinates (undefined outside it). */
export function sliceCells(s: SiteSlice): CellAt {
  return (x, y, z) => (columnIn(s, x - s.origin.x, z - s.origin.z) && y - s.origin.y >= s.low && y - s.origin.y <= s.high ? s.read(x - s.origin.x, y - s.origin.y, z - s.origin.z) : undefined);
}

/** Each column's lowest block of `places` (key `x,z`). */
function lowestOf(places: readonly BuildBlock[]): Map<string, number> {
  const lowest = new Map<string, number>();
  for (const b of places) {
    const k = k2(b.pos.x, b.pos.z);
    const y = lowest.get(k);
    if (y === undefined || b.pos.y < y) lowest.set(k, b.pos.y);
  }
  return lowest;
}

/**
 * Track RF56: the columns of a structure's floor: those whose lowest block is in its bottom layer. A roof's eaves or a
 * balcony over nothing say nothing of how it sits on the ground (the test hut: 17 columns of its floor on the grass, 8
 * of its eaves 3 over it).
 */
export function floorColumns(places: readonly BuildBlock[]): { x: number; z: number; y: number }[] {
  const lowest = lowestOf(places);
  let bottom = Infinity;
  for (const y of lowest.values()) bottom = Math.min(bottom, y);
  const out: { x: number; z: number; y: number }[] = [];
  for (const [k, y] of lowest) {
    if (y !== bottom) continue;
    const [x, z] = k.split(',').map(Number) as [number, number];
    out.push({ x, z, y });
  }
  return out;
}

/** A cell a body stands in over the ground: air, a plant, or a tree's block (no ground of the terrain). */
const overGround = (c: SiteCell): boolean => c.free || !!c.tree;

/**
 * Track RF56: the ground's feet level in column x z near `y` (the first free cell over the top block that is no tree's;
 * a liquid's surface and a player's block count as ground): looked for down from `y` when the cell there is over the
 * ground, up from it when the cell is ground, at most `range` cells. Undefined when a cell on the way is not loaded or
 * none is found within the range.
 */
export function groundNear(cell: CellAt, x: number, y: number, z: number, range = GROUND_RANGE): number | undefined {
  const c0 = cell(x, y, z);
  if (!c0) return undefined;
  if (overGround(c0)) {
    for (let yy = y - 1; yy >= y - range; yy--) {
      const c = cell(x, yy, z);
      if (!c) return undefined;
      if (!overGround(c)) return yy + 1;
    }
    return undefined;
  }
  for (let yy = y + 1; yy <= y + range; yy++) {
    const c = cell(x, yy, z);
    if (!c) return undefined;
    if (overGround(c)) return yy;
  }
  return undefined;
}

/**
 * Track RF56: how deep each column of a structure's floor (floorColumns of its blocks `places`) goes into the ground
 * `cell` reads (the world before it): the ground's feet level there, looked for down from over the structure's top (never a cave's roof over it; a
 * column buried over its top counts as deep as the column is tall), less the column's lowest block. 0: on the ground;
 * 1: level with the ground's top; more: sunk into it (a cellar, a hillside cut); less than 0: over it (on stilts).
 * Columns not read are left out.
 */
export function columnDepths(cell: CellAt, places: readonly BuildBlock[]): number[] {
  let top = -Infinity;
  for (const b of places) top = Math.max(top, b.pos.y);
  const out: number[] = [];
  for (const { x, z, y: yb } of floorColumns(places)) {
    const over = cell(x, top + 1, z);
    if (over && !overGround(over)) {
      out.push(top + 1 - yb);
      continue;
    }
    for (let y = top; y >= yb - GROUND_RANGE; y--) {
      const c = cell(x, y, z);
      if (!c) break;
      if (overGround(c)) continue;
      out.push(y + 1 - yb);
      break;
    }
  }
  return out;
}

/**
 * Track RF56: how deep a design went into its old ground on its less buried side (columnDepths over the world it was
 * drawn on; the lower quartile, SEAT_SHARE): a house set on a hillside's low ground sits on the ground (0), the cut into
 * the hill on its high side was the old hill's, not the house's; a foundation set into the grass or a cellar dug in
 * keeps its depth. On the Realm a starter house drawn 5 under the asker's feet (they stood on a step 5 high beside it)
 * kept those 5 when moved to a flat meadow: a pit of 262 cells for it, the bot shut in at its bottom. Undefined when no
 * column is read.
 */
export function seatDepth(old: Pick<OldDesign, 'places' | 'slice'>): number | undefined {
  const d = columnDepths(sliceCells(old.slice), old.places).sort((a, b) => a - b);
  return d.length ? d[Math.floor(d.length * SEAT_SHARE)] : undefined;
}

/**
 * Track RF56: the ground's feet level under a moved structure: the middle value of groundNear over its floor's columns
 * (`cols`, floorColumns at the new place), from `y` (the y given). Undefined when no column is read.
 */
export function groundUnder(cell: CellAt, cols: readonly { x: number; z: number }[], y: number): number | undefined {
  const g: number[] = [];
  for (const c of cols) {
    const v = groundNear(cell, c.x, y, c.z);
    if (v !== undefined) g.push(v);
  }
  if (!g.length) return undefined;
  g.sort((a, b) => a - b);
  return g[Math.floor((g.length - 1) / 2)];
}

/**
 * Track RF56: the reply's words for how deep a structure goes into the ground (columnDepths at the new place), counted in
 * blocks under the ground's top (a floor on the ground or level with its top block is on it): `on the ground`, `sunk 3
 * into the ground`, `sunk up to 4 into the ground` (on the ground on its low side), `sunk 2 to 4 into the ground`; empty
 * when no column is read.
 */
export function sunkText(depths: readonly number[]): string {
  if (!depths.length) return '';
  const max = Math.max(...depths) - 1;
  const min = Math.min(...depths) - 1;
  if (max <= 0) return 'on the ground';
  if (min === max) return `sunk ${max} into the ground`;
  return min <= 0 ? `sunk up to ${max} into the ground` : `sunk ${min} to ${max} into the ground`;
}

/** The old design in the world: its structure's blocks, every cell it digs (its clear cells too), its site blocks. */
export interface OldDesign {
  places: readonly BuildBlock[];
  digs: readonly Cell[];
  site: readonly BuildBlock[];
  /** The site it was drawn on (the world before it), as kept. */
  slice: SiteSlice;
}

/** The moved structure in the new place (placeAnswer's), and the new site read round it. */
export interface NewDesign {
  places: readonly BuildBlock[];
  clears: readonly Cell[];
  slice: SiteSlice;
}

export interface Refit {
  /** The new site work's blocks (`fill`: into free cells only; `set`: a block laid again) and its digs. */
  places: SitePlace[];
  digs: Cell[];
  /** Columns fitted, and of them: cut down, filled up, not read (their surface not known). */
  columns: number;
  cut: number;
  filled: number;
  unknown: number;
}

/**
 * The site work of a design moved: `map` takes an old column to its new one (the turn and the shift), `dy` the height
 * moved, `turn` the turn added (a kept site block's states turn with it).
 */
export function refitSite(old: OldDesign, moved: NewDesign, map: (x: number, z: number) => [number, number], dy: number, turn: 0 | 90 | 180 | 270 = 0, depth = FOOTING_DEPTH): Refit {
  const os = old.slice;
  const oread = sliceCells(os);
  const dug = new Set(old.digs.map((c) => k3(c.x, c.y, c.z)));
  const siteAt = new Map(old.site.map((b) => [k3(b.pos.x, b.pos.y, b.pos.z), b] as const));
  // each old column's lowest structure block, and the columns the old design touched (its structure, its site work)
  const lowest = lowestOf(old.places);
  const cols = new Map<string, { x: number; z: number }>();
  for (const c of [...old.places.map((b) => b.pos), ...old.digs, ...old.site.map((b) => b.pos)]) cols.set(k2(c.x, c.z), { x: c.x, z: c.z });
  const siteByCol = new Map<string, BuildBlock[]>();
  for (const b of old.site) {
    const k = k2(b.pos.x, b.pos.z);
    const l = siteByCol.get(k) ?? [];
    l.push(b);
    siteByCol.set(k, l);
  }
  const ns = moved.slice;
  const nread = sliceCells(ns);
  const own = new Set([...moved.places.map((b) => k3(b.pos.x, b.pos.y, b.pos.z)), ...moved.clears.map((c) => k3(c.x, c.y, c.z))]);
  const top = ns.origin.y + ns.high;
  const places = new Map<string, SitePlace>();
  const digs: Cell[] = [];
  const digSeen = new Set<string>();
  let cut = 0;
  let filled = 0;
  let unknown = 0;
  const turned = (b: BuildBlock): Pick<BuildBlock, 'name' | 'states'> => {
    const st = turn ? rotateStates(b.name, b.states, turn) : b.states;
    return { name: b.name, ...(st && Object.keys(st).length ? { states: st } : {}) };
  };
  for (const [k, c] of cols) {
    // the old surface: the highest solid cell under the structure's lowest block, once the old site work was done
    const yb = lowest.get(k);
    let f0: number | undefined;
    for (let y = Math.min(yb !== undefined ? yb - 1 : Infinity, os.origin.y + os.high); y >= os.origin.y + os.low; y--) {
      const key = k3(c.x, y, c.z);
      if (siteAt.has(key)) {
        f0 = y;
        break;
      }
      if (dug.has(key)) continue;
      const r = oread(c.x, y, c.z);
      if (!r || r.tree) continue; // (a tree stood over the ground, it was no ground)
      if (!r.free && !r.liquid) {
        f0 = y;
        break;
      }
    }
    if (f0 === undefined) {
      unknown++;
      continue;
    }
    const [nx, nz] = map(c.x, c.z);
    const t = f0 + dy;
    const laid = siteAt.get(k3(c.x, f0, c.z));
    // over the surface: the old site's blocks there laid again, everything else of the world dug
    const over = new Set<number>();
    for (const b of siteByCol.get(k) ?? []) {
      if (b.pos.y <= f0) continue;
      const y = b.pos.y + dy;
      over.add(y);
      places.set(k3(nx, y, nz), { pos: { x: nx, y, z: nz }, ...turned(b), mode: 'set' });
    }
    let didCut = false;
    // (Track RF56: the cell under is a tree's trunk block the work takes: dug here, or one of the structure's cells)
    let trunk = false;
    for (let y = t + 1; y <= top; y++) {
      const r = nread(nx, y, nz);
      const log = !!r?.tree && TRUNK_RE.test(r.name);
      if (own.has(k3(nx, y, nz)) || over.has(y)) {
        trunk = log;
        continue;
      }
      if (!r || r.free || r.liquid || r.built) {
        trunk = false;
        continue; // (a block a player built is never dug)
      }
      // Track RF56: a tree's top over the head room is left (TREE_HEAD), unless it is the rest of a trunk taken under it
      if (r.tree && y > t + TREE_HEAD && !(trunk && log)) {
        trunk = false;
        continue;
      }
      trunk = log;
      const key = k3(nx, y, nz);
      if (!digSeen.has(key)) {
        digSeen.add(key);
        digs.push({ x: nx, y, z: nz });
      }
      didCut = true;
    }
    if (didCut) cut++;
    // the surface: the block the old site laid there (a path) set, else the ground filled up to it
    let didFill = false;
    if (laid && !own.has(k3(nx, t, nz))) {
      places.set(k3(nx, t, nz), { pos: { x: nx, y: t, z: nz }, ...turned(laid), mode: 'set' });
      didFill = true;
    }
    for (let y = laid ? t - 1 : t; y >= t - depth; y--) {
      if (own.has(k3(nx, y, nz))) continue;
      const r = nread(nx, y, nz);
      if (!r?.free) break;
      places.set(k3(nx, y, nz), { pos: { x: nx, y, z: nz }, name: 'dirt', mode: 'fill' });
      didFill = true;
    }
    if (didFill) filled++;
  }
  return { places: [...places.values()], digs, columns: cols.size - unknown, cut, filled, unknown };
}
