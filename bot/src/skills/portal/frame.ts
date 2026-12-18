// Track NP1 (docs/nether.md "Building a portal", docs/dev/nether.md "Building a portal (Track NP1)"): the frame of a nether portal
// and where it may stand. Pure: a block reader in, cells and reasons out (the unit tests cover it on fakes).
//
//   frame    `w` x `h` outer (4 x 5 the least, 23 x 23 the most), obsidian round an air inside, the corners left out
//            unless asked for (10 obsidian for 4 x 5, 14 with corners). The bottom row is sunk into the ground (its
//            cells are the floor's level, dug first), so the portal stands level with the ground and a body walks
//            into it from either side without a jump
//   site     the nearest place within `radius` of the target with a level floor of whole natural blocks under the
//            frame, the frame's box free of everything but plants (no roof lower than the frame, no hill to dig into),
//            a cell to step in from on at least one side, no liquid beside it, no lava within LAVA_NEAR, and no
//            built block, container or bed within BUILD_NEAR of it (the owner's builds are never touched, nor built
//            into, nor under a built roof up to ROOF_UP); each frame has a cost (the digs, the distance, one side only) and the cheapest wins
//   inside   Track RF31: a target inside a build (a built roof over it, or a built floor walled round) is refused, not
//            moved out of the build by the search: the caller says the nearest site outside it (HINT_RADIUS) as a hint
//   arrival  where the linked portal landed with nothing to stand on in front of it (over lava, a drop) or in a wall:
//            the blocks to dig (natural ones, never the frame's obsidian, never one with a liquid beside it) and the
//            floor cells a throwaway block goes into, on the side that needs the least
import { blockMining } from '../../data/mining.ts';
import type { Vec3 } from '../../world/types.ts';
import { REPLACEABLE } from '../place/place.ts';
import { isGravityName, isProtected } from '../terrain/classify.ts';

/** A block as the planning reads it (world BlockInfo satisfies it). */
export interface FrameBlock {
  name: string;
  boxes: readonly (readonly number[])[];
  hardness?: number;
  states?: Readonly<Record<string, unknown>>;
}

export type FrameRead = (p: Vec3) => FrameBlock | undefined;

/** `x`: the frame spans x and faces z (the portal blocks' `portal_axis` x); `z`: it spans z and faces x. */
export type FrameAxis = 'x' | 'z';

export interface Frame {
  /** The frame's lower corner: the bottom row's first column at the floor's level (the bottom row is sunk). */
  origin: Vec3;
  axis: FrameAxis;
  /** Outer width along the axis and height. */
  w: number;
  h: number;
  corners: boolean;
}

/** The smallest and the largest frame the game lights (inside 2 x 3 to 21 x 21). */
export const FRAME_MIN_W = 4;
export const FRAME_MIN_H = 5;
export const FRAME_MAX = 23;
/** How far round the target a site is looked for (blocks, each way). */
export const SITE_RADIUS = 8;
/** No built block, container or bed this near the frame's box (blocks, every way). */
export const BUILD_NEAR = 2;
/** A built block this far over the frame's top row (its margin's columns too) is a roof of a build: no frame under it. */
export const ROOF_UP = 24;
/** No lava this near the frame's box (blocks). */
export const LAVA_NEAR = 3;
/** Heights round the target's a floor is looked for (down, up). */
export const FLOOR_DOWN = 4;
export const FLOOR_UP = 3;

/** The cell `i` along the frame, `j` up from its floor and `k` across it (in front: -1, behind: 1). */
export function frameCell(f: Pick<Frame, 'origin' | 'axis'>, i: number, j: number, k = 0): Vec3 {
  const o = f.origin;
  return f.axis === 'x' ? { x: o.x + i, y: o.y + j, z: o.z + k } : { x: o.x + k, y: o.y + j, z: o.z + i };
}

const isCorner = (f: Pick<Frame, 'w' | 'h'>, i: number, j: number): boolean => (i === 0 || i === f.w - 1) && (j === 0 || j === f.h - 1);

/** The obsidian cells, the bottom row first, then the sides upward, then the top. */
export function frameCells(f: Frame): Vec3[] {
  const out: Vec3[] = [];
  for (let j = 0; j < f.h; j++)
    for (let i = 0; i < f.w; i++) {
      const edge = i === 0 || i === f.w - 1 || j === 0 || j === f.h - 1;
      if (edge && (f.corners || !isCorner(f, i, j))) out.push(frameCell(f, i, j));
    }
  return out;
}

/** The cells the portal fills (air before it is lit). */
export function insideCells(f: Pick<Frame, 'origin' | 'axis' | 'w' | 'h'>): Vec3[] {
  const out: Vec3[] = [];
  for (let j = 1; j < f.h - 1; j++) for (let i = 1; i < f.w - 1; i++) out.push(frameCell(f, i, j));
  return out;
}

/** Obsidian a frame takes. */
export function obsidianFor(w: number, h: number, corners: boolean): number {
  return 2 * (w - 2) + 2 * (h - 2) + (corners ? 4 : 0);
}

/** `4x5`, `5x6` (outer width x height); the error when it is no frame size. */
export function parseFrameSize(word: string): { w: number; h: number } | { error: string } {
  const m = /^(\d+)x(\d+)$/i.exec(word.trim());
  if (!m) return { error: `${word} is no size (width x height of the frame, like 4x5)` };
  const w = Number(m[1]);
  const h = Number(m[2]);
  if (w < FRAME_MIN_W || h < FRAME_MIN_H || w > FRAME_MAX || h > FRAME_MAX) return { error: `a frame is ${FRAME_MIN_W}x${FRAME_MIN_H} to ${FRAME_MAX}x${FRAME_MAX} (width x height, the obsidian included)` };
  return { w, h };
}

const LIQUID_NAME = /(^|_)(water|lava)$/;
export const isLiquidName = (name: string): boolean => LIQUID_NAME.test(name);
const isLava = (name: string): boolean => name === 'lava' || name === 'flowing_lava';
/** Air or a plant: no collision box and no liquid. */
const open = (b: FrameBlock): boolean => b.name !== 'unknown' && b.boxes.length === 0 && !isLiquidName(b.name);
const isAir = (b: FrameBlock): boolean => b.name === 'air' || b.name === 'cave_air' || b.name === 'void_air';
/** A whole block to stand on and build against. */
const fullBlock = (b: FrameBlock): boolean => {
  if (b.boxes.length !== 1 || isLiquidName(b.name)) return false;
  const x = b.boxes[0]!;
  return (x[0] ?? 0) <= 0 && (x[1] ?? 0) <= 0 && (x[2] ?? 0) <= 0 && (x[3] ?? 1) >= 1 && (x[4] ?? 1) >= 1 && (x[5] ?? 1) >= 1;
};
/** A block of the world a job may dig: no container, no built block, not unbreakable. */
const natural = (b: FrameBlock): boolean => !isProtected(b.name) && (blockMining(b.name)?.hardness ?? 0) >= 0 && b.name !== 'bedrock' && b.name !== 'portal' && b.name !== 'obsidian' && b.name !== 'crying_obsidian';

/** A body stands in feet cell `p`: a whole block under it, feet and head open. */
function stands(read: FrameRead, p: Vec3): boolean | undefined {
  const floor = read({ x: p.x, y: p.y - 1, z: p.z });
  const feet = read(p);
  const head = read({ x: p.x, y: p.y + 1, z: p.z });
  if (!floor || !feet || !head) return undefined;
  return fullBlock(floor) && open(feet) && open(head);
}

export interface SiteRules {
  /** A cell the frame must not take (a player or the bot stands there): why, else undefined. */
  avoid?: (p: Vec3) => string | undefined;
}

/** A frame that may stand where it is: what is dug first, the sides a body steps in from, its cost. */
export interface Site {
  frame: Frame;
  /** Cells dug before the frame is placed: the floor under the bottom row, plants in the way (lowest first). */
  digs: Vec3[];
  /** The sides with a cell to step in from (-1 in front, 1 behind). */
  sides: (-1 | 1)[];
  /** The feet cells a body stands in to light it and to step in from (front first). */
  stands: Vec3[];
  cost: number;
}

export type SiteCheck = Site | { why: string };

/** Why the frame `f` may not stand there, or its site. */
export function checkSite(read: FrameRead, f: Frame, rules: SiteRules = {}): SiteCheck {
  const digs: Vec3[] = [];
  const want = new Set(frameCells(f).map((c) => `${c.x},${c.y},${c.z}`));
  // every cell of the frame's box and the cells beside it read (not loaded: no site there yet)
  for (let i = -1; i <= f.w; i++) for (let j = 0; j <= f.h; j++) for (let k = -1; k <= 1; k++) if (!read(frameCell(f, i, j, k))) return { why: 'not loaded' };
  // the floor: whole natural blocks under the whole width, the bottom row's dug for the obsidian
  for (let i = 0; i < f.w; i++) {
    const c = frameCell(f, i, 0);
    const b = read(c)!;
    // (obsidian there already, or a cell dug for it: a resumed build)
    if (want.has(`${c.x},${c.y},${c.z}`) && (b.name === 'obsidian' || isAir(b))) continue;
    if (!fullBlock(b)) return { why: 'no level floor' };
    if (want.has(`${c.x},${c.y},${c.z}`)) {
      if (isProtected(b.name)) return { why: 'inside a build' }; // a built floor: never dug
      if (!natural(b)) return { why: `the floor is ${b.name}` };
      const above = read(frameCell(f, i, 1))!;
      if (isGravityName(above.name)) return { why: 'sand or gravel in the way' };
      digs.push(c);
    }
  }
  // the frame's box: open (plants are dug), so no roof lower than the frame and no hill in it
  for (let j = 1; j < f.h; j++)
    for (let i = 0; i < f.w; i++) {
      const c = frameCell(f, i, j);
      if (!f.corners && isCorner(f, i, j)) continue;
      const b = read(c)!;
      const why = rules.avoid?.(c);
      if (why) return { why };
      if (b.name === 'obsidian' && want.has(`${c.x},${c.y},${c.z}`)) continue;
      if (b.name === 'portal') return { why: 'a portal stands there' };
      if (!open(b)) return { why: j >= 2 ? `a roof or a wall lower than ${f.h} blocks` : 'no level floor' };
      // a plant inside the frame keeps the fire out: dug; one in a frame cell the obsidian replaces
      if (!isAir(b) && (!want.has(`${c.x},${c.y},${c.z}`) || !REPLACEABLE.has(b.name))) digs.push(c);
    }
  // a cell to step in from: in front of or behind an inside column, level (a whole block under it) or one up (a step
  // down in), as the trips step in (tasks/nether-trip.ts entryCells)
  const sides: (-1 | 1)[] = [];
  const standsAt: Vec3[] = [];
  for (const k of [-1, 1] as const) {
    let any = false;
    for (let i = 1; i < f.w - 1; i++) {
      const front = frameCell(f, i, 1, k);
      const level = stands(read, front);
      if (level === true) {
        any = true;
        standsAt.push(front);
        continue;
      }
      const up = frameCell(f, i, 2, k);
      if (read(front) && fullBlock(read(front)!) && stands(read, up) === true) {
        any = true;
        standsAt.push(up);
      }
    }
    if (any) sides.push(k);
  }
  if (!sides.length) return { why: 'no place to step in from' };
  // round the frame (read last: most places fail on the floor or the box): no build, no liquid beside it, no lava near
  for (let i = -BUILD_NEAR; i < f.w + BUILD_NEAR; i++)
    for (let j = -1; j < f.h + BUILD_NEAR; j++)
      for (let k = -BUILD_NEAR; k <= BUILD_NEAR; k++) {
        const b = read(frameCell(f, i, j, k));
        if (!b) continue;
        if (isProtected(b.name)) return { why: 'inside a build' };
        if (isLiquidName(b.name) && i >= -1 && i <= f.w && j <= f.h && k >= -1 && k <= 1) return { why: 'water or lava beside it' };
      }
  // under a built roof (a hall, a house wider than the margin): a built block over any column of the frame and its
  // margin, up to ROOF_UP over its top, is inside a build too
  for (let i = -BUILD_NEAR; i < f.w + BUILD_NEAR; i++)
    for (let k = -BUILD_NEAR; k <= BUILD_NEAR; k++)
      for (let j = f.h + BUILD_NEAR; j <= f.h + ROOF_UP; j++) {
        const b = read(frameCell(f, i, j, k));
        if (b && isProtected(b.name)) return { why: 'inside a build' };
      }
  for (let i = -LAVA_NEAR; i < f.w + LAVA_NEAR; i++)
    for (let j = -LAVA_NEAR; j < f.h + LAVA_NEAR; j++)
      for (let k = -LAVA_NEAR; k <= LAVA_NEAR; k++) {
        const b = read(frameCell(f, i, j, k));
        if (b && isLava(b.name)) return { why: `lava within ${LAVA_NEAR} blocks` };
      }
  return { frame: f, digs: digs.sort((a, b) => a.y - b.y), sides, stands: standsAt, cost: digs.length + (sides.length === 1 ? 3 : 0) };
}

export interface SiteSearch {
  w: number;
  h: number;
  corners: boolean;
  radius?: number;
  rules?: SiteRules;
}

/** The chosen site, or why none: the most common reasons with their counts. */
export type SiteChoice = { site: Site } | { why: string; reasons: Record<string, number> };

/**
 * The cheapest site within `radius` of `target` (feet cell): every column round it, both axes, every floor in reach of
 * its height (a floor under an open cell), the frame's middle on that column. Cost: checkSite's, plus half a point a
 * block from the target and a point a block of height off it.
 */
export function chooseSite(read: FrameRead, target: Vec3, o: SiteSearch): SiteChoice {
  const r = o.radius ?? SITE_RADIUS;
  const reasons: Record<string, number> = {};
  let best: Site | undefined;
  const mid = Math.floor((o.w - 1) / 2);
  for (let dx = -r; dx <= r; dx++)
    for (let dz = -r; dz <= r; dz++) {
      const x = target.x + dx;
      const z = target.z + dz;
      for (let y = target.y - FLOOR_DOWN; y <= target.y + FLOOR_UP; y++) {
        const floor = read({ x, y, z });
        const over = read({ x, y: y + 1, z });
        if (!floor || !over || !fullBlock(floor) || !open(over)) continue;
        for (const axis of ['x', 'z'] as const) {
          const origin = axis === 'x' ? { x: x - mid, y, z } : { x, y, z: z - mid };
          const f: Frame = { origin, axis, w: o.w, h: o.h, corners: o.corners };
          const c = checkSite(read, f, o.rules);
          if ('why' in c) {
            reasons[c.why] = (reasons[c.why] ?? 0) + 1;
            continue;
          }
          const centre = frameCell(f, (o.w - 1) / 2, 1);
          const cost = c.cost + 0.5 * Math.hypot(centre.x - target.x, centre.z - target.z) + Math.abs(y + 1 - target.y);
          if (!best || cost < best.cost) best = { ...c, cost };
        }
      }
    }
  if (best) return { site: best };
  const top = Object.entries(reasons).sort((a, b) => b[1] - a[1]);
  return { why: top.length ? top.slice(0, 3).map(([w, n]) => `${w} (${n})`).join(', ') : 'no floor in reach of that height', reasons };
}

/** Track RF31: the search for the nearest site outside a build, said as a hint when the target is inside one (blocks). */
export const HINT_RADIUS = 12;

/**
 * Track RF31: the target (a feet cell) stands inside a build, in words (`a built roof over it`, `a built floor with
 * built walls round it`), else undefined. A built block over its column up to ROOF_UP is a roof; a built floor under
 * it (or a built block in its own cell: a carpet, a slab) with a built block at the feet's or the head's height on each
 * of the four sides within SITE_RADIUS is a room without a roof. A place on natural ground with no roof over it is not
 * inside a build, whatever stands round it: the search goes on there as before. Cells not loaded count as nothing.
 */
export function insideBuild(read: FrameRead, t: Vec3): string | undefined {
  const built = (p: Vec3): boolean => {
    const b = read(p);
    return !!b && isProtected(b.name);
  };
  for (let dy = 1; dy <= ROOF_UP; dy++) if (built({ x: t.x, y: t.y + dy, z: t.z })) return 'a built roof over it';
  if (!built({ x: t.x, y: t.y - 1, z: t.z }) && !built(t)) return undefined;
  for (const [dx, dz] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const) {
    let wall = false;
    for (let s = 1; s <= SITE_RADIUS && !wall; s++) for (let dy = 0; dy <= 1 && !wall; dy++) wall = built({ x: t.x + dx * s, y: t.y + dy, z: t.z + dz * s });
    if (!wall) return undefined;
  }
  return 'a built floor with built walls round it';
}

/** Track RF31: the cell a `!portal build x y z` names for the frame `f` (its middle column, the inside's lowest cell). */
export function siteTarget(f: Pick<Frame, 'origin' | 'axis' | 'w'>): Vec3 {
  return frameCell(f, Math.floor((f.w - 1) / 2), 1);
}

/** Is this cell a portal block. */
const isPortal =(b: FrameBlock | undefined): boolean => b?.name === 'portal';

/** The portal blocks of a frame are all there (lit). */
export function isLit(read: FrameRead, f: Pick<Frame, 'origin' | 'axis' | 'w' | 'h'>): boolean {
  return insideCells(f).every((c) => isPortal(read(c)));
}

// ---- the arrival side ------------------------------------------------------------------------------

/** What makes the cells in front of an arrival portal a place to stand: blocks dug, floors placed, on one side. */
export interface ArrivalFix {
  side: -1 | 1;
  digs: Vec3[];
  places: Vec3[];
}

/**
 * Track NP1: a portal whose lowest block is `base` with no cell to step out onto (the caller found none): for each side,
 * each column's front cell and the one over it are made open (a natural block dug: never obsidian, a portal, a built
 * block, one with a liquid beside it or sand or gravel over it) and its floor whole (a throwaway block into air, lava
 * or fire there; magma or another block with no whole top makes the side unfit). The side with the fewest changes;
 * undefined when neither side can be fixed.
 */
export function arrivalFix(read: FrameRead, base: Vec3): ArrivalFix | undefined {
  const alongX = read(base)?.states?.portal_axis !== 'z';
  const step = (p: Vec3, a: number, f: number, dy = 0): Vec3 => (alongX ? { x: p.x + a, y: p.y + dy, z: p.z + f } : { x: p.x + f, y: p.y + dy, z: p.z + a });
  const cols: Vec3[] = [base];
  for (let a = 1; a < 24 && isPortal(read(step(base, -a, 0))); a++) cols.unshift(step(base, -a, 0));
  for (let a = 1; a < 24 && isPortal(read(step(base, a, 0))); a++) cols.push(step(base, a, 0));
  const NEIGH = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
  ] as const;
  const digOk = (p: Vec3): boolean => {
    const b = read(p);
    if (!b || !natural(b) || isLiquidName(b.name)) return false;
    for (const [dx, dy, dz] of NEIGH) {
      const n = read({ x: p.x + dx, y: p.y + dy, z: p.z + dz });
      if (!n || isLiquidName(n.name)) return false;
    }
    const over = read({ x: p.x, y: p.y + 1, z: p.z });
    return !!over && !isGravityName(over.name);
  };
  let best: ArrivalFix | undefined;
  for (const side of [-1, 1] as const) {
    const digs: Vec3[] = [];
    const places: Vec3[] = [];
    let fit = true;
    for (const c of cols) {
      const floor = step(c, 0, side, -1);
      const feet = step(c, 0, side);
      const head = step(c, 0, side, 1);
      for (const p of [feet, head]) {
        const b = read(p);
        if (!b) fit = false;
        else if (open(b)) continue;
        else if (isLiquidName(b.name) || !digOk(p)) fit = false;
        else digs.push(p);
      }
      const fb = read(floor);
      if (!fb) fit = false;
      else if (fullBlock(fb)) continue;
      else if (open(fb) || isLiquidName(fb.name) || fb.name === 'fire' || fb.name === 'soul_fire') places.push(floor);
      else fit = false;
      if (!fit) break;
    }
    if (!fit || (!digs.length && !places.length)) continue;
    if (!best || digs.length + places.length < best.digs.length + best.places.length) best = { side, digs, places };
  }
  return best;
}
