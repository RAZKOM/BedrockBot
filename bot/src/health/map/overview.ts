// The map's overview (Track P6, decision 0141, docs/map.md "Overview"): every chunk the world cache holds,
// coarse, so a map zoomed out past the full-detail window (MAP_TILES_MAX_R) still shows all the bot has
// seen. The unit is a square = one region of the cache (32 x 32 chunks, 512 x 512 blocks), at two levels:
// OVERVIEW_FINE (4 blocks a pixel, 128 x 128) and OVERVIEW_COARSE (16, one pixel a chunk, 32 x 32). A pixel
// takes the most common surface name of its columns (as the game's own zoomed-out maps do), their mean
// surface y (the relief), the class, and the mean depth of a liquid.
//
// Cost and where it is paid: a remembered chunk is inflated and only its column arrays and surface
// trailer are read (summary.ts decodeMapColumns); a live one is read from its summary. A square is built
// on request, one square at a time, in slices of at most `sliceMs` that yield to the event loop between
// them, so the bot's tick never waits on it. A built square keeps per chunk a token (the record's CRC-32,
// or the live summary's rev), so a rebuild re-reads only the chunks that changed; it is rebuilt when the
// cache's region counter moved, at most every OVERVIEW_REFRESH_MS, and only when a page asks for it. The
// coarse level is kept for every square asked for (about 20 KB each); the fine level for the `keepFine`
// most recently asked (about 100 KB each), the rest rebuilt on the next ask. A square's `ver` is a CRC of
// its tokens, so a rebuild of unchanged chunks gives the same `ver` and the page keeps what it has.
import { crc32 } from 'node:zlib';
import { randomInt } from 'node:crypto';
import type { WorldCache } from '../../world/cache/cache.ts';
import { decodeMapColumns } from '../../world/cache/summary.ts';
import { NO_NAME, type SurfaceData } from '../../world/cache/surface.ts';
import { Y_NONE } from '../../world/cache/types.ts';
import { OVERVIEW_BATCH_COARSE, OVERVIEW_BATCH_FINE, OVERVIEW_FINE, OVERVIEW_REFRESH_MS, type OVERVIEW_COARSE } from '../panel/shared.ts';
import type { PaletteIndex } from './data.ts';
import type { OverviewSquareJson } from './schema.ts';

/** Chunks per side of a square (a cache region). */
export const SQUARE = 32;
const SLOTS = SQUARE * SQUARE;
/** `t` of a chunk never seen, and the largest age in minutes (45 days: the freshness fade is at its end long before). */
export const T_UNSEEN = 65535;
const T_MAX = 65534;

export type OverviewLevel = typeof OVERVIEW_FINE | typeof OVERVIEW_COARSE;

interface Level {
  w: number;
  /** Global palette index + 1 (0 = no name). */
  n: Uint16Array;
  y: Int16Array;
  c: Uint8Array;
  d: Uint8Array;
}

const newLevel = (w: number): Level => ({ w, n: new Uint16Array(w * w), y: new Int16Array(w * w).fill(Y_NONE), c: new Uint8Array(w * w), d: new Uint8Array(w * w) });

interface Square {
  dim: number;
  rx: number;
  rz: number;
  /** Per chunk (lz * 32 + lx): 0 none, 1 a stored record, 2 a live summary; and its token. */
  kind: Uint8Array;
  tok: Uint32Array;
  at: Float64Array;
  coarse: Level;
  fine: Level | undefined;
  ver: number;
  /** The cache's region counter when the last build started (-1 = never built). */
  srcVer: number;
  builtAt: number;
  building: Promise<void> | undefined;
}

export interface MapOverviewOptions {
  cache: () => WorldCache | undefined;
  palette: PaletteIndex;
  /** Longest stretch of work before yielding to the event loop (ms). Default 4. */
  sliceMs?: number;
  /** Squares whose fine level is kept. Default 48 (about 5 MB). */
  keepFine?: number;
  /** Squares kept at all (coarse level, tokens). Default 1024 (about 20 MB, a million chunks). */
  keepSquares?: number;
  /** A changed square is rebuilt at most this often (ms). Default OVERVIEW_REFRESH_MS. */
  refreshMs?: number;
}

export interface OverviewStats {
  builds: number;
  /** Chunks (re)read by the builds, and the time the builds took in all (ms, the slices only). */
  chunks: number;
  buildMs: number;
  /** The longest slice (ms): what one build step held the event loop. */
  maxSliceMs: number;
  errors: number;
  answers: number;
}

const yieldTurn = (): Promise<void> => new Promise((r) => setImmediate(r));
const b64 = (a: Uint8Array | Uint16Array | Int16Array): string => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64');

/** Scratch counts for the most common name of a pixel (local name indices 0..254). */
const counts = new Uint16Array(256);

/** One pixel from the columns `cols` of a chunk's surface: the most common name, the mean y, the class, the mean liquid depth. */
function pixel(L: Level, p: number, cols: readonly number[], idx: Uint8Array | undefined, ys: Int16Array, cls: Uint8Array, depth: Uint8Array | undefined, glob: Uint16Array, under: boolean): void {
  let best = NO_NAME;
  let bestN = 0;
  let ySum = 0;
  let yN = 0;
  for (const i of cols) {
    const k = idx ? idx[i]! : NO_NAME;
    const y = ys[i]!;
    if (y !== Y_NONE) {
      ySum += y;
      yN++;
    }
    if (k !== NO_NAME) {
      const n = ++counts[k]!;
      if (n > bestN) {
        bestN = n;
        best = k;
      }
    }
  }
  let c = -1;
  let dSum = 0;
  let dN = 0;
  let cTop = -32768;
  for (const i of cols) {
    const k = idx ? idx[i]! : NO_NAME;
    if (k !== NO_NAME) counts[k] = 0;
    if (best !== NO_NAME) {
      if (k === best) {
        if (c < 0) c = under ? 1 : cls[i]!; // the class of the first column showing the name
        const dd = depth ? depth[i]! : 0;
        if (dd > 0) {
          dSum += dd;
          dN++;
        }
      }
    } else if (ys[i]! !== Y_NONE && ys[i]! > cTop) {
      cTop = ys[i]!;
      c = cls[i]!; // no name: the class of the highest column
    }
  }
  L.n[p] = best === NO_NAME ? 0 : glob[best]!;
  L.y[p] = yN ? Math.round(ySum / yN) : Y_NONE;
  L.c[p] = Math.max(0, c);
  L.d[p] = dN ? Math.min(255, Math.round(dSum / dN)) : 0;
}

/** Columns of each pixel of a chunk: the whole chunk (coarse) and the 16 cells of 4 x 4 (fine). */
const ALL_COLS: readonly number[] = Array.from({ length: 256 }, (_, i) => i);
const CELL_COLS: readonly (readonly number[])[] = Array.from({ length: 16 }, (_, c) => {
  const cx = c & 3;
  const cz = c >> 2;
  const out: number[] = [];
  for (let dz = 0; dz < 4; dz++) for (let dx = 0; dx < 4; dx++) out.push((cz * 4 + dz) * 16 + cx * 4 + dx);
  return out;
});

/** What a chunk shows: per column the surface name (local index), y, class and depth. */
interface ChunkCols {
  y: Int16Array;
  cls: Uint8Array;
  surf: SurfaceData | undefined;
}

/** Fills a chunk's pixels in the coarse level and (when present) the fine one. */
function fillChunk(sq: Square, slot: number, cols: ChunkCols | undefined, pal: PaletteIndex): void {
  const lx = slot & 31;
  const lz = slot >> 5;
  const levels: [Level, number][] = [[sq.coarse, 1]];
  if (sq.fine) levels.push([sq.fine, 4]);
  if (!cols) {
    for (const [L, k] of levels) {
      for (let dz = 0; dz < k; dz++) {
        for (let dx = 0; dx < k; dx++) {
          const p = (lz * k + dz) * L.w + lx * k + dx;
          L.n[p] = 0;
          L.y[p] = Y_NONE;
          L.c[p] = 0;
          L.d[p] = 0;
        }
      }
    }
    return;
  }
  const s = cols.surf;
  const layer = s ? (s.under ?? s.top) : undefined;
  const under = !!s?.under;
  const glob = new Uint16Array(s ? s.names.length : 0);
  if (s) for (let k = 0; k < s.names.length; k++) glob[k] = pal.index(s.names[k]!) + 1;
  const ys = new Int16Array(256);
  for (let i = 0; i < 256; i++) ys[i] = layer && layer.idx[i] !== NO_NAME ? layer.y[i]! : under ? Y_NONE : cols.y[i]!;
  pixel(sq.coarse, lz * 32 + lx, ALL_COLS, layer?.idx, ys, cols.cls, layer?.depth, glob, under);
  if (sq.fine) for (let c = 0; c < 16; c++) pixel(sq.fine, (lz * 4 + (c >> 2)) * 128 + lx * 4 + (c & 3), CELL_COLS[c]!, layer?.idx, ys, cols.cls, layer?.depth, glob, under);
}

export class MapOverview {
  readonly stats: OverviewStats = { builds: 0, chunks: 0, buildMs: 0, maxSliceMs: 0, errors: 0, answers: 0 };
  private readonly o: Required<Omit<MapOverviewOptions, 'cache' | 'palette'>> & Pick<MapOverviewOptions, 'cache' | 'palette'>;
  private readonly squares = new Map<string, Square>();
  private readonly fineLru = new Map<string, Square>();
  private chain: Promise<void> = Promise.resolve();
  /** A per-process salt in every `ver`: after a restart (a new global palette) the page fetches its squares again. */
  private readonly salt = randomInt(1, 2 ** 31);
  private regionsAt = 0;
  private regionsDim = Number.NaN;
  private regions: { rx: number; rz: number }[] = [];

  constructor(o: MapOverviewOptions) {
    this.o = { sliceMs: 4, keepFine: 48, keepSquares: 1024, refreshMs: OVERVIEW_REFRESH_MS, ...o };
  }

  /** Squares held, and how many keep their fine level (tests, stats). */
  info(): { squares: number; fine: number; approxBytes: number } {
    return { squares: this.squares.size, fine: this.fineLru.size, approxBytes: this.squares.size * 20_500 + this.fineLru.size * 98_304 };
  }

  private key(dim: number, rx: number, rz: number): string {
    return `${dim}:${rx},${rz}`;
  }

  private square(dim: number, rx: number, rz: number): Square {
    const k = this.key(dim, rx, rz);
    let sq = this.squares.get(k);
    if (sq) {
      this.squares.delete(k);
      this.squares.set(k, sq);
      return sq;
    }
    sq = { dim, rx, rz, kind: new Uint8Array(SLOTS), tok: new Uint32Array(SLOTS), at: new Float64Array(SLOTS), coarse: newLevel(SQUARE), fine: undefined, ver: 0, srcVer: -1, builtAt: 0, building: undefined };
    this.squares.set(k, sq);
    for (const [kk, v] of this.squares) {
      if (this.squares.size <= this.o.keepSquares) break;
      if (v.building) continue;
      this.squares.delete(kk);
      this.fineLru.delete(kk);
    }
    return sq;
  }

  private useFine(sq: Square): void {
    const k = this.key(sq.dim, sq.rx, sq.rz);
    this.fineLru.delete(k);
    this.fineLru.set(k, sq);
    for (const [kk, v] of this.fineLru) {
      if (this.fineLru.size <= this.o.keepFine) break;
      if (v.building || v === sq) continue;
      v.fine = undefined;
      this.fineLru.delete(kk);
    }
  }

  /** The regions of `dim` that hold chunks (the directory is listed again at most every 5 s). */
  private regionList(dim: number, now: number): { rx: number; rz: number }[] {
    const cache = this.o.cache();
    if (!cache) return [];
    if (dim !== this.regionsDim || now - this.regionsAt > 5000) {
      this.regions = cache.mapRegions(dim);
      this.regionsAt = now;
      this.regionsDim = dim;
    }
    return this.regions;
  }

  /** Builds (or refreshes) a square; one build at a time. */
  private ensure(sq: Square, fine: boolean): Promise<void> {
    if (sq.building) return sq.building.then(() => (fine && !sq.fine ? this.ensure(sq, fine) : undefined));
    if (fine) this.useFine(sq);
    const p = (this.chain = this.chain.then(() => this.build(sq, fine)).catch(() => undefined));
    sq.building = p;
    void p.finally(() => {
      if (sq.building === p) sq.building = undefined;
    });
    return p;
  }

  private async build(sq: Square, fine: boolean): Promise<void> {
    const cache = this.o.cache();
    if (!cache) return;
    const srcVer = cache.regionVersion(sq.dim, sq.rx, sq.rz);
    let t0 = performance.now();
    const { records, live } = cache.mapRegion(sq.dim, sq.rx, sq.rz);
    const redo = fine && !sq.fine;
    if (redo) sq.fine = newLevel(128);
    const slice = (): Promise<void> | undefined => {
      const ms = performance.now() - t0;
      if (ms < this.o.sliceMs) return undefined;
      this.stats.buildMs += ms;
      if (ms > this.stats.maxSliceMs) this.stats.maxSliceMs = ms;
      return yieldTurn().then(() => {
        t0 = performance.now();
      });
    };
    for (let slot = 0; slot < SLOTS; slot++) {
      const s = live.get(slot);
      const rec = s ? undefined : records.get(slot);
      const kind = s ? 2 : rec ? 1 : 0;
      const tok = s ? s.rev >>> 0 : rec ? crc32(rec) : 0;
      if (!redo && kind === sq.kind[slot] && tok === sq.tok[slot]) continue;
      let cols: ChunkCols | undefined;
      let at = 0;
      if (s) {
        const top = s.surface();
        cols = { y: top.y, cls: top.cls, surf: s.surf };
        at = s.updatedAt;
      } else if (rec) {
        try {
          const m = decodeMapColumns(rec);
          cols = m;
          at = m.updatedAt;
        } catch {
          this.stats.errors++; // an unreadable record shows as never seen (the cache reports it when it reads it)
        }
      }
      fillChunk(sq, slot, cols, this.o.palette);
      sq.kind[slot] = cols ? kind : 0;
      sq.tok[slot] = cols ? tok : 0;
      sq.at[slot] = cols ? at : 0;
      this.stats.chunks++;
      const y = slice();
      if (y) await y;
    }
    const ms = performance.now() - t0;
    this.stats.buildMs += ms;
    if (ms > this.stats.maxSliceMs) this.stats.maxSliceMs = ms;
    this.stats.builds++;
    sq.srcVer = srcVer;
    sq.builtAt = Date.now();
    sq.ver = (crc32(Buffer.from(sq.tok.buffer), crc32(sq.kind)) ^ this.salt) >>> 0;
  }

  /**
   * The squares of `rect` (square coordinates, inclusive) that hold a chunk, with the `ver` the page would
   * get (-1 = not built yet: ask for it). A built square whose chunks changed is rebuilt in the background
   * when its last build is older than `refreshMs`; the index says the old `ver` until that is done.
   */
  index(dim: number, rect: { x0: number; z0: number; x1: number; z1: number }, now = Date.now()): [number, number, number][] {
    const cache = this.o.cache();
    const out: [number, number, number][] = [];
    if (!cache) return out;
    for (const { rx, rz } of this.regionList(dim, now)) {
      if (rx < rect.x0 || rx > rect.x1 || rz < rect.z0 || rz > rect.z1) continue;
      const sq = this.squares.get(this.key(dim, rx, rz));
      if (!sq || sq.srcVer < 0) {
        out.push([rx, rz, -1]);
        continue;
      }
      if (!sq.building && sq.srcVer !== cache.regionVersion(dim, rx, rz) && now - sq.builtAt >= this.o.refreshMs) void this.ensure(sq, !!sq.fine);
      out.push([rx, rz, sq.ver]);
    }
    return out;
  }

  /**
   * The squares asked for (`want`: square and the `ver` the page has, -1 for none) at level `lvl`: built
   * (waiting at most `waitMs` in all), then packed, or `same` when the page's `ver` is current. Squares
   * past the batch, or still building at the deadline, are returned in `pending` (ask again).
   */
  async answer(dim: number, lvl: OverviewLevel, want: { rx: number; rz: number; ver: number }[], ts = Date.now(), waitMs = 2000): Promise<{ squares: OverviewSquareJson[]; pending: [number, number][] }> {
    this.stats.answers++;
    const max = lvl === OVERVIEW_FINE ? OVERVIEW_BATCH_FINE : OVERVIEW_BATCH_COARSE;
    const pending: [number, number][] = want.slice(max).map((w) => [w.rx, w.rz]);
    const asked = want.slice(0, max).map((w) => {
      const sq = this.square(dim, w.rx, w.rz);
      const cache = this.o.cache();
      const stale = sq.srcVer < 0 || (lvl === OVERVIEW_FINE && !sq.fine) || (!!cache && sq.srcVer !== cache.regionVersion(dim, w.rx, w.rz) && ts - sq.builtAt >= this.o.refreshMs);
      if (lvl === OVERVIEW_FINE && sq.fine) this.useFine(sq);
      return { w, sq, p: stale || sq.building ? this.ensure(sq, lvl === OVERVIEW_FINE) : undefined };
    });
    const builds = asked.map((a) => a.p).filter((p): p is Promise<void> => p !== undefined);
    if (builds.length) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([Promise.all(builds), new Promise<void>((r) => (timer = setTimeout(r, waitMs)))]);
      clearTimeout(timer);
    }
    const squares: OverviewSquareJson[] = [];
    for (const { w, sq } of asked) {
      if (sq.building || sq.srcVer < 0 || (lvl === OVERVIEW_FINE && !sq.fine)) pending.push([w.rx, w.rz]);
      else if (w.ver === sq.ver) squares.push({ rx: sq.rx, rz: sq.rz, lvl, ver: sq.ver, same: true });
      else squares.push(this.pack(sq, lvl, ts));
    }
    return { squares, pending };
  }

  /** A built square as JSON at level `lvl` (schema.ts OverviewSquareSchema). */
  pack(sq: Square, lvl: OverviewLevel, ts = Date.now()): OverviewSquareJson {
    const L = lvl === OVERVIEW_FINE ? sq.fine! : sq.coarse;
    const px = L.w * L.w;
    const local = new Map<number, number>();
    const p: number[] = [];
    const n = new Uint8Array(px).fill(NO_NAME);
    let lo = Infinity;
    let hi = -Infinity;
    let liquid = false;
    for (let i = 0; i < px; i++) {
      const g = L.n[i]!;
      if (g > 0) {
        let k = local.get(g);
        if (k === undefined && p.length < NO_NAME) {
          k = p.length;
          local.set(g, k);
          p.push(g - 1);
        }
        if (k !== undefined) n[i] = k; // past 255 names in one square: the class colour
      }
      const y = L.y[i]!;
      if (y !== Y_NONE) {
        if (y < lo) lo = y;
        if (y > hi) hi = y;
      }
      if (L.d[i]! > 0) liquid = true;
    }
    const c = new Uint8Array(Math.ceil(px / 4));
    for (let i = 0; i < px; i++) c[i >> 2] = c[i >> 2]! | ((L.c[i]! & 3) << ((i & 3) * 2));
    const t = new Uint16Array(SLOTS);
    for (let s = 0; s < SLOTS; s++) t[s] = sq.kind[s] === 0 ? T_UNSEEN : sq.kind[s] === 2 ? 0 : Math.max(1, Math.min(T_MAX, Math.round((ts - sq.at[s]!) / 60_000)));
    const out: OverviewSquareJson = { rx: sq.rx, rz: sq.rz, lvl, ver: sq.ver, w: L.w as 128 | 32, p, n: b64(n) };
    if (lo === Infinity) lo = hi = 0;
    if (hi - lo <= 254) {
      const y8 = new Uint8Array(px);
      for (let i = 0; i < px; i++) y8[i] = L.y[i] === Y_NONE ? 255 : L.y[i]! - lo;
      out.yb = lo;
      out.y8 = b64(y8);
    } else out.y = b64(L.y);
    out.c = b64(c);
    if (liquid) out.d = b64(L.d);
    out.t = b64(t);
    return out;
  }
}
