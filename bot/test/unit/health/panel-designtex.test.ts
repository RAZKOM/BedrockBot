// decision 0061 addendum 2, docs/panel.md "Designs": the 3D view's game textures. The Bedrock states read as the Java
// block state's variant (facing, axis, half), its turns moving the faces and their textures (a log on its side shows
// its rings at its ends, a furnace's front faces its way), the grass side's overlay and the leaves tinted, one atlas a
// view (16-pixel tiles, their edge repeated a pixel out) built on first use and kept by its key; the view's faces
// (GET /api/designs/view?...&tex=1), the atlas route, the texture coordinates of the client, and the per-device switch
// (off by default, absent without the art).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { silentLogger } from '../../../src/log.ts';
import { DesignCommand, type DesignHost } from '../../../src/chat/commands-design.ts';
import { PANEL_BUDGETS } from '../../../src/health/panel/budgets.ts';
import { boxGeometry, boxUv } from '../../../src/health/panel/client/scene.ts';
import { DesignsLive } from '../../../src/health/panel/designs.ts';
import { BlockTextures, colsOf, faceCode, FACE_ORDER, javaProps, pickVariant, TILE_CELL } from '../../../src/health/panel/icons/blocktex.ts';
import { decodePng, encodePng } from '../../../src/health/panel/icons/png.ts';
import { assetDir, FsAssets, type AssetSource } from '../../../src/health/panel/icons/source.ts';
import { renderPanelPage } from '../../../src/health/panel/page.ts';
import { DESIGN_ATLAS_PREFIX, DESIGN_TEX_KEY, DESIGN_VIEW_PATH, type DesignView } from '../../../src/health/panel/shared.ts';
import { StreamHub } from '../../../src/health/panel/stream.ts';
import { resolveDesignConfig } from '../../../src/skills/build/design/config.ts';
import { loadPresets } from '../../../src/skills/build/design/presets.ts';
import { answer, flush, runPage } from './panel-dom.ts';
import { fullState } from './panel-fixtures.ts';

const PRESETS = loadPresets().presets;
const show = (what: string, n: number, budget: number): void => {
  if (process.env.PANEL_MEASURE) process.stdout.write(`panel budget: ${what} ${n} bytes (budget ${budget})\n`);
};

/** A 16 x 16 texture of one colour (a corner pixel marked, to see turns and edges). */
const solid = (rgba: [number, number, number, number], mark?: [number, number, number, number]): Uint8Array => {
  const data = new Uint8Array(16 * 16 * 4);
  for (let i = 0; i < 256; i++) data.set(rgba, i * 4);
  if (mark) data.set(mark, 0);
  return encodePng({ w: 16, h: 16, data });
};

/** A small package: a log (its sides and its rings), a furnace (its front), leaves (tinted), a cube; a chest with no model. */
function fakeArt(): AssetSource & { reads: number } {
  const files: Record<string, Uint8Array> = {
    'blocks/oak_log': solid([120, 90, 50, 255]),
    'blocks/oak_log_top': solid([180, 150, 90, 255], [255, 0, 0, 255]),
    'blocks/furnace_front': solid([30, 30, 30, 255]),
    'blocks/furnace_side': solid([110, 110, 110, 255]),
    'blocks/furnace_top': solid([140, 140, 140, 255]),
    'blocks/oak_leaves': solid([200, 200, 200, 128]),
    'blocks/stone': solid([125, 125, 125, 255]),
  };
  const states = {
    oak_log: { variants: { 'axis=x': { model: 'minecraft:block/oak_log_horizontal', x: 90, y: 90 }, 'axis=y': { model: 'minecraft:block/oak_log' }, 'axis=z': { model: 'minecraft:block/oak_log_horizontal', x: 90 } } },
    furnace: { variants: { 'facing=east,lit=false': { model: 'minecraft:block/furnace', y: 90 }, 'facing=north,lit=false': { model: 'minecraft:block/furnace' }, 'facing=south,lit=false': { model: 'minecraft:block/furnace', y: 180 }, 'facing=west,lit=false': { model: 'minecraft:block/furnace', y: 270 } } },
    oak_leaves: { variants: { '': { model: 'minecraft:block/oak_leaves' } } },
    stone: { variants: { '': { model: 'minecraft:block/stone' } } },
    chest: { variants: { 'facing=north': { model: 'minecraft:block/chest' } } },
  };
  const cubeFaces = Object.fromEntries(['down', 'up', 'north', 'south', 'west', 'east'].map((f) => [f, { texture: `#${f}`, cullface: f }]));
  const models = {
    'block': {},
    'cube': { parent: 'block', elements: [{ from: [0, 0, 0], to: [16, 16, 16], faces: cubeFaces }] },
    'cube_all': { parent: 'cube', textures: { particle: '#all', down: '#all', up: '#all', north: '#all', east: '#all', south: '#all', west: '#all' } },
    'cube_column': { parent: 'cube', textures: { particle: '#side', down: '#end', up: '#end', north: '#side', east: '#side', south: '#side', west: '#side' } },
    'orientable': { parent: 'cube', textures: { particle: '#front', down: '#top', up: '#top', north: '#front', east: '#side', south: '#side', west: '#side' } },
    'leaves': { parent: 'block', elements: [{ from: [0, 0, 0], to: [16, 16, 16], faces: Object.fromEntries(['down', 'up', 'north', 'south', 'west', 'east'].map((f) => [f, { texture: '#all', tintindex: 0 }])) }] },
    'oak_log': { parent: 'cube_column', textures: { end: 'block/oak_log_top', side: 'block/oak_log' } },
    'oak_log_horizontal': { parent: 'cube_column', textures: { end: 'block/oak_log_top', side: 'block/oak_log' } },
    'furnace': { parent: 'orientable', textures: { front: 'block/furnace_front', side: 'block/furnace_side', top: 'block/furnace_top' } },
    'oak_leaves': { parent: 'leaves', textures: { all: 'block/oak_leaves' } },
    'stone': { parent: 'cube_all', textures: { all: 'block/stone' } },
    'chest': { textures: { particle: 'block/oak_planks' } },
  };
  const src = {
    reads: 0,
    json: (file: string) => Promise.resolve(file === 'blocks_states.json' ? states : models),
    png: (path: string) => {
      src.reads++;
      return Promise.resolve(files[path]);
    },
  };
  return src;
}

const CUBE = [0, 0, 0, 16, 16, 16];
const tileOf = (code: number): number => Math.floor(code / 36);
const axesOf = (code: number): [number, number] => [Math.floor(code / 6) % 6, code % 6];

describe('the Java variant of a Bedrock block', () => {
  it('the states it reads: facing, axis, half (stairs, slabs, doors), open', () => {
    expect(javaProps({ pillar_axis: 'x' })).toEqual({ axis: 'x' });
    expect(javaProps({ 'minecraft:cardinal_direction': 'east' })).toEqual({ facing: 'east' });
    expect(javaProps({ weirdo_direction: 2, upside_down_bit: true })).toEqual({ facing: 'south', half: 'top' });
    expect(javaProps({ 'minecraft:vertical_half': 'top' })).toEqual({ type: 'top' });
    expect(javaProps({ 'minecraft:cardinal_direction': 'north', open_bit: false }, true)).toEqual({ facing: 'north', half: 'upper', open: 'false' });
  });

  it('the variant that matches; the plain one where the states say nothing; multipart takes its unconditional part', () => {
    const log = { variants: { 'axis=x': { model: 'h', x: 90, y: 90 }, 'axis=y': { model: 'v' }, 'axis=z': { model: 'h', x: 90 } } };
    expect(pickVariant(log, { axis: 'x' })).toEqual({ model: 'h', x: 90, y: 90, uvlock: false });
    expect(pickVariant(log, {})).toEqual({ model: 'v', x: 0, y: 0, uvlock: false }); // axis=y is the plain one
    const stairs = { variants: { 'facing=east,half=bottom,shape=straight': { model: 's' }, 'facing=east,half=bottom,shape=outer_left': { model: 'o' }, 'facing=west,half=bottom,shape=straight': { model: 's', y: 180, uvlock: true } } };
    expect(pickVariant(stairs, { facing: 'west', half: 'bottom' })).toEqual({ model: 's', x: 0, y: 180, uvlock: true });
    expect(pickVariant({ multipart: [{ apply: { model: 'post' } }, { apply: { model: 'side' }, when: { north: 'true' } }] }, {})?.model).toBe('post');
    expect(pickVariant(undefined, {})).toBeUndefined();
  });
});

describe('the atlas of a view (a fake package)', () => {
  it('per face its tile and texture axes: a log on its side shows rings at its ends, a furnace its front its way; the chest stays in colour', async () => {
    const t = new BlockTextures(fakeArt());
    const kinds = [
      { n: 'oak_log', s: { pillar_axis: 'x' }, b: CUBE },
      { n: 'oak_log', s: { pillar_axis: 'y' }, b: CUBE },
      { n: 'furnace', s: { 'minecraft:cardinal_direction': 'east' }, b: CUBE },
      { n: 'oak_leaves', b: CUBE },
      { n: 'chest', b: [1, 0, 1, 15, 14, 15] },
      { n: 'stone', b: [0, 0, 0, 16, 8, 16] },
    ];
    const v = await t.view(kinds);
    expect(v.key).toMatch(/^[0-9a-f]{16}$/);
    expect(v.faces[4]).toBeNull();
    const [logX, logY, furnace, leaves, , slab] = v.faces as number[][];
    const at = (codes: number[], face: string): number => codes[FACE_ORDER.indexOf(face as never)]!;
    // the rings: on +x/-x for axis x, on +y/-y for axis y; the bark on the rest
    const rings = tileOf(at(logY!, 'up'));
    expect([tileOf(at(logX!, 'east')), tileOf(at(logX!, 'west'))]).toEqual([rings, rings]);
    expect(tileOf(at(logX!, 'up'))).not.toBe(rings);
    expect(tileOf(at(logY!, 'east'))).toBe(tileOf(at(logX!, 'up')));
    // the furnace's front to the east, its top up
    const front = tileOf(at(furnace!, 'east'));
    expect(new Set(['west', 'north', 'south'].map((f) => tileOf(at(furnace!, f))))).not.toContain(front);
    // an unturned side's texture: right along +x on south, down along -y
    expect(axesOf(at(slab!, 'south'))).toEqual([0, 3]);
    expect(axesOf(at(slab!, 'up'))).toEqual([0, 4]);
    expect(faceCode(2, 0, 3)).toBe(2 * 36 + 3);
    expect(leaves!.every((c) => tileOf(c) === tileOf(leaves![0]!))).toBe(true);
    // the atlas: tiles of 18 pixels (the edge repeated), the leaves tinted, cached by its key
    const png = (await t.atlas(v.key))!;
    const img = decodePng(png);
    expect(img.w).toBe(colsOf(v.tiles) * TILE_CELL);
    const px = (tile: number, x: number, y: number): number[] => {
      const ox = (tile % v.cols) * TILE_CELL + 1 + x;
      const oy = Math.floor(tile / v.cols) * TILE_CELL + 1 + y;
      return [...img.data.subarray((oy * img.w + ox) * 4, (oy * img.w + ox) * 4 + 4)];
    };
    expect(px(rings, 0, 0)).toEqual([255, 0, 0, 255]); // the marked corner
    expect(px(rings, -1, -1)).toEqual([255, 0, 0, 255]); // repeated into the edge
    const leaf = px(tileOf(leaves![0]!), 5, 5);
    expect(leaf[3]).toBe(128);
    expect(leaf[1]).toBeGreaterThan(leaf[0]!); // the foliage green
    expect(await t.atlas(v.key)).toBe(png);
    expect(await t.atlas('0123456789abcdef')).toBeUndefined();
  });

  it('a texture code read on the client: the cell\'s middle maps to the tile\'s, a slab\'s side shows the texture\'s lower half', () => {
    const faces = FACE_ORDER.map(() => faceCode(1, 0, 3)); // tile 1, right +x, down -y on every face (a test)
    const uv = boxUv([0, 0, 0, 16, 8, 16], faces, 2, 1);
    const pos = boxGeometry([0, 0, 0, 16, 8, 16]).pos;
    // the +z face's vertices: u from x, v from 1 - y (the top of the slab at y 0.5 is the texture's middle)
    const south = 4 * 6;
    for (let i = south; i < south + 6; i++) {
      const x = pos[i * 3]!;
      const y = pos[i * 3 + 1]!;
      expect(uv[i * 2]).toBeCloseTo((TILE_CELL + 1 + x * 16) / (2 * TILE_CELL));
      expect(uv[i * 2 + 1]).toBeCloseTo((1 + (1 - y) * 16) / TILE_CELL);
    }
    // a door's upper box is laid from its own cell's middle
    const door = boxUv([0, 16, 6, 16, 32, 10], FACE_ORDER.map(() => faceCode(0, 0, 3)), 1, 1);
    const v = [...door.filter((_, i) => i % 2 === 1)];
    expect(Math.min(...v)).toBeCloseTo(1 / TILE_CELL);
    expect(Math.max(...v)).toBeCloseTo(17 / TILE_CELL);
  });
});

function host(): DesignHost {
  return {
    config: resolveDesignConfig({}), dir: undefined, key: () => ({ state: 'unset' }), log: silentLogger, world: () => undefined, asker: () => undefined, waypoint: () => undefined,
    dimension: () => 0, stock: () => ({ carried: new Map(), home: new Map() }), canGet: () => [], bill: () => undefined, taken: () => false, presets: () => PRESETS, now: () => Date.now(),
  };
}

const call = async (live: DesignsLive, url: string): Promise<{ status: number; body: Buffer; head: Record<string, unknown> }> => {
  const out = { status: 0, body: Buffer.alloc(0), head: {} as Record<string, unknown> };
  let done: () => void = () => undefined;
  const ended = new Promise<void>((r) => (done = r));
  const res = {
    headersSent: false,
    writeHead: (s: number, h?: Record<string, unknown>) => {
      out.status = s;
      out.head = h ?? {};
    },
    end: (b?: string | Buffer) => {
      out.body = b === undefined ? Buffer.alloc(0) : Buffer.from(b);
      done();
    },
  };
  expect(live.route()(url.split('?')[0]!, { method: 'GET', url, headers: {} } as never, res as never)).toBe(true);
  await ended;
  return out;
};

describe('the view\'s textures and the atlas route', () => {
  it('tex=1 adds the faces and the atlas\'s address; the atlas is a PNG kept as immutable; none without the art or without tex=1', async () => {
    const c = new DesignCommand(host());
    const live = new DesignsLive({ hub: new StreamHub({ boot: 'x' }), source: () => c, textures: new BlockTextures(fakeArt()) });
    const plain = JSON.parse((await call(live, `${DESIGN_VIEW_PATH}?preset=starter_house`)).body.toString()) as DesignView;
    expect(plain.tex).toBeUndefined();
    const v = JSON.parse((await call(live, `${DESIGN_VIEW_PATH}?preset=starter_house&tex=1`)).body.toString()) as DesignView;
    expect(v.tex?.atlas).toMatch(new RegExp(`^${DESIGN_ATLAS_PREFIX}[0-9a-f]{16}\\.png$`));
    expect(v.tex!.faces).toHaveLength(v.kinds.length);
    const a = await call(live, v.tex!.atlas);
    expect(a.status).toBe(200);
    expect(a.head['content-type']).toBe('image/png');
    expect(String(a.head['cache-control'])).toContain('immutable');
    expect(decodePng(a.body).w).toBe(v.tex!.cols * TILE_CELL);
    expect((await call(live, `${DESIGN_ATLAS_PREFIX}../x.png`)).status).toBe(404);
    const bare = new DesignsLive({ hub: new StreamHub({ boot: 'x' }), source: () => c });
    expect((JSON.parse((await call(bare, `${DESIGN_VIEW_PATH}?preset=starter_house&tex=1`)).body.toString()) as DesignView).tex).toBeUndefined();
    expect((await call(bare, v.tex!.atlas)).status).toBe(404);
  });
});

describe.skipIf(!assetDir())('the installed package (guard): every preset textured but its chests, each atlas within its budget', () => {
  it('the presets', async () => {
    const t = new BlockTextures(new FsAssets(assetDir()!));
    const c = new DesignCommand(host());
    const live = new DesignsLive({ hub: new StreamHub({ boot: 'x' }), source: () => c, textures: t });
    for (const name of PRESETS.keys()) {
      const v = (await live.view({ preset: name, tex: true })) as DesignView;
      const bare = v.kinds.filter((_, i) => v.tex!.faces[i] === null).map((k) => k.n);
      expect(bare.filter((n) => !n.endsWith('chest')), name).toEqual([]);
      const png = (await t.atlas(v.tex!.atlas.slice(DESIGN_ATLAS_PREFIX.length, -4)))!;
      show(`design atlas ${name} (${v.tex!.faces.flat().length} faces)`, png.length, PANEL_BUDGETS.designAtlas);
      expect(png.length).toBeLessThan(PANEL_BUDGETS.designAtlas);
    }
  });
});

describe('the "game textures" switch (fake DOM)', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'panel-designtex-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  it('absent without the art; off by default; on: kept on this device and the view asked with its atlas', async () => {
    const c = new DesignCommand(host());
    const live = new DesignsLive({ hub: new StreamHub({ boot: 'x' }), source: () => c, textures: new BlockTextures(fakeArt()) });
    const preset = JSON.parse((await call(live, `${DESIGN_VIEW_PATH}?preset=starter_house`)).body.toString()) as DesignView;
    const sum = live.summary();
    for (const icons of [false, true]) {
      const h = runPage(renderPanelPage(fullState({ icons: () => icons })), { stream: true, desktop: true });
      const asked: string[] = [];
      h.route = (url) => (url.startsWith(`${DESIGN_VIEW_PATH}?preset=`) ? (asked.push(url), answer(preset)) : undefined);
      h.tap('dt-designs');
      h.streams.at(-1)!.emit('designs', { snap: sum }, 'd.1');
      h.els.get('dg-presets')!.children[0]!.fire('click');
      await flush();
      await flush();
      expect(h.els.get('dg-texsw')!.hidden).toBe(!icons);
      expect(h.els.get('dg-tex')!.checked).toBe(false);
      expect(asked.at(-1)).not.toContain('tex=1');
      if (!icons) continue;
      h.els.get('dg-tex')!.checked = true;
      h.els.get('dg-tex')!.fire('change');
      await flush();
      await flush();
      expect(h.storage.get(DESIGN_TEX_KEY)).toBe('1');
      expect(asked.at(-1)).toContain('&tex=1');
      h.els.get('dg-tex')!.checked = false;
      h.els.get('dg-tex')!.fire('change');
      await flush();
      expect(h.storage.has(DESIGN_TEX_KEY)).toBe(false);
    }
  });
});
