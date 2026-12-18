// Seal in (docs/dev/pve.md "The seal-in", decision 0079): a way to heal the bot chooses against mobs. Where the shell is
// its best move (a run that failed, the health critical, a run that cannot work: tasks/pve.ts shellFirst) and the
// `sealIn` setting on, the bot walls itself in where it stands: the four cells round its feet, the four round its head,
// the one over its head, each only when it is not solid already; then it eats and watches, opens one side again (the
// side away from the mobs) as soon as no hostile that can reach it is near and its health is enough to carry on, and
// takes the shell down (Track M13: the opening and the take-down are tasks/pve.ts's).
//
// The block: throwaway blocks first (cobblestone, cobbled deepslate, dirt, netherrack, then stone and its kinds), never a
// block that falls (sand, gravel, concrete powder), burns away from a creeper's fire as easily (wool, leaves), is worth
// keeping (ores, metal and gem blocks, logs) or does something when placed (TNT, a chest, a shulker box, a bed). Several
// kinds may be used for one shell. The order: the feet ring first (it stands on the ground; the head ring needs it under
// it), the side facing the nearest mob first in each ring, the cell over the head last.
import type { Logger } from '../../log.ts';
import type { ItemStack, Vec3 } from '../../world/types.ts';

/** Blocks the shell may use, best first. */
export const SEAL_BLOCKS: readonly string[] = [
  'cobblestone',
  'cobbled_deepslate',
  'dirt',
  'netherrack',
  'stone',
  'andesite',
  'diorite',
  'granite',
  'tuff',
  'deepslate',
  'blackstone',
  'end_stone',
  'sandstone',
  'red_sandstone',
  'mud_bricks',
  'stone_bricks',
  'bricks',
  'oak_planks',
  'spruce_planks',
  'birch_planks',
  'jungle_planks',
  'acacia_planks',
  'dark_oak_planks',
  'mangrove_planks',
  'cherry_planks',
  'bamboo_planks',
  'crimson_planks',
  'warped_planks',
];

/**
 * Track RF33 (docs/dev/pve.md "The seal-in"): the block now in a cell a shell placed is still the one it put there: the
 * same name, or placed dirt that grass grew over; `was` not known (a record from before): any shell block. A shell's
 * opening and take-down dig a cell only while this holds (with the shell's dimension the body's): RC33's opening dug the
 * owner's barrel after a teleport home.
 */
export function ownShellBlock(was: string | undefined, now: string | undefined): boolean {
  if (now === undefined) return false;
  const n = now.replace(/^minecraft:/, '');
  if (was === undefined) return SEAL_BLOCKS.includes(n);
  const w = was.replace(/^minecraft:/, '');
  return n === w || (w === 'dirt' && (n === 'grass_block' || n === 'mycelium' || n === 'podzol'));
}

/**
 * Track RF33: the body farther than this (blocks, level or up or down) from the shell's feet cell has left it (a teleport,
 * a respawn): the shell is left behind. A body walled in stands in its cell (a dig-in 3 under where it began); the
 * take-down's pickup walks within SHELL_PICKUP_R of it, after the digging.
 */
export const SHELL_STRAY = 6;

/** Track RF33: why the body is no longer at its shell (another dimension, moved off), or undefined while it is there. */
export function shellLeftBehind(shell: { feet?: Vec3 | undefined; dim?: number | undefined }, me: Vec3, dim: number | undefined): string | undefined {
  if (shell.dim !== undefined && dim !== undefined && dim !== shell.dim) return 'in another dimension now';
  const f = shell.feet;
  if (!f) return undefined;
  const h = Math.hypot(me.x - (f.x + 0.5), me.z - (f.z + 0.5));
  const v = Math.abs(me.y - f.y);
  return h > SHELL_STRAY || v > SHELL_STRAY ? `moved ${Math.round(Math.hypot(h, v))} blocks off it` : undefined;
}

/** Cells of a full shell (4 round the feet, 4 round the head, 1 over the head). */
export const SEAL_CELLS = 9;

/** Throwaway kinds to use, most plentiful of the best kinds first; total = what the inventory holds of them. */
export function sealItems(slots: readonly (ItemStack | null | undefined)[]): { items: string[]; total: number } {
  const counts = new Map<string, number>();
  for (const s of slots) {
    if (!s || s.count <= 0) continue;
    const n = s.name.startsWith('minecraft:') ? s.name.slice(10) : s.name;
    if (!SEAL_BLOCKS.includes(n)) continue;
    counts.set(n, (counts.get(n) ?? 0) + s.count);
  }
  const items = [...counts.keys()].sort((a, b) => SEAL_BLOCKS.indexOf(a) - SEAL_BLOCKS.indexOf(b));
  let total = 0;
  for (const v of counts.values()) total += v;
  return { items, total };
}

/** how many cells under a feet-ring cell a support column may fill (a step down of one or two). */
export const SEAL_FLOOR_DEPTH = 2;

type CellTest = (x: number, y: number, z: number) => boolean | undefined;

const FACE_DIRS: readonly (readonly [number, number, number])[] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

/**
 * docs/dev/early-game.md "The night shell's open sides": a block goes into a cell only against a face, a
 * neighbour a click places against (solid and nothing a click opens instead: a crafting table, a furnace, a chest). The
 * cells are taken in their order, each once it has such a face in the world or in a cell taken before it; a cell with
 * none gets a support first:
 *   - a feet-ring cell over a step down (measured on a river bank: the ground one lower on one side, the feet and the
 *     head cell of that side open in 6 nights of 6): the cell under it, or the two under it, when free and the lowest has
 *     a face (the gap under the wall closes with it; the cell under a ring cell touches the block the body stands on,
 *     so one is enough wherever the body stands on a full block);
 *   - a cell over a block a click opens: a brace on a corner beside it at its height that has a face (measured: the
 *     head cell over the job's own crafting table stayed open);
 *   - else nothing: the cell is tried as it is and stays open (`no_face`).
 * With every cell faced in order (flat ground) the list is the input, unchanged.
 */
export function faceSupports(cells: readonly Vec3[], feet: Vec3, solid: CellTest, face: CellTest = solid): Vec3[] {
  const k = (p: Vec3): string => `${p.x},${p.y},${p.z}`;
  const body = new Set([k(feet), k({ x: feet.x, y: feet.y + 1, z: feet.z })]);
  const listed = new Set(cells.map(k));
  const planned = new Set<string>();
  const faces = (p: Vec3): boolean => !body.has(k(p)) && (planned.has(k(p)) || face(p.x, p.y, p.z) === true);
  const hasFace = (p: Vec3): boolean => FACE_DIRS.some(([dx, dy, dz]) => faces({ x: p.x + dx, y: p.y + dy, z: p.z + dz }));
  const free = (p: Vec3): boolean => solid(p.x, p.y, p.z) === false && !body.has(k(p)) && !listed.has(k(p)) && !planned.has(k(p));
  const supportFor = (c: Vec3): Vec3[] => {
    const sx = c.x - feet.x;
    const sz = c.z - feet.z;
    if (Math.abs(sx) + Math.abs(sz) !== 1) return [];
    if (c.y === feet.y) {
      const col: Vec3[] = [];
      for (let d = 1; d <= SEAL_FLOOR_DEPTH; d++) {
        const u = { x: c.x, y: c.y - d, z: c.z };
        if (!free(u)) break;
        col.push(u);
        if (hasFace(u)) return col.reverse();
      }
    }
    // a brace only where the cell under is a block a click opens (a table, a furnace): what was measured
    if (solid(c.x, c.y - 1, c.z) !== true || face(c.x, c.y - 1, c.z) !== false) return [];
    for (const [px, pz] of [
      [sz, sx],
      [-sz, -sx],
    ] as const) {
      const corner = { x: c.x + px, y: c.y, z: c.z + pz };
      if (free(corner) && hasFace(corner)) return [corner];
    }
    return [];
  };
  const out: Vec3[] = [];
  const pending = [...cells];
  while (pending.length > 0) {
    const ready = pending.findIndex(hasFace);
    if (ready >= 0) {
      const c = pending.splice(ready, 1)[0]!;
      out.push(c);
      planned.add(k(c));
      continue;
    }
    const c = pending.shift()!;
    const sup = supportFor(c);
    for (const s of sup) {
      out.push(s);
      planned.add(k(s));
    }
    out.push(c);
    if (sup.length > 0) planned.add(k(c));
  }
  return out;
}

/**
 * The cells round a body standing at `me` (feet) that a shell fills, solid ones left out, in placing order. With `face`
 * (can a click place against this cell's block), the supports a cell with no face needs come before it
 * (faceSupports); without it, solid cells count as faces.
 */
export function sealCells(me: Vec3, solid: CellTest, threats: readonly Vec3[] = [], face?: CellTest): Vec3[] {
  const fx = Math.floor(me.x);
  const fy = Math.floor(me.y + 1e-3);
  const fz = Math.floor(me.z);
  // the side facing the nearest threat first
  const sides: { dx: number; dz: number }[] = [
    { dx: 1, dz: 0 },
    { dx: -1, dz: 0 },
    { dx: 0, dz: 1 },
    { dx: 0, dz: -1 },
  ];
  const near = threats.reduce<Vec3 | undefined>((b, t) => (!b || Math.hypot(t.x - me.x, t.z - me.z) < Math.hypot(b.x - me.x, b.z - me.z) ? t : b), undefined);
  if (near) {
    const ax = near.x - me.x;
    const az = near.z - me.z;
    sides.sort((a, b) => b.dx * ax + b.dz * az - (a.dx * ax + a.dz * az));
  }
  const out: Vec3[] = [];
  for (const dy of [0, 1]) {
    for (const s of sides) {
      const c = { x: fx + s.dx, y: fy + dy, z: fz + s.dz };
      if (solid(c.x, c.y, c.z) !== true) out.push(c);
    }
  }
  const roof = { x: fx, y: fy + 2, z: fz };
  if (solid(roof.x, roof.y, roof.z) !== true) {
    // the roof needs a face to go against: over the head there is only the head ring's edges (round 2 on bds-gaunt: 8
    // placed and the roof open in every run of the seal-5 cell). Without a solid block beside or over it, a support first,
    // on the head ring block of the side facing the nearest mob
    const touching = sides.some((s) => solid(fx + s.dx, fy + 2, fz + s.dz) === true) || solid(fx, fy + 3, fz) === true;
    if (!touching) out.push({ x: fx + sides[0]!.dx, y: fy + 2, z: fz + sides[0]!.dz });
    out.push(roof);
  }
  return faceSupports(out, { x: fx, y: fy, z: fz }, solid, face);
}

/**
 * Track M14: wild plants a block cannot go into (the placer says `occupied`: they are not replaceable as short grass is)
 * and that have no collision box: a dig by hand takes them out at once, then the cell takes its block. On the Realm a
 * shell on open grass stayed open in 9 of its 11 cells: two ring cells and the two supports under a step down held such a
 * plant, and the cells over them had nothing to place against. Only natural plants: never a torch, a rail, redstone, a
 * crop or anything someone placed.
 */
const WILD_PLANT_RE =
  /^(dandelion|poppy|blue_orchid|allium|azure_bluet|oxeye_daisy|cornflower|lily_of_the_valley|wither_rose|torchflower|closed_eyeblossom|open_eyeblossom|red_flower|yellow_flower|sunflower|lilac|rose_bush|peony|double_plant|pitcher_plant|.*_tulip|pink_petals|wildflowers|leaf_litter|bush|firefly_bush|short_dry_grass|tall_dry_grass|cactus_flower|sapling|.*_sapling|brown_mushroom|red_mushroom|sweet_berry_bush|nether_sprout|nether_sprouts|crimson_roots|warped_roots|crimson_fungus|warped_fungus|glow_lichen|hanging_roots)$/;
export function wildPlant(name: string | undefined): boolean {
  return name !== undefined && WILD_PLANT_RE.test(name.replace(/^minecraft:/, ''));
}

/** Track M14: cells a support found when the shell is built may take, at most (a corner at the feet, then one over it). */
export const SUPPORT_PATH_MAX = 3;

/**
 * Track M14: a support for a cell that has no face now (a cell under it or beside it that was planned as its face stayed
 * open: a plant in it, a mob standing in it): the shortest line of free cells from one that has a face in the world to a
 * neighbour of the cell, placed in that order. Only cells round the body's column (the 3 x 3 round the feet, from
 * SEAL_FLOOR_DEPTH under the feet to the roof's level), never the body, never one `skip` names (a cell that would not take
 * a block); at most SUPPORT_PATH_MAX. Undefined when there is none (nothing solid within reach: a pillar of air).
 */
export function supportPath(c: Vec3, feet: Vec3, solid: CellTest, face: CellTest, skip: (p: Vec3) => boolean = () => false): Vec3[] | undefined {
  const fx = Math.floor(feet.x);
  const fy = Math.floor(feet.y + 1e-3);
  const fz = Math.floor(feet.z);
  const k = (p: Vec3): string => `${p.x},${p.y},${p.z}`;
  const body = (p: Vec3): boolean => p.x === fx && p.z === fz && (p.y === fy || p.y === fy + 1);
  const inside = (p: Vec3): boolean => Math.abs(p.x - fx) <= 1 && Math.abs(p.z - fz) <= 1 && p.y >= fy - SEAL_FLOOR_DEPTH && p.y <= fy + 2;
  const hasFace = (p: Vec3): boolean => FACE_DIRS.some(([dx, dy, dz]) => {
    const n = { x: p.x + dx, y: p.y + dy, z: p.z + dz };
    return !body(n) && face(n.x, n.y, n.z) === true;
  });
  const free = (p: Vec3): boolean => inside(p) && !body(p) && solid(p.x, p.y, p.z) === false && !skip(p);
  const prev = new Map<string, Vec3 | undefined>([[k(c), undefined]]);
  let frontier: Vec3[] = [c];
  for (let depth = 1; depth <= SUPPORT_PATH_MAX && frontier.length > 0; depth++) {
    const next: Vec3[] = [];
    for (const p of frontier) {
      for (const [dx, dy, dz] of FACE_DIRS) {
        const n = { x: p.x + dx, y: p.y + dy, z: p.z + dz };
        if (prev.has(k(n)) || !free(n)) continue;
        prev.set(k(n), p);
        if (hasFace(n)) {
          // n is placed first, then back along the line to the cell's neighbour
          const out: Vec3[] = [];
          for (let q: Vec3 | undefined = n; q && k(q) !== k(c); q = prev.get(k(q))) out.push(q);
          return out;
        }
        next.push(n);
      }
    }
    frontier = next;
  }
  return undefined;
}

/**
 * Track M14: what of a surface shell round a body at `me` is still open in the world: the ring cells round the feet and
 * the head (`walls`, what a mob walks or reaches through) and the cell over the head (`roof`). `closed`: a cell that is
 * not a full block but closes it all the same (a chest, a slab: a box half a cell high or more).
 */
export function shellGaps(me: Vec3, solid: CellTest, closed: CellTest = () => false): { walls: Vec3[]; roof: boolean } {
  const fx = Math.floor(me.x);
  const fy = Math.floor(me.y + 1e-3);
  const fz = Math.floor(me.z);
  const walls: Vec3[] = [];
  for (const dy of [0, 1]) {
    for (const [dx, dz] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      if (solid(fx + dx, fy + dy, fz + dz) !== true && closed(fx + dx, fy + dy, fz + dz) !== true) walls.push({ x: fx + dx, y: fy + dy, z: fz + dz });
    }
  }
  return { walls, roof: solid(fx, fy + 2, fz) !== true };
}

/**
 * The side to open again: the one farthest from every threat (the feet and the head cell of it). Track RF33: with
 * `canOpen`, only a side both of whose cells it allows (each the shell's own block still standing, or open already): the
 * opening never digs what the shell did not place; none such: no side (RC33: the shell's opening ran after a teleport
 * home and dug the owner's barrel beside the body).
 */
export function openSide(me: Vec3, threats: readonly Vec3[], canOpen?: (p: Vec3) => boolean): Vec3[] {
  const fx = Math.floor(me.x);
  const fy = Math.floor(me.y + 1e-3);
  const fz = Math.floor(me.z);
  let best: { dx: number; dz: number; score: number } | undefined;
  for (const s of [
    { dx: 1, dz: 0 },
    { dx: -1, dz: 0 },
    { dx: 0, dz: 1 },
    { dx: 0, dz: -1 },
  ]) {
    if (canOpen && !(canOpen({ x: fx + s.dx, y: fy, z: fz + s.dz }) && canOpen({ x: fx + s.dx, y: fy + 1, z: fz + s.dz }))) continue;
    const cx = fx + 0.5 + s.dx;
    const cz = fz + 0.5 + s.dz;
    const score = threats.length ? Math.min(...threats.map((t) => Math.hypot(t.x - cx, t.z - cz))) : 0;
    if (!best || score > best.score) best = { ...s, score };
  }
  if (!best) return [];
  const b = best;
  return [
    { x: fx + b.dx, y: fy, z: fz + b.dz },
    { x: fx + b.dx, y: fy + 1, z: fz + b.dz },
  ];
}

/**
 * Blocks a bare hand digs in about a second and that drop a block the shell can use (dirt): the dig-in's cells. Never sand or
 * gravel (they fall in after the bot), never stone (a hand gets nothing from it and needs 7.5 s a block).
 */
export const DIG_IN_BLOCKS: readonly string[] = ['dirt', 'grass_block', 'podzol', 'mycelium', 'grass_path', 'dirt_path', 'farmland'];
/** Cells the dig-in digs straight down (the body ends 3 under the ground, the first cell dug becomes the roof). */
export const DIG_IN_DEPTH = 3;

/**
 * The dig-in (no blocks for a shell on the surface): the DIG_IN_DEPTH cells under the feet, top first, when each is a
 * DIG_IN_BLOCKS block, the floor under the last one is solid, every cell round the new feet and head is solid (no cave
 * opening, no liquid: a liquid is not solid) and the roof (the first cell dug) has a solid side to place against.
 * Undefined when any of that is not known to hold.
 */
export function digInCells(me: Vec3, solid: (x: number, y: number, z: number) => boolean | undefined, name: (x: number, y: number, z: number) => string | undefined): Vec3[] | undefined {
  const fx = Math.floor(me.x);
  const fy = Math.floor(me.y + 1e-3);
  const fz = Math.floor(me.z);
  const cells: Vec3[] = [];
  for (let k = 1; k <= DIG_IN_DEPTH; k++) {
    const n = name(fx, fy - k, fz);
    if (n === undefined || !DIG_IN_BLOCKS.includes(n.startsWith('minecraft:') ? n.slice(10) : n)) return undefined;
    cells.push({ x: fx, y: fy - k, z: fz });
  }
  if (solid(fx, fy - DIG_IN_DEPTH - 1, fz) !== true) return undefined;
  const ring = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const;
  for (const y of [fy - DIG_IN_DEPTH, fy - DIG_IN_DEPTH + 1]) for (const [dx, dz] of ring) if (solid(fx + dx, y, fz + dz) !== true) return undefined;
  if (!ring.some(([dx, dz]) => solid(fx + dx, fy - 1, fz + dz) === true)) return undefined;
  return cells;
}

export interface SealDeps {
  place: (p: Vec3, opts: { item: string[]; look?: boolean; jump?: boolean; timeoutTicks?: number }) => Promise<{ ok: boolean; reason?: string; block?: string }>;
  dig: (p: Vec3) => Promise<{ ok: boolean; reason?: string }>;
  solid: (x: number, y: number, z: number) => boolean | undefined;
  /** a click places against this cell's block (solid, nothing it opens); without it solid counts. */
  face?: (x: number, y: number, z: number) => boolean | undefined;
  position: () => Vec3;
  threats: () => Vec3[];
  slots: () => readonly (ItemStack | null | undefined)[];
  /** The block's name (the dig-in's check); without it there is no dig-in. */
  block?: (x: number, y: number, z: number) => string | undefined;
  /**
   * Track M14: a wild plant with no collision box stands in this cell (a flower, leaf litter, a bush): dug before its
   * block goes in. Without it, `block`'s name against wildPlant.
   */
  plant?: (x: number, y: number, z: number) => boolean | undefined;
  /** Wait a few ticks (the fall after a dig, the dropped block's pickup). */
  settle?: (ticks: number) => Promise<void>;
  /**
   * Step onto the middle of this cell (the dig-in: a body on a cell's edge stands on its neighbour and never falls in);
   * `fall`: the cell is the dug hole, walk into it without sneaking (a sneaking body stops at the edge).
   */
  centre?: (cell: Vec3, opts?: { fall?: boolean }) => Promise<boolean>;
  log?: Logger;
}

export interface SealResult {
  ok: boolean;
  placed: Vec3[];
  /** Cells left open (a mob in it, no support, no blocks). */
  open: number;
  /** The shell is a hole dug under the feet (leave it through the roof). */
  dugIn?: boolean;
  /** The surface shell's cells left open, from the feet cell (dx, dy, dz: dy 0 the feet ring, 1 the head ring, 2 the roof). */
  openCells?: Vec3[];
  /** why each of openCells stayed open (the placer's last reason: no_face, in_body, occupied, ...). */
  openWhy?: string[];
  /** the feet cell the open cells are counted from. */
  feet?: Vec3;
  reason?: string;
}

/** Can the shell go up here: blocks enough for the surface shell, or a dig-in. */
export function canSealHere(d: Pick<SealDeps, 'solid' | 'position' | 'slots' | 'block' | 'face'>): boolean {
  const me = d.position();
  if (sealItems(d.slots()).total >= sealCells(me, d.solid, [], d.face).length) return true;
  return d.block !== undefined && digInCells(me, d.solid, d.block) !== undefined;
}

/** Tries to get the body into the first dug cell (an arrow's knockback puts it on the edge, where it stands on a neighbour). */
const DIG_IN_FALL_TRIES = 3;

/**
 * Dig the hole straight down (digInCells), then roof it with a dug block. Each dig is the cell under the body's feet as they
 * are then (never a column worked out before), and the first one is the only one the body can miss: on the surface an
 * arrow's knockback moves it (measured: about half a block, enough to stand on the next cell's edge). So after the first dig
 * the body walks onto the hole's middle until it drops in (DIG_IN_FALL_TRIES); once its feet are in the hole the walls hold
 * it, and every later dig is under it.
 */
async function digIn(d: SealDeps, cells: Vec3[], cancelled: () => boolean): Promise<SealResult> {
  if (d.centre && !(await d.centre(cells[0]!))) return { ok: false, placed: [], open: 1, reason: 'dig-in: could not stand on the middle of the cell' };
  const top = cells[0]!;
  for (let k = 0; k < cells.length; k++) {
    if (cancelled()) return { ok: false, placed: [], open: 1, dugIn: true, reason: 'cancelled' };
    const me = d.position();
    // the cell under the feet now (the first: the planned one, the body stands on it after the centring)
    const c = k === 0 ? top : { x: Math.floor(me.x), y: Math.floor(me.y + 1e-3) - 1, z: Math.floor(me.z) };
    if (k > 0 && (c.x !== top.x || c.z !== top.z)) return { ok: false, placed: [], open: 1, dugIn: true, reason: `dig-in: the body left the hole (${c.x} ${c.z})` };
    const r = await d.dig(c);
    if (!r.ok) return { ok: false, placed: [], open: 1, dugIn: true, reason: `dig-in: ${r.reason ?? 'dig failed'}` };
    await d.settle?.(6);
    // fell in: the feet are in the dug cell now (else the next dig is out of the body's column)
    for (let i = 0; d.position().y > c.y + 0.5 && i < DIG_IN_FALL_TRIES; i++) {
      if (cancelled()) return { ok: false, placed: [], open: 1, dugIn: true, reason: 'cancelled' };
      if (k === 0 && d.centre) await d.centre(c, { fall: true });
      await d.settle?.(6);
    }
    if (d.position().y > c.y + 0.5) return { ok: false, placed: [], open: 1, dugIn: true, reason: `dig-in: did not fall into ${c.x} ${c.y} ${c.z}` };
  }
  await d.settle?.(6);
  const me = d.position();
  const roof = sealCells(me, d.solid);
  const placed: Vec3[] = [];
  for (const c of roof) {
    let done = false;
    for (let i = 0; i < 4 && !done && !cancelled(); i++) {
      const { items } = sealItems(d.slots());
      if (items.length === 0) {
        await d.settle?.(5); // the dropped dirt not picked up yet
        continue;
      }
      const r = await d.place(c, { item: items, look: false, jump: false, timeoutTicks: 10 });
      if (r.ok) {
        placed.push(c);
        done = true;
      }
    }
  }
  const open = roof.length - placed.length;
  d.log?.info(`seal: dug in ${cells.length} deep, ${placed.length} block(s) placed${open ? `, ${open} cell(s) still open` : ''}`);
  return { ok: open === 0, placed, open, dugIn: true };
}

/** Passes over the surface shell's cells: the second after the body is put back on its cell's middle. */
const SEAL_PASSES = 2;
/** Track M14: ticks between two tries at a cell the server refused or did not answer for (a mob standing in it is pushed by the reflex meanwhile). */
export const SEAL_RETRY_TICKS = 4;

/**
 * Place the shell (a dig-in when the blocks are short). The body goes onto its cell's middle first (round 2: a body 0.6 wide
 * standing 0.4 off the middle overlaps the next cell, whose block then cannot go in, and the arrows came through that gap);
 * each cell gets up to 3 tries; the cells still open get a second pass after the body is centred again (an arrow's
 * knockback moves it while it builds). Track M14: a wild plant in a cell (`occupied`) is dug and the cell tried again; a
 * cell with no face (`no_face`: what was to be its face stayed open) gets a support found then (supportPath) and is tried
 * again; a cell the server refused or did not answer for (a mob standing in it) is tried again SEAL_RETRY_TICKS later,
 * while the reflex pushes the mob.
 */
export async function seal(d: SealDeps, cancelled: () => boolean): Promise<SealResult> {
  let me = d.position();
  const { items, total } = sealItems(d.slots());
  const first = sealCells(me, d.solid, d.threats(), d.face);
  if (first.length === 0) return { ok: true, placed: [], open: 0 };
  if (total < first.length) {
    const hole = d.block ? digInCells(me, d.solid, d.block) : undefined;
    if (hole) return digIn(d, hole, cancelled);
    // the supports of a step down come on top of the shell's own SEAL_CELLS + 1: with those the cells planned
    // last stay open (as without the supports), the rest is placed
    if (total < Math.min(first.length, SEAL_CELLS + 1)) return { ok: false, placed: [], open: first.length, reason: `blocks ${total} < ${first.length}` };
  }
  const home = { x: Math.floor(me.x), y: Math.floor(me.y + 1e-3) - 1, z: Math.floor(me.z) };
  const placed: Vec3[] = [];
  let open = 0;
  let openCells: Vec3[] = [];
  let openWhy: string[] = [];
  let feet = home;
  const key = (p: Vec3): string => `${p.x},${p.y},${p.z}`;
  const plant = d.plant ?? (d.block ? (x: number, y: number, z: number) => wildPlant(d.block!(x, y, z)) : undefined);
  const face = d.face ?? d.solid;
  /** one place, a wild plant in the cell dug first (Track M14); the placer's answer. */
  const put = async (c: Vec3): Promise<{ ok: boolean; reason?: string; block?: string }> => {
    const item = sealItems(d.slots()).items;
    let r = await d.place(c, { item: item.length ? item : items, look: false, jump: false, timeoutTicks: 10 });
    if (!r.ok && r.reason === 'occupied' && plant?.(c.x, c.y, c.z) === true && !cancelled()) {
      const g = await d.dig(c);
      if (!g.ok) return { ok: false, reason: `occupied (dig: ${g.reason ?? 'failed'})` };
      await d.settle?.(2);
      const again = sealItems(d.slots()).items;
      r = await d.place(c, { item: again.length ? again : items, look: false, jump: false, timeoutTicks: 10 });
    }
    // what stands in a cell that would not take a block, for the open cells' line (`occupied (slab)`)
    if (!r.ok && r.reason === 'occupied' && r.block) return { ok: false, reason: `occupied (${r.block.replace(/^minecraft:/, '')})` };
    return r;
  };
  for (let pass = 0; pass < SEAL_PASSES; pass++) {
    if (d.centre) await d.centre(home);
    me = d.position();
    // the cells round the body's cell (the same cell as at the start unless the centring failed)
    const cells = sealCells(me, d.solid, d.threats(), d.face);
    feet = { x: Math.floor(me.x), y: Math.floor(me.y + 1e-3), z: Math.floor(me.z) };
    open = 0;
    openCells = [];
    openWhy = [];
    // cells of this pass that would not take a block (a support never goes through them)
    const failed = new Set<string>();
    for (const c of cells) {
      let done = false;
      let why = 'not placed';
      let supported = false;
      for (let i = 0; i < 3 && !done && !cancelled(); i++) {
        if (d.solid(c.x, c.y, c.z) === true) {
          done = true;
          break;
        }
        const r = await put(c);
        if (r.ok) {
          placed.push(c);
          done = true;
        } else {
          why = r.reason ?? 'failed';
          if (why === 'no_face') {
            // what was to be its face stayed open: a support found now, once; else a second and third try find none either
            const path = supported ? undefined : supportPath(c, feet, d.solid, face, (p) => failed.has(key(p)));
            supported = true;
            if (!path) break;
            let laid = true;
            for (const s of path) {
              if (cancelled()) break;
              const q = await put(s);
              if (!q.ok) {
                failed.add(key(s));
                laid = false;
                break;
              }
              placed.push(s);
            }
            if (!laid) break;
            i--; // the support is not a try at the cell
          } else if (why === 'rejected' || why === 'timeout') {
            await d.settle?.(SEAL_RETRY_TICKS);
          }
        }
      }
      if (!done) failed.add(key(c));
      if (cancelled()) return { ok: false, placed, open: cells.length - placed.length, reason: 'cancelled' };
      if (!done) {
        open++;
        openCells.push({ x: c.x - feet.x, y: c.y - feet.y, z: c.z - feet.z });
        openWhy.push(why);
      }
    }
    if (open === 0) break;
  }
  d.log?.info(`seal: ${placed.length} block(s) placed${open ? `, ${open} cell(s) still open (${openCells.map((c, i) => `${c.x} ${c.y} ${c.z} ${openWhy[i]}`).join(', ')})` : ''}`);
  return { ok: open === 0, placed, open, ...(open ? { openCells, openWhy, feet } : {}) };
}

/** the open cells of a seal in world coordinates with their reasons (`x y z no_face, ...`), for a log line. */
export function openCellsText(r: Pick<SealResult, 'openCells' | 'openWhy' | 'feet'>): string {
  if (!r.openCells?.length || !r.feet) return '';
  const f = r.feet;
  return r.openCells.map((c, i) => `${f.x + c.x} ${f.y + c.y} ${f.z + c.z} ${r.openWhy?.[i] ?? 'not placed'}`).join(', ');
}
