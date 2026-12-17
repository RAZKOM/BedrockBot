// Track LT1 (docs/light.md "What to type"): `!light` arguments as an area.
//   !light <radius> [here | x y z | <waypoint>]   a square of that radius round the bot (or the place), from 8 under its
//                                                 feet to 16 over them (less when the radius is smaller)
//   !light <design or waypoint>                   a saved design's box (its site, 2 round it, the roof) or a waypoint's
//                                                 square of DEFAULT_RADIUS
//   !light <x1> <y1> <z1> <x2> <y2> <z2>          any box
// `instant` anywhere: by /setblock (an op'd bot); a `yes` last: no preview, it runs.
import type { Vec3 } from '../../world/types.ts';
import { LIGHT_MAX_CELLS } from './plan.ts';

export const LIGHT_USAGE = 'usage: !light <radius> [here | x y z | waypoint], !light <design or waypoint>, !light x1 y1 z1 x2 y2 z2 [instant] [yes]; !light status | stop | yes | no';
/** The largest radius (the area's side is 2 r + 1). */
export const MAX_RADIUS = 64;
/** A waypoint's square when no radius is given. */
export const DEFAULT_RADIUS = 16;
/** How far under and over the centre a radius reaches (at most the radius). */
export const BELOW = 8;
export const ABOVE = 16;
/** Round a design's box: its doorstep and its walls' foot. */
export const DESIGN_MARGIN = 2;

export interface LightArgs {
  box: { min: Vec3; max: Vec3 };
  /** The area in words for the lines (`r 12 round 10 64 -3`, `design hut`, `10 64 -3 to 20 70 5`). */
  label: string;
  instant: boolean;
  yes: boolean;
}

export interface LightArgCtx {
  /** The bot's feet cell. */
  feet: Vec3 | undefined;
  /** A waypoint's cell, why it has none (no height), or undefined (no such waypoint). */
  waypoint(name: string): Vec3 | string | undefined;
  /** A saved design's box in the world (its min corner and size), or undefined. */
  design?(name: string): { min: Vec3; max: Vec3 } | undefined;
}

const int = (s: string | undefined): number | undefined => (s !== undefined && /^-?\d+$/.test(s) ? Number(s) : undefined);
const at = (p: Vec3): string => `${p.x} ${p.y} ${p.z}`;

/** The square of radius `r` round `c` (y from BELOW under to ABOVE over, each at most r). */
export function radiusBox(c: Vec3, r: number): { min: Vec3; max: Vec3 } {
  return {
    min: { x: c.x - r, y: c.y - Math.min(r, BELOW), z: c.z - r },
    max: { x: c.x + r, y: c.y + Math.min(r, ABOVE), z: c.z + r },
  };
}

export function boxCells(b: { min: Vec3; max: Vec3 }): number {
  return (b.max.x - b.min.x + 1) * (b.max.y - b.min.y + 1) * (b.max.z - b.min.z + 1);
}

/** `!light` words (without status / stop / yes / no alone) as an area, or why not. */
export function parseLightArgs(words: readonly string[], ctx: LightArgCtx): LightArgs | { error: string } {
  let args = words.map((w) => w.toLowerCase());
  const instant = args.includes('instant');
  args = args.filter((w) => w !== 'instant');
  const yes = args[args.length - 1] === 'yes';
  if (yes) args = args.slice(0, -1);
  if (!args.length) return { error: LIGHT_USAGE };
  const out = (box: { min: Vec3; max: Vec3 }, label: string): LightArgs | { error: string } => {
    const n = boxCells(box);
    if (n > LIGHT_MAX_CELLS) return { error: `light: ${label} is ${n} cells, more than one go takes (${LIGHT_MAX_CELLS}): give a smaller area` };
    return { box, label, instant, yes };
  };
  const nums = args.map(int);
  // six numbers: a box
  if (args.length === 6 && nums.every((v) => v !== undefined)) {
    const [x1, y1, z1, x2, y2, z2] = nums;
    const box = { min: { x: Math.min(x1!, x2!), y: Math.min(y1!, y2!), z: Math.min(z1!, z2!) }, max: { x: Math.max(x1!, x2!), y: Math.max(y1!, y2!), z: Math.max(z1!, z2!) } };
    return out(box, `${at(box.min)} to ${at(box.max)}`);
  }
  const r = nums[0];
  if (r !== undefined) {
    if (r < 1 || r > MAX_RADIUS) return { error: `light: the radius goes from 1 to ${MAX_RADIUS}` };
    const rest = args.slice(1);
    let c: Vec3 | undefined;
    let where: string;
    if (rest.length === 0 || (rest.length === 1 && rest[0] === 'here')) {
      if (!ctx.feet) return { error: 'light: I do not know where I am yet' };
      c = ctx.feet;
      where = `round me (${at(c)})`;
    } else if (rest.length === 3 && rest.every((w) => int(w) !== undefined)) {
      c = { x: int(rest[0])!, y: int(rest[1])!, z: int(rest[2])! };
      where = `round ${at(c)}`;
    } else if (rest.length === 1) {
      const w = ctx.waypoint(rest[0]!);
      if (typeof w === 'string') return { error: `light: ${w}` };
      if (!w) return { error: `light: no waypoint "${rest[0]}" (!wp lists them); ${LIGHT_USAGE}` };
      c = w;
      where = `round ${rest[0]}`;
    } else return { error: LIGHT_USAGE };
    return out(radiusBox(c, r), `${r} ${where}`);
  }
  if (args.length !== 1) return { error: LIGHT_USAGE };
  const name = args[0]!;
  const d = ctx.design?.(name);
  if (d) {
    const box = { min: { x: d.min.x - DESIGN_MARGIN, y: d.min.y, z: d.min.z - DESIGN_MARGIN }, max: { x: d.max.x + DESIGN_MARGIN, y: d.max.y + 1, z: d.max.z + DESIGN_MARGIN } };
    return out(box, `design ${name}`);
  }
  const w = ctx.waypoint(name);
  if (typeof w === 'string') return { error: `light: ${w}` };
  if (w) return out(radiusBox(w, DEFAULT_RADIUS), `${DEFAULT_RADIUS} round ${name}`);
  return { error: `light: no design or waypoint "${name}"; ${LIGHT_USAGE}` };
}
