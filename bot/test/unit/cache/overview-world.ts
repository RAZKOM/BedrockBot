// Track P6 (decision 0141): synthetic world caches for the overview tests. Chunk summaries with a surface
// layer are written straight into region files (no world, no BDS), so a test can hold thousands of chunks:
//   - `natural`: rolling hills (grass, sand by the water line, stone on the tops, snow higher up), water
//     below y 62 with its depth and floor, a few flowers: about what a generated world gives;
//   - `worst`: every column a random name of 60, a random height over the whole range, liquid everywhere
//     (what compresses worst);
//   - `steps`: as `worst`, but each chunk at y -60 or y 300 (a checkerboard): heights 360 apart.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { regionOf, slotOf, writeRegionSync } from '../../../src/world/cache/region.ts';
import { ChunkSummary, encodeSummary } from '../../../src/world/cache/summary.ts';
import { SurfaceData } from '../../../src/world/cache/surface.ts';
import { CLS_SOLID, CLS_WATER } from '../../../src/world/cache/types.ts';

const dirs: string[] = [];
export function tmpCacheDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'bb-ov-'));
  dirs.push(d);
  return d;
}
export function cleanOverviewDirs(): void {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
}

export type Terrain = 'natural' | 'worst' | 'steps';

/** A deterministic pseudo-random in [0, 1) of integers. */
function hash(a: number, b: number, c = 0): number {
  let h = (a * 374761393 + b * 668265263 + c * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function heightAt(x: number, z: number): number {
  return Math.round(64 + 14 * Math.sin(x / 47) + 11 * Math.cos(z / 61) + 6 * Math.sin((x + z) / 19) + 2 * hash(x >> 2, z >> 2));
}

/** One summary at (cx, cz) with a surface layer, seen at `at`. */
export function summaryOf(cx: number, cz: number, terrain: Terrain, at: number): ChunkSummary {
  const s = new ChunkSummary(cx, cz, -64, 336, at);
  const surf = new SurfaceData(false);
  s.cells.fill(0x55, 0, 120 * 64); // solid to y 56: the column body (it is what makes a record its size)
  for (let ci = 0; ci < 256; ci++) {
    const x = cx * 16 + (ci & 15);
    const z = cz * 16 + (ci >> 4);
    if (terrain === 'worst' || terrain === 'steps') {
      const h = terrain === 'steps' ? ((cx + cz) & 1 ? 300 : -60) : Math.floor(hash(x, z, 1) * 380) - 63;
      s.top[ci] = h;
      s.roof[ci] = h;
      s.setCls(ci & 15, h, ci >> 4, CLS_WATER);
      surf.set(surf.top, ci, { name: `block_${Math.floor(hash(x, z, 2) * 60)}`, y: h, floor: 'sand', depth: 1 + Math.floor(hash(x, z, 3) * 200) });
      continue;
    }
    const h = heightAt(x, z);
    for (let y = 57; y <= Math.max(h, 61); y++) s.setCls(ci & 15, y, ci >> 4, y <= h ? CLS_SOLID : CLS_WATER);
    if (h < 61) {
      s.top[ci] = h;
      s.roof[ci] = 61;
      surf.set(surf.top, ci, { name: 'water', y: 61, floor: h < 55 ? 'gravel' : 'sand', depth: 61 - h });
      continue;
    }
    s.top[ci] = h;
    s.roof[ci] = h;
    const name = h < 64 ? 'sand' : h > 82 ? 'snow' : h > 76 ? 'stone' : hash(x, z, 4) < 0.03 ? 'poppy' : 'grass_block';
    surf.set(surf.top, ci, { name, y: name === 'poppy' ? h + 1 : h, floor: undefined, depth: 0 });
  }
  s.surf = surf;
  return s;
}

/**
 * Writes `chunks` (cx, cz) as region files under `dir`, seen `ageMs` before now (per chunk `ageOf`
 * overrides it). Returns the chunk count.
 */
export function writeCache(dir: string, chunks: Iterable<[number, number]>, terrain: Terrain = 'natural', ageOf: (cx: number, cz: number) => number = () => 3_600_000, now = Date.now()): number {
  const regions = new Map<string, { rx: number; rz: number; chunks: Map<number, Uint8Array> }>();
  let n = 0;
  for (const [cx, cz] of chunks) {
    const rx = regionOf(cx);
    const rz = regionOf(cz);
    const k = `${rx},${rz}`;
    let r = regions.get(k);
    if (!r) regions.set(k, (r = { rx, rz, chunks: new Map() }));
    r.chunks.set(slotOf(cx, cz), encodeSummary(summaryOf(cx, cz, terrain, now - ageOf(cx, cz))));
    n++;
  }
  for (const r of regions.values()) writeRegionSync(dir, r.rx, r.rz, r.chunks);
  return n;
}

/** Every chunk of a rectangle (inclusive). */
export function* rect(cx0: number, cz0: number, cx1: number, cz1: number): Generator<[number, number]> {
  for (let cx = cx0; cx <= cx1; cx++) for (let cz = cz0; cz <= cz1; cz++) yield [cx, cz];
}

/** A flight's trail: a band `width` chunks wide from (0, 0) along a bent line, `length` chunks long. */
export function* trail(length: number, width = 21): Generator<[number, number]> {
  const seen = new Set<string>();
  for (let i = 0; i < length; i++) {
    const cx = i;
    const cz = Math.round(30 * Math.sin(i / 40));
    for (let d = -(width >> 1); d <= width >> 1; d++) {
      const k = `${cx},${cz + d}`;
      if (seen.has(k)) continue;
      seen.add(k);
      yield [cx, cz + d];
    }
  }
}
