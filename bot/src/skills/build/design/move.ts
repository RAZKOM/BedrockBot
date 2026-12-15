// Track BD2 (decision 0170 addendum 7, docs/build.md "A design built somewhere else"): a saved design built at another
// place (`!build design <name> at <x y z | waypoint | here> [0|90|180|270]`) with no call. The design was drawn for the
// ground where it was asked: its structure is kept, its site work is fitted again to the ground of the new place.
//
//   the structure   kept: its blocks, its states, its turn (plus the turn asked, clockwise about its middle); the middle
//                   of its footprint goes over the x z given, its lowest layer as high over the y given as it was over
//                   the feet it was asked at;
//   the surface     kept: under each column of the old structure and of its old site work, the height the old ground
//                   had once the old site work was done (the highest solid cell under the structure's lowest block:
//                   a terrace, a courtyard, the floor under an arch, a path), moved with the structure;
//   the site work   made again for the new ground: in each of those columns what stands above the kept surface is dug
//                   (a hill's top, trees; never the structure's own cells, water or what a player built), and the free cells under it are
//                   filled down to the ground (dirt, at most FOOTING_DEPTH deep); a block the old site work laid on the
//                   surface (a path, a step) and those it set over it (a lamp post, a wall) are laid again there.
//
// Nothing else of the old site is carried over: its digs and fills were the old ground's.
import { FOOTING_DEPTH, type SitePlace } from './answer.ts';
import { columnIn, type SiteSlice } from './site.ts';
import { rotateStates } from '../states.ts';
import type { BuildBlock, Cell } from '../types.ts';

const k2 = (x: number, z: number): string => `${x},${z}`;
const k3 = (x: number, y: number, z: number): string => `${x},${y},${z}`;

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
  const oread = (x: number, y: number, z: number) => (columnIn(os, x - os.origin.x, z - os.origin.z) && y - os.origin.y >= os.low && y - os.origin.y <= os.high ? os.read(x - os.origin.x, y - os.origin.y, z - os.origin.z) : undefined);
  const dug = new Set(old.digs.map((c) => k3(c.x, c.y, c.z)));
  const siteAt = new Map(old.site.map((b) => [k3(b.pos.x, b.pos.y, b.pos.z), b] as const));
  // each old column's lowest structure block, and the columns the old design touched (its structure, its site work)
  const lowest = new Map<string, number>();
  for (const b of old.places) {
    const k = k2(b.pos.x, b.pos.z);
    const y = lowest.get(k);
    if (y === undefined || b.pos.y < y) lowest.set(k, b.pos.y);
  }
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
  const nread = (x: number, y: number, z: number) => (columnIn(ns, x - ns.origin.x, z - ns.origin.z) && y - ns.origin.y >= ns.low && y - ns.origin.y <= ns.high ? ns.read(x - ns.origin.x, y - ns.origin.y, z - ns.origin.z) : undefined);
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
    for (let y = t + 1; y <= top; y++) {
      if (own.has(k3(nx, y, nz)) || over.has(y)) continue;
      const r = nread(nx, y, nz);
      if (!r || r.free || r.liquid || r.built) continue; // (a block a player built is never dug)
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
