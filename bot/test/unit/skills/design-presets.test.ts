// decision 0170, docs/dev/design.md "Presets": every preset that ships with the bot (bot/data/presets) reads, its header
// says what its layers hold (size, bill, door), and it passes the checks every design passes on a site of its ground
// kind: on flat ground (level, turned too), dug into stone with a stairway down to its door (buried), across a ravine
// in copies (span); one drawn as a program (decision 0170 addendum 5) is that program expanded.
import { describe, expect, it } from 'vitest';
import { parseAnswer, placeAnswer, programLayers } from '../../../src/skills/build/design/answer.ts';
import { expandProgram, readProgram } from '../../../src/skills/build/design/program.ts';
import { doorFront, loadPresets, presetsText, presetStructure, PRESETS_DIR, turnCell, type Preset } from '../../../src/skills/build/design/presets.ts';
import { designSystem } from '../../../src/skills/build/design/prompt.ts';
import { buildDirs, loadStructure } from '../../../src/skills/build/formats/index.ts';
import { readLayers } from '../../../src/skills/build/formats/layers.ts';
import { itemsUsed, resolveBlocks } from '../../../src/skills/build/states.ts';
import { billNeeds } from '../../../src/skills/build/bill.ts';
import type { Cell } from '../../../src/skills/build/types.ts';
import { flatHouse, gapBridge, scenePrompt, stoneHouse, type Scene } from './design-scenes.ts';

const { presets, errors } = loadPresets();
const all = [...presets.values()];
const DIR: Record<string, [number, number]> = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };

/** A preset placed by an answer on a scene, checked. */
function check(sceneOf: () => Scene, words: string, answer: Record<string, unknown>) {
  const scene = sceneOf();
  scene.words = words;
  const p = scenePrompt(scene);
  const a = parseAnswer(JSON.stringify({ name: 'preset_check', about: 'a check', ...answer }));
  if (!a.ok) throw new Error(a.errors.join('; '));
  const placed = placeAnswer(a.answer, p.slice.origin, presets);
  if (!placed.ok) throw new Error(placed.errors.join('; '));
  return { result: p.check(placed.placed), slice: p.slice, placed: placed.placed };
}

describe('the presets that ship with the bot', () => {
  it('eight presets read, one of each ground kind at least', () => {
    expect(errors).toEqual([]);
    expect([...presets.keys()].sort()).toEqual(['animal_pen', 'bridge_segment', 'farm_shed', 'large_house', 'starter_house', 'storage_room', 'underground_house', 'watch_tower']);
    expect(new Set(all.map((p) => p.ground))).toEqual(new Set(['level', 'buried', 'span']));
  });

  it.each(all.map((p) => [p.name, p] as const))('%s: its header says what its layers hold (size, bill, door)', (_n, p: Preset) => {
    const t = presetStructure(p);
    const s = readLayers(JSON.stringify({ name: p.name, layers: t.layers, legend: t.legend }), p.name);
    expect([t.size.x, t.size.y, t.size.z]).toEqual(p.size);
    expect([s.size.x, s.size.y, s.size.z]).toEqual(p.size);
    const r = resolveBlocks(s.blocks);
    expect(r.refused).toEqual([]);
    const materials: Record<string, number> = {};
    for (const c of r.cells) for (const [item, n] of itemsUsed(c.placement)) materials[item] = (materials[item] ?? 0) + n;
    expect(Object.fromEntries(billNeeds(materials))).toEqual(p.bill);
    if (p.door) {
      // the door's cell holds a door or a gate (or is the open front of a shed), the cell in front of it is free
      const [x, y, z] = p.door.at;
      const at = s.blocks.find((b) => b.pos.x === x && b.pos.y === y && b.pos.z === z);
      if (at) expect(at.name).toMatch(/door$|fence_gate$/);
      const [dx, dz] = DIR[p.door.out]!;
      expect(s.blocks.some((b) => b.pos.x === x + dx && b.pos.z === z + dz && (b.pos.y === y || b.pos.y === y + 1))).toBe(false);
    }
    // the build folders find it (`!build file <name>`, `!build preset <name>`)
    expect(loadStructure(p.name, buildDirs({ 'no-config': true })).file).toBe(`${PRESETS_DIR}${p.name}.json`);
  });

  it.each(all.filter((p) => p.ground === 'level').map((p) => [p.name, p] as const))('%s passes the checks on flat ground, turned 0 and 90', (_n, p: Preset) => {
    for (const rotation of [0, 90]) {
      const { result } = check(flatHouse, 'a large build here', { structure: { preset: p.name }, origin: [12, -1, 12], rotation });
      expect(result.errors, `rotation ${rotation}`).toEqual([]);
    }
  });

  it.each(all.filter((p) => p.ground === 'buried').map((p) => [p.name, p] as const))('%s passes the checks dug into stone, a stairway dug from its door to the surface', (_n, p: Preset) => {
    const origin = { x: 16, y: -14, z: 10 };
    const f = doorFront(p, 0)!;
    const [dx, dz] = DIR[f.out]!;
    // the stairway: from the cell in front of the door, a step up each cell outwards, each step's cells 3 high
    const dig: number[][] = [];
    let c: Cell = { x: origin.x + f.at.x, y: origin.y + f.at.y, z: origin.z + f.at.z };
    while (c.y < 0) {
      dig.push([c.x, c.y, c.z, c.x, Math.min(c.y + 2, 0), c.z]);
      c = { x: c.x + dx, y: c.y + 1, z: c.z + dz };
    }
    const { result } = check(stoneHouse, 'a large underground house', { structure: { preset: p.name }, origin: [origin.x, origin.y, origin.z], rotation: 0, site: { dig } });
    expect(result.errors).toEqual([]);
    expect(result.digs.length).toBeGreaterThan(p.size[0] * p.size[2]);
  });

  it.each(all.filter((p) => p.ground === 'span').map((p) => [p.name, p] as const))('%s passes the checks in copies across a ravine, its ends on the banks', (_n, p: Preset) => {
    const scene = gapBridge();
    scene.words = 'a bridge across this gap';
    const o = scenePrompt(scene).slice.origin;
    // the ravine is x 106 to 114 (9 wide), the banks' grass at y 63: copies along x from 104, turned 270 (its z runs east)
    const step = p.repeat![2];
    const n = Math.ceil(12 / step);
    const { result, placed } = check(gapBridge, 'a bridge across this gap', { structure: { preset: p.name, repeat: n }, origin: [104 - o.x, 63 - o.y, 199 - o.z], rotation: 270 });
    expect(result.errors).toEqual([]);
    expect(placed.size.x).toBe(n * step);
  });

  // decision 0170 addendum 5: a preset drawn as a program keeps it, and its layers are that program expanded
  it.each(all.filter((p) => p.program).map((p) => [p.name, p] as const))('%s: its program expanded gives its layers cell for cell', (_n, p: Preset) => {
    const r = readProgram(p.program!);
    if (!r.ok) throw new Error(r.errors.join('; '));
    const e = expandProgram(r.program, { side: 256, tall: 128 });
    expect(e.min).toEqual([0, 0, 0]);
    const pl = programLayers(e, p.name);
    const cells = (layers: string[][], legend: Record<string, unknown>): string[] =>
      readLayers(JSON.stringify({ name: p.name, layers, legend }), p.name)
        .blocks.map((b) => `${b.pos.x},${b.pos.y},${b.pos.z} ${b.name} ${JSON.stringify(b.states ?? {})}`)
        .sort();
    const t = presetStructure(p);
    expect(cells(pl.layers, pl.legend)).toEqual(cells(t.layers, t.legend));
    expect(pl.clears.length).toBe((p.clear ?? []).reduce((n, b) => n + (Math.abs(b[3] - b[0]) + 1) * (Math.abs(b[4] - b[1]) + 1) * (Math.abs(b[5] - b[2]) + 1), 0));
  });

  it('the system block lists each preset with its footprint and door front by rotation', () => {
    const sys = designSystem(presets);
    for (const p of all) expect(sys).toContain(`- ${p.name}: ${p.about}.`);
    expect(presetsText(new Map())).toBe('There are no presets: always draw a new structure.');
    // a 7 x 7 house with its door in the middle of its north wall: the front is 3 0 -1 unturned, 7 0 3 turned 90
    const house: Preset = { ...presets.get('starter_house')!, size: [7, 6, 7], door: { at: [3, 1, 0], out: 'north' } };
    expect(doorFront(house, 0)).toEqual({ at: { x: 3, y: 1, z: -1 }, out: 'north' });
    expect(doorFront(house, 90)).toEqual({ at: { x: 7, y: 1, z: 3 }, out: 'east' });
    expect(doorFront(house, 180)).toEqual({ at: { x: 3, y: 1, z: 7 }, out: 'south' });
    expect(doorFront(house, 270)).toEqual({ at: { x: -1, y: 1, z: 3 }, out: 'west' });
    expect(turnCell(0, 0, 7, 5, 90)).toEqual([4, 0]);
  });
});
