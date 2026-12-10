// A structure drawn as a program of shapes (decision 0170 addendum 5, docs/dev/design.md "Shapes"): the answer of a
// large design names boxes, cylinders, cones, domes, roofs, arches, lines, stairs and single cells, components drawn once
// and placed many times with a turn or a flip, repeats along a line, copies round a centre and mirror images, and the
// bot expands them into cells. A castle of a hundred thousand blocks is a few hundred shapes: an answer the model writes
// in one call, and a change is a change of the program.
//
//   { "materials": { "wall": { "mix": [["stone_bricks", 6], ["mossy_stone_bricks", 2], ["cracked_stone_bricks", 1]] } },
//     "parts": { "tower": [ { "cylinder": [0, 0, 0, 8, 20, 8], "block": "$wall", "fill": "hollow" },
//                           { "cone": [-1, 21, -1, 9, 30, 9], "block": "dark_oak_planks" } ] },
//     "shapes": [ { "box": [10, 0, 10, 50, 14, 50], "block": "$wall", "fill": "walls", "thick": 2 },
//                 { "part": "tower", "at": [6, 0, 6], "ring": { "around": [6, 6, 54, 54], "count": 4 } },
//                 { "arch": [28, 0, 9, 32, 7, 12], "block": "air" } ] }
//
// Rules (the same for every shape):
//   - coordinates are cells, boxes [x1, y1, z1, x2, y2, z2] with corners inclusive in either order;
//   - later shapes write over earlier ones; "air" makes a cell empty (dug if the world holds a block there), a cell no
//     shape wrote is left as the world has it;
//   - `only` writes only over cells holding one of the named blocks, `keep` only into cells no shape wrote yet;
//   - `repeat` [n, dx, dy, dz] draws n copies, each moved by the step; `ring` { around: [x1, z1, x2, z2], count: 2 or 4 }
//     copies turned a half or a quarter round the middle of that footprint; `mirror` { x: [a, b], z: [a, b] } adds the
//     images across the middle of a span (x becomes a + b - x), states turned with them (a stair's way up, a door's
//     facing and hinge, a torch's wall);
//   - a block is an id, { name, states }, "$<material>", or a mix { mix: [[block, weight], ...] } chosen per cell by a
//     hash of the cell (the same answer always gives the same cells).
// A part is drawn in its own coordinates; `{ part, at, turn, flip }` moves its 0, 0, 0 to `at`, a turn or a flip turning
// it inside the box of its cells first (that box keeps its min corner, as a structure file is turned: formats/index.ts
// placeStructure). Expansion is deterministic and pure (unit-tested).
import { blockId } from '../types.ts';
import { DIRECTION, FACING, TRAPDOOR_DIRECTION, WEIRDO, rotateStates, type Cardinal } from '../states.ts';

export type Box6 = [number, number, number, number, number, number];
type StateValue = string | number | boolean;
/** A plain block: an id or { name, states }. */
export type PlainBlock = string | { name: string; states?: Record<string, StateValue> };

/** Shapes a program may hold (its parts' too). */
export const MAX_SHAPES = 1500;
/** Named parts a program may define. */
export const MAX_PARTS = 64;
/** Parts placing parts: at most this deep. */
export const MAX_PART_DEPTH = 4;
/** Cells one `cells` shape may list. */
export const MAX_LIST_CELLS = 4096;
/** Copies of a `repeat` at most. */
export const MAX_REPEAT_COPIES = 256;
/** Cell writes in all (copies included): a program beyond this is refused before it runs long. */
export const MAX_WRITES = 40_000_000;
/** A part's own frame at most on each axis. */
export const MAX_PART_SIDE = 256;
/** Distinct blocks (a name with its states) in one program. */
export const MAX_KINDS = 2000;

const SHAPE_KEYS = ['box', 'cylinder', 'cone', 'pyramid', 'dome', 'sphere', 'roof', 'arch', 'line', 'stairs', 'cells', 'part', 'group'] as const;
type ShapeKind = (typeof SHAPE_KEYS)[number];
const FILLS = ['solid', 'hollow', 'outline', 'walls', 'frame'] as const;
type Fill = (typeof FILLS)[number];
const CARDINALS: readonly Cardinal[] = ['north', 'south', 'east', 'west'];

/** A program as the answer gives it (checked field by field by `readProgram`). */
export interface ProgramInput {
  shapes: unknown[];
  parts?: Record<string, unknown>;
  materials?: Record<string, unknown>;
}

/** A block reference after reading: a fixed block, air, or a mix. */
type BlockRef = { t: 'air' } | { t: 'block'; b: { name: string; states?: Record<string, StateValue> } } | { t: 'mix'; opts: { b: { name: string; states?: Record<string, StateValue> }; w: number }[] };

interface Mods {
  repeat?: [number, number, number, number];
  ring?: { around: [number, number, number, number]; count: 2 | 4 };
  mirror?: { x?: [number, number]; z?: [number, number] };
  only?: string[];
  keep?: boolean;
}

type Shape = Mods &
  (
    | { kind: 'box'; box: Box6; block: BlockRef; fill: Fill; thick: number }
    | { kind: 'cylinder'; box: Box6; block: BlockRef; fill: Fill; thick: number; axis: 'x' | 'y' | 'z' }
    | { kind: 'cone'; box: Box6; block: BlockRef; fill: Fill }
    | { kind: 'pyramid'; box: Box6; block: BlockRef; fill: Fill }
    | { kind: 'dome'; box: Box6; block: BlockRef; fill: Fill; thick: number }
    | { kind: 'sphere'; box: Box6; block: BlockRef; fill: Fill; thick: number }
    | { kind: 'roof'; foot: [number, number, number, number, number]; style: 'gable' | 'hip' | 'shed' | 'flat'; ridge: 'x' | 'z'; toward: Cardinal; block: BlockRef; cap: BlockRef | undefined; gable: BlockRef | undefined; under: BlockRef | undefined; overhang: number }
    | { kind: 'arch'; box: Box6; block: BlockRef; style: 'round' | 'pointed'; axis: 'x' | 'z' }
    | { kind: 'line'; box: Box6; block: BlockRef }
    | { kind: 'stairs'; box: Box6; block: BlockRef; dir: Cardinal; under: BlockRef | undefined }
    | { kind: 'cells'; cells: [number, number, number][]; block: BlockRef }
    | { kind: 'part'; part: string; at: [number, number, number]; turn: 0 | 90 | 180 | 270; flip: 'x' | 'z' | undefined }
    | { kind: 'group'; shapes: Shape[] }
  );

/** A program read and checked: its shapes and parts, or what is wrong (each a line for a repair round). */
export interface Program {
  shapes: Shape[];
  parts: Map<string, Shape[]>;
}

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const COORD = 4096;
const isCoord = (v: unknown): v is number => isInt(v) && Math.abs(v) <= COORD;

/** Read a program; every problem a line naming where (`structure.shapes[3].box`). */
export function readProgram(input: ProgramInput, where = 'structure'): { ok: true; program: Program } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const err = (path: string, what: string): void => {
    if (errors.length < 40) errors.push(`${path}: ${what}`);
  };
  // materials: named blocks ("$wall")
  const materials = new Map<string, BlockRef>();
  const matRaw = input.materials ?? {};
  if (typeof matRaw !== 'object' || Array.isArray(matRaw)) err(`${where}.materials`, 'an object of named blocks ({ "wall": "stone_bricks" })');
  else {
    for (const [k, v] of Object.entries(matRaw)) {
      if (!/^[a-z][a-z0-9_]{0,23}$/.test(k)) {
        err(`${where}.materials.${k}`, 'a name of lower case letters, digits and _');
        continue;
      }
      const r = blockRef(v, `${where}.materials.${k}`, err, undefined);
      if (r) materials.set(k, r);
    }
  }
  let count = 0;
  const partNames = new Set(Object.keys(input.parts ?? {}));
  const readList = (list: unknown, path: string, depth: number): Shape[] => {
    if (!Array.isArray(list)) {
      err(path, 'a list of shapes');
      return [];
    }
    const out: Shape[] = [];
    list.forEach((raw, i) => {
      if (++count > MAX_SHAPES) {
        if (count === MAX_SHAPES + 1) err(path, `more than ${MAX_SHAPES} shapes in all: use parts, repeat, ring and mirror for what repeats`);
        return;
      }
      const s = readShape(raw, `${path}[${i}]`, depth);
      if (s) out.push(s);
    });
    return out;
  };
  const readShape = (raw: unknown, path: string, depth: number): Shape | undefined => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      err(path, `a shape object (one of ${SHAPE_KEYS.join(', ')})`);
      return undefined;
    }
    const o = raw as Record<string, unknown>;
    const kinds = SHAPE_KEYS.filter((k) => k in o);
    if (kinds.length !== 1) {
      err(path, kinds.length ? `one kind of shape per object, not ${kinds.join(' and ')}` : `no shape: give one of ${SHAPE_KEYS.join(', ')}`);
      return undefined;
    }
    const kind = kinds[0]!;
    const allowed = new Set<string>([kind, 'repeat', 'ring', 'mirror', 'only', 'keep', ...ALLOWED[kind]]);
    for (const k of Object.keys(o)) if (!allowed.has(k)) err(`${path}.${k}`, `not a field of a ${kind} (its fields: ${[kind, ...ALLOWED[kind], 'repeat', 'ring', 'mirror', 'only', 'keep'].join(', ')})`);
    const mods = readMods(o, path);
    if (!mods) return undefined;
    const block = (key = 'block', optional = false): BlockRef | undefined => {
      if (o[key] === undefined) {
        if (!optional) err(`${path}.${key}`, 'missing: a block id, { "name", "states" }, "$material", "air" or { "mix": [...] }');
        return undefined;
      }
      return blockRef(o[key], `${path}.${key}`, err, materials);
    };
    const fill = (dflt: Fill, allowedFills: readonly Fill[]): Fill | undefined => {
      const f = o.fill ?? dflt;
      if (typeof f !== 'string' || !allowedFills.includes(f as Fill)) {
        err(`${path}.fill`, `one of ${allowedFills.join(', ')}`);
        return undefined;
      }
      return f as Fill;
    };
    const thick = (): number => {
      const t = o.thick ?? 1;
      if (!isInt(t) || t < 1 || t > 16) {
        err(`${path}.thick`, 'a whole number 1 to 16');
        return 1;
      }
      return t;
    };
    const box = (key: string): Box6 | undefined => {
      const b = o[key];
      if (!Array.isArray(b) || b.length !== 6 || !b.every(isCoord)) {
        err(`${path}.${key}`, `[x1, y1, z1, x2, y2, z2]: six whole numbers (corners inclusive)`);
        return undefined;
      }
      return norm(b as Box6);
    };
    switch (kind) {
      case 'box': {
        const b = box('box');
        const bl = block();
        const f = fill('solid', FILLS);
        return b && bl && f ? { kind, box: b, block: bl, fill: f, thick: thick(), ...mods } : undefined;
      }
      case 'cylinder': {
        const b = box('cylinder');
        const bl = block();
        const f = fill('solid', ['solid', 'hollow', 'walls']);
        const axis = o.axis ?? 'y';
        if (axis !== 'x' && axis !== 'y' && axis !== 'z') err(`${path}.axis`, '"x", "y" or "z" (the way the cylinder runs; "y" stands up)');
        return b && bl && f ? { kind, box: b, block: bl, fill: f, thick: thick(), axis: axis === 'x' || axis === 'z' ? axis : 'y', ...mods } : undefined;
      }
      case 'cone':
      case 'pyramid': {
        const b = box(kind);
        const bl = block();
        const f = fill('solid', ['solid', 'hollow']);
        return b && bl && f ? { kind, box: b, block: bl, fill: f, ...mods } : undefined;
      }
      case 'dome':
      case 'sphere': {
        const b = box(kind);
        const bl = block();
        const f = fill('solid', ['solid', 'hollow']);
        return b && bl && f ? { kind, box: b, block: bl, fill: f, thick: thick(), ...mods } : undefined;
      }
      case 'roof': {
        const r = o.roof;
        if (!Array.isArray(r) || r.length !== 5 || !r.every(isCoord)) {
          err(`${path}.roof`, '[x1, y, z1, x2, z2]: the footprint it covers and the y of its lowest row (the eaves)');
          return undefined;
        }
        const [x1, y, z1, x2, z2] = r;
        const foot: [number, number, number, number, number] = [Math.min(x1!, x2!), y!, Math.min(z1!, z2!), Math.max(x1!, x2!), Math.max(z1!, z2!)];
        const style = o.style ?? 'gable';
        if (style !== 'gable' && style !== 'hip' && style !== 'shed' && style !== 'flat') {
          err(`${path}.style`, '"gable", "hip", "shed" or "flat"');
          return undefined;
        }
        const dx = foot[3] - foot[0] + 1;
        const dz = foot[4] - foot[2] + 1;
        const ridge = o.ridge ?? (dx >= dz ? 'x' : 'z');
        if (ridge !== 'x' && ridge !== 'z') err(`${path}.ridge`, '"x" or "z": the way the ridge runs');
        const toward = o.toward ?? 'north';
        if (typeof toward !== 'string' || !CARDINALS.includes(toward as Cardinal)) err(`${path}.toward`, 'north, south, east or west: the side a shed roof rises toward');
        const ov = o.overhang ?? 0;
        if (!isInt(ov) || ov < 0 || ov > 4) err(`${path}.overhang`, 'a whole number 0 to 4');
        const bl = block();
        if (bl?.t === 'block' && style !== 'flat' && !blockId(bl.b.name).endsWith('_stairs')) err(`${path}.block`, `a ${style} roof is laid in stairs (a *_stairs id); "${bl.b.name}" is not`);
        const cap = block('cap', true);
        const gable = block('gable', true);
        const under = block('under', true);
        return bl ? { kind, foot, style, ridge: ridge === 'z' ? 'z' : 'x', toward: (CARDINALS.includes(toward as Cardinal) ? toward : 'north') as Cardinal, block: bl, cap, gable, under, overhang: isInt(ov) ? Math.max(0, Math.min(4, ov)) : 0, ...mods } : undefined;
      }
      case 'arch': {
        const b = box('arch');
        const bl = block();
        const style = o.style ?? 'round';
        if (style !== 'round' && style !== 'pointed') err(`${path}.style`, '"round" or "pointed"');
        let axis = o.axis;
        if (b && axis === undefined) axis = b[3] - b[0] >= b[5] - b[2] ? 'x' : 'z';
        if (axis !== 'x' && axis !== 'z') err(`${path}.axis`, '"x" or "z": the way the arch\'s width runs');
        return b && bl ? { kind, box: b, block: bl, style: style === 'pointed' ? 'pointed' : 'round', axis: axis === 'z' ? 'z' : 'x', ...mods } : undefined;
      }
      case 'line': {
        const b = o.line;
        if (!Array.isArray(b) || b.length !== 6 || !b.every(isCoord)) {
          err(`${path}.line`, '[x1, y1, z1, x2, y2, z2]: its two ends');
          return undefined;
        }
        const bl = block();
        return bl ? { kind, box: b as Box6, block: bl, ...mods } : undefined;
      }
      case 'stairs': {
        const b = box('stairs');
        const bl = block();
        const dir = o.dir;
        if (typeof dir !== 'string' || !CARDINALS.includes(dir as Cardinal)) {
          err(`${path}.dir`, 'north, south, east or west: the way one walks up them');
          return undefined;
        }
        if (bl?.t === 'block' && !blockId(bl.b.name).endsWith('_stairs')) err(`${path}.block`, `a staircase is laid in stairs (a *_stairs id); "${bl.b.name}" is not`);
        const under = block('under', true);
        return b && bl ? { kind, box: b, block: bl, dir: dir as Cardinal, under, ...mods } : undefined;
      }
      case 'cells': {
        const c = o.cells;
        if (!Array.isArray(c) || !c.length || c.length > MAX_LIST_CELLS || !c.every((p) => Array.isArray(p) && p.length === 3 && p.every(isCoord))) {
          err(`${path}.cells`, `a list of [x, y, z] (1 to ${MAX_LIST_CELLS})`);
          return undefined;
        }
        const bl = block();
        return bl ? { kind, cells: c as [number, number, number][], block: bl, ...mods } : undefined;
      }
      case 'part': {
        const name = o.part;
        if (typeof name !== 'string' || !partNames.has(name)) {
          err(`${path}.part`, `the name of a part (${[...partNames].join(', ') || 'none defined'})`);
          return undefined;
        }
        const at = o.at ?? [0, 0, 0];
        if (!Array.isArray(at) || at.length !== 3 || !at.every(isCoord)) {
          err(`${path}.at`, '[x, y, z]: where the part\'s min corner goes');
          return undefined;
        }
        const turn = o.turn ?? 0;
        if (turn !== 0 && turn !== 90 && turn !== 180 && turn !== 270) err(`${path}.turn`, '0, 90, 180 or 270 (clockwise seen from above)');
        const flip = o.flip;
        if (flip !== undefined && flip !== 'x' && flip !== 'z') err(`${path}.flip`, '"x" (east and west swap) or "z" (north and south)');
        if (depth >= MAX_PART_DEPTH) {
          err(path, `parts placed in parts at most ${MAX_PART_DEPTH} deep`);
          return undefined;
        }
        return { kind, part: name, at: at as [number, number, number], turn: turn === 90 || turn === 180 || turn === 270 ? turn : 0, flip: flip === 'x' || flip === 'z' ? flip : undefined, ...mods };
      }
      case 'group': {
        const shapes = readList(o.group, `${path}.group`, depth);
        return { kind, shapes, ...mods };
      }
    }
  };
  const readMods = (o: Record<string, unknown>, path: string): Mods | undefined => {
    const m: Mods = {};
    if (o.repeat !== undefined) {
      const r = o.repeat;
      if (!Array.isArray(r) || r.length !== 4 || !r.every(isCoord) || (r[0]!) < 1 || (r[0]!) > MAX_REPEAT_COPIES) {
        err(`${path}.repeat`, `[count, dx, dy, dz]: 1 to ${MAX_REPEAT_COPIES} copies, each moved by the step`);
        return undefined;
      }
      m.repeat = r as [number, number, number, number];
    }
    if (o.ring !== undefined) {
      const r = o.ring as { around?: unknown; count?: unknown } | undefined;
      const a = r?.around;
      if (!r || typeof r !== 'object' || !Array.isArray(a) || a.length !== 4 || !a.every(isCoord) || (r.count !== 2 && r.count !== 4)) {
        err(`${path}.ring`, '{ "around": [x1, z1, x2, z2], "count": 2 or 4 }: copies turned a half or a quarter round the middle of that footprint');
        return undefined;
      }
      const [x1, z1, x2, z2] = a;
      const around: [number, number, number, number] = [Math.min(x1!, x2!), Math.min(z1!, z2!), Math.max(x1!, x2!), Math.max(z1!, z2!)];
      if (r.count === 4 && (around[0] + around[2] + around[1] + around[3]) % 2 !== 0) {
        err(`${path}.ring.around`, `a quarter turn needs a footprint whose x and z spans are both odd or both even in length (it is ${around[2] - around[0] + 1} by ${around[3] - around[1] + 1})`);
        return undefined;
      }
      m.ring = { around, count: r.count };
    }
    if (o.mirror !== undefined) {
      const r = o.mirror as { x?: unknown; z?: unknown } | undefined;
      const span = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 && v.every(isCoord);
      if (!r || typeof r !== 'object' || (r.x === undefined && r.z === undefined) || (r.x !== undefined && !span(r.x)) || (r.z !== undefined && !span(r.z)) || Object.keys(r).some((k) => k !== 'x' && k !== 'z')) {
        err(`${path}.mirror`, '{ "x": [a, b] } and/or { "z": [a, b] }: the images across the middle of that span');
        return undefined;
      }
      m.mirror = { ...(r.x !== undefined ? { x: r.x } : {}), ...(r.z !== undefined ? { z: r.z } : {}) };
    }
    if (o.only !== undefined) {
      const v = o.only;
      const list = typeof v === 'string' ? [v] : v;
      if (!Array.isArray(list) || !list.length || !list.every((x): x is string => typeof x === 'string' && x.length > 0)) {
        err(`${path}.only`, 'a block id or a list of them: the shape writes only over cells holding one');
        return undefined;
      }
      m.only = list.map((x: string) => {
        if (x.startsWith('$')) {
          const mat = materials.get(x.slice(1));
          return mat?.t === 'block' ? blockId(mat.b.name) : blockId(x);
        }
        return blockId(x);
      });
    }
    if (o.keep !== undefined) {
      if (typeof o.keep !== 'boolean') {
        err(`${path}.keep`, 'true or false');
        return undefined;
      }
      if (o.keep) m.keep = true;
    }
    return m;
  };
  const shapes = readList(input.shapes, `${where}.shapes`, 0);
  const parts = new Map<string, Shape[]>();
  const rawParts = input.parts ?? {};
  if (typeof rawParts !== 'object' || Array.isArray(rawParts)) err(`${where}.parts`, 'an object of named parts, each a list of shapes');
  else {
    if (Object.keys(rawParts).length > MAX_PARTS) err(`${where}.parts`, `at most ${MAX_PARTS} parts`);
    for (const [k, v] of Object.entries(rawParts)) {
      if (!/^[a-z][a-z0-9_]{0,31}$/.test(k)) err(`${where}.parts.${k}`, 'a name of lower case letters, digits and _');
      parts.set(k, readList(v, `${where}.parts.${k}`, 1));
    }
  }
  // a part may place another, never itself (directly or through others)
  const visiting = new Set<string>();
  const done = new Set<string>();
  const cyc = (name: string): boolean => {
    if (done.has(name)) return false;
    if (visiting.has(name)) return true;
    visiting.add(name);
    const found = refs(parts.get(name) ?? []).some(cyc);
    visiting.delete(name);
    done.add(name);
    return found;
  };
  for (const name of parts.keys()) if (cyc(name)) err(`${where}.parts.${name}`, 'places itself (directly or through another part)');
  if (!shapes.length && !errors.length) err(`${where}.shapes`, 'no shapes');
  return errors.length ? { ok: false, errors } : { ok: true, program: { shapes, parts } };
}

const ALLOWED: Readonly<Record<ShapeKind, readonly string[]>> = {
  box: ['block', 'fill', 'thick'],
  cylinder: ['block', 'fill', 'thick', 'axis'],
  cone: ['block', 'fill'],
  pyramid: ['block', 'fill'],
  dome: ['block', 'fill', 'thick'],
  sphere: ['block', 'fill', 'thick'],
  roof: ['block', 'style', 'ridge', 'toward', 'cap', 'gable', 'under', 'overhang'],
  arch: ['block', 'style', 'axis'],
  line: ['block'],
  stairs: ['block', 'dir', 'under'],
  cells: ['block'],
  part: ['at', 'turn', 'flip'],
  group: [],
};

/** The part names a list of shapes places. */
function refs(list: readonly Shape[]): string[] {
  const out: string[] = [];
  for (const s of list) {
    if (s.kind === 'part') out.push(s.part);
    else if (s.kind === 'group') out.push(...refs(s.shapes));
  }
  return out;
}

const norm = (b: Box6): Box6 => [Math.min(b[0], b[3]), Math.min(b[1], b[4]), Math.min(b[2], b[5]), Math.max(b[0], b[3]), Math.max(b[1], b[4]), Math.max(b[2], b[5])];

/** A block value: an id, { name, states }, "$material", "air", or a mix. */
function blockRef(v: unknown, path: string, err: (p: string, w: string) => void, materials: ReadonlyMap<string, BlockRef> | undefined): BlockRef | undefined {
  const plain = (x: unknown, p: string): { name: string; states?: Record<string, StateValue> } | undefined => {
    if (typeof x === 'string' && x.length > 0 && x.length <= 80) return { name: x };
    if (x && typeof x === 'object' && !Array.isArray(x)) {
      const o = x as { name?: unknown; states?: unknown };
      const extra = Object.keys(o).filter((k) => k !== 'name' && k !== 'states');
      if (typeof o.name === 'string' && o.name && !extra.length) {
        if (o.states === undefined) return { name: o.name };
        if (o.states && typeof o.states === 'object' && !Array.isArray(o.states) && Object.values(o.states).every((s) => typeof s === 'string' || typeof s === 'number' || typeof s === 'boolean')) return { name: o.name, states: o.states as Record<string, StateValue> };
      }
    }
    err(p, 'a block id or { "name": id, "states": { ... } }');
    return undefined;
  };
  if (typeof v === 'string' && v.startsWith('$')) {
    if (!materials) {
      err(path, 'a material cannot name another material');
      return undefined;
    }
    const m = materials.get(v.slice(1));
    if (!m) err(path, `no material "${v.slice(1)}" (the materials: ${[...materials.keys()].join(', ') || 'none'})`);
    return m;
  }
  if (typeof v === 'string' && blockId(v) === 'air') return { t: 'air' };
  if (v && typeof v === 'object' && !Array.isArray(v) && 'mix' in (v)) {
    const mix = (v).mix;
    if (!Array.isArray(mix) || mix.length < 1 || mix.length > 8) {
      err(`${path}.mix`, 'a list of 1 to 8 [block, weight] pairs');
      return undefined;
    }
    const opts: { b: { name: string; states?: Record<string, StateValue> }; w: number }[] = [];
    mix.forEach((e, i) => {
      if (!Array.isArray(e) || e.length !== 2 || typeof e[1] !== 'number' || !(e[1] > 0) || e[1] > 1000) {
        err(`${path}.mix[${i}]`, '[block, weight]: a weight over 0');
        return;
      }
      const b = plain(e[0], `${path}.mix[${i}][0]`);
      if (b) opts.push({ b, w: e[1] });
    });
    return opts.length === mix.length ? { t: 'mix', opts } : undefined;
  }
  const b = plain(v, path);
  return b ? { t: 'block', b } : undefined;
}

// ---- transforms ---------------------------------------------------------------------------------------------------

/**
 * An affine map of cells: x' = a x + b z + tx, z' = c x + d z + tz, y' = y + ty (a, b, c, d one of the 8 quarter turns
 * and flips). Its states turn with it: a flip of x (east and west swap) first, then a clockwise turn of `rot` quarters.
 */
interface Xf {
  a: number;
  b: number;
  c: number;
  d: number;
  tx: number;
  ty: number;
  tz: number;
}
const ID: Xf = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0, tz: 0 };
/** outer after inner. */
function compose(o: Xf, i: Xf): Xf {
  return {
    a: o.a * i.a + o.b * i.c,
    b: o.a * i.b + o.b * i.d,
    c: o.c * i.a + o.d * i.c,
    d: o.c * i.b + o.d * i.d,
    tx: o.a * i.tx + o.b * i.tz + o.tx,
    ty: i.ty + o.ty,
    tz: o.c * i.tx + o.d * i.tz + o.tz,
  };
}
const move = (dx: number, dy: number, dz: number): Xf => ({ ...ID, tx: dx, ty: dy, tz: dz });
/** A clockwise turn of k quarters (x east to z south) about the middle of the footprint [x1, z1, x2, z2] (cell centred). */
function turnAbout(k: number, f: readonly [number, number, number, number]): Xf {
  const cx = f[0] + f[2] + 1;
  const cz = f[1] + f[3] + 1;
  switch (((k % 4) + 4) % 4) {
    case 1:
      return { a: 0, b: -1, c: 1, d: 0, tx: (cx + cz) / 2 - 1, ty: 0, tz: (cz - cx) / 2 };
    case 2:
      return { a: -1, b: 0, c: 0, d: -1, tx: cx - 1, ty: 0, tz: cz - 1 };
    case 3:
      return { a: 0, b: 1, c: -1, d: 0, tx: (cx - cz) / 2, ty: 0, tz: (cx + cz) / 2 - 1 };
    default:
      return ID;
  }
}
const mirrorX = (a: number, b: number): Xf => ({ a: -1, b: 0, c: 0, d: 1, tx: a + b, ty: 0, tz: 0 });
const mirrorZ = (a: number, b: number): Xf => ({ a: 1, b: 0, c: 0, d: -1, tx: 0, ty: 0, tz: a + b });
/** A part's frame (sx by sz) turned and flipped as placeStructure turns a structure, its min corner at `at`. */
function partXf(sx: number, sz: number, turn: 0 | 90 | 180 | 270, flip: 'x' | 'z' | undefined, at: readonly [number, number, number]): Xf {
  let f: Xf = ID;
  if (flip === 'x') f = { a: -1, b: 0, c: 0, d: 1, tx: sx - 1, ty: 0, tz: 0 };
  if (flip === 'z') f = { a: 1, b: 0, c: 0, d: -1, tx: 0, ty: 0, tz: sz - 1 };
  let t: Xf;
  switch (turn) {
    case 90:
      t = { a: 0, b: -1, c: 1, d: 0, tx: sz - 1, ty: 0, tz: 0 };
      break;
    case 180:
      t = { a: -1, b: 0, c: 0, d: -1, tx: sx - 1, ty: 0, tz: sz - 1 };
      break;
    case 270:
      t = { a: 0, b: 1, c: -1, d: 0, tx: 0, ty: 0, tz: sx - 1 };
      break;
    default:
      t = ID;
  }
  return compose(move(at[0], at[1], at[2]), compose(t, f));
}

/** The state change of a map: whether it flips x first, then the clockwise quarters. */
function stateTurn(x: Xf): { flip: boolean; rot: 0 | 90 | 180 | 270 } {
  const det = x.a * x.d - x.b * x.c;
  // M = R^k (det 1) or R^k Fx (det -1; then M Fx = R^k)
  const m = det > 0 ? [x.a, x.b, x.c, x.d] : [-x.a, x.b, -x.c, x.d];
  const k = m[0] === 1 ? 0 : m[0] === -1 ? 2 : m[1] === -1 ? 1 : 3;
  return { flip: det < 0, rot: (k * 90) as 0 | 90 | 180 | 270 };
}

/** A rail's direction mirrored east to west (2 ascending east, 3 west; 6 south-east, 7 south-west, 8 north-west, 9 north-east). */
const RAIL_MIRROR: Readonly<Record<number, number>> = { 0: 0, 1: 1, 2: 3, 3: 2, 4: 4, 5: 5, 6: 7, 7: 6, 8: 9, 9: 8 };
const KEYED = /^(minecraft:connection_|wall_connection_type_|redstone_|pale_moss_carpet_side_)(east|north|south|west)$/;
const EW = (v: unknown): unknown => (v === 'east' ? 'west' : v === 'west' ? 'east' : v);
const invert = (m: Readonly<Record<string, number>>): Map<number, string> => new Map(Object.entries(m).map(([k, v]) => [v, k]));
const DIR_OF = invert(DIRECTION);
const TRAP_OF = invert(TRAPDOOR_DIRECTION);
const WEIRDO_OF = invert(WEIRDO);
const FACING_OF = invert(FACING);

/** `states` of `name` mirrored east to west (x flipped): the faces and the ways named by east or west swap. */
export function mirrorStatesX(name: string, states: Readonly<Record<string, unknown>> | undefined): Record<string, unknown> | undefined {
  if (!states) return states;
  const n = blockId(name);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(states)) {
    const m = KEYED.exec(k);
    out[m ? `${m[1]}${m[2] === 'east' ? 'west' : m[2] === 'west' ? 'east' : m[2]}` : k] = v;
  }
  const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : undefined);
  if ('minecraft:cardinal_direction' in out) {
    out['minecraft:cardinal_direction'] = EW(out['minecraft:cardinal_direction']);
    // a door's hinge is on the other side of its image
    if (n.endsWith('door') && !n.endsWith('trapdoor') && 'door_hinge_bit' in out) {
      const h = out.door_hinge_bit;
      out.door_hinge_bit = typeof h === 'boolean' ? !h : h === 1 || h === '1' ? 0 : 1;
    }
  }
  for (const k of ['minecraft:facing_direction', 'minecraft:block_face', 'torch_facing_direction', 'lever_direction']) if (k in out) out[k] = EW(out[k]);
  if ('weirdo_direction' in out) {
    const w = WEIRDO_OF.get(num(out.weirdo_direction) ?? -1);
    if (w) out.weirdo_direction = WEIRDO[EW(w) as Cardinal];
  }
  if ('direction' in out) {
    const trap = n.endsWith('trapdoor');
    const d = (trap ? TRAP_OF : DIR_OF).get(num(out.direction) ?? -1);
    if (d) out.direction = (trap ? TRAPDOOR_DIRECTION : DIRECTION)[EW(d) as Cardinal];
  }
  if ('facing_direction' in out) {
    const f = FACING_OF.get(num(out.facing_direction) ?? -1);
    if (f) out.facing_direction = FACING[EW(f) as keyof typeof FACING];
  }
  if (typeof out.vine_direction_bits === 'number') {
    const v = out.vine_direction_bits;
    out.vine_direction_bits = (v & ~(2 | 8)) | (v & 2 ? 8 : 0) | (v & 8 ? 2 : 0);
  }
  if (typeof out.ground_sign_direction === 'number') out.ground_sign_direction = (16 - out.ground_sign_direction) % 16;
  // rails: ascending east and west swap, and the curves' east and west ends
  const rail = num(out.rail_direction);
  if (rail !== undefined && !(/^(golden|detector|activator)_rail$/.test(n) && rail > 5)) out.rail_direction = RAIL_MIRROR[rail] ?? rail;
  if (typeof out.orientation === 'string') out.orientation = out.orientation.replace(/east|west/, (w) => (w === 'east' ? 'west' : 'east'));
  return out;
}

// ---- the palette and the canvas -------------------------------------------------------------------------------------

const stateKey = (b: { name: string; states?: Readonly<Record<string, unknown>> | undefined }): string => {
  const st = b.states ?? {};
  const keys = Object.keys(st).sort();
  return keys.length ? `${blockId(b.name)}[${keys.map((k) => `${k}=${String(st[k])}`).join(',')}]` : blockId(b.name);
};

/** The blocks a program uses, each once (index + 2 is its value in a canvas: 0 not written, 1 air). */
export class Palette {
  readonly list: { name: string; states?: Record<string, unknown> }[] = [];
  private readonly at = new Map<string, number>();
  private readonly turned = new Map<string, number>();

  of(b: { name: string; states?: Readonly<Record<string, unknown>> | undefined }): number {
    const k = stateKey(b);
    let i = this.at.get(k);
    if (i === undefined) {
      if (this.list.length >= MAX_KINDS) throw new ProgramError(`more than ${MAX_KINDS} different blocks (a name with its states)`);
      i = this.list.length;
      this.list.push({ name: blockId(b.name), ...(b.states && Object.keys(b.states).length ? { states: { ...b.states } } : {}) });
      this.at.set(k, i);
    }
    return i;
  }

  /** The block `i` as the map `t` turns it. */
  turn(i: number, t: { flip: boolean; rot: 0 | 90 | 180 | 270 }): number {
    if (!t.flip && t.rot === 0) return i;
    const k = `${i}|${t.flip ? 1 : 0}|${t.rot}`;
    let j = this.turned.get(k);
    if (j === undefined) {
      const b = this.list[i]!;
      let st: Record<string, unknown> | undefined = b.states;
      if (st && t.flip) st = mirrorStatesX(b.name, st);
      if (st && t.rot) st = rotateStates(b.name, st, t.rot);
      j = st === b.states ? i : this.of({ name: b.name, ...(st ? { states: st } : {}) });
      this.turned.set(k, j);
    }
    return j;
  }
}

export class ProgramError extends Error {}

/** A cheap deterministic hash in 0..1 of a cell and a salt (a mix's choice). */
function hash01(x: number, y: number, z: number, salt: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 1274126177) + Math.imul(salt, 2246822519)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Cells written into a bounded grid (the program's frame): 0 not written, 1 air, i + 2 the palette's block i. */
class Canvas {
  readonly min: [number, number, number];
  readonly size: [number, number, number];
  readonly cells: Uint16Array;
  writes = 0;
  constructor(min: [number, number, number], size: [number, number, number]) {
    this.min = min;
    this.size = size;
    this.cells = new Uint16Array(size[0] * size[1] * size[2]);
  }
  index(x: number, y: number, z: number): number {
    const i = x - this.min[0];
    const j = y - this.min[1];
    const k = z - this.min[2];
    if (i < 0 || j < 0 || k < 0 || i >= this.size[0] || j >= this.size[1] || k >= this.size[2]) return -1;
    return (j * this.size[2] + k) * this.size[0] + i;
  }
}

/** What one shape writes with (its block resolved through the map's state turn, its only/keep). */
interface Pen {
  canvas: Canvas;
  palette: Palette;
  xf: Xf;
  turn: { flip: boolean; rot: 0 | 90 | 180 | 270 };
  only: Set<string> | undefined;
  keep: boolean;
  salt: number;
}

/** A block reference resolved to the canvas's value for a cell (a mix chosen by the cell's hash). */
function valueOf(r: BlockRef, pen: Pen, x: number, y: number, z: number): number {
  if (r.t === 'air') return 1;
  if (r.t === 'block') return pen.palette.turn(pen.palette.of(r.b), pen.turn) + 2;
  const total = r.opts.reduce((a, o) => a + o.w, 0);
  let h = hash01(x, y, z, pen.salt) * total;
  for (const o of r.opts) {
    h -= o.w;
    if (h < 0) return pen.palette.turn(pen.palette.of(o.b), pen.turn) + 2;
  }
  return pen.palette.turn(pen.palette.of(r.opts[r.opts.length - 1]!.b), pen.turn) + 2;
}

/** Write one cell (local coordinates through the pen's map). */
function put(pen: Pen, lx: number, ly: number, lz: number, r: BlockRef | number): void {
  const x = pen.xf.a * lx + pen.xf.b * lz + pen.xf.tx;
  const y = ly + pen.xf.ty;
  const z = pen.xf.c * lx + pen.xf.d * lz + pen.xf.tz;
  const c = pen.canvas;
  const i = c.index(x, y, z);
  if (i < 0) return;
  if (++c.writes > MAX_WRITES) throw new ProgramError(`the program writes more than ${MAX_WRITES} cells (copies included): fewer or smaller shapes`);
  const cur = c.cells[i]!;
  if (pen.keep && cur !== 0) return;
  if (pen.only) {
    if (cur < 2) return;
    if (!pen.only.has(pen.palette.list[cur - 2]!.name)) return;
  }
  // a number: a value already in the canvas's palette (a part's cell), turned by the map
  c.cells[i] = typeof r === 'number' ? (r < 2 ? r : pen.palette.turn(r - 2, pen.turn) + 2) : valueOf(r, pen, x, y, z);
}

// ---- the shapes' cells ------------------------------------------------------------------------------------------------

type Emit = (x: number, y: number, z: number, r: BlockRef) => void;

/** An ellipse inscribed in [a1..a2] x [b1..b2] (cell centred): inside(a, b). */
function ellipse(a1: number, b1: number, a2: number, b2: number, shrink = 0): (a: number, b: number) => boolean {
  const ca = (a1 + a2 + 1) / 2;
  const cb = (b1 + b2 + 1) / 2;
  const ra = (a2 - a1 + 1) / 2 - shrink;
  const rb = (b2 - b1 + 1) / 2 - shrink;
  return (a, b) => {
    if (ra <= 0 || rb <= 0) return false;
    const u = (a + 0.5 - ca) / ra;
    const v = (b + 0.5 - cb) / rb;
    return u * u + v * v <= 1.0001;
  };
}

/** The cells of a 2D shape `inside` over a rectangle eroded `t` times (4-neighbour steps): its ring of thickness t. */
function ringOf(a1: number, b1: number, a2: number, b2: number, inside: (a: number, b: number) => boolean, t: number): { all: Uint8Array; ring: Uint8Array; w: number } {
  const w = a2 - a1 + 1;
  const h = b2 - b1 + 1;
  const all = new Uint8Array(w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) all[j * w + i] = inside(a1 + i, b1 + j) ? 1 : 0;
  let core = all;
  for (let k = 0; k < t; k++) {
    const next = new Uint8Array(w * h);
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        const at = j * w + i;
        if (!core[at]) continue;
        const ok = i > 0 && i < w - 1 && j > 0 && j < h - 1 && core[at - 1] && core[at + 1] && core[at - w] && core[at + w];
        if (ok) next[at] = 1;
      }
    }
    core = next;
  }
  const ring = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) ring[i] = all[i] && !core[i] ? 1 : 0;
  return { all, ring, w };
}

/** The stairs id's slab and full block where the family has them (`oak_stairs`: `oak_slab`, `oak_planks`). */
export function stairFamily(stairs: string): { slab: string; full: string } {
  const n = blockId(stairs);
  const special: Record<string, [string, string]> = {
    stone_stairs: ['cobblestone_slab', 'cobblestone'],
    normal_stone_stairs: ['normal_stone_slab', 'stone'],
    stone_brick_stairs: ['stone_brick_slab', 'stone_bricks'],
    mossy_stone_brick_stairs: ['mossy_stone_brick_slab', 'mossy_stone_bricks'],
    brick_stairs: ['brick_slab', 'brick_block'],
    nether_brick_stairs: ['nether_brick_slab', 'nether_brick'],
    end_brick_stairs: ['end_stone_brick_slab', 'end_bricks'],
    deepslate_brick_stairs: ['deepslate_brick_slab', 'deepslate_bricks'],
    deepslate_tile_stairs: ['deepslate_tile_slab', 'deepslate_tiles'],
    mud_brick_stairs: ['mud_brick_slab', 'mud_bricks'],
    tuff_brick_stairs: ['tuff_brick_slab', 'tuff_bricks'],
    quartz_stairs: ['quartz_slab', 'quartz_block'],
    purpur_stairs: ['purpur_slab', 'purpur_block'],
    prismarine_bricks_stairs: ['prismarine_brick_slab', 'prismarine_bricks'],
  };
  if (special[n]) return { slab: special[n][0], full: special[n][1] };
  const base = n.replace(/_stairs$/, '');
  const woods = /^(oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|pale_oak|bamboo|crimson|warped)$/.test(base);
  return { slab: `${base}_slab`, full: woods ? `${base}_planks` : base };
}

const WAY: Readonly<Record<Cardinal, [number, number]>> = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };
const stairOf = (r: BlockRef, up: Cardinal): BlockRef => (r.t === 'block' ? { t: 'block', b: { name: r.b.name, states: { ...(r.b.states ?? {}), weirdo_direction: WEIRDO[up], upside_down_bit: 0 } } } : r);
/** A full block of the stairs' kind (a mix's each), the backing a row of stairs rests on; none for air. */
function backingOf(stairs: BlockRef): BlockRef | undefined {
  if (stairs.t === 'air') return undefined;
  if (stairs.t === 'block') return { t: 'block', b: { name: stairFamily(stairs.b.name).full } };
  return { t: 'mix', opts: stairs.opts.map((o) => ({ b: { name: stairFamily(o.b.name).full }, w: o.w })) };
}
const slabOf = (stairs: BlockRef): BlockRef => (stairs.t === 'block' ? { t: 'block', b: { name: stairFamily(stairs.b.name).slab, states: { 'minecraft:vertical_half': 'bottom' } } } : stairs);

/** Every cell a shape (not a part or a group) writes, in its own coordinates. */
function shapeCells(s: Exclude<Shape, { kind: 'part' } | { kind: 'group' }>, emit: Emit): void {
  switch (s.kind) {
    case 'box': {
      const [x1, y1, z1, x2, y2, z2] = s.box;
      const t = s.thick;
      for (let y = y1; y <= y2; y++) {
        for (let z = z1; z <= z2; z++) {
          for (let x = x1; x <= x2; x++) {
            const dx = Math.min(x - x1, x2 - x);
            const dy = Math.min(y - y1, y2 - y);
            const dz = Math.min(z - z1, z2 - z);
            switch (s.fill) {
              case 'solid':
                emit(x, y, z, s.block);
                break;
              case 'hollow':
                emit(x, y, z, dx < t || dy < t || dz < t ? s.block : AIR);
                break;
              case 'outline':
                if (dx < t || dy < t || dz < t) emit(x, y, z, s.block);
                break;
              case 'walls':
                if (dx < t || dz < t) emit(x, y, z, s.block);
                break;
              case 'frame':
                if (Number(dx < t) + Number(dy < t) + Number(dz < t) >= 2) emit(x, y, z, s.block);
                break;
            }
          }
        }
      }
      return;
    }
    case 'cylinder': {
      const [x1, y1, z1, x2, y2, z2] = s.box;
      // the round section's plane and the run: (a, b) the section, l along the axis
      const [a1, a2, b1, b2, l1, l2] = s.axis === 'y' ? [x1, x2, z1, z2, y1, y2] : s.axis === 'x' ? [z1, z2, y1, y2, x1, x2] : [x1, x2, y1, y2, z1, z2];
      const at = (a: number, b: number, l: number): [number, number, number] => (s.axis === 'y' ? [a, l, b] : s.axis === 'x' ? [l, b, a] : [a, b, l]);
      const r = ringOf(a1, b1, a2, b2, ellipse(a1, b1, a2, b2), s.thick);
      for (let l = l1; l <= l2; l++) {
        const end = l === l1 || l === l2;
        for (let j = 0; j <= b2 - b1; j++) {
          for (let i = 0; i <= a2 - a1; i++) {
            const k = j * r.w + i;
            if (!r.all[k]) continue;
            const [x, y, z] = at(a1 + i, b1 + j, l);
            if (s.fill === 'solid') emit(x, y, z, s.block);
            else if (s.fill === 'walls') {
              if (r.ring[k]) emit(x, y, z, s.block);
            } else emit(x, y, z, r.ring[k] || end ? s.block : AIR);
          }
        }
      }
      return;
    }
    case 'cone': {
      const [x1, y1, z1, x2, y2, z2] = s.box;
      const h = y2 - y1 + 1;
      const ra = (x2 - x1 + 1) / 2;
      const rb = (z2 - z1 + 1) / 2;
      const layer = (k: number): ((a: number, b: number) => boolean) => {
        // (the radius falls to nothing above the top layer; the top keeps its middle cells)
        const f = (h - k) / h;
        const fa = Math.max(ra * f, Math.min(ra, 0.75));
        const fb = Math.max(rb * f, Math.min(rb, 0.75));
        const ca = (x1 + x2 + 1) / 2;
        const cb = (z1 + z2 + 1) / 2;
        return (a, b) => {
          const u = (a + 0.5 - ca) / fa;
          const v = (b + 0.5 - cb) / fb;
          return u * u + v * v <= 1.0001;
        };
      };
      // hollow: a layer's cell is air only under the inside of the layer above (its ring rests on this layer's cells)
      const rings = Array.from({ length: h }, (_, k) => ringOf(x1, z1, x2, z2, layer(k), 1));
      for (let k = 0; k < h; k++) {
        const r = rings[k]!;
        const up = rings[k + 1];
        for (let z = z1; z <= z2; z++) {
          for (let x = x1; x <= x2; x++) {
            const at = (z - z1) * r.w + (x - x1);
            if (!r.all[at]) continue;
            const under = !!up && up.all[at] === 1 && up.ring[at] === 0;
            if (s.fill === 'solid' || r.ring[at] || !under) emit(x, y1 + k, z, s.block);
            else emit(x, y1 + k, z, AIR);
          }
        }
      }
      return;
    }
    case 'pyramid': {
      const [x1, y1, z1, x2, y2, z2] = s.box;
      for (let k = 0; y1 + k <= y2; k++) {
        const a1 = x1 + k;
        const a2 = x2 - k;
        const b1 = z1 + k;
        const b2 = z2 - k;
        if (a1 > a2 || b1 > b2) break;
        // hollow: air only under the inside of the layer above (its edge rests on this layer's cells)
        const next = y1 + k + 1 <= y2 && a1 + 1 <= a2 - 1 && b1 + 1 <= b2 - 1;
        for (let z = b1; z <= b2; z++) {
          for (let x = a1; x <= a2; x++) {
            const air = next && x >= a1 + 2 && x <= a2 - 2 && z >= b1 + 2 && z <= b2 - 2;
            emit(x, y1 + k, z, s.fill === 'solid' || !air ? s.block : AIR);
          }
        }
      }
      return;
    }
    case 'dome':
    case 'sphere': {
      const [x1, y1, z1, x2, y2, z2] = s.box;
      const cx = (x1 + x2 + 1) / 2;
      const cz = (z1 + z2 + 1) / 2;
      const rx = (x2 - x1 + 1) / 2;
      const rz = (z2 - z1 + 1) / 2;
      // a dome is the upper half of an ellipsoid standing on y1; a sphere the whole one in the box
      const cy = s.kind === 'dome' ? y1 : (y1 + y2 + 1) / 2;
      const ry = s.kind === 'dome' ? y2 - y1 + 1 : (y2 - y1 + 1) / 2;
      // each layer is the ellipse the ellipsoid cuts at its height; hollow, a cell is air only inside its own layer's
      // ring and under (and, for a sphere, over) the inside of the `thick` layers next to it: every layer rests on the
      // one under it through faces (a dome is open under it, a roof on walls)
      const disk = (y: number): ((a: number, b: number) => boolean) => {
        const v = (y + 0.5 - cy) / ry;
        const f = 1.0001 - v * v;
        return (a, b) => {
          if (f <= 0) return false;
          const u = (a + 0.5 - cx) / rx;
          const w = (b + 0.5 - cz) / rz;
          return u * u + w * w <= f;
        };
      };
      const rings = new Map<number, { all: Uint8Array; ring: Uint8Array; w: number }>();
      const ringAt = (y: number): { all: Uint8Array; ring: Uint8Array; w: number } | undefined => {
        if (y < y1 || y > y2) return undefined;
        let r = rings.get(y);
        if (!r) {
          r = ringOf(x1, z1, x2, z2, disk(y), s.thick);
          rings.set(y, r);
        }
        return r;
      };
      const inner = (y: number, at: number): boolean => {
        const r = ringAt(y);
        return !!r && r.all[at] === 1 && r.ring[at] === 0;
      };
      for (let y = y1; y <= y2; y++) {
        const r = ringAt(y)!;
        for (let z = z1; z <= z2; z++) {
          for (let x = x1; x <= x2; x++) {
            const at = (z - z1) * r.w + (x - x1);
            if (!r.all[at]) continue;
            if (s.fill === 'solid') {
              emit(x, y, z, s.block);
              continue;
            }
            let air = r.ring[at] === 0;
            for (let t = 1; t <= s.thick && air; t++) {
              if (!inner(y + t, at)) air = false;
              else if (s.kind === 'sphere' && !inner(y - t, at)) air = false;
            }
            emit(x, y, z, air ? AIR : s.block);
          }
        }
      }
      return;
    }
    case 'roof':
      roofCells(s, emit);
      return;
    case 'arch': {
      const [x1, y1, z1, x2, y2, z2] = s.box;
      const [w1, w2, d1, d2] = s.axis === 'x' ? [x1, x2, z1, z2] : [z1, z2, x1, x2];
      const W = w2 - w1 + 1;
      const H = y2 - y1 + 1;
      const inside = (u: number, v: number): boolean => {
        const pu = u + 0.5;
        const pv = v + 0.5;
        if (s.style === 'round') {
          const R = W / 2;
          const spring = H - R;
          if (pv <= spring) return true;
          return (pu - R) ** 2 + (pv - spring) ** 2 <= R * R + 0.0001;
        }
        const rise = (W * Math.sqrt(3)) / 2;
        const spring = H - rise;
        if (pv <= spring) return true;
        return (pu - W) ** 2 + (pv - spring) ** 2 <= W * W + 0.0001 && pu ** 2 + (pv - spring) ** 2 <= W * W + 0.0001;
      };
      for (let v = 0; v < H; v++) {
        for (let u = 0; u < W; u++) {
          if (!inside(u, v)) continue;
          for (let d = d1; d <= d2; d++) {
            if (s.axis === 'x') emit(w1 + u, y1 + v, d, s.block);
            else emit(d, y1 + v, w1 + u, s.block);
          }
        }
      }
      return;
    }
    case 'line': {
      const [x1, y1, z1, x2, y2, z2] = s.box;
      const n = Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1), Math.abs(z2 - z1));
      for (let i = 0; i <= n; i++) {
        const f = n === 0 ? 0 : i / n;
        emit(Math.round(x1 + (x2 - x1) * f), Math.round(y1 + (y2 - y1) * f), Math.round(z1 + (z2 - z1) * f), s.block);
      }
      return;
    }
    case 'stairs': {
      const [x1, y1, z1, x2, y2, z2] = s.box;
      const [dx, dz] = WAY[s.dir];
      const alongX = dx !== 0;
      const run = alongX ? x2 - x1 + 1 : z2 - z1 + 1;
      const step = stairOf(s.block, s.dir);
      const back = backingOf(s.block);
      for (let i = 0; i < run && y1 + i <= y2; i++) {
        const a = alongX ? (dx > 0 ? x1 + i : x2 - i) : (dz > 0 ? z1 + i : z2 - i);
        for (let wv = alongX ? z1 : x1; wv <= (alongX ? z2 : x2); wv++) {
          const [x, z] = alongX ? [a, wv] : [wv, a];
          emit(x, y1 + i, z, step);
          // each step rests on the one before: filled under, or a full block of its kind under it
          if (s.under) for (let y = y1; y < y1 + i; y++) emit(x, y, z, s.under);
          else if (i > 0 && back) emit(x, y1 + i - 1, z, back);
        }
      }
      return;
    }
    case 'cells':
      for (const [x, y, z] of s.cells) emit(x, y, z, s.block);
      return;
  }
}

const AIR: BlockRef = { t: 'air' };

/**
 * A roof's cells: rows of stairs rising from the eaves, a cap on an odd ridge, the gable ends filled, the inside under
 * it; with no `under`, a full block of the stairs' kind under each row but the lowest, so every row rests on the one
 * below (the builder places a block against a face, and the checks want every part held).
 */
function roofCells(s: Extract<Shape, { kind: 'roof' }>, emit: Emit): void {
  const back = s.under ? undefined : backingOf(s.block);
  const o = s.overhang;
  const [fx1, y0, fz1, fx2, fz2] = s.foot;
  const x1 = fx1 - o;
  const x2 = fx2 + o;
  const z1 = fz1 - o;
  const z2 = fz2 + o;
  const cap = s.cap ?? slabOf(s.block);
  if (s.style === 'flat') {
    for (let z = z1; z <= z2; z++) for (let x = x1; x <= x2; x++) emit(x, y0, z, s.block);
    return;
  }
  if (s.style === 'shed') {
    // one slope rising toward `toward` across the footprint
    const [dx, dz] = WAY[s.toward];
    const alongX = dx !== 0;
    const n = alongX ? x2 - x1 + 1 : z2 - z1 + 1;
    for (let i = 0; i < n; i++) {
      const a = alongX ? (dx > 0 ? x1 + i : x2 - i) : (dz > 0 ? z1 + i : z2 - i);
      for (let wv = alongX ? z1 : x1; wv <= (alongX ? z2 : x2); wv++) {
        const [x, z] = alongX ? [a, wv] : [wv, a];
        emit(x, y0 + i, z, stairOf(s.block, s.toward));
        if (s.under) for (let y = y0; y < y0 + i; y++) emit(x, y, z, s.under);
        else if (back && i > 0) emit(x, y0 + i - 1, z, back);
      }
      // the sides under the slope (inside the walls' footprint) are the gable's
      if (s.gable) {
        for (const wv of alongX ? [fz1, fz2] : [fx1, fx2]) {
          const [x, z] = alongX ? [a, wv] : [wv, a];
          if ((alongX ? a >= fx1 && a <= fx2 : a >= fz1 && a <= fz2)) for (let y = y0; y < y0 + i; y++) emit(x, y, z, s.gable);
        }
      }
    }
    return;
  }
  if (s.style === 'gable') {
    // rows of stairs on both slopes, the ridge along `ridge`
    const alongX = s.ridge === 'x';
    const [c1, c2] = alongX ? [z1, z2] : [x1, x2];
    const [r1, r2] = alongX ? [x1, x2] : [z1, z2];
    const [low, high]: [Cardinal, Cardinal] = alongX ? ['south', 'north'] : ['east', 'west'];
    for (let k = 0; c1 + k <= c2 - k; k++) {
      const y = y0 + k;
      const a = c1 + k;
      const b = c2 - k;
      for (let r = r1; r <= r2; r++) {
        const at = (c: number): [number, number] => (alongX ? [r, c] : [c, r]);
        if (back && k > 0) {
          const [xa, za] = at(a);
          emit(xa, y - 1, za, back);
          if (b !== a) {
            const [xb, zb] = at(b);
            emit(xb, y - 1, zb, back);
          }
        }
        if (a === b) {
          const [x, z] = at(a);
          emit(x, y, z, cap);
        } else {
          const [xa, za] = at(a);
          const [xb, zb] = at(b);
          // the low side's stairs rise toward the ridge: the row at c1 walks up toward +c (south or east)
          emit(xa, y, za, stairOf(s.block, low));
          emit(xb, y, zb, stairOf(s.block, high));
          if (s.under) for (let c = a + 1; c < b; c++) {
            const [x, z] = at(c);
            emit(x, y, z, s.under);
          }
        }
        // the gable ends: the walls' planes under this row
        if (s.gable && (r === (alongX ? fx1 : fz1) || r === (alongX ? fx2 : fz2))) {
          for (let c = Math.max(a + 1, alongX ? fz1 : fx1); c <= Math.min(b - 1, alongX ? fz2 : fx2); c++) {
            const [x, z] = at(c);
            emit(x, y, z, s.gable);
          }
        }
      }
    }
    return;
  }
  // hip: rings of stairs rising inward from every side
  for (let k = 0; ; k++) {
    const a1 = x1 + k;
    const a2 = x2 - k;
    const b1 = z1 + k;
    const b2 = z2 - k;
    if (a1 > a2 || b1 > b2) break;
    const y = y0 + k;
    if (a1 === a2 || b1 === b2) {
      for (let z = b1; z <= b2; z++) {
        for (let x = a1; x <= a2; x++) {
          if (back && k > 0) emit(x, y - 1, z, back);
          emit(x, y, z, cap);
        }
      }
      break;
    }
    for (let z = b1; z <= b2; z++) {
      for (let x = a1; x <= a2; x++) {
        const edge = x === a1 || x === a2 || z === b1 || z === b2;
        if (!edge) {
          if (s.under) emit(x, y, z, s.under);
          continue;
        }
        if (back && k > 0) emit(x, y - 1, z, back);
        // the side it is on; a corner takes its north or south side (the game turns it into a corner piece)
        const up: Cardinal = z === b1 ? 'south' : z === b2 ? 'north' : x === a1 ? 'east' : 'west';
        emit(x, y, z, stairOf(s.block, up));
      }
    }
  }
}

// ---- the bounds ---------------------------------------------------------------------------------------------------

type Bounds = [number, number, number, number, number, number];
const EMPTY_BOUNDS: Bounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
function grow(b: Bounds, x: number, y: number, z: number): void {
  if (x < b[0]) b[0] = x;
  if (y < b[1]) b[1] = y;
  if (z < b[2]) b[2] = z;
  if (x > b[3]) b[3] = x;
  if (y > b[4]) b[4] = y;
  if (z > b[5]) b[5] = z;
}
/** A box mapped by `x` (its eight corners). */
function mapBounds(b: Bounds, x: Xf): Bounds {
  const out: Bounds = [...EMPTY_BOUNDS];
  if (!Number.isFinite(b[0])) return out;
  for (const cx of [b[0], b[3]]) for (const cz of [b[2], b[5]]) for (const cy of [b[1], b[4]]) grow(out, x.a * cx + x.b * cz + x.tx, cy + x.ty, x.c * cx + x.d * cz + x.tz);
  return out;
}
const union = (a: Bounds, b: Bounds): Bounds => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2]), Math.max(a[3], b[3]), Math.max(a[4], b[4]), Math.max(a[5], b[5])];

/** The maps of a shape's copies (its repeat, then its ring, then its mirror), in the order they are drawn. */
function copies(s: Mods): Xf[] {
  let out: Xf[] = [ID];
  if (s.repeat) {
    const [n, dx, dy, dz] = s.repeat;
    out = Array.from({ length: n }, (_, i) => move(dx * i, dy * i, dz * i));
  }
  if (s.ring) {
    const r = s.ring;
    const turns = r.count === 4 ? [0, 1, 2, 3] : [0, 2];
    out = turns.flatMap((k) => out.map((x) => compose(turnAbout(k, r.around), x)));
  }
  if (s.mirror) {
    const m = s.mirror;
    if (m.x) out = [...out, ...out.map((x) => compose(mirrorX(m.x![0], m.x![1]), x))];
    if (m.z) out = [...out, ...out.map((x) => compose(mirrorZ(m.z![0], m.z![1]), x))];
  }
  return out;
}

/** A shape's own bounds, before its copies. */
function ownBounds(s: Shape, parts: ReadonlyMap<string, Stamp>): Bounds {
  switch (s.kind) {
    case 'roof': {
      const [x1, y, z1, x2, z2] = s.foot;
      const o = s.overhang;
      const dx = x2 - x1 + 1 + 2 * o;
      const dz = z2 - z1 + 1 + 2 * o;
      const rows = s.style === 'flat' ? 1 : s.style === 'shed' ? (s.toward === 'east' || s.toward === 'west' ? dx : dz) : s.style === 'gable' ? Math.ceil((s.ridge === 'x' ? dz : dx) / 2) : Math.ceil(Math.min(dx, dz) / 2);
      return [x1 - o, y, z1 - o, x2 + o, y + rows - 1, z2 + o];
    }
    case 'line':
      return norm(s.box);
    case 'cells': {
      const b: Bounds = [...EMPTY_BOUNDS];
      for (const [x, y, z] of s.cells) grow(b, x, y, z);
      return b;
    }
    case 'part': {
      const st = parts.get(s.part)!;
      return mapBounds([0, 0, 0, st.size[0] - 1, st.size[1] - 1, st.size[2] - 1], stampXf(st, s));
    }
    case 'group':
      return s.shapes.reduce<Bounds>((b, c) => union(b, shapeBounds(c, parts)), [...EMPTY_BOUNDS]);
    default:
      return [...s.box];
  }
}
function shapeBounds(s: Shape, parts: ReadonlyMap<string, Stamp>): Bounds {
  const own = ownBounds(s, parts);
  return copies(s).reduce<Bounds>((b, x) => union(b, mapBounds(own, x)), [...EMPTY_BOUNDS]);
}

// ---- drawing ------------------------------------------------------------------------------------------------------

/** A part drawn in its own frame: its cells and values (in the program's palette). */
interface Stamp {
  /** The part's own coordinates of its box's min corner (cells are kept from it). */
  min: [number, number, number];
  size: [number, number, number];
  /** x y z of each written cell (from 0). */
  pos: Int32Array;
  vals: Uint16Array;
}

/**
 * A part's placement: its cells move by `at` (its own 0, 0, 0 goes to `at`); a turn or a flip turns it inside the box
 * of its cells first, that box keeping its min corner (as a structure file is turned: formats/index.ts placeStructure).
 */
function stampXf(st: Stamp, s: { at: readonly [number, number, number]; turn: 0 | 90 | 180 | 270; flip: 'x' | 'z' | undefined }): Xf {
  return partXf(st.size[0], st.size[2], s.turn, s.flip, [s.at[0] + st.min[0], s.at[1] + st.min[1], s.at[2] + st.min[2]]);
}

/** Draw a list of shapes into a canvas through the map `xf`. */
function draw(list: readonly Shape[], canvas: Canvas, palette: Palette, parts: ReadonlyMap<string, Stamp>, xf: Xf, salt: { n: number }): void {
  for (const s of list) {
    const only = s.only ? new Set(s.only) : undefined;
    for (const c of copies(s)) {
      const m = compose(xf, c);
      const pen: Pen = { canvas, palette, xf: m, turn: stateTurn(m), only, keep: !!s.keep, salt: salt.n };
      if (s.kind === 'group') draw(s.shapes, canvas, palette, parts, m, salt);
      else if (s.kind === 'part') {
        const st = parts.get(s.part)!;
        const pm = compose(m, stampXf(st, s));
        const ppen: Pen = { ...pen, xf: pm, turn: stateTurn(pm) };
        for (let i = 0; i < st.vals.length; i++) put(ppen, st.pos[i * 3]!, st.pos[i * 3 + 1]!, st.pos[i * 3 + 2]!, st.vals[i]!);
      } else shapeCells(s, (x, y, z, r) => put(pen, x, y, z, r));
    }
    salt.n++;
  }
}

/** The program's cells: a frame (`min`, `size`) and a value per cell (0 none, 1 air, i + 2 the palette's block i). */
export interface Expanded {
  min: [number, number, number];
  size: [number, number, number];
  cells: Uint16Array;
  palette: Palette;
  /** Cells holding a block, and cells made air. */
  blocks: number;
  air: number;
  writes: number;
}

/** Expand a program; `limit` bounds its frame (x and z sides, y height). Throws ProgramError with the line to say. */
export function expandProgram(p: Program, limit: { side: number; tall: number }): Expanded {
  const palette = new Palette();
  // the parts first, each in its own frame from 0 (a part placing another reads that one's stamp)
  const stamps = new Map<string, Stamp>();
  const order: string[] = [];
  const visit = (name: string): void => {
    if (stamps.has(name) || order.includes(name)) return;
    order.push(name);
    for (const r of refs(p.parts.get(name) ?? [])) visit(r);
    const list = p.parts.get(name) ?? [];
    const b = list.reduce<Bounds>((acc, s) => union(acc, shapeBounds(s, stamps)), [...EMPTY_BOUNDS]);
    if (!Number.isFinite(b[0])) throw new ProgramError(`the part "${name}" draws nothing`);
    const min: [number, number, number] = [b[0], b[1], b[2]];
    const size: [number, number, number] = [b[3] - b[0] + 1, b[4] - b[1] + 1, b[5] - b[2] + 1];
    if (Math.max(size[0], size[2]) > MAX_PART_SIDE || size[1] > limit.tall) throw new ProgramError(`the part "${name}" is ${size.join(' x ')}: at most ${MAX_PART_SIDE} across and ${limit.tall} high`);
    const c = new Canvas(min, size);
    draw(list, c, palette, stamps, ID, { n: hashName(name) });
    const pos: number[] = [];
    const vals: number[] = [];
    for (let y = 0; y < size[1]; y++) {
      for (let z = 0; z < size[2]; z++) {
        for (let x = 0; x < size[0]; x++) {
          const v = c.cells[(y * size[2] + z) * size[0] + x]!;
          if (!v) continue;
          pos.push(x, y, z);
          vals.push(v);
        }
      }
    }
    stamps.set(name, { min, size, pos: Int32Array.from(pos), vals: Uint16Array.from(vals) });
  };
  for (const name of p.parts.keys()) visit(name);
  const b = p.shapes.reduce<Bounds>((acc, s) => union(acc, shapeBounds(s, stamps)), [...EMPTY_BOUNDS]);
  if (!Number.isFinite(b[0])) throw new ProgramError('the program draws nothing');
  const size: [number, number, number] = [b[3] - b[0] + 1, b[4] - b[1] + 1, b[5] - b[2] + 1];
  if (size[0] > limit.side || size[2] > limit.side || size[1] > limit.tall) throw new ProgramError(`the program spans ${size[0]} x ${size[1]} x ${size[2]} (x, y, z; from x ${b[0]}, y ${b[1]}, z ${b[2]}): at most ${limit.side} x ${limit.tall} x ${limit.side}`);
  const canvas = new Canvas([b[0], b[1], b[2]], size);
  draw(p.shapes, canvas, palette, stamps, ID, { n: 1 });
  // the frame trimmed to the cells written (a shape's box may hold cells it leaves alone)
  const t: Bounds = [...EMPTY_BOUNDS];
  let blocks = 0;
  let air = 0;
  for (let y = 0; y < size[1]; y++) {
    for (let z = 0; z < size[2]; z++) {
      for (let x = 0; x < size[0]; x++) {
        const v = canvas.cells[(y * size[2] + z) * size[0] + x]!;
        if (!v) continue;
        if (v === 1) air++;
        else blocks++;
        grow(t, x, y, z);
      }
    }
  }
  if (!Number.isFinite(t[0])) throw new ProgramError('the program draws nothing');
  const ts: [number, number, number] = [t[3] - t[0] + 1, t[4] - t[1] + 1, t[5] - t[2] + 1];
  let cells = canvas.cells;
  if (ts[0] !== size[0] || ts[1] !== size[1] || ts[2] !== size[2]) {
    cells = new Uint16Array(ts[0] * ts[1] * ts[2]);
    for (let y = 0; y < ts[1]; y++) {
      for (let z = 0; z < ts[2]; z++) {
        const from = ((y + t[1]) * size[2] + z + t[2]) * size[0] + t[0];
        cells.set(canvas.cells.subarray(from, from + ts[0]), (y * ts[2] + z) * ts[0]);
      }
    }
  }
  return { min: [b[0] + t[0], b[1] + t[1], b[2] + t[2]], size: ts, cells, palette, blocks, air, writes: canvas.writes };
}

function hashName(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Visit every written cell of an expansion: its coordinates and its value (1 air, i + 2 the palette's block i). */
export function eachCell(e: Expanded, fn: (x: number, y: number, z: number, v: number) => void): void {
  const [sx, sy, sz] = e.size;
  for (let y = 0; y < sy; y++) {
    for (let z = 0; z < sz; z++) {
      for (let x = 0; x < sx; x++) {
        const v = e.cells[(y * sz + z) * sx + x]!;
        if (v) fn(e.min[0] + x, e.min[1] + y, e.min[2] + z, v);
      }
    }
  }
}

// (the shapes' kinds for the prompt and the docs)
export const PROGRAM_SHAPES = SHAPE_KEYS;
