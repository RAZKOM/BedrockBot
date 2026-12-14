// Track RF22 (F4), docs/dev/survival.md "Out of a block the body is inside": the body inside a full block (a teleport into
// a hillside, falling sand or gravel landed on it, a block a piston pushed or a player placed into it) suffocates: the
// server deals the in-wall damage (`suffocation`, 1 every 10 ticks before armour) while the eyes are in it. On the Realm
// a `/tp` into a dirt hillside cost 0.7 every 0.5 s for 15 s and the bot died idle, a pickaxe in its hand: only a goto
// freed a body (nav/navigator.ts digInside: no start node, the block dug under the dig way's rules), and nothing walked.
// Pure rules here; the process that acts (first, above every other) is tasks/process/inwall.ts.
//
//   insideCells  the cells whose collision boxes the body's box is inside (overlaps, not a floor stood on), the eye's
//                cell first (the one that hurts), then down to the feet
//   stepOut      a cell beside the body (the four sides) its box fits into at the feet's height, with no liquid or
//                hazard, ground within INWALL_DROP under it: a walk of a block by hand leaves the block (a box the body is
//                already inside does not stop a move: input/physics.ts clipAxis)
//   digOk        a block the escape may dig: no lava beside it, nothing unbreakable (a built block too, when no step
//                leads out: the body's life first)
import type { Vec3 } from '../../connection/types.ts';
import type { Box } from '../../world/types.ts';
import { PHYSICS } from '../input/physics.ts';

/** The cells the escape reads (the navigator's grid satisfies it: nav/grid.ts cls). */
export interface InWallGrid {
  cls(x: number, y: number, z: number): { name: string; boxes: readonly Box[]; liquid?: string | undefined; danger?: boolean; gravity?: boolean } | undefined;
}

/** One cell the body is inside. */
export interface InsideCell {
  x: number;
  y: number;
  z: number;
  name: string;
  /** The eyes are in this cell (the one the server's in-wall damage comes from). */
  eye: boolean;
}

/** A drop of at most this many blocks under a cell beside the body is a step out (no fall damage under 3.5). */
export const INWALL_DROP = 3;

const E = 1e-3;
const HALF = PHYSICS.width / 2;

/** The body's box with its feet at `p` (`height` the pose's: standing 1.8). */
function bodyBox(p: Vec3, height: number = PHYSICS.height): [number, number, number, number, number, number] {
  return [p.x - HALF, p.y, p.z - HALF, p.x + HALF, p.y + height, p.z + HALF];
}

/** Box `b` (block-local) of cell (x, y, z) overlaps the body box `a` by more than E on every axis. */
function overlaps(a: readonly [number, number, number, number, number, number], b: Box, x: number, y: number, z: number): boolean {
  return b[0] + x < a[3] - E && b[3] + x > a[0] + E && b[1] + y < a[4] - E && b[4] + y > a[1] + E && b[2] + z < a[5] - E && b[5] + z > a[2] + E;
}

/**
 * The cells the body with its feet at `p` is inside: a collision box of the cell overlaps the body's box (a floor under
 * the feet only touches it: no overlap). The eye's cell first, then the others from the top down. Liquids and unknown
 * cells are none.
 */
export function insideCells(grid: InWallGrid, p: Vec3, height: number = PHYSICS.height): InsideCell[] {
  const a = bodyBox(p, height);
  const eyeY = Math.floor(p.y + Math.min(PHYSICS.eyeHeight, height - 0.1));
  const out: InsideCell[] = [];
  for (let y = Math.floor(a[4] - E); y >= Math.floor(a[1] + E); y--) {
    for (let x = Math.floor(a[0] + E); x <= Math.floor(a[3] - E); x++) {
      for (let z = Math.floor(a[2] + E); z <= Math.floor(a[5] - E); z++) {
        const c = grid.cls(x, y, z);
        if (!c || c.liquid || c.boxes.length === 0) continue;
        if (!c.boxes.some((b) => overlaps(a, b, x, y, z))) continue;
        out.push({ x, y, z, name: c.name, eye: y === eyeY && x === Math.floor(p.x) && z === Math.floor(p.z) });
      }
    }
  }
  // the eye's cell first (the hurt), then the rest top down (the loop's order)
  return out.sort((u, v) => Number(v.eye) - Number(u.eye));
}

/** The four sides, in a fixed order (east, west, south, north). */
const SIDES: readonly [number, number][] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/**
 * A cell beside the body (the four sides of the cell its feet are in) that the body's box fits into at the feet's
 * height: no box there, no liquid or hazard in its cells, and ground within INWALL_DROP under it (no lava, no hazard on
 * it); the one with the least drop first. Undefined: none.
 */
export function stepOut(grid: InWallGrid, p: Vec3, height: number = PHYSICS.height): Vec3 | undefined {
  const fx = Math.floor(p.x);
  const fz = Math.floor(p.z);
  const fy = Math.floor(p.y + E);
  let best: { p: Vec3; drop: number } | undefined;
  for (const [dx, dz] of SIDES) {
    const x = fx + dx;
    const z = fz + dz;
    const at = { x: x + 0.5, y: p.y, z: z + 0.5 };
    const a = bodyBox(at, height);
    let free = true;
    for (let y = Math.floor(a[1] + E); y <= Math.floor(a[4] - E) && free; y++) {
      const c = grid.cls(x, y, z);
      if (!c || c.liquid || c.danger || c.boxes.some((b) => overlaps(a, b, x, y, z))) free = false;
    }
    if (!free) continue;
    // the ground under it: the first cell with a box, within INWALL_DROP (none: a long fall, no step)
    let drop: number | undefined;
    for (let d = 0; d <= INWALL_DROP; d++) {
      const c = grid.cls(x, fy - 1 - d, z);
      if (!c || c.liquid === 'lava') break;
      if (c.boxes.length > 0 || c.liquid) {
        if (!c.danger) drop = d; // (water breaks a fall too)
        break;
      }
    }
    if (drop === undefined) continue;
    if (!best || drop < best.drop) best = { p: { x, y: fy, z }, drop };
  }
  return best?.p;
}

/**
 * Track RF23 (RC23 F3): a block that can fall into the cell at the eyes once it is free: the eye's own block falls (sand
 * over sand), or the one over it does (sand over a dirt cell). The escape's line then waits for the eyes to stay free.
 */
export function fallsOnEye(grid: InWallGrid, eye: Pick<InsideCell, 'x' | 'y' | 'z'>): boolean {
  return !!grid.cls(eye.x, eye.y, eye.z)?.gravity || !!grid.cls(eye.x, eye.y + 1, eye.z)?.gravity;
}

/** Unbreakable blocks (a dig that never ends). */
const UNBREAKABLE = /^(minecraft:)?(bedrock|barrier|end_portal_frame|command_block|chain_command_block|repeating_command_block|structure_block|jigsaw|light_block|border_block|allow|deny|reinforced_deepslate|end_gateway|end_portal|portal)$/;

/**
 * A block the escape may dig (`c` the cell inside): not unbreakable, no lava in the six cells round it (an opening onto
 * lava is worse than the wall). A built block is dug too (the step out was looked for first): the body's life first.
 */
export function digOk(grid: InWallGrid, c: Pick<InsideCell, 'x' | 'y' | 'z' | 'name'>): boolean {
  if (UNBREAKABLE.test(c.name)) return false;
  for (const [dx, dy, dz] of [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
  ] as const) {
    if (grid.cls(c.x + dx, c.y + dy, c.z + dz)?.liquid === 'lava') return false;
  }
  return true;
}
