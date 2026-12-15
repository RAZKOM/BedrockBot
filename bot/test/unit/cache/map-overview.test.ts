// decision 0141, docs/dev/map.md "Overview": the map's overview on the server. The light record
// decode (summary.ts decodeMapColumns) against the full one; the cache's region counter and its map reads
// (no planner region evicted); MapOverview: the pixels (the most common name, the mean y, the depth), never
// seen chunks, the ages, incremental rebuilds (only changed chunks read again), a stable ver, the fine level's
// LRU, the slices that yield, the index and its refresh, the batch and `same`; GET /api/map/overview through a
// HealthServer (gzip, 400s); and, measured on synthetic caches of thousands of chunks, the answer sizes and
// build times against the `mapOverview` budget (PANEL_MEASURE=1 prints them).
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { HealthServer } from '../../../src/connection/health.ts';
import { Metrics } from '../../../src/connection/metrics.ts';
import { GlobalPalette, MapBuilder, type MapColourSource } from '../../../src/health/map/data.ts';
import { MapLive } from '../../../src/health/map/live.ts';
import { MapOverview, T_UNSEEN } from '../../../src/health/map/overview.ts';
import { OverviewSquareSchema, type CompactTileJson, type OverviewSquareJson } from '../../../src/health/map/schema.ts';
import { PANEL_BUDGETS } from '../../../src/health/panel/budgets.ts';
import { mapDecodeSquare, mapSquareAt, mapSquarePixels } from '../../../src/health/panel/client/squares.ts';
import { MAP_OVERVIEW_PATH, OVERVIEW_BATCH_COARSE, OVERVIEW_BATCH_FINE } from '../../../src/health/panel/shared.ts';
import { StreamHub } from '../../../src/health/panel/stream.ts';
import { silentLogger } from '../../../src/log.ts';
import { WorldCache } from '../../../src/world/cache/index.ts';
import { decodeMapColumns, decodeSummary, encodeSummary, nextRev } from '../../../src/world/cache/summary.ts';
import { readRegion, slotOf } from '../../../src/world/cache/region.ts';
import { onFetchablePort } from '../health/panel-sse.ts';
import { cleanMapWorlds, rid, world3x3 } from './map-world.ts';
import { cleanOverviewDirs, heightAt, rect, summaryOf, tmpCacheDir, trail, writeCache } from './overview-world.ts';

const COLOURS: MapColourSource = { peek: (n) => (n === 'water' ? 0x2040c0 : n === 'grass_block' ? 0x5f9f35 : n === 'stone' ? 0x808080 : null), load: () => Promise.resolve() };
const show = (what: string): void => {
  if (process.env.PANEL_MEASURE) process.stdout.write(`overview: ${what}\n`);
};
const servers: HealthServer[] = [];
const lives: MapLive[] = [];
const hubs: StreamHub[] = [];
afterEach(async () => {
  for (const m of lives.splice(0)) m.stop();
  for (const h of hubs.splice(0)) h.close();
  for (const s of servers.splice(0)) await s.stop();
  cleanOverviewDirs();
  cleanMapWorlds();
});

function overviewOn(dir: string, o: { sliceMs?: number; keepFine?: number; refreshMs?: number } = {}) {
  const cache = new WorldCache({ dir, flushIntervalMs: 0, readOnly: true, logger: silentLogger });
  const palette = new GlobalPalette(COLOURS);
  const ov = new MapOverview({ cache: () => cache, palette, ...o });
  return { cache, palette, ov };
}

describe('decodeMapColumns (summary.ts): the overview reads a record without building the summary', () => {
  it('gives the same surface y, class and surface layer as the full decode, and throws on a bad record', () => {
    const rec = encodeSummary(summaryOf(3, -2, 'natural', 1_000));
    const full = decodeSummary(rec);
    const m = decodeMapColumns(rec);
    expect([m.cx, m.cz, m.updatedAt]).toEqual([3, -2, 1_000]);
    expect([...m.y]).toEqual([...full.surface().y]);
    expect([...m.cls]).toEqual([...full.surface().cls]);
    expect(m.surf!.names).toEqual(full.surf!.names);
    expect([...m.surf!.top.idx]).toEqual([...full.surf!.top.idx]);
    expect([...m.surf!.top.y]).toEqual([...full.surf!.top.y]);
    expect([...m.surf!.top.depth]).toEqual([...full.surf!.top.depth]);
    expect(() => decodeMapColumns(new Uint8Array([1, 2, 3]))).toThrow(/bad record|inflate/);
  });
});

describe('world cache: what the overview needs (Track P6)', () => {
  it('a region counter that moves with its chunks (load, block, unload), the regions on disk and in memory, and map reads that leave the region LRU alone', () => {
    const { cache, src, world } = world3x3();
    expect(cache.regionVersion(0, 0, 0)).toBeGreaterThan(0); // 4 of the 9 chunks load into region 0 0
    const v0 = cache.regionVersion(0, 0, 0);
    const vNeg = cache.regionVersion(0, -1, -1);
    src.emit('update_block', { position: { x: 3, y: -50, z: 3 }, block_runtime_id: rid('air'), flags: { _value: 3 }, layer: 0 });
    expect(cache.regionVersion(0, 0, 0)).toBe(v0 + 1);
    expect(cache.regionVersion(0, -1, -1)).toBe(vNeg);
    // live chunks are listed before anything is written
    expect(cache.mapRegions(0).sort((a, b) => a.rx - b.rx || a.rz - b.rz)).toEqual([
      { rx: -1, rz: -1 },
      { rx: -1, rz: 0 },
      { rx: 0, rz: -1 },
      { rx: 0, rz: 0 },
    ]);
    const m = cache.mapRegion(0, 0, 0);
    expect([...m.live.keys()].sort((a, b) => a - b)).toEqual([slotOf(0, 0), slotOf(1, 0), slotOf(0, 1), slotOf(1, 1)].sort((a, b) => a - b));
    cache.flushSync();
    expect(world).toBeDefined();
    // a fresh reader lists the files and reads a region without taking it into its LRU
    const fresh = new WorldCache({ dir: cache.dir, readOnly: true, logger: silentLogger });
    expect(fresh.mapRegions(0)).toHaveLength(4);
    expect(fresh.mapRegion(0, 0, 0).records.size).toBe(4);
    expect(fresh.info().regions).toBe(0);
  });
});

describe('MapOverview (health/map/overview.ts)', () => {
  it('pixels: the most common name of the columns, their mean y, a liquid by its depth; a chunk never seen stays blank; each chunk its age', async () => {
    const dir = tmpCacheDir();
    const now = Date.now();
    writeCache(dir, rect(0, 0, 3, 3), 'natural', (cx) => (cx === 0 ? 2 * 3_600_000 : 26 * 3_600_000), now);
    const { ov, palette } = overviewOn(dir);
    const a = await ov.answer(0, 4, [{ rx: 0, rz: 0, ver: -1 }], now);
    expect(a.pending).toEqual([]);
    const sq = a.squares[0]!;
    expect(() => OverviewSquareSchema.parse(sq)).not.toThrow();
    expect(sq.w).toBe(128);
    await palette.ready(0);
    const dec = mapDecodeSquare(sq, palette.entriesFrom(0), now);
    // pixel (0, 0) of the fine level = blocks 0..3 x 0..3: the expected most common name and mean y
    const names = new Map<string, number>();
    let ySum = 0;
    for (let z = 0; z < 4; z++) {
      for (let x = 0; x < 4; x++) {
        const h = heightAt(x, z);
        const n = h < 61 ? 'water' : h < 64 ? 'sand' : h > 82 ? 'snow' : h > 76 ? 'stone' : 'grass_block';
        names.set(n, (names.get(n) ?? 0) + 1);
        ySum += h < 61 ? 61 : h;
      }
    }
    const want = [...names].sort((p, q) => q[1] - p[1])[0]![0];
    const at = mapSquareAt(dec, 1, 2)!;
    expect(at.name).toBe(want);
    expect(Math.abs(at.y! - ySum / 16)).toBeLessThanOrEqual(1); // poppies lift a column by one
    expect(at.live).toBe(false);
    expect(Math.round((now - at.at) / 3_600_000)).toBe(2);
    expect(Math.round((now - mapSquareAt(dec, 16 * 3 + 1, 1)!.at) / 3_600_000)).toBe(26);
    // never seen: chunk 4 0 and beyond (transparent pixels), and the wire says so
    expect(mapSquareAt(dec, 16 * 4 + 1, 1)).toBeNull();
    const t = Buffer.from(sq.t!, 'base64');
    expect(t.readUInt16LE(slotOf(4, 0) * 2)).toBe(T_UNSEEN);
    const px = mapSquarePixels(dec, 'block', null, now);
    expect(px[(0 * 128 + 4 * 4) * 4 + 3]).toBe(0);
    expect(px[(0 * 128 + 1) * 4 + 3]).toBe(255);
    // the coarse level: one pixel a chunk, the same ages
    const c = (await ov.answer(0, 16, [{ rx: 0, rz: 0, ver: -1 }], now)).squares[0]!;
    expect(c.w).toBe(32);
    expect(() => OverviewSquareSchema.parse(c)).not.toThrow();
    const cd = mapDecodeSquare(c, palette.entriesFrom(0), now);
    expect(mapSquareAt(cd, 40, 5)!.name).not.toBeNull();
    expect(mapSquareAt(cd, 16 * 5, 5)).toBeNull();
  });

  it('a liquid pixel carries its mean depth; heights within 254 go as u8 offsets, wider apart as int16, and decode alike', async () => {
    const dir = tmpCacheDir();
    writeCache(dir, rect(0, 0, 31, 31), 'worst');
    const { ov, palette } = overviewOn(dir);
    const sq = (await ov.answer(0, 4, [{ rx: 0, rz: 0, ver: -1 }])).squares[0]!;
    expect(() => OverviewSquareSchema.parse(sq)).not.toThrow();
    expect(sq.d).toBeDefined();
    expect(sq.y8).toBeDefined(); // 16 random heights average out to a narrow range
    expect(sq.p!.length).toBe(60);
    const d = Buffer.from(sq.d!, 'base64');
    expect(Math.min(...d)).toBeGreaterThan(0);
    const steps = tmpCacheDir();
    writeCache(steps, rect(0, 0, 3, 3), 'steps');
    const s2 = (await overviewOn(steps).ov.answer(0, 16, [{ rx: 0, rz: 0, ver: -1 }])).squares[0]!;
    expect(() => OverviewSquareSchema.parse(s2)).not.toThrow();
    expect(s2.y).toBeDefined();
    expect(s2.y8).toBeUndefined();
    const dec = mapDecodeSquare(s2, palette.entriesFrom(0), Date.now());
    expect([mapSquareAt(dec, 0, 0)!.y, mapSquareAt(dec, 16, 0)!.y]).toEqual([-60, 300]);
  });

  it('rebuilds read only the chunks that changed, give the same ver for the same chunks, and keep the fine level of the most recent squares only', async () => {
    const dir = tmpCacheDir();
    writeCache(dir, rect(0, 0, 95, 31)); // squares 0..2 x 0, full
    const { cache, ov } = overviewOn(dir, { keepFine: 2, refreshMs: 0 });
    const want = (rx: number, ver = -1) => [{ rx, rz: 0, ver }];
    const a = (await ov.answer(0, 4, want(0))).squares[0]!;
    expect(ov.stats.chunks).toBe(1024);
    // nothing changed: asked again with its ver, `same` and nothing read
    const b = (await ov.answer(0, 4, want(0, a.ver))).squares[0]!;
    expect(b).toEqual({ rx: 0, rz: 0, lvl: 4, ver: a.ver, same: true });
    expect(ov.stats.chunks).toBe(1024);
    // two more fine squares: the first one's fine level is dropped (keepFine 2), its coarse level stays
    await ov.answer(0, 4, want(1));
    await ov.answer(0, 4, want(2));
    expect(ov.info()).toMatchObject({ squares: 3, fine: 2 });
    const c = (await ov.answer(0, 16, want(0, a.ver))).squares[0]!;
    expect(c.same).toBe(true); // the coarse level was kept
    expect(ov.stats.chunks).toBe(3 * 1024);
    // its fine level again: every chunk is read again, the ver is the same (the same chunks)
    const d = (await ov.answer(0, 4, want(0))).squares[0]!;
    expect(ov.stats.chunks).toBe(4 * 1024);
    expect(d.ver).toBe(a.ver);
    expect(d.n).toBe(a.n);
    // one chunk of square 0 rewritten on disk: a rebuild reads only that chunk again and the ver moves
    const r = readRegion(dir, 0, 0).chunks;
    r.set(slotOf(5, 5), encodeSummary(summaryOf(5, 5, 'worst', Date.now())));
    const { writeRegionSync } = await import('../../../src/world/cache/region.ts');
    writeRegionSync(dir, 0, 0, r);
    (cache as unknown as { regionVer: Map<number, number> }).regionVer.clear(); // a write by another process: force the counter
    const sq0 = (ov as unknown as { squares: Map<string, { srcVer: number }> }).squares.get('0:0,0')!;
    sq0.srcVer = 99;
    const e = (await ov.answer(0, 4, want(0, a.ver))).squares[0]!;
    expect(ov.stats.chunks).toBe(4 * 1024 + 1);
    expect(e.ver).not.toBe(a.ver);
  });

  it('a build yields to the event loop: the clock is checked after every chunk and a slice that reached sliceMs gives the loop a turn, so other work and timers run during a build', async () => {
    const dir = tmpCacheDir();
    writeCache(dir, rect(0, 0, 31, 31));
    // The event-loop turns a build gives away, counted by an immediate that re-arms itself (it runs once a
    // turn), not by the wall clock: a loaded machine makes chunks slower, never the count different.
    const turnsDuring = async (sliceMs: number) => {
      const { ov } = overviewOn(dir, { sliceMs });
      let turns = 0;
      let ticks = 0;
      let on = true;
      const spin = (): void => {
        if (!on) return;
        turns++;
        setImmediate(spin);
      };
      setImmediate(spin);
      const t = setInterval(() => ticks++, 1);
      const t0 = performance.now();
      await ov.answer(0, 4, [{ rx: 0, rz: 0, ver: -1 }], Date.now(), 60_000);
      const ms = performance.now() - t0;
      on = false;
      clearInterval(t);
      show(`one full square (1 024 chunks), sliceMs ${sliceMs}: ${ms.toFixed(0)} ms in all, ${ov.stats.buildMs.toFixed(0)} ms of work, longest slice ${ov.stats.maxSliceMs.toFixed(1)} ms, ${turns} turns and ${ticks} timer ticks meanwhile`);
      return { turns, ticks, chunks: ov.stats.chunks };
    };
    // sliceMs 0: every chunk reaches it, so the build yields after each of the 1 024 and the other work
    // runs between every two of them (the spin and the build alternate, one turn each)
    const each = await turnsDuring(0);
    expect(each.chunks).toBe(1024);
    expect(each.turns).toBeGreaterThanOrEqual(1024 - 2);
    expect(each.ticks).toBeGreaterThan(0); // a 1 ms timer fires inside a build of 1 024 turns
    // a sliceMs no build reaches: the build never yields, so the clock and nothing else decides the yields
    const never = await turnsDuring(3_600_000);
    expect(never.chunks).toBe(1024);
    expect(never.turns).toBeLessThanOrEqual(1);
  });

  it('the index: the squares of a rect that hold chunks (-1 before a build, then the ver); a changed square is rebuilt in the background once its refresh time has passed', async () => {
    const dir = tmpCacheDir();
    writeCache(dir, [
      [0, 0],
      [40, 3],
      [-70, -70],
    ]);
    const { ov } = overviewOn(dir, { refreshMs: 60_000 });
    expect(ov.index(0, { x0: -5, z0: -5, x1: 5, z1: 5 }).sort((p, q) => p[0] - q[0])).toEqual([
      [-3, -3, -1],
      [0, 0, -1],
      [1, 0, -1],
    ]);
    expect(ov.index(0, { x0: 0, z0: 0, x1: 0, z1: 0 })).toEqual([[0, 0, -1]]);
    const a = await ov.answer(0, 16, [{ rx: 0, rz: 0, ver: -1 }]);
    expect(ov.index(0, { x0: 0, z0: 0, x1: 0, z1: 0 })).toEqual([[0, 0, a.squares[0]!.ver]]);
    expect(ov.stats.builds).toBe(1);
    // the counter moved, but the last build is newer than refreshMs: no rebuild yet
    const sq = (ov as unknown as { squares: Map<string, { srcVer: number; builtAt: number }> }).squares.get('0:0,0')!;
    sq.srcVer = 42;
    ov.index(0, { x0: 0, z0: 0, x1: 0, z1: 0 });
    await new Promise((r) => setTimeout(r, 20));
    expect(ov.stats.builds).toBe(1);
    sq.builtAt -= 61_000;
    ov.index(0, { x0: 0, z0: 0, x1: 0, z1: 0 });
    await new Promise((r) => setTimeout(r, 50));
    expect(ov.stats.builds).toBe(2);
  });

  it('one answer carries a batch: the rest is pending; a square still building at the deadline is pending', async () => {
    const dir = tmpCacheDir();
    writeCache(dir, rect(0, 0, 32 * 8 - 1, 0)); // one row of chunks through 8 squares
    const { ov } = overviewOn(dir, { sliceMs: 1 });
    const want = Array.from({ length: 8 }, (_, rx) => ({ rx, rz: 0, ver: -1 }));
    const a = await ov.answer(0, 4, want);
    expect(a.squares).toHaveLength(OVERVIEW_BATCH_FINE);
    expect(a.pending).toEqual(want.slice(OVERVIEW_BATCH_FINE).map((w) => [w.rx, 0]));
    expect(OVERVIEW_BATCH_COARSE).toBeGreaterThan(OVERVIEW_BATCH_FINE);
    const big = tmpCacheDir();
    writeCache(big, rect(0, 0, 31, 31));
    const slow = overviewOn(big, { sliceMs: 1 }).ov;
    const b = await slow.answer(0, 4, [{ rx: 0, rz: 0, ver: -1 }], Date.now(), 0);
    expect(b.pending).toEqual([[0, 0]]);
    expect(b.squares).toEqual([]);
  });
});

describe('squares.ts: an overview square painted with the tiles rules', () => {
  const b64 = (b: Buffer): string => b.toString('base64');
  /** A coarse square: chunk 0 grass at y 64 seen `ageH` hours ago, chunk 1 at y 70, chunk 32 (south of 0) water 3 deep, chunk 2 loaded now, the rest never seen. */
  const sq = (ageH: number) => {
    const y8 = Buffer.alloc(1024, 255);
    y8[0] = 4;
    y8[1] = 10;
    y8[32] = 1;
    y8[2] = 4;
    const n = Buffer.alloc(1024, 255);
    n[0] = 0;
    n[1] = 0;
    n[2] = 0;
    n[32] = 1;
    const d = Buffer.alloc(1024, 0);
    d[32] = 3;
    const t = Buffer.alloc(2048);
    for (let k = 0; k < 1024; k++) t.writeUInt16LE(65535, 2 * k);
    for (const k of [0, 1, 32]) t.writeUInt16LE(ageH * 60, 2 * k);
    t.writeUInt16LE(0, 4);
    return { rx: 0, rz: 0, lvl: 16, ver: 1, w: 32, p: [0, 1], n: b64(n), yb: 60, y8: b64(y8), c: b64(Buffer.alloc(256, 0)), d: b64(d), t: b64(t) };
  };
  const palette = [
    { name: 'grass_block', rgb: '#5f9f35' },
    { name: 'water', rgb: '#3f76e4' },
  ];
  const at = (px: Uint8ClampedArray, i: number): number[] => [...px.subarray(i * 4, i * 4 + 4)];

  it('the freshness fade of each chunk, the relief to the north, liquids by depth, loaded chunks unfaded, never seen transparent; the class view', async () => {
    const { mapFade, mapMix, mapShade, mapWaterShade, MAP_PALE, mapHexRgb, mapClassColour, MAP_HIGH } = await import('../../../src/health/panel/client/paint.ts');
    const now = Date.now();
    const dec = mapDecodeSquare(sq(24), palette, now);
    const px = mapSquarePixels(dec, 'block', null, now);
    const grass = mapHexRgb('#5f9f35')!;
    const fade = mapFade(false, now - 24 * 3_600_000, now);
    expect(fade).toBeCloseTo(0.425, 2); // a day: 0.43
    expect(at(px, 0)).toEqual([...mapMix(grass, MAP_PALE, fade), 255]);
    // chunk 32 is south of chunk 0: water, shaded by its depth (not the relief)
    expect(at(px, 32)).toEqual([...mapMix(mapShade(mapHexRgb('#3f76e4')!, mapWaterShade(3, 0, 1)), MAP_PALE, fade), 255]);
    // chunk 2 is loaded now: no fade; its north is outside this square (no north square given): flat
    expect(at(px, 2)).toEqual([...grass, 255]);
    expect(at(px, 3)[3]).toBe(0); // never seen
    // a north square whose last row is lower: chunk 0 is lit like a rise
    const north = mapDecodeSquare({ ...sq(24), rz: -1 }, palette, now);
    north.ys[32 * 31 + 2] = 50;
    expect(at(mapSquarePixels(dec, 'block', north, now), 2)).toEqual([...mapShade(grass, MAP_HIGH), 255]);
    // the class view: the class colour by height
    expect(at(mapSquarePixels(dec, 'class', null, now), 2)).toEqual([...mapClassColour(0, 64), 255]);
    // older: paler
    const old = mapSquarePixels(mapDecodeSquare(sq(24 * 7), palette, now), 'block', null, now);
    expect(at(old, 0)[0]!).toBeGreaterThan(at(px, 0)[0]!);
  });
});

describe('GET /api/map/overview (MapLive)', () => {
  function setup() {
    const w = world3x3();
    const source = { world: w.world, cache: w.cache, server: 'test', colours: COLOURS };
    const hub = new StreamHub({ log: silentLogger });
    hubs.push(hub);
    const map = new MapLive({ hub, builder: new MapBuilder(source), source, colours: COLOURS, tickMs: 3_600_000 });
    lives.push(map);
    return { ...w, hub, map };
  }

  it('the index of a rect and the squares asked for, the palette from what the page has; live chunks are "loaded now"; bad queries are 400', async () => {
    const { map } = setup();
    const q = (o: Record<string, string>) => new URLSearchParams(o);
    const a = await map.overviewAnswer(q({ lvl: '4', rect: '-1,-1,0,0', sq: '0,0,-1', pal: '0' }));
    expect(a.index!.map((e) => [e[0], e[1]]).sort()).toEqual([
      [-1, -1],
      [-1, 0],
      [0, -1],
      [0, 0],
    ]);
    expect(a.squares).toHaveLength(1);
    const dec = mapDecodeSquare(a.squares[0]!, a.palette, a.ts);
    expect(mapSquareAt(dec, 4, 4)).toMatchObject({ name: 'stone', live: true });
    expect(mapSquareAt(dec, 17, 4)).toMatchObject({ name: 'water', live: true }); // chunk 1 0: water in its first 4 columns
    expect(mapSquareAt(dec, 21, 4)).toMatchObject({ name: 'stone', live: true });
    const coarse = await map.overviewAnswer(q({ lvl: '16', sq: '0,0,-1', pal: String(a.palFrom + a.palette.length) }));
    expect(coarse.palette).toEqual([]); // the page has them all
    expect(mapSquareAt(mapDecodeSquare(coarse.squares[0]!, a.palette, a.ts), 17, 4)).toMatchObject({ name: 'stone' }); // a pixel a chunk: the most common name
    expect(a.palette.map((p) => p.name)).toEqual(expect.arrayContaining(['stone', 'water']));
    await expect(map.overviewAnswer(q({ lvl: '8' }))).rejects.toThrow(/lvl/);
    await expect(map.overviewAnswer(q({ lvl: '4', rect: '0,0,500,0' }))).rejects.toThrow(/rect/);
    await expect(map.overviewAnswer(q({ lvl: '4', sq: '1,2' }))).rejects.toThrow(/sq/);
  });

  it('the route: gzip (off the bot thread), 400 on a bad query, 405 on POST', async () => {
    const { hub, map } = setup();
    const { server, port } = await onFetchablePort(
      () => {
        const s = new HealthServer({ port: 0, metrics: new Metrics(), log: silentLogger });
        s.use(hub.route());
        s.use(map.route());
        return s;
      },
      (s) => s.start(),
      (s) => s.stop(),
    );
    servers.push(server);
    const base = `http://127.0.0.1:${port}${MAP_OVERVIEW_PATH}`;
    const ok = await fetch(`${base}?lvl=4&rect=-1,-1,0,0&sq=0,0,-1;-1,-1,-1`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-encoding')).toBe('gzip');
    const body = (await ok.json()) as { squares: OverviewSquareJson[] };
    expect(body.squares).toHaveLength(2);
    expect((await fetch(`${base}?lvl=3`)).status).toBe(400);
    expect((await fetch(`${base}?lvl=4`, { method: 'POST' })).status).toBe(405);
  });
});

describe('measured: the overview over thousands of chunks (synthetic caches; PANEL_MEASURE=1 prints)', () => {
  /** A whole-area view: the index, then every square at the coarse level, then the fine level of the batch nearest the centre. */
  async function measure(what: string, dir: string, chunks: number) {
    const { ov, palette } = overviewOn(dir);
    const idx = ov.index(0, { x0: -80, z0: -80, x1: 79, z1: 79 });
    const all = idx.map(([rx, rz]) => ({ rx, rz, ver: -1 }));
    const t0 = performance.now();
    let coarseRaw = 0;
    let coarseGz = 0;
    let coarseMax = 0;
    let answers = 0;
    for (let i = 0; i < all.length; i += OVERVIEW_BATCH_COARSE) {
      const a = await ov.answer(0, 16, all.slice(i, i + OVERVIEW_BATCH_COARSE), Date.now(), 120_000);
      await palette.ready(0);
      const text = JSON.stringify({ ...a, palFrom: 0, palette: palette.entriesFrom(0) });
      const gz = gzipSync(text, { level: 6 }).length;
      coarseRaw += text.length;
      coarseGz += gz;
      coarseMax = Math.max(coarseMax, gz);
      answers++;
    }
    const coarseMs = performance.now() - t0;
    const coarseWork = ov.stats.buildMs;
    const t1 = performance.now();
    const fine = await ov.answer(0, 4, all.slice(0, OVERVIEW_BATCH_FINE), Date.now(), 120_000);
    const fineMs = performance.now() - t1;
    const fineText = JSON.stringify(fine);
    const fineGz = gzipSync(fineText, { level: 6 }).length;
    const idxBytes = JSON.stringify({ index: idx }).length;
    show(
      `${what}: ${chunks} chunks in ${idx.length} squares; index ${idxBytes} B; coarse: ${answers} answers ${coarseRaw} B raw, ${coarseGz} B gzip (largest ${coarseMax}), built in ${coarseMs.toFixed(0)} ms (${coarseWork.toFixed(0)} ms of work, ${((coarseWork / chunks) * 1000).toFixed(1)} us a chunk, longest slice ${ov.stats.maxSliceMs.toFixed(1)} ms); ` +
        `fine: ${fine.squares.length} squares ${fineText.length} B raw, ${fineGz} B gzip, ${fineMs.toFixed(0)} ms (the coarse build already read them); memory ${ov.info().approxBytes} B`,
    );
    return { coarseMax, fineGz, coarseRaw, fineRaw: fineText.length, chunks, squares: idx.length };
  }

  it('a flight trail of about 8 000 chunks and a 4 096-chunk block of natural terrain: every answer under the mapOverview budget', async () => {
    const trailDir = tmpCacheDir();
    const n1 = writeCache(trailDir, trail(400, 21));
    const t = await measure('trail (natural)', trailDir, n1);
    const blockDir = tmpCacheDir();
    const n2 = writeCache(blockDir, rect(-32, -32, 31, 31));
    const b = await measure('block (natural)', blockDir, n2);
    for (const m of [t, b]) {
      expect(m.coarseMax).toBeLessThan(PANEL_BUDGETS.mapOverview);
      expect(m.fineGz).toBeLessThan(PANEL_BUDGETS.mapOverview);
    }
  }, 120_000);

  it('the worst case (random names, heights and liquid everywhere) is measured, not budgeted: it does not compress', async () => {
    const dir = tmpCacheDir();
    const n = writeCache(dir, rect(0, 0, 63, 63), 'worst');
    const w = await measure('worst', dir, n);
    expect(w.fineRaw).toBeLessThan(6 * 160_000); // a fine square is at most about 150 KB of JSON
  }, 120_000);
});


describe('Track RF25: the map stream over a scanned disc of radius 1024 (RC26: a 359 700-byte message after a zoom out)', () => {
  /** A fake hub with one client: what the `map` topic publishes, as sent. */
  function fakeHub() {
    const sent: string[] = [];
    const hub = {
      topic: (name: string) => ({ name, publish: (v: unknown) => (name === 'map' ? sent.push(JSON.stringify(v)) : undefined), publishTo: () => undefined, refresh: () => undefined }),
      stats: () => ({ clients: 1 }),
    } as unknown as StreamHub;
    return { hub, sent };
  }
  const disc = function* (r: number): Generator<[number, number]> {
    const n = Math.ceil(r / 16) + 1;
    for (let cx = -n; cx <= n; cx++) for (let cz = -n; cz <= n; cz++) if (Math.hypot(cx * 16 + 8, cz * 16 + 8) <= r) yield [cx, cz];
  };
  const q = (o: Record<string, string | number>) => new URLSearchParams(Object.entries(o).map(([k, v]): [string, string] => [k, String(v)]));

  it('a zoom out from 1:1 to 1:16: the windows fetched are not sent again on the stream; the 1:16 overview answers stay under their budget', async () => {
    const dir = tmpCacheDir();
    const chunks = writeCache(dir, disc(1024), 'natural', (cx, cz) => 60_000 + ((cx * 7 + cz * 13) & 63) * 3_600_000);
    expect(chunks).toBeGreaterThan(12_800);
    const cache = new WorldCache({ dir, flushIntervalMs: 0, readOnly: true, logger: silentLogger });
    const source = { cache, colours: COLOURS };
    const { hub, sent } = fakeHub();
    const map = new MapLive({ hub, builder: new MapBuilder(source), source, colours: COLOURS, tickMs: 3_600_000 });
    lives.push(map);
    // the page zooms out round the bot: each window an incremental fetch (only the tiles new to it), then a tick
    let rev = -1;
    let win: string | undefined;
    let pal = 0;
    const fetched: number[] = [];
    for (const r of [2, 4, 8, 16]) {
      const a = await map.tilesAnswer(q({ cid: 'phone', r, cx: 11, cz: -5, pal, ...(win ? { since: rev, win } : {}) }));
      fetched.push(JSON.stringify(a).length);
      pal += a.palette.length;
      rev = a.rev;
      win = [a.window.cx0, a.window.cz0, a.window.cx1, a.window.cz1].join(',');
      await map.tick();
    }
    // the coarse level (1:16): the overview's index of the disc, then its squares in batches
    const idx = await map.overviewAnswer(q({ lvl: 16, rect: '-3,-3,2,2', pal }));
    const all = idx.index!.map(([rx, rz]) => `${rx},${rz},-1`);
    const answers: number[] = [];
    for (let i = 0; i < all.length; i += OVERVIEW_BATCH_COARSE) answers.push(gzipSync(JSON.stringify(await map.overviewAnswer(q({ lvl: 16, sq: all.slice(i, i + OVERVIEW_BATCH_COARSE).join(';'), pal })))).length);
    await map.tick();
    const tiles = sent.reduce((n, m) => n + ((JSON.parse(m) as { tiles?: unknown[] }).tiles?.length ?? 0), 0);
    show(`RF25 disc r=1024: ${chunks} chunks; tile fetches ${fetched.join(', ')} B; stream ${sent.length} messages, ${tiles} tiles, largest ${Math.max(0, ...sent.map((m) => m.length))} B; overview 1:16 ${all.length} squares in ${answers.length} answers, gzip ${answers.join(', ')} B`);
    // before: the r=16 window (1089 tiles, about 330 B each) went out once more as "changed": 359 700 B
    expect(tiles).toBe(0);
    for (const m of sent) expect(m.length).toBeLessThan(PANEL_BUDGETS.mapMessage);
    for (const g of answers) expect(g).toBeLessThan(PANEL_BUDGETS.mapOverview);
  }, 120_000);

  it('a whole window changed at once (a teleport scan in view) goes out in parts under the budget, rev held until the last', async () => {
    const dir = tmpCacheDir();
    writeCache(dir, disc(300));
    const cache = new WorldCache({ dir, flushIntervalMs: 0, readOnly: true, logger: silentLogger });
    const source = { cache, colours: COLOURS };
    const real = new MapBuilder(source);
    // the r=16 window's 1089 tiles (fetched once for their compact form), then all of them "changed" at once
    const { hub, sent } = fakeHub();
    let changed: CompactTileJson[] = [];
    const builder = Object.assign(Object.create(real) as MapBuilder, { tiles: () => changed.splice(0) });
    const map = new MapLive({ hub, builder, source, colours: COLOURS, tickMs: 3_600_000 });
    lives.push(map);
    const a = await new MapLive({ hub: fakeHub().hub, builder: real, source, colours: COLOURS, tickMs: 3_600_000 }).tilesAnswer(q({ r: 16, cx: 0, cz: 0, pal: 0 }));
    const window = a.window;
    map.touch('phone', window);
    await map.tick(); // the chain starts
    const first = JSON.parse(sent.at(-1) ?? '{"rev":-1}') as { rev: number };
    changed = [...a.tiles];
    const total = changed.reduce((n, t) => n + JSON.stringify(t).length, 0);
    expect(total).toBeGreaterThan(PANEL_BUDGETS.mapMessage * 2);
    nextRev();
    sent.length = 0;
    // one message a tick (a second) until the window is whole
    for (let i = 0; i < 60 && (sent.length === 0 || (JSON.parse(sent.at(-1)!) as { from: number; rev: number }).rev === (JSON.parse(sent.at(-1)!) as { from: number }).from); i++) await map.tick();
    const msgs = sent.map((m) => JSON.parse(m) as { from: number; rev: number; tiles?: CompactTileJson[] });
    show(`RF25 parts: ${a.tiles.length} tiles of ${total} B in ${msgs.length} messages of ${sent.map((m) => m.length).join(', ')} B`);
    expect(msgs.length).toBeGreaterThanOrEqual(Math.ceil(total / PANEL_BUDGETS.mapMessage));
    for (const m of sent) expect(m.length).toBeLessThanOrEqual(PANEL_BUDGETS.mapMessage);
    // every tile once; the parts keep rev = from (a page's rev stays where its window is whole), the last moves it on
    const keys = msgs.flatMap((m) => (m.tiles ?? []).map((t) => `${t.cx},${t.cz}`));
    expect(keys.length).toBe(a.tiles.length);
    expect(new Set(keys).size).toBe(a.tiles.length);
    const last = msgs.length - 1;
    msgs.forEach((m, i) => {
      expect(m.from).toBe(msgs[0]!.from);
      if (i < last) expect(m.rev).toBe(m.from);
    });
    expect(msgs[0]!.from).toBeGreaterThanOrEqual(first.rev);
    expect(msgs[last]!.rev).toBeGreaterThan(msgs[last]!.from);
    expect(map.stats.parts).toBe(last);
  }, 120_000);
});
