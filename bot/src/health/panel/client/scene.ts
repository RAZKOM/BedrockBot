// The Designs screen's 3D view, its pure half (docs/dev/design.md "The 3D view"): what the view draws from a design's
// view data (GET /api/designs/view), with no three.js and no DOM, so it runs in the unit tests. viewer.ts hands these
// arrays to three.js: one instanced mesh per kind of block (its boxes as one geometry), the ground the same way but
// dim, and line boxes for the dug cells and for what changed. A large view comes packed (unpackView), and a cell
// closed in on all six sides by full blocks that show is not drawn (decision 0170 addendum 5).
import { VIEW_KIND_CHARS, type DesignView, type ViewCells, type WireView } from '../shared.ts';

/** What shows: the site work (and the dug cells as boxes), the kept ground, what changed, the layers up to `cut`. */
export interface SceneOpts {
  site: boolean;
  ground: boolean;
  changes: boolean;
  /** Cells with y (from the view's origin) below this show. */
  cut: number;
  /** Track DG6: the kinds (indexes into the view's kinds) a tapped bill row marks; the rest of the design shows faint. */
  mark?: number[];
}

/** Track DG6: the view's kinds that are one of `blocks` (a bill row's block kinds), in any states. */
export function markKinds(v: Pick<DesignView, 'kinds'>, blocks: readonly string[]): number[] {
  const want = new Set(blocks);
  const out: number[] = [];
  v.kinds.forEach((k, i) => {
    if (want.has(k.n)) out.push(i);
  });
  return out;
}

/** One kind's cells (x y z, three numbers a cell) in a part. */
export interface KindCells {
  kind: number;
  /** 0 the structure, 1 the site work (tinted), 2 the ground (dim, see-through). */
  part: 0 | 1 | 2;
  cells: number[];
}

/** Triangles of boxes in sixteenths (6 numbers a box), in a cell from 0 to 1: positions and normals, 3 numbers a vertex. */
export function boxGeometry(boxes: readonly number[]): { pos: Float32Array; nrm: Float32Array } {
  const n = Math.floor(boxes.length / 6);
  const pos = new Float32Array(n * 36 * 3);
  const nrm = new Float32Array(n * 36 * 3);
  let v = 0;
  const put = (x: number, y: number, z: number, nx: number, ny: number, nz: number): void => {
    pos[v] = x;
    pos[v + 1] = y;
    pos[v + 2] = z;
    nrm[v] = nx;
    nrm[v + 1] = ny;
    nrm[v + 2] = nz;
    v += 3;
  };
  for (let i = 0; i < n; i++) {
    const [x1, y1, z1, x2, y2, z2] = boxes.slice(i * 6, i * 6 + 6).map((b) => b / 16) as [number, number, number, number, number, number];
    // each face two triangles, counter-clockwise seen from outside
    const quad = (a: number[], b: number[], c: number[], d: number[], nx: number, ny: number, nz: number): void => {
      for (const p of [a, b, c, a, c, d]) put(p[0]!, p[1]!, p[2]!, nx, ny, nz);
    };
    quad([x2, y1, z1], [x2, y2, z1], [x2, y2, z2], [x2, y1, z2], 1, 0, 0);
    quad([x1, y1, z2], [x1, y2, z2], [x1, y2, z1], [x1, y1, z1], -1, 0, 0);
    quad([x1, y2, z1], [x1, y2, z2], [x2, y2, z2], [x2, y2, z1], 0, 1, 0);
    quad([x1, y1, z2], [x1, y1, z1], [x2, y1, z1], [x2, y1, z2], 0, -1, 0);
    quad([x2, y1, z2], [x2, y2, z2], [x1, y2, z2], [x1, y1, z2], 0, 0, 1);
    quad([x1, y1, z1], [x1, y2, z1], [x2, y2, z1], [x2, y1, z1], 0, 0, -1);
  }
  return { pos, nrm };
}

/** The axes a face code names (icons/blocktex.ts): 0 +x, 1 -x, 2 +y, 3 -y, 4 +z, 5 -z. */
const AXES: readonly (readonly [number, number, number])[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
/** An atlas tile's side in pixels with its 1-pixel edge (icons/blocktex.ts TILE_CELL), and its texels. */
const CELL = 18;
const TEX = 16;

/**
 * The atlas coordinates of boxes' faces (decision 0061 addendum 2), two numbers a vertex in boxGeometry's order: the
 * face's tile, its texture laid as the game lays it on a block (each texel a sixteenth of the cell, measured from the
 * cell's middle along the texture's right and down axes), so a slab shows half the texture and a log's end its rings.
 * `faces`: 6 codes a box (tile * 36 + right * 6 + down); `cols` and `rows`: the atlas's tiles a row and its rows. The
 * atlas is drawn unflipped (v 0 at the image's top).
 */
export function boxUv(boxes: readonly number[], faces: readonly number[], cols: number, rows: number): Float32Array {
  const g = boxGeometry(boxes);
  const n = g.pos.length / 3;
  const uv = new Float32Array(n * 2);
  const w = cols * CELL;
  const h = rows * CELL;
  for (let i = 0; i < n; i++) {
    const code = faces[Math.floor(i / 6)] ?? 0;
    const tile = Math.floor(code / 36);
    const r = AXES[Math.floor(code / 6) % 6]!;
    const d = AXES[code % 6]!;
    const px = g.pos[i * 3]! - 0.5;
    const py = g.pos[i * 3 + 1]! - 0.5;
    const pz = g.pos[i * 3 + 2]! - 0.5;
    // a box above its cell (a door's upper half) is laid from the middle of the cell above
    const cy = (boxes[Math.floor(i / 36) * 6 + 1] ?? 0) >= 16 ? 1 : 0;
    const u = Math.min(1, Math.max(0, px * r[0] + (py - cy) * r[1] + pz * r[2] + 0.5));
    const v = Math.min(1, Math.max(0, px * d[0] + (py - cy) * d[1] + pz * d[2] + 0.5));
    uv[i * 2] = ((tile % cols) * CELL + 1 + u * TEX) / w;
    uv[i * 2 + 1] = (Math.floor(tile / cols) * CELL + 1 + v * TEX) / h;
  }
  return uv;
}

const key = (x: number, y: number, z: number): string => `${x},${y},${z}`;

/** A kind character's number (VIEW_KIND_CHARS), -1 for none. */
let CODES: Int16Array | undefined;

/** A list of cells as the view sends it: the cells themselves (`stride` numbers a cell) or packed (designs.ts packCells). */
export function unpackCells(c: ViewCells, stride: 3 | 4, size: readonly [number, number, number]): number[] {
  if (Array.isArray(c)) return c;
  if (!CODES) {
    CODES = new Int16Array(128).fill(-1);
    for (let i = 0; i < VIEW_KIND_CHARS.length; i++) CODES[VIEW_KIND_CHARS.charCodeAt(i)] = i;
  }
  const X = size[0];
  const Z = size[2];
  const w = c.w ?? 1;
  const n = VIEW_KIND_CHARS.length;
  const k = c.k ?? '';
  const out: number[] = [];
  let pos = 0;
  let at = 0;
  for (let i = 0; i + 1 < c.r.length; i += 2) {
    pos += c.r[i]!;
    const len = c.r[i + 1]!;
    for (let j = 0; j < len; j++, pos++) {
      const x = pos % X;
      const t = (pos - x) / X;
      const z = t % Z;
      out.push(x, (t - z) / Z, z);
      if (stride === 4) {
        let kind = 0;
        for (let q = 0; q < w; q++) kind = kind * n + CODES[k.charCodeAt(at++)]!;
        out.push(kind);
      }
    }
  }
  return out;
}

/** A view as GET /api/designs/view sends it, with its lists of cells as plain numbers again. */
export function unpackView(w: WireView): DesignView {
  const s = w.size;
  return {
    ...w,
    blocks: unpackCells(w.blocks, 4, s),
    site: unpackCells(w.site, 4, s),
    digs: unpackCells(w.digs, 3, s),
    terrain: w.terrain === null ? null : unpackCells(w.terrain, 4, s),
    diff: w.diff ? { ...w.diff, added: unpackCells(w.diff.added, 3, s), removed: unpackCells(w.diff.removed, 4, s), changed: unpackCells(w.diff.changed, 3, s) } : null,
  };
}

/** The most cells a frame may hold for the six-sides test (a larger one draws every cell). */
const CLOSED_MAX = 32_000_000;

/**
 * Whether a cell is closed in: a full, opaque block that shows on each of its six sides (the structure's and, with the
 * site work on, the site work's; the layers under the cut). undefined: no test (no kinds, or too large a frame).
 */
function closedTest(v: Pick<DesignView, 'blocks' | 'site' | 'size'> & { kinds?: DesignView['kinds'] }, o: SceneOpts): ((x: number, y: number, z: number) => boolean) | undefined {
  if (!v.kinds) return undefined;
  const [X, Y, Z] = v.size;
  if (X * Y * Z > CLOSED_MAX) return undefined;
  const full = v.kinds.map((k) => k.t !== 1 && k.b.length === 6 && k.b[0] === 0 && k.b[1] === 0 && k.b[2] === 0 && k.b[3] === 16 && k.b[4] === 16 && k.b[5] === 16);
  const grid = new Uint8Array(X * Y * Z);
  const mark = (list: readonly number[]): void => {
    for (let i = 0; i + 3 < list.length; i += 4) if (list[i + 1]! < o.cut && full[list[i + 3]!]) grid[(list[i + 1]! * Z + list[i + 2]!) * X + list[i]!] = 1;
  };
  mark(v.blocks);
  if (o.site) mark(v.site);
  const at = (x: number, y: number, z: number): boolean => x >= 0 && y >= 0 && z >= 0 && x < X && y < Y && z < Z && grid[(y * Z + z) * X + x] === 1;
  return (x, y, z) => at(x + 1, y, z) && at(x - 1, y, z) && at(x, y + 1, z) && at(x, y - 1, z) && at(x, y, z + 1) && at(x, y, z - 1);
}

/**
 * The cells of each kind and part that show with `o` (the ground leaves out the dug cells while the site work shows).
 * With the view's kinds and size, a structure or site cell closed in on all six sides is left out (it is never seen).
 */
export function sceneCells(v: Pick<DesignView, 'blocks' | 'site' | 'digs' | 'terrain'> & { size?: DesignView['size']; kinds?: DesignView['kinds'] }, o: SceneOpts): KindCells[] {
  const by = new Map<string, KindCells>();
  const closed = v.size ? closedTest({ ...v, size: v.size }, o) : undefined;
  const add = (part: 0 | 1 | 2, list: readonly number[]): void => {
    for (let i = 0; i + 3 < list.length; i += 4) {
      const y = list[i + 1]!;
      if (y >= o.cut) continue;
      if (part < 2 && closed?.(list[i]!, y, list[i + 2]!)) continue;
      const kind = list[i + 3]!;
      const k = `${part}:${kind}`;
      let e = by.get(k);
      if (!e) {
        e = { kind, part, cells: [] };
        by.set(k, e);
      }
      e.cells.push(list[i]!, y, list[i + 2]!);
    }
  };
  add(0, v.blocks);
  if (o.site) add(1, v.site);
  if (o.ground && v.terrain) {
    if (o.site && v.digs.length) {
      const dug = new Set<string>();
      for (let i = 0; i + 2 < v.digs.length; i += 3) dug.add(key(v.digs[i]!, v.digs[i + 1]!, v.digs[i + 2]!));
      const kept: number[] = [];
      for (let i = 0; i + 3 < v.terrain.length; i += 4) if (!dug.has(key(v.terrain[i]!, v.terrain[i + 1]!, v.terrain[i + 2]!))) kept.push(v.terrain[i]!, v.terrain[i + 1]!, v.terrain[i + 2]!, v.terrain[i + 3]!);
      add(2, kept);
    } else add(2, v.terrain);
  }
  return [...by.values()].sort((a, b) => a.part - b.part || a.kind - b.kind);
}

/** The 12 edges of a box round each cell (stride numbers a cell, its first three x y z), `pad` out from the cell: line segment ends. */
export function cellEdges(cells: readonly number[], stride: number, cut: number, pad = 0.02): Float32Array {
  const out: number[] = [];
  for (let i = 0; i + 2 < cells.length; i += stride) {
    const x = cells[i]!;
    const y = cells[i + 1]!;
    const z = cells[i + 2]!;
    if (y >= cut) continue;
    const a = [x - pad, y - pad, z - pad];
    const b = [x + 1 + pad, y + 1 + pad, z + 1 + pad];
    const c = (i0: number, i1: number, i2: number): number[] => [i0 ? b[0]! : a[0]!, i1 ? b[1]! : a[1]!, i2 ? b[2]! : a[2]!];
    for (const [p, q] of [
      [c(0, 0, 0), c(1, 0, 0)], [c(0, 0, 1), c(1, 0, 1)], [c(0, 1, 0), c(1, 1, 0)], [c(0, 1, 1), c(1, 1, 1)],
      [c(0, 0, 0), c(0, 1, 0)], [c(1, 0, 0), c(1, 1, 0)], [c(0, 0, 1), c(0, 1, 1)], [c(1, 0, 1), c(1, 1, 1)],
      [c(0, 0, 0), c(0, 0, 1)], [c(1, 0, 0), c(1, 0, 1)], [c(0, 1, 0), c(0, 1, 1)], [c(1, 1, 0), c(1, 1, 1)],
    ] as const) out.push(...p, ...q);
  }
  return new Float32Array(out);
}

/** The box the camera looks at first: the structure's (else everything's), as [x1 y1 z1 x2 y2 z2]. */
export function focusBox(v: Pick<DesignView, 'blocks' | 'site' | 'size'>): [number, number, number, number, number, number] {
  const list = v.blocks.length ? v.blocks : v.site;
  if (!list.length) return [0, 0, 0, v.size[0], v.size[1], v.size[2]];
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 3 < list.length; i += 4) {
    for (let a = 0; a < 3; a++) {
      lo[a] = Math.min(lo[a]!, list[i + a]!);
      hi[a] = Math.max(hi[a]!, list[i + a]! + 1);
    }
  }
  return [lo[0]!, lo[1]!, lo[2]!, hi[0]!, hi[1]!, hi[2]!];
}

/** A colour mixed toward another (`t` of the way), both 0xRRGGBB. */
export function mix(a: number, b: number, t: number): number {
  const ch = (s: number): number => Math.round(((a >> s) & 255) * (1 - t) + ((b >> s) & 255) * t);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

/** The layer slider's top: the highest layer with anything (+1), at least 1. */
export function layersOf(v: Pick<DesignView, 'size'>): number {
  return Math.max(1, v.size[1]);
}

/** `12 x 7 x 9`, `612 blocks + 40 of site work, 230 dug`. */
export function factsLine(v: Pick<DesignView, 'totals' | 'size'>): string {
  const t = v.totals;
  const parts = [`${t.blocks} blocks`];
  if (t.site) parts.push(`${t.site} of site work`);
  if (t.digs) parts.push(`${t.digs} dug`);
  return parts.join(', ');
}
