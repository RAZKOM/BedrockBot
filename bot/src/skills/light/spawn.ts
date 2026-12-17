// Track LT1 (docs/light.md, decision 0175): where an overworld hostile can spawn. A cell is spawnable when a mob can
// stand in it (its feet cell and the cell over it hold no collision box and no liquid) on a floor with a whole top
// face that mobs spawn on, and dark: its block light at most SPAWN_RULE.maxBlockLight (by day the sky must be dark
// too). The rule was measured on BDS (docs/light.md "Measured on BDS"), not taken from Java.
import type { Vec3 } from '../../world/types.ts';
import type { BlockAt, LightBlock, LightGrid } from './model.ts';

/**
 * The light rule of overworld hostiles (zombies, skeletons, creepers, spiders, witches), measured on BDS 1.26.65 with
 * truth:spawnlog (docs/light.md "The spawn rule"): 110 natural hostile spawns by day and 1 627 by night (slimes and
 * endermen apart), every one at block light 0 (none within 13 blocks of the torches of a dark room and an open yard);
 * at night in the open too (the sky light reads 4 at midnight), by day only under a roof (sky light 0). The day's sky limit between 0 and
 * 15 was not measured: 7 is Java's, used only for the preview's "dark by day too".
 */
export const SPAWN_RULE = Object.freeze({
  /** A hostile spawns only where the block light is at most this. */
  maxBlockLight: 0,
  /** By day a hostile spawns only where the sky light is at most this (under a roof, in a cave). */
  maxSkyLightDay: 7,
});

/** The block light a cell needs to be safe from hostile spawns (day and night). */
export const SAFE_LIGHT = SPAWN_RULE.maxBlockLight + 1;

const bare = (n: string): string => (n.startsWith('minecraft:') ? n.slice(10) : n);
const LIQUID = /(^|_)(water|lava)$/;

/** Floors mobs never spawn on though their top is whole (the game's own: barriers, the border blocks). */
export const NO_SPAWN_FLOOR: ReadonlySet<string> = new Set(['barrier', 'invisible_bedrock', 'border_block', 'allow', 'deny', 'light_block']);
/** Name patterns of floors mobs never spawn on: measured on BDS (glass, leaves, upside-down stairs: none in 75 cells each). */
export const NO_SPAWN_FLOOR_RE = /(glass|leaves|_stairs)$/;
/** A floor's top this high or more counts as whole for a spawn (farmland, a path, soul sand and mud: 0.875 to 0.94). */
export const SPAWN_TOP_MIN = 0.875;

/** The block's top face is whole: a collision box that covers the cell's whole top at its top (`min`: or that high). */
export function wholeTop(b: Pick<LightBlock, 'boxes'> | undefined, min = 0.999): boolean {
  if (!b) return false;
  return b.boxes.some((x) => x[0] <= 0.001 && x[2] <= 0.001 && x[3] >= 0.999 && x[5] >= 0.999 && x[4] >= min);
}

/** A mob can be in this cell: no collision box, no liquid. */
export function openCell(b: Pick<LightBlock, 'name' | 'boxes'> | undefined): boolean {
  if (!b) return false;
  return b.boxes.length === 0 && !LIQUID.test(bare(b.name)) && bare(b.name) !== 'bubble_column';
}

/**
 * A floor mobs spawn on: its top whole (a block, a top slab, ice; farmland, a path, soul sand and mud too, though not
 * measured: counted so they get light), not glass, leaves or stairs.
 */
export function spawnFloor(b: LightBlock | undefined): boolean {
  if (!b || !wholeTop(b, SPAWN_TOP_MIN)) return false;
  const n = bare(b.name);
  return !NO_SPAWN_FLOOR.has(n) && !NO_SPAWN_FLOOR_RE.test(n);
}

/** A hostile could spawn in feet cell `p` if it were dark enough: a spawn floor under it and room for a mob 2 high. */
export function spawnSpot(blockAt: BlockAt, p: Vec3): boolean {
  return spawnFloor(blockAt({ x: p.x, y: p.y - 1, z: p.z })) && openCell(blockAt(p)) && openCell(blockAt({ x: p.x, y: p.y + 1, z: p.z }));
}

/** Dark enough for a hostile at night (block light only) or by day (the sky dark as well). */
export function darkFor(blockLight: number, skyLight: number, time: 'night' | 'day'): boolean {
  if (blockLight > SPAWN_RULE.maxBlockLight) return false;
  return time === 'night' || skyLight <= SPAWN_RULE.maxSkyLightDay;
}

/** The spawn spots of `box` whose light in `g` lets a hostile spawn (at night: `day` counts those by day too). */
export function darkSpots(blockAt: BlockAt, g: LightGrid, box: { min: Vec3; max: Vec3 }): { night: Vec3[]; day: number; spots: number } {
  const night: Vec3[] = [];
  let day = 0;
  let spots = 0;
  for (let y = box.min.y; y <= box.max.y; y++)
    for (let z = box.min.z; z <= box.max.z; z++)
      for (let x = box.min.x; x <= box.max.x; x++) {
        const p = { x, y, z };
        if (!spawnSpot(blockAt, p)) continue;
        spots++;
        const bl = g.blockAt(p);
        const sk = g.skyAt(p);
        if (darkFor(bl, sk, 'night')) night.push(p);
        if (darkFor(bl, sk, 'day')) day++;
      }
  return { night, day, spots };
}
