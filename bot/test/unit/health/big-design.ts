// Track PV1: the largest design the panel shows (decision 0170 addendum 5: 256 across on a 256 x 256 slice), made as
// `!design` makes one (parse, place, check, save) on hills with caves, for the event-loop and cache tests.
import type { DesignFile } from '../../../src/skills/build/design/answer.ts';
import { parseAnswer, placeAnswer, siteGroups } from '../../../src/skills/build/design/answer.ts';
import { checkDesign } from '../../../src/skills/build/design/check.ts';
import { readSite, snapshotSite } from '../../../src/skills/build/design/site.ts';
import { saveSite, saveVersion } from '../../../src/skills/build/design/versions.ts';
import { SceneWorld } from '../skills/design-scenes.ts';

/** Hills with caves, ores and water (the ground of a 256 slice shows up to the view's cap). */
export function bigHills(): SceneWorld {
  const h = (x: number, z: number): number => 72 + Math.round(5 * Math.sin(x / 19) + 4 * Math.cos(z / 13));
  return new SceneWorld((x, y, z) => {
    const top = h(x, z);
    if (y > top) return 'air';
    if (y === top) return 'grass_block';
    if (y >= top - 3) return 'dirt';
    if ((x * 7 + y * 13 + z * 3) % 29 === 0) return 'air';
    if ((x + y * 5 + z * 11) % 37 === 0) return 'coal_ore';
    return y % 9 === 0 ? 'andesite' : 'stone';
  });
}

/**
 * A castle 240 across on a 256 x 256 slice (its ground levelled and footed): curtain walls, four towers, a keep with
 * floors, a roof, windows, wool banners, beds and lanterns (the kinds whose recipes the chain searched for seconds).
 * Over 150 000 blocks. Saved as version 1 of `name` in `dir`; returns the file.
 */
export function bigDesign(dir: string, name = 'citadel', world: SceneWorld = bigHills()): DesignFile {
  const feet = { x: 128, y: 73, z: 128 };
  const slice = readSite(world, feet, 'south', { kind: 'surface', side: 256, depth: 16, up: 96 });
  const wall = { mix: [['stone_bricks', 7], ['cobblestone', 2], ['andesite', 1], ['polished_andesite', 1]] };
  const program = {
    materials: { wall },
    parts: {
      tower: [
        { cylinder: [0, 0, 0, 20, 31, 20], block: '$wall', fill: 'walls', thick: 2 },
        { cylinder: [2, 0, 2, 18, 0, 18], block: 'spruce_planks', repeat: [4, 0, 8, 0] },
        { cone: [-1, 32, -1, 21, 52, 21], block: 'spruce_planks', fill: 'hollow' },
        { box: [10, 3, 0, 10, 5, 1], block: 'air', repeat: [4, 0, 8, 0] },
      ],
    },
    shapes: [
      { box: [8, 0, 8, 247, 0, 247], block: 'cobblestone' },
      { box: [8, 1, 8, 247, 18, 247], block: '$wall', fill: 'walls', thick: 3 },
      { cells: [[8, 19, 8]], block: 'stone_bricks', repeat: [120, 2, 0, 0], mirror: { z: [8, 247] } },
      { cells: [[8, 19, 10]], block: 'stone_bricks', repeat: [119, 0, 0, 2], mirror: { x: [8, 247] } },
      { part: 'tower', at: [0, 0, 0], ring: { around: [0, 0, 235, 235], count: 4 } },
      { box: [80, 1, 80, 176, 40, 176], block: '$wall', fill: 'hollow', thick: 2 },
      { box: [82, 10, 82, 174, 10, 174], block: 'oak_planks' },
      { box: [82, 20, 82, 174, 20, 174], block: 'spruce_planks' },
      { box: [82, 30, 82, 174, 30, 174], block: 'dark_oak_planks' },
      { roof: [78, 41, 78, 178, 178], style: 'hip', block: 'stone_brick_stairs' },
      { arch: [120, 1, 8, 135, 14, 10], block: 'air' },
      { box: [100, 11, 100, 100, 11, 160], block: 'white_wool' },
      { box: [102, 11, 100, 102, 11, 160], block: 'red_wool' },
      { box: [104, 21, 100, 104, 21, 160], block: 'blue_wool' },
      { cells: [[110, 11, 110]], block: 'lantern', repeat: [8, 6, 8, 6] },
      { cells: [[150, 11, 150]], block: 'chest', repeat: [4, 2, 0, 0] },
      { box: [90, 31, 90, 90, 31, 90], block: 'crafting_table' },
    ],
  };
  const text = JSON.stringify({ name, about: 'a citadel', structure: { program }, origin: [0, 0, 0], rotation: 0, site: { level: [{ area: [10, 10, 245, 245], y: 1 }], footing: [{ block: 'cobblestone', upTo: 1 }] } });
  const a = parseAnswer(text);
  if (!a.ok) throw new Error(a.errors.join('; '));
  const placed = placeAnswer(a.answer, slice.origin, new Map(), undefined, { slice });
  if (!placed.ok) throw new Error(placed.errors.join('; '));
  const r = checkDesign(placed.placed, { slice, bill: () => [] });
  const p = placed.placed;
  const ref = saveSite(dir, name, snapshotSite(slice));
  const d: DesignFile = {
    format: 'bedrockbot-design', version: 2, name, about: 'a citadel', layers: p.layers, legend: p.legend, at: [p.at.x, p.at.y, p.at.z], rotation: 0, size: [p.size.x, p.size.y, p.size.z], digs: r.digs.map((c) => [c.x, c.y, c.z]), site: siteGroups(r.site),
    asked: { ...feet, facing: 'south', dimension: 0 }, request: 'a citadel', model: 'claude-fable-5-2', usd: 1, created: new Date().toISOString(), blocks: r.blocks, siteBlocks: r.site.length, rev: 1, slice: ref, need: Object.fromEntries(r.need),
  };
  saveVersion(dir, d);
  return d;
}
