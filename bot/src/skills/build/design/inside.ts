// decision 0170 addendum 5: a design's insides once it stands (docs/dev/design.md "The checks"), two of check.ts's
// checks, run on the world as the design leaves it (its blocks and site work over the site read, its dug cells air):
//
//   lit     no dark floor inside: a cell a mob could stand in (air two high over a full, opaque block) that has a roof
//           over it and no cell open to the sky within 2 steps through the air, in the structure's box, gets light from
//           a torch, a lantern or another light of the design (the light falls by 1 a cell through what it passes, as
//           the game's block light; 0 is dark, and in the dark a hostile mob spawns)
//   doors   the owner walks from where they stood to a door of the structure (or a fence gate): steps of one up, drops
//           of three at most, ladders, two cells of head room; checked when the structure has a door
//
// The world after the build is one typed grid over the design's box (and round the owner's feet), the site read
// beyond it: a castle of 95 000 blocks (82 000 of site work) is lit-checked in 0.5 s, its whole check in 1.4 s.
//
// When the dark floors are all that is wrong with an answer drawn as a program, the bot stands torches on them itself
// (designer.ts, `torchSpots` here) before it asks the model for a repair round.
import type { BuildBlock, Cell } from '../types.ts';
import { blockId } from '../types.ts';
import type { SiteCell } from './site.ts';

/** The light a block gives (the game's values), by name. */
const LIGHTS: readonly [RegExp, number][] = [
  [/^(soul_torch|soul_lantern|soul_campfire)$/, 10],
  [/^(torch|end_rod|.*_torch)$/, 14],
  [/^(lantern|glowstone|sea_lantern|campfire|jack_o_lantern|lit_pumpkin|shroomlight|beacon|.*froglight|conduit|lava|redstone_lamp_lit|lit_redstone_lamp)$/, 15],
];

/** Light given by a block (0: none). */
export function lightOf(name: string): number {
  const id = blockId(name);
  for (const [re, v] of LIGHTS) if (re.test(id)) return v;
  return 0;
}

/** Blocks light passes through, and a mob does not spawn on (as the game treats them). */
const SEE_THROUGH_RE =
  /(slab|stairs|glass|pane|fence|_wall$|door|trapdoor|ladder|torch|lantern|carpet|bars|leaves|button|lever|sign|rail|flower|chain|campfire|bed$|chest|pot$|scaffolding|vine|snow_layer|cake|anvil|bell|hopper|cauldron|brewing_stand|enchanting_table|lectern|grindstone|stonecutter|composter|end_rod|candle|banner|_head$|skull|azalea|short_grass|tall_grass|^grass$|fern|bush|sapling|mushroom$|dripleaf|lily|kelp|seagrass|coral|ice$|barrier|^air$|cobweb|pressure_plate|tripwire|daylight_detector|piston_arm|frame|pointed_dripstone|amethyst_cluster|bud$|honey_block|slime|chorus|beacon|conduit|sculk_sensor|sculk_shrieker|calibrated|heavy_core|vault|trial_spawner|spawner)/;

/** A full, opaque block (it stops light, a mob may stand on it). */
export function opaqueName(name: string): boolean {
  return !SEE_THROUGH_RE.test(blockId(name));
}

/** The world as the design leaves it, around the design (world cells). */
export interface AfterWorld {
  /** The cell after the build: a block's name, or air (`free`); undefined outside the site read. */
  at(x: number, y: number, z: number): { name: string; free: boolean; liquid: boolean } | undefined;
  /** The box the design fills (its blocks and dug cells). */
  min: Cell;
  max: Cell;
}

/** A grid over the design's box (with `pad` round it) of its blocks and dug cells, the site read elsewhere. */
export function afterWorld(o: { places: readonly BuildBlock[]; dug: Iterable<Cell>; read: (c: Cell) => SiteCell | undefined; pad?: number; also?: readonly Cell[] }): AfterWorld {
  const pad = o.pad ?? 2;
  const dug = [...o.dug];
  const lo = { x: Infinity, y: Infinity, z: Infinity };
  const hi = { x: -Infinity, y: -Infinity, z: -Infinity };
  const grow = (c: Cell): void => {
    lo.x = Math.min(lo.x, c.x);
    lo.y = Math.min(lo.y, c.y);
    lo.z = Math.min(lo.z, c.z);
    hi.x = Math.max(hi.x, c.x);
    hi.y = Math.max(hi.y, c.y);
    hi.z = Math.max(hi.z, c.z);
  };
  for (const b of o.places) grow(b.pos);
  for (const c of dug) grow(c);
  const min = { ...lo };
  const max = { ...hi };
  for (const c of o.also ?? []) grow(c);
  if (!Number.isFinite(lo.x)) {
    return { at: (x, y, z) => cellOf(o.read({ x, y, z })), min: { x: 0, y: 0, z: 0 }, max: { x: -1, y: -1, z: -1 } };
  }
  const x0 = lo.x - pad;
  const y0 = lo.y - pad;
  const z0 = lo.z - pad;
  const X = hi.x - lo.x + 1 + 2 * pad;
  const Y = hi.y - lo.y + 1 + 2 * pad;
  const Z = hi.z - lo.z + 1 + 2 * pad;
  // 0: the world's cell; 1: dug (air); k + 2: the design's block of name k
  const grid = new Int32Array(X * Y * Z);
  const names: string[] = [];
  const nameAt = new Map<string, number>();
  const idx = (x: number, y: number, z: number): number => {
    const ix = x - x0;
    const iy = y - y0;
    const iz = z - z0;
    return ix < 0 || iy < 0 || iz < 0 || ix >= X || iy >= Y || iz >= Z ? -1 : (iy * Z + iz) * X + ix;
  };
  for (const c of dug) grid[idx(c.x, c.y, c.z)] = 1;
  for (const b of o.places) {
    const id = blockId(b.name);
    let k = nameAt.get(id);
    if (k === undefined) {
      k = names.length;
      names.push(id);
      nameAt.set(id, k);
    }
    grid[idx(b.pos.x, b.pos.y, b.pos.z)] = k + 2;
  }
  const AIR = { name: 'air', free: true, liquid: false };
  const own = names.map((name) => ({ name, free: false, liquid: false }));
  return {
    at(x, y, z) {
      const i = idx(x, y, z);
      const g = i < 0 ? 0 : grid[i]!;
      if (g === 1) return AIR;
      if (g >= 2) return own[g - 2];
      return cellOf(o.read({ x, y, z }));
    },
    min,
    max,
  };
}

const cellOf = (c: SiteCell | undefined): { name: string; free: boolean; liquid: boolean } | undefined => (c ? { name: c.free ? 'air' : c.name, free: c.free, liquid: !!c.liquid } : undefined);

/** Whether a cell stops light (outside the site read: it does). */
const stops = (c: { name: string; free: boolean; liquid: boolean } | undefined): boolean => !c || (!c.free && !c.liquid && opaqueName(c.name));

/**
 * The dark floor cells inside (decision 0170 addendum 5 "lit"): world cells where a mob could spawn with no light,
 * under a roof (a block that stops light over it, and no cell open to the sky within 2 steps of it through the air),
 * in the structure's box or its own dug space (`own`: its blocks and clear cells; a stairway or a cut of the site
 * work is a way, not an inside). `lights`: the design's blocks (its lights are the sources); `high`: the site's top.
 */
export function darkInside(w: AfterWorld, lights: readonly BuildBlock[], own: readonly Cell[], high: number): Cell[] {
  if (!own.length) return [];
  const min = { x: Infinity, y: Infinity, z: Infinity };
  const max = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (const c of own) {
    min.x = Math.min(min.x, c.x);
    min.y = Math.min(min.y, c.y);
    min.z = Math.min(min.z, c.z);
    max.x = Math.max(max.x, c.x);
    max.y = Math.max(max.y, c.y);
    max.z = Math.max(max.z, c.z);
  }
  // the frame: the design's box, 14 round it for the light
  const R = 14;
  const x0 = min.x - R;
  const y0 = min.y - R;
  const z0 = min.z - R;
  const X = max.x - min.x + 1 + 2 * R;
  const Y = max.y - min.y + 1 + 2 * R;
  const Z = max.z - min.z + 1 + 2 * R;
  const N = X * Y * Z;
  // per cell: 0 not read yet, 1 passes light, 2 stops it
  const kind = new Uint8Array(N);
  const idx = (x: number, y: number, z: number): number => ((y - y0) * Z + (z - z0)) * X + (x - x0);
  const inFrame = (x: number, y: number, z: number): boolean => x >= x0 && y >= y0 && z >= z0 && x < x0 + X && y < y0 + Y && z < z0 + Z;
  const stopsAt = (x: number, y: number, z: number): boolean => {
    if (!inFrame(x, y, z)) return stops(w.at(x, y, z));
    const i = idx(x, y, z);
    if (kind[i] === 0) kind[i] = stops(w.at(x, y, z)) ? 2 : 1;
    return kind[i] === 2;
  };
  // the light: each source's level, falling by 1 a cell (one pass per level, highest first)
  const light = new Uint8Array(N);
  const levels: number[][] = Array.from({ length: 16 }, () => []);
  for (const b of lights) {
    const v = lightOf(b.name);
    if (!v || !inFrame(b.pos.x, b.pos.y, b.pos.z)) continue;
    const i = idx(b.pos.x, b.pos.y, b.pos.z);
    if (light[i]! < v) {
      light[i] = v;
      levels[v]!.push(i);
    }
  }
  const XZ = X * Z;
  for (let v = 15; v > 1; v--) {
    for (const i of levels[v]!) {
      if (light[i] !== v) continue;
      const ix = i % X;
      const iz = Math.floor(i / X) % Z;
      const iy = Math.floor(i / XZ);
      for (const [dx, dy, dz] of SIX) {
        const nx = ix + dx;
        const ny = iy + dy;
        const nz = iz + dz;
        if (nx < 0 || ny < 0 || nz < 0 || nx >= X || ny >= Y || nz >= Z) continue;
        const j = (ny * Z + nz) * X + nx;
        if (light[j]! >= v - 1) continue;
        if (stopsAt(nx + x0, ny + y0, nz + z0)) continue;
        light[j] = v - 1;
        levels[v - 1]!.push(j);
      }
    }
  }
  // the roofs: per column (frame x, z) the highest cell that stops light, up to the site's top
  const roof = new Int32Array(XZ).fill(-2_000_000);
  const roofOf = (x: number, z: number): number => {
    const c = (z - z0) * X + (x - x0);
    if (roof[c] === -2_000_000) {
      let r = -1_000_000;
      for (let y = Math.max(high, max.y + 1); y >= min.y - 1; y--) {
        if (stopsAt(x, y, z)) {
          r = y;
          break;
        }
      }
      roof[c] = r;
    }
    return roof[c]!;
  };
  const free = (x: number, y: number, z: number): boolean => {
    const c = w.at(x, y, z);
    return !!c && c.free;
  };
  // inside: a roof over the cell, and no cell open to the sky within 2 steps through the air (under the eaves, in a
  // doorway, a window's sill: outside)
  const skyOpen = (x: number, y: number, z: number): boolean => roofOf(x, z) <= y + 1;
  const roofed = (x: number, y: number, z: number): boolean => {
    if (skyOpen(x, y, z)) return false;
    let ring: Cell[] = [{ x, y, z }];
    const near = new Set([`${x},${y},${z}`]);
    for (let step = 0; step < 2; step++) {
      const next: Cell[] = [];
      for (const c of ring) {
        for (const [dx, dy, dz] of SIX) {
          const n = { x: c.x + dx, y: c.y + dy, z: c.z + dz };
          const k = `${n.x},${n.y},${n.z}`;
          if (near.has(k)) continue;
          near.add(k);
          if (!free(n.x, n.y, n.z)) continue;
          if (skyOpen(n.x, n.y, n.z)) return false;
          next.push(n);
        }
      }
      ring = next;
    }
    return true;
  };
  const spawnable = (x: number, y: number, z: number): boolean => {
    if (!free(x, y, z)) return false;
    const up = w.at(x, y + 1, z);
    if (!up || (!up.free && !(SEE_THROUGH_RE.test(up.name) && !/slab|stairs|fence|_wall$|pane|bars|door|chest/.test(up.name)))) return false;
    const under = w.at(x, y - 1, z);
    return !!under && !under.free && !under.liquid && opaqueName(under.name) && !/^(bedrock|magma|soul_sand|honey_block)$/.test(blockId(under.name));
  };
  const dark: Cell[] = [];
  const seen = new Set<number>();
  const test = (x: number, y: number, z: number): void => {
    if (!inFrame(x, y, z)) return;
    const i = idx(x, y, z);
    if (seen.has(i)) return;
    seen.add(i);
    if (light[i]! > 0 || !spawnable(x, y, z) || !roofed(x, y, z)) return;
    dark.push({ x, y, z });
  };
  for (let y = min.y; y <= max.y; y++) for (let z = min.z; z <= max.z; z++) for (let x = min.x; x <= max.x; x++) test(x, y, z);
  return dark;
}

/** Examples of cells far apart (each at least `apart` from the ones before), for a line. */
export function spread(cells: readonly Cell[], n: number, apart = 8): Cell[] {
  const out: Cell[] = [];
  for (const c of cells) {
    if (out.length >= n) break;
    if (out.every((o) => Math.abs(o.x - c.x) + Math.abs(o.y - c.y) + Math.abs(o.z - c.z) >= apart)) out.push(c);
  }
  for (const c of cells) {
    if (out.length >= n) break;
    if (!out.includes(c)) out.push(c);
  }
  return out;
}

const SIX: readonly (readonly [number, number, number])[] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

/** Torches stood in one pass at least this far apart along the floor (a torch lights 13 cells round it in the open). */
export const TORCH_APART = 10;

/**
 * Where the bot stands its own torches (decision 0170 addendum 5): dark floor cells (`darkInside`'s), each at least
 * `apart` cells along the floor (x and z, within a layer up or down) from the others picked, in the order given. A cell
 * left dark after them is picked in the next pass (designer.ts checks again).
 */
export function torchSpots(dark: readonly Cell[], apart = TORCH_APART): Cell[] {
  const out: Cell[] = [];
  for (const c of [...dark].sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x)) {
    if (out.some((p) => Math.abs(p.y - c.y) <= 1 && Math.abs(p.x - c.x) + Math.abs(p.z - c.z) < apart)) continue;
    out.push(c);
  }
  return out;
}

/** Blocks the owner walks through. */
const WALK_THROUGH_RE = /^(air|short_grass|tall_grass|fern|large_fern|.*_flower|poppy|dandelion|.*carpet|torch|soul_torch|.*lantern|ladder|.*button|lever|.*sign|.*rail|.*pressure_plate|snow_layer|.*door|.*fence_gate|fence_gate|vine|.*sapling|dead_bush|.*tulip|azure_bluet|allium|oxeye_daisy|cornflower|lily_of_the_valley|leaf_litter|seagrass)$/;
/** Blocks not stood on (too high to step up onto, or not a floor). */
const NO_FLOOR_RE = /fence|_wall$|pane|bars|trapdoor/;

/**
 * decision 0170 addendum 5 "doors": the structure's doors (and fence gates) and whether one is reached on foot from
 * `from` (the owner's feet). `inside`: the cells walked on (the site). undefined: the structure has no door.
 */
export function doorReach(w: AfterWorld, places: readonly BuildBlock[], from: Cell, inside: (c: Cell) => boolean, max = 400_000): { doors: Cell[]; reached: boolean; start: boolean } | undefined {
  const doors = places.filter((b) => {
    const id = blockId(b.name);
    return (id.endsWith('door') && !id.includes('trapdoor')) || id.endsWith('fence_gate');
  });
  if (!doors.length) return undefined;
  const name = (x: number, y: number, z: number): string | undefined => {
    const c = w.at(x, y, z);
    return c ? (c.free ? 'air' : c.liquid ? 'water' : blockId(c.name)) : undefined;
  };
  // a door's upper half is the door
  const uppers = new Set(doors.filter((b) => !b.name.endsWith('fence_gate')).map((b) => `${b.pos.x},${b.pos.y + 1},${b.pos.z}`));
  const pass = (x: number, y: number, z: number): boolean => {
    if (uppers.has(`${x},${y},${z}`)) return true;
    const n = name(x, y, z);
    return n !== undefined && WALK_THROUGH_RE.test(n);
  };
  const ladder = (x: number, y: number, z: number): boolean => name(x, y, z) === 'ladder';
  const floor = (x: number, y: number, z: number): boolean => {
    const n = name(x, y, z);
    return n !== undefined && !WALK_THROUGH_RE.test(n) && !NO_FLOOR_RE.test(n) && n !== 'water' && n !== 'lava';
  };
  const stand = (x: number, y: number, z: number): boolean => inside({ x, y, z }) && pass(x, y, z) && pass(x, y + 1, z) && (floor(x, y - 1, z) || ladder(x, y, z) || ladder(x, y - 1, z));
  let start: Cell | undefined;
  for (let dy = 0; dy <= 4 && !start; dy++) for (const y of [from.y + dy, from.y - dy]) if (!start && stand(from.x, y, from.z)) start = { x: from.x, y, z: from.z };
  if (!start) return { doors: doors.map((b) => b.pos), reached: false, start: false };
  const goal = new Set(doors.map((b) => `${b.pos.x},${b.pos.y},${b.pos.z}`));
  const key = (c: Cell): string => `${c.x},${c.y},${c.z}`;
  const seen = new Set([key(start)]);
  const queue: Cell[] = [start];
  for (let qi = 0; qi < queue.length && seen.size < max; qi++) {
    const c = queue[qi]!;
    if (goal.has(key(c))) return { doors: doors.map((b) => b.pos), reached: true, start: true };
    const next: Cell[] = [];
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const x = c.x + dx;
      const z = c.z + dz;
      if (pass(c.x, c.y + 2, c.z) && stand(x, c.y + 1, z)) next.push({ x, y: c.y + 1, z });
      for (let dy = 0; dy >= -3; dy--) {
        if (stand(x, c.y + dy, z)) {
          next.push({ x, y: c.y + dy, z });
          break;
        }
        if (!pass(x, c.y + dy, z) || !pass(x, c.y + dy + 1, z)) break;
      }
    }
    if (ladder(c.x, c.y, c.z) || ladder(c.x, c.y + 1, c.z)) {
      if (stand(c.x, c.y + 1, c.z)) next.push({ x: c.x, y: c.y + 1, z: c.z });
    }
    if (ladder(c.x, c.y - 1, c.z) && stand(c.x, c.y - 1, c.z)) next.push({ x: c.x, y: c.y - 1, z: c.z });
    for (const n of next) {
      const k = key(n);
      if (seen.has(k)) continue;
      seen.add(k);
      queue.push(n);
    }
  }
  return { doors: doors.map((b) => b.pos), reached: false, start: true };
}
