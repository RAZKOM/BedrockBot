// GET /map.json: the debug map's data. One schema for the builder (data.ts), the
// page (page.ts) and the tests. Chunk tiles carry per column the surface y and its cache class
// (0 air / nothing, 1 solid, 2 water, 3 avoid) as base64: `y` = 256 x int16 little endian (index
// z * 16 + x, -32768 = nothing), `c` = 256 x 2 bits (4 columns per byte, low bits first).
// decision 0060, additive: the surface layer (`s`, `p`, `sy`, `f`, `d`, `u`) and the
// response's `palette` (block names and map colours); see docs/world-cache.md "Debug map".
import { z } from 'zod';

export const MAP_JSON_VERSION = 1;

const num = z.number().refine(Number.isFinite, 'finite number');
const int = z.number().int();
export const Vec3Schema = z.object({ x: num, y: num, z: num });
const b64 = (bytes: number) => z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/).length(Math.ceil(bytes / 3) * 4);

export const MapTileSchema = z.object({
  cx: int,
  cz: int,
  /** Loaded now (live summary) or only remembered (cache). */
  live: z.boolean(),
  rev: int.nonnegative(),
  /** Wall-clock ms of the last change the cache saw. */
  updatedAt: num,
  y: b64(512),
  c: b64(64),
  /** surface block per column, 256 x u8 indices into `p` (255 = nothing recorded). Absent for a record without surface data. */
  s: b64(256).optional(),
  /** the tile's name table as indices into the response's `palette` (with `s`). */
  p: z.array(int.nonnegative()).max(255).optional(),
  /** surface y per column (256 x int16), only when it differs from `y` somewhere. */
  sy: b64(512).optional(),
  /** floor under a liquid surface, 256 x u8 indices into `p` (255 = none); only when the tile has a liquid column. */
  f: b64(256).optional(),
  /** liquid depth per column, 256 x u8 (0 = not a liquid; 255 = 255 or deeper); with `f`. */
  d: b64(256).optional(),
  /** the under-roof layer (roofed dimensions: the Nether), same encoding, y always present. */
  u: z.object({ s: b64(256), sy: b64(512), f: b64(256).optional(), d: b64(256).optional() }).optional(),
});

/**
 * Decision 0062 (docs/dev/map.md "Wire"): the compact tile of the map screen (GET /api/map/tiles and the
 * `map` stream topic). The same fields as a /map.json tile, except: `p` indexes the panel's global
 * palette (sent once per client), the heights are `yb` + `y8` (256 x u8 offsets from yb, 255 = nothing)
 * when the tile's range fits (else `y` as before), and the surface y is `sd` (256 x int8, sy - y) when
 * every offset fits (else `sy` as before).
 */
export const CompactTileSchema = MapTileSchema.omit({ y: true }).extend({
  y: b64(512).optional(),
  yb: int.optional(),
  y8: b64(256).optional(),
  sd: b64(256).optional(),
});

/** Decision 0062: one tile of a Y-slice (GET /api/map/slice): the class of every column at `y`; loaded columns also the block name (`n`, u8 into `p`, 255 = none). */
export const SliceTileSchema = z.object({
  cx: int,
  cz: int,
  live: z.boolean(),
  updatedAt: num,
  y: int,
  c: b64(64),
  n: b64(256).optional(),
  p: z.array(int.nonnegative()).max(255).optional(),
});

const b64any = z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/);
const b64len = (s: string | undefined, bytes: number): boolean => s === undefined || s.length === Math.ceil(bytes / 3) * 4;

/**
 * decision 0141, docs/dev/map.md "Overview": one square of the map's overview (GET /api/map/overview):
 * a region (32 x 32 chunks) at `lvl` blocks per pixel (4: 128 x 128 pixels, 16: 32 x 32), pixel index
 * pz * w + px. Per pixel the most common surface name of its columns (`n`, u8 into `p`, which indexes the
 * global palette; 255 = no name: the class colour), the mean surface y (`yb` + `y8` u8 offsets, 255 =
 * nothing, else `y` int16), the class (`c`, 2 bits) and, when the square has a liquid, the mean depth
 * (`d`, u8). Per chunk (lz * 32 + lx) `t`: u16 minutes before the answer's `ts` the cache last saw it
 * change (0 = loaded now, 65535 = never seen). `same` (no pixels): the client's `ver` is current.
 */
export const OverviewSquareSchema = z
  .object({
    rx: int,
    rz: int,
    lvl: z.union([z.literal(4), z.literal(16)]),
    ver: int.nonnegative(),
    same: z.literal(true).optional(),
    w: z.union([z.literal(128), z.literal(32)]).optional(),
    p: z.array(int.nonnegative()).max(255).optional(),
    n: b64any.optional(),
    yb: int.optional(),
    y8: b64any.optional(),
    y: b64any.optional(),
    c: b64any.optional(),
    d: b64any.optional(),
    t: b64any.optional(),
  })
  .strict()
  .refine((s) => s.same === true || (s.w === 512 / s.lvl && s.n !== undefined && s.c !== undefined && s.t !== undefined && (s.y8 !== undefined) !== (s.y !== undefined)), 'a square has its pixels or says same')
  .refine((s) => {
    const px = (s.w ?? 0) ** 2;
    return b64len(s.n, px) && b64len(s.y8, px) && b64len(s.y, 2 * px) && b64len(s.c, Math.ceil(px / 4)) && b64len(s.d, px) && b64len(s.t, 2048);
  }, 'field lengths match w');

export type OverviewSquareJson = z.infer<typeof OverviewSquareSchema>;

/** a block name of the response and its map colour (`#rrggbb`), null when there is no art for it (draw the class colour). */
export const MapPaletteEntrySchema = z.object({ name: z.string().min(1).max(64), rgb: z.string().regex(/^#[0-9a-f]{6}$/).nullable() });

export const MapEntitySchema = z.object({
  id: z.string(),
  type: z.string(),
  name: z.string().optional(),
  kind: z.enum(['player', 'hostile', 'neutral', 'passive', 'item', 'other']),
  /** Feet position. */
  x: num,
  y: num,
  z: num,
});

export const MapWaypointSchema = z.object({ name: z.string(), x: num, y: num.nullable(), z: num });

export const MapJsonSchema = z
  .object({
    v: z.literal(MAP_JSON_VERSION),
    ts: num,
    server: z.string().nullable(),
    dimension: int,
    /** Tiles changed after this rev are newer than this response (pass it back as `since`). */
    rev: int.nonnegative(),
    /** The window: chunks cx0..cx1, cz0..cz1 around `center`. */
    center: z.object({ cx: int, cz: int }),
    radius: int.min(0).max(64),
    window: z.object({ cx0: int, cz0: int, cx1: int, cz1: int }),
    /** Tiles of the window that changed since `since`, plus every tile outside the caller's previous window. */
    tiles: z.array(MapTileSchema),
    /** block names the tiles' `p` tables point at, with their map colours. */
    palette: z.array(MapPaletteEntrySchema),
    bot: z.object({ x: num, y: num, z: num, yaw: num }).nullable(),
    /** Feet positions sampled about once a second (newest last); `jump`: the bot got here by a jump (Track MP2: a teleport, a respawn, a gap), not joined to the point before. */
    trail: z.array(Vec3Schema.extend({ jump: z.literal(true).optional() })),
    nav: z.object({
      busy: z.boolean(),
      running: z.string().nullable(),
      /** The current planned path when the navigator report exposes one (`lastGoto.path`), else null. */
      path: z.array(Vec3Schema).nullable(),
      /** The goal of the last goto as a point (block / near goals; xz goals at the bot's y), or null. */
      goal: Vec3Schema.nullable(),
      result: z.string().nullable(),
      plans: int.nonnegative(),
    }),
    entities: z.array(MapEntitySchema),
    home: Vec3Schema.nullable(),
    shelter: Vec3Schema.nullable(),
    waypoints: z.array(MapWaypointSchema),
    cache: z
      .object({
        dir: z.string(),
        live: int.nonnegative(),
        decoded: int.nonnegative(),
        regions: int.nonnegative(),
        approxBytes: int.nonnegative(),
        lookups: int.nonnegative(),
        corrections: int.nonnegative(),
        errors: int.nonnegative(),
      })
      .nullable(),
  })
  .strict();

export type MapJson = z.infer<typeof MapJsonSchema>;
export type MapTileJson = z.infer<typeof MapTileSchema>;
export type MapEntityJson = z.infer<typeof MapEntitySchema>;
export type MapPaletteEntry = z.infer<typeof MapPaletteEntrySchema>;
export type CompactTileJson = z.infer<typeof CompactTileSchema>;
export type SliceTileJson = z.infer<typeof SliceTileSchema>;
