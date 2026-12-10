// decision 0170 addendum 5 (Track DG5), docs/dev/design.md "Shapes": a structure drawn as a program of shapes and
// expanded by the bot into cells (program.ts): every shape's cells, later shapes over earlier ones, air, the copies
// (repeat, ring, mirror) with their states turned, parts placed with a turn as a structure file is turned, the checks of
// a program's text, and the answer's program placed at a site with its `level` and `footing` read off the ground.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DesignCommand, type DesignHost } from '../../../src/chat/commands-design.ts';
import { silentLogger } from '../../../src/log.ts';
import { billOf } from '../../../src/skills/build/bill.ts';
import { resolveDesignConfig } from '../../../src/skills/build/design/config.ts';
import { loadPresets } from '../../../src/skills/build/design/presets.ts';
import { blockSchema } from '../../../src/skills/build/formats/java.ts';
import { eachCell, expandProgram, mirrorStatesX, readProgram, stairFamily, type ProgramInput } from '../../../src/skills/build/design/program.ts';
import { parseAnswer, placeAnswer, programLayers, type DesignFile } from '../../../src/skills/build/design/answer.ts';
import { placeStructure } from '../../../src/skills/build/formats/index.ts';
import { readLayers } from '../../../src/skills/build/formats/layers.ts';
import { readSite, sitePlanFor, siteText, unloadedPart } from '../../../src/skills/build/design/site.ts';
import { loadDesign, packDesign, unpackDesign } from '../../../src/skills/build/design/store.ts';
import { DESIGN_EXAMPLES } from '../../../src/skills/build/design/prompt.ts';
import { lightUp } from '../../../src/skills/build/design/designer.ts';
import { torchSpots } from '../../../src/skills/build/design/inside.ts';
import { canGetOf, flatHouse, hillsWorld, hillTop, recipes, scenePrompt, SceneWorld } from './design-scenes.ts';

const LIMIT = { side: 256, tall: 128 };

/** The cells of a program: `x,y,z` -> the block (`air`, or a name with its states). */
function cellsOf(input: ProgramInput, limit = LIMIT): Map<string, string> {
  const r = readProgram(input);
  if (!r.ok) throw new Error(r.errors.join('; '));
  const e = expandProgram(r.program, limit);
  const out = new Map<string, string>();
  eachCell(e, (x, y, z, v) => {
    if (v === 1) out.set(`${x},${y},${z}`, 'air');
    else {
      const b = e.palette.list[v - 2]!;
      out.set(`${x},${y},${z}`, b.states ? `${b.name}${JSON.stringify(b.states)}` : b.name);
    }
  });
  return out;
}
const count = (m: Map<string, string>, what: string): number => [...m.values()].filter((v) => v === what || v.startsWith(`${what}{`)).length;
const errorsOf = (input: unknown): string[] => {
  const r = readProgram(input as ProgramInput);
  return r.ok ? [] : r.errors;
};

describe('a program of shapes (decision 0170 addendum 5)', () => {
  it('boxes: solid, hollow (its inside air), outline, walls and frame, `thick` deep', () => {
    expect(cellsOf({ shapes: [{ box: [0, 0, 0, 4, 2, 3], block: 'stone' }] }).size).toBe(5 * 3 * 4);
    const hollow = cellsOf({ shapes: [{ box: [0, 0, 0, 4, 4, 4], block: 'stone', fill: 'hollow' }] });
    expect(count(hollow, 'stone')).toBe(125 - 27);
    expect(count(hollow, 'air')).toBe(27);
    const outline = cellsOf({ shapes: [{ box: [0, 0, 0, 4, 4, 4], block: 'stone', fill: 'outline' }] });
    expect(outline.size).toBe(98);
    const walls = cellsOf({ shapes: [{ box: [0, 0, 0, 4, 2, 4], block: 'stone', fill: 'walls' }] });
    expect(walls.size).toBe(3 * 16);
    expect(walls.has('2,1,2')).toBe(false);
    const thick = cellsOf({ shapes: [{ box: [0, 0, 0, 9, 0, 9], block: 'stone', fill: 'walls', thick: 2 }] });
    expect(thick.size).toBe(100 - 36);
    const frame = cellsOf({ shapes: [{ box: [0, 0, 0, 3, 3, 3], block: 'oak_log', fill: 'frame' }] });
    expect(frame.size).toBe(4 * 4 + 4 * 2 + 4 * 2 - 0); // 12 edges of a 4-cube: 32 cells
    expect(frame.has('1,1,1')).toBe(false);
  });

  it('later shapes write over earlier ones; air empties a cell; `keep` and `only` limit what is written', () => {
    const m = cellsOf({
      shapes: [
        { box: [0, 0, 0, 4, 0, 0], block: 'stone' },
        { box: [1, 0, 0, 1, 0, 0], block: 'oak_planks' },
        { box: [2, 0, 0, 2, 0, 0], block: 'air' },
        { box: [0, 0, 0, 6, 0, 0], block: 'glass', keep: true },
        { box: [0, 0, 0, 6, 0, 0], block: 'cobblestone', only: 'stone' },
      ],
    });
    expect([0, 1, 2, 3, 4, 5, 6].map((x) => m.get(`${x},0,0`))).toEqual(['cobblestone', 'oak_planks', 'air', 'cobblestone', 'cobblestone', 'glass', 'glass']);
  });

  it('a cylinder is the circle inscribed in its box (21 cells for 5 across); hollow ends closed, walls open', () => {
    const c = cellsOf({ shapes: [{ cylinder: [0, 0, 0, 4, 0, 4], block: 'stone' }] });
    expect(c.size).toBe(21);
    expect(c.has('0,0,0')).toBe(false);
    expect(c.has('2,0,0')).toBe(true);
    const tube = cellsOf({ shapes: [{ cylinder: [0, 0, 0, 6, 3, 6], block: 'stone', fill: 'walls' }] });
    expect(tube.has('3,0,3')).toBe(false);
    const can = cellsOf({ shapes: [{ cylinder: [0, 0, 0, 6, 3, 6], block: 'stone', fill: 'hollow' }] });
    expect(can.get('3,0,3')).toBe('stone');
    expect(can.get('3,1,3')).toBe('air');
    // lying along x
    const pipe = cellsOf({ shapes: [{ cylinder: [0, 0, 0, 9, 4, 4], block: 'stone', axis: 'x' }] });
    expect(pipe.size).toBe(21 * 10);
  });

  it('a cone and a pyramid narrow to a top cell; their hollow forms are shells open under them (a roof on walls)', () => {
    const cone = cellsOf({ shapes: [{ cone: [0, 0, 0, 8, 6, 8], block: 'stone', fill: 'hollow' }] });
    expect(cone.get('4,6,4')).toBe('stone');
    expect(cone.get('4,1,4')).toBe('air');
    // an even cone keeps a top of 2 x 2
    const even = cellsOf({ shapes: [{ cone: [0, 0, 0, 7, 5, 7], block: 'stone' }] });
    expect([...even.keys()].filter((k) => k.split(',')[1] === '5').length).toBe(4);
    const pyr = cellsOf({ shapes: [{ pyramid: [0, 0, 0, 6, 9, 6], block: 'sandstone' }] });
    expect(pyr.size).toBe(49 + 25 + 9 + 1);
    const hp = cellsOf({ shapes: [{ pyramid: [0, 0, 0, 6, 9, 6], block: 'sandstone', fill: 'hollow' }] });
    expect(hp.get('3,1,3')).toBe('air');
    expect(hp.get('3,0,3')).toBe('air');
    expect(hp.get('0,0,3')).toBe('sandstone');
  });

  it('a dome is half an ellipsoid on its base, open under it when hollow', () => {
    const d = cellsOf({ shapes: [{ dome: [0, 0, 0, 8, 4, 8], block: 'stone', fill: 'hollow' }] });
    expect(d.get('4,4,4')).toBe('stone');
    expect(d.get('4,0,4')).toBe('air');
    expect(d.get('0,0,4')).toBe('stone');
    const s = cellsOf({ shapes: [{ sphere: [0, 0, 0, 6, 6, 6], block: 'glass' }] });
    expect(s.has('3,3,3') && s.has('3,0,3') && s.has('3,6,3')).toBe(true);
    expect(s.has('0,0,0')).toBe(false);
  });

  it('a gable roof: stairs rising to the ridge on both sides, a slab cap on an odd span, the gable ends filled', () => {
    const r = cellsOf({ shapes: [{ roof: [0, 4, 0, 6, 4], style: 'gable', ridge: 'x', block: 'oak_stairs', gable: 'oak_planks' }] });
    // the north row walks up south (weirdo 2), the south row up north (3)
    expect(r.get('0,4,0')).toBe('oak_stairs{"weirdo_direction":2,"upside_down_bit":0}');
    expect(r.get('0,4,4')).toBe('oak_stairs{"weirdo_direction":3,"upside_down_bit":0}');
    expect(r.get('3,6,2')).toBe('oak_slab{"minecraft:vertical_half":"bottom"}');
    // the gable ends at x 0 and x 6 under the slopes
    expect(r.get('0,4,2')).toBe('oak_planks');
    expect(r.get('6,5,2')).toBe('oak_planks');
    expect(r.has('3,4,2')).toBe(false);
    // ridge along z: the west row walks up east (0)
    const z = cellsOf({ shapes: [{ roof: [0, 0, 0, 4, 6], ridge: 'z', block: 'spruce_stairs' }] });
    expect(z.get('0,0,3')).toBe('spruce_stairs{"weirdo_direction":0,"upside_down_bit":0}');
    expect(z.get('4,0,3')).toBe('spruce_stairs{"weirdo_direction":1,"upside_down_bit":0}');
  });

  it('a hip roof rises from every side; overhang widens it; under fills it', () => {
    const r = cellsOf({ shapes: [{ roof: [0, 0, 0, 6, 6], style: 'hip', block: 'stone_brick_stairs', under: 'stone_bricks', overhang: 1 }] });
    expect(r.get('-1,0,-1')).toBe('stone_brick_stairs{"weirdo_direction":2,"upside_down_bit":0}');
    expect(r.get('7,0,3')).toBe('stone_brick_stairs{"weirdo_direction":1,"upside_down_bit":0}');
    expect(r.get('3,0,3')).toBe('stone_bricks');
    expect(r.get('3,4,3')).toBe('stone_brick_slab{"minecraft:vertical_half":"bottom"}');
    expect(stairFamily('stone_brick_stairs')).toEqual({ slab: 'stone_brick_slab', full: 'stone_bricks' });
    expect(stairFamily('dark_oak_stairs')).toEqual({ slab: 'dark_oak_slab', full: 'dark_oak_planks' });
  });

  it('a staircase walks up `dir`, filled under when asked', () => {
    const s = cellsOf({ shapes: [{ stairs: [0, 0, 0, 1, 3, 3], dir: 'north', block: 'oak_stairs', under: 'oak_planks' }] });
    expect(s.get('0,0,3')).toBe('oak_stairs{"weirdo_direction":3,"upside_down_bit":0}');
    expect(s.get('0,3,0')).toBe('oak_stairs{"weirdo_direction":3,"upside_down_bit":0}');
    expect(s.get('1,2,0')).toBe('oak_planks');
    expect(s.size).toBe(2 * (4 + 0 + 1 + 2 + 3));
  });

  it('an arch carves a round or pointed opening through a wall', () => {
    const m = cellsOf({ shapes: [{ box: [0, 0, 0, 8, 8, 0], block: 'stone' }, { arch: [2, 0, 0, 6, 6, 0], block: 'air' }] });
    expect(m.get('4,0,0')).toBe('air');
    expect(m.get('4,6,0')).toBe('air');
    expect(m.get('2,6,0')).toBe('stone');
    expect(m.get('2,3,0')).toBe('air');
    expect(m.get('1,3,0')).toBe('stone');
    const p = cellsOf({ shapes: [{ box: [0, 0, 0, 8, 10, 0], block: 'stone' }, { arch: [2, 0, 0, 6, 8, 0], block: 'air', style: 'pointed' }] });
    expect(p.get('4,8,0')).toBe('air');
    expect(p.get('2,8,0')).toBe('stone');
  });

  it('a line runs between its ends; cells list single blocks', () => {
    const l = cellsOf({ shapes: [{ line: [0, 0, 0, 5, 5, 0], block: 'oak_fence' }, { cells: [[9, 9, 9]], block: 'lantern' }] });
    expect([...l.keys()].filter((k) => l.get(k) === 'oak_fence')).toEqual(['0,0,0', '1,1,0', '2,2,0', '3,3,0', '4,4,0', '5,5,0']);
    expect(l.get('9,9,9')).toBe('lantern');
  });

  it('a mix chooses per cell by the cell, the same every time', () => {
    const p = { shapes: [{ box: [0, 0, 0, 39, 0, 39], block: { mix: [['stone_bricks', 3], ['mossy_stone_bricks', 1]] } }] };
    const a = cellsOf(p);
    expect(cellsOf(p)).toEqual(a);
    const mossy = count(a, 'mossy_stone_bricks');
    expect(mossy).toBeGreaterThan(300);
    expect(mossy).toBeLessThan(500);
  });

  it('repeat steps copies; mirror adds images with their states turned; ring turns copies round a footprint', () => {
    const r = cellsOf({ shapes: [{ cells: [[0, 0, 0]], block: 'stone', repeat: [4, 3, 1, 0] }] });
    expect([...r.keys()]).toEqual(['0,0,0', '3,1,0', '6,2,0', '9,3,0']);
    const m = cellsOf({ shapes: [{ cells: [[1, 0, 0]], block: { name: 'oak_stairs', states: { weirdo_direction: 0 } }, mirror: { x: [0, 9] } }] });
    expect(m.get('1,0,0')).toBe('oak_stairs{"weirdo_direction":0}');
    expect(m.get('8,0,0')).toBe('oak_stairs{"weirdo_direction":1}');
    // four copies of a corner tower's torch on the walls of a 10 x 10 footprint, each facing out the same way round
    const g = cellsOf({ shapes: [{ cells: [[0, 0, 4]], block: { name: 'torch', states: { torch_facing_direction: 'west' } }, ring: { around: [0, 0, 9, 9], count: 4 } }] });
    expect(new Map([...g].map(([k, v]) => [k, v.replace('torch', '')]))).toEqual(
      new Map([
        ['0,0,4', '{"torch_facing_direction":"west"}'],
        ['5,0,0', '{"torch_facing_direction":"north"}'],
        ['9,0,5', '{"torch_facing_direction":"east"}'],
        ['4,0,9', '{"torch_facing_direction":"south"}'],
      ]),
    );
    expect(errorsOf({ shapes: [{ cells: [[0, 0, 0]], block: 'stone', ring: { around: [0, 0, 9, 8], count: 4 } }] })[0]).toMatch(/both odd or both even/);
  });

  it('a mirrored door swaps its hinge; rails, signs and faces mirror', () => {
    expect(mirrorStatesX('wooden_door', { 'minecraft:cardinal_direction': 'east', door_hinge_bit: false })).toEqual({ 'minecraft:cardinal_direction': 'west', door_hinge_bit: true });
    expect(mirrorStatesX('rail', { rail_direction: 6 })).toEqual({ rail_direction: 7 });
    expect(mirrorStatesX('standing_sign', { ground_sign_direction: 4 })).toEqual({ ground_sign_direction: 12 });
    expect(mirrorStatesX('oak_trapdoor', { direction: 0 })).toEqual({ direction: 1 });
    expect(mirrorStatesX('stone_brick_wall', { wall_connection_type_east: 'short', wall_connection_type_west: 'none' })).toEqual({ wall_connection_type_west: 'short', wall_connection_type_east: 'none' });
  });

  it('a part turned is the same as its cells as a structure file turned by placeStructure', () => {
    const part = [
      { box: [0, 0, 0, 4, 0, 2], block: 'stone' },
      { cells: [[0, 1, 0]], block: { name: 'oak_stairs', states: { weirdo_direction: 0 } } },
      { cells: [[4, 1, 2]], block: { name: 'torch', states: { torch_facing_direction: 'north' } } },
    ];
    const plain = cellsOf({ parts: { p: part }, shapes: [{ part: 'p', at: [0, 0, 0] }] });
    const s = readLayers(JSON.stringify({ name: 'p', ...layersOf(plain) }));
    for (const turn of [90, 180, 270] as const) {
      const turned = cellsOf({ parts: { p: part }, shapes: [{ part: 'p', at: [10, 5, 20], turn }] });
      const want = new Map(placeStructure(s, { x: 10, y: 5, z: 20 }, turn).map((b) => [`${b.pos.x},${b.pos.y},${b.pos.z}`, b.states && Object.keys(b.states).length ? `${b.name}${JSON.stringify(b.states)}` : b.name]));
      expect(turned).toEqual(want);
    }
    // a flip of x is a mirror inside the part's box
    const flipped = cellsOf({ parts: { p: part }, shapes: [{ part: 'p', at: [0, 0, 0], flip: 'x' }] });
    expect(flipped.get('4,1,0')).toBe('oak_stairs{"weirdo_direction":1}');
  });

  it('a part keeps its own coordinates (an overhang below 0 is fine) and may place another part', () => {
    const m = cellsOf({
      parts: {
        post: [{ box: [0, 0, 0, 0, 2, 0], block: 'oak_log' }],
        gate: [{ part: 'post', at: [0, 0, 0] }, { part: 'post', at: [4, 0, 0] }, { box: [-1, 3, 0, 5, 3, 0], block: 'oak_planks' }],
      },
      shapes: [{ part: 'gate', at: [10, 0, 10] }],
    });
    expect(m.get('10,0,10')).toBe('oak_log');
    expect(m.get('14,2,10')).toBe('oak_log');
    expect(m.get('9,3,10')).toBe('oak_planks');
  });

  it('a group carries copies of several shapes', () => {
    const m = cellsOf({ shapes: [{ group: [{ cells: [[0, 0, 0]], block: 'stone' }, { cells: [[0, 1, 0]], block: 'glass' }], repeat: [3, 2, 0, 0] }] });
    expect(m.size).toBe(6);
    expect(m.get('4,1,0')).toBe('glass');
  });

  it('every shell and roof rests on its lowest layer (each block reached from it through faces: the builder clicks a face)', () => {
    const held = (input: ProgramInput): number => {
      const m = cellsOf(input);
      const solid = new Set([...m].filter(([, v]) => v !== 'air').map(([k]) => k));
      const low = Math.min(...[...solid].map((k) => Number(k.split(',')[1])));
      const queue = [...solid].filter((k) => Number(k.split(',')[1]) === low);
      const seen = new Set(queue);
      while (queue.length) {
        const [x, y, z] = queue.pop()!.split(',').map(Number) as [number, number, number];
        for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
          const k = `${x + dx!},${y + dy!},${z + dz!}`;
          if (solid.has(k) && !seen.has(k)) {
            seen.add(k);
            queue.push(k);
          }
        }
      }
      return solid.size - seen.size;
    };
    for (const shape of [
      { cone: [0, 0, 0, 14, 14, 14], block: 'deepslate_tiles', fill: 'hollow' },
      { cone: [0, 0, 0, 9, 20, 9], block: 'deepslate_tiles', fill: 'hollow' },
      { pyramid: [0, 0, 0, 12, 12, 12], block: 'sandstone', fill: 'hollow' },
      { dome: [0, 0, 0, 16, 8, 16], block: 'copper_block', fill: 'hollow' },
      { roof: [0, 0, 0, 10, 8], style: 'gable', block: 'oak_stairs' },
      { roof: [0, 0, 0, 9, 13], style: 'gable', ridge: 'z', block: 'oak_stairs', overhang: 1 },
      { roof: [0, 0, 0, 12, 8], style: 'hip', block: 'spruce_stairs' },
      { roof: [0, 0, 0, 6, 6], style: 'shed', toward: 'east', block: 'spruce_stairs' },
      { stairs: [0, 0, 0, 0, 9, 9], dir: 'south', block: 'stone_brick_stairs' },
    ]) expect(held({ shapes: [shape] }), JSON.stringify(shape)).toBe(0);
  });

  it('wrong programs are refused with the place of each problem', () => {
    expect(errorsOf({ shapes: [{ box: [0, 0, 0, 1, 1], block: 'stone' }] })[0]).toMatch(/^structure\.shapes\[0\]\.box: \[x1, y1, z1, x2, y2, z2\]/);
    expect(errorsOf({ shapes: [{ box: [0, 0, 0, 1, 1, 1] }] })[0]).toMatch(/shapes\[0\]\.block: missing/);
    expect(errorsOf({ shapes: [{ box: [0, 0, 0, 1, 1, 1], cylinder: [0, 0, 0, 1, 1, 1], block: 'stone' }] })[0]).toMatch(/one kind of shape per object/);
    expect(errorsOf({ shapes: [{ box: [0, 0, 0, 1, 1, 1], block: 'stone', colour: 'red' }] })[0]).toMatch(/colour: not a field of a box/);
    expect(errorsOf({ shapes: [{ box: [0, 0, 0, 1, 1, 1], block: '$wall' }] })[0]).toMatch(/no material "wall"/);
    expect(errorsOf({ shapes: [{ part: 'tower' }] })[0]).toMatch(/the name of a part \(none defined\)/);
    expect(errorsOf({ parts: { a: [{ part: 'b' }], b: [{ part: 'a' }] }, shapes: [{ part: 'a' }] })).toEqual(expect.arrayContaining([expect.stringMatching(/parts\.a: places itself/)]));
    expect(errorsOf({ shapes: [{ roof: [0, 0, 0, 4, 4], block: 'oak_planks' }] })[0]).toMatch(/laid in stairs/);
    const r = readProgram({ shapes: [{ box: [0, 0, 0, 300, 0, 0], block: 'stone' }] });
    expect(r.ok && (() => expandProgram(r.program, LIMIT))).toThrow(/spans 301 x 1 x 1 .*at most 256 x 128 x 256/);
  });

  it('a castle of a few hundred cells of text expands to tens of thousands of blocks in well under a second', () => {
    const wall = { mix: [['stone_bricks', 7], ['mossy_stone_bricks', 2], ['cracked_stone_bricks', 1]] };
    const input: ProgramInput = {
      materials: { wall },
      parts: { tower: [{ cylinder: [0, 0, 0, 12, 30, 12], block: '$wall', fill: 'walls', thick: 2 }, { cone: [-1, 31, -1, 13, 46, 13], block: 'deepslate_tiles', fill: 'hollow' }] },
      shapes: [
        { box: [10, 0, 10, 150, 14, 150], block: '$wall', fill: 'walls', thick: 3 },
        { part: 'tower', at: [4, 0, 4], ring: { around: [4, 4, 156, 156], count: 4 } },
        { box: [60, 0, 60, 100, 40, 100], block: '$wall', fill: 'hollow', thick: 2 },
        { roof: [60, 41, 60, 100, 100], style: 'hip', block: 'dark_oak_stairs', overhang: 1 },
      ],
    };
    const t = performance.now();
    const r = readProgram(input);
    if (!r.ok) throw new Error(r.errors.join('; '));
    const e = expandProgram(r.program, LIMIT);
    expect(performance.now() - t).toBeLessThan(2000);
    expect(e.blocks).toBeGreaterThan(50_000);
    expect(e.size).toEqual([155, 63, 155]);
  });
});

/** Layers and a legend of a cell map (one char per kind) for readLayers. */
function layersOf(m: Map<string, string>): { layers: string[][]; legend: Record<string, unknown> } {
  const cells = [...m].map(([k, v]) => [...k.split(',').map(Number), v] as [number, number, number, string]);
  const sx = Math.max(...cells.map((c) => c[0])) + 1;
  const sy = Math.max(...cells.map((c) => c[1])) + 1;
  const sz = Math.max(...cells.map((c) => c[2])) + 1;
  const chars = new Map<string, string>();
  const legend: Record<string, unknown> = {};
  const grid = Array.from({ length: sy }, () => Array.from({ length: sz }, () => Array.from({ length: sx }, () => ' ')));
  for (const [x, y, z, v] of cells) {
    let ch = chars.get(v);
    if (!ch) {
      ch = 'abcdefghij'[chars.size]!;
      chars.set(v, ch);
      const i = v.indexOf('{');
      legend[ch] = i < 0 ? v : { name: v.slice(0, i), states: JSON.parse(v.slice(i)) as Record<string, string | number | boolean> };
    }
    grid[y]![z]![x] = ch;
  }
  return { layers: grid.map((l) => l.map((r) => r.join(''))), legend };
}

describe('an answer with a program, placed at a site (decision 0170 addendum 5)', () => {
  const answer = (structure: unknown, extra: Record<string, unknown> = {}): string => JSON.stringify({ name: 'keep', about: 'a test keep', structure, origin: [0, 0, 0], rotation: 0, ...extra });

  it('a program stands alone in the structure, and its errors come back from the parse', () => {
    expect(parseAnswer(answer({ program: { shapes: [{ box: [0, 0, 0, 1, 1, 1], block: 'stone' }] }, preset: 'x' }))).toEqual({ ok: false, errors: [expect.stringMatching(/a "program" stands alone/)] });
    expect(parseAnswer(answer({ program: { shapes: [{ box: [0, 0, 0, 1, 1, 1] }] } }))).toEqual({ ok: false, errors: [expect.stringMatching(/^structure\.program\.shapes\[0\]\.block: missing/)] });
  });

  it('drawn in the site frame: the blocks where the program says, the air cells its clear cells, the layers read back the same', () => {
    const a = parseAnswer(answer({ program: { shapes: [{ box: [3, 0, 4, 7, 3, 8], block: 'stone', fill: 'hollow' }, { cells: [[5, 1, 4]], block: { name: 'wooden_door', states: { 'minecraft:cardinal_direction': 'south' } } }] } }));
    if (!a.ok) throw new Error(a.errors.join('; '));
    const origin = { x: 100, y: 64, z: -50 };
    const p = placeAnswer(a.answer, origin);
    if (!p.ok) throw new Error(p.errors.join('; '));
    expect(p.placed.at).toEqual({ x: 103, y: 64, z: -46 });
    expect(p.placed.size).toEqual({ x: 5, y: 4, z: 5 });
    expect(p.placed.places.find((b) => b.name === 'wooden_door')?.pos).toEqual({ x: 105, y: 65, z: -46 });
    expect(p.placed.clears.length).toBe(3 * 2 * 3);
    // the layer file of the saved design gives the same blocks
    const s = readLayers(JSON.stringify({ name: 'keep', layers: p.placed.layers, legend: p.placed.legend }));
    expect(s.size).toEqual({ x: 5, y: 4, z: 5 });
    const back = placeStructure(s, p.placed.at, 0).map((b) => `${b.name}@${b.pos.x},${b.pos.y},${b.pos.z}`).sort();
    expect(back).toEqual(p.placed.places.map((b) => `${b.name}@${b.pos.x},${b.pos.y},${b.pos.z}`).sort());
  });

  it('turned about its 0, 0, 0 at `origin`, as a structure file turns', () => {
    const prog = { shapes: [{ box: [2, 0, 1, 5, 0, 2], block: 'stone' }, { cells: [[2, 1, 1]], block: { name: 'oak_stairs', states: { weirdo_direction: 0 } } }] };
    const flat = parseAnswer(answer({ program: prog }));
    if (!flat.ok) throw new Error('parse');
    for (const rotation of [90, 180, 270] as const) {
      const a = parseAnswer(answer({ program: prog }, { origin: [20, 0, 20], rotation }));
      if (!a.ok) throw new Error('parse');
      const p = placeAnswer(a.answer, { x: 0, y: 0, z: 0 });
      if (!p.ok) throw new Error(p.errors.join('; '));
      const R = (x: number, z: number): [number, number] => (rotation === 90 ? [-z, x] : rotation === 180 ? [-x, -z] : [z, -x]);
      const stone = p.placed.places.filter((b) => b.name === 'stone').map((b) => `${b.pos.x},${b.pos.z}`).sort();
      const want: string[] = [];
      for (let x = 2; x <= 5; x++) for (let z = 1; z <= 2; z++) {
        const [rx, rz] = R(x, z);
        want.push(`${20 + rx},${20 + rz}`);
      }
      expect(stone).toEqual(want.sort());
      const [sx, sz] = R(2, 1);
      expect(p.placed.places.find((b) => b.name === 'oak_stairs')?.pos).toEqual({ x: 20 + sx, y: 1, z: 20 + sz });
    }
  });

  it('`level` cuts a hill and fills a hollow to one height; `footing` fills under the structure down to the ground', () => {
    // a slope: the ground's top at y = x / 4 - 2 (relative), grass on dirt
    const world = new SceneWorld((x, y) => {
      const top = 62 + Math.floor((x - 100) / 4);
      return y > top ? 'air' : y === top ? 'grass_block' : 'dirt';
    });
    const slice = readSite(world, { x: 100, y: 64, z: 100 }, 'south', sitePlanFor('a big house'), { centred: true });
    const sx = (wx: number): number => wx - slice.origin.x;
    const a = parseAnswer(
      answer(
        { program: { shapes: [{ box: [sx(110), 0, 20, sx(119), 0, 29], block: 'stone_bricks' }] } },
        { site: { level: [{ area: [sx(100), 0, sx(109), 9], y: 0 }], footing: [{ block: 'cobblestone', upTo: 0 }] } },
      ),
    );
    if (!a.ok) throw new Error(a.errors.join('; '));
    const p = placeAnswer(a.answer, slice.origin, new Map(), undefined, { slice });
    if (!p.ok) throw new Error(p.errors.join('; '));
    const at = (x: number, y: number, z: number): string | undefined => p.placed.site.places.find((b) => b.pos.x === x && b.pos.y === y && b.pos.z === z)?.name;
    // x 100: ground top at 62, level 0 = y 64 is the first free cell: 63 filled with dirt (no top given: the bot cannot get grass)
    expect(at(100, 63, slice.origin.z)).toBe('dirt');
    // x 108: top at 64: dug at 64
    expect(p.placed.site.digs).toEqual(expect.arrayContaining([{ x: 108, y: 64, z: slice.origin.z }]));
    // the footing under the floor at y 64 over ground whose top is at 64 + floor((110-100)/4) - 2 = 64: none needed at x 110
    // (its top block is the floor's own cell: dug by the checks); at x 112.. the ground is higher than the floor
    const footing = p.placed.site.places.filter((b) => b.name === 'cobblestone');
    expect(footing.every((b) => b.pos.y < 64)).toBe(true);
    expect(parseAnswer(answer({ program: { shapes: [{ box: [0, 0, 0, 1, 0, 1], block: 'stone' }] } }, { site: { footing: [{ block: 'cobblestone', upTo: 0 }] } })).ok).toBe(true);
    const noSite = parseAnswer(answer({ program: { shapes: [{ box: [0, 0, 0, 1, 0, 1], block: 'stone' }] } }, { site: { footing: [{ block: 'cobblestone', upTo: 0 }] } }));
    expect(noSite.ok && placeAnswer(noSite.answer, slice.origin)).toEqual({ ok: false, errors: [expect.stringMatching(/need the site read/)] });
  });

  it("the prompt's third example (a fort as a program, levelled and footed) passes every check on a flat site of 128", () => {
    const fort = /^EXAMPLE 3[\s\S]*?\n(\{.*\})$/m.exec(DESIGN_EXAMPLES)![1]!;
    const scene = { ...flatHouse(), words: 'a small stone fort' };
    const p = scenePrompt(scene);
    expect(p.slice.side).toBe(128);
    const a = parseAnswer(fort);
    if (!a.ok) throw new Error(a.errors.join('; '));
    const placed = placeAnswer(a.answer, p.slice.origin, new Map(), undefined, { slice: p.slice });
    if (!placed.ok) throw new Error(placed.errors.join('; '));
    const r = p.check(placed.placed);
    expect(r.errors).toEqual([]);
    expect(r.blocks).toBeGreaterThan(10_000);
  });

  it('programLayers trims rows and says the frame with layer 0', () => {
    const r = readProgram({ shapes: [{ cells: [[0, 0, 0], [4, 2, 3]], block: 'stone' }] });
    if (!r.ok) throw new Error('read');
    const pl = programLayers(expandProgram(r.program, LIMIT), 'x');
    expect(pl.layers[0]).toEqual(['#    ', '', '', '']);
    expect(pl.layers[1]).toEqual([]);
    expect(pl.layers[2]).toEqual(['', '', '', '    #']);
  });
});

describe('a large site said as a summary, a large design kept packed (decision 0170 addendum 5)', () => {
  /** Flat grass at -61 with a cliff of 4 east of x 160, a pond, a stand of trees and a player's hut; nothing loaded south of z 330. */
  const world = (unloadedFrom = Infinity) =>
    new SceneWorld((x, y, z) => {
      if (z >= unloadedFrom) return undefined;
      const top = x >= 160 ? -57 : -61;
      if (y > top) {
        if (x >= 110 && x < 120 && z >= 250 && z < 260 && y <= top + 4) return y === top + 4 ? 'oak_leaves' : x % 3 === 0 && z % 3 === 0 ? 'oak_log' : 'air';
        if (x >= 80 && x < 84 && z >= 240 && z < 244 && y <= top + 3) return 'oak_planks';
        return 'air';
      }
      if (x >= 120 && x < 136 && z >= 270 && z < 290 && y >= top - 1) return 'water';
      return y === top ? 'grass_block' : y >= -63 ? 'dirt' : y === -64 ? 'bedrock' : 'stone';
    });

  it('over 64 a side: the mean ground, how uneven, what covers it, in blocks of columns; the player\'s blocks named', () => {
    const slice = readSite(world(), { x: 100, y: -60, z: 200 }, 'south', sitePlanFor('a stone castle'));
    expect(slice.side).toBe(128);
    const text = siteText(slice);
    expect(text).toMatch(/a summary: each character or number stands for a block of 2 x 2 columns/);
    expect(text).toMatch(/GROUND HEIGHT/);
    expect(text).toMatch(/WHAT COVERS/);
    // the cliff: blocks east of x 160 (slice x 124 on) stand 4 higher
    const row = text.split('\n').find((l) => /^z\s+0:/.test(l))!;
    expect(row.trim().split(/\s+/).slice(-2)).toEqual(['4', '4']);
    // the pond, the trees, the hut
    expect(text).toMatch(/~/);
    expect(text).toMatch(/T/);
    expect(text).toMatch(/A player's blocks are on top at \(x,z\) 44,42 45,42/);
    expect(text.length).toBeLessThan(20_000);
  });

  it('a site mostly not loaded says its part to go to; a design file over 256 dug cells keeps them as boxes', () => {
    const slice = readSite(world(250), { x: 100, y: -60, z: 200 }, 'south', sitePlanFor('a walled town'));
    const far = unloadedPart(slice)!;
    expect(far.share).toBeGreaterThan(0.5);
    expect(far.box[1]).toBe(250 - slice.origin.z);
    const digs: [number, number, number][] = [];
    for (let x = 0; x < 20; x++) for (let z = 0; z < 20; z++) digs.push([x, -1, z]);
    const d = { format: 'bedrockbot-design', version: 2, name: 'x', about: 'x', layers: [['s']], legend: { s: 'stone' }, at: [0, 0, 0], rotation: 0, size: [1, 1, 1], digs, site: [], asked: { x: 0, y: 0, z: 0, facing: 'south' }, request: 'r', model: 'm', usd: 0, created: 'c', blocks: 1, siteBlocks: 0 } as unknown as DesignFile;
    const packed = packDesign(d) as { digs: unknown[]; digBoxes: unknown[] };
    expect([packed.digs.length, packed.digBoxes.length]).toEqual([0, 1]);
    const back = unpackDesign(JSON.parse(JSON.stringify(packed)))!;
    expect(back.digs.map((c) => c.join(',')).sort()).toEqual(digs.map((c) => c.join(',')).sort());
  });
});

describe('the insides once built: lit and a door reached (decision 0170 addendum 5, inside.ts)', () => {
  const DOOR = { name: 'wooden_door', states: { 'minecraft:cardinal_direction': 'north' } };
  const TORCH = { name: 'torch', states: { torch_facing_direction: 'top' } };
  /** A 9 x 6 x 9 stone room on the flat site (its inside 7 x 4 x 7), a door in its north wall facing the owner. */
  const room = (extra: unknown[] = [], door = 1) => [
    { box: [10, 0, 10, 18, 5, 18], block: 'stone_bricks', fill: 'hollow' },
    { cells: [[14, door, 10]], block: DOOR },
    ...extra,
  ];
  const errorsOf = (shapes: unknown[]): string[] => {
    const p = scenePrompt({ ...flatHouse(), words: 'a house' });
    const a = parseAnswer(JSON.stringify({ name: 'room', about: 'a room', structure: { program: { shapes } }, origin: [0, 0, 0], rotation: 0 }));
    if (!a.ok) throw new Error(a.errors.join('; '));
    const placed = placeAnswer(a.answer, p.slice.origin, new Map(), undefined, { slice: p.slice });
    if (!placed.ok) throw new Error(placed.errors.join('; '));
    return p.check(placed.placed).errors;
  };

  it('a closed room with no light is dark inside; a torch in its middle lights every floor cell', () => {
    expect(errorsOf(room())).toEqual([expect.stringMatching(/^\d+ floor cells inside are dark, where a mob spawns \(x 1\d y 1 z 1\d/)]);
    expect(errorsOf(room([{ cells: [[14, 1, 14]], block: TORCH }]))).toEqual([]);
  });

  it("a roof's hollow over the ceiling (an attic) is an inside too", () => {
    const roof = { roof: [9, 6, 9, 19, 19], style: 'gable', block: 'oak_stairs', ridge: 'x', gable: 'oak_planks' };
    const lit = { cells: [[14, 1, 14]], block: TORCH };
    expect(errorsOf(room([lit, roof]))).toEqual([expect.stringMatching(/floor cells? inside (is|are) dark.*y [6-9]/)]);
    expect(errorsOf(room([lit, roof, { cells: [[14, 6, 14]], block: TORCH }]))).toEqual([]);
  });

  it('a door three blocks over the ground is not reached on foot; steps up to it are', () => {
    const lit = { cells: [[14, 1, 14]], block: TORCH };
    const raised = { box: [11, 1, 11, 17, 2, 17], block: 'stone_bricks' };
    expect(errorsOf(room([lit, raised], 3))).toEqual([expect.stringMatching(/^no door of the structure is reached on foot from where the owner stood \(x 16 y 0 z 2\): x 14 y 3 z 10/)]);
    const steps = { stairs: [14, 0, 7, 14, 2, 9], dir: 'south', block: 'stone_brick_stairs' };
    expect(errorsOf(room([lit, raised, steps], 3))).toEqual([]);
  });

  it('torchSpots: dark cells at least 10 apart along a floor, each floor its own', () => {
    const row = Array.from({ length: 25 }, (_, i) => ({ x: i, y: 0, z: 0 }));
    expect(torchSpots(row).map((c) => c.x)).toEqual([0, 10, 20]);
    expect(torchSpots([...row, { x: 0, y: 4, z: 0 }]).filter((c) => c.y === 4)).toHaveLength(1);
  });

  it('dark floors the only fault of a program: the bot stands its own torches (one shape more); not with another fault, nor for layers', () => {
    const p = scenePrompt({ ...flatHouse(), words: 'a house' });
    const deps = { check: p.check, origin: p.slice.origin, presets: new Map(), slice: p.slice };
    const ask = (structure: unknown, rotation = 0) => {
      const a = parseAnswer(JSON.stringify({ name: 'room', about: 'a room', structure, origin: [0, 0, 0], rotation }));
      if (!a.ok) throw new Error(a.errors.join('; '));
      const placed = placeAnswer(a.answer, p.slice.origin, new Map(), undefined, { slice: p.slice });
      if (!placed.ok) throw new Error(placed.errors.join('; '));
      return { a: a.answer, result: p.check(placed.placed) };
    };
    // a hall 27 long: one torch does not light it all
    const hall = [{ box: [2, 0, 10, 30, 5, 18], block: 'stone_bricks', fill: 'hollow' }, { cells: [[14, 1, 10]], block: DOOR }];
    const dark = ask({ program: { shapes: hall } });
    expect(dark.result.dark!.length).toBeGreaterThan(0);
    const lit = lightUp(dark.a, dark.result, deps)!;
    expect(lit.result.errors).toEqual([]);
    expect(lit.torches).toBeGreaterThan(1);
    const last = lit.answer.structure.program!.shapes.at(-1) as { cells: number[][]; block: { name: string } };
    expect([last.block.name, last.cells.length]).toEqual(['torch', lit.torches]);
    for (const [x, y, z] of last.cells) expect([x! > 2 && x! < 30, y, z! > 10 && z! < 18]).toEqual([true, 1, true]);
    // with a door no one reaches as well: a repair round's (the model's) to fix
    const high = ask({ program: { shapes: [...hall.slice(0, 1), { cells: [[14, 3, 10]], block: DOOR }] } });
    expect(high.result.errors).toHaveLength(2);
    expect(lightUp(high.a, high.result, deps)).toBeUndefined();
    // turned, or not a program: not the bot's to change
    expect(lightUp(ask({ program: { shapes: hall } }, 90).a, dark.result, deps)).toBeUndefined();
    expect(lightUp({ ...dark.a, structure: { layers: [['s']], legend: { s: 'stone' } } }, dark.result, deps)).toBeUndefined();
  });
});

// decision 0170 addendum 5: real calls of the owner's words on the hills (a large site, read as a summary), recorded
// and replayed through `!design`: the call thinks at the large site's effort, the answer is a program with its ground
// levelled and footed, the repair rounds fix what the checks named, and the design kept is the one of the day.
describe('a real castle on the hills, replayed (decision 0170 addendum 5)', () => {
  interface Recording {
    words: string;
    calls: number;
    name: string;
    size: { x: number; y: number; z: number };
    blocks: number;
    siteBlocks: number;
    digs: number;
    need: Record<string, number>;
    rounds: string[];
  }
  const KEY = `sk-ant-api03-${'x'.repeat(93)}AA`;
  const tmp = mkdtempSync(join(tmpdir(), 'bb-dg5-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  /** `!design <words>` on the hills with the recorded answers; the requests sent. */
  async function replay(file: string, args?: string[], world = hillsWorld()): Promise<{ rec: Recording; lines: string[]; sent: Record<string, unknown>[]; dir: string }> {
    const rec = JSON.parse(readFileSync(new URL(`../fixtures/design/${file}.json`, import.meta.url), 'utf8')) as Recording;
    const sent: Record<string, unknown>[] = [];
    let n = 0;
    const fetch = (async (_u: string | URL, init?: RequestInit) => {
      await Promise.resolve();
      sent.push(JSON.parse(init?.body as string) as Record<string, unknown>);
      return new Response(rec.rounds[Math.min(n++, rec.rounds.length - 1)], { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }) as typeof globalThis.fetch;
    const feet = { x: 1000.5, y: hillTop(1000, 1000) + 1, z: 1000.5 };
    const carried = new Map([['oak_planks', 128], ['cobblestone', 256], ['torch', 64], ['oak_log', 32]]);
    const home = new Map([['stone_bricks', 512], ['spruce_planks', 256], ['glass', 128]]);
    let t = Date.UTC(2026, 11, 10, 6);
    const dir = join(tmp, file, 'build', 'designs');
    const h: DesignHost = {
      config: resolveDesignConfig({ monthlyUsd: 40 }),
      dir,
      key: () => ({ state: 'set', key: KEY, source: 'file' }),
      fetch,
      log: silentLogger,
      world: () => world,
      asker: () => ({ pos: feet, yaw: 0 }),
      waypoint: () => undefined,
      dimension: () => 0,
      stock: () => ({ carried: new Map(carried), home: new Map(home) }),
      canGet: (items) => canGetOf(items),
      bill: (m) => billOf({ need: new Map(Object.entries(m)), loose: carried, home, recipes, furnaceNear: true }),
      taken: () => false,
      presets: () => loadPresets().presets,
      self: () => feet,
      now: () => (t += 1000),
      schema: blockSchema(),
    };
    const lines: string[] = [];
    await new DesignCommand(h).run({ sender: { kind: 'player', name: 'Owner', xuid: '1' }, args: args ?? rec.words.split(' '), reply: (m) => lines.push(m) });
    return { rec, lines, sent, dir };
  }

  it("the owner's castle: one call at the large site's effort (medium), a program 83 across; levelled, footed, lit, its gate reached", async () => {
    const { rec, lines, sent, dir } = await replay('castle-hills');
    expect(sent).toHaveLength(rec.calls);
    // the first round is the draw job's (Fable 5.2) at the large site's effort, its site said as a summary
    expect(sent[0]).toMatchObject({ model: 'claude-fable-5-2', output_config: { effort: 'medium' } });
    expect(JSON.stringify(sent[0]!.messages)).toMatch(/This site is large, so the grids below are a summary/);
    // (the name the answer gave; a folder holding another design of that name would keep it as <name>_2)
    const name = /^design ([a-z0-9_]+): /.exec(lines[1] ?? '')?.[1];
    expect(rec.name.startsWith(name!), lines.join(' | ')).toBe(true);
    const d = loadDesign(dir, name!)!;
    expect(d.blocks).toBe(rec.blocks);
    expect(d.siteBlocks).toBe(rec.siteBlocks);
    expect(d.digs.length).toBe(rec.digs);
    expect({ x: d.size[0], y: d.size[1], z: d.size[2] }).toEqual(rec.size);
    expect(d.need).toEqual(rec.need);
    // the answer kept is the program (a change starts from it)
    expect(d.answer?.structure.program?.shapes.length).toBeGreaterThan(20);
  });

  it("the cathedral: its only fault dark floors, the bot stands its own torches on them (no repair round)", async () => {
    const { rec, lines, sent, dir } = await replay('cathedral-hills');
    expect(sent).toHaveLength(1);
    expect(lines[1]).toMatch(/^design gothic_cathedral: /);
    const d = loadDesign(dir, 'gothic_cathedral')!;
    expect([d.blocks, d.siteBlocks, d.digs.length]).toEqual([rec.blocks, rec.siteBlocks, rec.digs]);
    expect({ x: d.size[0], y: d.size[1], z: d.size[2] }).toEqual(rec.size);
    // the torches are the program's last shape (a change keeps them), each on a floor the model's light did not reach
    const shapes = d.answer!.structure.program!.shapes as { cells?: number[][]; block?: { name: string } }[];
    expect(shapes.at(-1)).toMatchObject({ block: { name: 'torch' } });
    expect(shapes.at(-1)!.cells).toHaveLength(14);
  });

  it('a large site mostly not loaded is refused before any call, with the part to go to', async () => {
    const hills = hillsWorld();
    const half = new SceneWorld((x, y, z) => (z > 1060 ? undefined : hills.blockAt({ x, y, z })?.name));
    const { lines, sent } = await replay('castle-hills', undefined, half);
    expect(sent).toHaveLength(0);
    expect(lines).toEqual([expect.stringMatching(/^design: \d+% of the 192 x 192 site is not loaded, round -?\d+ -?\d+: bring me nearer \(!goto\) or ask for something smaller$/)]);
  });
});
