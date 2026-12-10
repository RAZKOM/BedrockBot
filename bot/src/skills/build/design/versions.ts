// A design's versions (docs/dev/design.md "Versions", decision 0170 addendum): `!design change <name> <words>` makes the
// next version of a design from the current one; every version is kept, with what was asked for it, so the panel's 3D
// view can show what changed and the owner can go back to an earlier one (`!design use <name> v2`).
//
//   build/designs/<name>.json                       the current version (what `!build design <name>` builds)
//   build/designs/versions/<name>/v<rev>.json       every version (the current one too)
//   build/designs/versions/<name>/site-<ref>.json   the site as it was read (site.ts SiteSnapshot), shared by versions
//
// The `versions` folder is no structure file: the build folders list and read the designs folder's own files only. A
// design made before versions is version 1; its first change writes it to the folder first.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { billNeeds } from '../bill.ts';
import { itemsUsed, resolveBlocks, sameBlock } from '../states.ts';
import { blockId, type BuildBlock, type Cell } from '../types.ts';
import { DESIGN_NAME_RE, designPlaces, designSite, isDesignFile, type DesignAnswer, type DesignFile } from './answer.ts';
import type { LegendValue } from './presets.ts';
import { isSiteSnapshot, siteFromSnapshot, type SiteCell, type SiteReader, type SiteSnapshot } from './site.ts';
import { designPath, loadDesign } from './store.ts';
import type { BlockInfo } from '../../../world/types.ts';

/** The folder of a design's versions. */
export function versionsDir(dir: string, name: string): string {
  if (!DESIGN_NAME_RE.test(name)) throw new Error(`"${name.slice(0, 40)}" is no design name (lower case letters, digits and _)`);
  return join(dir, 'versions', name);
}

const versionFile = (dir: string, name: string, rev: number): string => join(versionsDir(dir, name), `v${rev}.json`);

function writeJson(file: string, data: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 1)}\n`);
  renameSync(tmp, file);
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

/** A version's number (a design made before versions: 1). */
export const revOf = (d: Pick<DesignFile, 'rev'>): number => (typeof d.rev === 'number' && d.rev >= 1 ? Math.floor(d.rev) : 1);

/** What was asked for a version: its change, else the design's request. */
export const askOf = (d: Pick<DesignFile, 'change' | 'request'>): string => d.change ?? d.request;

/** One version as lists show it. */
export interface VersionHead {
  rev: number;
  from?: number;
  /** What was asked for it. */
  ask: string;
  about: string;
  created: string;
  usd: number;
  model: string;
  blocks: number;
  siteBlocks: number;
  digs: number;
  size: [number, number, number];
  current: boolean;
}

const headOf = (d: DesignFile, current: number): VersionHead => ({
  rev: revOf(d),
  ...(d.from !== undefined ? { from: d.from } : {}),
  ask: askOf(d),
  about: d.about,
  created: d.created,
  usd: d.usd,
  model: d.model,
  blocks: d.blocks,
  siteBlocks: d.siteBlocks,
  digs: d.digs.length,
  size: d.size,
  current: revOf(d) === current,
});

/** Every version of a design, the oldest first (none: no such design). */
export function listVersions(dir: string, name: string): VersionHead[] {
  const cur = loadDesign(dir, name);
  if (!cur) return [];
  const current = revOf(cur);
  const out = new Map<number, VersionHead>();
  let files: string[] = [];
  try {
    files = readdirSync(versionsDir(dir, name)).filter((f) => /^v\d+\.json$/.test(f));
  } catch {
    /* (none kept yet: the current file is version 1) */
  }
  for (const f of files) {
    const d = readJson(join(versionsDir(dir, name), f));
    if (isDesignFile(d)) out.set(revOf(d), headOf(d, current));
  }
  if (!out.has(current)) out.set(current, headOf(cur, current));
  return [...out.values()].sort((a, b) => a.rev - b.rev);
}

/** One version (the current file when it is that one, or no version is kept yet). */
export function loadVersion(dir: string, name: string, rev: number): DesignFile | undefined {
  const cur = loadDesign(dir, name);
  if (!cur) return undefined;
  if (revOf(cur) === rev) return cur;
  let file: string;
  try {
    file = versionFile(dir, name, rev);
  } catch {
    return undefined;
  }
  const d = readJson(file);
  return isDesignFile(d) && d.name === name ? d : undefined;
}

/** The number the next version gets (one past the highest kept). */
export function nextRev(dir: string, name: string): number {
  return Math.max(0, ...listVersions(dir, name).map((v) => v.rev)) + 1;
}

/** Keep a design made before versions as version 1 in the folder (its first change is about to be saved). */
export function keepFirst(dir: string, name: string): void {
  const cur = loadDesign(dir, name);
  if (!cur) return;
  const file = versionFile(dir, name, revOf(cur));
  if (!existsSync(file)) writeJson(file, { ...cur, rev: revOf(cur) });
}

/** Save a version: in the folder and as the design's current file. */
export function saveVersion(dir: string, d: DesignFile): void {
  const rev = revOf(d);
  writeJson(versionFile(dir, d.name, rev), { ...d, rev });
  writeJson(designPath(dir, d.name), { ...d, rev });
}

/** Make a kept version the current one (`!design use`); undefined: no such version. */
export function useVersion(dir: string, name: string, rev: number): DesignFile | undefined {
  keepFirst(dir, name);
  const d = loadVersion(dir, name, rev);
  if (!d) return undefined;
  writeJson(designPath(dir, name), { ...d, rev });
  return d;
}

/** Remove a design's versions and kept sites (`!design forget`). */
export function forgetVersions(dir: string, name: string): void {
  try {
    rmSync(versionsDir(dir, name), { recursive: true, force: true });
  } catch {
    /* (nothing kept) */
  }
}

// ---- the kept site ----------------------------------------------------------------------------------------------

/** Keep a site snapshot beside a design's versions; the name of its file (the same site is kept once). */
export function saveSite(dir: string, name: string, snap: SiteSnapshot): string {
  const text = JSON.stringify(snap);
  const ref = createHash('sha256').update(text).digest('hex').slice(0, 12);
  const file = join(versionsDir(dir, name), `site-${ref}.json`);
  if (!existsSync(file)) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, `${text}\n`);
    renameSync(`${file}.tmp`, file);
  }
  return ref;
}

/** A kept site; undefined when there is none (a design made before versions) or it does not read. */
export function loadSite(dir: string, name: string, ref: string | undefined): SiteSnapshot | undefined {
  if (!ref || !/^[0-9a-f]{12}$/.test(ref)) return undefined;
  let file: string;
  try {
    file = join(versionsDir(dir, name), `site-${ref}.json`);
  } catch {
    return undefined;
  }
  const v = readJson(file);
  return isSiteSnapshot(v) ? v : undefined;
}

// ---- what changed from one version to the next -------------------------------------------------------------------

const k3 = (c: Cell): string => `${c.x},${c.y},${c.z}`;
const kindKey = (b: Pick<BuildBlock, 'name' | 'states'>): string => {
  const st = b.states ?? {};
  const keys = Object.keys(st).sort();
  return keys.length ? `${blockId(b.name)}[${keys.map((k) => `${k}=${String(st[k])}`).join(',')}]` : blockId(b.name);
};

/** The blocks of a version in the world, both parts (the structure over the site work), by cell. */
export function designCells(d: DesignFile): Map<string, BuildBlock> {
  const out = new Map<string, BuildBlock>();
  for (const b of designSite(d)) out.set(k3(b.pos), b);
  for (const b of designPlaces(d)) out.set(k3(b.pos), b);
  return out;
}

/** What changed from `a` (the earlier version) to `b`: cells with a block only in b, only in a, or another block; the digs. */
export interface DesignDiff {
  added: BuildBlock[];
  removed: BuildBlock[];
  changed: BuildBlock[];
  digsAdded: Cell[];
  digsRemoved: Cell[];
}

export function designDiff(a: DesignFile, b: DesignFile): DesignDiff {
  const ca = designCells(a);
  const cb = designCells(b);
  const added: BuildBlock[] = [];
  const removed: BuildBlock[] = [];
  const changed: BuildBlock[] = [];
  for (const [k, blk] of cb) {
    const was = ca.get(k);
    if (!was) added.push(blk);
    else if (kindKey(was) !== kindKey(blk)) changed.push(blk);
  }
  for (const [k, blk] of ca) if (!cb.has(k)) removed.push(blk);
  const da = new Set(a.digs.map(([x, y, z]) => `${x},${y},${z}`));
  const db = new Set(b.digs.map(([x, y, z]) => `${x},${y},${z}`));
  const cell = (k: string): Cell => {
    const [x, y, z] = k.split(',').map(Number) as [number, number, number];
    return { x, y, z };
  };
  return { added, removed, changed, digsAdded: [...db].filter((k) => !da.has(k)).map(cell), digsRemoved: [...da].filter((k) => !db.has(k)).map(cell) };
}

/** `12 blocks added, 3 removed, 4 changed, 6 more cells dug` (empty: nothing changed). */
export function diffText(d: DesignDiff): string {
  const parts: string[] = [];
  const blocks = (n: number): string => (parts.length ? String(n) : `${n} block${n === 1 ? '' : 's'}`);
  const cells = (n: number, more: string): string => `${n} ${more} ${n === 1 ? 'cell' : 'cells'} dug`;
  if (d.added.length) parts.push(`${blocks(d.added.length)} added`);
  if (d.removed.length) parts.push(`${blocks(d.removed.length)} removed`);
  if (d.changed.length) parts.push(`${blocks(d.changed.length)} changed`);
  if (d.digsAdded.length) parts.push(cells(d.digsAdded.length, 'more'));
  if (d.digsRemoved.length) parts.push(cells(d.digsRemoved.length, 'fewer'));
  return parts.join(', ');
}

/** A cell an earlier version built into that this one leaves empty or fills with another block. */
export interface UndoCell {
  pos: Cell;
  /** The blocks the other versions put there (the builder digs the cell only when it holds one of them). */
  names: string[];
}

/**
 * What building `d` over another version of it takes down first (`!build design <name>` after `!design use` or a
 * change): every cell another kept version put a block in that `d` leaves empty or fills with another block; a cell `d`
 * leaves empty that was not free in that version's kept site is left out (the ground was there before any version: a
 * floor set into it stays rather than leave a hole). The builder digs such a cell only when it holds that version's
 * block, so a version never built changes nothing.
 */
export function undoCells(dir: string, d: DesignFile): UndoCell[] {
  const mine = designCells(d);
  const current = revOf(d);
  const out = new Map<string, UndoCell>();
  const sites = new Map<string, SiteSnapshot | undefined>();
  for (const v of listVersions(dir, d.name)) {
    if (v.rev === current) continue;
    const other = loadVersion(dir, d.name, v.rev);
    if (!other) continue;
    let site: SiteSnapshot | undefined;
    if (other.slice) {
      if (!sites.has(other.slice)) sites.set(other.slice, loadSite(dir, d.name, other.slice));
      site = sites.get(other.slice);
    }
    const read = site ? siteFromSnapshot(site).read : undefined;
    const o = site ? { x: site.origin[0], y: site.origin[1], z: site.origin[2] } : undefined;
    for (const [k, b] of designCells(other)) {
      const want = mine.get(k);
      if (want && kindKey(want) === kindKey(b)) continue;
      // the ground a version set a block into stays when this one wants nothing there (no hole for it); where this one
      // wants another block, the other's comes out first
      if (read && o && !want) {
        const was = read(b.pos.x - o.x, b.pos.y - o.y, b.pos.z - o.z);
        if (was && !was.free && !was.liquid) continue;
      }
      const u = out.get(k);
      const n = blockId(b.name);
      if (!u) out.set(k, { pos: b.pos, names: [n] });
      else if (!u.names.includes(n)) u.names.push(n);
    }
  }
  return [...out.values()].sort((a, b) => b.pos.y - a.pos.y || a.pos.x - b.pos.x || a.pos.z - b.pos.z);
}

/**
 * Of `undo`, the cells to dig now (BuildController.partsLeft): those holding one of the blocks another version put
 * there, where this version wants another block or none (`want`: cell -> block id); a cell not loaded, free or liquid is
 * left, and so is a cell in `seen` (already listed). Adds what it lists to `seen`.
 */
export function undoDigs(undo: readonly UndoCell[], want: ReadonlyMap<string, string>, cellAt: (c: Cell) => SiteCell | undefined, seen: Set<string>): Cell[] {
  const out: Cell[] = [];
  for (const u of undo) {
    const k = k3(u.pos);
    if (seen.has(k)) continue;
    const cell = cellAt(u.pos);
    if (!cell || cell.free || cell.liquid) continue;
    const w = want.get(k);
    if (w && sameBlock(w, cell.name)) continue;
    if (!u.names.some((n) => sameBlock(n, cell.name))) continue;
    seen.add(k);
    out.push(u.pos);
  }
  return out;
}

// ---- a version's bill and answer -------------------------------------------------------------------------------

/** What a version's blocks take, by item (saved with it since versions; computed for an older file). */
export function needOf(d: DesignFile): Map<string, number> {
  if (d.need) return new Map(Object.entries(d.need));
  const blocks = [...designCells(d).values()];
  const resolved = resolveBlocks(blocks.map((b) => ({ pos: b.pos, name: b.name, ...(b.states ? { states: b.states } : {}) })));
  const materials: Record<string, number> = {};
  for (const c of resolved.cells) for (const [item, n] of itemsUsed(c.placement)) materials[item] = (materials[item] ?? 0) + n;
  return new Map(billNeeds(materials));
}

/** Boxes covering a set of cells (runs along x, then grown along z and y): a few boxes for the blocky shapes of site work. */
export function cellBoxes(cells: readonly Cell[]): [number, number, number, number, number, number][] {
  const todo = new Set(cells.map(k3));
  const sorted = [...cells].sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x);
  const out: [number, number, number, number, number, number][] = [];
  const has = (x: number, y: number, z: number): boolean => todo.has(`${x},${y},${z}`);
  for (const c of sorted) {
    if (!has(c.x, c.y, c.z)) continue;
    let x2 = c.x;
    while (has(x2 + 1, c.y, c.z)) x2++;
    let z2 = c.z;
    const rowOk = (z: number, y: number): boolean => {
      for (let x = c.x; x <= x2; x++) if (!has(x, y, z)) return false;
      return true;
    };
    while (rowOk(z2 + 1, c.y)) z2++;
    let y2 = c.y;
    const layerOk = (y: number): boolean => {
      for (let z = c.z; z <= z2; z++) if (!rowOk(z, y)) return false;
      return true;
    };
    while (layerOk(y2 + 1)) y2++;
    for (let y = c.y; y <= y2; y++) for (let z = c.z; z <= z2; z++) for (let x = c.x; x <= x2; x++) todo.delete(`${x},${y},${z}`);
    out.push([c.x, c.y, c.z, x2, y2, z2]);
  }
  return out;
}

/**
 * The answer a change starts from: the one kept with the version, else (a design made before versions) one written back
 * from the file in the site's frame (`origin`: the slice's world cell of 0 0 0): the structure (its preset, or its
 * layers and legend), its place and turn, the site work's blocks as `set` boxes by kind and its other dug cells as
 * `dig` boxes.
 */
export function answerOf(d: DesignFile, origin: Cell): DesignAnswer {
  if (d.answer) return d.answer;
  const rel = (c: Cell): Cell => ({ x: c.x - origin.x, y: c.y - origin.y, z: c.z - origin.z });
  const box = (b: readonly number[]): [number, number, number, number, number, number] => {
    const lo = rel({ x: b[0]!, y: b[1]!, z: b[2]! });
    const hi = rel({ x: b[3]!, y: b[4]!, z: b[5]! });
    return [lo.x, lo.y, lo.z, hi.x, hi.y, hi.z];
  };
  const own = new Set(designPlaces(d).map((b) => k3(b.pos)));
  const siteCells = new Set<string>();
  const set: { box: [number, number, number, number, number, number]; block: LegendValue }[] = [];
  for (const g of d.site) {
    const cells = g.cells.map(([x, y, z]) => ({ x, y, z }));
    for (const c of cells) siteCells.add(k3(c));
    for (const b of cellBoxes(cells)) set.push({ box: box(b), block: g.block });
  }
  const dig = cellBoxes(d.digs.map(([x, y, z]) => ({ x, y, z })).filter((c) => !own.has(k3(c)) && !siteCells.has(k3(c)))).map(box);
  const at = rel({ x: d.at[0], y: d.at[1], z: d.at[2] });
  return {
    name: d.name,
    about: d.about,
    structure: d.preset ? { preset: d.preset, ...(d.repeat ? { repeat: d.repeat } : {}) } : { layers: d.layers, legend: d.legend },
    origin: [at.x, at.y, at.z],
    rotation: d.rotation,
    ...(set.length || dig.length ? { site: { ...(dig.length ? { dig } : {}), ...(set.length ? { set } : {}) } } : {}),
  };
}

/**
 * The world as it was before a design was built (a design made before versions has no kept site: a change reads the
 * world again): a cell holding this design's own block reads as air, so a design already built is changed, not refused
 * as a player's blocks.
 */
export function withoutDesign(world: SiteReader, d: DesignFile): SiteReader {
  const own = designCells(d);
  const AIR: BlockInfo = { name: 'air', stateId: -1, states: {}, hardness: 0, solid: false, boxes: [] };
  return {
    blockAt: (p) => {
      const b = world.blockAt(p);
      const mine = own.get(k3(p));
      return b && mine && sameBlock(blockId(mine.name), b.name) ? AIR : b;
    },
  };
}
