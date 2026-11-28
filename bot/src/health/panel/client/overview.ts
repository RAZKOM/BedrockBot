// The map screen's overview (Track P6, decision 0141, docs/map.md "Overview"): zoomed out past the
// full-detail window (MAP_TILES_MAX_R chunks), every chunk the server's world cache holds, coarse. The
// unit is a square (a cache region: 32 x 32 chunks, 512 x 512 blocks) at OVERVIEW_FINE (4 blocks a pixel)
// or, further out, OVERVIEW_COARSE (16: a pixel a chunk). The page asks for the index of the squares in
// view (GET /api/map/overview?rect: each one's ver), then for the squares it lacks or holds at an older
// ver, nearest the centre first, a batch at a time; again every OVERVIEW_REFRESH_MS while it shows. No
// stream topic: it works the same with or without the stream. A chunk never seen stays transparent.
// Painting is squares.ts (mapDecodeSquare, mapSquarePixels) on paint.ts's rules, as the tiles.
import { MAP_OVERVIEW_PATH, MAP_TILES_MAX_R, OVERVIEW_BATCH_COARSE, OVERVIEW_BATCH_FINE, OVERVIEW_COARSE, OVERVIEW_FINE, OVERVIEW_REFRESH_MS } from '../shared.ts';
import type { Ctx2D, El } from './dom.ts';
import type { PaintMode, PaintPaletteEntry } from './paint.ts';
import { mapDecodeSquare, mapSquareAt, mapSquarePixels, type DecodedSquare, type SquareJson } from './squares.ts';
import type { Page } from './page.ts';

/** Blocks per side of a square. */
const SIDE = 512;
/** The fine level from this many device pixels a block (a fine pixel is then 3 or more device pixels); the coarse one below. */
export const FINE_MIN_SCALE = 0.75;
/** Squares kept per level (an LRU): fine about 150 KB each in a browser, coarse about 20 KB. */
const KEEP = { [OVERVIEW_FINE]: 64, [OVERVIEW_COARSE]: 768 } as Record<number, number>;
/** A square still building on the server is asked for again after this long. */
const PENDING_MS = 1000;

interface Stored {
  dec: DecodedSquare;
  img: El;
}

interface Answer {
  ts: number;
  dim: number;
  lvl: number;
  index?: [number, number, number][];
  squares: SquareJson[];
  pending: [number, number][];
  palFrom: number;
  palette: PaintPaletteEntry[];
}

export interface Overview {
  /** The level a view needs: 0 = none (the tiles' window covers it), else OVERVIEW_FINE or OVERVIEW_COARSE. */
  level(scale: number, viewR: number): number;
  /** Show this view (blocks, at level lvl; 0 = the overview is off). */
  want(lvl: number, x0: number, z0: number, x1: number, z1: number): void;
  setMode(mode: PaintMode): void;
  draw(g: Ctx2D, toScreen: (x: number, z: number) => [number, number], scale: number, w: number, h: number): void;
  /** What the overview shows at block (bx, bz) (the sheet when no tile is there). */
  at(bx: number, bz: number): ReturnType<typeof mapSquareAt>;
  info(): { level: number; squares: number; fetches: number; pending: number };
  pause(on: boolean): void;
}

/** The level for a view of `viewR` chunks (radius) at `scale` device pixels a block. */
export function overviewLevel(scale: number, viewR: number): number {
  if (viewR <= MAP_TILES_MAX_R) return 0;
  return scale >= FINE_MIN_SCALE ? OVERVIEW_FINE : OVERVIEW_COARSE;
}

export function setupOverview(page: Page, palette: (PaintPaletteEntry | undefined)[], changed: () => void): Overview {
  const env = page.ui.env;
  const squares = new Map<string, Stored>();
  const S = {
    lvl: 0,
    rect: null as [number, number, number, number] | null,
    indexed: '',
    indexedAt: 0,
    dim: 0,
    mode: 'block' as PaintMode,
    paused: true,
    busy: false,
    again: false,
    queue: [] as [number, number][],
    fetches: 0,
    timer: 0 as unknown,
  };
  const key = (lvl: number, rx: number, rz: number): string => `${lvl}:${rx},${rz}`;
  const knownPalette = (): number => {
    let n = 0;
    while (n < palette.length && palette[n] !== undefined) n++;
    return n;
  };

  function paint(st: Stored): void {
    const d = st.dec;
    const north = squares.get(key(d.lvl, d.rx, d.rz - 1));
    const g = st.img.getContext?.('2d');
    if (!g) return;
    const img = g.createImageData(d.w, d.w);
    img.data.set(mapSquarePixels(d, S.mode, north ? north.dec : null, Date.now()));
    g.putImageData(img, 0, 0);
  }

  function take(a: Answer): void {
    if (a.dim !== S.dim) {
      squares.clear();
      S.dim = a.dim;
    }
    if (a.palette?.length) for (let i = 0; i < a.palette.length; i++) palette[a.palFrom + i] = a.palette[i];
    for (const s of a.squares) {
      const k = key(s.lvl, s.rx, s.rz);
      const old = squares.get(k);
      squares.delete(k);
      if (s.same) {
        if (old) squares.set(k, old);
        continue;
      }
      const img = old?.img ?? page.ui.el('canvas');
      const dec = mapDecodeSquare(s, palette, a.ts);
      img.width = dec.w;
      img.height = dec.w;
      const st = { dec, img };
      squares.set(k, st);
      paint(st);
      const south = squares.get(key(s.lvl, s.rx, s.rz + 1));
      if (south) paint(south);
    }
    const keep = KEEP[a.lvl] ?? 64;
    let n = 0;
    for (const k of squares.keys()) if (k.startsWith(`${a.lvl}:`)) n++;
    for (const k of squares.keys()) {
      if (n <= keep) break;
      if (!k.startsWith(`${a.lvl}:`)) continue;
      squares.delete(k);
      n--;
    }
    for (const p of a.pending ?? []) if (!S.queue.some((q) => q[0] === p[0] && q[1] === p[1])) S.queue.push(p);
    changed();
  }

  async function ask(params: Record<string, string>): Promise<Answer | null> {
    try {
      const p = new URLSearchParams({ lvl: String(S.lvl), ...params, pal: String(knownPalette()) });
      const res = await env.fetch(`${MAP_OVERVIEW_PATH}?${p.toString()}`, { cache: 'no-store', credentials: 'same-origin' });
      if (!res.ok) throw new Error(`overview ${res.status}`);
      S.fetches++;
      return (await res.json()) as Answer;
    } catch (e) {
      env.console.debug(`panel: map overview: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  }

  /** The index of the view, then the squares it lacks, a batch at a time (nearest the view's centre first). */
  async function run(): Promise<void> {
    if (S.paused || !S.lvl || !S.rect) return;
    if (S.busy) {
      S.again = true; // the view moved while we asked: once more when this ask is done
      return;
    }
    S.busy = true;
    try {
      const r = S.rect;
      const lvl = S.lvl;
      const idx = `${lvl}:${r.join(',')}`;
      if (idx !== S.indexed || Date.now() - S.indexedAt >= OVERVIEW_REFRESH_MS) {
        const a = await ask({ rect: r.join(',') });
        if (a?.lvl !== lvl) return;
        take(a);
        S.indexed = idx;
        S.indexedAt = Date.now();
        const cx = (r[0] + r[2]) / 2;
        const cz = (r[1] + r[3]) / 2;
        const need = (a.index ?? []).filter(([rx, rz, ver]) => {
          const st = squares.get(key(lvl, rx, rz));
          return !st || ver < 0 || st.dec.ver !== ver;
        });
        need.sort((p, q) => Math.hypot(p[0] - cx, p[1] - cz) - Math.hypot(q[0] - cx, q[1] - cz));
        S.queue = need.map(([rx, rz]) => [rx, rz]);
      }
      const batch = lvl === OVERVIEW_FINE ? OVERVIEW_BATCH_FINE : OVERVIEW_BATCH_COARSE;
      while (S.queue.length && !S.paused && S.lvl === lvl && `${lvl}:${S.rect?.join(',')}` === S.indexed) {
        const part = S.queue.splice(0, batch);
        const sq = part.map(([rx, rz]) => `${rx},${rz},${squares.get(key(lvl, rx, rz))?.dec.ver ?? -1}`).join(';');
        const a = await ask({ sq });
        if (!a) break;
        take(a);
        if ((a.pending?.length ?? 0) >= part.length) {
          schedule(PENDING_MS); // nothing of this batch was ready (the server is building it): ask again a little later
          break;
        }
      }
    } finally {
      S.busy = false;
      if (S.again) {
        S.again = false;
        schedule(50);
      }
    }
  }

  function schedule(ms: number): void {
    env.clearTimeout(S.timer);
    S.timer = env.setTimeout(() => {
      S.timer = 0;
      void run().then(() => {
        if (!S.paused && S.lvl && !S.timer) schedule(OVERVIEW_REFRESH_MS);
      });
    }, ms);
  }

  return {
    level: overviewLevel,
    want(lvl, x0, z0, x1, z1) {
      const rect: [number, number, number, number] = [Math.floor(x0 / SIDE), Math.floor(z0 / SIDE), Math.floor(x1 / SIDE), Math.floor(z1 / SIDE)];
      const moved = lvl !== S.lvl || !S.rect || rect.some((v, i) => v !== S.rect![i]);
      S.lvl = lvl;
      S.rect = lvl ? rect : null;
      if (!lvl) {
        env.clearTimeout(S.timer);
        S.timer = 0;
        return;
      }
      if (moved || !S.timer) schedule(moved ? 150 : OVERVIEW_REFRESH_MS);
    },
    setMode(mode) {
      if (mode === S.mode) return;
      S.mode = mode;
      for (const st of squares.values()) paint(st);
    },
    draw(g, toScreen, scale, w, h) {
      if (!S.lvl) return;
      const s = SIDE * scale;
      // the other level first: a zoom shows what it had until the new level's squares come
      for (const pass of [S.lvl === OVERVIEW_FINE ? OVERVIEW_COARSE : OVERVIEW_FINE, S.lvl]) {
        for (const st of squares.values()) {
          if (st.dec.lvl !== pass) continue;
          const p = toScreen(st.dec.rx * SIDE, st.dec.rz * SIDE);
          if (p[0] > w || p[1] > h || p[0] + s < 0 || p[1] + s < 0) continue;
          g.drawImage(st.img, p[0], p[1], s, s);
        }
      }
    },
    at(bx, bz) {
      const rx = Math.floor(bx / SIDE);
      const rz = Math.floor(bz / SIDE);
      for (const lvl of [OVERVIEW_FINE, OVERVIEW_COARSE]) {
        const st = squares.get(key(lvl, rx, rz));
        const r = st ? mapSquareAt(st.dec, bx, bz) : null;
        if (r) return r;
      }
      return null;
    },
    info: () => ({ level: S.lvl, squares: squares.size, fetches: S.fetches, pending: S.queue.length }),
    pause(on) {
      S.paused = on;
      env.clearTimeout(S.timer);
      S.timer = 0;
      if (!on && S.lvl) schedule(0);
    },
  };
}
