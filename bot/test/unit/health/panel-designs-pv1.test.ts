// Track PV1 (docs/dev/design.md "The panel's heavy work"): opening a design in the panel never holds the bot's event
// loop. DEMO1 on the Realm: a house's bill held it 20 s (the craft chain, craft-chain.test.ts) and a castle's view about
// a second; the Realm dropped the bot four times in a row. Here: the largest design (256 across on a 256 x 256 slice,
// over 300 000 cells) opened through the routes with the loop's longest gap measured, the answers kept and made once,
// and the answers the same bytes as the functions the main thread ran before.
import { mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { silentLogger } from '../../../src/log.ts';
import { DesignCommand, stockBill, type DesignHost } from '../../../src/chat/commands-design.ts';
import { billView, DesignsLive, designView, packView, viewBody } from '../../../src/health/panel/designs.ts';
import { DESIGN_BILL_PATH, DESIGN_VIEW_PATH } from '../../../src/health/panel/shared.ts';
import { StreamHub } from '../../../src/health/panel/stream.ts';
import { designPlaces, type DesignFile } from '../../../src/skills/build/design/answer.ts';
import { designBillOf } from '../../../src/skills/build/design/bom.ts';
import { resolveDesignConfig } from '../../../src/skills/build/design/config.ts';
import { designNeedNow, designParts, type DesignNeed } from '../../../src/skills/build/design/need.ts';
import { loadPresets, presetStructure } from '../../../src/skills/build/design/presets.ts';
import { readSite, snapshotSite } from '../../../src/skills/build/design/site.ts';
import { saveSite, saveVersion } from '../../../src/skills/build/design/versions.ts';
import type { SceneWorld } from '../skills/design-scenes.ts';
import { bigDesign, bigHills } from './big-design.ts';

const PRESETS = loadPresets().presets;

/** A task with a builder: its world, its stock, its bill of a design's need (BuildController's rule on a stock bill). */
function builderHost(dir: string, world: SceneWorld, stock: { carried: Map<string, number>; home: Map<string, number> }): DesignHost {
  const ofNeed = (n: DesignNeed) => designBillOf(n.need, stockBill(n.need, stock, (items) => items.filter((i) => i !== 'poppy')), n.blocksOf);
  return {
    config: resolveDesignConfig({}),
    dir,
    key: () => ({ state: 'unset' }),
    log: silentLogger,
    world: () => undefined,
    asker: () => undefined,
    waypoint: () => undefined,
    dimension: () => 0,
    stock: () => stock,
    canGet: () => [],
    bill: () => undefined,
    designBill: (d) => ofNeed(designNeedNow(world, designParts(d))),
    designWorld: () => world,
    designBillOfNeed: ofNeed,
    taken: () => false,
    presets: () => PRESETS,
    now: () => Date.now(),
  };
}

/** The large house as a design on the hills, its site kept; some of its cells already built in `world`. */
function house(dir: string, world: SceneWorld): DesignFile {
  const p = PRESETS.get('large_house')!;
  const t = presetStructure(p);
  const feet = { x: 100, y: 73, z: 100 };
  const slice = readSite(world, feet, 'south', { kind: 'surface', side: 48, depth: 12, up: 20 }, { centred: true });
  const ref = saveSite(dir, 'house', snapshotSite(slice));
  const d: DesignFile = {
    format: 'bedrockbot-design', version: 2, name: 'house', about: 'the large house', layers: t.layers, legend: t.legend, at: [94, 76, 96], rotation: 0, size: p.size, digs: [], site: [{ block: 'cobblestone', cells: [[94, 75, 96], [95, 75, 96], [96, 75, 96]] }], asked: { ...feet, facing: 'south', dimension: 0 },
    request: 'a large house', model: 'claude-fable-5-2', usd: 0.5, created: new Date().toISOString(), blocks: 782, siteBlocks: 3, rev: 1, slice: ref,
  };
  saveVersion(dir, d);
  // the first 200 cells built (their need is what is left)
  for (const b of designPlaces(d).slice(0, 200)) world.set(b.pos, b.name);
  return d;
}

const call = async (live: DesignsLive, url: string, zip = false): Promise<{ status: number; body: Buffer }> => {
  const out: { status: number; body: Buffer } = { status: 0, body: Buffer.alloc(0) };
  let done: () => void = () => undefined;
  const ended = new Promise<void>((r) => (done = r));
  const res = {
    headersSent: false,
    writeHead: (s: number) => {
      out.status = s;
    },
    end: (b?: string | Buffer) => {
      out.body = b === undefined ? Buffer.alloc(0) : Buffer.isBuffer(b) ? b : Buffer.from(b);
      done();
    },
  };
  expect(live.route()(url.split('?')[0]!, { method: 'GET', url, headers: zip ? { 'accept-encoding': 'gzip' } : {} } as never, res as never)).toBe(true);
  await ended;
  return out;
};

/** The longest the event loop went without running a 2 ms timer while `run` ran. */
async function longestGap(run: () => Promise<unknown>): Promise<number> {
  let last = performance.now();
  let worst = 0;
  const t = setInterval(() => {
    const now = performance.now();
    worst = Math.max(worst, now - last);
    last = now;
  }, 2);
  try {
    await run();
    await new Promise((r) => setTimeout(r, 10));
  } finally {
    clearInterval(t);
  }
  return worst;
}

describe('Track PV1: the Designs screen off the main thread', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'panel-pv1-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  it('the same answers as before: the bill and the view (plain and gzipped) byte for byte, the world read where the house is half built', async () => {
    const dir = join(tmp, 'same', 'build', 'designs');
    const world = bigHills();
    const d = house(dir, world);
    const stock = { carried: new Map([['oak_planks', 40]]), home: new Map([['cobblestone', 300], ['spruce_planks', 64]]) };
    const c = new DesignCommand(builderHost(dir, world, stock));
    const art = new Map<string, number>([['oak_planks', 0x9c7f4e], ['cobblestone', 0x7a7a7a]]);
    const colours = { load: () => Promise.resolve(), peek: (n: string) => art.get(n) ?? null };
    const live = new DesignsLive({ hub: new StreamHub({ boot: 'x' }), source: () => c, colours });
    try {
      // before PV1, on the main thread: the builder's bill, then the view with it
      const bom = billView(c, d, c.designBill(d));
      const before = packView(designView(dir, d, bom.total, (n) => colours.peek(n), bom));
      expect(bom.rows.find((r) => r.item === 'oak_planks')!.need).toBeLessThan(designParts(d).places.filter((b) => b.name === 'oak_planks').length); // (the built cells left out)
      const b = await call(live, `${DESIGN_BILL_PATH}?name=house`);
      expect(b.status).toBe(200);
      expect(b.body.toString('utf8')).toBe(`${JSON.stringify(bom)}\n`);
      const raw = await call(live, `${DESIGN_VIEW_PATH}?name=house`);
      expect(raw.body.equals(viewBody(before, false))).toBe(true);
      const zip = await call(live, `${DESIGN_VIEW_PATH}?name=house`, true);
      expect(gunzipSync(zip.body).equals(viewBody(before, false))).toBe(true);
      // a version that is not there, a design that is not there
      expect((await call(live, `${DESIGN_VIEW_PATH}?name=house&rev=4`)).status).toBe(404);
      expect(JSON.parse((await call(live, `${DESIGN_BILL_PATH}?name=nothing`)).body.toString('utf8'))).toEqual({ error: 'no design nothing' });
    } finally {
      live.stop();
    }
  });

  it('a design 256 across: its view and its bill never hold the event loop 100 ms; opened again: kept, at once', async () => {
    const dir = join(tmp, 'big', 'build', 'designs');
    const world = bigHills();
    const d = bigDesign(dir, 'citadel', world);
    expect(d.blocks + d.siteBlocks).toBeGreaterThan(300_000);
    const stock = { carried: new Map([['cobblestone', 640]]), home: new Map([['stone_bricks', 5000]]) };
    const c = new DesignCommand(builderHost(dir, world, stock));
    const live = new DesignsLive({ hub: new StreamHub({ boot: 'x' }), source: () => c });
    try {
      let view: { status: number; body: Buffer } = { status: 0, body: Buffer.alloc(0) };
      let bill: { status: number; body: Buffer } = { status: 0, body: Buffer.alloc(0) };
      const t0 = performance.now();
      const gap = await longestGap(async () => {
        [view, bill] = await Promise.all([call(live, `${DESIGN_VIEW_PATH}?name=citadel`, true), call(live, `${DESIGN_BILL_PATH}?name=citadel`)]);
      });
      const first = performance.now() - t0;
      if (process.env.PANEL_MEASURE) process.stdout.write(`pv1: citadel view + bill ${first.toFixed(0)} ms, the loop's longest gap ${gap.toFixed(0)} ms\n`);
      expect([view.status, bill.status]).toEqual([200, 200]);
      expect(gap).toBeLessThan(100);
      expect(live.stats).toMatchObject({ views: 1, bills: 1 });
      // again: the kept answers (the same bytes), no work
      const t1 = performance.now();
      const again = await call(live, `${DESIGN_VIEW_PATH}?name=citadel`, true);
      const bill2 = await call(live, `${DESIGN_BILL_PATH}?name=citadel`);
      expect(performance.now() - t1).toBeLessThan(50);
      expect(again.body.equals(view.body)).toBe(true);
      expect(bill2.body.equals(bill.body)).toBe(true);
      expect(live.stats).toMatchObject({ views: 1, bills: 1 });
    } finally {
      live.stop();
    }
  }, 240_000);

  it('two panels opening the same design make it once; a stock change makes the bill (and the view with it) again, a design change both', async () => {
    const dir = join(tmp, 'once', 'build', 'designs');
    const world = bigHills();
    house(dir, world);
    const stock = { carried: new Map([['oak_planks', 40]]), home: new Map<string, number>() };
    const c = new DesignCommand(builderHost(dir, world, stock));
    const live = new DesignsLive({ hub: new StreamHub({ boot: 'x' }), source: () => c });
    try {
      const [a, b, x] = await Promise.all([call(live, `${DESIGN_VIEW_PATH}?name=house`, true), call(live, `${DESIGN_VIEW_PATH}?name=house`, true), call(live, `${DESIGN_BILL_PATH}?name=house`)]);
      expect(a.body.equals(b.body)).toBe(true);
      expect(x.status).toBe(200);
      expect(live.stats).toMatchObject({ views: 1, bills: 1 });
      expect(live.stats.joined).toBeGreaterThanOrEqual(2);
      // the chests changed: the bill is made again, and the view that carries it
      stock.home.set('spruce_planks', 64);
      const b2 = JSON.parse((await call(live, `${DESIGN_BILL_PATH}?name=house`)).body.toString('utf8')) as { rows: { item: string; home: number }[] };
      expect(b2.rows.find((r) => r.item === 'spruce_planks')?.home).toBeGreaterThan(0);
      await call(live, `${DESIGN_VIEW_PATH}?name=house`, true);
      expect(live.stats).toMatchObject({ views: 2, bills: 2 });
      // the design's file changed (saved again, edited): both again
      const later = new Date(Date.now() + 5000);
      utimesSync(join(dir, 'house.json'), later, later);
      await call(live, `${DESIGN_VIEW_PATH}?name=house`, true);
      expect(live.stats).toMatchObject({ views: 3, bills: 3 });
    } finally {
      live.stop();
    }
  });
});
