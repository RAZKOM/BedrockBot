// The site a design is made for (docs/dev/design.md "The site", decision 0170): a slice of the world the bot has
// loaded, sized by what the request implies, read once when `!design` is asked and said to the model as text.
//
// The slice's frame is the world's axes (x east, z south, y up) moved so that column 0, row 0 is its north-west corner
// and y 0 is the site's feet level: a design's origin is given in it, and nothing is turned to the owner's view (the
// owner's facing is said in words, so the model draws the front where the owner looks).
//
// Per column: the ground's height (the y of the first free cell over the top solid or liquid block) and that top
// block. For a dig-out (`underground`, `cellar`, ...) every layer from `depth` under the lowest ground to the highest
// ground, cell by cell: stone, dirt, ores, caves, water and lava. Blocks a player built (terrain/classify.ts
// `protect`: crafted blocks, containers, beds) are `#` wherever they are, and a design never touches them.
import type { BlockInfo } from '../../../world/types.ts';
import { classify } from '../../terrain/classify.ts';
import { REPLACEABLE } from '../../place/place.ts';
import type { Cardinal } from '../states.ts';
import type { Cell } from '../types.ts';

export type SiteKind = 'surface' | 'dig' | 'span';

/** What the request implies: the kind, the slice's side and how far it reaches up and down from the site. */
export interface SitePlan {
  kind: SiteKind;
  /** Columns and rows of the square slice. */
  side: number;
  /** Cells under the lowest ground a dig-out may go (a surface build: how far down the ground is read). */
  depth: number;
  /** Cells over the site's feet a build may reach. */
  up: number;
}

/** The slice's most (the brief's bound: about 48 x 48, 32 tall or deep). */
export const SITE_MAX_SIDE = 48;
export const SITE_MAX_TALL = 32;

const DIG_RE = /\b(underground|under ?ground|below (the )?ground|cellar|basement|bunker|vault|dug[- ]?out|dig(s|ging)?|dug|cave|mine|tunnel|crypt|beneath|burrow|hobbit)\b/i;
const SPAN_RE = /\b(bridge|across|span(ning)?|over (the|this|that) (gap|river|ravine|canyon|water|lake|valley|stream|chasm))\b/i;
const LARGE_RE = /\b(large|big|huge|great|castle|mansion|tower|palace|temple|church|cathedral|keep|fort(ress)?|manor|hall|warehouse|barn)\b/i;
const SMALL_RE = /\b(small|tiny|little|shed|hut|well|fountain|statue|bench|lamp|lamppost|kiosk|stall|shrine|pond|gazebo|outhouse|doghouse|mailbox|porch)\b/i;
const DEEP_RE = /\b(deep|large|big|huge|two[- ]stor(e)?y|levels?|floors)\b/i;

/** The slice a request implies (a dig-out, a span over a gap, a surface build small, plain or large). */
export function sitePlanFor(words: string): SitePlan {
  if (DIG_RE.test(words)) return { kind: 'dig', side: LARGE_RE.test(words) ? 32 : 24, depth: DEEP_RE.test(words) ? 24 : 16, up: 8 };
  if (SPAN_RE.test(words)) return { kind: 'span', side: SITE_MAX_SIDE, depth: SITE_MAX_TALL, up: 16 };
  if (LARGE_RE.test(words)) return { kind: 'surface', side: SITE_MAX_SIDE, depth: 12, up: SITE_MAX_TALL };
  if (SMALL_RE.test(words)) return { kind: 'surface', side: 16, depth: 8, up: 16 };
  return { kind: 'surface', side: 32, depth: 12, up: 24 };
}

/** Reads one cell of the world (undefined: not loaded). */
export interface SiteReader {
  blockAt(p: Cell): BlockInfo | undefined;
}

/** A cell as the design checks see it. */
export interface SiteCell {
  name: string;
  /** Air or a plant a block goes into (place.ts REPLACEABLE, no liquid). */
  free: boolean;
  liquid: 'water' | 'lava' | undefined;
  /** Has a collision box (a block that holds another up). */
  solid: boolean;
  /** Built by a player (classify.ts protect): never dug, never built over. */
  built: boolean;
  /** Falls when the block under it goes (sand, gravel, ...). */
  gravity: boolean;
}

const AIR = new Set(['air', 'cave_air', 'void_air', 'structure_void', 'light_block']);

/** A build reader's block as the terrain classes read it (a test world's has no state id). */
export function asBlockInfo(b: { name: string; boxes: readonly (readonly number[])[]; hardness?: number | undefined; states?: Readonly<Record<string, unknown>> | undefined; stateId?: number | undefined }): BlockInfo {
  return { name: b.name, stateId: typeof b.stateId === 'number' ? b.stateId : -1, states: b.states ?? {}, hardness: b.hardness ?? 0, solid: b.boxes.length > 0, boxes: b.boxes as BlockInfo['boxes'] };
}

export function siteCellOf(info: BlockInfo | undefined): SiteCell | undefined {
  if (!info || info.name === 'unknown') return undefined;
  const c = classify(info);
  const free = !c.liquid && (AIR.has(info.name) || REPLACEABLE.has(info.name) || info.name.startsWith('light_block'));
  return { name: info.name, free, liquid: c.liquid, solid: c.boxes.length > 0 && !c.liquid, built: c.protect, gravity: c.gravity };
}

export interface SiteSlice {
  plan: SitePlan;
  /** World cell of slice x 0, y 0, z 0 (the north-west corner at the site's feet level). */
  origin: Cell;
  /** Columns (x) of the slice; `rows` its rows (z), the same as `side` for a square slice. */
  side: number;
  /** decision 0170 addendum 2 (a bridge's strip): rows (z) when the slice is not square. */
  rows?: number;
  /** decision 0170 addendum 2: a strip along a line holds only the columns near it; none: every column of the frame. */
  inside?: (x: number, z: number) => boolean;
  /** decision 0170 addendum 2: a bridge's strip says its line instead of where the owner stands (bridge.ts). */
  bridge?: string;
  /** The site (the owner's feet, or the place named) in slice coordinates (y 0). */
  site: { x: number; z: number };
  facing: Cardinal;
  /** Centred on a place named (`!design at ...`) rather than ahead of the owner. */
  centred: boolean;
  /** Per column [z * side + x]: the ground height (first free y over the top block), undefined when not loaded (or outside a strip). */
  ground: (number | undefined)[];
  /** Per column: the top block (`built` when a player built it). */
  top: (SiteCell | undefined)[];
  /** The y range (relative) the slice reads: a design's cells must lie in it. */
  low: number;
  high: number;
  /** A dig-out's layers (relative y) shown cell by cell. */
  layers?: { from: number; to: number };
  /** Columns not loaded (of the strip's own, for a strip). */
  unknown: number;
  read: (x: number, y: number, z: number) => SiteCell | undefined;
}

/** The slice's rows (z): `side` for a square slice. */
export const rowsOf = (s: Pick<SiteSlice, 'side' | 'rows'>): number => s.rows ?? s.side;
/** A column (x, z) of the frame that belongs to the slice (a strip leaves the far columns out). */
export const columnIn = (s: Pick<SiteSlice, 'side' | 'rows' | 'inside'>, x: number, z: number): boolean => x >= 0 && z >= 0 && x < s.side && z < rowsOf(s) && (s.inside?.(x, z) ?? true);

/** The slice coordinates of the site (the owner's feet two cells in from the edge behind them, or the centre). */
export function siteSpot(side: number, facing: Cardinal, centred: boolean): { x: number; z: number } {
  const mid = Math.floor(side / 2);
  if (centred) return { x: mid, z: mid };
  switch (facing) {
    case 'south':
      return { x: mid, z: 2 };
    case 'north':
      return { x: mid, z: side - 3 };
    case 'east':
      return { x: 2, z: mid };
    case 'west':
      return { x: side - 3, z: mid };
  }
}

/** Read the slice round `feet` (a cell) for `plan`. Cells are read again later through `read` (the checks). */
export function readSite(reader: SiteReader, feet: Cell, facing: Cardinal, plan: SitePlan, o: { centred?: boolean } = {}): SiteSlice {
  const side = Math.min(SITE_MAX_SIDE, plan.side);
  const centred = o.centred ?? false;
  const site = siteSpot(side, facing, centred);
  const origin = { x: feet.x - site.x, y: feet.y, z: feet.z - site.z };
  const cache = new Map<string, SiteCell | undefined>();
  const read = (x: number, y: number, z: number): SiteCell | undefined => {
    const k = `${x},${y},${z}`;
    if (cache.has(k)) return cache.get(k);
    const c = siteCellOf(reader.blockAt({ x: origin.x + x, y: origin.y + y, z: origin.z + z }));
    cache.set(k, c);
    return c;
  };
  const scanHigh = plan.up;
  const scanLow = -Math.max(plan.depth, 8);
  const ground: (number | undefined)[] = [];
  const top: (SiteCell | undefined)[] = [];
  let unknown = 0;
  for (let z = 0; z < side; z++) {
    for (let x = 0; x < side; x++) {
      let g: number | undefined;
      let t: SiteCell | undefined;
      let seen = false;
      for (let y = scanHigh; y >= scanLow; y--) {
        const c = read(x, y, z);
        if (!c) continue;
        seen = true;
        if (c.free) continue;
        g = y + 1;
        t = c;
        break;
      }
      if (!seen) unknown++;
      // (a column open all the way down the scan: its ground is under it)
      if (seen && g === undefined) g = scanLow;
      ground.push(seen ? g : undefined);
      top.push(t);
    }
  }
  const known = ground.filter((g): g is number => g !== undefined);
  const gMin = known.length ? Math.min(...known) : 0;
  const gMax = known.length ? Math.max(...known) : 0;
  let low = Math.max(-SITE_MAX_TALL, Math.min(gMin, 0) - plan.depth);
  const high = Math.min(SITE_MAX_TALL, Math.max(gMax, 0) + plan.up);
  let layers: SiteSlice['layers'];
  if (plan.kind === 'dig') {
    const to = Math.max(gMax, 0);
    const from = Math.max(to - SITE_MAX_TALL + 1, Math.min(gMin, 0) - plan.depth);
    layers = { from, to };
    low = from;
  }
  return { plan, origin, side, site, facing, centred, ground, top, low, high, ...(layers ? { layers } : {}), unknown, read };
}

/** decision 0170 addendum 2: a bridge's strip, the frame and the columns it holds (bridge.ts stripFor). */
export interface StripFrame {
  /** World cell of the frame's x 0, y 0, z 0 (y 0: the first point's feet). */
  origin: Cell;
  side: number;
  rows: number;
  /** The relative y range read: from under the lowest pillar to over the highest rail. */
  low: number;
  high: number;
  /** The columns near the line (16 to each side). */
  inside: (x: number, z: number) => boolean;
  /** The first point in the frame, and the line's first heading. */
  site: { x: number; z: number };
  facing: Cardinal;
}

/**
 * Read a strip along a line (a bridge, decision 0170 addendum 2): longer than a square slice may be, only the columns
 * near the line, from the y range the bridge may reach. Read cell by cell through `read` as a square slice is.
 */
export function readStrip(reader: SiteReader, f: StripFrame): SiteSlice {
  const { origin, side, rows, low, high, inside } = f;
  const tall = high - low + 3;
  const cache = new Map<number, SiteCell | undefined>();
  const read = (x: number, y: number, z: number): SiteCell | undefined => {
    if (x < -1 || z < -1 || x > side || z > rows || y < low - 1 || y > high + 1) return undefined;
    if (!(inside(x, z) || inside(x - 1, z) || inside(x + 1, z) || inside(x, z - 1) || inside(x, z + 1))) return undefined;
    const k = ((z + 1) * (side + 2) + x + 1) * tall + (y - low + 1);
    if (cache.has(k)) return cache.get(k);
    const c = siteCellOf(reader.blockAt({ x: origin.x + x, y: origin.y + y, z: origin.z + z }));
    cache.set(k, c);
    return c;
  };
  const ground: (number | undefined)[] = [];
  const top: (SiteCell | undefined)[] = [];
  let unknown = 0;
  for (let z = 0; z < rows; z++) {
    for (let x = 0; x < side; x++) {
      if (!inside(x, z)) {
        ground.push(undefined);
        top.push(undefined);
        continue;
      }
      let g: number | undefined;
      let t: SiteCell | undefined;
      let seen = false;
      for (let y = high; y >= low; y--) {
        const c = read(x, y, z);
        if (!c) continue;
        seen = true;
        if (c.free) continue;
        g = y + 1;
        t = c;
        break;
      }
      if (!seen) unknown++;
      if (seen && g === undefined) g = low;
      ground.push(seen ? g : undefined);
      top.push(t);
    }
  }
  const plan: SitePlan = { kind: 'span', side: Math.max(side, rows), depth: -low, up: high };
  return { plan, origin, side, rows, inside, site: f.site, facing: f.facing, centred: true, ground, top, low, high, unknown, read };
}

// ---- the site kept with a design (decision 0170 addendum: versions) --------------------------------------------

/**
 * The slice as it was read, kept with a design so that a change (`!design change`) is drawn and checked against the
 * same site, wherever the bot is then (and before the design was built there), and the panel's 3D view shows the
 * ground round it: every cell of the slice and one cell round it (x and z -1..side, y low-1..high+1), the columns'
 * ground heights and top blocks. Each cell is a kind (a name with the flags the checks read); a column is runs from its
 * lowest cell up.
 */
export interface SiteSnapshot {
  format: 'bedrockbot-site';
  version: 1;
  plan: SitePlan;
  origin: [number, number, number];
  side: number;
  /** decision 0170 addendum 2: a strip's rows (z) when not square. */
  rows?: number;
  /**
   * decision 0170 addendum 2: a strip's own columns, as runs over the frame's columns (z * side + x) alternating out
   * and in, starting with out; the columns kept in `cols` are these and the ring round them, the others are `[]`.
   */
  mask?: number[];
  /** decision 0170 addendum 2: a bridge's line as the model reads it. */
  bridge?: string;
  site: { x: number; z: number };
  facing: Cardinal;
  centred: boolean;
  low: number;
  high: number;
  layers?: { from: number; to: number };
  unknown: number;
  /** Per column [z * side + x]: the ground height, null when not loaded. */
  ground: (number | null)[];
  /** Per column: the top block's kind, null when none. */
  top: (number | null)[];
  /** The kinds: [name, flags] (SNAP_FLAGS). */
  kinds: [string, number][];
  /** Per stored column [(z + 1) * (side + 2) + x + 1]: runs `kind, count, kind, count, ...` from y low-1 up; kind -1 = not loaded; `[]` outside a strip. */
  cols: number[][];
}

/** A kind's flags in a snapshot. */
export const SNAP_FLAGS = { free: 1, water: 2, lava: 4, solid: 8, built: 16, gravity: 32 } as const;

const flagsOf = (c: SiteCell): number =>
  (c.free ? SNAP_FLAGS.free : 0) | (c.liquid === 'water' ? SNAP_FLAGS.water : 0) | (c.liquid === 'lava' ? SNAP_FLAGS.lava : 0) | (c.solid ? SNAP_FLAGS.solid : 0) | (c.built ? SNAP_FLAGS.built : 0) | (c.gravity ? SNAP_FLAGS.gravity : 0);

const cellOfKind = ([name, f]: [string, number]): SiteCell => ({
  name,
  free: (f & SNAP_FLAGS.free) !== 0,
  liquid: f & SNAP_FLAGS.water ? 'water' : f & SNAP_FLAGS.lava ? 'lava' : undefined,
  solid: (f & SNAP_FLAGS.solid) !== 0,
  built: (f & SNAP_FLAGS.built) !== 0,
  gravity: (f & SNAP_FLAGS.gravity) !== 0,
});

/** A strip's columns as runs over the frame (out, in, out, ...). */
function maskRuns(s: SiteSlice): number[] {
  const out: number[] = [];
  let want = false;
  let n = 0;
  for (let z = 0; z < rowsOf(s); z++) {
    for (let x = 0; x < s.side; x++) {
      if (columnIn(s, x, z) !== want) {
        out.push(n);
        want = !want;
        n = 0;
      }
      n++;
    }
  }
  out.push(n);
  return out;
}

/** The test of a column against a mask's runs. */
function maskOf(runs: readonly number[], side: number, rows: number): (x: number, z: number) => boolean {
  const bits = new Uint8Array(side * rows);
  let i = 0;
  runs.forEach((n, r) => {
    if (r % 2 === 1) bits.fill(1, i, Math.min(bits.length, i + n));
    i += n;
  });
  return (x, z) => x >= 0 && z >= 0 && x < side && z < rows && bits[z * side + x] === 1;
}

/** Read every cell of a slice (and one round it) into a snapshot. */
export function snapshotSite(s: SiteSlice): SiteSnapshot {
  const kinds: [string, number][] = [];
  const kindOf = new Map<string, number>();
  const kind = (c: SiteCell | undefined): number => {
    if (!c) return -1;
    const f = flagsOf(c);
    const k = `${c.name}|${f}`;
    let i = kindOf.get(k);
    if (i === undefined) {
      i = kinds.length;
      kinds.push([c.name, f]);
      kindOf.set(k, i);
    }
    return i;
  };
  const cols: number[][] = [];
  const rows = rowsOf(s);
  const kept = (x: number, z: number): boolean => !s.inside || s.inside(x, z) || s.inside(x - 1, z) || s.inside(x + 1, z) || s.inside(x, z - 1) || s.inside(x, z + 1);
  for (let z = -1; z <= rows; z++) {
    for (let x = -1; x <= s.side; x++) {
      if (!kept(x, z)) {
        cols.push([]);
        continue;
      }
      const runs: number[] = [];
      for (let y = s.low - 1; y <= s.high + 1; y++) {
        const k = kind(s.read(x, y, z));
        if (runs.length && runs[runs.length - 2] === k) runs[runs.length - 1] = runs[runs.length - 1]! + 1;
        else runs.push(k, 1);
      }
      cols.push(runs);
    }
  }
  return {
    format: 'bedrockbot-site',
    version: 1,
    plan: { ...s.plan },
    origin: [s.origin.x, s.origin.y, s.origin.z],
    side: s.side,
    ...(s.rows !== undefined && s.rows !== s.side ? { rows: s.rows } : {}),
    ...(s.inside ? { mask: maskRuns(s) } : {}),
    ...(s.bridge ? { bridge: s.bridge } : {}),
    site: { ...s.site },
    facing: s.facing,
    centred: s.centred,
    low: s.low,
    high: s.high,
    ...(s.layers ? { layers: { ...s.layers } } : {}),
    unknown: s.unknown,
    ground: s.ground.map((g) => g ?? null),
    top: s.top.map((t) => (t ? kind(t) : null)),
    kinds,
    cols,
  };
}

export function isSiteSnapshot(v: unknown): v is SiteSnapshot {
  const o = v as Partial<SiteSnapshot> | undefined;
  return !!o && o.format === 'bedrockbot-site' && o.version === 1 && typeof o.side === 'number' && Array.isArray(o.cols) && Array.isArray(o.kinds) && Array.isArray(o.ground) && o.cols.length === (o.side + 2) * ((o.rows ?? o.side) + 2);
}

/** The slice a snapshot keeps: it reads its cells as they were (undefined outside what was kept, as for a cell not loaded). */
export function siteFromSnapshot(n: SiteSnapshot): SiteSlice {
  const cells = n.kinds.map(cellOfKind);
  const w = n.side + 2;
  const tall = n.high - n.low + 3;
  const decoded = new Map<number, Int16Array>();
  const column = (i: number): Int16Array => {
    let c = decoded.get(i);
    if (!c) {
      c = new Int16Array(tall).fill(-1);
      const runs = n.cols[i] ?? [];
      let y = 0;
      for (let r = 0; r + 1 < runs.length; r += 2) for (let k = 0; k < runs[r + 1]! && y < tall; k++) c[y++] = runs[r]!;
      decoded.set(i, c);
    }
    return c;
  };
  const rows = n.rows ?? n.side;
  const read = (x: number, y: number, z: number): SiteCell | undefined => {
    if (x < -1 || z < -1 || x > n.side || z > rows || y < n.low - 1 || y > n.high + 1) return undefined;
    const k = column((z + 1) * w + x + 1)[y - n.low + 1]!;
    return k < 0 ? undefined : cells[k];
  };
  const inside = n.mask ? maskOf(n.mask, n.side, rows) : undefined;
  return {
    plan: { ...n.plan },
    origin: { x: n.origin[0], y: n.origin[1], z: n.origin[2] },
    side: n.side,
    ...(n.rows !== undefined ? { rows: n.rows } : {}),
    ...(inside ? { inside } : {}),
    ...(n.bridge ? { bridge: n.bridge } : {}),
    site: { ...n.site },
    facing: n.facing,
    centred: n.centred,
    ground: n.ground.map((g) => g ?? undefined),
    top: n.top.map((t) => (t === null ? undefined : cells[t])),
    low: n.low,
    high: n.high,
    ...(n.layers ? { layers: { ...n.layers } } : {}),
    unknown: n.unknown,
    read,
  };
}

// ---- the text --------------------------------------------------------------------------------------------------

/** Characters with a fixed meaning in the site's grids. */
export const SITE_CHARS = { free: '.', water: '~', lava: '%', built: '#', unknown: '?' } as const;
const POOL = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789@&*+=<>^';

/** One character a block name, by how often it occurs (its first letter when free). */
function legendOf(counts: Map<string, number>): Map<string, string> {
  const out = new Map<string, string>();
  const used = new Set<string>(Object.values(SITE_CHARS));
  for (const [name] of [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
    const first = name.replace(/^(deepslate_|cobbled_)/, '')[0] ?? 'x';
    const pick = [first, first.toUpperCase(), ...POOL].find((c) => !used.has(c));
    if (!pick) break;
    used.add(pick);
    out.set(name, pick);
  }
  return out;
}

function charOf(c: SiteCell | undefined, legend: Map<string, string>): string {
  if (!c) return SITE_CHARS.unknown;
  if (c.built) return SITE_CHARS.built;
  if (c.liquid === 'water') return SITE_CHARS.water;
  if (c.liquid === 'lava') return SITE_CHARS.lava;
  if (c.free) return SITE_CHARS.free;
  return legend.get(c.name) ?? '!';
}

const CARDINAL_AXIS: Record<Cardinal, string> = { south: '+z', north: '-z', east: '+x', west: '-x' };
const LEFT_OF: Record<Cardinal, Cardinal> = { south: 'east', north: 'west', east: 'north', west: 'south' };
const RIGHT_OF: Record<Cardinal, Cardinal> = { south: 'west', north: 'east', east: 'south', west: 'north' };

/** The column header: the tens over the units. */
function header(side: number, pad: string): string[] {
  const tens = Array.from({ length: side }, (_, x) => (x % 10 === 0 ? String(Math.floor(x / 10) % 10) : ' ')).join('');
  const units = Array.from({ length: side }, (_, x) => String(x % 10)).join('');
  return [`${pad}${tens}`, `${pad}${units}`];
}

/** Cells a grid says by position at most when they differ from its most common one (else the grid in full). */
const EXCEPTIONS_MAX = 40;

/**
 * A grid of rows (z) of characters (x), after `<all> `: `s` when every cell is one character, `s except c at 0,0
 * 13,2; i at 4,6 (x,z)` when few differ, else (on lines of their own) the grid with its column header.
 */
function gridLines(rows: readonly string[], all: string): string[] {
  const counts = new Map<string, number>();
  for (const r of rows) for (const c of r) counts.set(c, (counts.get(c) ?? 0) + 1);
  const common = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '?';
  const odd = new Map<string, string[]>();
  let n = 0;
  rows.forEach((r, z) => {
    [...r].forEach((c, x) => {
      if (c === common) return;
      n++;
      odd.set(c, [...(odd.get(c) ?? []), `${x},${z}`]);
    });
  });
  if (n === 0) return [`${all} ${common}`];
  if (n <= EXCEPTIONS_MAX) return [`${all} ${common} except ${[...odd].map(([c, at]) => `${c} at ${at.join(' ')}`).join('; ')} (x,z)`];
  const out = header(rows[0]?.length ?? 0, '      ');
  // (the rows after a row that repeat it are said once)
  for (let z = 0; z < rows.length; ) {
    out.push(`z ${String(z).padStart(2)}: ${rows[z]}`);
    let k = z + 1;
    while (k < rows.length && rows[k] === rows[z]) k++;
    if (k > z + 1) out.push(`z ${z + 1}${k - 1 > z + 1 ? `..${k - 1}` : ''}: same as z ${z}`);
    z = k;
  }
  return out;
}

/** The slice as the model reads it: the frame, the owner, the ground heights, the top blocks, a dig-out's layers. */
export function siteText(s: SiteSlice): string {
  const n = s.side;
  const nz = rowsOf(s);
  const lines: string[] = [];
  lines.push(`SITE: a ${n} x ${nz} slice of the world. Frame: x = column 0..${n - 1} (west to east), z = row 0..${nz - 1} (north to south), y = height relative to the site's feet level (y 0). Every coordinate below and in your answer is in this frame.`);
  if (s.inside) lines.push('It is a strip along a line: only the columns near the line are read; the others are blank in the grids below and outside the site.');
  const where = s.bridge ?? (s.centred ? `The site (the place the owner named) is at x ${s.site.x}, z ${s.site.z}, y 0, in the middle of the slice. Put the build round it, its front (door, entrance, open side) facing ${s.facing} (${CARDINAL_AXIS[s.facing]}), unless the request says otherwise.` : `The owner stands at x ${s.site.x}, z ${s.site.z}, y 0, facing ${s.facing} (${CARDINAL_AXIS[s.facing]}): in front of them is ${s.facing}, their left ${LEFT_OF[s.facing]}, their right ${RIGHT_OF[s.facing]}. The slice reaches mostly in front of them; put the build in front of the owner, its front (door, entrance, open side) facing the owner, unless the request says otherwise.`);
  lines.push(where);
  lines.push(`The design's cells must lie in the slice: x 0..${n - 1}, z 0..${nz - 1}${s.inside ? ' (the columns of the strip)' : ''}, y ${s.low}..${s.high}.`);
  if (s.unknown) lines.push(`${s.unknown} columns are not loaded (?): keep the build off them.`);
  // the ground heights
  const known = s.ground.filter((g): g is number => g !== undefined);
  lines.push('');
  lines.push('GROUND HEIGHT per column: the y of the first free cell over the ground (flat ground at the owner\'s level is 0; a block placed on it is at y 0; -5 is a hole 5 deep). ? = not loaded.');
  if (known.length === n * nz && known.every((g) => g === known[0])) lines.push(`every column: ${known[0]}`);
  else {
    const w = Math.max(2, ...s.ground.map((g) => (g === undefined ? 1 : String(g).length))) + 1;
    const rowText = (z: number): string => Array.from({ length: n }, (_, x) => {
      const g = s.ground[z * n + x];
      return (!columnIn(s, x, z) ? '' : g === undefined ? '?' : String(g)).padStart(w);
    }).join('');
    lines.push(`x:   ${Array.from({ length: n }, (_, x) => String(x).padStart(w)).join('')}`);
    // (the rows after a row that repeat it are said once)
    for (let z = 0; z < nz; ) {
      const row = rowText(z);
      lines.push(`z ${String(z).padStart(2)}:${row}`);
      let k = z + 1;
      while (k < nz && rowText(k) === row) k++;
      if (k > z + 1) lines.push(`z ${z + 1}${k - 1 > z + 1 ? `..${k - 1}` : ''}: same as z ${z}`);
      z = k;
    }
  }
  // the top blocks
  const counts = new Map<string, number>();
  const count = (c: SiteCell | undefined): void => {
    if (c && !c.built && !c.liquid && !c.free) counts.set(c.name, (counts.get(c.name) ?? 0) + 1);
  };
  for (const c of s.top) count(c);
  const layerRows: { y: number; rows: string[] }[] = [];
  if (s.layers) for (let y = s.layers.to; y >= s.layers.from; y--) for (let z = 0; z < nz; z++) for (let x = 0; x < n; x++) count(s.read(x, y, z));
  const legend = legendOf(counts);
  lines.push('');
  lines.push(`Legend for the grids below: ${SITE_CHARS.free} free (air or a plant), ${SITE_CHARS.water} water, ${SITE_CHARS.lava} lava, ${SITE_CHARS.built} built by a player (never dig, replace or build into it), ${SITE_CHARS.unknown} not loaded, ${[...legend].map(([name, ch]) => `${ch} ${name}`).join(', ')}.`);
  lines.push('');
  lines.push('TOP BLOCK per column (the block the ground height stands on; water or lava when the column ends in it):');
  const topRows = Array.from({ length: nz }, (_, z) => Array.from({ length: n }, (_, x) => (columnIn(s, x, z) ? charOf(s.top[z * n + x], legend) : ' ')).join(''));
  lines.push(...gridLines(topRows, 'every column:'));
  if (s.layers) {
    for (let y = s.layers.to; y >= s.layers.from; y--) {
      const rows: string[] = [];
      for (let z = 0; z < nz; z++) rows.push(Array.from({ length: n }, (_, x) => charOf(s.read(x, y, z), legend)).join(''));
      layerRows.push({ y, rows });
    }
    lines.push('');
    lines.push(`UNDERGROUND, layer by layer from y ${s.layers.to} down to y ${s.layers.from} (rows z 0..${nz - 1} top to bottom, columns x 0..${n - 1} left to right):`);
    let prev: string[] | undefined;
    let prevY = 0;
    for (const l of layerRows) {
      if (prev?.join('') === l.rows.join('')) {
        lines.push(`y ${l.y}: same as y ${prevY}`);
        continue;
      }
      const g = gridLines(l.rows, 'all');
      if (g.length === 1) lines.push(`y ${l.y}: ${g[0]}`);
      else lines.push(`y ${l.y}:`, ...g);
      prev = l.rows;
      prevY = l.y;
    }
  }
  return lines.join('\n');
}
