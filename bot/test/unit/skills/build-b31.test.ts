// Track B31 (decision 0160 addendum 2, docs/build.md "Pixels by map colour"): on a live 2 x 2 map art the dirt pixels
// turned into grass (green on the map, dirt is brown) and the end check could not see it: it took grass for the dirt
// placed (states.ts sameBlock, a house's rule). A map art's pixels are now checked by their map colour (grass on a dirt
// pixel is wrong, a block of the same colour is right), its dirt pixels are built as coarse dirt (the same map colour;
// grass does not spread to it), crafted from dirt and gravel, and an art built before has its dirt pixels made coarse dirt
// by the pixel check. The pixel round digs and places part by part (it made one section a column for the digs).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { billOf } from '../../../src/skills/build/bill.ts';
import { BuildJob, changedNote, type JobDeps } from '../../../src/skills/build/job.ts';
import { MAP_COLOURS, MAP_STABLE, mapColourOf, pixelRight, stablePixels } from '../../../src/skills/build/mapart.ts';
import { planBuild, type PlanOptions } from '../../../src/skills/build/plan.ts';
import { BuildProgress } from '../../../src/skills/build/progress.ts';
import { BuildRunner } from '../../../src/skills/build/runner.ts';
import { parseSpec } from '../../../src/skills/build/spec.ts';
import { sameBlock } from '../../../src/skills/build/states.ts';
import { key, type BuildBlock, type BuildSpec, type Cell } from '../../../src/skills/build/types.ts';
import { RecipeIndex, type CraftingDataPacket } from '../../../src/skills/craft/recipes.ts';
import { FakeBot, FakeInventory, FLOOR_Y, FlatWorld } from './build-fakes.ts';

const F = FLOOR_Y + 1;
const fx = JSON.parse(readFileSync(new URL('../fixtures/crafting-coarse-1.26.60.json', import.meta.url), 'utf8')) as CraftingDataPacket & { items: Record<string, string> };
const recipes = new RecipeIndex((id) => fx.items[String(id)]);
recipes.handle(fx);

/** A map art file of one layer (`kind(x, z)` a column's block), `w` x `d`, as the formats read it. */
const artFile = (w: number, d: number, kind: (x: number, z: number) => string, extra: BuildBlock[] = []) => ({
  name: 'art',
  size: { x: w, y: 1 + (extra.length ? 1 : 0), z: d },
  blocks: [...Array(w * d).keys()].map((i) => ({ pos: { x: i % w, y: extra.length ? 1 : 0, z: Math.floor(i / w) }, name: kind(i % w, Math.floor(i / w)) })).concat(extra),
});

/** `!build file art map <x> <y> <z>` over `file` (the map square of 0 0: the art at -64 -64). */
const mapSpecOf = (file: ReturnType<typeof artFile>): BuildSpec => {
  const r = parseSpec(['file', 'art', 'map', '0', String(F), '0'], { load: () => file });
  if (!r.ok) throw new Error(r.error);
  return r.spec;
};

/** A job over `spec` with the bot at `feet` in `w`, its cells marked done when `marked` (a done art resumed). */
function job(spec: BuildSpec, feet: Cell, w: FlatWorld, o: { marked?: boolean; inv?: Record<string, number> } = {}) {
  const bot = new FakeBot(w, new FakeInventory(o.inv ?? { white_wool: 256, stone: 256, coarse_dirt: 256, dirt: 64, cobblestone: 64 }), { x: feet.x + 0.5, y: feet.y, z: feet.z + 0.5 });
  const lines: string[] = [];
  const xs = spec.places.map((p) => p.pos.x);
  const zs = spec.places.map((p) => p.pos.z);
  const box = { min: { x: Math.min(...xs), y: F, z: Math.min(...zs) }, max: { x: Math.max(...xs), y: F, z: Math.max(...zs) } };
  const progress = o.marked ? new BuildProgress(undefined, { args: [], feet, label: spec.label, kind: spec.kind, box, total: spec.places.length, fetch: false }) : undefined;
  for (const p of o.marked ? spec.places : []) progress!.mark(p.pos);
  const deps: JobDeps = {
    world: w,
    position: () => bot.feet,
    plan: (sp: BuildSpec, po: PlanOptions) => Promise.resolve(planBuild(w, sp, po)),
    runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
    options: { scaffold: true, maxColumn: 6 },
    have: (it) => bot.inv.count(it),
    ...(progress ? { progress } : {}),
    log: { info: (m: string) => void lines.push(m), warn: (m: string) => void lines.push(m), error: () => {}, debug: () => {} },
  };
  const sv = progress ? BuildJob.survey(spec, w, progress) : undefined;
  const j = new BuildJob(spec, feet, deps, { max: 4096, ...(sv ? { survey: sv.survey, left: sv.left, leftovers: sv.leftovers } : {}) });
  return { bot, lines, job: j, survey: sv?.survey };
}

describe('Track B31: a map art pixel is right by its map colour (mapart.ts pixelRight)', () => {
  it('grass on a dirt pixel is wrong; dirt on a coarse dirt pixel is wrong (grass spreads to it); a block of the same colour is right', () => {
    expect(MAP_STABLE.dirt?.to).toBe('coarse_dirt');
    expect(mapColourOf('coarse_dirt')).toEqual(mapColourOf('dirt'));
    expect(MAP_COLOURS.coarse_dirt).toEqual([151, 109, 77]);
    expect(pixelRight('coarse_dirt', 'coarse_dirt')).toBe(true);
    expect(pixelRight('coarse_dirt', 'grass_block')).toBe(false);
    expect(pixelRight('coarse_dirt', 'dirt')).toBe(false);
    expect(pixelRight('dirt', 'grass_block')).toBe(false);
    // the same map colour, a block that stays: right (jungle planks and packed mud show dirt's brown)
    expect(pixelRight('coarse_dirt', 'jungle_planks')).toBe(true);
    expect(pixelRight('coarse_dirt', 'packed_mud')).toBe(true);
    expect(pixelRight('white_wool', 'white_concrete')).toBe(true);
    expect(pixelRight('white_wool', 'stone')).toBe(false);
    // Bedrock's colour differs from Java's for grass (tinted by the biome): no other block matches it
    expect(mapColourOf('grass_block')).toBeUndefined();
    expect(pixelRight('slime', 'grass_block')).toBe(false);
    // a block without a known colour: only itself (and what sameBlock calls the same block, but not grass for dirt)
    expect(pixelRight('lit_furnace', 'furnace')).toBe(true);
    expect(pixelRight('glass', 'tinted_glass')).toBe(false);
    // a house keeps its rule: grass where dirt was placed is the dirt placed
    expect(sameBlock('dirt', 'grass_block')).toBe(true);
  });
});

describe('Track B31: a map art plans its dirt pixels as coarse dirt (mapart.ts stablePixels, spec.ts mapSpec)', () => {
  it('the tops of dirt are coarse dirt (the file block kept as `was`), the note says it once; a hidden dirt cell stays dirt', () => {
    // 4 x 2: dirt on even x, wool on odd; one more column (x 1 z 1) has a dirt block under its wool (hidden)
    const file = artFile(4, 2, (x) => (x % 2 === 0 ? 'dirt' : 'white_wool'), [{ pos: { x: 1, y: 0, z: 1 }, name: 'dirt' }]);
    const spec = mapSpecOf(file);
    const tops = spec.places.filter((p) => p.pos.y === F + 1);
    expect(tops.filter((p) => p.name === 'coarse_dirt').length).toBe(4);
    expect(tops.filter((p) => p.name === 'dirt').length).toBe(0);
    expect(tops.filter((p) => p.name === 'coarse_dirt').every((p) => p.was === 'dirt')).toBe(true);
    const hidden = spec.places.find((p) => p.pos.y === F && p.pos.x === -64 + 1 && p.pos.z === -64 + 1);
    expect(hidden?.name).toBe('dirt');
    expect(hidden?.was).toBeUndefined();
    expect(spec.stable).toEqual([{ from: 'dirt', to: 'coarse_dirt', n: 4 }]);
    expect(spec.note).toBe('dirt pixels built as coarse_dirt (same map colour; grass does not spread to it)');
    // nothing to build as another block: no note
    const plain = mapSpecOf(artFile(2, 2, () => 'stone'));
    expect(plain.note).toBeUndefined();
    expect(plain.stable).toBeUndefined();
  });

  it('a valley art: its supports stay cobblestone, its dirt tops are coarse dirt, the valley note and this one both said', () => {
    const file = { name: 'art', size: { x: 1, y: 6, z: 3 }, blocks: [{ pos: { x: 0, y: 0, z: 0 }, name: 'stone' }, { pos: { x: 0, y: 5, z: 1 }, name: 'dirt' }, { pos: { x: 0, y: 0, z: 2 }, name: 'dirt' }] };
    const r = parseSpec(['file', 'art', 'map', '0', String(F), '0', 'valley'], { load: () => file, solid: (_x, y) => y < F });
    if (!r.ok) throw new Error(r.error);
    const art = r.spec.places.filter((p) => !p.support);
    expect(art.filter((p) => p.name === 'coarse_dirt').length).toBe(2);
    expect(r.spec.places.filter((p) => p.support).every((p) => p.name === 'cobblestone')).toBe(true);
    expect(r.spec.note).toMatch(/^valley .*; dirt pixels built as coarse_dirt \(same map colour; grass does not spread to it\)$/);
  });

  it('stablePixels: one top a column, supports never', () => {
    const out = stablePixels([
      { pos: { x: 0, y: 0, z: 0 }, name: 'dirt' },
      { pos: { x: 0, y: 1, z: 0 }, name: 'dirt' },
      { pos: { x: 1, y: 3, z: 0 }, name: 'dirt', support: true },
      { pos: { x: 1, y: 4, z: 0 }, name: 'stone' },
      { pos: { x: 2, y: 0, z: 0 }, name: 'minecraft:dirt' },
    ]);
    expect(out.places.map((p) => p.name)).toEqual(['dirt', 'coarse_dirt', 'dirt', 'stone', 'coarse_dirt']);
    expect(out.stable).toEqual([{ from: 'dirt', to: 'coarse_dirt', n: 2 }]);
  });
});

describe('Track B31: the end check of a map art by map colour (BuildJob.endCheck)', () => {
  // 8 x 4: dirt pixels on (x + z) even, white wool on odd (the art at -64 -64 on the map square of 0 0)
  const file = artFile(8, 4, (x, z) => ((x + z) % 2 === 0 ? 'dirt' : 'white_wool'));
  const at = (x: number, z: number): Cell => ({ x: -64 + x, y: F, z: -64 + z });

  it('a done art built before (dirt pixels, 3 of them grass now): resumed, its dirt pixels are made coarse dirt and counted', async () => {
    const spec = mapSpecOf(file);
    const w = new FlatWorld();
    // the art as built before: dirt where the file has dirt, 3 of them turned into grass
    for (let x = 0; x < 8; x++) for (let z = 0; z < 4; z++) w.set(at(x, z), (x + z) % 2 === 0 ? 'dirt' : 'white_wool');
    for (const c of [at(0, 0), at(2, 2), at(7, 3)]) w.set(c, 'grass_block');
    const t = job(spec, { x: -66, y: F, z: -64 }, w, { marked: true });
    // the resume: the dirt pixels are no other block (left), they are to build again
    expect(t.survey).toMatchObject({ done: 32, other: 0, remade: 16 });
    expect(await t.job.run()).toEqual({ state: 'done' });
    // before: `map pixels: 32 checked, 0 fixed`, the grass and the dirt left (grass taken for the dirt placed)
    for (let x = 0; x < 8; x++) for (let z = 0; z < 4; z++) expect(w.name(at(x, z))).toBe((x + z) % 2 === 0 ? 'coarse_dirt' : 'white_wool');
    expect(t.job.pixels).toEqual({ checked: 32, fixed: 16, wrong: 0, unread: 0, made: [{ from: 'dirt', to: 'coarse_dirt', n: 16 }] });
    expect(changedNote(t.job)).toContain('map pixels: 32 checked, 16 fixed (16 dirt pixels made coarse_dirt)');
  });

  it('an art built with coarse dirt: nothing to fix; grass on one of its pixels is fixed', async () => {
    const spec = mapSpecOf(file);
    const w = new FlatWorld();
    for (const p of spec.places) w.set(p.pos, p.name);
    w.set(at(4, 0), 'grass_block');
    const t = job(spec, { x: -66, y: F, z: -64 }, w, { marked: true });
    expect(t.survey).toMatchObject({ done: 32, other: 0, remade: 1 });
    expect(await t.job.run()).toEqual({ state: 'done' });
    expect(w.name(at(4, 0))).toBe('coarse_dirt');
    expect(changedNote(t.job)).toContain('map pixels: 32 checked, 1 fixed (1 dirt pixel made coarse_dirt)');
  });

  it('a new build places coarse dirt for its dirt pixels (no fix at the end)', async () => {
    const spec = mapSpecOf(file);
    const w = new FlatWorld();
    const t = job(spec, { x: -66, y: F, z: -64 }, w);
    expect(await t.job.run()).toEqual({ state: 'done' });
    for (let x = 0; x < 8; x++) for (let z = 0; z < 4; z++) expect(w.name(at(x, z))).toBe((x + z) % 2 === 0 ? 'coarse_dirt' : 'white_wool');
    expect(t.job.pixels).toEqual({ checked: 32, fixed: 0, wrong: 0, unread: 0 });
  });
});

describe('Track B31: the pixel round digs and places part by part (BuildJob.endCheck, plan.ts digs)', () => {
  it('wrong tops over 4 parts of a resumed art: one dig section and one place section a part, the dig first, the tops fixed', async () => {
    // a flat art 64 x 64 (4 parts of 32 x 32) of white wool, 24 of its pixels stone (6 a part), done and resumed: the
    // resume leaves the stone tops as another block (BuildJob.survey `left`); before, the pixel round's digs (a section a
    // column) skipped the cells a resume left, the places found them occupied, and the 24 tops stayed stone
    const places: BuildBlock[] = [];
    for (let x = 0; x < 64; x++) for (let z = 0; z < 64; z++) places.push({ pos: { x, y: F, z }, name: 'white_wool' });
    const spec: BuildSpec = { kind: 'file', label: 'art', places, map: true };
    const w = new FlatWorld();
    for (const p of places) w.set(p.pos, p.name);
    const wrong: Cell[] = [];
    for (const px of [0, 32]) for (const pz of [0, 32]) for (let i = 0; i < 6; i++) wrong.push({ x: px + 3 + 4 * i, y: F, z: pz + 2 + 3 * i });
    for (const c of wrong) w.set(c, 'stone');
    const t = job(spec, { x: -2, y: F, z: 0 }, w, { marked: true });
    expect(await t.job.run()).toEqual({ state: 'done' });
    for (const c of wrong) expect(w.name(c)).toBe('white_wool');
    const px = t.job.sections.filter((s) => s.spec.label.endsWith('[pixels]'));
    const digs = px.filter((s) => s.spec.kind === 'clear');
    const puts = px.filter((s) => s.spec.kind !== 'clear');
    // before: 24 dig sections (one a column) and one place section of 24 cells
    expect(digs.length).toBe(4);
    expect(puts.length).toBe(4);
    expect(digs.every((s) => s.spec.digs?.length === 6)).toBe(true);
    // each part's dig right before its places
    const kinds = px.map((s) => s.spec.kind);
    expect(kinds).toEqual(['clear', 'file', 'clear', 'file', 'clear', 'file', 'clear', 'file']);
    expect(t.job.pixels).toMatchObject({ checked: 4096, fixed: 24, wrong: 0 });
  });

  it('a clear with listed cells digs those only, the highest first', () => {
    const w = new FlatWorld();
    for (let y = F; y < F + 4; y++) w.set({ x: 2, y, z: 0 }, 'cobblestone');
    w.set({ x: 5, y: F, z: 0 }, 'stone');
    w.set({ x: 6, y: F, z: 0 }, 'stone'); // in the box, not listed: stays
    const digs = [
      { x: 5, y: F, z: 0 },
      { x: 2, y: F + 1, z: 0 },
      { x: 2, y: F + 3, z: 0 },
    ];
    const plan = planBuild(w, { kind: 'clear', label: 'pixels', places: [], box: { min: { x: 2, y: F, z: 0 }, max: { x: 6, y: F + 3, z: 0 } }, digs }, { start: { x: 0, y: F, z: 0 }, scaffold: true, maxColumn: 6 });
    const dug = plan.steps.filter((s) => s.op === 'dig').map((s) => ('pos' in s ? key(s.pos) : ''));
    expect(dug).toEqual([key({ x: 2, y: F + 3, z: 0 }), key({ x: 2, y: F + 1, z: 0 }), key({ x: 5, y: F, z: 0 })]);
    expect(plan.work).toBe(3);
  });
});

describe('Track B31: coarse dirt for a live art is crafted from dirt and gravel (bill.ts, the server recipe)', () => {
  it('1 806 dirt pixels with 2 dirt and 4 gravel at home: 452 crafts, the rest of the dirt and the gravel got', () => {
    const bill = billOf({ need: new Map([['coarse_dirt', 1806]]), loose: new Map(), home: new Map([['dirt', 2], ['gravel', 4]]), recipes });
    const it = bill.items.find((i) => i.item === 'coarse_dirt')!;
    expect(it).toMatchObject({ need: 1806, make: 1806, how: 'craft', short: 0 });
    expect(it.from).toBe('904 dirt, 904 gravel');
    expect(bill.crafts.find((c) => c.item === 'coarse_dirt')).toBeDefined();
    expect(bill.get.find((g) => g.item === 'gravel')?.n).toBe(900);
    expect(bill.get.find((g) => g.item === 'dirt')?.n).toBe(902);
    expect(bill.cannot).toEqual([]);
  });
});
