// Track B39: the helpers of the offline measure of the builds the survival builder skipped cells of or spent much
// scaffold on (build-b39.test.ts): presets dug into level ground, the underground_house preset dug into a stone hill (the
// dig-out alone, round after round as `!build design` does it), and the columns of the plans by part and height.
import { shippedPresets } from '../../../src/skills/build/design/presets.ts';
import { presetStructure } from '../../../src/skills/build/design/presets.ts';
import { placeStructure } from '../../../src/skills/build/formats/index.ts';
import { readLayers } from '../../../src/skills/build/formats/layers.ts';
import { planBuild, type Plan } from '../../../src/skills/build/plan.ts';
import { key, type BuildSpec, type Cell } from '../../../src/skills/build/types.ts';
import { fileSpec, GROUND, shapeOf, ShapeWorld, walkLen } from './build-b35-measure.ts';

const F = GROUND + 1;

/** A shipped preset's build as a file spec at `corner`. */
export function presetSpec(name: string, corner: Cell): BuildSpec {
  const p = shippedPresets().get(name)!;
  const t = presetStructure(p);
  return fileSpec(JSON.stringify({ name: p.name, layers: t.layers, legend: t.legend }), corner, name);
}

/** A level preset's structure at `corner` (its layer 0 in the ground's top layer: those cells and its clear boxes dug first). */
export function levelPreset(w: ShapeWorld, name: string, corner: Cell): BuildSpec {
  const p = shippedPresets().get(name)!;
  const t = presetStructure(p);
  const text = JSON.stringify({ name: p.name, layers: t.layers, legend: t.legend });
  const s = readLayers(text, p.name);
  const places = placeStructure(s, corner);
  for (const b of places) if (b.pos.y <= GROUND) w.set(b.pos, 'air');
  for (const [x1, y1, z1, x2, y2, z2] of t.clear)
    for (let x = x1; x <= x2; x++) for (let y = y1; y <= y2; y++) for (let z = z1; z <= z2; z++) if (corner.y + y <= GROUND) w.set({ x: corner.x + x, y: corner.y + y, z: corner.z + z }, 'air');
  return fileSpec(text, corner, name);
}

export interface DigMeasure {
  cells: number;
  rounds: number;
  firstDug: number;
  firstSkipped: number;
  dug: number;
  left: number;
  columns: number;
  columnBlocks: number;
  moves: number;
  walked: number;
  unreachable: number;
}

/**
 * The cellar of the e2e build-design `cellar`: a stone hill 15 high (31 x 31, grass on top) round (0, 0), the
 * underground_house preset's box dug into it with its floor 2 over the flat ground, and the stairway from its door west
 * up to the top; the digs as `!build design` makes them (its clear boxes, its own cells, the stairway), the bot on the
 * hill's top over the house.
 */
export function cellar(): { w: ShapeWorld; digs: Cell[]; start: Cell } {
  const w = new ShapeWorld();
  const topY = F + 14;
  for (let x = -15; x <= 15; x++) for (let z = -15; z <= 15; z++) for (let y = F; y <= topY - 1; y++) w.set({ x, y, z }, y === topY - 1 ? 'grass_block' : 'stone');
  const p = shippedPresets().get('underground_house')!;
  const t = presetStructure(p);
  const s = readLayers(JSON.stringify({ name: p.name, layers: t.layers, legend: t.legend }), p.name);
  const at = { x: 2, y: F + 1, z: -4 };
  const places = placeStructure(s, at);
  const clear = [];
  for (const [x1, y1, z1, x2, y2, z2] of t.clear) for (let x = x1; x <= x2; x++) for (let y = y1; y <= y2; y++) for (let z = z1; z <= z2; z++) clear.push({ pos: { x, y, z }, name: 'air' });
  const cells = new Map<string, Cell>();
  for (const b of [...placeStructure({ size: s.size, blocks: clear }, at), ...places]) cells.set(key(b.pos), b.pos);
  // the stairway: from the door's cell west and one up a step, 3 high, to the top
  const door = p.door!;
  let c = { x: at.x + door.at[0], y: at.y + door.at[1], z: at.z + door.at[2] };
  while (c.y < topY) {
    for (let y = c.y; y <= Math.min(c.y + 2, topY); y++) cells.set(key({ x: c.x, y, z: c.z }), { x: c.x, y, z: c.z });
    c = { x: c.x - 1, y: c.y + 1, z: c.z };
  }
  const digs = [...cells.values()].filter((d) => w.blockAt(d)!.boxes.length > 0).sort((a, b) => b.y - a.y || a.x - b.x || a.z - b.z);
  return { w, digs, start: { x: 0, y: topY, z: 0 } };
}

/** The dig-out measured offline: planned from where the bot is, applied, planned again for what is left (8 rounds at most). */
export function measureDig(w: ShapeWorld, digs: readonly Cell[], start: Cell, label = 'dig'): DigMeasure {
  let at = { ...start };
  const m: DigMeasure = { cells: digs.length, rounds: 0, firstDug: 0, firstSkipped: 0, dug: 0, left: 0, columns: 0, columnBlocks: 0, moves: 0, walked: 0, unreachable: 0 };
  const go = (to: Cell): void => {
    if (key(to) === key(at)) return;
    m.moves++;
    const d = walkLen(w, at, to);
    if (d === undefined) {
      m.unreachable++;
      m.walked += Math.abs(to.x - at.x) + Math.abs(to.z - at.z);
    } else m.walked += d;
    at = to;
  };
  let left = [...digs];
  for (let r = 0; r < 8 && left.length; r++) {
    let min = { ...left[0]! };
    let max = { ...left[0]! };
    for (const c of left) {
      min = { x: Math.min(min.x, c.x), y: Math.min(min.y, c.y), z: Math.min(min.z, c.z) };
      max = { x: Math.max(max.x, c.x), y: Math.max(max.y, c.y), z: Math.max(max.z, c.z) };
    }
    const spec: BuildSpec = { kind: 'clear', label, places: [], box: { min, max }, digs: left };
    const plan: Plan = planBuild(w, spec, { start: at, scaffold: true, safeEdge: 3, maxColumn: 6, shapeOf });
    m.rounds++;
    let dug = 0;
    for (const s of plan.steps) {
      if (s.op === 'dig') {
        if (s.stand) go(s.stand);
        w.set(s.pos, 'air');
        dug++;
      } else if (s.op === 'pillar') {
        const on = at.x === s.base.x && at.z === s.base.z && at.y > s.base.y;
        if (!on) {
          go(s.base);
          m.columns++;
        }
        const from = on ? at.y - s.base.y : 0;
        for (let k = from; k < s.height; k++) w.set({ x: s.base.x, y: s.base.y + k, z: s.base.z }, 'netherrack');
        m.columnBlocks += s.height - from;
        at = { x: s.base.x, y: s.base.y + s.height, z: s.base.z };
      } else if (s.op === 'descend') {
        for (let k = 0; k < s.height; k++) w.set({ x: s.base.x, y: s.base.y + k, z: s.base.z }, 'air');
        at = s.base;
      }
    }
    if (r === 0) {
      m.firstDug = dug;
      m.firstSkipped = plan.skipped.length;
    }
    m.dug += dug;
    left = left.filter((c) => w.blockAt(c)!.boxes.length > 0);
    if (!dug) break;
  }
  m.left = left.length;
  return m;
}

export function digLine(name: string, m: DigMeasure): string {
  return `${name}: ${m.dug} dug of ${m.cells} in ${m.rounds} rounds (the first ${m.firstDug} dug, ${m.firstSkipped} skipped), ${m.left} left; ${m.columns} columns of ${m.columnBlocks} blocks; ${m.moves} walks of ${m.walked} blocks, ${m.unreachable} unreachable`;
}

/** The columns of the plans: by where their base stands (`part`), their count, blocks, cells placed from their tops. */
export function columnStats(part: (c: Cell) => string): { onPlan: (p: Plan) => void; line: () => string } {
  const by = new Map<string, { n: number; blocks: number; placed: number; hist: Map<number, number> }>();
  const bands = new Map<string, { n: number; placed: number }>();
  let cur: { part: string; h: number; placed: number } | undefined;
  const close = (): void => {
    if (!cur) return;
    const e = by.get(cur.part) ?? { n: 0, blocks: 0, placed: 0, hist: new Map<number, number>() };
    e.n++;
    e.blocks += cur.h;
    e.placed += cur.placed;
    const b = Math.min(4, Math.floor(cur.placed / 4));
    e.hist.set(b, (e.hist.get(b) ?? 0) + 1);
    by.set(cur.part, e);
    const band = cur.h <= 6 ? '1-6' : cur.h <= 10 ? '7-10' : '11+';
    const bb = bands.get(band) ?? { n: 0, placed: 0 };
    bb.n++;
    bb.placed += cur.placed;
    bands.set(band, bb);
    cur = undefined;
  };
  let base: Cell | undefined;
  const onPlan = (p: Plan): void => {
    for (const st of p.steps) {
      if (st.op === 'pillar') {
        if (cur && base?.x === st.base.x && base.z === st.base.z && base.y === st.base.y) cur.h = st.height;
        else {
          close();
          base = st.base;
          cur = { part: part(st.base), h: st.height, placed: 0 };
        }
      } else if (st.op === 'descend') close();
      else if (st.op === 'place' && st.top && cur) cur.placed++;
    }
    close();
  };
  const line = (): string => [...by].map(([k, e]) => `${k}: ${e.n} columns of ${e.blocks} blocks, ${e.placed} placed from their tops (by cells a column: ${[...e.hist].sort((a, b) => a[0] - b[0]).map(([b, n]) => `${b * 4}${b === 4 ? '+' : `-${b * 4 + 3}`}:${n}`).join(' ')})`).join('; ') + `; by height: ${[...bands].map(([k, v]) => `${k} high ${v.n} columns, ${v.placed} cells`).join(', ')}`;
  return { onPlan, line };
}
