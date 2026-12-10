// The Designs screen's game textures (docs/panel.md "Designs", decision 0061 addendum 2): the faces of a design's
// blocks drawn with the game's block textures, from the Java art of the minecraft-assets package (the same reader,
// Bedrock -> Java names and tints as the item icons and the map colours; nothing of the art is in git, nothing is
// fetched from elsewhere). Off unless the page asks for it (a per-device switch, off by default).
//
// Per kind of a view (a block name with its states): the Java block state's variant that matches the Bedrock states
// (facing, axis, half, type), its model resolved, and for each face direction the texture of its largest face there,
// with the faces of the same box laid over it (the grass block's side overlay), tinted as the game tints them (grass,
// leaves). The variant's x and y turns move the faces and turn their textures (a log on its side, a furnace's front).
// A kind's faces are tiles of one atlas per view (16 x 16 each with a 1-pixel edge repeated round it, so the nearest
// texel never bleeds into a neighbour): built on first use, kept by its key (a hash of its tiles), served as one PNG.
import { createHash } from 'node:crypto';
import { blockId } from '../../../skills/build/types.ts';
import { firstStateModel, javaBlockName, mapTint } from './colours.ts';
import { faceTexture, modelKey, resolveModel, type FaceName, type ModelElement, type RawModel, type ResolvedModel } from './models.ts';
import { decodePng, encodePng, firstFrame, overlay, tinted, type Raster } from './png.ts';
import { texturePath } from './book.ts';
import { ASSET_VERSION, type AssetSource } from './source.ts';

/** A tile's texels on each side, and its cell in the atlas (the tile and a 1-texel edge round it). */
export const TILE = 16;
export const TILE_CELL = TILE + 2;
/** Atlases kept built (PNG), and the tile lists kept by key (an atlas is asked for after its view). */
const ATLAS_KEEP = 24;
const KEYS_KEEP = 256;

/** The six faces in the order the view's box geometry draws them (client/scene.ts boxGeometry): +x, -x, +y, -y, +z, -z. */
export const FACE_ORDER: readonly FaceName[] = ['east', 'west', 'up', 'down', 'south', 'north'];
/** Axis codes: 0 +x, 1 -x, 2 +y, 3 -y, 4 +z, 5 -z. */
type V = [number, number, number];
const AXES: readonly V[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const axisOf = (v: V): number => AXES.findIndex((a) => a[0] === v[0] && a[1] === v[1] && a[2] === v[2]);
const NORMAL: Readonly<Record<FaceName, V>> = { east: [1, 0, 0], west: [-1, 0, 0], up: [0, 1, 0], down: [0, -1, 0], south: [0, 0, 1], north: [0, 0, -1] };
/** A face's texture frame when nothing turns it (the game's default uv): the texture's right and down in the world. */
const FRAME: Readonly<Record<FaceName, [V, V]>> = {
  up: [[1, 0, 0], [0, 0, 1]],
  down: [[1, 0, 0], [0, 0, -1]],
  north: [[-1, 0, 0], [0, -1, 0]],
  south: [[1, 0, 0], [0, -1, 0]],
  west: [[0, 0, 1], [0, -1, 0]],
  east: [[0, 0, -1], [0, -1, 0]],
};

/** One face's code in a view: tile * 36 + right axis * 6 + down axis (client/scene.ts faceUv reads it); -1 none. */
export const faceCode = (tile: number, right: number, down: number): number => tile * 36 + right * 6 + down;

/** A tile: its layers (texture paths with their tints), bottom first. */
interface TileSpec {
  layers: { path: string; tint?: number }[];
}
const tileKey = (t: TileSpec): string => t.layers.map((l) => `${l.path}${l.tint !== undefined ? `*${l.tint.toString(16)}` : ''}`).join('+');

/** The Java properties a Bedrock block's states say (the ones that choose a model's variant). */
export function javaProps(states: Readonly<Record<string, unknown>> = {}, upper = false): Record<string, string> {
  const out: Record<string, string> = {};
  const str = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : '');
  const on = (v: unknown): boolean => v === true || v === 1 || v === '1' || v === 'true';
  const card = str(states['minecraft:cardinal_direction'] ?? states['minecraft:facing_direction']);
  if (/^(north|south|east|west|up|down)$/.test(card)) out.facing = card;
  if (typeof states.facing_direction === 'number') out.facing = ['down', 'up', 'north', 'south', 'west', 'east'][states.facing_direction] ?? 'north';
  if (typeof states.weirdo_direction === 'number') out.facing = ['east', 'west', 'south', 'north'][states.weirdo_direction] ?? 'east';
  if ('pillar_axis' in states) out.axis = str(states.pillar_axis) || 'y';
  if ('upside_down_bit' in states) out.half = on(states.upside_down_bit) ? 'top' : 'bottom';
  if ('minecraft:vertical_half' in states) out.type = str(states['minecraft:vertical_half']) === 'top' ? 'top' : 'bottom';
  if ('upper_block_bit' in states || upper) out.half = upper || on(states.upper_block_bit) ? 'upper' : 'lower';
  if ('open_bit' in states) out.open = on(states.open_bit) ? 'true' : 'false';
  return out;
}

/** Values a variant's property is taken at when the states say nothing of it. */
const PLAIN = new Set(['straight', 'false', 'none', 'lower', 'bottom', 'floor', 'left', 'single', 'y', 'north', '0', 'low', 'side']);

/** The variant of a block state file for these properties: its model and turns; undefined: no model (water, an entity). */
export function pickVariant(state: unknown, props: Readonly<Record<string, string>>): { model: string; x: number; y: number; uvlock: boolean } | undefined {
  if (typeof state !== 'object' || state === null) return undefined;
  const s = state as { variants?: Record<string, unknown>; multipart?: { apply?: unknown; when?: unknown }[] };
  const one = (v: unknown): { model: string; x: number; y: number; uvlock: boolean } | undefined => {
    const m = (Array.isArray(v) ? (v as unknown[])[0] : v) as { model?: unknown; x?: unknown; y?: unknown; uvlock?: unknown } | undefined;
    return typeof m?.model === 'string' ? { model: m.model, x: typeof m.x === 'number' ? m.x : 0, y: typeof m.y === 'number' ? m.y : 0, uvlock: m.uvlock === true } : undefined;
  };
  if (s.variants) {
    let best: { score: number; v: ReturnType<typeof one> } | undefined;
    for (const [key, v] of Object.entries(s.variants)) {
      let score = 0;
      let ok = true;
      for (const kv of key ? key.split(',') : []) {
        const [k, val] = kv.split('=') as [string, string];
        const want = props[k];
        if (want !== undefined) {
          if (want === val) score += 4;
          else ok = false;
        } else if (PLAIN.has(val)) score += 1;
      }
      if (!ok) continue;
      if (!best || score > best.score) best = { score, v: one(v) };
    }
    return best?.v;
  }
  for (const part of s.multipart ?? []) if (part.when === undefined) return one(part.apply);
  return one(s.multipart?.[0]?.apply);
}

// ---- turning: a variant's x then y, as the game turns a model (x: 90 takes north to down, y: 90 north to east)
const turnX = (v: V, deg: number): V => {
  let o = v;
  for (let i = 0; i < ((deg / 90) % 4 + 4) % 4; i++) o = [o[0], o[2], -o[1]];
  return o;
};
const turnY = (v: V, deg: number): V => {
  let o = v;
  for (let i = 0; i < ((deg / 90) % 4 + 4) % 4; i++) o = [-o[2], o[1], o[0]];
  return o;
};
const turned = (v: V, x: number, y: number): V => turnY(turnX(v, x), y).map((n) => (n === 0 ? 0 : n)) as V;
const faceOf = (v: V): FaceName => (Object.keys(NORMAL) as FaceName[]).find((f) => NORMAL[f].every((n, i) => n === v[i]))!;

/** The face of the model's largest box toward a direction, with the faces of the same box laid over it. */
function facesToward(m: ResolvedModel, dir: FaceName, upper: boolean): { ref: string; tint: boolean }[] {
  let best: ModelElement | undefined;
  let area = -1;
  const span = (e: ModelElement): number => {
    const d = NORMAL[dir];
    const a = [e.to[0] - e.from[0], e.to[1] - e.from[1], e.to[2] - e.from[2]];
    return d[0] ? a[1]! * a[2]! : d[1] ? a[0]! * a[2]! : a[0]! * a[1]!;
  };
  for (const e of m.elements) {
    if (e.rotation !== undefined || !e.faces[dir]) continue;
    const s = span(e) + (upper ? e.to[1] : -e.from[1]) * 0.001;
    if (s > area) {
      area = s;
      best = e;
    }
  }
  if (!best) return [];
  const same = m.elements.filter((e) => e.rotation === undefined && e.faces[dir] && e.from.every((n, i) => n === best.from[i]) && e.to.every((n, i) => n === best.to[i]));
  const out: { ref: string; tint: boolean }[] = [];
  for (const e of same) {
    const f = e.faces[dir]!;
    const ref = faceTexture(m, f.texture);
    if (ref !== undefined) out.push({ ref, tint: f.tintindex !== undefined });
  }
  return out;
}

interface Index {
  states: Record<string, unknown>;
  models: Map<string, RawModel>;
}

/** What a view asks for: its kinds (a name, its states, its boxes in sixteenths, 6 numbers a box). */
export interface TexKind {
  n: string;
  s?: Readonly<Record<string, unknown>> | undefined;
  b: readonly number[];
}

/** A view's textures: per kind its face codes (6 a box, FACE_ORDER) or null (drawn in its colour), and its atlas. */
export interface ViewTextures {
  key: string;
  tiles: number;
  cols: number;
  faces: (number[] | null)[];
}

export class BlockTextures {
  private readonly src: AssetSource;
  private index: Promise<Index> | undefined;
  /** Tile lists by atlas key (the next request for the PNG builds it), newest last. */
  private readonly keys = new Map<string, TileSpec[]>();
  private readonly built = new Map<string, Promise<Buffer | undefined>>();
  private readonly rasters = new Map<string, Promise<Raster | undefined>>();
  private readonly plans = new Map<string, { per: ({ tile: TileSpec; right: number; down: number } | null)[] } | null>();

  constructor(src: AssetSource) {
    this.src = src;
  }

  private load(): Promise<Index> {
    this.index ??= (async (): Promise<Index> => {
      const [states, models] = await Promise.all([this.src.json('blocks_states.json'), this.src.json('blocks_models.json')]);
      return { states: states as Record<string, unknown>, models: new Map(Object.entries(models as Record<string, RawModel>)) };
    })().catch((e: unknown) => {
      this.index = undefined;
      throw e;
    });
    return this.index;
  }

  /** A kind's six faces (FACE_ORDER) for its lower or upper cell: the tile and the texture's right and down axes; null: no art. */
  private plan(idx: Index, name: string, states: Readonly<Record<string, unknown>> | undefined, upper: boolean): { per: ({ tile: TileSpec; right: number; down: number } | null)[] } | null {
    const j = javaBlockName(blockId(name));
    const key = `${j}|${JSON.stringify(Object.entries(states ?? {}).sort())}|${upper ? 1 : 0}`;
    const hit = this.plans.get(key);
    if (hit !== undefined) return hit;
    const v = pickVariant(idx.states[j], javaProps(states, upper));
    const modelName = v?.model ?? firstStateModel(idx.states[j]) ?? (idx.models.has(j) ? j : undefined);
    const model = modelName === undefined ? undefined : resolveModel(idx.models, modelKey(modelName));
    let out: { per: ({ tile: TileSpec; right: number; down: number } | null)[] } | null = null;
    if (model?.elements.length) {
      const tint = mapTint(j);
      const per = FACE_ORDER.map((world) => {
        // the model's face that the variant's turns bring here, and its texture frame turned the same way
        const mf = (Object.keys(NORMAL) as FaceName[]).find((f) => faceOf(turned(NORMAL[f], v?.x ?? 0, v?.y ?? 0)) === world)!;
        let layers = facesToward(model, mf, upper);
        if (!layers.length) {
          // a thin shape has no face this way (a ladder's edge, a door's top): its particle texture there
          const p = faceTexture(model, '#particle');
          if (p === undefined) return null;
          layers = [{ ref: p, tint: false }];
        }
        const [r, d] = v && !v.uvlock && (v.x || v.y) ? FRAME[mf].map((a) => turned(a, v.x, v.y)) as [V, V] : FRAME[world];
        return { tile: { layers: layers.map((l) => ({ path: texturePath(l.ref), ...(l.tint && tint !== undefined ? { tint } : {}) })) }, right: axisOf(r), down: axisOf(d) };
      });
      if (per.some((f) => f !== null)) out = { per };
    }
    if (this.plans.size > 4096) this.plans.clear();
    this.plans.set(key, out);
    return out;
  }

  /** The faces of a view's kinds and the key of their atlas (none of them textured: key ''). */
  async view(kinds: readonly TexKind[]): Promise<ViewTextures> {
    const idx = await this.load();
    const tiles: TileSpec[] = [];
    const at = new Map<string, number>();
    const tileOf = (t: TileSpec): number => {
      const k = tileKey(t);
      let i = at.get(k);
      if (i === undefined) {
        i = tiles.length;
        tiles.push(t);
        at.set(k, i);
      }
      return i;
    };
    const faces = kinds.map((k) => {
      const nBoxes = Math.floor(k.b.length / 6);
      if (!nBoxes) return null;
      const codes: number[] = [];
      for (let i = 0; i < nBoxes; i++) {
        const upper = k.b[i * 6 + 1]! >= TILE;
        const p = this.plan(idx, k.n, k.s, upper);
        if (!p || p.per.some((f) => f === null)) return null;
        for (const f of p.per) codes.push(faceCode(tileOf(f!.tile), f!.right, f!.down));
      }
      return codes;
    });
    if (!tiles.length) return { key: '', tiles: 0, cols: 0, faces };
    const key = createHash('sha1').update(`${ASSET_VERSION}\n${tiles.map(tileKey).join('\n')}`).digest('hex').slice(0, 16);
    this.keys.delete(key);
    this.keys.set(key, tiles);
    while (this.keys.size > KEYS_KEEP) this.keys.delete(this.keys.keys().next().value!);
    return { key, tiles: tiles.length, cols: colsOf(tiles.length), faces };
  }

  /** The atlas PNG of a key a view gave; undefined: an unknown key (the server started again since). */
  atlas(key: string): Promise<Buffer | undefined> {
    const tiles = this.keys.get(key);
    if (!tiles) return Promise.resolve(undefined);
    let p = this.built.get(key);
    if (!p) {
      p = this.make(tiles).catch((e: unknown) => {
        this.built.delete(key); // a read error is not an answer
        throw e;
      });
      this.built.set(key, p);
      while (this.built.size > ATLAS_KEEP) this.built.delete(this.built.keys().next().value!);
    }
    return p;
  }

  private raster(path: string): Promise<Raster | undefined> {
    let p = this.rasters.get(path);
    if (!p) {
      p = this.src.png(path).then((b) => (b ? firstFrame(decodePng(b)) : undefined));
      this.rasters.set(path, p);
    }
    return p;
  }

  private async make(tiles: readonly TileSpec[]): Promise<Buffer | undefined> {
    const cols = colsOf(tiles.length);
    const rows = Math.ceil(tiles.length / cols);
    const w = cols * TILE_CELL;
    const h = rows * TILE_CELL;
    const data = new Uint8Array(w * h * 4);
    for (let i = 0; i < tiles.length; i++) {
      let img: Raster | undefined;
      for (const l of tiles[i]!.layers) {
        const r0 = await this.raster(l.path);
        if (!r0) continue;
        const r = r0.w === TILE && r0.h === TILE ? r0 : scaleTo(r0, TILE);
        const layer = l.tint !== undefined ? tinted(r, l.tint) : r;
        img = img ? overlay(img, layer) : layer;
      }
      if (!img) continue;
      const ox = (i % cols) * TILE_CELL;
      const oy = Math.floor(i / cols) * TILE_CELL;
      // the tile, and its edge texels repeated one texel out
      for (let y = -1; y <= TILE; y++) {
        for (let x = -1; x <= TILE; x++) {
          const sx = Math.min(TILE - 1, Math.max(0, x));
          const sy = Math.min(TILE - 1, Math.max(0, y));
          const s = (sy * TILE + sx) * 4;
          const d = ((oy + 1 + y) * w + ox + 1 + x) * 4;
          data.set(img.data.subarray(s, s + 4), d);
        }
      }
    }
    return encodePng({ w, h, data });
  }
}

/** Columns of an atlas of n tiles (about square). */
export const colsOf = (n: number): number => Math.max(1, Math.ceil(Math.sqrt(n)));

function scaleTo(r: Raster, n: number): Raster {
  const out = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const sx = Math.floor((x * r.w) / n);
      const sy = Math.floor((y * r.h) / n);
      out.set(r.data.subarray((sy * r.w + sx) * 4, (sy * r.w + sx) * 4 + 4), (y * n + x) * 4);
    }
  }
  return { w: n, h: n, data: out };
}
