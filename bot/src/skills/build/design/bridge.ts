// A bridge between two points (docs/build.md "Bridges", docs/dev/design.md "A bridge", decision 0170 addendum 2):
// `!design bridge <x y z> to <x1 y1 z1> [using <preset>] [<words>]` lays copies of a span segment (a preset whose
// ground is `span`, or a saved design made from one) along the line between the two points, turned to its heading.
// The plain case needs no call: everything here is deterministic.
//
//   the line      the points share an x or a z (one run), or a turn: two runs at right angles joined by a square
//                 landing (refused when a run is too short for it, or when the segment's walk is not in its middle)
//   the rise      spread evenly over the slices (at most 1 up per block along); a slice one higher than its neighbour
//                 is a stair of the segment's deck family (its slab when it has no stairs, else a full block: a step
//                 the bot jumps), with a deck block under it
//   supports      pillars of the deck block (or the material asked for) down to solid ground under the posts at a
//                 regular spacing where the deck is high; `arches` fills under the deck between them on a curve;
//                 `no supports` none; never into water or lava (the builder does not build in liquids)
//   ends          each end meets the ground: a landing filled or dug along the line, stepping at most 1 a block
//   head room     the cells over the walk that hold natural blocks are dug (a cut through a hill)
//   refusals      more than BRIDGE_MAX along the line, a line through blocks a player built, water on the deck's line,
//                 chunks not loaded on the line (which part to visit first), a rise steeper than 1 a block
//
// The strip read along the line (site.ts readStrip: STRIP_SIDE to each side, from the deepest pillar to over the rails)
// is the design's kept site; the plan becomes a design answer (rotation 0, the layers in the world's axes) that is
// placed and checked like any other, and `walkErrors` proves the bot can walk the deck from one end to the other.
import { plural } from '../../../chat/style.ts';
import type { BlockSchema } from '../formats/java.ts';
import { placeStructure, type Rotation } from '../formats/index.ts';
import { readLayers } from '../formats/layers.ts';
import { PIT_CLIMB, PIT_RISE } from '../sim.ts';
import { rotateStates, sameBlock, WEIRDO, type Cardinal } from '../states.ts';
import { blockId, type BuildBlock, type Cell } from '../types.ts';
import type { DesignAnswer, DesignLimits, PlacedDesign } from './answer.ts';
import type { CheckResult } from './check.ts';
import { presetStructure, type LegendValue, type Preset } from './presets.ts';
import { readStrip, siteCellOf, type SiteCell, type SiteReader, type SiteSlice } from './site.ts';
import { cellBoxes } from './versions.ts';

/** Blocks along the line at most (|dx| + |dz|). */
export const BRIDGE_MAX = 256;
/** Columns read to each side of the line. */
export const STRIP_SIDE = 16;
/** A pillar goes at most this deep under the deck. */
export const PILLAR_MAX = 24;
/** Blocks between pillars (rounded to whole segments). */
export const PILLAR_EVERY = 8;
/** Free cells under a post before it gets a pillar (a deck 1 over the ground needs none). */
export const PILLAR_MIN_GAP = 2;
/** A landing or ramp reaches this far beyond each end. */
export const APPROACH_MAX = 6;
/** How far from the line the walk check takes the ground as floor (a bank the deck rests on, the ends). */
const WALK_CORRIDOR = 3;
/** How large a bridge's answer may be (the answer's schema and placeAnswer). */
export const BRIDGE_LIMITS: DesignLimits = { side: BRIDGE_MAX + 2 * (APPROACH_MAX + STRIP_SIDE) + 8, tall: 64, boxes: 2048, siteCells: 80_000 };

const k3 = (c: Cell): string => `${c.x},${c.y},${c.z}`;
const add = (a: Cell, b: Cell, k = 1): Cell => ({ x: a.x + b.x * k, y: a.y + b.y * k, z: a.z + b.z * k });
const VEC: Readonly<Record<Cardinal, Cell>> = { north: { x: 0, y: 0, z: -1 }, south: { x: 0, y: 0, z: 1 }, east: { x: 1, y: 0, z: 0 }, west: { x: -1, y: 0, z: 0 } };
/** The cross direction of a run: the segment's +x side (rotation 0 runs south with its +x east). */
const CROSS: Readonly<Record<Cardinal, Cardinal>> = { south: 'east', east: 'north', north: 'west', west: 'south' };
/** The turn that runs a segment (its run along +z at rotation 0) toward a heading. */
const ROT: Readonly<Record<Cardinal, Rotation>> = { south: 0, west: 90, north: 180, east: 270 };
const BACK: Readonly<Record<Cardinal, Cardinal>> = { south: 'north', north: 'south', east: 'west', west: 'east' };

/** Blocks nobody stands on (a rail, a torch, a post that is not a floor). */
const NOT_FLOOR_RE = /(fence|_wall$|pane$|iron_bars|torch|lantern|sign$|carpet|button|pressure_plate|rail$|ladder|vine|door$|banner|sapling|flower|tulip|poppy|dandelion|short_grass|tall_grass|fern|candle|chain$|lever)/;
/** Blocks a body walks through. */
const PASSABLE_RE = /(torch|carpet|button|pressure_plate|rail$|vine|ladder|sign$|banner|lever|sapling|flower|tulip|poppy|dandelion|short_grass|tall_grass|fern)$/;

const floorBlock = (name: string): boolean => !NOT_FLOOR_RE.test(blockId(name));

// ---- the segment --------------------------------------------------------------------------------------------------

/** A span segment turned to run along +z: its cells by slice (z), layer (y) and cross column (x). */
export interface Segment {
  name: string;
  /** Slices one copy takes (its repeat step). */
  step: number;
  width: number;
  height: number;
  /** The cross column one walks along, and the layer of its deck block. */
  walk: number;
  deck: number;
  deckBlock: { name: string; states?: Record<string, unknown> };
  /** By slice: the blocks (y, c and the block) of that slice. */
  slices: { y: number; c: number; b: BuildBlock }[][];
}

/** A preset's or a design's structure as a segment; a string: why it is none. */
export function segmentOf(name: string, layers: string[][], legend: Record<string, LegendValue>, repeat: readonly [number, number, number] | undefined): Segment | string {
  let s;
  try {
    s = readLayers(JSON.stringify({ name, layers, legend }), name);
  } catch (e) {
    return `${name} does not read (${e instanceof Error ? e.message : String(e)})`;
  }
  const alongX = !!repeat && repeat[0] !== 0 && repeat[2] === 0;
  const blocks = alongX ? placeStructure(s, { x: 0, y: 0, z: 0 }, 90) : placeStructure(s, { x: 0, y: 0, z: 0 }, 0);
  const width = alongX ? s.size.z : s.size.x;
  const run = alongX ? s.size.x : s.size.z;
  const step = Math.max(1, Math.abs(repeat ? (alongX ? repeat[0] : repeat[2]) : 0) || run);
  const height = s.size.y;
  const at = new Map<string, BuildBlock>();
  for (const b of blocks) at.set(`${b.pos.z},${b.pos.y},${b.pos.x}`, b);
  const cell = (sl: number, y: number, c: number): BuildBlock | undefined => at.get(`${sl},${y},${c}`);
  // the walk: a column whose every slice has a floor block with two free cells over it, at one layer; nearest the middle
  const cols = Array.from({ length: width }, (_, c) => c).sort((a, b) => Math.abs(a - (width - 1) / 2) - Math.abs(b - (width - 1) / 2) || a - b);
  let walk = -1;
  let deck = -1;
  for (const c of cols) {
    let layer: number | undefined;
    let ok = true;
    for (let sl = 0; sl < step && ok; sl++) {
      let top: number | undefined;
      for (let y = height - 1; y >= 0; y--) {
        const b = cell(sl, y, c);
        if (!b) continue;
        if (floorBlock(b.name) && !cell(sl, y + 1, c) && !cell(sl, y + 2, c)) top = y;
        break;
      }
      if (top === undefined || (layer !== undefined && top !== layer)) ok = false;
      else layer = top;
    }
    if (ok && layer !== undefined) {
      walk = c;
      deck = layer;
      break;
    }
  }
  if (walk < 0) return `${name} has no deck to walk on (a column with a floor block and two free cells over it in every slice, at one height)`;
  const d = cell(0, deck, walk)!;
  const slices = Array.from({ length: step }, (_, sl) => blocks.filter((b) => b.pos.z === sl).map((b) => ({ y: b.pos.y, c: b.pos.x, b })));
  return { name, step, width, height, walk, deck, deckBlock: { name: d.name, ...(d.states ? { states: { ...d.states } } : {}) }, slices };
}

/** A preset's segment (its one copy). */
export function presetSegment(p: Preset): Segment | string {
  if (p.ground !== 'span') return `${p.name} is no bridge segment (its ground is ${p.ground}; a bridge takes a span preset)`;
  const t = presetStructure(p, 1);
  return segmentOf(p.name, t.layers, t.legend, p.repeat);
}

/** The deck block's stairs and slab in the palette (`stone_bricks`: `stone_brick_stairs`, `stone_brick_slab`). */
export function deckFamily(deck: string, schema: BlockSchema | undefined): { stairs?: string; slab?: string } {
  const n = blockId(deck);
  const base = n.replace(/_planks$/, '').replace(/_bricks$/, '_brick').replace(/^brick_block$/, 'brick').replace(/_block$/, '');
  const special: Record<string, [string, string]> = { cobblestone: ['stone_stairs', 'cobblestone_slab'], stone: ['normal_stone_stairs', 'normal_stone_slab'], smooth_stone: ['', 'smooth_stone_slab'] };
  const [st, sl] = special[n] ?? [`${base}_stairs`, `${base}_slab`];
  const has = (k: string): boolean => !!k && (!schema || schema.has(k));
  return { ...(has(st) ? { stairs: st } : {}), ...(has(sl) ? { slab: sl } : {}) };
}

// ---- the words -----------------------------------------------------------------------------------------------------

export interface Supports {
  kind: 'pillars' | 'arches' | 'none';
  /** The pillars' block (default: the deck block). */
  block?: string;
}

const NONE_RE = /\b(no|without)\s+(supports?|pillars?|piers?|arches|columns?)\b|\bno\s+support\b/i;
const ARCH_RE = /\b(arch(es|ed)?)\b/i;
const MATERIAL_RE = /\b([a-z][a-z_]*)\s+(pillars?|supports?|piers?|arches|columns?)\b|\b(pillars?|supports?|piers?|arches|columns?)\s+of\s+([a-z][a-z_]*)\b/i;
const FILLER_RE = /\b(with|and|a|an|the|on|of|use|using|make|made|please|bridge|supports?|pillars?|piers?|columns?|arches|arched|arch|no|without)\b/gi;

/**
 * The words' supports, and whether anything else is asked (then a call draws it: lamps, a roof, ...). A material is a
 * block of the palette (`stone_bricks pillars`, `arches of cobblestone`).
 */
export function supportsOf(words: string, schema: BlockSchema | undefined): { supports: Supports; rest: string } {
  let w = words.toLowerCase().replace(/[,.;!]+/g, ' ').replace(/\s+/g, ' ').trim();
  let supports: Supports = { kind: 'pillars' };
  if (NONE_RE.test(w)) {
    supports = { kind: 'none' };
    w = w.replace(NONE_RE, ' ');
  }
  const m = MATERIAL_RE.exec(w);
  const mat = m ? (m[1] ?? m[4]) : undefined;
  const isBlock = (k: string | undefined): k is string => !!k && (!schema || schema.has(k)) && !/^(no|without|with|and|the|a|stone_arches)$/.test(k);
  if (supports.kind !== 'none') {
    if (ARCH_RE.test(w)) supports = { kind: 'arches' };
    if (isBlock(mat)) supports = { ...supports, block: mat };
    else if (mat === 'stone') supports = { ...supports, block: 'stone_bricks' };
  }
  if (mat && (isBlock(mat) || mat === 'stone')) w = w.replace(new RegExp(`\\b${mat}\\b`), ' ');
  const rest = w.replace(FILLER_RE, ' ').replace(/\s+/g, ' ').trim();
  return { supports, rest };
}

// ---- the plan ------------------------------------------------------------------------------------------------------

/** One cross-section of the bridge along its line, or the square landing of a turn. */
export interface Station {
  kind: 'slice' | 'corner';
  /** The walk column's cell at the deck's height (the deck block's cell). */
  pos: Cell;
  heading: Cardinal;
  /** The segment slice it copies. */
  slice: number;
  /** A step: the side its stair rises toward. */
  rise?: Cardinal;
}

export interface BridgePlan {
  from: Cell;
  to: Cell;
  segment: Segment;
  supports: Supports;
  stations: Station[];
  /** The turn's corner (two runs), none for one run. */
  corner?: Cell;
  /** Blocks along the line (|dx| + |dz|), the copies of the segment, the rise (feet), the steps, the pillars. */
  length: number;
  copies: number;
  rise: number;
  steps: number;
  pillars: number;
  /** The structure's blocks (the deck, rails, steps), the site work (pillars, arches, landings) and the cells dug. */
  blocks: BuildBlock[];
  fill: BuildBlock[];
  digs: Cell[];
  slice: SiteSlice;
  /** What the plan left out, said with the reply (a pillar over water, an end that does not meet the ground). */
  notes: string[];
}

export type BridgeResult = { ok: true; plan: BridgePlan } | { ok: false; why: string };

/** Where one stands at a point: a solid cell with a free one over it was the block under the feet. */
export function feetAt(world: SiteReader, p: Cell): Cell {
  const here = siteCellOf(world.blockAt(p));
  const up = siteCellOf(world.blockAt({ x: p.x, y: p.y + 1, z: p.z }));
  return here && !here.free && !here.liquid && up?.free ? { x: p.x, y: p.y + 1, z: p.z } : p;
}

const cardinalOf = (dx: number, dz: number): Cardinal => (dx > 0 ? 'east' : dx < 0 ? 'west' : dz > 0 ? 'south' : 'north');
const at3 = (c: Cell): string => `${c.x} ${c.y} ${c.z}`;

interface Route {
  legs: { from: Cell; heading: Cardinal; slices: number }[];
  corner?: Cell;
  /** The deck cells of the line's centre, in order (x z; y from the profile). */
  stations: Station[];
}

/** The stations of a route with their deck heights; a string: why the route is not sound. */
function routeOf(from: Cell, to: Cell, seg: Segment, xFirst: boolean): Route | string {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const half = (seg.width - 1) / 2;
  const straight = dx === 0 || dz === 0;
  const legs: Route['legs'] = [];
  let corner: Cell | undefined;
  if (straight) legs.push({ from, heading: cardinalOf(dx, dz), slices: Math.abs(dx) + Math.abs(dz) + 1 });
  else {
    if (seg.width % 2 === 0 || seg.walk !== half) return `${seg.name} cannot turn a corner (its walk is not in its middle)`;
    const h1 = xFirst ? cardinalOf(dx, 0) : cardinalOf(0, dz);
    const h2 = xFirst ? cardinalOf(0, dz) : cardinalOf(dx, 0);
    const a = xFirst ? Math.abs(dx) : Math.abs(dz);
    const b = xFirst ? Math.abs(dz) : Math.abs(dx);
    if (a < half + 1 || b < half + 1) return `a turn needs ${half + 1} blocks or more along each run`;
    corner = xFirst ? { x: to.x, y: 0, z: from.z } : { x: from.x, y: 0, z: to.z };
    legs.push({ from, heading: h1, slices: a - half });
    legs.push({ from: add(corner, VEC[h2], half + 1), heading: h2, slices: b - half });
  }
  // the deck heights: an even slope over the slices, the corner level with the lower of its two neighbours
  const total = legs.reduce((n, l) => n + l.slices, 0);
  const rise = to.y - from.y;
  if (Math.abs(rise) > total - 1) return `a rise of ${Math.abs(rise)} over ${total} blocks is steeper than one up a block`;
  const level = (k: number): number => from.y - 1 + Math.sign(rise) * Math.round((k * Math.abs(rise)) / Math.max(1, total - 1));
  const stations: Station[] = [];
  let k = 0;
  legs.forEach((l, li) => {
    for (let i = 0; i < l.slices; i++, k++) {
      const p = add(l.from, VEC[l.heading], i);
      const last = li === legs.length - 1 && i === l.slices - 1;
      stations.push({ kind: 'slice', pos: { x: p.x, y: level(k), z: p.z }, heading: l.heading, slice: last ? 0 : (i + li) % seg.step });
    }
    if (li === 0 && corner) {
      const before = level(k - 1);
      const after = level(k);
      stations.push({ kind: 'corner', pos: { x: corner.x, y: Math.min(before, after), z: corner.z }, heading: l.heading, slice: 0 });
    }
  });
  // the steps: a slice with a lower neighbour rises toward its other side (a monotone slope has no slice between two lower ones)
  stations.forEach((s, i) => {
    if (s.kind !== 'slice') return;
    const prev = i > 0 ? stations[i - 1]!.pos.y : s.pos.y;
    const next = i < stations.length - 1 ? stations[i + 1]!.pos.y : s.pos.y;
    if (prev < s.pos.y) s.rise = s.heading;
    else if (next < s.pos.y) s.rise = BACK[s.heading];
  });
  return { legs, ...(corner ? { corner: { ...corner, y: stations.find((s) => s.kind === 'corner')!.pos.y } } : {}), stations };
}

export interface BridgeAsk {
  /** Where one stands at each end (feetAt). */
  from: Cell;
  to: Cell;
  segment: Segment;
  supports: Supports;
  schema?: BlockSchema | undefined;
}

/** Plan a bridge from the world (read once, as the strip the design keeps). */
export function planBridge(world: SiteReader, ask: BridgeAsk): BridgeResult {
  const { from, to, segment: seg } = ask;
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const length = Math.abs(dx) + Math.abs(dz);
  if (length === 0) return { ok: false, why: 'the two points are in one column: give two ends apart along the ground' };
  if (length < 2) return { ok: false, why: 'the two points are side by side: a bridge needs a gap between them' };
  if (length > BRIDGE_MAX) return { ok: false, why: `the two points are ${plural(length, 'block')} apart along the ground: a bridge reaches ${BRIDGE_MAX} at most` };
  const tries = dx === 0 || dz === 0 ? [true] : Math.abs(dx) >= Math.abs(dz) ? [true, false] : [false, true];
  let first: string | undefined;
  for (const xFirst of tries) {
    const r = routeOf(from, to, seg, xFirst);
    if (typeof r === 'string') {
      first ??= r;
      continue;
    }
    const p = planRoute(world, ask, r, length);
    if (p.ok) return p;
    first ??= p.why;
  }
  if (tries.length === 2 && (first ?? '').includes('turn')) return { ok: false, why: `the two points do not share an x or a z, and ${first}: give two points on one line (the same x or the same z)` };
  return { ok: false, why: first ?? 'no line between the points' };
}

/** The strip round a route: its frame, and which columns are near the line. */
function stripOf(from: Cell, centre: readonly Cell[], low: number, high: number, facing: Cardinal): Parameters<typeof readStrip>[1] {
  const xs = centre.map((c) => c.x);
  const zs = centre.map((c) => c.z);
  const origin = { x: Math.min(...xs) - STRIP_SIDE, y: from.y, z: Math.min(...zs) - STRIP_SIDE };
  const side = Math.max(...xs) - Math.min(...xs) + 1 + 2 * STRIP_SIDE;
  const rows = Math.max(...zs) - Math.min(...zs) + 1 + 2 * STRIP_SIDE;
  const bits = new Uint8Array(side * rows);
  for (const c of centre) {
    const cx = c.x - origin.x;
    const cz = c.z - origin.z;
    for (let z = Math.max(0, cz - STRIP_SIDE); z <= Math.min(rows - 1, cz + STRIP_SIDE); z++) bits.fill(1, z * side + Math.max(0, cx - STRIP_SIDE), z * side + Math.min(side - 1, cx + STRIP_SIDE) + 1);
  }
  return { origin, side, rows, low, high, inside: (x, z) => x >= 0 && z >= 0 && x < side && z < rows && bits[z * side + x] === 1, site: { x: from.x - origin.x, z: from.z - origin.z }, facing };
}

function planRoute(world: SiteReader, ask: BridgeAsk, route: Route, length: number): BridgeResult {
  const seg = ask.segment;
  const { from, to } = ask;
  const st = route.stations;
  const half = (seg.width - 1) / 2;
  const first = st[0]!;
  const last = st[st.length - 1]!;
  // the strip: the line, the corner's square and the landings beyond each end
  const centre: Cell[] = st.map((s) => s.pos);
  for (let j = 1; j <= APPROACH_MAX; j++) centre.push(add(first.pos, VEC[BACK[first.heading]], j), add(last.pos, VEC[last.heading], j));
  const ys = st.map((s) => s.pos.y);
  const low = Math.min(...ys) - PILLAR_MAX - 2 - from.y;
  const high = Math.max(...ys) + seg.height + 3 - from.y;
  const slice = readStrip(world, stripOf(from, centre, low, high, first.heading));
  slice.bridge = `The bridge runs from x ${from.x - slice.origin.x}, z ${from.z - slice.origin.z}, y 0 (the first end, where one stands) to x ${to.x - slice.origin.x}, z ${to.z - slice.origin.z}, y ${to.y - from.y} (the second end), ${route.corner ? `turning at x ${route.corner.x - slice.origin.x}, z ${route.corner.z - slice.origin.z}` : `heading ${first.heading}`}.`;
  const rel = (c: Cell): Cell => ({ x: c.x - slice.origin.x, y: c.y - slice.origin.y, z: c.z - slice.origin.z });
  const read = (c: Cell): SiteCell | undefined => {
    const l = rel(c);
    return slice.read(l.x, l.y, l.z);
  };
  const groundAt = (x: number, z: number): number | undefined => {
    const l = rel({ x, y: 0, z });
    if (l.x < 0 || l.z < 0 || l.x >= slice.side || l.z >= (slice.rows ?? slice.side)) return undefined;
    const g = slice.ground[l.z * slice.side + l.x];
    return g === undefined ? undefined : g + slice.origin.y;
  };

  const blocks = new Map<string, BuildBlock>();
  const put = (b: BuildBlock): void => {
    blocks.set(k3(b.pos), b);
  };
  /** The cells one walks on (the deck, a step and the block under it, the corner's square). */
  const floor = new Set<string>();
  const family = deckFamily(seg.deckBlock.name, ask.schema);
  let steps = 0;
  const deckCols = new Set<number>();
  for (const sl of seg.slices) for (const { y, c, b } of sl) if (y === seg.deck && sameBlock(blockId(b.name), blockId(seg.deckBlock.name))) deckCols.add(c);
  /** The walk's cells over the deck (head room), per station. */
  const heads: Cell[] = [];
  for (const s of st) {
    if (s.kind === 'corner') continue;
    const cross = VEC[CROSS[s.heading]];
    const rot = ROT[s.heading];
    const base = (c: number, y: number): Cell => ({ ...add({ x: s.pos.x, y: s.pos.y + (y - seg.deck), z: s.pos.z }, cross, c - seg.walk) });
    const stair = s.rise ? (family.stairs ? { name: family.stairs, states: { weirdo_direction: WEIRDO[s.rise], upside_down_bit: 0 } } : family.slab ? { name: family.slab, states: { 'minecraft:vertical_half': 'bottom' } } : undefined) : undefined;
    for (const { y, c, b } of seg.slices[s.slice] ?? []) {
      const pos = base(c, y);
      const deckCell = y === seg.deck && deckCols.has(c);
      if (deckCell) floor.add(k3(pos));
      if (s.rise && deckCell) {
        steps += c === seg.walk ? 1 : 0;
        if (stair) put({ pos, name: stair.name, states: stair.states });
        else put({ pos, name: b.name, ...(b.states ? { states: { ...b.states } } : {}) });
        const under = { x: pos.x, y: pos.y - 1, z: pos.z };
        if (!blocks.has(k3(under))) {
          put({ pos: under, name: seg.deckBlock.name, ...(seg.deckBlock.states ? { states: { ...seg.deckBlock.states } } : {}) });
          floor.add(k3(under));
        }
        continue;
      }
      const states = b.states ? rotateStates(b.name, b.states, rot) : undefined;
      put({ pos, name: b.name, ...(states ? { states } : {}) });
    }
    for (const c of deckCols) for (const dy of [1, 2]) heads.push(add(base(c, seg.deck), { x: 0, y: dy, z: 0 }));
  }
  // the corner: a square landing, rails on its two outer sides, posts at its outer and inner corners
  if (route.corner) {
    const l1 = route.legs[0]!.heading;
    const l2 = route.legs[1]!.heading;
    const y0 = route.corner.y;
    const side0 = (sl: number): { dy: number; b: BuildBlock }[] =>
      (seg.slices[sl] ?? []).filter((e) => e.c === 0 && e.y > seg.deck).map((e) => ({ dy: e.y - seg.deck, b: e.b }));
    const post = side0(0);
    const rail = side0(seg.step > 1 ? 1 : 0);
    const rot = ROT[l1];
    for (let u = -half; u <= half; u++) {
      for (let v = -half; v <= half; v++) {
        const p = add(add({ ...route.corner, y: y0 }, VEC[l1], u), VEC[l2], v);
        put({ pos: p, name: seg.deckBlock.name, ...(seg.deckBlock.states ? { states: { ...seg.deckBlock.states } } : {}) });
        floor.add(k3(p));
        const outer = u === half || v === -half;
        const inner = u === -half && v === half;
        const profile = (u === half && v === -half) || inner ? post : outer ? rail : [];
        for (const e of profile) {
          const states = e.b.states ? rotateStates(e.b.name, e.b.states, rot) : undefined;
          put({ pos: { x: p.x, y: p.y + e.dy, z: p.z }, name: e.b.name, ...(states ? { states } : {}) });
        }
        if (!profile.length) for (const dy of [1, 2]) heads.push({ x: p.x, y: p.y + dy, z: p.z });
      }
    }
  }

  // where the deck meets solid ground (a bank, the ends) the ground is the deck: nothing to dig there first. The builder
  // digs before it builds, and a cell in the far bank is out of reach until the deck is there to walk on.
  for (const k of floor) {
    const b = blocks.get(k);
    const c = b ? read(b.pos) : undefined;
    if (b && c?.solid && !c.free && !c.liquid && !c.built) blocks.delete(k); // (a step there: the ground's block is the step)
  }

  // ---- what the world holds on the line: unloaded chunks, a player's blocks, water
  const unloaded: Cell[] = [];
  for (const s of st) {
    const cross = VEC[CROSS[s.heading]];
    for (const c of [-half, 0, half]) {
      const q = add(s.pos, cross, Math.round(c));
      if (groundAt(q.x, q.z) === undefined && !read(q)) unloaded.push(q);
    }
  }
  if (unloaded.length) {
    const a = unloaded[0]!;
    const b = unloaded[unloaded.length - 1]!;
    const along = Math.abs(a.x - from.x) + Math.abs(a.z - from.z);
    return { ok: false, why: `the line is not loaded from x ${a.x} z ${a.z} (${along} blocks from the first end)${b !== a ? ` to x ${b.x} z ${b.z}` : ''}: take me near that part first (!goto ${a.x} ${a.y + 1} ${a.z}), then ask again` };
  }
  const built: Cell[] = [];
  const wet: Cell[] = [];
  for (const b of blocks.values()) {
    const c = read(b.pos);
    if (c?.built) built.push(b.pos);
    else if (c?.liquid) wet.push(b.pos);
  }
  const digs = new Map<string, Cell>();
  for (const h of heads) {
    if (blocks.has(k3(h))) continue;
    const c = read(h);
    if (!c || c.free) continue;
    if (c.built) built.push(h);
    else if (c.liquid) wet.push(h);
    else digs.set(k3(h), h);
  }
  if (built.length) return { ok: false, why: `the line runs through ${built.length === 1 ? 'a block' : plural(built.length, 'block')} a player built (at ${at3(built[0]!)}${built.length > 1 ? `, ...` : ''}): choose ends round them` };
  if (wet.length) return { ok: false, why: `the deck would lie in water or lava at ${at3(wet[0]!)}${wet.length > 1 ? ` (${plural(wet.length, 'cell')})` : ''}: raise an end over it` };

  // ---- the supports: pillars under the posts at a regular spacing, arches between them
  const notes: string[] = [];
  const fill = new Map<string, BuildBlock>();
  const material = ask.supports.block ?? seg.deckBlock.name;
  const putFill = (p: Cell): boolean => {
    if (blocks.has(k3(p)) || fill.has(k3(p))) return true;
    const c = read(p);
    if (!c?.free) return false;
    fill.set(k3(p), { pos: p, name: material });
    return true;
  };
  /** Free cells under a cell down to solid ground; else why there is no ground for a pillar. */
  const drop = (top: Cell): number | 'wet' | 'deep' | 'unknown' => {
    let n = 0;
    for (let y = top.y; y > top.y - PILLAR_MAX - 1; y--) {
      const p = { x: top.x, y, z: top.z };
      if (blocks.has(k3(p))) continue;
      const c = read(p);
      if (!c) return 'unknown';
      if (c.liquid) return 'wet';
      if (!c.free) return n;
      n++;
    }
    return 'deep';
  };
  // A pillar is built from its foot up, before the deck: the bot goes down to it and must get out again over the strip's
  // ground to a column level with an end (falls of 3 at most), by walks (steps of 1 up) or by steps it cuts into a
  // pit's side (Track B40: the builder's pitWayOut, a side up to PIT_RISE high), or by a column of scaffold against its
  // wall where no steps can be cut (Track B41: pitColumn, a pit up to PIT_CLIMB deep). A pit deeper than that keeps its
  // pillars out (the builder would be stuck down there).
  const ends = [from, to];
  const outOk = new Map<string, boolean>();
  const walksOut = (x0: number, z0: number): boolean => {
    const key = `${x0},${z0}`;
    const known = outOk.get(key);
    if (known !== undefined) return known;
    const seen = new Set<string>([key]);
    const queue: [number, number][] = [[x0, z0]];
    let ok = false;
    while (queue.length && !ok) {
      const [x, z] = queue.shift()!;
      const g = groundAt(x, z)!;
      if (ends.some((e) => Math.abs(e.x - x) <= 1 && Math.abs(e.z - z) <= 1 && g + 1 >= e.y)) ok = true;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = x + dx;
        const nz = z + dz;
        const nk = `${nx},${nz}`;
        const h = groundAt(nx, nz);
        if (seen.has(nk) || h === undefined || h - g > Math.max(PIT_RISE, PIT_CLIMB) || g - h > 3) continue;
        seen.add(nk);
        queue.push([nx, nz]);
      }
    }
    outOk.set(key, ok);
    return ok;
  };
  let pillars = 0;
  let skippedWet = 0;
  let skippedDeep = 0;
  let skippedPit = 0;
  const pillarAt = (top: Cell): boolean => {
    const n = drop(top);
    if (n === 'wet') skippedWet++;
    if (n === 'deep') skippedDeep++;
    if (typeof n !== 'number' || n < PILLAR_MIN_GAP) return false;
    if (groundAt(top.x, top.z) === undefined || !walksOut(top.x, top.z)) {
      skippedPit++;
      return false;
    }
    for (let y = top.y; y > top.y - PILLAR_MAX - 1; y--) {
      const p = { x: top.x, y, z: top.z };
      if (blocks.has(k3(p))) continue;
      if (!putFill(p)) break;
    }
    pillars++;
    return true;
  };
  const posts: { i: number; edges: Cell[] }[] = [];
  if (ask.supports.kind !== 'none') {
    const every = Math.max(1, Math.round(PILLAR_EVERY / seg.step));
    let postNo = 0;
    st.forEach((s, i) => {
      if (s.kind === 'corner') {
        const l1 = route.legs[0]!.heading;
        const l2 = route.legs[1]!.heading;
        const edges = [add(add(s.pos, VEC[l1], half), VEC[l2], -half), add(add(s.pos, VEC[l1], -half), VEC[l2], half)].map((p) => ({ ...p, y: s.pos.y - 1 }));
        posts.push({ i, edges });
        return;
      }
      if (s.slice !== 0) return;
      const isLast = i === st.length - 1;
      if (postNo++ % every !== 0 && !isLast) return;
      const cross = VEC[CROSS[s.heading]];
      const edges = [0, seg.width - 1].map((c) => add({ ...s.pos, y: s.pos.y - 1 }, cross, c - seg.walk));
      posts.push({ i, edges });
    });
    for (const p of posts) p.edges = p.edges.filter((e) => pillarAt(e));
    if (ask.supports.kind === 'arches') {
      // between two posts with pillars, under the deck's width: a curve from the pillars' full drop to none in the middle
      for (let a = 0; a + 1 < posts.length; a++) {
        const p = posts[a]!;
        const q = posts[a + 1]!;
        if (!p.edges.length || !q.edges.length) continue;
        const span = q.i - p.i;
        for (let i = p.i + 1; i < q.i; i++) {
          const s = st[i]!;
          if (s.kind !== 'slice') continue;
          const t = (2 * (i - p.i)) / span - 1;
          const cross = VEC[CROSS[s.heading]];
          for (const c of deckCols) {
            const top = add({ ...s.pos, y: s.pos.y - 1 }, cross, c - seg.walk);
            const n = drop(top);
            if (typeof n !== 'number') continue;
            const depth = Math.min(n, Math.round(Math.min(n, span / 2) * t * t));
            for (let y = top.y; y > top.y - depth; y--) if (!putFill({ ...top, y })) break;
          }
        }
      }
    }
    if (skippedWet) notes.push(`${skippedWet === 1 ? 'a post' : `${skippedWet} posts`} over water or lava ${skippedWet === 1 ? 'has' : 'have'} no pillar (the builder does not build in liquids)`);
    if (skippedPit) notes.push(`${skippedPit === 1 ? 'a post' : `${skippedPit} posts`} over a pit I could not climb out of ${skippedPit === 1 ? 'has' : 'have'} no pillar (I build a pillar from its foot)`);
    if (skippedDeep) notes.push(`${skippedDeep === 1 ? 'a post' : `${skippedDeep} posts`} more than ${PILLAR_MAX} over the ground ${skippedDeep === 1 ? 'has' : 'have'} no pillar`);
  }

  // ---- the ends: a landing along the line that meets the ground, at most 1 up or down a block
  const end = (p: Station, out: Cardinal, which: string): void => {
    const cross = VEC[CROSS[p.heading]];
    let t = p.pos.y + 1;
    for (let j = 1; j <= APPROACH_MAX; j++) {
      const q = add(p.pos, VEC[out], j);
      const g = groundAt(q.x, q.z);
      if (g === undefined) {
        notes.push(`the ${which} end's ground is not loaded beyond it`);
        return;
      }
      const target = Math.max(t - 1, Math.min(t + 1, g));
      for (const c of deckCols) {
        const col = add(q, cross, c - seg.walk);
        const gc = groundAt(col.x, col.z);
        if (gc === undefined) continue;
        // filled up to the landing (the free cells; water stays), its two cells over it dug where the ground is natural
        for (let y = gc; y < target; y++) putFill({ x: col.x, y, z: col.z });
        for (const y of [target, target + 1]) {
          const cell = { x: col.x, y, z: col.z };
          const r = read(cell);
          if (r && !r.free && !r.liquid && !r.built) digs.set(k3(cell), cell);
        }
      }
      t = target;
      if (t === g) return;
    }
    notes.push(`the ${which} end's landing stops ${APPROACH_MAX} blocks out, ${Math.abs(t - (groundAt(add(p.pos, VEC[out], APPROACH_MAX).x, add(p.pos, VEC[out], APPROACH_MAX).z) ?? t))} from the ground`);
  };
  end(first, BACK[first.heading], 'first');
  end(last, last.heading, 'second');
  // a dig never takes a cell the bridge or its site work fills
  for (const k of [...digs.keys()]) if (blocks.has(k) || fill.has(k)) digs.delete(k);
  // a landing's fill on a dug cell (a step over a slope) is built after the dig: keep both
  const slices = st.filter((s) => s.kind === 'slice').length;
  return {
    ok: true,
    plan: {
      from,
      to,
      segment: seg,
      supports: ask.supports,
      stations: st,
      ...(route.corner ? { corner: route.corner } : {}),
      length,
      copies: Math.ceil(slices / seg.step),
      rise: to.y - from.y,
      steps,
      pillars,
      blocks: [...blocks.values()],
      fill: [...fill.values()],
      digs: [...digs.values()],
      slice,
      notes,
    },
  };
}

// ---- the design answer -----------------------------------------------------------------------------------------

const CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789@&*+=<>^%$';

const legendValue = (b: BuildBlock): LegendValue => (b.states && Object.keys(b.states).length ? { name: b.name, states: b.states as Record<string, string | number | boolean> } : b.name);

/** The plan as a design answer in its strip's frame: the structure in the world's axes (rotation 0) and the site work. */
export function bridgeAnswer(plan: BridgePlan, name: string, about: string): DesignAnswer {
  const o = plan.slice.origin;
  const bs = plan.blocks;
  const lo = { x: Math.min(...bs.map((b) => b.pos.x)), y: Math.min(...bs.map((b) => b.pos.y)), z: Math.min(...bs.map((b) => b.pos.z)) };
  const hi = { x: Math.max(...bs.map((b) => b.pos.x)), y: Math.max(...bs.map((b) => b.pos.y)), z: Math.max(...bs.map((b) => b.pos.z)) };
  const kinds = new Map<string, string>();
  const legend: Record<string, LegendValue> = {};
  const kindOf = (b: BuildBlock): string => {
    const key = `${b.name}|${JSON.stringify(Object.entries(b.states ?? {}).sort())}`;
    let ch = kinds.get(key);
    if (!ch) {
      ch = CHARS[kinds.size] ?? '?';
      kinds.set(key, ch);
      legend[ch] = legendValue(b);
    }
    return ch;
  };
  const sx = hi.x - lo.x + 1;
  const sz = hi.z - lo.z + 1;
  const grid: string[][][] = Array.from({ length: hi.y - lo.y + 1 }, () => Array.from({ length: sz }, () => Array.from({ length: sx }, () => '.')));
  for (const b of bs) grid[b.pos.y - lo.y]![b.pos.z - lo.z]![b.pos.x - lo.x] = kindOf(b);
  const rel = (b: readonly number[]): [number, number, number, number, number, number] => [b[0]! - o.x, b[1]! - o.y, b[2]! - o.z, b[3]! - o.x, b[4]! - o.y, b[5]! - o.z];
  const byBlock = new Map<string, { block: LegendValue; cells: Cell[] }>();
  for (const f of plan.fill) {
    const key = `${f.name}|${JSON.stringify(f.states ?? {})}`;
    const g = byBlock.get(key) ?? { block: legendValue(f), cells: [] };
    g.cells.push(f.pos);
    byBlock.set(key, g);
  }
  const fill = [...byBlock.values()].flatMap((g) => cellBoxes(g.cells).map((b) => ({ box: rel(b), block: g.block })));
  const dig = cellBoxes(plan.digs).map(rel);
  return {
    name,
    about: about.slice(0, 160),
    structure: { layers: grid.map((rows) => rows.map((r) => r.join(''))), legend },
    origin: [lo.x - o.x, lo.y - o.y, lo.z - o.z],
    rotation: 0,
    ...(fill.length || dig.length ? { site: { ...(dig.length ? { dig } : {}), ...(fill.length ? { fill } : {}) } } : {}),
  };
}

// ---- the walk check ----------------------------------------------------------------------------------------------

/**
 * The bot walks the finished deck from one end to the other: every stand on a floor block of the design (both parts)
 * with two free cells over it, each step at most 1 up or down (a step up with the cell over the head free as well).
 * Lines for a repair round; none: it walks. `from` and `to` are where one stands at the two ends.
 */
export function walkErrors(p: PlacedDesign, r: Pick<CheckResult, 'site' | 'digs'>, slice: SiteSlice, from: Cell, to: Cell, turn?: Cell): string[] {
  const o = slice.origin;
  const blocks = new Map<string, BuildBlock>();
  for (const b of r.site) blocks.set(k3(b.pos), b);
  for (const b of p.places) blocks.set(k3(b.pos), b);
  const dug = new Set([...r.digs, ...p.clears, ...p.site.digs].map(k3));
  const read = (c: Cell): SiteCell | undefined => slice.read(c.x - o.x, c.y - o.y, c.z - o.z);
  const clear = (c: Cell): boolean => {
    const b = blocks.get(k3(c));
    if (b) return PASSABLE_RE.test(blockId(b.name));
    if (dug.has(k3(c))) return true;
    return !!read(c)?.free;
  };
  // the line (one run, or two through the turn): the ground counts as floor near it only, so the walk is the deck's
  const legs: [Cell, Cell][] = turn ? [[from, turn], [turn, to]] : [[from, to]];
  const nearLine = (c: Cell): boolean =>
    legs.some(([a, b]) => Math.max(Math.abs(c.x - Math.min(Math.max(c.x, Math.min(a.x, b.x)), Math.max(a.x, b.x))), Math.abs(c.z - Math.min(Math.max(c.z, Math.min(a.z, b.z)), Math.max(a.z, b.z)))) <= WALK_CORRIDOR);
  /** A floor: a design block one stands on, or the solid ground on the line nothing is built in or dug from (a bank, an end). */
  const floorAt = (c: Cell): boolean => {
    const b = blocks.get(k3(c));
    if (b) return floorBlock(b.name);
    if (dug.has(k3(c)) || !nearLine(c)) return false;
    const g = read(c);
    return !!g && g.solid && !g.free && !g.liquid;
  };
  const stand = (c: Cell): boolean => floorAt({ x: c.x, y: c.y - 1, z: c.z }) && clear(c) && clear({ x: c.x, y: c.y + 1, z: c.z });
  const rel = (c: Cell): string => `x ${c.x - o.x} y ${c.y - o.y} z ${c.z - o.z}`;
  if (!stand(from)) return [`the bridge cannot be walked: there is no floor with two free cells over it where one stands at the first end (${rel(from)}): the deck's first block (or the ground) goes under that cell`];
  const goal = k3(to);
  const seen = new Set([k3(from)]);
  const queue: Cell[] = [from];
  let best = from;
  const dist = (c: Cell): number => Math.abs(c.x - to.x) + Math.abs(c.z - to.z) + Math.abs(c.y - to.y);
  for (let n = 0; queue.length && n < 200_000; n++) {
    const c = queue.shift()!;
    if (k3(c) === goal) return [];
    if (dist(c) < dist(best)) best = c;
    for (const v of [VEC.north, VEC.south, VEC.east, VEC.west]) {
      for (const dy of [0, 1, -1]) {
        const q = { x: c.x + v.x, y: c.y + dy, z: c.z + v.z };
        const qk = k3(q);
        if (seen.has(qk) || !stand(q)) continue;
        if (dy === 1 && !clear({ x: c.x, y: c.y + 2, z: c.z })) continue;
        seen.add(qk);
        queue.push(q);
      }
    }
  }
  return [`the bridge cannot be walked from one end to the other: from the first end (${rel(from)}) the walk stops near ${rel(best)}, short of the second end (${rel(to)}); every step on the deck is at most 1 up or down onto a floor block with two free cells over it (no gap, no step of 2)`];
}
