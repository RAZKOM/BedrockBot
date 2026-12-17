// Track LT1 (docs/light.md, decision 0174): the light model. The client gets no light levels from the server, so the
// bot works them out from the blocks it knows: block light by a flood fill from every light source, and sky light down
// each column and sideways. Everything here is pure.
//
//   sources    a block's own light (`emitOf`): minecraft-data's emitLight by name (every source measured on BDS gave
//              its value: a torch 14, a lantern 15, a soul torch 10, ...), with the states that switch it (a campfire
//              put out, a candle unlit, a sea pickle out of water, a copper bulb off)
//   passing    light goes from a cell to its six neighbours; a step loses the entered block's filter (`dimOf`), at
//              least 1: air, glass, leaves and water 1, ice and a hopper 3 (measured: Bedrock takes the larger, not
//              1 plus the filter); a block that stops it (`stopsLight`: a full cube that is not see-through) takes none
//   sky        15 under the open sky and straight down through air and glass for nothing; once less than 15 (under
//              leaves, water, beside a roof) it spreads as block light does. It is the day's level: the night takes
//              11 off (the server's getSkyLightLevel: 4 at midnight in the open), the spawn rule reads the time
//   the grid   a box and its margin (MARGIN: a source up to 14 blocks out still lights the box); a cell the world
//              model does not hold stops light and gives none
import { blockData } from '../../data/blockData.ts';
import type { Box as ShapeBox, Vec3 } from '../../world/types.ts';

/** The most light a block gives (glowstone, a lantern, ...). */
export const MAX_LIGHT = 15;
/** How far outside an area a source can light it: its light runs out after 14 steps. */
export const MARGIN = 14;

/** What the model needs of a block. */
export interface LightBlock {
  name: string;
  states: Readonly<Record<string, unknown>>;
  boxes: readonly ShapeBox[];
}

export type BlockAt = (p: Vec3) => LightBlock | undefined;

interface MdBlock {
  name: string;
  emitLight?: number;
  filterLight?: number;
  transparent?: boolean;
}

let byName: Readonly<Record<string, MdBlock | undefined>> | undefined;
function md(name: string): MdBlock | undefined {
  byName ??= blockData<{ blocksByName: Record<string, MdBlock | undefined> }>().blocksByName;
  return byName[name];
}

const bare = (n: string): string => (n.startsWith('minecraft:') ? n.slice(10) : n);

/** The light a block gives at its own cell (0 for most). */
export function emitOf(b: Pick<LightBlock, 'name' | 'states'>): number {
  const n = bare(b.name);
  const st = b.states;
  // states that switch the light off or change it
  if ((n === 'campfire' || n === 'soul_campfire') && (st.extinguished === true || st.extinguished === 1)) return 0;
  if (/(^|_)candle$/.test(n)) return st.lit === true || st.lit === 1 ? 3 * (Number(st.candles ?? 0) + 1) : 0;
  if (n === 'sea_pickle') return st.dead_bit === true || st.dead_bit === 1 ? 0 : 3 * (Number(st.cluster_count ?? 0) + 1);
  if (n.endsWith("copper_bulb")) return st.lit === true || st.lit === 1 ? 15 : 0;
  if (n === 'respawn_anchor') return [0, 3, 7, 11, 15][Number(st.respawn_anchor_charge ?? 0)] ?? 0;
  if (n === 'light_block') return Number(st.block_light_level ?? 15);
  return md(n)?.emitLight ?? 0;
}

/** Full cubes that stop light (no see-through block among them): minecraft-data's filterLight 15. */
export function stopsLight(b: Pick<LightBlock, 'name'>): boolean {
  const n = bare(b.name);
  if (n === 'air' || n === 'cave_air' || n === 'void_air') return false;
  const x = md(n);
  if (!x) return false; // an unknown block: let light through (a light model that errs lights more)
  return (x.filterLight ?? 0) >= MAX_LIGHT;
}

/** The light a step into the block loses (at least 1 is lost anyway: 0 for air, glass, slabs; 1 for leaves and water; 3 for ice; MAX_LIGHT when it stops it). */
export function dimOf(b: Pick<LightBlock, 'name'>): number {
  const n = bare(b.name);
  if (n === 'air' || n === 'cave_air') return 0;
  const x = md(n);
  if (!x) return 0;
  return Math.min(MAX_LIGHT, x.filterLight ?? 0);
}

/** A box of cells and the light of each: block light and sky light. */
export class LightGrid {
  readonly min: Vec3;
  readonly sx: number;
  readonly sy: number;
  readonly sz: number;
  /** Per cell: the block light. */
  readonly block: Uint8Array;
  /** Per cell: the sky light (the level the server keeps, the time of day left out). */
  readonly sky: Uint8Array;
  /** Per cell: what a step into it loses, at least 1 (dimOf; MAX_LIGHT: it stops light; also a cell the world model lacks). */
  readonly dim: Uint8Array;
  /** Per cell: 1 when the world model holds it. */
  readonly known: Uint8Array;

  constructor(min: Vec3, max: Vec3) {
    this.min = { ...min };
    this.sx = max.x - min.x + 1;
    this.sy = max.y - min.y + 1;
    this.sz = max.z - min.z + 1;
    const n = this.sx * this.sy * this.sz;
    this.block = new Uint8Array(n);
    this.sky = new Uint8Array(n);
    this.dim = new Uint8Array(n);
    this.known = new Uint8Array(n);
  }

  get max(): Vec3 {
    return { x: this.min.x + this.sx - 1, y: this.min.y + this.sy - 1, z: this.min.z + this.sz - 1 };
  }

  inside(p: Vec3): boolean {
    return p.x >= this.min.x && p.y >= this.min.y && p.z >= this.min.z && p.x < this.min.x + this.sx && p.y < this.min.y + this.sy && p.z < this.min.z + this.sz;
  }

  index(p: Vec3): number {
    return ((p.y - this.min.y) * this.sz + (p.z - this.min.z)) * this.sx + (p.x - this.min.x);
  }

  cellOf(i: number): Vec3 {
    const x = i % this.sx;
    const r = (i - x) / this.sx;
    const z = r % this.sz;
    const y = (r - z) / this.sz;
    return { x: this.min.x + x, y: this.min.y + y, z: this.min.z + z };
  }

  blockAt(p: Vec3): number {
    return this.inside(p) ? this.block[this.index(p)]! : 0;
  }

  skyAt(p: Vec3): number {
    return this.inside(p) ? this.sky[this.index(p)]! : 0;
  }
}

/**
 * Spread light from the seeded cells (`level` already holds each seed's light) over the grid: a step loses the cell's
 * dimming, at least 1 (measured on BDS: ice and a hopper take 3 off, leaves and water 1, as air); a cell that stops
 * light takes none (a seed in one, a glowstone, still gives it to its neighbours). Levels are handled from the highest
 * down, so each cell gets its highest light once. `touched` gets every cell that was dark and is lit now (the caller
 * can reset them). The planner runs it once a torch place (thousands), so it is written for speed.
 */
export function spread(g: LightGrid, level: Uint8Array, seeds: readonly number[], touched?: number[]): void {
  const buckets: number[][] = [];
  for (let l = 0; l <= MAX_LIGHT; l++) buckets.push([]);
  for (const i of seeds) if (level[i]! > 0) buckets[level[i]!]!.push(i);
  const { sx, sy, sz, dim } = g;
  const layer = sx * sz;
  const step = (j: number, l: number): void => {
    const d = dim[j]!;
    if (d >= MAX_LIGHT) return;
    const nl = l - (d > 1 ? d : 1);
    if (nl > level[j]!) {
      if (touched && level[j] === 0) touched.push(j);
      level[j] = nl;
      if (nl >= 2) buckets[nl]!.push(j);
    }
  };
  for (let l = MAX_LIGHT; l >= 2; l--) {
    const b = buckets[l]!;
    // (a step only gives lower levels: this bucket does not grow while it is read)
    for (const i of b) {
      if (level[i] !== l) continue;
      const x = i % sx;
      const yz = (i - x) / sx;
      const z = yz % sz;
      const y = (yz - z) / sz;
      if (x > 0) step(i - 1, l);
      if (x < sx - 1) step(i + 1, l);
      if (z > 0) step(i - sx, l);
      if (z < sz - 1) step(i + sx, l);
      if (y > 0) step(i - layer, l);
      if (y < sy - 1) step(i + layer, l);
    }
    b.length = 0;
  }
}

export interface LightOptions {
  /** The highest y of a column that may hold a block (World chunks' topY); without it the grid's top is the sky. */
  columnTop?: (x: number, z: number) => number | undefined;
  /** Extra sources not in the world yet (planned torches): their cell and light. */
  extra?: readonly { p: Vec3; light: number }[];
}

/**
 * The light of every cell of `box` grown by `margin` (MARGIN: every source that can reach the box is in it), from the
 * blocks `blockAt` gives. A cell it does not give stops light.
 */
export function computeLight(blockAt: BlockAt, box: { min: Vec3; max: Vec3 }, opts: LightOptions = {}, margin = MARGIN): LightGrid {
  const min = { x: box.min.x - margin, y: Math.max(-64, box.min.y - margin), z: box.min.z - margin };
  const max = { x: box.max.x + margin, y: Math.min(319, box.max.y + margin), z: box.max.z + margin };
  const g = new LightGrid(min, max);
  const seeds: number[] = [];
  const extra = new Map<number, number>();
  for (const e of opts.extra ?? []) if (g.inside(e.p)) extra.set(g.index(e.p), e.light);
  let i = 0;
  for (let y = min.y; y <= max.y; y++)
    for (let z = min.z; z <= max.z; z++)
      for (let x = min.x; x <= max.x; x++, i++) {
        const b = blockAt({ x, y, z });
        const ex = extra.get(i);
        if (!b) {
          g.dim[i] = MAX_LIGHT;
          if (ex) {
            g.block[i] = ex;
            seeds.push(i);
          }
          continue;
        }
        g.known[i] = 1;
        g.dim[i] = stopsLight(b) ? MAX_LIGHT : dimOf(b);
        const e = Math.max(emitOf(b), ex ?? 0);
        if (e > 0) {
          g.block[i] = e;
          seeds.push(i);
        }
      }
  spread(g, g.block, seeds);
  skyLight(g, blockAt, opts.columnTop);
  return g;
}

/**
 * Sky light: each column from the sky down (above the grid, the blocks between its top and the column's top are
 * read: a roof over the box), 15 until a block dims or stops it; then spread sideways and down as block light does.
 */
export function skyLight(g: LightGrid, blockAt: BlockAt, columnTop?: (x: number, z: number) => number | undefined): void {
  const layer = g.sx * g.sz;
  const seeds: number[] = [];
  for (let z = 0; z < g.sz; z++)
    for (let x = 0; x < g.sx; x++) {
      const wx = g.min.x + x;
      const wz = g.min.z + z;
      let s = MAX_LIGHT;
      // above the grid: what stands over the column
      const top = columnTop?.(wx, wz);
      const gridTop = g.min.y + g.sy - 1;
      if (top === undefined && columnTop) s = 0; // a column not loaded: no sky known
      else if (top !== undefined)
        for (let y = Math.min(319, top); y > gridTop && s > 0; y--) {
          const b = blockAt({ x: wx, y, z: wz });
          if (!b) continue;
          // (full sky light goes down for nothing through air; once less, every step loses at least 1)
          s = stopsLight(b) ? 0 : Math.max(0, s - (s < MAX_LIGHT ? Math.max(1, dimOf(b)) : dimOf(b)));
        }
      for (let y = g.sy - 1; y >= 0 && s > 0; y--) {
        const i = y * layer + z * g.sx + x;
        const dim = g.dim[i]!;
        if (dim >= MAX_LIGHT) break;
        s = Math.max(0, s - dim);
        g.sky[i] = s;
        if (s > 0) seeds.push(i);
        // (measured on BDS: only full sky light goes straight down for nothing; under leaves it loses 1 a step)
        if (s < MAX_LIGHT) break;
      }
    }
  spread(g, g.sky, seeds);
}
