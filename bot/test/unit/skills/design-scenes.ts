// decision 0170: the three sites `!design` was measured on (a house on flat ground, an underground house in stone, a
// bridge over a gap with the carried blocks only), as block worlds the unit tests read; the recorded answers in
// fixtures/design/ were made on these same sites (the prompt is the one these functions build), so a test replays
// the real answer through the whole chain: parse, place, check, save.
import { readFileSync } from 'node:fs';
import type { BlockInfo } from '../../../src/world/types.ts';
import type { Cell } from '../../../src/skills/build/types.ts';
import { billOf } from '../../../src/skills/build/bill.ts';
import { blockSchema } from '../../../src/skills/build/formats/java.ts';
import { RecipeIndex, type CraftingDataPacket } from '../../../src/skills/craft/recipes.ts';
import { billShort, carriedShort, checkDesign, type CheckResult } from '../../../src/skills/build/design/check.ts';
import { CARRIED_ONLY_RE } from '../../../src/chat/commands-design.ts';
import type { PlacedDesign } from '../../../src/skills/build/design/answer.ts';
import { DESIGN_KINDS, materialsText, requestText } from '../../../src/skills/build/design/prompt.ts';
import { readSite, sitePlanFor, siteText, type SiteReader, type SiteSlice } from '../../../src/skills/build/design/site.ts';
import { viewCardinal } from '../../../src/skills/build/states.ts';

const FULL = [[0, 0, 0, 1, 1, 1]] as const;
const SOFT = /^(air|water|lava|short_grass)$/;

export function info(name: string): BlockInfo {
  return { name, stateId: -1, states: {}, hardness: SOFT.test(name) ? 0 : 1, solid: !SOFT.test(name), boxes: SOFT.test(name) ? [] : FULL };
}

/** A block world from a column rule, with cells set over it. */
export class SceneWorld implements SiteReader {
  readonly cells = new Map<string, string>();
  readonly at: (x: number, y: number, z: number) => string | undefined;
  constructor(at: (x: number, y: number, z: number) => string | undefined) {
    this.at = at;
  }
  blockAt(p: Cell): BlockInfo | undefined {
    const set = this.cells.get(`${p.x},${p.y},${p.z}`);
    const n = set ?? this.at(p.x, p.y, p.z);
    return n === undefined ? undefined : info(n);
  }
  set(p: Cell, name: string): void {
    this.cells.set(`${p.x},${p.y},${p.z}`, name);
  }
}

/** A cheap hash in 0..1 of a cell (the ores of the stone world). */
const noise = (x: number, y: number, z: number): number => {
  let h = (x * 374761393 + y * 668265263 + z * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

export interface Scene {
  name: string;
  world: SceneWorld;
  feet: Cell;
  yaw: number;
  words: string;
  carried: Map<string, number>;
  home: Map<string, number>;
}

/** The superflat the e2e servers run: grass at y -61, dirt to -63, bedrock at -64; the owner's feet at -60. */
export function flatHouse(): Scene {
  const world = new SceneWorld((_x, y) => (y >= -60 ? 'air' : y === -61 ? 'grass_block' : y >= -63 ? 'dirt' : y === -64 ? 'bedrock' : undefined));
  return {
    name: 'flat-house',
    world,
    feet: { x: 100, y: -60, z: 200 },
    yaw: 0, // facing south
    words: 'design a nice house',
    carried: new Map([['cobblestone', 128], ['oak_planks', 64], ['oak_log', 32], ['glass', 16], ['torch', 24], ['dirt', 40]]),
    home: new Map([['oak_log', 256], ['cobblestone', 640], ['sand', 64], ['stone_bricks', 128], ['spruce_planks', 96]]),
  };
}

/** Grass on dirt on stone with ores, an andesite seam and a small cave: an underground house is dug into it. */
export function stoneHouse(): Scene {
  const world = new SceneWorld((x, y, z) => {
    if (y >= 64) return 'air';
    if (y === 63) return 'grass_block';
    if (y >= 60) return 'dirt';
    if (y <= 0) return 'bedrock';
    // a small air pocket (a cave) away from the owner
    if (Math.hypot(x - 128, y - 50, z - 214) < 2.6) return 'air';
    if (y >= 54 && y <= 56 && x >= 118 && x <= 124) return 'andesite';
    const r = noise(x, y, z);
    if (r < 0.012) return 'coal_ore';
    if (r < 0.018 && y < 56) return 'iron_ore';
    return 'stone';
  });
  return {
    name: 'stone-house',
    world,
    feet: { x: 110, y: 64, z: 200 },
    yaw: -90, // facing east
    words: 'design an underground house',
    carried: new Map([['cobblestone', 96], ['oak_planks', 48], ['torch', 32], ['stone_bricks', 64]]),
    home: new Map([['oak_log', 128], ['cobblestone', 512], ['glass', 32]]),
  };
}

/** Two grass plateaus with a ravine 9 wide between them, water at its bottom: a bridge from the carried blocks only. */
export function gapBridge(): Scene {
  const world = new SceneWorld((x, y) => {
    const ravine = x >= 106 && x <= 114;
    const top = ravine ? 52 : 63;
    if (ravine && y === 52) return 'water';
    if (y > top) return 'air';
    if (y === top) return ravine ? 'stone' : 'grass_block';
    if (y >= top - 3 && !ravine) return 'dirt';
    if (y <= 0) return 'bedrock';
    return 'stone';
  });
  // (the ravine's floor: stone at 51, the water over it)
  return {
    name: 'gap-bridge',
    world,
    feet: { x: 102, y: 64, z: 200 },
    yaw: -90, // facing east, across the ravine
    words: 'design a bridge across this gap using only the block types in your inventory',
    carried: new Map([['cobblestone', 192], ['oak_planks', 96], ['oak_fence', 24], ['torch', 16], ['stone_bricks', 64], ['oak_slab', 32]]),
    home: new Map([['oak_log', 128]]),
  };
}

/** decision 0170 addendum 2: `!design bridge`'s scene. A gap 20 wide (x 105..124) down to stone at 50, the far bank 3 higher (x 125 on at 66); loaded within z 150..260. */
/**
 * A gap 20 wide (x 105 to 124) and 13 deep across a line along x at z 200, the far bank 3 higher; a ramp of stone
 * climbs out of it south of the line (z 203 to 215) unless `closed` (a pit no walk leaves); `floor` the gap's floor (y 50).
 */
export function gapWorld(o: { water?: boolean; unloadedFrom?: number; closed?: boolean; floor?: number } = {}): SceneWorld {
  return new SceneWorld((x, y, z) => {
    if (o.unloadedFrom !== undefined && x >= o.unloadedFrom) return undefined;
    const top = x >= 125 ? 66 : 63;
    if (z <= 150 || z >= 260) return y > top ? 'air' : 'stone';
    const floor = !o.closed && z >= 203 ? Math.min(63, 50 + (z - 202)) : (o.floor ?? 50);
    if (x >= 105 && x <= 124) return y <= floor ? 'stone' : o.water && y <= 52 ? 'water' : 'air';
    if (y > top) return 'air';
    return y === top ? 'grass_block' : y > 55 ? 'dirt' : 'stone';
  });
}

/** decision 0170 addendum 5: a cell's hash in 0..1 (the hills' trees). */
const cellHash = (x: number, z: number): number => {
  let h = (Math.imul(x, 374761393) + Math.imul(z, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
/** The hills' grass top at a column (a lake's sand under y 60). */
export const hillTop = (x: number, z: number): number => 64 + Math.round(7 * Math.sin(x / 23) + 5 * Math.cos(z / 17) + 3 * Math.sin((x + z) / 9));
const HILL_WATER = 60;
const trunkAt = (x: number, z: number): boolean => cellHash(x, z) < 0.012 && hillTop(x, z) > HILL_WATER && !(x > 1040 && x < 1060 && z > 1040 && z < 1060);

/**
 * decision 0170 addendum 5: a large site's world (the real castle calls were made on it): rolling hills of grass, dirt
 * and stone, a lake to y 60, trees 5 tall with crowns, a player's hut of planks at x and z 1045 to 1050. The owner
 * stands at x 1000 z 1000.
 */
export function hillsWorld(): SceneWorld {
  return new SceneWorld((x, y, z) => {
    const top = hillTop(x, z);
    if (y <= top) return y === top ? (top <= HILL_WATER ? 'sand' : 'grass_block') : y > top - 4 ? 'dirt' : 'stone';
    if (y <= HILL_WATER) return 'water';
    if (x >= 1045 && x <= 1050 && z >= 1045 && z <= 1050 && y <= top + 4 && (x === 1045 || x === 1050 || z === 1045 || z === 1050 || y === top + 4)) return 'oak_planks';
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        const tx = x - dx;
        const tz = z - dz;
        if (!trunkAt(tx, tz)) continue;
        const base = hillTop(tx, tz) + 1;
        if (dx === 0 && dz === 0 && y >= base && y < base + 5) return 'oak_log';
        if (y >= base + 3 && y <= base + 6 && Math.abs(dx) + Math.abs(dz) <= (y === base + 6 ? 1 : 3)) return 'oak_leaves';
      }
    }
    return 'air';
  });
}

export const SCENES ={ 'flat-house': flatHouse, 'stone-house': stoneHouse, 'gap-bridge': gapBridge } as const;

const fx = JSON.parse(readFileSync(new URL('../fixtures/crafting-data-build-1.26.60.json', import.meta.url), 'utf8')) as CraftingDataPacket & { items: Record<string, string> };
export const recipes = new RecipeIndex((id) => fx.items[String(id)]);
recipes.handle(fx);

/** What the bot gets itself of DESIGN_KINDS on the recorded recipes (BuildController.canGet's rule). */
export function canGetOf(items: readonly string[]): string[] {
  return items.filter((item) => billOf({ need: new Map([[item, 64]]), loose: new Map(), recipes, furnaceNear: true }).cannot.length === 0);
}

/** The prompt `!design` sends for a scene (commands-design.ts builds it the same way) and the checks it runs. */
export function scenePrompt(s: Scene): { slice: SiteSlice; materials: string; request: string; carriedOnly: boolean; check: (p: PlacedDesign) => CheckResult } {
  const plan = sitePlanFor(s.words);
  const slice = readSite(s.world, s.feet, viewCardinal(s.yaw), plan);
  const schema = blockSchema();
  const carriedOnly = CARRIED_ONLY_RE.test(s.words);
  const canGet = carriedOnly ? [] : canGetOf(DESIGN_KINDS.filter((k) => (!schema || schema.has(k)) && !s.carried.has(k) && !s.home.has(k)));
  const materials = materialsText({ carried: s.carried, home: s.home, canGet, carriedOnly });
  const request = requestText(siteText(slice), s.words);
  const check = (p: PlacedDesign) =>
    checkDesign(p, {
      slice,
      schema,
      bill: (need) => (carriedOnly ? carriedShort(need, s.carried) : billShort(billOf({ need, loose: s.carried, home: s.home, recipes, furnaceNear: true }))),
    });
  return { slice, materials, request, carriedOnly, check };
}
