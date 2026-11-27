// Track B11 (decision 0136, docs/build.md "Blocks nothing holds"): the blocks of a structure file that the file hangs
// on nothing the builder can click. A file made with creative tools may hold blocks no survival placement gives: a
// button on a flower pot, a sign on a cauldron, two end rods that hold each other, a carpet on a crafter. The planner
// found no click for them section after section and they ended the build as skipped cells; they are refused before
// anything is planned instead, each with its reason, like the builder's other refusals (the plan line lists them, the
// bill does not fetch them).
//
// The rule, for a block that one face holds (states.ts ClickNeed.faces of length one: a wall sign, a button, a torch,
// an end rod, a lantern; and what lies on a floor: a carpet, a pressure plate, a rail, a flower pot), with its holder
// the cell behind that face:
//   - the holder is a block of the file the builder never clicks (place.ts isInteractive: a click opens or uses it;
//     BOXLESS: it has no face to click): refused, whatever the block is;
//   - the block falls without its holder (ClickNeed.realSupport) and the file has nothing there, inside its own box, or
//     only a block that is itself refused: refused. A holder outside the file's box is the world's: the planner looks;
//   - two such blocks that hold each other: both refused.
// A block that only needs a face to click (no realSupport) and has no holder is not refused: the planner gives it a
// scaffold block to click.
import { isInteractive } from '../place/place.ts';
import { DIR_VEC, resolveBlocks, type Placement, type Resolved } from './states.ts';
import { blockId, key, type BuildBlock, type BuildSpec, type Cell } from './types.ts';

/** Blocks with no collision box (no face a placement clicks) that a file may still hang something on. */
const BOXLESS = /(^|_)(tripwire_hook|torch|redstone_wire|rail|pressure_plate|wall_sign|standing_sign|banner|lever|sapling|ladder)$|^(trip_wire|tripwire|vine|glow_lichen|sculk_vein|snow_layer|short_grass|tall_grass|fern|large_fern|dandelion|poppy)$/;

/** The builder never clicks `name` to place against it. */
export function neverClicked(name: string): boolean {
  const n = blockId(name);
  return isInteractive(n) || BOXLESS.test(n);
}

export interface Unheld {
  block: BuildBlock;
  reason: string;
}

/** The cell behind the one face a placement is clicked on, or undefined when several faces do. */
function holderOf(pos: Cell, pl: Placement): Cell | undefined {
  if (pl.need.faces.length !== 1) return undefined;
  const d = DIR_VEC[pl.need.faces[0]!];
  return { x: pos.x - d.x, y: pos.y - d.y, z: pos.z - d.z };
}

/**
 * The blocks of `blocks` (a whole structure, never a part of one: a holder may lie in another part) that nothing holds,
 * with why (the file comment). `resolved`: resolveBlocks(blocks) when the caller has it.
 */
export function unheld(blocks: readonly BuildBlock[], resolved: Resolved = resolveBlocks(blocks)): Unheld[] {
  if (blocks.length === 0) return [];
  const min = { x: Infinity, y: Infinity, z: Infinity };
  const max = { x: -Infinity, y: -Infinity, z: -Infinity };
  const at = new Map<string, BuildBlock>();
  for (const b of blocks) {
    at.set(key(b.pos), b);
    min.x = Math.min(min.x, b.pos.x);
    min.y = Math.min(min.y, b.pos.y);
    min.z = Math.min(min.z, b.pos.z);
    max.x = Math.max(max.x, b.pos.x);
    max.y = Math.max(max.y, b.pos.y);
    max.z = Math.max(max.z, b.pos.z);
  }
  const inBox = (c: Cell) => c.x >= min.x && c.x <= max.x && c.y >= min.y && c.y <= max.y && c.z >= min.z && c.z <= max.z;
  const gone = new Map<string, string>();
  for (const r of resolved.refused) gone.set(key(r.block.pos), blockId(r.block.name));
  const cellAt = new Map(resolved.cells.map((c) => [key(c.block.pos), c] as const));
  const out = new Map<string, Unheld>();
  const refuse = (c: (typeof resolved.cells)[number], reason: string): void => {
    out.set(key(c.block.pos), { block: c.block, reason });
  };
  // to a fixed point: a block refused here holds nothing either
  for (let changed = true; changed; ) {
    changed = false;
    for (const c of resolved.cells) {
      const k = key(c.block.pos);
      if (out.has(k)) continue;
      const h = holderOf(c.block.pos, c.placement);
      if (!h) continue;
      const hk = key(h);
      const hb = at.get(hk);
      const before = out.size;
      if (hb && !gone.has(hk) && !out.has(hk)) {
        if (neverClicked(hb.name)) refuse(c, `on ${blockId(hb.name)}, which the builder never clicks`);
        else if (c.placement.need.realSupport) {
          // two blocks that hold each other
          const other = cellAt.get(hk);
          const back = other?.placement.need.realSupport ? holderOf(other.block.pos, other.placement) : undefined;
          if (other && back && key(back) === k) {
            refuse(c, `it hangs on ${blockId(hb.name)}, which hangs on it`);
            refuse(other, `it hangs on ${blockId(c.block.name)}, which hangs on it`);
          }
        }
      } else if (c.placement.need.realSupport && inBox(h)) {
        const was = gone.get(hk) ?? (out.has(hk) ? blockId(out.get(hk)!.block.name) : undefined);
        refuse(c, was ? `it hangs on ${was}, which is refused` : 'it hangs on nothing in the file');
      }
      if (out.size !== before) changed = true;
    }
  }
  return [...out.values()];
}

/**
 * `spec` (a whole structure file's build) without the blocks nothing holds (unheld): they are listed with the spec's
 * `refused` (the plan line says them, the bill leaves them out), with the second cells of two-cell blocks among them.
 */
export function withoutUnheld(spec: BuildSpec): BuildSpec {
  const resolved = resolveBlocks(spec.places);
  const list = unheld(spec.places, resolved);
  if (list.length === 0) return spec;
  const outKeys = new Set<string>();
  const byKey = new Map(resolved.cells.map((c) => [key(c.block.pos), c] as const));
  for (const u of list) {
    outKeys.add(key(u.block.pos));
    for (const e of byKey.get(key(u.block.pos))?.placement.extra ?? []) outKeys.add(key({ x: u.block.pos.x + e.offset.x, y: u.block.pos.y + e.offset.y, z: u.block.pos.z + e.offset.z }));
  }
  return { ...spec, places: spec.places.filter((b) => !outKeys.has(key(b.pos))), refused: [...(spec.refused ?? []), ...list.map((u) => ({ pos: { ...u.block.pos }, name: blockId(u.block.name), reason: u.reason }))] };
}
