// Where a crafting table may be set down next to the bot (docs/dev/early-game.md "Craft chains").
// The crafter used the shulker box's spot rule (skills/container/stash.ts boxSpots), whose lid needs an empty cell over
// the box: under a tree's leaves, or with leaf litter, flowers or a grass tuft that is not in the placer's replaceable
// list round the feet, no cell passed, and `!craft wooden_pickaxe` ended with "no free cell next to the bot for a
// crafting table" (measured on a fresh world: a bot by the trees it had just felled, every ring cell leaf litter or
// leaves, the cells farther out over leaf litter one lower). A table has no lid. The rule here:
//   - the ring cells round the feet (the box's 12, nearest first), at the feet's height;
//   - the cell empty, or a cover with no collision box that a hand clears at once (leaf litter, a flower, a tuft:
//     dug first, `cover` lists them), never a liquid, never a container or anything a click opens;
//   - a full solid top under it that is not a built block (the caller's `built` rule) and no container;
//   - not in the body.
// docs/dev/early-game.md "The iron age": with no such cell (a one-wide tunnel by the furnace it has just set down,
// measured on a fresh world: `craft: no free cell next to the bot for a crafting table` after the smelt), a side cell of
// natural stone or dirt that a carried tool harvests (the caller's `dig` rule) is dug first: not a falling block, none
// over it, no liquid next to it, a full top under it. Last in the list.
import type { BlockInfo, ItemStack, Vec3 } from '../../world/types.ts';
import { blockMining, toolOf } from '../../data/mining.ts';
import { canHarvest } from '../dig/breakTime.ts';
import { isInteractive, REPLACEABLE } from '../place/place.ts';

/** does a carried tool (or the hand) harvest `block`? (The dug-wall table spot's `dig` rule.) */
export function canHarvestCarried(slots: readonly (ItemStack | null | undefined)[], block: string): boolean {
  const m = blockMining(block);
  if (!m) return false;
  if (canHarvest(m, null)) return true;
  for (let i = 0; i < Math.min(slots.length, 36); i++) {
    const s = slots[i];
    if (s && canHarvest(m, toolOf(s.name))) return true;
  }
  return false;
}

const RING: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
  [2, 0],
  [-2, 0],
  [0, 2],
  [0, -2],
];

export interface TableSpot {
  p: Vec3;
  /** A cover to dig before placing (leaf litter, a flower), else undefined. */
  cover?: string;
  /** a solid block to dig first (no free cell round the feet), else undefined. */
  dig?: string;
}

/** Natural blocks a wall cell may be dug out of for a table. */
const DIGGABLE = /^(stone|deepslate|cobbled_deepslate|cobblestone|andesite|diorite|granite|tuff|calcite|dirt|coarse_dirt|grass_block|rooted_dirt|netherrack|.*_terracotta|terracotta|sandstone|red_sandstone)$/;
const falls = (n: string): boolean => /sand$|gravel|concrete_powder|anvil|pointed_dripstone|scaffolding/.test(n) && !n.endsWith('sandstone');

const liquid = (n: string): boolean => n.includes('water') || n.includes('lava');

/** Empty for a placement: air or the placer's replaceable plants. */
function free(b: BlockInfo): boolean {
  return b.name !== 'unknown' && b.boxes.length === 0 && (b.name === 'air' || REPLACEABLE.has(b.name)) && !liquid(b.name);
}

/** A cover a hand clears at once: no collision box, not liquid, not replaceable already, nothing a click opens. */
export function clearableCover(b: BlockInfo | undefined): boolean {
  if (!b || b.name === 'unknown' || b.boxes.length > 0 || liquid(b.name) || isInteractive(b.name)) return false;
  if (b.name === 'air' || REPLACEABLE.has(b.name)) return false;
  return /litter|petals|flower|tulip|poppy|dandelion|orchid|allium|azure_bluet|daisy|cornflower|lily_of_the_valley|bush|grass|fern|sapling|mushroom|torchflower|wildflowers|moss_carpet|leaf/.test(b.name) && !b.name.endsWith('_leaves');
}

function fullTop(b: BlockInfo | undefined): boolean {
  if (!b || !b.solid || isInteractive(b.name) || b.name.endsWith('shulker_box')) return false;
  return b.boxes.some((x) => x[0] <= 0 && x[2] <= 0 && x[3] >= 1 && x[5] >= 1 && x[4] >= 1);
}

/** Track RF52: how far from the feet (blocks, across) `tableSpotsNear` looks for a cell to walk to. */
export const TABLE_SPOT_NEAR = 6;

/** The ring's rule for one cell: a spot (free, or under a cover a hand clears) and its order key, or undefined. */
function spotAt(blockAt: (p: Vec3) => BlockInfo | undefined, p: Vec3, feet: Vec3, built: (name: string) => boolean, builtFloor: boolean): { s: TableSpot; d: number } | undefined {
  const here = blockAt(p);
  if (!here) return undefined;
  const isFree = free(here);
  if (!isFree && !clearableCover(here)) return undefined;
  const below = blockAt({ ...p, y: p.y - 1 });
  if (!fullTop(below) || (!builtFloor && built(below!.name))) return undefined;
  // not in the body (1.8 high: a cell one up beside the feet may hold the head)
  if (feet.x + 0.3 > p.x && feet.x - 0.3 < p.x + 1 && feet.z + 0.3 > p.z && feet.z - 0.3 < p.z + 1 && p.y + 1 > feet.y && p.y < feet.y + 1.8) return undefined;
  const d = Math.hypot(p.x + 0.5 - feet.x, p.z + 0.5 - feet.z) + (isFree ? 0 : 10);
  return { s: isFree ? { p } : { p, cover: here.name }, d };
}

/**
 * Cells next to the feet a crafting table may go, free ones first, then those under a cover (nearest first in each).
 * Track RF52: `o.builtFloor`, the last tier with nothing else near (a room floored with planks all round, Realm check
 * 48): the ring's cells on a built floor too (the table is set down on it and picked up again; nothing dug).
 */
export function tableSpots(blockAt: (p: Vec3) => BlockInfo | undefined, feet: Vec3, built: (name: string) => boolean = () => false, dig?: (name: string) => boolean, o: { builtFloor?: boolean } = {}): TableSpot[] {
  const f = { x: Math.floor(feet.x), y: Math.floor(feet.y + 1e-6), z: Math.floor(feet.z) };
  const out: { s: TableSpot; d: number }[] = [];
  for (const [dx, dz] of RING) {
    const s = spotAt(blockAt, { x: f.x + dx, y: f.y, z: f.z + dz }, feet, built, o.builtFloor === true);
    if (s) out.push(s);
  }
  if (o.builtFloor) return out.sort((a, b) => a.d - b.d).map((x) => x.s);
  if (out.length === 0 && dig) {
    // a side cell dug out (the four sides only: the body reaches them)
    for (const [dx, dz] of RING.slice(0, 4)) {
      const p = { x: f.x + dx, y: f.y, z: f.z + dz };
      const here = blockAt(p);
      if (!here || !here.solid || !DIGGABLE.test(here.name) || built(here.name) || !dig(here.name)) continue;
      const above = blockAt({ ...p, y: p.y + 1 });
      if (!above || above.name === 'unknown' || falls(above.name) || liquid(above.name)) continue;
      const below = blockAt({ ...p, y: p.y - 1 });
      if (!fullTop(below) || built(below!.name)) continue;
      const near = [
        [1, 0, 0],
        [-1, 0, 0],
        [0, 0, 1],
        [0, 0, -1],
        [0, -1, 0],
      ].map(([a, b, c]) => blockAt({ x: p.x + a!, y: p.y + b!, z: p.z + c! }));
      if (near.some((b) => !b || b.name === 'unknown' || liquid(b.name))) continue;
      out.push({ s: { p, dig: here.name }, d: 20 + Math.hypot(p.x + 0.5 - feet.x, p.z + 0.5 - feet.z) });
    }
  }
  return out.sort((a, b) => a.d - b.d).map((o) => o.s);
}

/**
 * Track RF52 (Realm check 48: a storage room floored with planks, every ring cell over a built block, `no free cell next
 * to the bot for a crafting table`): cells past the ring within TABLE_SPOT_NEAR across, at the feet's height or one
 * up or down, by the ring's rule (free or under a cover a hand clears, a full natural top under it), nearest first. The
 * crafter walks to each (a near way) and sets the table down from there.
 */
export function tableSpotsNear(blockAt: (p: Vec3) => BlockInfo | undefined, feet: Vec3, built: (name: string) => boolean = () => false, radius = TABLE_SPOT_NEAR): TableSpot[] {
  const f = { x: Math.floor(feet.x), y: Math.floor(feet.y + 1e-6), z: Math.floor(feet.z) };
  const ring = new Set(RING.map(([dx, dz]) => `${dx},${dz}`));
  const out: { s: TableSpot; d: number }[] = [];
  for (let dx = -radius; dx <= radius; dx++)
    for (let dz = -radius; dz <= radius; dz++) {
      if (Math.hypot(dx, dz) > radius + 0.5) continue;
      for (const dy of [0, 1, -1]) {
        if (dy === 0 && (ring.has(`${dx},${dz}`) || (dx === 0 && dz === 0))) continue;
        const s = spotAt(blockAt, { x: f.x + dx, y: f.y + dy, z: f.z + dz }, feet, built, false);
        if (s) out.push({ s: s.s, d: s.d + Math.abs(dy) });
      }
    }
  return out.sort((a, b) => a.d - b.d).map((o) => o.s);
}
