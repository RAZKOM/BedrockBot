// How the map screen paints its overview (Track P6, decision 0141, docs/map.md "Overview"): the squares of
// GET /api/map/overview decoded and turned into pixels with paint.ts's rules (the colours, the relief
// against the pixel to the north, liquids by depth, the class view, the freshness fade), so a square looks
// like the tiles it stands for, only coarser. Pure like paint.ts: no imports but paint.ts, no globals.
import { MAP_CLASS_BASE, MAP_NONE_Y, MAP_PALE, mapB64, mapClassColour, mapFade, mapHexRgb, mapInt16, mapMix, mapRelief, mapShade, mapWaterShade, type PaintMode, type PaintPaletteEntry, type Rgb } from './paint.ts';

/** An overview square decoded: w x w pixels of `lvl` blocks over a region (32 x 32 chunks); per chunk when it was seen. */
export interface DecodedSquare {
  rx: number;
  rz: number;
  lvl: number;
  ver: number;
  w: number;
  /** Per pixel an index into `names` / `rgb` (255 = no name: the class colour). */
  n: Uint8Array;
  names: (string | null)[];
  rgb: (Rgb | null)[];
  ys: Int16Array;
  cls: Uint8Array;
  depth: Uint8Array | null;
  /** Per chunk (lz * 32 + lx): wall-clock ms of the last change seen, 0 = never seen; and loaded now. */
  at: Float64Array;
  live: Uint8Array;
}

/** The wire form of a square (schema.ts OverviewSquareSchema), as the page receives it. */
export interface SquareJson {
  rx: number;
  rz: number;
  lvl: number;
  ver: number;
  /** The page's ver is current: no pixels. */
  same?: true;
  w?: number;
  p?: number[];
  n?: string;
  yb?: number;
  y8?: string;
  y?: string;
  c?: string;
  d?: string;
  t?: string;
}

/** A square of the answer at `ts` (ms) decoded against the global palette. */
export function mapDecodeSquare(s: SquareJson, palette: readonly (PaintPaletteEntry | undefined)[], ts: number): DecodedSquare {
  const w = s.w ?? 32;
  const px = w * w;
  const n = new Uint8Array(px).fill(255);
  n.set(mapB64(s.n ?? '').subarray(0, px));
  const local = (s.p ?? []).map((g) => palette[g] ?? null);
  const names = local.map((e) => e?.name ?? null);
  const rgb = local.map((e) => (e ? mapHexRgb(e.rgb) : null));
  let ys: Int16Array;
  if (typeof s.y === 'string') ys = mapInt16(s.y);
  else {
    ys = new Int16Array(px).fill(MAP_NONE_Y);
    const b = mapB64(s.y8 ?? '');
    for (let i = 0; i < px; i++) if (b[i] !== undefined && b[i] !== 255) ys[i] = (s.yb ?? 0) + b[i]!;
  }
  const c = mapB64(s.c ?? '');
  const cls = new Uint8Array(px);
  for (let i = 0; i < px; i++) cls[i] = ((c[i >> 2] ?? 0) >> ((i & 3) * 2)) & 3;
  const t = mapB64(s.t ?? '');
  const at = new Float64Array(1024);
  const live = new Uint8Array(1024);
  for (let k = 0; k < 1024; k++) {
    const m = (t[2 * k] ?? 255) | ((t[2 * k + 1] ?? 255) << 8);
    if (m === 65535) continue;
    live[k] = m === 0 ? 1 : 0;
    at[k] = m === 0 ? ts : ts - m * 60_000;
  }
  return { rx: s.rx, rz: s.rz, lvl: s.lvl, ver: s.ver, w, n, names, rgb, ys, cls, depth: s.d ? mapB64(s.d) : null, at, live };
}

/** The chunk (lz * 32 + lx) of pixel i of a square. */
export function mapSquareChunk(dec: DecodedSquare, i: number): number {
  const k = dec.w / 32;
  return Math.floor(Math.floor(i / dec.w) / k) * 32 + Math.floor((i % dec.w) / k);
}

/**
 * RGBA pixels (w x w) of a square: the block view (the colour, the relief against the pixel to the north,
 * `north` = the square at rz - 1 for row 0, liquids by depth) or the class view, faded by each chunk's age
 * like a tile. A chunk never seen is transparent: the map stays blank there.
 */
export function mapSquarePixels(dec: DecodedSquare, mode: PaintMode, north: DecodedSquare | null, now?: number): Uint8ClampedArray {
  const w = dec.w;
  const px = new Uint8ClampedArray(w * w * 4);
  const hy = (d: DecodedSquare | null, i: number): number | null => (d && d.ys[i] !== MAP_NONE_Y ? d.ys[i]! : null);
  for (let i = 0; i < w * w; i++) {
    const k = mapSquareChunk(dec, i);
    if (dec.at[k] === 0) continue;
    const x = i % w;
    const z = Math.floor(i / w);
    const y = hy(dec, i);
    let rgb: Rgb;
    if (mode === 'class') rgb = mapClassColour(dec.cls[i]!, y);
    else {
      const k8 = dec.n[i]!;
      const base = (k8 === 255 ? null : dec.rgb[k8]) ?? (y === null && k8 === 255 ? MAP_CLASS_BASE[0]! : MAP_CLASS_BASE[dec.cls[i]!]!);
      const deep = dec.depth ? dec.depth[i]! : 0;
      const yN = z > 0 ? hy(dec, i - w) : north?.w === w ? hy(north, w * (w - 1) + x) : null;
      rgb = mapShade(base, deep > 0 ? mapWaterShade(deep, x, z) : mapRelief(y, yN));
    }
    const fade = mapFade(dec.live[k] === 1, dec.at[k]!, now);
    if (fade > 0) rgb = mapMix(rgb, MAP_PALE, fade);
    px[i * 4] = rgb[0];
    px[i * 4 + 1] = rgb[1];
    px[i * 4 + 2] = rgb[2];
    px[i * 4 + 3] = 255;
  }
  return px;
}

/** What the overview shows at block (bx, bz) of its square: the pixel's name and mean y, and the chunk's age; null when never seen. */
export function mapSquareAt(dec: DecodedSquare, bx: number, bz: number): { name: string | null; y: number | null; live: boolean; at: number } | null {
  const x = Math.floor((bx - dec.rx * 512) / dec.lvl);
  const z = Math.floor((bz - dec.rz * 512) / dec.lvl);
  if (x < 0 || z < 0 || x >= dec.w || z >= dec.w) return null;
  const i = z * dec.w + x;
  const k = mapSquareChunk(dec, i);
  if (dec.at[k] === 0) return null;
  return { name: dec.n[i] === 255 ? null : (dec.names[dec.n[i]!] ?? null), y: dec.ys[i] === MAP_NONE_Y ? null : dec.ys[i]!, live: dec.live[k] === 1, at: dec.at[k]! };
}
