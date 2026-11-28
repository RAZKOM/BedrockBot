// e2e (tag @bds), Track P6 (decision 0141, docs/map.md "Overview"): the map's overview on a real bot
// process with a cache of thousands of chunks it saw itself. The CLI (`--walk`, the panel on) is teleported
// over a grid of hops (OVERVIEW_HOPS x OVERVIEW_HOPS, 20 chunks apart, so each hop's view of 21 x 21
// chunks meets the next), then the overview of the whole area is fetched as the page does it zoomed out:
//   1. the index of the rect (every square that holds a chunk), then every square at the coarse level
//      (a batch at a time), then the fine level of the squares nearest the centre;
//   2. what it shows: the seen chunks (every hop's centre chunk, and none far outside the grid), the flat
//      world's grass at its height;
//   3. asked again with the vers it got: every square `same`, nothing rebuilt;
//   4. measured: the answer sizes (raw, and gzip level 6 as panel-map measures), the request times, the
//      server's build cost (the index's stats: chunks read, work, the longest slice), and the bot's
//      responsiveness meanwhile (/healthz polled every 25 ms: the longest wait is how long its thread
//      was held). Every answer stays under PANEL_BUDGETS.mapOverview.
// Env: PANEL_OVERVIEW_E2E_PORT (default a random port in 10370..10379), OVERVIEW_HOPS (default 5),
// P6_OUT (a file for the measurement lines), plus cache-truth.ts (CACHE_BDS_HOST / _PORT / _CONTAINER;
// any world works: a flat one shows grass everywhere). Needs BDS_E2E=1 and the truth pack.
import { appendFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MapOverviewAnswer, MapTilesAnswer } from '../../src/health/map/live.ts';
import { PANEL_BUDGETS } from '../../src/health/panel/budgets.ts';
import { mapDecodeSquare, mapSquareAt } from '../../src/health/panel/client/squares.ts';
import type { PaintPaletteEntry } from '../../src/health/panel/client/paint.ts';
import { MAP_OVERVIEW_PATH, OVERVIEW_BATCH_COARSE, OVERVIEW_BATCH_FINE } from '../../src/health/panel/shared.ts';
import { CACHE_CONTAINER, CACHE_HOST, CACHE_PORT, CACHE_TARGET, E2E, prepareServer, privateArea, sleep, uniqueName } from './cache-truth.ts';
import { until, waitOnline, type CoreCli } from './core-truth.ts';
import { connectObserver, panelClient, panelPort, quitPanelCli, startPanelCli, type Observer, type PanelCli } from './panel-e2e.ts';
import type { PveTruth } from './pve-truth.ts';

const panel = panelClient(panelPort(process.env.PANEL_OVERVIEW_E2E_PORT, 10370));
const { base: BASE, auth: AUTH } = panel;
const HOPS = Number(process.env.OVERVIEW_HOPS ?? 5);
const STEP = 20; // chunks between hops
const FEET_Y = Number(process.env.OVERVIEW_FEET_Y ?? -60);

describe.skipIf(!E2E)('@bds panel map overview (Track P6)', () => {
  const area = privateArea();
  const c0 = { cx: area.x >> 4, cz: area.z >> 4 };
  const hops: { cx: number; cz: number }[] = [];
  for (let i = 0; i < HOPS; i++) for (let j = 0; j < HOPS; j++) hops.push({ cx: c0.cx + i * STEP, cz: c0.cz + j * STEP });
  const lines: string[] = [];
  const note = (s: string): void => {
    lines.push(s);
    if (process.env.P6_OUT) appendFileSync(process.env.P6_OUT, `${s}\n`);
  };
  const palette: (PaintPaletteEntry | undefined)[] = [];
  let observer: Observer | undefined;
  let truth: PveTruth | undefined;
  let cli: CoreCli | undefined;
  let run: PanelCli | undefined;
  /** The whole grid in squares, with a square of margin. */
  const rect = (): string => [Math.floor(c0.cx / 32) - 1, Math.floor(c0.cz / 32) - 1, Math.floor((c0.cx + (HOPS - 1) * STEP) / 32) + 1, Math.floor((c0.cz + (HOPS - 1) * STEP) / 32) + 1].join(',');

  async function overview(q: Record<string, string>): Promise<{ a: MapOverviewAnswer; raw: number; gz: number; ms: number }> {
    const t0 = performance.now();
    const r = await fetch(`${BASE}${MAP_OVERVIEW_PATH}?${new URLSearchParams({ ...q, pal: String(palette.length) }).toString()}`, { headers: AUTH });
    expect(r.status).toBe(200);
    const text = await r.text();
    const ms = performance.now() - t0;
    const a = JSON.parse(text) as MapOverviewAnswer;
    a.palette.forEach((e, k) => (palette[a.palFrom + k] = e));
    return { a, raw: Buffer.byteLength(text), gz: gzipSync(text, { level: 6 }).length, ms };
  }

  /** /healthz every 25 ms while `fn` runs: the longest answer time is how long the bot's thread was held at most. */
  async function watched<T>(fn: () => Promise<T>): Promise<{ v: T; maxMs: number; n: number }> {
    let stop = false;
    let maxMs = 0;
    let n = 0;
    const poll = (async () => {
      while (!stop) {
        const t0 = performance.now();
        await fetch(`${BASE}/healthz`).catch(() => undefined);
        maxMs = Math.max(maxMs, performance.now() - t0);
        n++;
        await sleep(25);
      }
    })();
    try {
      const v = await fn();
      return { v, maxMs, n };
    } finally {
      stop = true;
      await poll;
    }
  }

  beforeAll(async () => {
    await prepareServer();
    observer = await connectObserver(uniqueName('PanelOv'), CACHE_TARGET, CACHE_CONTAINER);
    truth = observer.truth;
    run =startPanelCli(panel, { prefix: 'bot-e2e-panel-overview-', args: ['--walk'], name: uniqueName('PanelOvB'), target: { host: CACHE_HOST, port: CACHE_PORT } });
    cli = run.cli;
    await waitOnline(truth, cli.name);
    await panel.healthy();
  }, 120_000);

  afterAll(async () => {
    await quitPanelCli(panel, cli);
    await observer?.close().catch(() => undefined);
    run?.cleanup();
    console.log(`panel overview e2e (${HOPS} x ${HOPS} hops from chunk ${c0.cx} ${c0.cz}):\n  ${lines.join('\n  ')}`);
  }, 60_000);

  it('the bot sees a grid of hops: thousands of chunks in its cache', async () => {
    const t0 = Date.now();
    for (const h of hops) {
      const x = h.cx * 16 + 8;
      const z = h.cz * 16 + 8;
      await truth!.tp(cli!.name, { x: x + 0.5, y: FEET_Y, z: z + 0.5 }, 0, 0);
      // the hop's centre chunk summarised (a live tile there)
      await until(
        async () => {
          const a = await panel.get<MapTilesAnswer>(`/api/map/tiles?cid=ov&r=1&cx=${h.cx}&cz=${h.cz}&pal=0`);
          return a.tiles.some((t) => t.cx === h.cx && t.cz === h.cz && t.live) ? true : undefined;
        },
        30_000,
        `the chunk at hop ${h.cx} ${h.cz}`,
        500,
      );
      await sleep(1500); // the rest of the view arrives
    }
    note(`hops: ${hops.length} in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }, 900_000);

  it('zoomed out to the whole area: the index, every square at the coarse level, the fine level near the centre; under the budget, the bot responsive', async () => {
    // the index of the whole grid (the page asks it first)
    const idx = await overview({ lvl: '16', rect: rect() });
    const index = idx.a.index!;
    expect(index.length).toBeGreaterThan(0);
    note(`index: ${index.length} squares, ${idx.raw} B raw, ${idx.ms.toFixed(0)} ms`);
    // every square at the coarse level, a batch at a time, nearest the centre first
    const mid = { rx: (c0.cx + ((HOPS - 1) * STEP) / 2) / 32, rz: (c0.cz + ((HOPS - 1) * STEP) / 2) / 32 };
    const order = [...index].sort((p, q) => Math.hypot(p[0] - mid.rx, p[1] - mid.rz) - Math.hypot(q[0] - mid.rx, q[1] - mid.rz));
    const coarse = new Map<string, MapOverviewAnswer['squares'][number]>();
    const answers: { raw: number; gz: number; ms: number; n: number }[] = [];
    const w1 = await watched(async () => {
      let queue = order.map(([rx, rz]) => [rx, rz] as [number, number]);
      while (queue.length) {
        const part = queue.splice(0, OVERVIEW_BATCH_COARSE);
        const r = await overview({ lvl: '16', sq: part.map(([rx, rz]) => `${rx},${rz},-1`).join(';') });
        for (const s of r.a.squares) coarse.set(`${s.rx},${s.rz}`, s);
        answers.push({ raw: r.raw, gz: r.gz, ms: r.ms, n: r.a.squares.length });
        queue = [...queue, ...r.a.pending];
        if (r.a.pending.length >= part.length) await sleep(1000);
      }
    });
    const st1 = (await overview({ lvl: '16', rect: rect() })).a.stats!;
    let seen = 0;
    const ts = Date.now();
    const decoded = [...coarse.values()].map((s) => mapDecodeSquare(s, palette, ts));
    for (const d of decoded) for (let k = 0; k < 1024; k++) if (d.at[k]! > 0) seen++;
    const sum = (f: (a: (typeof answers)[number]) => number): number => answers.reduce((n, a) => n + f(a), 0);
    note(
      `coarse: ${coarse.size} squares, ${seen} chunks seen, ${answers.length} answers ${sum((a) => a.raw)} B raw, ${sum((a) => a.gz)} B gzip (largest ${Math.max(...answers.map((a) => a.gz))}), ` +
        `${sum((a) => a.ms).toFixed(0)} ms of requests (longest ${Math.max(...answers.map((a) => a.ms)).toFixed(0)}); ` +
        `server: ${st1.builds} builds, ${st1.chunks} chunks read, ${st1.buildMs} ms of work (${((st1.buildMs / Math.max(1, st1.chunks)) * 1000).toFixed(0)} us a chunk), longest slice ${st1.maxSliceMs} ms; ` +
        `/healthz meanwhile: ${w1.n} polls, longest ${w1.maxMs.toFixed(0)} ms`,
    );
    expect(seen).toBeGreaterThan(3000);
    for (const a of answers) expect(a.gz).toBeLessThan(PANEL_BUDGETS.mapOverview);
    // what it shows: every hop's centre chunk, the flat world's surface; nothing far outside the grid
    const at = (bx: number, bz: number) => {
      const d = decoded.find((q) => q.rx === Math.floor(bx / 512) && q.rz === Math.floor(bz / 512));
      return d ? mapSquareAt(d, bx, bz) : null;
    };
    for (const h of hops) expect(at(h.cx * 16 + 8, h.cz * 16 + 8), `hop ${h.cx} ${h.cz}`).not.toBeNull();
    const centre = at(hops[0]!.cx * 16 + 8, hops[0]!.cz * 16 + 8)!;
    note(`a hop's centre shows ${centre.name} at y ${centre.y}, seen ${((Date.now() - centre.at) / 1000).toFixed(0)} s ago, ${centre.live ? 'loaded now' : 'remembered'}`);
    expect(at((c0.cx - 40) * 16, (c0.cz - 40) * 16)).toBeNull();

    // the fine level of the squares nearest the centre
    const fine: { raw: number; gz: number; ms: number }[] = [];
    let fineN = 0;
    const w2 = await watched(async () => {
      let queue = order.slice(0, OVERVIEW_BATCH_FINE * 2).map(([rx, rz]) => [rx, rz] as [number, number]);
      while (queue.length) {
        const part = queue.splice(0, OVERVIEW_BATCH_FINE);
        const r = await overview({ lvl: '4', sq: part.map(([rx, rz]) => `${rx},${rz},-1`).join(';') });
        fineN += r.a.squares.length;
        fine.push({ raw: r.raw, gz: r.gz, ms: r.ms });
        queue = [...queue, ...r.a.pending];
        if (r.a.pending.length >= part.length) await sleep(1000);
      }
    });
    note(
      `fine: ${fineN} squares in ${fine.length} answers, ${fine.reduce((n, a) => n + a.raw, 0)} B raw, ${fine.reduce((n, a) => n + a.gz, 0)} B gzip (largest ${Math.max(...fine.map((a) => a.gz))}), longest request ${Math.max(...fine.map((a) => a.ms)).toFixed(0)} ms; /healthz longest ${w2.maxMs.toFixed(0)} ms`,
    );
    for (const a of fine) expect(a.gz).toBeLessThan(PANEL_BUDGETS.mapOverview);

    // asked again with what the page has: `same` for every square that did not change (the bot stands at the last hop: its square moves)
    const again = await overview({ lvl: '16', sq: order.slice(0, OVERVIEW_BATCH_COARSE).map(([rx, rz]) => `${rx},${rz},${coarse.get(`${rx},${rz}`)?.ver ?? -1}`).join(';') });
    const same = again.a.squares.filter((s) => s.same).length;
    note(`again: ${same} of ${again.a.squares.length} squares same, ${again.raw} B raw, ${again.ms.toFixed(0)} ms`);
    expect(same).toBeGreaterThanOrEqual(again.a.squares.length - 4);
    expect(w1.maxMs).toBeLessThan(500);
  }, 600_000);
});
