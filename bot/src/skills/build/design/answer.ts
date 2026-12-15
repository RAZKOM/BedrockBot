// A design's answer and its file (docs/dev/design.md "The answer", decision 0170). A design is two parts: the structure
// (a preset or a new one, in its own frame) and the site work that fits it into the terrain (in the site's frame).
//
//   { "name": "oak_cottage", "about": "a one-room oak cottage on a cobblestone footing",
//     "structure": { "preset": "starter_house" },                       // or a new one:
//     "structure": { "layers": [ ["#####", "#...#", "##D##"], ... ],    // the JSON layer format (formats/layers.ts)
//                    "legend": { "#": "oak_planks", "D": { "name": "wooden_door", "states": { ... } } },
//                    "clear": [ [1, 1, 1, 3, 3, 3] ] },                // its own cells dug to air, in its frame
//     "origin": [12, -1, 6], "rotation": 0,                              // the structure's min corner in the site, its turn
//     "site": { "dig":  [ [x1, y1, z1, x2, y2, z2] ],                   // site work, in the site's frame: dug to air
//               "fill": [ { "box": [...], "block": "cobblestone" } ],    // the free cells of a box get the block
//               "set":  [ { "box": [...], "block": "gravel" } ] } }      // every cell of a box becomes the block
//
// decision 0170 addendum 5 (Track DG5): a large structure is a program of shapes (program.ts) the bot expands into cells:
//
//     "structure": { "program": { "materials": {...}, "parts": {...}, "shapes": [...] } },
//     "origin": [0, 0, 0], "rotation": 0,                                // the program's 0, 0, 0 in the site, its turn
//     "site": { "level": [ { "area": [x1, z1, x2, z2], "y": 0 } ],        // the ground made level at y (cut and filled)
//               "footing": [ { "block": "cobblestone", "upTo": 0 } ] }   // free cells under the structure filled
//
// A program draws in the site's frame when origin is [0, 0, 0] and rotation 0 (else its 0, 0, 0 goes to origin, turned
// about it); its "air" cells are its clear cells. `level` and `footing` read the ground when the answer is placed, so a
// model that sees a large site as a coarse summary (site.ts) still meets the ground cell by cell.
//
// `origin` is where the structure's min corner goes in the site's frame (site.ts), after `rotation` (0, 90, 180, 270
// clockwise from above, the min corner of the turned frame as the anchor: formats/index.ts placeStructure). Its clear
// boxes are cells of its own frame and turn with it: layers skip air, so what is dug is a field of its own. The site
// work is not turned: levelling, a footing down to solid ground, a cut into a slope, trees in the way, a way down to a
// buried door, paths and steps, a retaining wall. The builder digs every dug cell of both parts first, then builds the
// site work's blocks, then the structure. The file keeps the structure's layers padded to its frame (the copies of a
// repeating preset drawn out), so `!build file <name>` reads the size the checks turned, and the design's place in the
// world: `at`, `rotation`, the cells to dig, the site work's cells.
import { z } from 'zod';
import { placeStructure, type Rotation } from '../formats/index.ts';
import { readLayers } from '../formats/layers.ts';
import type { Structure } from '../formats/mcstructure.ts';
import { unfence } from '../../../nl/anthropic.ts';
import type { BuildBlock, Cell } from '../types.ts';
import { LegendValueSchema, MAX_REPEAT, presetStructure, type LegendValue, type Preset } from './presets.ts';
import { expandProgram, ProgramError, readProgram, type Expanded } from './program.ts';
import type { SiteSlice } from './site.ts';

/** A design's name: lower case letters, digits and `_` (a file name and a `!build design` argument). */
export const DESIGN_NAME_RE = /^[a-z0-9][a-z0-9_]{0,39}$/;
/** Clear boxes (and site work entries of each kind) an answer may have. */
export const MAX_CLEAR_BOXES = 256;
/**
 * A design's frame on each axis (decision 0170 addendum 5: 256 across and 128 high, the largest site; the site read for
 * the request is the real bound: every cell must lie in it).
 */
export const MAX_DESIGN_SIDE = 256;
export const MAX_DESIGN_TALL = 128;
/** Site work cells at most (all its boxes, and the cells its `level` and `footing` reach). */
export const MAX_SITE_CELLS = 1_000_000;

/**
 * How large an answer may be: a design's site (256 x 128 x 256), or a bridge's strip (decision 0170 addendum 2: up to
 * 256 long and its site work's boxes one per pillar and landing).
 */
export interface DesignLimits {
  side: number;
  tall: number;
  boxes: number;
  siteCells: number;
}
export const DESIGN_LIMITS: DesignLimits = { side: MAX_DESIGN_SIDE, tall: MAX_DESIGN_TALL, boxes: MAX_CLEAR_BOXES, siteCells: MAX_SITE_CELLS };

const Int = z.number().int();
const Box = z.tuple([Int, Int, Int, Int, Int, Int]);
const BlockBox = z.object({ box: Box, block: LegendValueSchema }).strict();
const Area = z.tuple([Int, Int, Int, Int]);
/** A program as the schema sees it (program.ts readProgram checks its shapes). */
const ProgramSchema = z.object({ materials: z.record(z.string(), z.unknown()).optional(), parts: z.record(z.string(), z.array(z.unknown())).optional(), shapes: z.array(z.unknown()).min(1) }).strict();
/** decision 0170 addendum 5: the ground of an area made level at `y` (dug above, free cells filled under). */
const LevelSchema = z.object({ area: Area, y: Int, block: LegendValueSchema.optional(), top: LegendValueSchema.optional() }).strict();
/** decision 0170 addendum 5: the free cells under the structure's lowest block of each column (at `upTo` or lower) filled to the ground. */
const FootingSchema = z.object({ block: LegendValueSchema, upTo: Int, area: Area.optional(), depth: Int.min(1).max(128).optional() }).strict();
/** How deep a footing goes at most when the answer names no depth. */
export const FOOTING_DEPTH = 48;

/** The answer's schema for these limits. */
export function answerSchema(l: DesignLimits = DESIGN_LIMITS) {
  return z
    .object({
      name: z.string().regex(DESIGN_NAME_RE, 'name: lower case letters, digits and _ (at most 40)'),
      about: z.string().min(1).max(160),
      structure: z
        .object({
          preset: z.string().optional(),
          repeat: Int.min(1).max(MAX_REPEAT).optional(),
          layers: z.array(z.array(z.string().max(l.side))).min(1).max(l.tall).optional(),
          legend: z.record(z.string(), LegendValueSchema).optional(),
          clear: z.array(Box).max(l.boxes).optional(),
          program: ProgramSchema.optional(),
        })
        .strict(),
      origin: z.tuple([Int, Int, Int]),
      rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
      site: z
        .object({
          dig: z.array(Box).max(l.boxes).optional(),
          fill: z.array(BlockBox).max(l.boxes).optional(),
          set: z.array(BlockBox).max(l.boxes).optional(),
          level: z.array(LevelSchema).max(l.boxes).optional(),
          footing: z.array(FootingSchema).max(l.boxes).optional(),
        })
        .strict()
        .optional(),
    })
    .strict();
}

export const DesignAnswerSchema = answerSchema();

export type DesignAnswer = z.infer<typeof DesignAnswerSchema>;
type Box6 = [number, number, number, number, number, number];

/** The JSON object of an answer text: the text itself, a fenced block, or the span from the first `{` to the last `}`. */
export function answerJson(text: string): unknown {
  const t = unfence(text);
  try {
    return JSON.parse(t);
  } catch {
    const a = t.indexOf('{');
    const b = t.lastIndexOf('}');
    if (a < 0 || b <= a) throw new Error('the answer holds no JSON object');
    try {
      return JSON.parse(t.slice(a, b + 1));
    } catch (e) {
      throw new Error(`the answer's JSON does not parse (${e instanceof Error ? e.message.slice(0, 120) : String(e)})`, { cause: e });
    }
  }
}

/** The answer's design, or what is wrong with its shape (each a line the repair round sends back). */
export function parseAnswer(text: string, limits: DesignLimits = DESIGN_LIMITS): { ok: true; answer: DesignAnswer } | { ok: false; errors: string[] } {
  let raw: unknown;
  try {
    raw = answerJson(text);
  } catch (e) {
    return { ok: false, errors: [e instanceof Error ? e.message : String(e)] };
  }
  const r = (limits === DESIGN_LIMITS ? DesignAnswerSchema : answerSchema(limits)).safeParse(raw);
  if (!r.success) return { ok: false, errors: r.error.issues.slice(0, 20).map((i) => `${i.path.join('.') || 'answer'}: ${i.message}`) };
  const st = r.data.structure;
  if (st.program !== undefined) {
    if (st.preset !== undefined || st.layers || st.legend || st.clear || st.repeat !== undefined) return { ok: false, errors: ['structure: a "program" stands alone (no "preset", "repeat", "layers", "legend" or "clear" beside it)'] };
    const pr = readProgram(st.program, 'structure.program');
    if (!pr.ok) return { ok: false, errors: pr.errors };
    return { ok: true, answer: r.data };
  }
  if (st.preset !== undefined && (st.layers || st.legend || st.clear)) return { ok: false, errors: ['structure: either "preset" (with "repeat") or "layers" and "legend" (with "clear"), not both'] };
  if (st.preset === undefined && (!st.layers || !st.legend)) return { ok: false, errors: ['structure: give "preset" (a preset\'s name), a new structure\'s "layers" and "legend", or a "program" of shapes'] };
  if (st.preset === undefined && st.repeat !== undefined) return { ok: false, errors: ['structure.repeat: only with a preset that repeats'] };
  return { ok: true, answer: r.data };
}

/** A site work block: `fill` goes in a free cell only (the ground's solid blocks stay), `set` in any (what is there is dug). */
export type SitePlace = BuildBlock & { mode: 'fill' | 'set' };

/** The design in the world: its structure's blocks and dug cells, its site work, its min corner and turned size. */
export interface PlacedDesign {
  /** The structure as `!build file` reads the saved file (the padded frame). */
  structure: Structure;
  /** The padded layers and the legend (the saved file's). */
  layers: string[][];
  legend: Record<string, LegendValue>;
  at: Cell;
  rotation: Rotation;
  /** The turned frame's size in the world. */
  size: Cell;
  /** The structure's blocks and its own clear cells, in the world. */
  places: BuildBlock[];
  clears: Cell[];
  /** The site work in the world: its blocks (later boxes over earlier ones, `set` over `fill`) and its dug cells. */
  site: { places: SitePlace[]; digs: Cell[] };
  preset?: string;
  repeat?: number;
}

/** The cells of a box (inclusive corners, either order). */
function boxCells(b: Box6): Cell[] {
  const [x1, y1, z1, x2, y2, z2] = b;
  const out: Cell[] = [];
  for (let x = Math.min(x1, x2); x <= Math.max(x1, x2); x++) for (let y = Math.min(y1, y2); y <= Math.max(y1, y2); y++) for (let z = Math.min(z1, z2); z <= Math.max(z1, z2); z++) out.push({ x, y, z });
  return out;
}
const boxSize = (b: Box6): number => (Math.abs(b[3] - b[0]) + 1) * (Math.abs(b[4] - b[1]) + 1) * (Math.abs(b[5] - b[2]) + 1);
const legendBlock = (v: LegendValue): { name: string; states?: Record<string, string | number | boolean> } => (typeof v === 'string' ? { name: v } : { name: v.name, ...(v.states ? { states: v.states } : {}) });

/** Characters a program's legend uses, in order (the layer format's `.` and space are no block). */
function legendChar(i: number): string {
  const ascii = '#abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!$%&*+-/:;<=>?@^_~|()[]{},\'`';
  if (i < ascii.length) return ascii[i]!;
  i -= ascii.length;
  // Latin-1 and Latin Extended (no × or ÷), Greek, Cyrillic, then the CJK block: one code point each, never a surrogate
  const ranges: [number, number][] = [
    [0xc0, 0xd6],
    [0xd8, 0xf6],
    [0xf8, 0x24f],
    [0x391, 0x3a1],
    [0x3a3, 0x3c9],
    [0x410, 0x44f],
    [0x4e00, 0x9fff],
  ];
  for (const [a, b] of ranges) {
    if (i <= b - a) return String.fromCodePoint(a + i);
    i -= b - a + 1;
  }
  throw new Error('too many kinds for a legend');
}

/** A program's expansion as the layer format holds it: its layers (rows trimmed), legend, blocks and air cells (frame from its min). */
export function programLayers(e: Expanded, name: string): { layers: string[][]; legend: Record<string, LegendValue>; structure: Structure; clears: Cell[] } {
  const [sx, sy, sz] = e.size;
  const chars = new Map<number, string>();
  const legend: Record<string, LegendValue> = {};
  const blocks: BuildBlock[] = [];
  const clears: Cell[] = [];
  const layers: string[][] = [];
  for (let y = 0; y < sy; y++) {
    const rows: string[] = [];
    for (let z = 0; z < sz; z++) {
      let row = '';
      let pending = 0;
      for (let x = 0; x < sx; x++) {
        const v = e.cells[(y * sz + z) * sx + x]!;
        if (v < 2) {
          if (v === 1) clears.push({ x, y, z });
          pending++;
          continue;
        }
        let ch = chars.get(v);
        const b = e.palette.list[v - 2]!;
        if (ch === undefined) {
          ch = legendChar(chars.size);
          chars.set(v, ch);
          legend[ch] = b.states ? { name: b.name, states: b.states as Record<string, string | number | boolean> } : b.name;
        }
        if (pending) row += ' '.repeat(pending);
        pending = 0;
        row += ch;
        blocks.push({ pos: { x, y, z }, name: b.name, ...(b.states ? { states: b.states } : {}) });
      }
      rows.push(row);
    }
    while (rows.length && rows[rows.length - 1] === '') rows.pop();
    layers.push(rows);
  }
  // the frame said by layer 0's rows and row 0's columns (formats/layers.ts reads the size from the longest of each)
  const l0 = layers[0]!;
  while (l0.length < sz) l0.push('');
  const w0 = [...l0[0]!].length;
  if (w0 < sx) l0[0] = l0[0]! + ' '.repeat(sx - w0);
  return { layers, legend, structure: { name, size: { x: sx, y: sy, z: sz }, blocks }, clears };
}

/** Where the turned frame's min corner lands for a program whose 0, 0, 0 goes to `at0`, turned `rot` about it. */
function programAt(e: Expanded, at0: Cell, rot: Rotation): Cell {
  const [mx, my, mz] = e.min;
  const [sx, , sz] = e.size;
  switch (rot) {
    case 90:
      return { x: at0.x - (mz + sz - 1), y: at0.y + my, z: at0.z + mx };
    case 180:
      return { x: at0.x - (mx + sx - 1), y: at0.y + my, z: at0.z - (mz + sz - 1) };
    case 270:
      return { x: at0.x + mz, y: at0.y + my, z: at0.z - (mx + sx - 1) };
    default:
      return { x: at0.x + mx, y: at0.y + my, z: at0.z + mz };
  }
}

/**
 * Turn and place an answer at the site (origin = the site frame's world cell of x 0, y 0, z 0); `presets` are the ones
 * a structure may name; `slice` the site, which a `level` or a `footing` reads (an answer with one and no site is refused).
 */
export function placeAnswer(a: DesignAnswer, origin: Cell, presets: ReadonlyMap<string, Preset> = new Map(), limits: DesignLimits = DESIGN_LIMITS, o: { slice?: SiteSlice | undefined } = {}): { ok: true; placed: PlacedDesign } | { ok: false; errors: string[] } {
  const st = a.structure;
  const errors: string[] = [];
  const rot: Rotation = a.rotation;
  const site = a.site;
  const siteBoxes = [...(site?.dig ?? []), ...(site?.fill ?? []).map((f) => f.box), ...(site?.set ?? []).map((f) => f.box)] as Box6[];
  let siteCells = siteBoxes.reduce((n, b) => n + boxSize(b), 0);
  const siteTooBig = siteCells > limits.siteCells ? `the site work's boxes hold ${siteCells} cells: at most ${limits.siteCells}` : undefined;
  let preset: Preset | undefined;
  let structure: Structure;
  let layers: string[][];
  let legend: Record<string, LegendValue>;
  let at: Cell;
  /** The structure's own clear cells in its frame (before the turn). */
  let clearCells: Cell[] = [];
  if (st.program !== undefined) {
    const r = readProgram(st.program, 'structure.program');
    if (!r.ok) return { ok: false, errors: r.errors };
    let e: Expanded;
    try {
      e = expandProgram(r.program, { side: limits.side, tall: limits.tall });
    } catch (err) {
      if (err instanceof ProgramError) return { ok: false, errors: [`structure.program: ${err.message}`] };
      throw err;
    }
    const pl = programLayers(e, a.name);
    structure = pl.structure;
    layers = pl.layers;
    legend = pl.legend;
    clearCells = pl.clears;
    at = programAt(e, { x: origin.x + a.origin[0], y: origin.y + a.origin[1], z: origin.z + a.origin[2] }, rot);
  } else {
    let src: { layers: string[][]; legend: Record<string, LegendValue>; clear: Box6[] };
    if (st.preset !== undefined) {
      preset = presets.get(st.preset);
      if (!preset) return { ok: false, errors: [`structure.preset: no preset "${st.preset.slice(0, 40)}" (the presets: ${[...presets.keys()].join(', ') || 'none'})`] };
      if (st.repeat !== undefined && st.repeat > 1 && !preset.repeat) return { ok: false, errors: [`structure.repeat: ${preset.name} does not repeat (only a preset with a repeat step does)`] };
      const t = presetStructure(preset, st.repeat ?? 1);
      src = { layers: t.layers, legend: t.legend, clear: t.clear };
    } else src = { layers: st.layers!, legend: st.legend!, clear: st.clear ?? [] };
    let s: Structure;
    try {
      s = readLayers(JSON.stringify({ name: a.name, layers: src.layers, legend: src.legend }), a.name);
    } catch (e) {
      return { ok: false, errors: [e instanceof Error ? e.message : String(e)] };
    }
    const frame = { ...s.size };
    src.clear.forEach((b, i) => {
      const [x1, y1, z1, x2, y2, z2] = b;
      if (Math.min(x1, y1, z1, x2, y2, z2) < 0) errors.push(`structure.clear[${i}]: coordinates are in the structure's own frame and start at 0`);
      frame.x = Math.max(frame.x, x1 + 1, x2 + 1);
      frame.y = Math.max(frame.y, y1 + 1, y2 + 1);
      frame.z = Math.max(frame.z, z1 + 1, z2 + 1);
    });
    if (frame.x > limits.side || frame.z > limits.side || frame.y > limits.tall) errors.push(`the structure is ${frame.x} x ${frame.y} x ${frame.z} (x, y, z) with its clear boxes: at most ${limits.side} x ${limits.tall} x ${limits.side}`);
    if (errors.length) return { ok: false, errors: siteTooBig ? [...errors, siteTooBig] : errors };
    // the layers padded to the frame: a layer for each y, layer 0 with a row for each z, its row 0 a column for each x
    layers = src.layers.map((l) => [...l]);
    while (layers.length < frame.y) layers.push([]);
    const l0 = layers[0]!;
    while (l0.length < frame.z) l0.push('');
    if ([...l0[0]!].length < frame.x) l0[0] = l0[0]! + ' '.repeat(frame.x - [...l0[0]!].length);
    legend = src.legend;
    structure = readLayers(JSON.stringify({ name: a.name, layers, legend }), a.name);
    const seen = new Set<string>();
    for (const b of src.clear) {
      for (const c of boxCells(b)) {
        const k = `${c.x},${c.y},${c.z}`;
        if (seen.has(k)) continue;
        seen.add(k);
        clearCells.push(c);
      }
    }
    at = { x: origin.x + a.origin[0], y: origin.y + a.origin[1], z: origin.z + a.origin[2] };
  }
  if (siteTooBig) errors.push(siteTooBig);
  if ((site?.level?.length || site?.footing?.length) && !o.slice) errors.push('site: "level" and "footing" need the site read (give boxes instead)');
  if (errors.length) return { ok: false, errors };
  const places = placeStructure(structure, at, rot);
  const clears = placeStructure({ size: structure.size, blocks: clearCells.map((pos) => ({ pos, name: 'air' })) }, at, rot).map((b) => b.pos);
  const size = rot === 90 || rot === 270 ? { x: structure.size.z, y: structure.size.y, z: structure.size.x } : { ...structure.size };
  // the site work: its frame is the site's, not turned
  const w = (c: Cell): Cell => ({ x: origin.x + c.x, y: origin.y + c.y, z: origin.z + c.z });
  const digSeen = new Set<string>();
  const digs: Cell[] = [];
  const dig = (c: Cell): void => {
    const k = `${c.x},${c.y},${c.z}`;
    if (digSeen.has(k)) return;
    digSeen.add(k);
    digs.push(c);
  };
  const sitePlace = new Map<string, SitePlace>();
  const put = (p: Cell, v: LegendValue, mode: 'fill' | 'set'): void => {
    const blk = legendBlock(v);
    sitePlace.set(`${p.x},${p.y},${p.z}`, { pos: p, name: blk.name, ...(blk.states ? { states: blk.states } : {}), mode });
  };
  // the ground's own work first (level, then footings), the boxes after it (a later one over an earlier one)
  if (o.slice && (site?.level?.length || site?.footing?.length)) {
    const s = o.slice;
    const own = new Set<string>();
    for (const b of places) own.add(`${b.pos.x},${b.pos.y},${b.pos.z}`);
    for (const c of clears) own.add(`${c.x},${c.y},${c.z}`);
    const ownAt = (x: number, y: number, z: number): boolean => own.has(`${origin.x + x},${origin.y + y},${origin.z + z}`);
    let n = 0;
    for (const lv of site?.level ?? []) {
      const [x1, z1, x2, z2] = [Math.min(lv.area[0], lv.area[2]), Math.min(lv.area[1], lv.area[3]), Math.max(lv.area[0], lv.area[2]), Math.max(lv.area[1], lv.area[3])];
      for (let z = Math.max(0, z1); z <= z2 && z < (s.rows ?? s.side); z++) {
        for (let x = Math.max(0, x1); x <= x2 && x < s.side; x++) {
          // over y: every block of the world dug (trees, a hill's top); under it: the free cells filled down to the ground
          for (let y = lv.y; y <= s.high; y++) {
            const c = s.read(x, y, z);
            if (c && !c.free && !c.liquid && !ownAt(x, y, z)) {
              dig(w({ x, y, z }));
              n++;
            }
          }
          for (let y = lv.y - 1; y >= s.low; y--) {
            const c = s.read(x, y, z);
            if (!c?.free) break;
            if (!ownAt(x, y, z)) {
              put(w({ x, y, z }), y === lv.y - 1 ? (lv.top ?? lv.block ?? 'dirt') : (lv.block ?? 'dirt'), 'fill');
              n++;
            }
          }
        }
      }
    }
    if (site?.footing?.length) {
      // each column's lowest structure block (site frame)
      const lowest = new Map<string, number>();
      for (const b of places) {
        const k = `${b.pos.x - origin.x},${b.pos.z - origin.z}`;
        const y = b.pos.y - origin.y;
        const cur = lowest.get(k);
        if (cur === undefined || y < cur) lowest.set(k, y);
      }
      for (const f of site.footing) {
        const area = f.area ? [Math.min(f.area[0], f.area[2]), Math.min(f.area[1], f.area[3]), Math.max(f.area[0], f.area[2]), Math.max(f.area[1], f.area[3])] : undefined;
        const depth = f.depth ?? FOOTING_DEPTH;
        for (const [k, yb] of lowest) {
          if (yb > f.upTo) continue;
          const [x, z] = k.split(',').map(Number) as [number, number];
          if (area && (x < area[0]! || x > area[2]! || z < area[1]! || z > area[3]!)) continue;
          for (let y = yb - 1; y >= Math.max(s.low, yb - depth); y--) {
            const c = s.read(x, y, z);
            if (!c?.free) break;
            if (ownAt(x, y, z)) continue;
            put(w({ x, y, z }), f.block, 'fill');
            n++;
          }
        }
      }
    }
    siteCells += n;
    if (siteCells > limits.siteCells) return { ok: false, errors: [`the site work reaches ${siteCells} cells (its boxes, its level and its footings): at most ${limits.siteCells}`] };
  }
  for (const b of (site?.dig ?? []) as Box6[]) for (const c of boxCells(b)) dig(w(c));
  for (const [mode, list] of [['fill', site?.fill ?? []], ['set', site?.set ?? []]] as const) for (const f of list) for (const c of boxCells(f.box)) put(w(c), f.block, mode);
  return {
    ok: true,
    placed: {
      structure,
      layers,
      legend,
      at,
      rotation: rot,
      size,
      places,
      clears,
      site: { places: [...sitePlace.values()], digs },
      ...(preset ? { preset: preset.name, ...(st.repeat && st.repeat > 1 ? { repeat: st.repeat } : {}) } : {}),
    },
  };
}

// ---- the saved file ---------------------------------------------------------------------------------------------

/** What a saved design file holds: a JSON layer file of its structure (formats/layers.ts reads name, layers, legend) and the rest. */
export interface DesignFile {
  format: 'bedrockbot-design';
  version: 2;
  name: string;
  about: string;
  /** The preset it builds (and its copies), none: a structure of its own. */
  preset?: string;
  repeat?: number;
  layers: string[][];
  legend: Record<string, LegendValue>;
  /** The structure's min corner in the world and its turn: `!build design <name>` builds it there. */
  at: [number, number, number];
  rotation: Rotation;
  /** The structure's size in the world (x, y, z). */
  size: [number, number, number];
  /** World cells dug before any block goes in (both parts: the site work's, the structure's clear boxes, the natural blocks in their cells), highest first. */
  digs: [number, number, number][];
  /** The site work's blocks by kind, world cells: built after the digs, before the structure. */
  site: { block: LegendValue; cells: [number, number, number][] }[];
  /** Where it was asked for (the owner's feet or the place named, its facing, the dimension). */
  asked: { x: number; y: number; z: number; facing: string; dimension?: number | undefined };
  request: string;
  model: string;
  usd: number;
  created: string;
  /** The structure's blocks and the site work's (cells each part fills, the doors' upper halves aside). */
  blocks: number;
  siteBlocks: number;
  // ---- decision 0170 addendum (versions; a design made before them has none of these: it is version 1) ----
  /** This version's number (1, 2, ...); `<name>.json` holds the current one, every one is in versions/<name>/v<rev>.json. */
  rev?: number;
  /** The version this one was changed from. */
  from?: number;
  /** What was asked for this version (`!design change <name> <words>`); a first version's is `request`. */
  change?: string;
  /** The preset a design was copied from (`!design from <preset> <words>`): the copy is the design's own. */
  basedOn?: string;
  /** The model's answer (the site's frame): a change starts from it. */
  answer?: DesignAnswer;
  /** The kept site (site.ts SiteSnapshot) in versions/<name>/site-<slice>.json: a change is checked against it. */
  slice?: string;
  /** What the blocks of both parts take, by item (the bill's need when it was made). */
  need?: Record<string, number>;
  /** decision 0170 addendum 2: a bridge between two points (`!design bridge`): its ends, its segment and its supports. */
  bridge?: BridgeMeta;
  /**
   * Track BD2 (decision 0170 addendum 7): a copy made by `!build design <name> at <place>`: the design and version it
   * was moved from, the place asked (x y z) and the turn added; the same ask again builds this copy.
   */
  movedFrom?: { name: string; rev: number; at: [number, number, number]; turn: number };
}

/** What a bridge design keeps of how it was asked (a change keeps it walkable between the same ends). */
export interface BridgeMeta {
  /** Where one stands at each end. */
  from: [number, number, number];
  to: [number, number, number];
  /** The segment it copies (a span preset, or a design made from one). */
  using: string;
  supports: 'pillars' | 'arches' | 'none';
  supportBlock?: string;
  /** Blocks along the line, copies of the segment, the turn's corner. */
  length: number;
  copies: number;
  turn?: [number, number, number];
}

export function isDesignFile(v: unknown): v is DesignFile {
  const o = v as Partial<DesignFile> | undefined;
  return !!o && o.format === 'bedrockbot-design' && o.version === 2 && typeof o.name === 'string' && Array.isArray(o.layers) && Array.isArray(o.at) && Array.isArray(o.digs) && Array.isArray(o.site);
}

/** A saved design's structure blocks in the world (as `!build file <name> <at> <rotation>` places them). */
export function designPlaces(d: DesignFile): BuildBlock[] {
  const s = readLayers(JSON.stringify({ name: d.name, layers: d.layers, legend: d.legend }), d.name);
  return placeStructure(s, { x: d.at[0], y: d.at[1], z: d.at[2] }, d.rotation);
}

/** A saved design's site work blocks in the world. */
export function designSite(d: DesignFile): BuildBlock[] {
  const out: BuildBlock[] = [];
  for (const g of d.site) {
    const b = legendBlock(g.block);
    for (const [x, y, z] of g.cells) out.push({ pos: { x, y, z }, name: b.name, ...(b.states ? { states: b.states } : {}) });
  }
  return out;
}

/** The site work's blocks grouped by kind for the file. */
export function siteGroups(blocks: readonly BuildBlock[]): DesignFile['site'] {
  const by = new Map<string, DesignFile['site'][number]>();
  for (const b of blocks) {
    const k = `${b.name}|${JSON.stringify(b.states ?? {})}`;
    let g = by.get(k);
    if (!g) {
      g = { block: b.states && Object.keys(b.states).length ? { name: b.name, states: b.states as Record<string, string | number | boolean> } : b.name, cells: [] };
      by.set(k, g);
    }
    g.cells.push([b.pos.x, b.pos.y, b.pos.z]);
  }
  return [...by.values()];
}
