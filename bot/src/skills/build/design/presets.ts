// The preset builds that ship with the bot (docs/build.md "Presets", docs/dev/design.md "Presets", decision 0170):
// `bot/data/presets/<name>.json`, each a JSON layer file (formats/layers.ts reads its name, layers and legend) with a
// small header:
//
//   { "format": "bedrockbot-preset", "version": 1, "name": "starter_house", "about": "...",
//     "ground": "level",                        // level: its floor (layer 0) lies in the ground's top layer;
//                                               // buried: dug into solid ground, its way down is site work;
//                                               // span: a bridge segment, its ends on ground or on piers
//     "size": [7, 6, 7],                        // x, y, z of its frame
//     "door": { "at": [3, 1, 0], "out": "north" },  // the door's lower cell and the way out of it (rotation 0)
//     "repeat": [0, 0, 5],                      // span: the step from one copy to the next (its frame, rotation 0)
//     "bill": { "cobblestone": 41, ... },       // what it places, by item (bill.ts billNeeds of its cells)
//     "program": { "shapes": [...] },           // decision 0170 addendum 5: the program of shapes it was drawn as, in
//                                               // its own frame (program.ts); its layers are that program expanded
//     "layers": [...], "legend": {...},
//     "clear": [[x1, y1, z1, x2, y2, z2]] }     // its own cells dug to air (a buried room's inside)
//
// A design (answer.ts) may name a preset as its structure and write only the site work; `!build preset <name>` builds
// one where the owner says. The header is checked against the layers by the unit tests (size, bill, the door's cell),
// and a program against its layers (expanded, it gives them cell for cell). `!design from` changes the program.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { z } from 'zod';
import type { Rotation } from '../formats/index.ts';
import type { Cardinal } from '../states.ts';
import type { Cell } from '../types.ts';

/** The presets that ship with the bot. */
export const PRESETS_DIR = fileURLToPath(new URL('../../../../data/presets/', import.meta.url));

export const PRESET_NAME_RE = /^[a-z0-9][a-z0-9_]{0,39}$/;
export const PRESET_GROUNDS = ['level', 'buried', 'span'] as const;
export type PresetGround = (typeof PRESET_GROUNDS)[number];
/** Copies of a repeating preset a design may ask for at most. */
export const MAX_REPEAT = 32;

const Int = z.number().int();
const Box = z.tuple([Int, Int, Int, Int, Int, Int]);
const StateValue = z.union([z.string(), z.number(), z.boolean()]);
export const LegendValueSchema = z.union([z.string().min(1), z.object({ name: z.string().min(1), states: z.record(z.string(), StateValue).optional() }).strict()]);
export type LegendValue = z.infer<typeof LegendValueSchema>;
const CardinalSchema = z.enum(['north', 'south', 'east', 'west']);

export const PresetSchema = z
  .object({
    format: z.literal('bedrockbot-preset'),
    version: z.literal(1),
    name: z.string().regex(PRESET_NAME_RE),
    about: z.string().min(1).max(200),
    ground: z.enum(PRESET_GROUNDS),
    size: z.tuple([Int, Int, Int]),
    door: z.object({ at: z.tuple([Int, Int, Int]), out: CardinalSchema }).strict().optional(),
    repeat: z.tuple([Int, Int, Int]).optional(),
    bill: z.record(z.string(), Int),
    layers: z.array(z.array(z.string())).min(1),
    legend: z.record(z.string(), LegendValueSchema),
    clear: z.array(Box).optional(),
    /** decision 0170 addendum 5: the program it was drawn as (answer.ts ProgramSchema reads it whole). */
    program: z.object({ materials: z.record(z.string(), z.unknown()).optional(), parts: z.record(z.string(), z.array(z.unknown())).optional(), shapes: z.array(z.unknown()).min(1) }).strict().optional(),
  })
  .strict();

export type Preset = z.infer<typeof PresetSchema>;

/** Every preset of a folder by name (a file that does not read is left out, its error in `errors`). */
export function loadPresets(dir: string = PRESETS_DIR): { presets: Map<string, Preset>; errors: string[] } {
  const presets = new Map<string, Preset>();
  const errors: string[] = [];
  if (!existsSync(dir)) return { presets, errors };
  for (const f of readdirSync(dir).sort()) {
    if (!f.endsWith('.json')) continue;
    try {
      const r = PresetSchema.safeParse(JSON.parse(readFileSync(join(dir, f), 'utf8')));
      if (!r.success) {
        errors.push(`${f}: ${r.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
        continue;
      }
      if (`${r.data.name}.json` !== f) {
        errors.push(`${f}: its name is ${r.data.name}`);
        continue;
      }
      presets.set(r.data.name, r.data);
    } catch (e) {
      errors.push(`${f}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { presets, errors };
}

let shipped: Map<string, Preset> | undefined;
/** The presets that ship with the bot (read once). */
export function shippedPresets(): Map<string, Preset> {
  shipped ??= loadPresets().presets;
  return shipped;
}

/** A preset's file. */
export function presetPath(name: string, dir: string = PRESETS_DIR): string | undefined {
  if (!PRESET_NAME_RE.test(name)) return undefined;
  const f = join(dir, `${name}.json`);
  return existsSync(f) ? f : undefined;
}

/**
 * A preset's structure in `n` copies along its repeat step: the layers padded to the whole frame (`.` no block), the
 * same legend, the clear boxes of each copy. One copy without a step.
 */
export function presetStructure(p: Preset, n = 1): { layers: string[][]; legend: Preset['legend']; clear: [number, number, number, number, number, number][]; size: Cell } {
  const step = p.repeat ?? [0, 0, 0];
  const copies = p.repeat ? Math.max(1, Math.min(MAX_REPEAT, n)) : 1;
  const [sx, sy, sz] = p.size;
  const size = { x: sx + (copies - 1) * Math.abs(step[0]), y: sy + (copies - 1) * Math.abs(step[1]), z: sz + (copies - 1) * Math.abs(step[2]) };
  const grid: string[][][] = Array.from({ length: size.y }, () => Array.from({ length: size.z }, () => Array.from({ length: size.x }, () => '.')));
  const clear: [number, number, number, number, number, number][] = [];
  for (let k = 0; k < copies; k++) {
    const ox = k * Math.abs(step[0]);
    const oy = k * Math.abs(step[1]);
    const oz = k * Math.abs(step[2]);
    p.layers.forEach((rows, y) => {
      rows.forEach((row, z) => {
        [...row].forEach((ch, x) => {
          if (ch === '.' || ch === ' ') return;
          const r = grid[y + oy]?.[z + oz];
          if (r && x + ox < size.x) r[x + ox] = ch;
        });
      });
    });
    for (const b of p.clear ?? []) clear.push([b[0] + ox, b[1] + oy, b[2] + oz, b[3] + ox, b[4] + oy, b[5] + oz]);
  }
  return { layers: grid.map((rows) => rows.map((r) => r.join(''))), legend: p.legend, clear, size };
}

const DIR: Record<Cardinal, [number, number]> = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };
const TURN: Cardinal[] = ['north', 'east', 'south', 'west'];

/** A cell (x, z) of a frame of size sx x sz turned like formats/index.ts placeStructure turns it. */
export function turnCell(x: number, z: number, sx: number, sz: number, rot: Rotation): [number, number] {
  switch (rot) {
    case 90:
      return [sz - 1 - z, x];
    case 180:
      return [sx - 1 - x, sz - 1 - z];
    case 270:
      return [z, sx - 1 - x];
    default:
      return [x, z];
  }
}

/** A direction turned clockwise (seen from above) by the rotation. */
export function turnDir(d: Cardinal, rot: Rotation): Cardinal {
  return TURN[(TURN.indexOf(d) + rot / 90) % 4]!;
}

/** The cell in front of a preset's door (where one stands to walk in), turned, from its min corner; none: no door. */
export function doorFront(p: Pick<Preset, 'size' | 'door'>, rot: Rotation): { at: Cell; out: Cardinal } | undefined {
  if (!p.door) return undefined;
  const [dx, dy, dz] = p.door.at;
  const [ox, oz] = DIR[p.door.out];
  // (the front cell may lie outside the frame: turned with the frame's own size, the formula holds for any cell)
  const [x, z] = turnCell(dx + ox, dz + oz, p.size[0], p.size[2], rot);
  return { at: { x, y: dy, z }, out: turnDir(p.door.out, rot) };
}

/** `7x6x7` and the turned footprint. */
const sizeText = (s: readonly number[]): string => s.join('x');

const GROUND_TEXT: Record<PresetGround, string> = {
  level: "stands on level ground: its layer 0 is its floor and lies in the ground's top layer (origin y = the ground height - 1 where the ground is level)",
  buried: 'is dug into solid ground: its clear boxes are its inside; the site work digs the way down to its door and nothing of it may show above the ground',
  span: 'is a bridge segment: copies join end to end along its repeat step ("repeat": N copies); its two ends rest on the ground or on piers the site work fills',
};

/** The presets as the system prompt lists them (prompt.ts): one paragraph each. */
export function presetsText(presets: ReadonlyMap<string, Preset>): string {
  if (presets.size === 0) return 'There are no presets: always draw a new structure.';
  const out: string[] = [];
  for (const p of presets.values()) {
    const rots = ([0, 90, 180, 270] as const).map((r) => {
      const fx = r === 90 || r === 270 ? p.size[2] : p.size[0];
      const fz = r === 90 || r === 270 ? p.size[0] : p.size[2];
      const f = doorFront(p, r);
      return `${r}: ${fx}x${fz}${f ? `, door front ${f.at.x} ${f.at.y} ${f.at.z} (out ${f.out})` : ''}`;
    });
    const bill = Object.entries(p.bill)
      .sort((a, b) => b[1] - a[1])
      .map(([k, n]) => `${n} ${k}`)
      .join(', ');
    const step = p.repeat ? `; repeat step ${p.repeat.join(' ')} (x y z, rotation 0)` : '';
    out.push(`- ${p.name}: ${p.about}. Size ${sizeText(p.size)} (x y z); it ${GROUND_TEXT[p.ground]}${step}. Footprint (x by z) and the cell in front of its door from the origin, by rotation: ${rots.join('; ')}. Bill: ${bill}.`);
  }
  return out.join('\n');
}
