// Track MA1: structure files that ship with the bot (bot/data/builds/, the last build folder; docs/build.md "Formats"):
//   - the lookup order: the built-in folder comes last, so a user's file of the same name wins
//   - `!build files` lists the built-in files, marked `built in`
//   - razkom (the owner's map art, Sponge v2) reads as 128 x 1 x 128 with 14565 red and 1819 black concrete
//   - `!build file razkom map <x z>` is accepted as a map art (both kinds keep their Java map colour on Bedrock), and
//     `!build file razkom x y z` (what `instant` previews) places every block
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fileEntries, filesLines } from '../../src/chat/commands-build.ts';
import { BILL_LINE_MAX } from '../../src/skills/build/bill.ts';
import { buildDirs, BUILTIN_BUILDS_DIR, listStructures, loadStructure } from '../../src/skills/build/formats/index.ts';
import { mapColourOf, mapColourRefusals } from '../../src/skills/build/mapart.ts';
import { parseSpec } from '../../src/skills/build/spec.ts';

const layers = JSON.stringify({ layers: [['#']], legend: { '#': 'stone' } });

describe('Track MA1: built-in structure files', () => {
  it('the built-in folder is bot/data/builds, found from the module, last in the lookup order', () => {
    expect(BUILTIN_BUILDS_DIR.replace(/\\/g, '/')).toMatch(/\/bot\/data\/builds\/$/);
    const dirs = buildDirs({ 'no-config': true }, {}, '/elsewhere');
    expect(dirs.at(-1)).toBe(BUILTIN_BUILDS_DIR);
    expect(loadStructure('razkom', dirs).file).toBe(join(BUILTIN_BUILDS_DIR, 'razkom.schem'));
  });

  it("a user's file of the same name wins; the built-in one still answers with its extension", () => {
    const own = mkdtempSync(join(tmpdir(), 'ma1-'));
    try {
      writeFileSync(join(own, 'razkom.json'), layers);
      const dirs = buildDirs({ builds: own, 'no-config': true }, {}, own);
      const mine = loadStructure('razkom', dirs);
      expect(mine.file).toBe(join(own, 'razkom.json'));
      expect(mine.blocks).toHaveLength(1);
      expect(loadStructure('razkom.schem', dirs).file).toBe(join(BUILTIN_BUILDS_DIR, 'razkom.schem'));
      // the listing: the user's first, the built-in one by its full name and marked
      const list = listStructures(dirs);
      const names = list.files.map((f) => [f.name, f.builtin ?? false]);
      expect(names[0]).toEqual(['razkom', false]);
      expect(names).toContainEqual(['razkom.schem', true]);
    } finally {
      rmSync(own, { recursive: true, force: true });
    }
  });

  it('!build files lists the built-in files, marked, within the chat line', () => {
    const list = listStructures([BUILTIN_BUILDS_DIR]);
    const r = list.files.find((f) => f.name === 'razkom')!;
    expect(r).toMatchObject({ builtin: true, format: 'schem', size: { x: 128, y: 1, z: 128 }, blocks: 16384 });
    expect(fileEntries({ files: [r], more: 0 })).toEqual([`razkom (built in, schem, 128x1x128, 16384 blocks, ${r.bytes} B)`]);
    const lines = filesLines(list);
    expect(lines[0]).toMatch(/^build files: .*razkom \(built in, schem, 128x1x128, 16384 blocks, /);
    for (const l of lines) expect(Buffer.byteLength(l, 'utf8')).toBeLessThanOrEqual(BILL_LINE_MAX);
    // a user's own file is not marked
    expect(fileEntries({ files: [{ ...r, name: 'mine', builtin: undefined }], more: 0 })[0]).toMatch(/^mine \(schem, /);
  });

  it('razkom reads as 128 x 1 x 128: 14565 red_concrete, 1819 black_concrete, nothing unknown', () => {
    const s = loadStructure('razkom', [BUILTIN_BUILDS_DIR]);
    expect(s.format).toBe('schem');
    expect(s.size).toEqual({ x: 128, y: 1, z: 128 });
    expect(s.blocks).toHaveLength(16384);
    const kinds = new Map<string, number>();
    for (const b of s.blocks) kinds.set(b.name, (kinds.get(b.name) ?? 0) + 1);
    expect(Object.fromEntries(kinds)).toEqual({ red_concrete: 14565, black_concrete: 1819 });
    expect(s.unknown ?? []).toEqual([]);
  });

  it('!build file razkom map <x z> is a map art of one map on the grid square, its colours kept on Bedrock', () => {
    const dirs = buildDirs({ 'no-config': true });
    const s = loadStructure('razkom', dirs);
    expect(mapColourRefusals(s.blocks)).toEqual([]);
    for (const k of ['red_concrete', 'black_concrete']) expect(mapColourOf(k)).toBeDefined();
    const r = parseSpec(['file', 'razkom', 'map', '100', '-500'], { feet: { x: 0, y: 64, z: 0 }, load: (n) => loadStructure(n, dirs), ground: () => 63 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.spec.label).toBe('file razkom map at 64 64 -576 (1x1 map from 64 -576)');
    expect(r.args).toEqual(['file', 'razkom', 'map', '64', '64', '-576']);
    expect(r.spec.places).toHaveLength(16384);
    const xs = r.spec.places.map((p) => p.pos.x);
    const zs = r.spec.places.map((p) => p.pos.z);
    expect([Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)]).toEqual([64, 191, -576, -449]);
    expect(r.spec.places.every((p) => p.pos.y === 64)).toBe(true);
  });

  it('!build file razkom x y z (the cells `instant` previews): every block at its place', () => {
    const dirs = buildDirs({ 'no-config': true });
    const r = parseSpec(['file', 'razkom', '-64', '61', '-64'], { feet: { x: 0, y: 64, z: 0 }, load: (n) => loadStructure(n, dirs) });
    expect(r.ok && r.spec.label).toBe('file razkom at -64 61 -64');
    expect(r.ok && r.spec.places.length).toBe(16384);
  });
});
