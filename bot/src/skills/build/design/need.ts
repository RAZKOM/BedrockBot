// A design's need now (Track DG6's rule, Track PV1's one function): the structure's cells that do not hold their block
// yet and the site work's cells still free, by item, with the block kinds each item is for (bom.ts designNeed). The
// builder's bill (BuildController.designBillOf) and the panel's (health/panel/designs-worker.ts) both count it here, the
// panel on a snapshot of the cells the design reads, taken on the main thread in slices and read in a worker: a design
// 256 across reads over 300 000 cells, a second and more at once.
import { performance } from 'node:perf_hooks';
import { cellFill } from '../plan.ts';
import type { BlockLike, BlockReader } from '../sim.ts';
import { sameBlock } from '../states.ts';
import { blockId, type BuildBlock, type Cell } from '../types.ts';
import { designPlaces, designSite, type DesignFile } from './answer.ts';
import { designNeed } from './bom.ts';
import { asBlockInfo, siteCellOf } from './site.ts';
import { needOf } from './versions.ts';

export interface DesignNeed {
  need: Map<string, number>;
  blocksOf: Map<string, string[]>;
}

/** A design's blocks in the world: its structure and its site work. */
export interface DesignParts {
  places: BuildBlock[];
  site: BuildBlock[];
}

export const designParts = (d: DesignFile): DesignParts => ({ places: designPlaces(d), site: designSite(d) });

/**
 * What `!build design` still places now: the site work's cells still free (or not loaded) and the structure's cells
 * not holding their block (BuildController.partsLeft's rule for the site; plan.ts cellFill's for the structure).
 */
export function designNeedNow(world: BlockReader, p: DesignParts): DesignNeed {
  const cellAt = (c: Cell) => {
    const b = world.blockAt(c);
    return b ? siteCellOf(asBlockInfo(b)) : undefined;
  };
  const site = p.site.filter((b) => {
    const cell = cellAt(b.pos);
    return !cell || (cell.free && !sameBlock(blockId(b.name), cell.name));
  });
  const sited = designNeed(site);
  const holds = (b: BuildBlock, pl: Parameters<typeof cellFill>[0]): boolean => {
    const w = world.blockAt(b.pos);
    return !!w && cellFill(pl, w) === 'already';
  };
  const own = designNeed(p.places, holds);
  const need = new Map(own.need);
  for (const [k, n] of sited.need) need.set(k, (need.get(k) ?? 0) + n);
  const blocksOf = new Map(own.blocksOf);
  for (const [k, v] of sited.blocksOf) blocksOf.set(k, [...new Set([...(blocksOf.get(k) ?? []), ...v])]);
  return { need, blocksOf };
}

/**
 * Without a builder (no world to read): the design's saved need (every cell) and the block kinds each item is for
 * (DesignCommand.designBill's rule).
 */
export function designNeedAll(d: DesignFile, p: DesignParts = designParts(d)): DesignNeed {
  return { need: needOf(d), blocksOf: designNeed([...p.site, ...p.places]).blocksOf };
}

/** Every cell a design's need reads (structure and site work, each once), x y z a cell. */
export function partCells(p: DesignParts): Int32Array {
  const seen = new Set<string>();
  const out: number[] = [];
  for (const b of [...p.places, ...p.site]) {
    const k = `${b.pos.x},${b.pos.y},${b.pos.z}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(b.pos.x, b.pos.y, b.pos.z);
  }
  return Int32Array.from(out);
}

/** A block as the snapshot carries it (BlockLike and its state id: site.ts classify reads it). */
export type SnapBlock = BlockLike & { stateId?: number };

/** The blocks at a list of cells: one palette index a cell (NOT_LOADED: none), the palette's blocks plain. */
export interface CellSnapshot {
  cells: Int32Array;
  idx: Uint16Array;
  palette: SnapBlock[];
}

export const NOT_LOADED = 0xffff;
/** The main thread reads this long at most before it lets the event loop run. */
export const SNAPSHOT_SLICE_MS = 8;

/**
 * Read `world` at each cell (x y z a cell), yielding to the event loop every SNAPSHOT_SLICE_MS: the palette by block
 * identity, then by what the need reads of it (name, boxes, hardness, states, state id).
 */
export async function snapshotCells(world: BlockReader, cells: Int32Array, sliceMs = SNAPSHOT_SLICE_MS): Promise<CellSnapshot> {
  const n = Math.floor(cells.length / 3);
  const idx = new Uint16Array(n);
  const palette: SnapBlock[] = [];
  const byRef = new Map<BlockLike, number>();
  const byText = new Map<string, number>();
  let t0 = performance.now();
  for (let i = 0; i < n; i++) {
    if ((i & 511) === 0 && performance.now() - t0 > sliceMs) {
      await new Promise<void>((r) => setImmediate(r));
      t0 = performance.now();
    }
    const b = world.blockAt({ x: cells[i * 3]!, y: cells[i * 3 + 1]!, z: cells[i * 3 + 2]! });
    if (!b) {
      idx[i] = NOT_LOADED;
      continue;
    }
    let k = byRef.get(b);
    if (k === undefined) {
      const stateId = (b as SnapBlock).stateId;
      const t = `${b.name}|${JSON.stringify(b.boxes)}|${b.hardness ?? ''}|${JSON.stringify(b.states ?? null)}|${stateId ?? ''}`;
      k = byText.get(t);
      if (k === undefined) {
        k = palette.length;
        if (k >= NOT_LOADED) throw new Error('design snapshot: more than 65535 kinds of block');
        palette.push({ name: b.name, boxes: b.boxes.map((bx) => [...bx]), ...(b.hardness !== undefined ? { hardness: b.hardness } : {}), ...(b.states ? { states: { ...b.states } } : {}), ...(typeof stateId === 'number' ? { stateId } : {}) });
        byText.set(t, k);
      }
      byRef.set(b, k);
    }
    idx[i] = k;
  }
  return { cells, idx, palette };
}

/** A reader over a snapshot (a cell it did not read is not loaded). */
export function snapshotReader(s: CellSnapshot): BlockReader {
  const at = new Map<string, number>();
  const n = Math.floor(s.cells.length / 3);
  for (let i = 0; i < n; i++) at.set(`${s.cells[i * 3]},${s.cells[i * 3 + 1]},${s.cells[i * 3 + 2]}`, s.idx[i]!);
  return {
    blockAt(p) {
      const k = at.get(`${p.x},${p.y},${p.z}`);
      return k === undefined || k === NOT_LOADED ? undefined : s.palette[k];
    },
  };
}
