// Track ST1 (docs/home.md "The Silk Touch pickaxe", docs/dev/enchanting-brewing.md "The enchanting corner", decision 0163
// addendum): where the bot sets down an enchanting table of its own and the 15 bookshelves that give it power 15, by home.
// Pure: blocks in, the layout out. The table's rule is `tablePower` (table.ts): the eight cells round the table empty at
// its level and one above, the bookshelves two out, at either height.
//
// The layout: the table at the centre of a 5 x 5 on natural flat ground; the 16 cells of the ring two out at the table's
// level hold the bookshelves but one, the entrance, a cell beside an edge's middle (never a corner) with nothing at the
// feet and the head; a ring cell over natural ground that is solid at the table's level takes its bookshelf one up, and
// with the ring short of 15 cells some bookshelves go one up on others (never over the entrance). The bot stands in the
// table's cell to set the bookshelves down (every ring cell within reach), then in the cell by the entrance (`stand`) to
// set the table down and to enchant.
//
// Where: the cells in the order of their walk from home (walk-flood.ts, the navigator's stand rules) within CORNER_WALK
// steps, the first whose layout fits and whose blocks close no way:
//   - every block set down (the table and each bookshelf) on a cell the split smelt's rule allows (skills/food/split.ts
//     smelterCellOk: nothing of the owner's within OWNER_CLEAR on every axis (a container, the ender chest, a cooker, a
//     machine part), not in a build's box, under no built roof), and no built block within OWNER_CLEAR either (the
//     owner's paths, walls, torches): the corner stands apart, on natural ground (no built floor under any of its cells);
//   - the cells the entrance walks to within CORNER_LOCAL steps before are still walked to with the corner set down (the
//     corner's own cells aside), and from the cell by the entrance the walk goes home; a way over the corner's
//     bookshelves (a jump onto them) is no way;
//   - the bot's own bookshelves standing there already (a corner begun before and stopped) count as set down.
import type { BlockInfo, Vec3 } from '../../world/types.ts';
import { clearableCover } from '../craft/table-spot.ts';
import { OWNER_CLEAR, smelterCellOk, type SpotOptions } from '../food/split.ts';
import { cookerBlock, WalkFlood, type FloodNode } from '../food/walk-flood.ts';
import { isInteractive, REPLACEABLE } from '../place/place.ts';
import { isBuiltBlock } from '../terrain/classify.ts';
import { BOOKSHELF, MAX_POWER, tablePower } from './table.ts';

/** Bookshelves a corner sets down (power 15). */
export const CORNER_SHELVES = MAX_POWER;
/** The table stands at most this many steps' walk from home (as the split smelt's cookers, SMELTER_WALK). */
export const CORNER_WALK = 48;
/** Layouts that fit are checked for the way out at most this many times in one look (the work's bound, as the split smelt's SPOT_CHECKS). */
export const CORNER_CHECKS = 64;
/** The entrance's cells within this many steps stay walked to with the corner set down. */
export const CORNER_LOCAL = 10;
/** The way round a corner set down: the cells near the entrance are looked for this many steps farther. */
export const CORNER_DETOUR = 16;

/** Where the corner goes and how it is set down. */
export interface CornerPlan {
  /** The table's cell (its floor natural, the bot stands here to set the bookshelves down). */
  table: Vec3;
  /** Cells to set a bookshelf in, in order (the table's level first, then one up). */
  shelves: Vec3[];
  /** The bot's own bookshelves standing in the ring already (a corner begun before). */
  have: Vec3[];
  /** The ring cell left open. */
  entrance: Vec3;
  /** The cell inside by the entrance: the table is set down from it, and the bot enchants from it. */
  stand: Vec3;
  /** Plants to clear first (the table's power needs air between it and its bookshelves). */
  covers: Vec3[];
  /** Steps from home. */
  walk: number;
}

export interface CornerOptions extends SpotOptions {
  /** Blocks the bot set down itself (its own bookshelves: counted as set down, and no owner's block). */
  own?: (p: Vec3) => boolean;
}

const v = (t: Vec3, dx: number, dy: number, dz: number): Vec3 => ({ x: t.x + dx, y: t.y + dy, z: t.z + dz });
const key = (p: Vec3): string => `${p.x},${p.y},${p.z}`;
const liquid = (n: string): boolean => n.includes('water') || n.includes('lava');

/** The 16 cells of the ring two out (dx, dz), the edges' middles first. */
export const RING: readonly (readonly [number, number])[] = (() => {
  const out: [number, number][] = [];
  for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) if (Math.max(Math.abs(dx), Math.abs(dz)) === 2) out.push([dx, dz]);
  return out.sort((a, b) => Math.min(Math.abs(a[0]), Math.abs(a[1])) - Math.min(Math.abs(b[0]), Math.abs(b[1])));
})();
/** The eight cells round the table. */
const INNER: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

/** Air: nothing to clear. */
function isAir(b: BlockInfo | undefined): boolean {
  return b?.name === 'air';
}

/** A plant or a cover with no collision box that a hand clears (leaf litter, a tuft, a flower), never a liquid. */
export function plant(b: BlockInfo | undefined): boolean {
  if (!b || b.name === 'unknown' || b.name === 'air' || b.boxes.length > 0 || liquid(b.name) || b.name.includes('fire') || isInteractive(b.name)) return false;
  return REPLACEABLE.has(b.name) || clearableCover(b);
}

/** Air or a plant to clear. */
const open = (b: BlockInfo | undefined): boolean => isAir(b) || plant(b);

/** A full top a block stands on. */
function fullTop(b: BlockInfo | undefined): boolean {
  return !!b && b.solid && b.boxes.some((x) => x[0] <= 0 && x[2] <= 0 && x[3] >= 1 && x[5] >= 1 && x[4] >= 1);
}

/** Natural ground: a full top, no built block, nothing a click opens, no leaves (they decay). */
export function naturalGround(b: BlockInfo | undefined): boolean {
  return !!b && fullTop(b) && !isBuiltBlock(b.name) && !isInteractive(b.name) && !b.name.endsWith('shulker_box') && !b.name.endsWith('leaves') && b.name !== 'unknown';
}

/** The inner cell beside a ring cell that is the edge's middle or beside it (the corners have none). */
export function innerOf(dx: number, dz: number): [number, number] | undefined {
  if (Math.abs(dx) === 2 && Math.abs(dz) === 2) return undefined;
  return [Math.abs(dx) === 2 ? Math.sign(dx) : dx, Math.abs(dz) === 2 ? Math.sign(dz) : dz];
}

/**
 * A cell a block of the corner may take: the split smelt's rule (smelterCellOk: nothing of the owner's within OWNER_CLEAR,
 * not in a build's box, under no built roof) and no built block within OWNER_CLEAR on every axis, all of it loaded; the
 * bot's own blocks count as nothing.
 */
export function cornerCellOk(blockAt: (p: Vec3) => BlockInfo | undefined, p: Vec3, o: CornerOptions = {}): boolean {
  const own = o.own;
  const seen = own ? (q: Vec3): BlockInfo | undefined => (own(q) ? AIR_INFO : blockAt(q)) : blockAt;
  if (!smelterCellOk(seen, p, o)) return false;
  for (let dx = -OWNER_CLEAR; dx <= OWNER_CLEAR; dx++)
    for (let dz = -OWNER_CLEAR; dz <= OWNER_CLEAR; dz++)
      for (let dy = -OWNER_CLEAR; dy <= OWNER_CLEAR; dy++) {
        if (dx === 0 && dy === 0 && dz === 0) continue;
        const n = seen(v(p, dx, dy, dz))?.name;
        if (n === undefined || n === 'unknown') return false; // nothing set down beside what the bot cannot see
        if (n !== 'air' && isBuiltBlock(n)) return false;
      }
  return true;
}

const AIR_INFO: BlockInfo = { name: 'air', stateId: 0, states: {}, hardness: 0, solid: false, boxes: [] };
const SHELF_INFO: BlockInfo = { name: BOOKSHELF, stateId: -1, states: {}, hardness: 1.5, solid: true, boxes: [[0, 0, 0, 1, 1, 1]] as unknown as BlockInfo['boxes'] };

/** Why a table cell has no corner (the plan's words for the log), or the corner's layout without its walk. */
export function cornerAt(blockAt: (p: Vec3) => BlockInfo | undefined, t: Vec3, o: CornerOptions = {}, okCell?: (p: Vec3) => boolean, toward?: Vec3): Omit<CornerPlan, 'walk'> | { why: string } {
  const cell = okCell ?? ((p: Vec3) => cornerCellOk(blockAt, p, o));
  const own = (p: Vec3): boolean => (o.own?.(p) ?? false) && blockAt(p)?.name === BOOKSHELF;
  if (!open(blockAt(t)) || !open(blockAt(v(t, 0, 1, 0)))) return { why: 'the table cell is not free' };
  if (!naturalGround(blockAt(v(t, 0, -1, 0)))) return { why: 'no natural ground under the table' };
  const covers: Vec3[] = [];
  const cover = (p: Vec3): void => {
    if (plant(blockAt(p))) covers.push(p);
  };
  cover(t);
  cover(v(t, 0, 1, 0));
  for (const [dx, dz] of INNER) {
    const p = v(t, dx, 0, dz);
    if (!open(blockAt(p)) || !open(blockAt(v(p, 0, 1, 0)))) return { why: 'a cell round the table is not free' };
    if (!naturalGround(blockAt(v(p, 0, -1, 0)))) return { why: 'the ground round the table is not natural and flat' };
    cover(p);
    cover(v(p, 0, 1, 0));
  }
  if (!cell(t)) return { why: 'the table would stand by something of the owner\'s' };
  // the entrances: the edge cells with the feet and the head free over natural ground, the one facing `toward` (home) first
  const entrances = RING.filter(([dx, dz]) => {
    if (!innerOf(dx, dz)) return false;
    const p = v(t, dx, 0, dz);
    return open(blockAt(p)) && open(blockAt(v(p, 0, 1, 0))) && naturalGround(blockAt(v(p, 0, -1, 0))) && !own(p) && !own(v(p, 0, 1, 0));
  }).sort((a, b) => (toward ? Math.hypot(t.x + a[0] - toward.x, t.z + a[1] - toward.z) - Math.hypot(t.x + b[0] - toward.x, t.z + b[1] - toward.z) : 0));
  if (entrances.length === 0) return { why: 'no way into the ring' };
  let best: { n: number; why: string } = { n: -1, why: '' };
  for (const [ex, ez] of entrances) {
    const have: Vec3[] = [];
    const low: Vec3[] = [];
    const high: Vec3[] = [];
    // what each ring cell gives: the bot's own bookshelves there, a bookshelf at the table's level, one up
    for (const [dx, dz] of RING) {
      if (dx === ex && dz === ez) continue;
      const p = v(t, dx, 0, dz);
      const up = v(p, 0, 1, 0);
      const b = blockAt(p);
      let lowHere = false;
      if (own(p)) {
        have.push(p);
        lowHere = true;
      } else if (open(b) && naturalGround(blockAt(v(p, 0, -1, 0))) && cell(p)) {
        low.push(p);
        lowHere = true;
      }
      if (own(up)) have.push(up);
      else if (open(blockAt(up)) && (lowHere || naturalGround(b)) && cell(up)) high.push(up);
    }
    // the table's level first (fewer blocks over the ground), the own ones always
    const chosen: Vec3[] = [];
    const left = CORNER_SHELVES - have.length;
    for (const p of low) if (chosen.length < left) chosen.push(p);
    // one up: over natural ground first (where no bookshelf fits below), then over a chosen or own bookshelf
    const under = new Set([...chosen, ...have].map(key));
    const overGround = (p: Vec3): boolean => !under.has(key(v(p, 0, -1, 0)));
    high.sort((a, b) => Number(overGround(b)) - Number(overGround(a)));
    for (const p of high) {
      if (chosen.length >= left) break;
      const below = v(p, 0, -1, 0);
      if (under.has(key(below)) || naturalGround(blockAt(below))) chosen.push(p);
    }
    const n = have.length + chosen.length;
    if (n < CORNER_SHELVES) {
      if (n > best.n) best = { n, why: `only ${n} bookshelves fit round the table` };
      continue;
    }
    for (const p of chosen) {
      cover(p);
    }
    const entrance = v(t, ex, 0, ez);
    cover(entrance);
    cover(v(entrance, 0, 1, 0));
    const [ix, iz] = innerOf(ex, ez)!;
    return { table: { ...t }, shelves: chosen, have, entrance, stand: v(t, ix, 0, iz), covers: dedupe(covers) };
  }
  return { why: best.why || 'no way into the ring' };
}

function dedupe(ps: readonly Vec3[]): Vec3[] {
  const seen = new Set<string>();
  return ps.filter((p) => {
    const k = key(p);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** The world with the corner set down (its bookshelves in, its plants cleared; the table aside). */
export function laidOver(blockAt: (p: Vec3) => BlockInfo | undefined, c: Pick<CornerPlan, 'shelves' | 'covers'>): (p: Vec3) => BlockInfo | undefined {
  const shelves = new Set(c.shelves.map(key));
  const covers = new Set(c.covers.map(key));
  return (p) => (shelves.has(key(p)) ? SHELF_INFO : covers.has(key(p)) ? AIR_INFO : blockAt(p));
}

/** The table's power with the corner set down (15 for a layout that fits). */
export function cornerPower(blockAt: (p: Vec3) => BlockInfo | undefined, c: Pick<CornerPlan, 'table' | 'shelves' | 'covers'>): number {
  return tablePower(laidOver(blockAt, c), c.table).power;
}

/**
 * The corner nearest home by walk whose blocks close no way (see the file comment), or undefined: none within
 * CORNER_WALK steps (`o.walk`). `why` gets the last reason a fitting layout was turned down, for the log.
 */
export function cornerSpot(blockAt: (p: Vec3) => BlockInfo | undefined, origin: Vec3, o: CornerOptions = {}, why?: (w: string) => void): CornerPlan | undefined {
  const flood = new WalkFlood(blockAt);
  const start = flood.startOf(origin);
  if (!start) return undefined;
  const max = o.walk ?? CORNER_WALK;
  const okCell = new Map<string, boolean>();
  const cell = (p: Vec3): boolean => {
    const k = key(p);
    let r = okCell.get(k);
    if (r === undefined) okCell.set(k, (r = cornerCellOk(blockAt, p, o)));
    return r;
  };
  let checks = 0;
  for (const n of flood.walk(start, max)) {
    if (Math.abs(n.feet - n.y) > 1e-6) continue; // the table on a full block's top only
    const t = { x: n.x, y: n.y, z: n.z };
    const c = cornerAt(blockAt, t, o, cell, origin);
    if ('why' in c) continue;
    if (cornerPower(blockAt, { ...c, shelves: [...c.shelves, ...c.have] }) < CORNER_SHELVES) continue;
    if (checks++ >= CORNER_CHECKS) break;
    const w = wayOut(flood, start, n, c);
    if (w) {
      why?.(`the corner at ${t.x} ${t.y} ${t.z}: ${w}`);
      continue;
    }
    return { ...c, walk: n.d };
  }
  return undefined;
}

/**
 * With the corner laid over the world: the cells the entrance walked to within CORNER_LOCAL steps before are walked to
 * still (the corner's own cells aside), and the cell by the entrance walks home. Undefined: no way closed; else what.
 */
function wayOut(flood: WalkFlood, home: FloodNode, at: FloodNode, c: Omit<CornerPlan, 'walk'>): string | undefined {
  const ent = flood.feetAt(c.entrance.x, c.entrance.y, c.entrance.z);
  if (ent === undefined) return 'the entrance is no stand';
  const from: FloodNode = { ...c.entrance, feet: ent, d: 0 };
  const near = new Set<string>();
  for (const n of flood.walk(from, CORNER_LOCAL)) near.add(key(n));
  // the corner is no floor of a way: a way over its bookshelves (a jump onto them) counts as none, so each block is laid
  // with the cell over it
  const laid = dedupe([c.table, ...c.shelves].flatMap((p) => [p, v(p, 0, 1, 0)]));
  for (const p of laid) flood.set(p, cookerBlock());
  try {
    const after = new Set<string>();
    for (const n of flood.walk(from, CORNER_LOCAL + CORNER_DETOUR)) after.add(key(n));
    const cut = new Set(laid.map(key));
    for (const k of near) if (!after.has(k) && !cut.has(k)) return `it would cut the way to ${k.replace(/,/g, ' ')}`;
    if (!after.has(key(c.stand))) return 'the cell by the entrance is not walked to';
    const feet = flood.feetAt(c.stand.x, c.stand.y, c.stand.z);
    if (feet === undefined) return 'the cell by the entrance is no stand';
    const isHome = (n: Vec3): boolean => n.x === home.x && n.y === home.y && n.z === home.z;
    for (const n of flood.walk({ ...c.stand, feet, d: 0 }, Math.max(2 * at.d + 16, CORNER_WALK))) if (isHome(n)) return undefined;
    return 'no walk home from it';
  } finally {
    for (const p of laid) flood.set(p, undefined);
  }
}
