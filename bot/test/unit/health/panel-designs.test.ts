// decision 0170 addendum, docs/panel.md "Designs", docs/dev/design.md "The 3D view": the Designs screen's data (the
// `designs` topic, GET /api/designs, GET /api/designs/view: a design's version with its kept ground and what changed,
// a preset), their byte budgets on the worst cases (40 designs; the large house on a 48 x 48 slice), three.js served
// from the installed package (and the page's one dynamic import), the blocks' shapes and colours, the 3D view's pure
// half (scene.ts), and the screen on the fake DOM: the lists, a view, an owner's change, copy and build. Decision 0170
// addendum 5: a castle's view (about 100 000 blocks on a 192 x 192 slice) packed within the same budget, read back
// cell for cell, and the cells closed in on six sides left out of the drawing.
import { gunzipSync } from 'node:zlib';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { silentLogger } from '../../../src/log.ts';
import { DesignCommand, type DesignHost } from '../../../src/chat/commands-design.ts';
import { ENTRY_MODULE, loadClientModules, vendorImport } from '../../../src/health/panel/assets.ts';
import { PANEL_BUDGETS } from '../../../src/health/panel/budgets.ts';
import { boxGeometry, cellEdges, factsLine, focusBox, markKinds, mix, sceneCells, unpackCells, unpackView } from '../../../src/health/panel/client/scene.ts';
import { swapChoices } from '../../../src/health/panel/client/bom.ts';
import { diffJson, type Json } from '../../../src/health/panel/client/delta.ts';
import { brokenRow, DesignsLive, designRow, packCells, packView, PACK_FROM, TERRAIN_MAX, terrainCells, TOPIC_DESIGNS, viewBody } from '../../../src/health/panel/designs.ts';
import { colourOf, shapeOf } from '../../../src/health/panel/designshapes.ts';
import { renderPanelPage } from '../../../src/health/panel/page.ts';
import { liteState } from '../../../src/health/panel/state.ts';
import { DESIGN_BILL_PATH, DESIGN_VIEW_PATH, DESIGNS_PATH, DESIGNS_POLL_MS, THREE_DIR, THREE_FILES, THREE_VERSION, THREE_URL, VIEW_KIND_CHARS, type DesignBillView, type DesignsSummary, type DesignView, type ViewKind, type WireView } from '../../../src/health/panel/shared.ts';
import { StreamHub } from '../../../src/health/panel/stream.ts';
import { installedThreeVersion, vendorRoute } from '../../../src/health/panel/vendor.ts';
import { parseAnswer, placeAnswer, siteGroups, type DesignFile } from '../../../src/skills/build/design/answer.ts';
import { checkDesign } from '../../../src/skills/build/design/check.ts';
import { resolveDesignConfig } from '../../../src/skills/build/design/config.ts';
import { loadPresets, presetStructure } from '../../../src/skills/build/design/presets.ts';
import { readSite, snapshotSite, type SitePlan } from '../../../src/skills/build/design/site.ts';
import { addSpend, scanDesigns, spendFile } from '../../../src/skills/build/design/store.ts';
import { saveSite, saveVersion } from '../../../src/skills/build/design/versions.ts';
import { MAP_COLOURS } from '../../../src/skills/build/mapart.ts';
import { SceneWorld } from '../skills/design-scenes.ts';
import { answer, flush, runPage, type FakeEl } from './panel-dom.ts';
import { fullState } from './panel-fixtures.ts';

const PRESETS = loadPresets().presets;
const show = (what: string, n: number, budget: number): void => {
  if (process.env.PANEL_MEASURE) process.stdout.write(`panel budget: ${what} ${n} bytes (budget ${budget})\n`);
};
const long = (head: string, n: number): string => `${head} ${'x'.repeat(Math.max(0, n - head.length - 1))}`;

/** Hills with caves, ores and water, so the ground of a 48 x 48 slice shows as much as it can. */
function hills(): SceneWorld {
  const h = (x: number, z: number): number => 70 + Math.round(4 * Math.sin(x / 5) + 3 * Math.cos(z / 4) + 2 * Math.sin((x + z) / 3));
  return new SceneWorld((x, y, z) => {
    const top = h(x, z);
    if (y > top) return y <= 66 ? 'water' : 'air';
    if ((x * 7 + y * 13 + z * 3) % 29 === 0 && y < top - 2) return 'air'; // pockets
    if (y === top) return 'grass_block';
    if (y >= top - 3) return 'dirt';
    if ((x + y * 5 + z * 11) % 37 === 0) return 'coal_ore';
    if ((x * 3 + y + z * 5) % 41 === 0) return 'iron_ore';
    return y % 9 === 0 ? 'andesite' : 'stone';
  });
}

/** The worst ground for the view: stone with a pocket at every other cell, of many kinds (the ground's cap is reached). */
function sponge(): SceneWorld {
  const kinds = ['stone', 'andesite', 'diorite', 'granite', 'deepslate', 'tuff', 'coal_ore', 'iron_ore', 'copper_ore', 'gravel', 'dirt', 'clay'];
  return new SceneWorld((x, y, z) => (y > 74 ? 'air' : (x + y + z) % 2 === 0 ? 'air' : kinds[Math.abs(x * 7 + y * 3 + z * 5) % kinds.length]));
}

/** A design of a preset at `at` (the large house: 782 blocks), its site kept from a 48 x 48 slice of the hills. */
function presetDesign(dir: string, name: string, preset: string, rev: number, o: Partial<DesignFile> = {}, world: SceneWorld = hills(), plan: SitePlan = { kind: 'surface', side: 48, depth: 12, up: 20 }): DesignFile {
  const p = PRESETS.get(preset)!;
  const t = presetStructure(p);
  const feet = { x: 100, y: 72, z: 100 };
  const slice = readSite(world, feet, 'south', plan, { centred: true });
  const ref = saveSite(dir, name, snapshotSite(slice));
  const d: DesignFile = {
    format: 'bedrockbot-design', version: 2, name, about: long(`the ${preset}`, 160), layers: t.layers, legend: t.legend, at: [94, 71, 96], rotation: 0, size: p.size, digs: [], site: [{ block: 'cobblestone', cells: [[94, 70, 96], [95, 70, 96], [96, 70, 96]] }], asked: { x: feet.x, y: feet.y, z: feet.z, facing: 'south', dimension: 0 },
    request: long('a large house', 200), model: 'claude-fable-5-2', usd: 0.5741, created: new Date(Date.now() - 3_600_000).toISOString(), blocks: 782, siteBlocks: 3, rev, slice: ref, ...o,
  };
  saveVersion(dir, d);
  return d;
}

function host(dir: string | undefined): DesignHost {
  return {
    config: resolveDesignConfig({}),
    dir,
    key: () => ({ state: 'unset' }),
    log: silentLogger,
    world: () => undefined,
    asker: () => undefined,
    waypoint: () => undefined,
    dimension: () => 0,
    stock: () => ({ carried: new Map(), home: new Map() }),
    canGet: () => [],
    bill: () => undefined,
    taken: () => false,
    presets: () => PRESETS,
    now: () => Date.now(),
  };
}

const call = async (live: DesignsLive, url: string, zip = false): Promise<{ status: number; body: string; head: Record<string, unknown> }> => {
  const out = { status: 0, body: '', head: {} as Record<string, unknown> };
  let done: () => void = () => undefined;
  const ended = new Promise<void>((r) => (done = r));
  const res = {
    headersSent: false,
    writeHead: (s: number, h?: Record<string, unknown>) => {
      out.status = s;
      out.head = h ?? {};
    },
    end: (b?: string | Buffer) => {
      out.body = b === undefined ? '' : Buffer.isBuffer(b) ? (zip ? gunzipSync(b).toString('utf8') : b.toString('utf8')) : b;
      done();
    },
  };
  const hit = live.route()(url.split('?')[0]!, { method: 'GET', url, headers: zip ? { 'accept-encoding': 'gzip, br' } : {} } as never, res as never);
  expect(hit).toBe(true);
  await ended;
  return out;
};

describe('the designs topic and GET /api/designs', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'panel-designs-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  it('the lists, the month, a call in flight and the last one; 40 designs within the budget; a delta', () => {
    const dir = join(tmp, 'w', 'build', 'designs');
    for (let i = 0; i < TOPIC_DESIGNS + 2; i++) presetDesign(dir, `design_number_${String(i).padStart(2, '0')}_with_a_long_name`.slice(0, 40), 'large_house', 1, { created: new Date(Date.now() - i * 60_000).toISOString() });
    addSpend(spendFile(dir), 3.25, Date.now());
    const c = new DesignCommand(host(dir));
    // the last call's line at its longest (600 characters)
    (c as unknown as { ended: unknown }).ended = { at: Date.now() - 5000, ok: true, kind: 'change', name: 'design_number_00_with_a_long_name', rev: 2, line: long('design design_number_00_with_a_long_name v2 (from v1):', 600), usd: 0.4123 };
    const hub = new StreamHub({ boot: 'x' });
    const live = new DesignsLive({ hub, source: () => c });
    const s = live.summary();
    expect([s.on, s.designs.length, s.presets.length, s.month]).toEqual([true, TOPIC_DESIGNS, PRESETS.size, { usd: 3.25, calls: 1, budget: 40 }]);
    expect(s.designs[0]).toMatchObject({ rev: 1, revs: 1, size: [13, 18, 11], blocks: 782, site: 3, kinds: expect.any(Number) as number });
    expect(s.designs[0]!.top.length).toBe(3);
    expect(s.presets.find((p) => p.name === 'underground_house')).toMatchObject({ ground: 'buried', items: 206 });
    const n = Buffer.byteLength(JSON.stringify({ snap: s }));
    show(`designs snapshot (${TOPIC_DESIGNS} designs, ${PRESETS.size} presets)`, n, PANEL_BUDGETS.designs);
    expect(n).toBeLessThan(PANEL_BUDGETS.designs);
    // a call in flight: the seconds and the round move, nothing else
    (c as unknown as { busy: unknown }).busy = { kind: 'change', name: 'hut', words: long('add a chimney', 400), t0: Date.now() - 41_000, round: 1 };
    const busy = live.summary();
    expect(busy.busy).toMatchObject({ kind: 'change', name: 'hut', secs: 41, round: 1 });
    expect(busy.busy!.words.length).toBe(200);
    const d = Buffer.byteLength(JSON.stringify({ d: diffJson(s as unknown as Json, busy as unknown as Json) }));
    // a design saved: its row first, the last call's line (the worst delta)
    const saved = { ...busy, busy: null, last: { ...busy.last!, secs: 0, line: long('design big v3 (from v2):', 600) }, designs: [{ ...busy.designs[0]!, name: 'a_new_design_with_the_longest_name_ok', rev: 3, revs: 3, ask: long('add', 160), about: long('a', 160) }, ...busy.designs.slice(0, -1)] };
    const d2 = Buffer.byteLength(JSON.stringify({ d: diffJson(busy as unknown as Json, saved as unknown as Json) }));
    show('designs delta (a design saved)', d2, PANEL_BUDGETS.designsDelta);
    expect(d2).toBeLessThan(PANEL_BUDGETS.designsDelta);
    show('designs delta (a call starts)', d, PANEL_BUDGETS.designsDelta);
    expect(d).toBeLessThan(PANEL_BUDGETS.designsDelta);
    live.stop();
    hub.close();
  });

  it('no `!design` in the task, or no designs folder: off, the presets still listed', () => {
    const hub = new StreamHub({ boot: 'x' });
    expect(new DesignsLive({ hub, source: () => undefined }).summary()).toEqual({ on: false, month: null, busy: null, last: null, designs: [], presets: [], stock: 0 });
    hub.close();
    const hub2 = new StreamHub({ boot: 'x' });
    const off = new DesignsLive({ hub: hub2, source: () => new DesignCommand(host(undefined)) }).summary();
    expect([off.on, off.presets.length]).toEqual([false, PRESETS.size]);
    hub2.close();
  });

  it('Track PH1: a file that cannot be opened is listed with why, and never hides the others', () => {
    const dir = join(tmp, 'broken', 'build', 'designs');
    presetDesign(dir, 'castle', 'large_house', 1);
    writeFileSync(join(dir, 'half.json'), '{"format":"bedrockbot-design","layers":[[');
    writeFileSync(join(dir, 'notes.json'), '{"a":1}\n');
    writeFileSync(join(dir, 'Bad Name.json'), '{}\n');
    writeFileSync(join(dir, 'readme.txt'), 'not a json file: not listed\n');
    const c = new DesignCommand(host(dir));
    const hub = new StreamHub({ boot: 'x' });
    const live = new DesignsLive({ hub, source: () => c });
    const s = live.summary();
    expect(s.designs.map((d) => [d.name, d.broken ?? null])).toEqual([
      ['castle', null],
      ['Bad Name', 'its file name is no design name'],
      ['half', 'the file is not JSON (cut short or damaged)'],
      ['notes', 'the file is not a design this bot reads'],
    ]);
    expect(s.designs[0]).toMatchObject({ blocks: 782, revs: 1 });
    expect(s.designs[1]).toEqual(brokenRow('Bad Name', 'its file name is no design name'));
    // the store's own list is the designs alone (`!design list`)
    expect(scanDesigns(dir).designs.map((d) => d.name)).toEqual(['castle']);
    live.stop();
    hub.close();
  });

  it('a design the command saves or makes current refreshes the topic (one refresh for a burst)', async () => {
    const dir = join(tmp, 'r', 'build', 'designs');
    presetDesign(dir, 'hut', 'starter_house', 1);
    const c = new DesignCommand(host(dir));
    const hub = new StreamHub({ boot: 'x' });
    const live = new DesignsLive({ hub, source: () => c });
    const lines: string[] = [];
    presetDesign(dir, 'hut', 'large_house', 2, { from: 1, change: 'bigger' });
    await c.run({ sender: { kind: 'player', name: 'O', xuid: '1' }, args: ['use', 'hut', 'v1'], reply: (m) => lines.push(m) });
    await c.run({ sender: { kind: 'player', name: 'O', xuid: '1' }, args: ['use', 'hut', 'v2'], reply: (m) => lines.push(m) });
    await new Promise((r) => setTimeout(r, 300));
    expect(live.stats.refreshes).toBe(1);
    expect(live.summary().designs[0]).toMatchObject({ name: 'hut', rev: 2, revs: 2 });
    live.stop();
    hub.close();
  });
});

describe('GET /api/designs/view', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'panel-view-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  it('a version: its blocks by kind, its site work, the kept ground, what changed from the version before, its versions; within the budget', async () => {
    const dir = join(tmp, 'a', 'build', 'designs');
    presetDesign(dir, 'big', 'large_house', 1);
    const v2 = presetDesign(dir, 'big', 'large_house', 2, { from: 1, change: 'a chimney', layers: [...presetStructure(PRESETS.get('large_house')!).layers, ['Z............']], legend: { ...presetStructure(PRESETS.get('large_house')!).legend, Z: 'cobblestone' }, size: [13, 19, 11], blocks: 783 });
    const c = new DesignCommand(host(dir));
    const hub = new StreamHub({ boot: 'x' });
    const live = new DesignsLive({ hub, source: () => c, colours: { load: () => Promise.resolve(), peek: (n) => (n === 'stone_bricks' ? 0x123456 : undefined) } });
    const r = await call(live, `${DESIGN_VIEW_PATH}?name=big`, true);
    expect(r.status).toBe(200);
    expect(r.head['content-encoding']).toBe('gzip');
    const v = JSON.parse(r.body) as DesignView;
    expect([v.kind, v.name, v.rev, v.ask, v.versions.map((x) => [x.rev, x.current])]).toEqual(['design', 'big', 2, 'a chimney', [[1, false], [2, true]]]);
    expect(v.blocks.length / 4).toBe(783);
    expect(v.site.length / 4).toBe(3);
    expect(v.diff).toMatchObject({ from: 1, text: '1 block added' });
    expect(v.diff!.added.length).toBe(3);
    // every cell inside the frame; the kinds: shapes and colours (the art's where the map art table has none)
    for (const list of [v.blocks, v.site, v.terrain!]) for (let i = 0; i < list.length; i += 4) for (let a = 0; a < 3; a++) expect(list[i + a]! >= 0 && list[i + a]! < v.size[a]!).toBe(true);
    expect(v.kinds.find((k) => k.n === 'stone_bricks')!.c).toBe(0x123456);
    expect(v.kinds.find((k) => k.n === 'cobblestone')!.c).toBe(0x7a7a7a);
    expect(v.kinds.find((k) => k.n === 'grass_block')!.c).toBe((MAP_COLOURS.grass_block![0] << 16) | (MAP_COLOURS.grass_block![1] << 8) | MAP_COLOURS.grass_block![2]);
    expect(v.terrain!.length / 4).toBeGreaterThan(2000);
    expect(v.where).toBe('at 94 71 96, its front to the south');
    expect(v.feet).toBe(72 - v.origin[1]);
    const raw = viewBody(v2 && v, false).length;
    const gz = viewBody(v, true).length;
    show(`design view raw (the large house, ${v.terrain!.length / 4} ground cells of a 48 x 48 slice)`, raw, PANEL_BUDGETS.designView);
    show('design view gzipped', gz, PANEL_BUDGETS.designView);
    expect(gz).toBeLessThan(PANEL_BUDGETS.designView);
    // an earlier version: what it changed from none
    const one = JSON.parse((await call(live, `${DESIGN_VIEW_PATH}?name=big&rev=1`)).body) as DesignView;
    expect([one.rev, one.diff, one.blocks.length / 4]).toEqual([1, null, 782]);
    // a preset in its own frame, its clear cells as dug ones
    const p = JSON.parse((await call(live, `${DESIGN_VIEW_PATH}?preset=underground_house`)).body) as DesignView;
    expect([p.kind, p.rev, p.terrain, p.site.length, p.digs.length > 0, p.where]).toEqual(['preset', null, null, 0, true, 'dug into the ground']);
    // not found, a bad ask
    expect((await call(live, `${DESIGN_VIEW_PATH}?name=nope`)).status).toBe(404);
    expect((await call(live, `${DESIGN_VIEW_PATH}?name=big&rev=9`)).status).toBe(404);
    expect((await call(live, `${DESIGN_VIEW_PATH}?name=big&rev=x`)).status).toBe(400);
    expect((await call(live, `${DESIGN_VIEW_PATH}?preset=nope`)).status).toBe(404);
    const list = JSON.parse((await call(live, DESIGNS_PATH)).body) as DesignsSummary;
    expect(list.designs.map((d) => d.name)).toEqual(['big']);
    live.stop();
    hub.close();
  });

  it('the worst case: the large house on a 48 x 48 slice whose ground is all caves (the ground cut at its cap), gzipped within the budget', async () => {
    const dir = join(tmp, 'w', 'build', 'designs');
    presetDesign(dir, 'big', 'large_house', 1, {}, sponge(), { kind: 'span', side: 48, depth: 32, up: 16 });
    const hub = new StreamHub({ boot: 'x' });
    const live = new DesignsLive({ hub, source: () => new DesignCommand(host(dir)) });
    const w = JSON.parse((await call(live, `${DESIGN_VIEW_PATH}?name=big`, true)).body) as WireView;
    const v = unpackView(w);
    expect(v.terrain!.length / 4).toBe(TERRAIN_MAX);
    // (over PACK_FROM cells: sent packed; the plain form would be 1.5 times as large)
    expect(Array.isArray(w.terrain)).toBe(false);
    expect(viewBody(v, true).length).toBeGreaterThan(viewBody(w, true).length);
    const raw = viewBody(w, false).length;
    const gz = viewBody(w, true).length;
    show(`design view raw (the large house, ${TERRAIN_MAX} ground cells, ${v.kinds.length} kinds)`, raw, PANEL_BUDGETS.designView);
    show('design view gzipped (worst case)', gz, PANEL_BUDGETS.designView);
    expect(gz).toBeLessThan(PANEL_BUDGETS.designView);
    live.stop();
    hub.close();
  });

  it('decision 0170 addendum 5: a castle 151 across on a 192 x 192 slice (its ground levelled and footed) is sent packed within the budget and read back cell for cell', async () => {
    const dir = join(tmp, 'castle', 'build', 'designs');
    // the hills without water (the level is never over a lake)
    const h = (x: number, z: number): number => 72 + Math.round(5 * Math.sin(x / 19) + 4 * Math.cos(z / 13));
    const world = new SceneWorld((x, y, z) => (y > h(x, z) ? 'air' : y === h(x, z) ? 'grass_block' : y >= h(x, z) - 3 ? 'dirt' : (x * 7 + y * 13 + z * 3) % 29 === 0 ? 'air' : 'stone'));
    const feet = { x: 100, y: 73, z: 100 };
    const slice = readSite(world, feet, 'south', { kind: 'surface', side: 192, depth: 16, up: 64 });
    const wall = { mix: [['stone_bricks', 7], ['cobblestone', 2], ['andesite', 1]] };
    const program = {
      materials: { wall },
      parts: {
        tower: [
          { cylinder: [0, 0, 0, 14, 23, 14], block: '$wall', fill: 'walls', thick: 2 },
          { cylinder: [2, 0, 2, 12, 0, 12], block: 'spruce_planks', repeat: [3, 0, 8, 0] },
          { cone: [-1, 24, -1, 15, 38, 15], block: 'spruce_planks', fill: 'hollow' },
          { box: [7, 3, 0, 7, 5, 1], block: 'air', repeat: [3, 0, 8, 0] },
        ],
      },
      shapes: [
        { box: [20, 0, 20, 170, 0, 170], block: 'cobblestone' },
        { box: [20, 1, 20, 170, 14, 170], block: '$wall', fill: 'walls', thick: 3 },
        { cells: [[20, 15, 20]], block: 'stone_bricks', repeat: [76, 2, 0, 0], mirror: { z: [20, 170] } },
        { cells: [[20, 15, 22]], block: 'stone_bricks', repeat: [75, 0, 0, 2], mirror: { x: [20, 170] } },
        { part: 'tower', at: [13, 0, 13], ring: { around: [13, 13, 177, 177], count: 4 } },
        { box: [70, 1, 70, 120, 30, 120], block: '$wall', fill: 'hollow', thick: 2 },
        { box: [72, 8, 72, 118, 8, 118], block: 'spruce_planks', repeat: [3, 0, 8, 0] },
        { roof: [68, 31, 68, 122, 122], style: 'hip', block: 'stone_brick_stairs' },
        { arch: [91, 1, 20, 99, 10, 22], block: 'air' },
      ],
    };
    const text = JSON.stringify({ name: 'castle', about: 'a castle', structure: { program }, origin: [0, 0, 0], rotation: 0, site: { level: [{ area: [23, 23, 167, 167], y: 1 }], footing: [{ block: 'cobblestone', upTo: 1 }] } });
    const a = parseAnswer(text);
    if (!a.ok) throw new Error(a.errors.join('; '));
    const placed = placeAnswer(a.answer, slice.origin, new Map(), undefined, { slice });
    if (!placed.ok) throw new Error(placed.errors.join('; '));
    const r = checkDesign(placed.placed, { slice, bill: () => [] });
    const p = placed.placed;
    const ref = saveSite(dir, 'castle', snapshotSite(slice));
    saveVersion(dir, {
      format: 'bedrockbot-design', version: 2, name: 'castle', about: 'a castle', layers: p.layers, legend: p.legend, at: [p.at.x, p.at.y, p.at.z], rotation: 0, size: [p.size.x, p.size.y, p.size.z], digs: r.digs.map((c) => [c.x, c.y, c.z]), site: siteGroups(r.site),
      asked: { ...feet, facing: 'south', dimension: 0 }, request: 'a castle', model: 'claude-fable-5-2', usd: 1, created: new Date().toISOString(), blocks: r.blocks, siteBlocks: r.site.length, rev: 1, slice: ref,
    });
    expect(r.blocks).toBeGreaterThan(80_000);
    const hub = new StreamHub({ boot: 'x' });
    const live = new DesignsLive({ hub, source: () => new DesignCommand(host(dir)) });
    const w = JSON.parse((await call(live, `${DESIGN_VIEW_PATH}?name=castle`, true)).body) as WireView;
    const v = unpackView(w);
    expect([v.blocks.length / 4, v.site.length / 4]).toEqual([r.blocks, r.site.length]);
    // cell for cell as the plain view (sorted the same way)
    const plain = (await live.view({ name: 'castle' })) as DesignView;
    const sorted = (list: number[], n: number): string[] => Array.from({ length: list.length / n }, (_, i) => list.slice(i * n, i * n + n).join(',')).sort();
    expect(sorted(v.blocks, 4)).toEqual(sorted(plain.blocks, 4));
    expect(sorted(v.digs, 3)).toEqual(sorted(plain.digs, 3));
    expect(sorted(v.terrain!, 4)).toEqual(sorted(plain.terrain!, 4));
    const gz = viewBody(w, true).length;
    show(`design view gzipped (a castle: ${r.blocks} blocks, ${r.site.length} of site work, ${r.digs.length} dug, ${v.terrain!.length / 4} ground cells; plain ${viewBody(plain, true).length})`, gz, PANEL_BUDGETS.designView);
    expect(gz).toBeLessThan(PANEL_BUDGETS.designView);
    // the drawing leaves out the cells closed in on six sides (most of the thick walls' and the fill's insides)
    const o = { site: true, ground: true, changes: true, cut: v.size[1] };
    const drawn = sceneCells(v, o).reduce((n, k) => n + k.cells.length / 3, 0);
    const every = sceneCells({ ...v, kinds: undefined }, o).reduce((n, k) => n + k.cells.length / 3, 0);
    expect(drawn).toBeLessThan(every * 0.8);
    live.stop();
    hub.close();
  });

  it('the ground that shows: cells beside a free one, the design\'s own cells left out, the nearest kept', () => {
    const world = hills();
    const slice = readSite(world, { x: 0, y: 72, z: 0 }, 'south', { kind: 'surface', side: 16, depth: 8, up: 10 }, { centred: true });
    const snap = snapshotSite(slice);
    const all = terrainCells(snap, new Set(), { x: 0, y: 72, z: 0 });
    expect(all.every((c) => world.blockAt(c.pos)?.name === c.name)).toBe(true);
    const some = terrainCells(snap, new Set([`${all[0]!.pos.x},${all[0]!.pos.y},${all[0]!.pos.z}`]), { x: 0, y: 72, z: 0 }, 50);
    expect(some.length).toBe(50);
    expect(some.some((c) => c.pos.x === all[0]!.pos.x && c.pos.y === all[0]!.pos.y && c.pos.z === all[0]!.pos.z)).toBe(false);
  });

  it('a design row: its most-used items, every version\'s cost', () => {
    const d = { format: 'bedrockbot-design', version: 2, name: 'x', about: 'a', layers: [['cco']], legend: { c: 'stone', o: 'oak_planks' }, at: [0, 0, 0], rotation: 0, digs: [], site: [], size: [3, 1, 1], asked: { x: 0, y: 0, z: 0, facing: 'south' }, request: 'r', model: 'm', usd: 0.2, created: 'c', blocks: 3, siteBlocks: 0 } as DesignFile;
    expect(designRow(d, [{ rev: 1, usd: 0.25 }, { rev: 2, usd: 0.5 }])).toMatchObject({ rev: 1, revs: 2, ask: 'r', top: [['stone', 2], ['oak_planks', 1]], kinds: 2, usd: 0.75 });
  });
});

describe('decision 0170 addendum 5: packed views', () => {
  it('runs over the frame and kinds as characters, one or two a cell, read back as the cells were (in frame order)', () => {
    const size = [5, 4, 3] as [number, number, number];
    const cells = [4, 3, 2, 7, 0, 0, 0, 1, 1, 0, 0, 1, 2, 0, 0, 2, 4, 0, 1, 0];
    const p = packCells(cells, 4, size, 8);
    expect(p).toEqual({ r: [0, 3, 6, 1, 49, 1], k: `${VIEW_KIND_CHARS[1]}${VIEW_KIND_CHARS[1]}${VIEW_KIND_CHARS[2]}${VIEW_KIND_CHARS[0]}${VIEW_KIND_CHARS[7]}` });
    const back = unpackCells(JSON.parse(JSON.stringify(p)) as typeof p, 4, size);
    expect(back).toEqual([0, 0, 0, 1, 1, 0, 0, 1, 2, 0, 0, 2, 4, 0, 1, 0, 4, 3, 2, 7]);
    // more kinds than characters: two a cell
    const many = VIEW_KIND_CHARS.length * 3 + 5;
    const wide = packCells([1, 1, 1, many - 1, 2, 1, 1, 3], 4, size, many);
    expect(wide).toMatchObject({ w: 2 });
    expect(unpackCells(wide, 4, size)).toEqual([1, 1, 1, many - 1, 2, 1, 1, 3]);
    // cells with no kind (the dug cells, what changed)
    expect(unpackCells(packCells([2, 0, 0, 3, 0, 0, 0, 3, 2], 3, size, 1), 3, size)).toEqual([2, 0, 0, 3, 0, 0, 0, 3, 2]);
    // the JSON keeps to characters that need no escape
    expect(JSON.stringify(VIEW_KIND_CHARS)).toBe(`"${VIEW_KIND_CHARS}"`);
    expect(VIEW_KIND_CHARS.length).toBe(91);
  });

  it('a view is packed only over PACK_FROM cells; a plain one reads back as it is', () => {
    const v = { kind: 'preset', name: 'x', rev: null, about: '', ask: null, versions: [], origin: [0, 0, 0], size: [200, 2, 200], dims: [1, 1, 1], kinds: [{ n: 'stone', c: 0, b: [0, 0, 0, 16, 16, 16] }], blocks: [0, 0, 0, 0], site: [], digs: [], terrain: null, feet: null, diff: null, bill: '', bom: null, totals: { blocks: 1, site: 0, digs: 0 }, where: '', usd: 0, created: null } as DesignView;
    expect(packView(v)).toBe(v);
    expect(unpackView(v)).toEqual(v);
    const big = { ...v, blocks: Array.from({ length: (PACK_FROM + 1) * 4 }, (_, i) => (i % 4 === 0 ? Math.floor(i / 4) % 200 : i % 4 === 2 ? Math.floor(i / 800) : 0)) };
    const w = packView(big);
    expect(Array.isArray(w.blocks)).toBe(false);
    expect(unpackView(w).blocks.length).toBe(big.blocks.length);
  });
});

describe('three.js from the installed package (and the page\'s one dynamic import)', () => {
  it('the two module files, gzipped and immutable, within their budget; nothing else of the package', () => {
    expect(installedThreeVersion()).toBe(THREE_VERSION);
    expect(THREE_URL).toBe(`/vendor/three-${THREE_VERSION}/three.module.js`);
    const route = vendorRoute();
    const get = (path: string, zip = true) => {
      const out: { status: number; head: Record<string, unknown>; body: Buffer } = { status: 0, head: {}, body: Buffer.alloc(0) };
      const hit = route(path, { method: 'GET', headers: zip ? { 'accept-encoding': 'gzip' } : {} } as never, { writeHead: (s: number, h: Record<string, unknown>) => ((out.status = s), (out.head = h)), end: (b?: Buffer | string) => (out.body = Buffer.isBuffer(b) ? b : Buffer.from(b ?? '')) } as never);
      return { hit, ...out };
    };
    let gz = 0;
    for (const f of THREE_FILES) {
      const r = get(`${THREE_DIR}${f}`);
      expect([r.hit, r.status, r.head['content-encoding'], r.head['cache-control']]).toEqual([true, 200, 'gzip', 'private, max-age=31536000, immutable']);
      gz += r.body.length;
      expect(gunzipSync(r.body).toString('utf8')).toContain('three');
    }
    // three.module.js imports ./three.core.js: the same folder
    expect(gunzipSync(get(THREE_URL).body).toString('utf8')).toMatch(/from '\.\/three\.core\.js'/);
    show('three.js (module + core, gzipped)', gz, PANEL_BUDGETS.three);
    expect(gz).toBeLessThan(PANEL_BUDGETS.three);
    expect(get(`${THREE_DIR}three.webgpu.js`).status).toBe(404);
    expect(get(`${THREE_DIR}../package.json`).status).toBe(404);
    expect(get('/vendor/three-0.1.0/three.module.js').status).toBe(404);
    expect(get('/api/x').hit).toBe(false);
    expect(get(THREE_URL, false).head['content-encoding']).toBeUndefined();
  });

  it('only the entry module\'s vendor loader may import at run time, guarded by the prefix', () => {
    const mods = loadClientModules();
    const boot = mods.find((m) => m.path === ENTRY_MODULE)!;
    expect(vendorImport(boot)).toBe(true);
    expect(mods.filter((m) => /\bimport\s*\(/.test(m.code)).map((m) => m.path)).toEqual([ENTRY_MODULE]);
    expect(vendorImport({ path: 'client/designs.ts', code: boot.code })).toBe(false);
    expect(vendorImport({ path: ENTRY_MODULE, code: `${boot.code}\nconst x = import('./main.ts');` })).toBe(false);
    expect(vendorImport({ path: ENTRY_MODULE, code: "const v = (url) => import(url);" })).toBe(false);
  });
});

describe('the blocks\' shapes and colours; the 3D view\'s pure half', () => {
  it('slabs, stairs by their direction, doors drawn by their lower half, panes, torches, cubes', () => {
    expect(shapeOf('stone_brick_slab', { 'minecraft:vertical_half': 'top' }).boxes).toEqual([[0, 8, 0, 16, 16, 16]]);
    expect(shapeOf('stone_brick_slab').boxes).toEqual([[0, 0, 0, 16, 8, 16]]);
    expect(shapeOf('oak_stairs', { weirdo_direction: 0 }).boxes).toEqual([[0, 0, 0, 16, 8, 16], [8, 8, 0, 16, 16, 16]]); // east: its back east
    expect(shapeOf('oak_stairs', { weirdo_direction: 1 }).boxes[1]).toEqual([0, 8, 0, 8, 16, 16]); // west
    expect(shapeOf('oak_stairs', { weirdo_direction: 2 }).boxes[1]).toEqual([0, 8, 8, 16, 16, 16]); // south
    expect(shapeOf('oak_stairs', { weirdo_direction: 3 }).boxes[1]).toEqual([0, 8, 0, 16, 16, 8]); // north
    expect(shapeOf('oak_stairs', { weirdo_direction: 0, upside_down_bit: true }).boxes).toEqual([[0, 8, 0, 16, 16, 16], [8, 0, 0, 16, 8, 16]]);
    expect(shapeOf('wooden_door', { upper_block_bit: 1 }).boxes).toEqual([]);
    expect(shapeOf('wooden_door', { 'minecraft:cardinal_direction': 'west' }).boxes[1]![4]).toBe(32);
    expect(shapeOf('glass_pane')).toEqual({ boxes: [[7, 0, 0, 9, 16, 16], [0, 0, 7, 16, 16, 9]], see: true });
    expect(shapeOf('glass').see).toBe(true);
    expect(shapeOf('torch', { torch_facing_direction: 'top' }).boxes).toEqual([[7, 0, 7, 9, 10, 9]]);
    expect(shapeOf('minecraft:stone')).toEqual({ boxes: [[0, 0, 0, 16, 16, 16]], see: false });
  });

  it('the map art\'s colour first, then the art\'s average, then the words of the name; grey for the rest', () => {
    const rgb = (c: readonly [number, number, number]) => (c[0] << 16) | (c[1] << 8) | c[2];
    expect(colourOf('oak_planks')).toBe(rgb(MAP_COLOURS.oak_planks!));
    expect(colourOf('oak_stairs')).toBe(rgb(MAP_COLOURS.oak_planks!));
    expect(colourOf('oak_stairs', (n) => (n === 'oak_stairs' ? 0xabcdef : undefined))).toBe(0xabcdef);
    expect(colourOf('red_stained_glass')).toBe(rgb(MAP_COLOURS.red_concrete!));
    expect(colourOf('stone_brick_wall')).toBe(colourOf('stone_bricks'));
    expect(colourOf('spruce_log')).not.toBe(colourOf('spruce_planks'));
    expect(colourOf('mystery_block_x')).toBe(0x8a8a80);
  });

  it('box triangles, the cells that show by switch and layer, line boxes, the first look, colour mixing', () => {
    const g = boxGeometry([0, 0, 0, 16, 8, 16, 8, 8, 0, 16, 16, 16]);
    expect([g.pos.length, g.nrm.length]).toEqual([2 * 36 * 3, 2 * 36 * 3]);
    expect(Math.max(...g.pos)).toBe(1);
    const v = { blocks: [0, 0, 0, 0, 0, 1, 0, 1, 0, 2, 0, 0], site: [1, 0, 0, 2], digs: [3, 0, 0], terrain: [3, 0, 0, 3, 4, 0, 0, 3], size: [5, 3, 1] as [number, number, number] };
    const all = sceneCells(v, { site: true, ground: true, changes: true, cut: 3 });
    expect(all.map((k) => [k.part, k.kind, k.cells.length / 3])).toEqual([[0, 0, 2], [0, 1, 1], [1, 2, 1], [2, 3, 1]]); // the dug ground cell left out
    expect(sceneCells(v, { site: false, ground: true, changes: true, cut: 3 }).map((k) => [k.part, k.cells.length / 3])).toEqual([[0, 2], [0, 1], [2, 2]]);
    expect(sceneCells(v, { site: true, ground: false, changes: true, cut: 2 }).map((k) => [k.part, k.cells.length / 3])).toEqual([[0, 1], [0, 1], [1, 1]]); // the layer cut
    expect(cellEdges([0, 0, 0, 5, 5, 5], 3, 3).length).toBe(12 * 2 * 3);
    // decision 0170 addendum 5: with the kinds, a cell closed in on six sides by full, opaque blocks that show is left out
    const cube = { n: 'stone', c: 0, b: [0, 0, 0, 16, 16, 16] };
    const kinds = [cube, { ...cube, n: 'glass', t: 1 as const }, { n: 'oak_slab', c: 0, b: [0, 0, 0, 16, 8, 16] }];
    const solid: number[] = [];
    for (let x = 0; x < 3; x++) for (let y = 0; y < 3; y++) for (let z = 0; z < 3; z++) solid.push(x, y, z, 0);
    interface Box { blocks: number[]; site: number[]; digs: number[]; terrain: null; size: [number, number, number]; kinds?: ViewKind[] }
    const box: Box = { blocks: solid, site: [], digs: [], terrain: null, size: [3, 3, 3], kinds };
    const count = (b: Box, cut = 3, site = true, part?: number): number => sceneCells(b, { site, ground: false, changes: false, cut }).filter((k) => part === undefined || k.part === part).reduce((n, k) => n + k.cells.length / 3, 0);
    expect(count(box)).toBe(26);
    expect(count({ ...box, kinds: undefined })).toBe(27);
    expect(count(box, 2)).toBe(18); // the layer cut opens the middle from above
    const glassTop = solid.map((n, i) => (i % 4 === 3 && solid[i - 3] === 1 && solid[i - 2] === 2 && solid[i - 1] === 1 ? 1 : n));
    expect(count({ ...box, blocks: glassTop })).toBe(27); // glass shows what is under it
    const slabTop = solid.map((n, i) => (i % 4 === 3 && solid[i - 3] === 1 && solid[i - 2] === 2 && solid[i - 1] === 1 ? 2 : n));
    expect(count({ ...box, blocks: slabTop })).toBe(27);
    // the top block as site work: closed in with the site work showing, open without it
    const withSite = { ...box, blocks: solid.filter((_, i) => !(solid[i - (i % 4)] === 1 && solid[i - (i % 4) + 1] === 2 && solid[i - (i % 4) + 2] === 1)), site: [1, 2, 1, 0] };
    expect(count(withSite, 3, true, 0)).toBe(25);
    expect(count(withSite, 3, false, 0)).toBe(26);
    expect(focusBox(v)).toEqual([0, 0, 0, 1, 3, 1]);
    expect(mix(0x000000, 0xffffff, 0.5)).toBe(0x808080);
    expect(factsLine({ totals: { blocks: 576, site: 3, digs: 0 }, size: [1, 1, 1] })).toBe('576 blocks, 3 of site work');
  });
});

// ---- the screen on the fake DOM ------------------------------------------------------------------------------------

const deep = (e: FakeEl): string => [e.textContent, ...e.children.map(deep)].join(' ');

describe('the Designs screen (fake DOM)', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'panel-designs-page-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  it('joins its topic when it first shows; lists, opens a view, changes it, builds it through the preview, copies a preset', async () => {
    const dir = join(tmp, 'p', 'build', 'designs');
    presetDesign(dir, 'big', 'large_house', 1);
    presetDesign(dir, 'big', 'large_house', 2, { from: 1, change: 'a chimney' });
    const c = new DesignCommand(host(dir));
    const hub = new StreamHub({ boot: 'x' });
    const live = new DesignsLive({ hub, source: () => c });
    const sum = live.summary();
    const view = JSON.parse((await call(live, `${DESIGN_VIEW_PATH}?name=big`)).body) as DesignView;
    const preset = JSON.parse((await call(live, `${DESIGN_VIEW_PATH}?preset=starter_house`)).body) as DesignView;
    const h = runPage(renderPanelPage(fullState()), { stream: true, desktop: true });
    expect(h.streams[0]!.url).not.toContain('designs');
    h.tap('dt-designs');
    expect(h.root.dock).toBe('designs');
    h.streams.at(-1)!.emit('designs', { snap: sum }, 'd.1');
    expect(h.streams.at(-1)!.url).toContain('designs');
    const list = h.els.get('dg-list')!;
    expect(deep(list)).toContain('big v2');
    expect(deep(h.els.get('dg-presets')!)).toContain('starter house');
    expect(h.els.get('dg-month')!.textContent).toBe('this month $0.00 of $40 in 0 calls');
    // a design opens in the view (three.js is not in the fake DOM: the plain message)
    h.route = (url) => (url.startsWith(`${DESIGN_VIEW_PATH}?name=big`) ? answer(view) : url.startsWith(`${DESIGN_VIEW_PATH}?preset=`) ? answer(preset) : undefined);
    list.children[0]!.fire('click');
    await flush();
    await flush();
    expect(h.els.get('dg-view')!.hidden).toBe(false);
    expect(h.els.get('dg-name')!.textContent).toBe('big');
    expect(h.els.get('dg-rev')!.textContent).toBe('v2 (current)');
    expect(h.els.get('dg-diffline')!.textContent).toMatch(/^From v1: no block changed/);
    expect(h.els.get('dg-msg')!.textContent).toMatch(/^The 3D view could not load here/);
    expect(deep(h.els.get('dg-versions')!)).toMatch(/v2 current "a chimney"/);
    expect(h.els.get('dg-cut')!.getAttribute('max')).toBe(String(view.size[1]));
    // an owner's change: the chat command
    h.els.get('dg-words')!.value = 'add a chimney';
    h.fetchQueue.push(answer({ ok: true, command: '', replies: ['designing v3 of big: "add a chimney"'] }));
    h.els.get('dg-change')!.fire('submit');
    await flush();
    expect(h.posted.at(-1)).toBe('!design change big add a chimney');
    // the build through the preview: its bill and its place
    h.tap('dg-build');
    expect(h.els.get('pv')!.hidden).toBe(false);
    expect(h.els.get('pv-title')!.textContent).toBe('Build big v2');
    expect(h.els.get('pv-checks')!.children.map((x) => x.textContent)).toContain('Where: at 94 71 96, its front to the south.');
    h.fetchQueue.push(answer({ ok: true, command: '', replies: ['build: ...'] }));
    h.tap('pv-run');
    await flush();
    expect(h.posted.at(-1)).toBe('!build design big');
    // a preset: no change or build; copy it to change
    h.els.get('dg-presets')!.children.find((b) => deep(b).includes('starter house'))!.fire('click');
    await flush();
    await flush();
    expect([h.els.get('dg-change')!.hidden, h.els.get('dg-buildrow')!.hidden, h.els.get('dg-copy')!.hidden]).toEqual([true, true, false]);
    h.els.get('dg-cwords')!.value = 'with a stone floor';
    h.els.get('dg-at')!.value = 'home';
    h.fetchQueue.push(answer({ ok: true, command: '', replies: ['designing from starter_house'] }));
    h.els.get('dg-copy')!.fire('submit');
    await flush();
    expect(h.posted.at(-1)).toBe('!design from starter_house at home with a stone floor');
    // a call in flight: its line
    h.streams.at(-1)!.emit('designs', { d: [['s', ['busy'], { kind: 'change', name: 'big', words: 'add a chimney', secs: 40, round: 0, model: 'Opus 5.5', phase: 'thinking', tokens: 0 }]] }, 'd.2');
    expect([h.els.get('dg-rtitle')!.textContent, h.els.get('dg-rwords')!.textContent, h.els.get('dg-rfacts')!.textContent]).toEqual(['Designing a new version of big', '"add a chimney"', 'Opus 5.5, round 1, 40 s; thinking (nothing comes until it writes)']);
    expect(h.els.get('dg-busy')!.hidden).toBe(false);
    // it ends while the design is on screen: the new version opens, with what changed marked
    const big = h.els.get('dg-list')!.children.find((b) => deep(b).includes('big'))!;
    big.fire('click');
    await flush();
    await flush();
    expect(h.els.get('dg-name')!.textContent).toBe('big');
    const v3 = { ...view, rev: 3, ask: 'add a chimney', versions: [...view.versions.map((x) => ({ ...x, current: false })), { rev: 3, from: 2, ask: 'add a chimney', created: view.created, usd: 0.13, blocks: 600, current: true }] };
    h.route = (url) => (url === `${DESIGN_VIEW_PATH}?name=big&rev=3` ? answer(v3) : undefined);
    h.streams.at(-1)!.emit('designs', { d: [['s', ['busy'], null], ['s', ['last'], { secs: 0, ok: true, kind: 'change', name: 'big', rev: 3, line: 'design big v3 (from v2): ...', usd: 0.13 }], ['s', ['designs', 0, 'rev'], 3], ['s', ['designs', 0, 'revs'], 3]] }, 'd.3');
    await flush();
    await flush();
    expect(h.fetched).toContain(`${DESIGN_VIEW_PATH}?name=big&rev=3`);
    expect(h.els.get('dg-rev')!.textContent).toBe('v3 (current)');
    expect(h.els.get('dg-busy')!.hidden).toBe(true);
    expect(h.els.get('dg-last')!.textContent).toBe('Last (0 s ago): design big v3 (from v2): ...');
    // v2 made current again (`!design use big v2` in the game): the open version's list and build row follow
    const back = { ...v3, versions: v3.versions.map((x) => ({ ...x, current: x.rev === 2 })) };
    h.route = (url) => (url === `${DESIGN_VIEW_PATH}?name=big&rev=3` ? answer(back) : undefined);
    h.streams.at(-1)!.emit('designs', { d: [['s', ['designs', 0, 'rev'], 2]] }, 'd.4');
    await flush();
    await flush();
    expect(h.els.get('dg-rev')!.textContent).toBe('v3');
    expect(h.els.get('dg-build')!.disabled).toBe(true);
    expect(h.els.get('dg-buildnote')!.textContent).toBe('The build is of the current version (v2): make this one current first.');
    live.stop();
    hub.close();
  });

  it('Track PH1: a phone opens Designs from its tab bar; a stream that brings no list leaves no empty screen: the next poll asks GET /api/designs', async () => {
    const dir = join(tmp, 'ph1', 'build', 'designs');
    presetDesign(dir, 'castle', 'large_house', 1);
    writeFileSync(join(dir, 'half.json'), '{"format":"bedrockbot-design","layers":[[');
    const c = new DesignCommand(host(dir));
    const hub = new StreamHub({ boot: 'y' });
    const live = new DesignsLive({ hub, source: () => c });
    const sum = live.summary();
    const h = runPage(renderPanelPage(fullState()), { stream: true }); // a phone
    h.streams[0]!.emit('state', { snap: liteState(fullState()) }, 'y.1');
    h.tap('tb-designs');
    expect([h.root.tab, h.root.dock]).toEqual(['designs', 'designs']);
    expect(h.streams.at(-1)!.url).toContain('new=designs'); // the hub sends the snapshot...
    expect(h.fetched).not.toContain(DESIGNS_PATH); // ...so the screen waits one poll for it first
    // ...but no message comes (an old bot that resumed the stream without it): the poll asks by GET
    h.route = (url) => (url === DESIGNS_PATH ? answer(sum) : undefined);
    h.timers.filter((t) => t.ms === DESIGNS_POLL_MS).at(-1)!.fn();
    await flush();
    expect(h.fetched).toContain(DESIGNS_PATH);
    expect(deep(h.els.get('dg-list')!)).toContain('castle');
    expect(deep(h.els.get('dg-list')!.children[1]!)).toBe(' half Cannot open: the file is not JSON (cut short or damaged).');
    expect(deep(h.els.get('dg-presets')!)).toContain('starter house');
    // once the list came, the stream keeps it: no more GETs
    const asked = h.fetched.filter((u) => u === DESIGNS_PATH).length;
    h.timers.filter((t) => t.ms === DESIGNS_POLL_MS).at(-1)!.fn();
    await flush();
    expect(h.fetched.filter((u) => u === DESIGNS_PATH)).toHaveLength(asked);
    live.stop();
    hub.close();
  });
});

// Track DG7 (decision 0170 addendum 6): the change box sends once and says how it went on the screen; the words wait while
// a view loads and stay until the bot took them (the owner's first change from the panel was lost: the box cleared
// itself before the send, and a refusal, such as the server's 400 for a command over its 256 characters, said only a
// 5-second toast); the call's card with Cancel; the Turn row.
describe('Track DG7: the change box, the call\'s card, Turn (fake DOM)', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'panel-designs-dg7-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  /** A refusal of the panel's server (POST /api/cmd answers 400 for a command over 256 characters). */
  const refused = (status: number, s: unknown) => () => Promise.resolve({ status, ok: false, text: () => Promise.resolve(JSON.stringify(s)), json: () => Promise.resolve(s) });

  async function opened() {
    const dir = join(tmp, `p${Math.random().toString(36).slice(2)}`, 'build', 'designs');
    presetDesign(dir, 'big', 'large_house', 1);
    presetDesign(dir, 'hut', 'starter_house', 1);
    const c = new DesignCommand(host(dir));
    const hub = new StreamHub({ boot: 'x' });
    const live = new DesignsLive({ hub, source: () => c });
    const views = new Map<string, DesignView>();
    for (const n of ['big', 'hut']) views.set(n, JSON.parse((await call(live, `${DESIGN_VIEW_PATH}?name=${n}`)).body) as DesignView);
    const h = runPage(renderPanelPage(fullState()), { stream: true, desktop: true });
    h.tap('dt-designs');
    h.streams.at(-1)!.emit('designs', { snap: live.summary() }, 'd.1');
    h.route = (url) => (url.startsWith(`${DESIGN_VIEW_PATH}?name=big`) ? answer(views.get('big')) : undefined);
    h.els.get('dg-list')!.children.find((b) => deep(b).includes('big'))!.fire('click');
    await flush();
    await flush();
    expect(h.els.get('dg-name')!.textContent).toBe('big');
    return { h, live, hub, views };
  }

  it('words too long for the panel\'s command are not sent and stay; a refusal shows on the screen and the words stay', async () => {
    const { h, live, hub } = await opened();
    const words = h.els.get('dg-words')!;
    const msg = h.els.get('dg-chmsg')!;
    // the box takes what fits (Track BD2: a `!design` line's words, 1000; it took 256 less `!design change big `)
    expect(words.maxLength).toBe(1000);
    const long = `Can we change the orientation of the castle so its facing the opposite way? ${'And please keep the towers as they are. '.repeat(30)}`.trim();
    words.value = long;
    const posts = h.posted.length;
    h.els.get('dg-change')!.fire('submit');
    await flush();
    expect(h.posted.length).toBe(posts);
    expect(words.value).toBe(long);
    expect(msg.hidden).toBe(false);
    expect(msg.textContent).toBe(`Too long by ${`!design change big ${long}`.length - 1160} characters: say it in fewer words.`);
    // the server refuses (here: its 400): said on the screen, the words kept
    words.value = 'add a chimney';
    h.fetchQueue.push(refused(400, { ok: false, error: 'command longer than 256 characters' }));
    h.els.get('dg-change')!.fire('submit');
    await flush();
    expect(h.posted.at(-1)).toBe('!design change big add a chimney');
    expect([msg.textContent, words.value]).toEqual(['Not done: command longer than 256 characters', 'add a chimney']);
    // the bot refuses (the month's budget): said on the screen, the words kept
    h.fetchQueue.push(answer({ ok: true, command: '', replies: ["design: this month's designs cost $40.10 of the $40.00 budget (design.monthlyUsd): no more this month"] }));
    h.els.get('dg-change')!.fire('submit');
    await flush();
    expect(msg.textContent).toBe("Not done: this month's designs cost $40.10 of the $40.00 budget (design.monthlyUsd): no more this month");
    expect(words.value).toBe('add a chimney');
    expect(msg.classList.contains('bad')).toBe(true);
    live.stop();
    hub.close();
  });

  it('sent once, with a visible state: the box waits, then says it was sent and clears; nothing goes while another view loads', async () => {
    const { h, live, hub, views } = await opened();
    const words = h.els.get('dg-words')!;
    const msg = h.els.get('dg-chmsg')!;
    words.value = 'add a chimney';
    let answerNow: () => void = () => undefined;
    h.fetchQueue.push(() => new Promise((r) => (answerNow = () => r({ status: 200, ok: true, json: () => Promise.resolve({ ok: true, command: '', replies: ['designing v2 of big: "add a chimney" (about a minute or more; it comes in a later line)'] }) }))));
    h.els.get('dg-change')!.fire('submit');
    h.els.get('dg-change')!.fire('submit'); // (a second Enter while it goes: not sent again)
    await flush();
    expect(h.posted.filter((p) => p.startsWith('!design change')).length).toBe(1);
    expect([msg.textContent, words.disabled, h.els.get('dg-chgo')!.disabled]).toEqual(['Sending ...', true, true]);
    answerNow();
    await flush();
    await flush();
    expect([msg.textContent, words.value, words.disabled]).toEqual(['Sent: designing v2 of big: "add a chimney". The card at the top follows it.', '', false]);
    // another design picked: until its view comes, the box does not send (to the one still on screen or to any)
    let viewNow: () => void = () => undefined;
    h.route = (url) => (url.startsWith(`${DESIGN_VIEW_PATH}?name=hut`) ? () => new Promise((r) => (viewNow = () => r({ status: 200, ok: true, json: () => Promise.resolve(views.get('hut')) }))) : undefined);
    h.els.get('dg-list')!.children.find((b) => deep(b).includes('hut'))!.fire('click');
    await flush();
    words.value = 'add a porch';
    const posts = h.posted.length;
    h.els.get('dg-change')!.fire('submit');
    await flush();
    expect(h.posted.length).toBe(posts);
    expect([msg.textContent, words.value]).toEqual(['Wait: the design is still loading.', 'add a porch']);
    viewNow();
    await flush();
    await flush();
    expect(h.els.get('dg-name')!.textContent).toBe('hut');
    h.fetchQueue.push(answer({ ok: true, command: '', replies: ['designing v2 of hut: "add a porch" (about a minute or more; it comes in a later line)'] }));
    h.els.get('dg-change')!.fire('submit');
    await flush();
    expect(h.posted.at(-1)).toBe('!design change hut add a porch');
    live.stop();
    hub.close();
  });

  it("the call's card: the model, the round, the time, the tokens; Cancel sends `!design cancel` once; Turn sends `!design turn`", async () => {
    const { h, live, hub } = await opened();
    h.streams.at(-1)!.emit('designs', { d: [['s', ['busy'], { kind: 'change', name: 'big', words: 'add a chimney', secs: 250, round: 1, model: 'Sonnet 5.5', phase: 'writing', tokens: 1234 }]] }, 'd.2');
    expect(h.els.get('dg-busy')!.hidden).toBe(false);
    expect(h.els.get('dg-rfacts')!.textContent).toBe('Sonnet 5.5, repair round 1, 4 min; writing: about 1 234 tokens so far');
    h.fetchQueue.push(answer({ ok: true, command: '', replies: ['design: cancelling designing v2 of big ("add a chimney") (what it spent is still paid; the end line says how much)'] }));
    h.tap('dg-rcancel');
    h.tap('dg-rcancel');
    await flush();
    expect(h.posted.filter((p) => p === '!design cancel').length).toBe(1);
    expect([h.els.get('dg-rcancel')!.textContent, h.els.get('dg-rcancel')!.disabled]).toEqual(['Cancelling ...', true]);
    h.streams.at(-1)!.emit('designs', { d: [['s', ['busy'], null]] }, 'd.3');
    expect(h.els.get('dg-busy')!.hidden).toBe(true);
    // Turn: no call; the new version's line under the box
    h.fetchQueue.push(answer({ ok: true, command: '', replies: ['design big v2 (from v1): turned 180 clockwise about its middle', '13 wide ...; no call, no cost'] }));
    h.tap('dg-turn180');
    await flush();
    expect(h.posted.at(-1)).toBe('!design turn big 180');
    expect(h.els.get('dg-chmsg')!.textContent).toBe('design big v2 (from v1): turned 180 clockwise about its middle\n13 wide ...; no call, no cost');
    live.stop();
    hub.close();
  });
});

// Track DG6 (decision 0170 addendum 4): the materials table: GET /api/designs/bill (the builder's numbers, the stored
// kinds offered for each missing one), the view's `bom`, the topic's `stock`, and the screen: missing kinds first, a tap
// marks a kind, a swap goes to the chat as `!design swap`, the table asked again when the chests change.
describe('Track DG6: the materials table', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'panel-bom-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  const stocked = (dir: string, home: Map<string, number>): DesignHost => ({ ...host(dir), stock: () => ({ carried: new Map([['torch', 64]]), home }), canGet: (items) => items.filter((i) => i === 'oak_planks') });

  it('GET /api/designs/bill: each kind\'s need, carried, at home, missing and how; the stored kinds of a missing one\'s shape; asked again when the stock changes', async () => {
    const dir = join(tmp, 'a', 'build', 'designs');
    presetDesign(dir, 'big', 'large_house', 1);
    const home = new Map([['stone_bricks', 5000], ['stone_brick_stairs', 500], ['spruce_stairs', 40]]);
    const c = new DesignCommand(stocked(dir, home));
    const hub = new StreamHub({ boot: 'x' });
    const live = new DesignsLive({ hub, source: () => c });
    const r = await call(live, `${DESIGN_BILL_PATH}?name=big`);
    expect(r.status).toBe(200);
    const b = JSON.parse(r.body) as DesignBillView;
    expect([b.name, b.rev]).toEqual(['big', 1]);
    // the missing kinds first; each row's numbers add up; the stairs offered the stored stairs, the one holding the count first
    const firstReady = b.rows.findIndex((x) => x.missing === 0);
    expect(firstReady).toBeGreaterThan(0);
    expect(b.rows.slice(firstReady).every((x) => x.missing === 0)).toBe(true);
    for (const x of b.rows) expect(x.carried + x.home + x.missing).toBe(x.need);
    expect(b.rows.find((x) => x.item === 'stone_bricks')).toMatchObject({ missing: 0, how: 'have' });
    expect(b.rows.find((x) => x.item === 'torch')).toMatchObject({ missing: 0 });
    const stairs = b.rows.find((x) => x.item === 'stone_stairs')!;
    expect(stairs).toMatchObject({ shape: 'stairs', how: 'cannot', blocks: ['stone_stairs'] });
    expect(stairs.offers[0]).toEqual(['stone_brick_stairs', 500]);
    expect([stairs.name, b.names.stone_stairs, b.names.stone_brick_stairs]).toEqual(['cobblestone stairs', 'cobblestone stairs', undefined]);
    expect(b.shapes.stairs).toContain('stone_brick_stairs');
    expect(b.total).toMatch(/^missing \d+ kinds/);
    // the view carries the same table; its `bill` is the total
    const v = JSON.parse((await call(live, `${DESIGN_VIEW_PATH}?name=big`)).body) as DesignView;
    expect(v.bom?.rows).toEqual(b.rows);
    expect(v.bill).toBe(b.total);
    // the topic's stock follows the chests
    const s0 = live.summary().stock;
    home.set('stone_stairs', 900);
    expect(live.summary().stock).not.toBe(s0);
    const again = JSON.parse((await call(live, `${DESIGN_BILL_PATH}?name=big`)).body) as DesignBillView;
    expect(again.rows.find((x) => x.item === 'stone_stairs')).toMatchObject({ missing: 0 });
    // not found, a bad ask
    expect((await call(live, `${DESIGN_BILL_PATH}?name=nope`)).status).toBe(404);
    expect((await call(live, `${DESIGN_BILL_PATH}?name=big&rev=9`)).status).toBe(404);
    expect((await call(live, `${DESIGN_BILL_PATH}?name=big&rev=x`)).status).toBe(400);
    expect((await call(live, DESIGN_BILL_PATH)).status).toBe(400);
    live.stop();
    hub.close();
  });

  it('the screen: the table with the missing kinds first, a tap marks a kind, a swap of a missing kind for a stored one, the swap of all, the table again when the chests change', async () => {
    const dir = join(tmp, 'p', 'build', 'designs');
    presetDesign(dir, 'big', 'large_house', 1);
    const home = new Map([['stone_bricks', 5000], ['stone_brick_stairs', 500]]);
    const c = new DesignCommand(stocked(dir, home));
    const hub = new StreamHub({ boot: 'x' });
    const live = new DesignsLive({ hub, source: () => c });
    const sum = live.summary();
    const view = JSON.parse((await call(live, `${DESIGN_VIEW_PATH}?name=big`)).body) as DesignView;
    const h = runPage(renderPanelPage(fullState()), { stream: true, desktop: true });
    h.tap('dt-designs');
    h.streams.at(-1)!.emit('designs', { snap: sum }, 'd.1');
    h.route = (url) => (url.startsWith(`${DESIGN_VIEW_PATH}?name=big`) ? answer(view) : undefined);
    h.els.get('dg-list')!.children[0]!.fire('click');
    await flush();
    await flush();
    const t = h.els.get('dg-bomt')!;
    expect(t.hidden).toBe(false);
    expect(t.children[0]!.children.map((x) => x.textContent)).toEqual(['block', 'need', 'carried', 'at home', 'missing', 'how I get it']);
    const rows = t.children.slice(1);
    expect(rows).toHaveLength(view.bom!.rows.length);
    expect(rows[0]!.className).toContain('miss');
    expect(rows.at(-1)!.className).not.toContain('miss');
    expect(h.els.get('dg-bill')!.textContent).toBe(view.bom!.total);
    expect(h.els.get('dg-swapall')!.hidden).toBe(false); // a stored kind holds the stairs' count
    // a tap marks the kind (the row lights; the view would mark its cells), a second clears it
    const stairsAt = view.bom!.rows.findIndex((x) => x.item === 'stone_stairs');
    rows[stairsAt]!.children[0]!.fire('click');
    expect(t.children[stairsAt + 1]!.className).toContain(' on');
    t.children[stairsAt + 1]!.children[0]!.fire('click');
    expect(t.children[stairsAt + 1]!.className).not.toContain(' on');
    // the swap: stored kinds of its shape first, then any kind of it; Swap sends the chat command
    const how = t.children[stairsAt + 1]!.children[5]!;
    const swap = how.children.find((x) => x.className === 'dg-swap')!;
    expect(swap.dataset.need).toBe('owner');
    const sel = swap.children[0]!;
    expect(sel.children[1]!.textContent).toBe('stone brick stairs: 500 stored');
    expect(sel.children.some((o) => o.textContent === '-- any kind of this shape --')).toBe(true);
    sel.value = 'stone_brick_stairs';
    h.fetchQueue.push(answer({ ok: true, command: '', replies: ['design big v2 (from v1): swapped ...'] }));
    swap.children[1]!.fire('click');
    await flush();
    expect(h.posted.at(-1)).toBe('!design swap big stone_stairs with stone_brick_stairs');
    h.fetchQueue.push(answer({ ok: true, command: '', replies: ['design big v2 (from v1): swapped ...'] }));
    h.tap('dg-swapall');
    await flush();
    expect(h.posted.at(-1)).toBe('!design swap big stored');
    // the chests change: the table is asked again, the view stays
    home.set('stone_stairs', 900);
    const b2 = JSON.parse((await call(live, `${DESIGN_BILL_PATH}?name=big&rev=1`)).body) as DesignBillView;
    h.route = (url) => (url.startsWith(DESIGN_BILL_PATH) ? answer(b2) : undefined);
    h.streams.at(-1)!.emit('designs', { d: [['s', ['stock'], live.summary().stock]] }, 'd.2');
    await flush();
    await flush();
    expect(h.fetched).toContain(`${DESIGN_BILL_PATH}?name=big&rev=1`);
    expect(h.els.get('dg-bill')!.textContent).toBe(b2.total);
    live.stop();
    hub.close();
  });

  it('a kind\'s cells marked in the view: the kinds of a row\'s blocks, in any states; a swap\'s choices', () => {
    const v = { kinds: [{ n: 'stone_stairs' }, { n: 'oak_planks' }, { n: 'stone_stairs' }, { n: 'stone_brick_slab' }] } as unknown as DesignView;
    expect(markKinds(v, ['stone_stairs'])).toEqual([0, 2]);
    expect(markKinds(v, ['stone_brick_slab', 'stone_brick_double_slab'])).toEqual([3]);
    expect(markKinds(v, [])).toEqual([]);
    expect(swapChoices({ offers: [['spruce_stairs', 40]], blocks: ['stone_stairs'], shape: 'stairs', need: 100 }, { stairs: ['oak_stairs', 'spruce_stairs', 'stone_stairs'] })).toEqual({ stored: [['spruce_stairs', 'spruce stairs: 40 stored, 60 short']], any: ['oak_stairs'] });
  });
});
