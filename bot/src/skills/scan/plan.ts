// Track SC1, `!scan` (docs/operator.md "Scanning an area", docs/dev/operator.md "The scan"): the pure part. The words,
// the area's chunks, the stops that make the server send the chunks not seen yet, their order, the time, and the
// choice of a way to get there (teleport, fly, walk) with its refusals.
//
//   area       a disc (`!scan <radius> [x z | home]`) or a box (`!scan x1 z1 x2 z2`), in blocks; its chunks are those
//              whose centre is in the disc, or that meet the box
//   seen       the world cache holds the chunk's column (WorldCache.known: what the map paints)
//   cover      a stop shows the chunks within `cover` chunks of its own (a disc): the server's publisher radius less
//              one, so a chunk on the rim is not left to the rounding
//   stops      a lattice over the unseen chunks, `step` chunks apart: each lattice cell's square inside its stop's disc
//              for a teleport (step = floor(cover * sqrt 2)); for a walk or a flight the lanes are twice as far apart
//              (the way between two stops shows a band of `cover` each side); a stop with no unseen chunk in its cell
//              is not made, and a stop whose unseen chunks other stops show too is dropped
//   order      the shortest of: rows (a boustrophedon along x), columns (along z), a spiral from the nearest edge, and
//              the nearest stop first with 2-opt; from where the bot stands
//   fresh      (`!scan ... fresh`) every chunk of the area is planned, as for an area never seen, except those loaded
//              now; a chunk counts once it has been loaded since the scan began (scanner.ts)
import type { Vec3 } from '../../world/types.ts';

export type ScanMethod = 'tp' | 'fly' | 'walk';
export const SCAN_METHODS: readonly ScanMethod[] = ['tp', 'fly', 'walk'];

/** An area in blocks: a disc round a point or a box of columns (x1 <= x2, z1 <= z2, both ends inside). */
export type ScanArea = { kind: 'disc'; x: number; z: number; r: number } | { kind: 'box'; x1: number; z1: number; x2: number; z2: number };

export interface ChunkXZ {
  cx: number;
  cz: number;
}

/** The radius a disc may have (blocks). */
export const MIN_RADIUS = 16;
export const MAX_RADIUS = 2048;
/** A box's longest side (blocks). */
export const MAX_SIDE = 4096;
/**
 * The most chunks a scan of each way takes in one go: a teleport hops (about 3 s a stop of 144 chunks: 65 536 chunks is
 * about 23 min), a flight lands at each stop (16 384 chunks: a disc of 1 152 blocks), a walk walks it (4 096 chunks: a
 * disc of about 576 blocks, an hour and more).
 */
export const MAX_CHUNKS: Readonly<Record<ScanMethod, number>> = { tp: 65_536, fly: 16_384, walk: 4_096 };
/** The cover when the server's radius is not known yet (BDS's and a Realm's default view is 10 chunks and more). */
export const DEFAULT_COVER = 8;
/** The cover is never more than this (a server that sends 32 chunks round a player still shows a stop in time). */
export const MAX_COVER = 12;
/** How many rounds a scan plans at most (a round visits its stops, then the gaps left are planned again). */
export const MAX_ROUNDS = 4;

/**
 * Seconds a teleport stop takes before the scan has measured its own (the /tp, the chunks coming in; docs/dev/operator.md
 * "The scan"): about 1.1 to 1.5 s a stop on BDS, 2.6 to 2.7 s on a Realm (its 1024 disc: 42 stops in 1 min 58 s); the
 * Realm's, a little short of it, so a scan there is not promised sooner than it ends and one on BDS ends early.
 */
export const TP_STOP_S = 2.5;
/** Seconds a teleport scan takes besides its stops: spectator on, the way back, the game mode back. */
export const TP_FIXED_S = 4;
/** A walk's pace (the builder's WALK_BLOCKS_PER_S) and the ground's own detours (the builder's UNPLANNED_DETOUR). */
export const WALK_BLOCKS_PER_S = 4.3;
export const WALK_DETOUR = 1.5;
/** Seconds a walk's stop looks round (the chunks round it come in). */
export const WALK_STOP_S = 2;
/** Seconds a flight's stop costs besides its glide: the takeoff, the climb, the landing and its look. */
export const FLY_STOP_S = 25;
/** A flight's glide (blocks a second: the kit's priced flights, 1.35 blocks a tick less the slack). */
export const FLY_BLOCKS_PER_S = 23;

export const chunkKey = (cx: number, cz: number): number => (cx + 2_097_152) * 4_194_304 + (cz + 2_097_152);
export const keyChunk = (k: number): ChunkXZ => ({ cx: Math.floor(k / 4_194_304) - 2_097_152, cz: (k % 4_194_304) - 2_097_152 });
export const chunkCentre = (c: ChunkXZ): { x: number; z: number } => ({ x: c.cx * 16 + 8, z: c.cz * 16 + 8 });

/** The chunks of an area: a chunk whose centre is in the disc, or that meets the box. */
export function areaChunks(a: ScanArea): ChunkXZ[] {
  const out: ChunkXZ[] = [];
  if (a.kind === 'box') {
    for (let cx = Math.floor(a.x1) >> 4; cx <= Math.floor(a.x2) >> 4; cx++) for (let cz = Math.floor(a.z1) >> 4; cz <= Math.floor(a.z2) >> 4; cz++) out.push({ cx, cz });
    return out;
  }
  const r = Math.ceil(a.r / 16) + 1;
  const ccx = Math.floor(a.x) >> 4;
  const ccz = Math.floor(a.z) >> 4;
  for (let cx = ccx - r; cx <= ccx + r; cx++)
    for (let cz = ccz - r; cz <= ccz + r; cz++) {
      const m = chunkCentre({ cx, cz });
      if (Math.hypot(m.x - a.x, m.z - a.z) <= a.r) out.push({ cx, cz });
    }
  return out;
}

/** How many chunks an area holds, without listing them. */
export function areaCount(a: ScanArea): number {
  if (a.kind === 'box') return ((Math.floor(a.x2) >> 4) - (Math.floor(a.x1) >> 4) + 1) * ((Math.floor(a.z2) >> 4) - (Math.floor(a.z1) >> 4) + 1);
  return areaChunks(a).length;
}

/** The area's middle (blocks). */
export function areaMiddle(a: ScanArea): { x: number; z: number } {
  return a.kind === 'disc' ? { x: a.x, z: a.z } : { x: (a.x1 + a.x2 + 1) / 2, z: (a.z1 + a.z2 + 1) / 2 };
}

/** `r=256 round 10 -40`, `400 x 300 from 0 0 to 399 299`. */
export function areaWords(a: ScanArea): string {
  if (a.kind === 'disc') return `r=${a.r} round ${Math.floor(a.x)} ${Math.floor(a.z)}`;
  return `${a.x2 - a.x1 + 1} x ${a.z2 - a.z1 + 1} from ${a.x1} ${a.z1} to ${a.x2} ${a.z2}`;
}

/** The cover of a stop (chunks) from the server's publisher radius (chunks; undefined: not known yet). */
export function coverOf(publisherRadius: number | undefined): number {
  if (publisherRadius === undefined || !Number.isFinite(publisherRadius)) return DEFAULT_COVER;
  return Math.max(1, Math.min(MAX_COVER, Math.floor(publisherRadius) - 1));
}

/** The lattice step (chunks) for a way: a square of `step` round a stop inside its disc; lanes twice as far apart. */
export function stepOf(cover: number, method: ScanMethod): number {
  const square = Math.max(1, Math.floor(cover * Math.SQRT2));
  return method === 'tp' ? square : Math.max(square, 2 * cover - 1);
}

export interface Stop {
  cx: number;
  cz: number;
  /** The block column of its middle. */
  x: number;
  z: number;
  /** The unseen chunks this stop is for (its lattice cell's, keys). */
  chunks: number[];
}

export type ScanOrder = 'rows' | 'columns' | 'spiral' | 'nearest';

export interface StopPlan {
  stops: Stop[];
  order: ScanOrder;
  /** The way through the stops from the start, blocks (straight lines). */
  blocks: number;
  cover: number;
  step: number;
}

const inDisc = (a: ChunkXZ, b: ChunkXZ, cover: number): boolean => (a.cx - b.cx) ** 2 + (a.cz - b.cz) ** 2 <= cover * cover;

/**
 * The stops that show every unseen chunk (`unseen`: chunks of the area the cache does not hold), ordered from `from`.
 * Each stop is for the unseen chunks of its lattice cell, and every one of them lies within `cover` of it for a
 * teleport; a stop whose chunks other stops show too is dropped (the fewest first).
 */
export function planStops(unseen: readonly ChunkXZ[], cover: number, method: ScanMethod, from: { x: number; z: number }): StopPlan {
  const step = stepOf(cover, method);
  if (unseen.length === 0) return { stops: [], order: 'nearest', blocks: 0, cover, step };
  let minX = Infinity;
  let minZ = Infinity;
  for (const c of unseen) {
    minX = Math.min(minX, c.cx);
    minZ = Math.min(minZ, c.cz);
  }
  // the lattice: cell (i, j) holds the chunks minX + i*step .. + step - 1; its stop is the cell's middle chunk
  const cells = new Map<string, { i: number; j: number; chunks: ChunkXZ[] }>();
  for (const c of unseen) {
    const i = Math.floor((c.cx - minX) / step);
    const j = Math.floor((c.cz - minZ) / step);
    const k = `${i},${j}`;
    let cell = cells.get(k);
    if (!cell) cells.set(k, (cell = { i, j, chunks: [] }));
    cell.chunks.push(c);
  }
  const half = Math.floor((step - 1) / 2);
  let stops: (Stop & { i: number; j: number })[] = [...cells.values()].map((cell) => {
    // the middle of the cell's unseen chunks (a full cell: the cell's middle; a cell at the area's edge or a gap's:
    // the stop nearer what it is for; an e2e walk stop at a cell's middle went 70 blocks past a 9-chunk-wide box)
    let lo = { x: Infinity, z: Infinity };
    let hi = { x: -Infinity, z: -Infinity };
    for (const c of cell.chunks) {
      lo = { x: Math.min(lo.x, c.cx), z: Math.min(lo.z, c.cz) };
      hi = { x: Math.max(hi.x, c.cx), z: Math.max(hi.z, c.cz) };
    }
    const mx = minX + cell.i * step + half;
    const mz = minZ + cell.j * step + half;
    const cx = Math.floor((lo.x + hi.x) / 2);
    const cz = Math.floor((lo.z + hi.z) / 2);
    // a teleport's stop must show every chunk of its cell: moved only while it still does
    const keep = method !== 'tp' || cell.chunks.every((c) => inDisc(c, { cx, cz }, cover));
    const s = keep ? { cx, cz } : { cx: mx, cz: mz };
    const m = chunkCentre(s);
    return { ...s, x: m.x, z: m.z, i: cell.i, j: cell.j, chunks: cell.chunks.map((c) => chunkKey(c.cx, c.cz)) };
  });
  // a stop whose unseen chunks the other stops' discs hold too is not needed (the fewest chunks first)
  if (stops.length > 1) {
    const shown = new Map<number, number>();
    const discOf = (s: Stop): number[] => {
      const out: number[] = [];
      for (const s2 of stops) for (const k of s2.chunks) if (inDisc(keyChunk(k), s, cover)) out.push(k);
      return out;
    };
    const discs = new Map<Stop, number[]>();
    for (const s of stops) {
      const d = discOf(s);
      discs.set(s, d);
      for (const k of d) shown.set(k, (shown.get(k) ?? 0) + 1);
    }
    const drop = new Set<Stop>();
    for (const s of [...stops].sort((a, b) => a.chunks.length - b.chunks.length || a.cx - b.cx || a.cz - b.cz)) {
      const d = discs.get(s)!;
      if (!s.chunks.every((k) => (shown.get(k) ?? 0) > 1 && inDisc(keyChunk(k), s, cover))) continue;
      // every chunk this stop is for is shown by another stop still kept
      const others = s.chunks.every((k) => stops.some((o) => o !== s && !drop.has(o) && inDisc(keyChunk(k), o, cover)));
      if (!others) continue;
      drop.add(s);
      for (const k of d) shown.set(k, (shown.get(k) ?? 1) - 1);
      // its chunks go to the nearest stop kept that shows them
      for (const k of s.chunks) {
        const c = keyChunk(k);
        const to = stops.filter((o) => o !== s && !drop.has(o) && inDisc(c, o, cover)).sort((a, b) => (a.cx - c.cx) ** 2 + (a.cz - c.cz) ** 2 - ((b.cx - c.cx) ** 2 + (b.cz - c.cz) ** 2))[0]!;
        to.chunks.push(k);
      }
    }
    stops = stops.filter((s) => !drop.has(s));
  }
  return orderStops(stops, from, cover, step);
}

/** The length of the way from `from` through `stops` in order (blocks, straight lines). */
export function wayBlocks(stops: readonly { x: number; z: number }[], from: { x: number; z: number }): number {
  let d = 0;
  let at = from;
  for (const s of stops) {
    d += Math.hypot(s.x - at.x, s.z - at.z);
    at = s;
  }
  return d;
}

/** A boustrophedon of the stops by rows of `j` (`along` 'x') or columns of `i`, from the corner nearest `from`. */
function sweep<T extends { i: number; j: number; x: number; z: number }>(stops: readonly T[], from: { x: number; z: number }, along: 'x' | 'z'): T[] {
  let best: T[] = [];
  let bestD = Infinity;
  for (const flipA of [false, true])
    for (const flipB of [false, true]) {
      const lane = (s: T): number => (along === 'x' ? s.j : s.i) * (flipA ? -1 : 1);
      const pos = (s: T): number => (along === 'x' ? s.i : s.j) * (flipB ? -1 : 1);
      const lanes = [...new Set(stops.map(lane))].sort((a, b) => a - b);
      const out: T[] = [];
      lanes.forEach((l, n) => {
        const row = stops.filter((s) => lane(s) === l).sort((a, b) => pos(a) - pos(b));
        out.push(...(n % 2 ? row.reverse() : row));
      });
      const d = wayBlocks(out, from);
      if (d < bestD) {
        bestD = d;
        best = out;
      }
    }
  return best;
}

/** A spiral: the lattice's rings from the outside in, each ring clockwise from its stop nearest the end of the last. */
function spiral<T extends { i: number; j: number; x: number; z: number }>(stops: readonly T[], from: { x: number; z: number }): T[] {
  let i0 = Infinity;
  let i1 = -Infinity;
  let j0 = Infinity;
  let j1 = -Infinity;
  for (const s of stops) {
    i0 = Math.min(i0, s.i);
    i1 = Math.max(i1, s.i);
    j0 = Math.min(j0, s.j);
    j1 = Math.max(j1, s.j);
  }
  const ring = (s: T): number => Math.min(s.i - i0, i1 - s.i, s.j - j0, j1 - s.j);
  const rings = new Map<number, T[]>();
  for (const s of stops) {
    const r = ring(s);
    rings.set(r, [...(rings.get(r) ?? []), s]);
  }
  const out: T[] = [];
  let at = from;
  for (const r of [...rings.keys()].sort((a, b) => a - b)) {
    // clockwise round the ring's middle
    const ci = (i0 + i1) / 2;
    const cj = (j0 + j1) / 2;
    const round = rings.get(r)!.sort((a, b) => Math.atan2(a.j - cj, a.i - ci) - Math.atan2(b.j - cj, b.i - ci));
    let k = 0;
    let kd = Infinity;
    round.forEach((s, n) => {
      const d = Math.hypot(s.x - at.x, s.z - at.z);
      if (d < kd) {
        kd = d;
        k = n;
      }
    });
    const seq = [...round.slice(k), ...round.slice(0, k)];
    out.push(...seq);
    at = seq[seq.length - 1] ?? at;
  }
  return out;
}

/** The nearest stop first, then 2-opt while it shortens the way (at most `budget` swaps tried). */
function nearest<T extends { x: number; z: number }>(stops: readonly T[], from: { x: number; z: number }, budget = 400_000): T[] {
  const left = [...stops];
  const out: T[] = [];
  let at = from;
  while (left.length) {
    let k = 0;
    let kd = Infinity;
    left.forEach((s, n) => {
      const d = Math.hypot(s.x - at.x, s.z - at.z);
      if (d < kd) {
        kd = d;
        k = n;
      }
    });
    const next = left.splice(k, 1)[0]!;
    out.push(next);
    at = next;
  }
  // 2-opt on the open way that starts at `from`
  const p = (n: number): { x: number; z: number } => (n < 0 ? from : out[n]!);
  const dist = (a: { x: number; z: number }, b: { x: number; z: number }): number => Math.hypot(a.x - b.x, a.z - b.z);
  let tries = 0;
  for (let better = true; better && tries < budget; ) {
    better = false;
    for (let a = 0; a < out.length - 1 && tries < budget; a++)
      for (let b = a + 1; b < out.length && tries < budget; b++) {
        tries++;
        const before = dist(p(a - 1), p(a)) + (b + 1 < out.length ? dist(p(b), p(b + 1)) : 0);
        const after = dist(p(a - 1), p(b)) + (b + 1 < out.length ? dist(p(a), p(b + 1)) : 0);
        if (after < before - 1e-6) {
          out.splice(a, b - a + 1, ...out.slice(a, b + 1).reverse());
          better = true;
        }
      }
  }
  return out;
}

function orderStops(stops: readonly (Stop & { i: number; j: number })[], from: { x: number; z: number }, cover: number, step: number): StopPlan {
  const tries: { order: ScanOrder; stops: (Stop & { i: number; j: number })[] }[] = [
    { order: 'rows', stops: sweep(stops, from, 'x') },
    { order: 'columns', stops: sweep(stops, from, 'z') },
    { order: 'spiral', stops: spiral(stops, from) },
    { order: 'nearest', stops: nearest(stops, from) },
  ];
  let best = tries[0]!;
  let bestD = wayBlocks(best.stops, from);
  for (const t of tries.slice(1)) {
    const d = wayBlocks(t.stops, from);
    if (d < bestD - 1e-6) {
      best = t;
      bestD = d;
    }
  }
  return { stops: best.stops.map(({ i: _i, j: _j, ...s }) => s), order: best.order, blocks: bestD, cover, step };
}

/**
 * The seconds a scan by `method` of `plan` takes, roughly (the start reply's estimate); `tpStopS`: a teleport stop's
 * seconds as a scan on this server measured them (else TP_STOP_S).
 */
export function planSeconds(plan: Pick<StopPlan, 'stops' | 'blocks'>, method: ScanMethod, from: { x: number; z: number }, tpStopS = TP_STOP_S): number {
  const n = plan.stops.length;
  if (method === 'tp') return n * tpStopS + TP_FIXED_S;
  if (method === 'walk') return (plan.blocks * WALK_DETOUR) / WALK_BLOCKS_PER_S + n * WALK_STOP_S;
  // a flight a stop, and the one back to the start
  const back = n ? Math.hypot(plan.stops[n - 1]!.x - from.x, plan.stops[n - 1]!.z - from.z) : 0;
  return (plan.blocks + back) / FLY_BLOCKS_PER_S + (n + (back > 0 ? 1 : 0)) * FLY_STOP_S;
}

/** The legs a fly scan flies (blocks each): from the start through the stops and back. */
export function flyLegs(plan: Pick<StopPlan, 'stops'>, from: { x: number; z: number }): number[] {
  const out: number[] = [];
  let at = from;
  for (const s of plan.stops) {
    out.push(Math.hypot(s.x - at.x, s.z - at.z));
    at = s;
  }
  if (plan.stops.length) out.push(Math.hypot(at.x - from.x, at.z - from.z));
  return out;
}

/** `45 s`, `3 min 5 s`, `1 h 2 min`. */
export function timeWords(s: number): string {
  const t = Math.max(0, Math.round(s));
  if (t < 60) return `${t} s`;
  if (t < 3600) return `${Math.floor(t / 60)} min${t % 60 ? ` ${t % 60} s` : ''}`;
  return `${Math.floor(t / 3600)} h ${Math.floor((t % 3600) / 60)} min`;
}

// ---- the words ---------------------------------------------------------------------------------------------------

/** `fresh`: every chunk of the area is visited again, whatever the cache holds (a map drawn anew, not age-faded). */
export type ScanAsk = { op: 'status' } | { op: 'stop' } | { op: 'scan'; area: ScanArea; method: ScanMethod | undefined; fresh?: true } | { error: string };

export const SCAN_USAGE = `usage: !scan <radius ${MIN_RADIUS}..${MAX_RADIUS}> [x z | home] [tp|fly|walk] [fresh] | !scan x1 z1 x2 z2 [tp|fly|walk] [fresh] | status | stop`;

const isInt = (s: string | undefined): boolean => s !== undefined && /^-?\d+$/.test(s);

/**
 * `!scan` words: `status`, `stop`, `<radius> [x z | home] [method] [fresh]`, `x1 z1 x2 z2 [method] [fresh]` (the last
 * two in either order). `here`: where the bot stands (a disc's centre without one), `home`: the home point, if any.
 */
export function parseScanArgs(args: readonly string[], here: { x: number; z: number } | undefined, home: { x: number; z: number } | undefined): ScanAsk {
  const w = args.map((a) => a.toLowerCase());
  if (w.length === 1 && (w[0] === 'status' || w[0] === 'stop')) return { op: w[0] };
  let method: ScanMethod | undefined;
  let fresh = false;
  for (let k = 0; k < 2; k++) {
    const last = w[w.length - 1];
    if (!method && last && (SCAN_METHODS as readonly string[]).includes(last)) method = last as ScanMethod;
    else if (!fresh && last === 'fresh') fresh = true;
    else break;
    w.pop();
  }
  const ask = (area: ScanArea): ScanAsk => ({ op: 'scan', area, method, ...(fresh ? { fresh: true as const } : {}) });
  if (w.length === 4 && w.every(isInt)) {
    const [a, b, c, d] = w.map(Number) as [number, number, number, number];
    const area: ScanArea = { kind: 'box', x1: Math.min(a, c), z1: Math.min(b, d), x2: Math.max(a, c), z2: Math.max(b, d) };
    if (area.x2 - area.x1 + 1 > MAX_SIDE || area.z2 - area.z1 + 1 > MAX_SIDE) return { error: `scan: the box is ${area.x2 - area.x1 + 1} x ${area.z2 - area.z1 + 1}: a side is at most ${MAX_SIDE}; scan it in parts` };
    return ask(area);
  }
  if ((w.length === 1 || w.length === 2 || w.length === 3) && isInt(w[0])) {
    const r = Number(w[0]);
    if (r < MIN_RADIUS || r > MAX_RADIUS) return { error: `scan: the radius is ${MIN_RADIUS} to ${MAX_RADIUS} blocks; for more, scan boxes in parts (!scan x1 z1 x2 z2)` };
    let c: { x: number; z: number } | undefined;
    if (w.length === 1) c = here;
    else if (w.length === 2 && w[1] === 'home') {
      if (!home) return { error: 'scan: I have no home point (!home set first, or give x z)' };
      c = home;
    } else if (w.length === 3 && isInt(w[1]) && isInt(w[2])) c = { x: Number(w[1]) + 0.5, z: Number(w[2]) + 0.5 };
    else return { error: SCAN_USAGE };
    if (!c) return { error: 'scan: not ready yet (I do not know where I am): try again in a moment' };
    return ask({ kind: 'disc', x: c.x, z: c.z, r });
  }
  return { error: SCAN_USAGE };
}

// ---- the way --------------------------------------------------------------------------------------------------

/** What the choice knows of the flight kit for a fly scan (undefined: no elytra at all). */
export interface FlyFacts {
  /** Why no flight at all (no elytra, worn, no rockets), else undefined. */
  refuse?: string | undefined;
  /** Whether the elytra covers legs of these lengths one after the other, and why not. */
  covers(legs: readonly number[]): { ok: boolean; why?: string };
}

export interface ChoiceFacts {
  /** The op check's answer: `op`, `not_op` (with its words) or `unknown`. */
  op: { state: 'op' | 'not_op' | 'unknown'; why?: string };
  fly: FlyFacts;
  /** The unseen chunks and the plan of each way (made on demand). */
  unseen: number;
  plan(method: ScanMethod): StopPlan;
  from: { x: number; z: number };
  /** A teleport stop's seconds as the last teleport scan on this server measured them (else TP_STOP_S). */
  tpStopS?: number | undefined;
}

export type Choice = { method: ScanMethod; plan: StopPlan; seconds: number } | { refuse: string };

/**
 * The way a scan goes: the one asked for when it can (else why not), else teleport when op'd, else a flight when the
 * kit covers every leg, else a walk; an area over a way's cap is no choice for it.
 */
export function chooseMethod(asked: ScanMethod | undefined, f: ChoiceFacts): Choice {
  const whyNot = (m: ScanMethod): string | undefined => {
    if (f.unseen > MAX_CHUNKS[m]) return `${f.unseen} chunks to see, more than a ${m === 'tp' ? 'teleport' : m} scan takes (${MAX_CHUNKS[m]})`;
    if (m === 'tp') {
      if (f.op.state === 'op') return undefined;
      return f.op.state === 'unknown' ? "I could not tell whether I am op'd (a teleport needs it)" : `a teleport needs me op'd and cheats on${f.op.why ? ` (${f.op.why})` : ''}`;
    }
    if (m === 'fly') {
      if (f.fly.refuse) return f.fly.refuse;
      const c = f.fly.covers(flyLegs(f.plan('fly'), f.from));
      return c.ok ? undefined : (c.why ?? 'the elytra does not cover it');
    }
    return undefined;
  };
  const take = (m: ScanMethod): Choice => {
    const plan = f.plan(m);
    return { method: m, plan, seconds: planSeconds(plan, m, f.from, f.tpStopS) };
  };
  if (asked) {
    const why = whyNot(asked);
    return why ? { refuse: `scan: cannot ${asked === 'tp' ? 'teleport' : asked}: ${why}` } : take(asked);
  }
  const whys: string[] = [];
  for (const m of SCAN_METHODS) {
    const why = whyNot(m);
    if (!why) return take(m);
    whys.push(`${m === 'tp' ? 'teleport' : m}: ${why}`);
  }
  return { refuse: `scan: no way to scan it (${whys.join('; ')}): scan a smaller area` };
}

// ---- the game's side of a teleport scan ----------------------------------------------------------------------

/** The game modes a scan puts back, as `/gamemode` words. */
export type ModeWord = 'survival' | 'creative' | 'adventure';

/** The server's game mode (a name or its number, as World.self.gameMode holds it) is a spectator's. */
export function isSpectator(mode: string | number | undefined): boolean {
  const m = String(mode ?? '').toLowerCase();
  return m === 'spectator' || m === '6' || m.endsWith('_spectator');
}

/** The `/gamemode` word for the mode the bot had (a spectator or an unknown mode: survival, the safe one). */
export function modeWord(mode: string | number | undefined): ModeWord {
  const m = String(mode ?? '').toLowerCase();
  if (m === 'creative' || m === '1') return 'creative';
  if (m === 'adventure' || m === '2') return 'adventure';
  return 'survival';
}

const NUM = String.raw`-?\d+(?:\.\d+)?`;
const SCAN_SENDABLE = new RegExp(`^/(?:tp @s ${NUM} ${NUM} ${NUM}|gamemode (?:spectator|survival|creative|adventure) @s|effect @s slow_falling (?:0|\\d+ 0 true))$`);

/**
 * The only commands a scan sends: the bot's own teleport, its own game mode and its own Slow Falling (`@s`: no other
 * player is ever moved or changed). A unit test holds it.
 */
export function scanSendable(cmd: string): boolean {
  return SCAN_SENDABLE.test(cmd);
}

const num = (v: number): string => (Number.isInteger(v) ? String(v) : v.toFixed(3).replace(/0+$/, '').replace(/\.$/, ''));

export const tpCommand = (p: Vec3): string => `/tp @s ${num(p.x)} ${num(p.y)} ${num(p.z)}`;
export const gamemodeCommand = (m: ModeWord | 'spectator'): string => `/gamemode ${m} @s`;

/** The height a teleport stop puts the bot at: over the land and under the build limit (a spectator is not hurt there). */
export const STOP_Y = 200;

/** What a teleport scan keeps on disk while the bot is a spectator (state.ts): enough to put it back. */
export interface ScanSave {
  v: 1;
  /** Where the bot stood when it went spectator (its feet). */
  start: Vec3;
  /** Its game mode then, as `/gamemode` words. */
  mode: ModeWord;
  /** When it went spectator (ms). */
  at: number;
  /** The scan's words, for the log. */
  what: string;
}

/** The commands that put the bot back: to its start first, then its game mode, then Slow Falling off. */
export function restoreCommands(s: Pick<ScanSave, 'start' | 'mode'>): string[] {
  return [tpCommand(s.start), gamemodeCommand(s.mode)];
}
