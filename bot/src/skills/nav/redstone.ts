// Iron doors and iron trapdoors a walk opens with their own button, lever or pressure plate (Track DR1,
// docs/dev/pathfinding.md "Iron doors"). A hand does not open them (interact/use.ts `handUsable`); a player
// presses the button or flips the lever beside the door, or steps on the plate in front of it. The planner
// takes such a door as a doorway when an opener of it is on the walk's side and in reach of the body
// standing in front of it; the opener rides on the move's `use` entry (`by`), and the navigator presses it,
// waits for the door's own block update and walks through at once.
//
// What counts as the door's opener (the real redstone only as far as needed, no wires traced):
//   - a button or a lever whose cell touches a door cell (6 neighbours), or whose support (the block it is on)
//     touches one and carries power (a full cube that is no glass, ice, glowstone ...): the usual places beside
//     the door at either half's height, on the block above it, on the floor or the ceiling next to it;
//   - a pressure plate in the feet cell of the node in front of the door, touching a door cell: stepping on it
//     is the opening (the plate on the far side is the way back out);
//   - idle: a lever off, a button not pressed, a plate with no signal (one that is on while the door stays shut
//     drives something else);
//   - on the walk's side of the door: not past the door's plane along the walk (a button only on the far face
//     is no way in), and within OPENER_REACH of the eye of the body in front.
// Iron trapdoors (hatches) take a lever only: a button's pulse (1 to 1.5 s) or a plate's is shorter than a
// climb or a slide through the hatch cell (a ladder: 0.2 blocks a tick up, 0.15 down, about 3 blocks to pass).
// Never anything else: no tripwires, target blocks, daylight sensors or observers; nothing not touching the door.
import type { Vec3 } from '../../world/types.ts';
import type { TerrainClass } from '../terrain/classify.ts';
import { closestDistance, cornerDistance } from '../place/place.ts';

export type OpenerKind = 'button' | 'lever' | 'plate';

/** the setting `ironDoors`' default (config/settings.ts) and the navigator's without it. */
export const IRON_DOORS_DEFAULT = true;

/** an opener of an iron door / trapdoor: its cell, kind and block name. */
export interface Opener {
  x: number;
  y: number;
  z: number;
  kind: OpenerKind;
  name: string;
}

/** a `use` entry of a move (the door's lower half, the hatch cell) that is opened with redstone: its opener. */
export type RedstoneUse = Vec3 & { by: Opener };

/** eye to the closest point of the opener, from the centre of the node in front (the UseSkill's own reach is 5). */
export const OPENER_REACH = 4.5;
/** eye to the opener's min corner (the server's click range is 7.19, docs/interaction.md "Reach"). */
export const OPENER_SERVER_REACH = 6.7;

/** the opener a `use` entry carries (undefined: a door / gate / trapdoor opened by hand). */
export function openerOf(p: Vec3): Opener | undefined {
  return (p as Partial<RedstoneUse>).by;
}

/** a button's or a plate's opening ends by itself (the walk does not stop in the doorway after it). */
export function pulsed(o: Opener | undefined): boolean {
  return !!o && o.kind !== 'lever';
}

/** what kind of opener a block name is (undefined: none of the three). */
export function openerKind(name: string): OpenerKind | undefined {
  if (name === 'lever') return 'lever';
  if (name.endsWith('_button')) return 'button';
  if (name.endsWith('_pressure_plate')) return 'plate';
  return undefined;
}

const bit = (v: unknown): boolean => v === true || v === 1 || v === '1' || v === 'true';

/** the opener is idle: a lever off, a button not pressed, a plate with no signal. */
export function openerIdle(c: Pick<TerrainClass, 'name' | 'states'>): boolean {
  switch (openerKind(c.name)) {
    case 'lever':
      return !bit(c.states.open_bit);
    case 'button':
      return !bit(c.states.button_pressed_bit);
    case 'plate':
      return !(Number(c.states.redstone_signal ?? 0) > 0);
    default:
      return false;
  }
}

/** facing_direction 0..5: down, up, north, south, west, east. */
const FACING_DIR: readonly (readonly [number, number, number])[] = [
  [0, -1, 0],
  [0, 1, 0],
  [0, 0, -1],
  [0, 0, 1],
  [-1, 0, 0],
  [1, 0, 0],
];
const CARD_DIR: Readonly<Record<string, readonly [number, number, number]>> = { north: [0, 0, -1], south: [0, 0, 1], west: [-1, 0, 0], east: [1, 0, 0] };

/**
 * the block an opener at (x, y, z) is on (its support): a button's `facing_direction` and a lever's `lever_direction`
 * point from the support to the opener (measured for the builder, build/states.ts); a plate lies on the block below.
 */
export function supportOf(c: Pick<TerrainClass, 'name' | 'states'>, x: number, y: number, z: number): Vec3 | undefined {
  const kind = openerKind(c.name);
  if (kind === 'plate') return { x, y: y - 1, z };
  let d: readonly [number, number, number] | undefined;
  if (kind === 'button') d = FACING_DIR[Number(c.states.facing_direction)];
  else if (kind === 'lever') {
    const l = typeof c.states.lever_direction === 'string' ? c.states.lever_direction : '';
    if (l.startsWith('up_')) d = [0, 1, 0];
    else if (l.startsWith('down_')) d = [0, -1, 0];
    else d = CARD_DIR[l];
  }
  return d ? { x: x - d[0], y: y - d[1], z: z - d[2] } : undefined;
}

const NO_POWER = /glass|^ice$|_ice$|glowstone|sea_lantern|beacon|barrier|observer|piston|redstone_block|slime|honey_block|leaves/;

/** a block that passes an opener's power on to the door beside it: a full cube that is not see-through stuff. */
export function conducts(c: TerrainClass | undefined): boolean {
  return !!c && c.fullCube && !c.liquid && !c.unknown && !NO_POWER.test(c.name);
}

const touches = (a: Vec3, b: Vec3): boolean => Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.z - b.z) === 1;

export interface OpenerAsk {
  cls: (x: number, y: number, z: number) => TerrainClass | undefined;
  /** the door's cells (its lower and upper half; a hatch's one cell). */
  cells: readonly Vec3[];
  /** the eye of the body in front of the door (the node the walk opens it from). */
  eye: Vec3;
  /** that node's feet cell, when the body stands on a floor there (a plate in it is stepped on). */
  feet?: Vec3;
  /**
   * Track DR2: the body stands in `feet` now (the plan's start): a plate there carries the body's own signal, so it opens
   * the door though it is not idle (the plate's update comes a tick or more before the door's; a plan made between the
   * two found the door a wall: `none`, the walk standing on its plate).
   */
  onPlate?: boolean;
  /** the axis the walk crosses the door's plane along (0 x, 1 y, 2 z) and its way (+1 / -1). */
  axis: 0 | 1 | 2;
  sign: number;
  /** the kinds that open this door in time (a hatch: the lever only). */
  kinds: ReadonlySet<OpenerKind>;
}

export const DOOR_OPENERS: ReadonlySet<OpenerKind> = new Set(['plate', 'button', 'lever']);
export const HATCH_OPENERS: ReadonlySet<OpenerKind> = new Set(['lever']);
const ORDER: Readonly<Record<OpenerKind, number>> = { plate: 0, button: 1, lever: 2 };

const coord = (p: Vec3, axis: 0 | 1 | 2): number => (axis === 0 ? p.x : axis === 1 ? p.y : p.z);

/**
 * the opener that opens this door from the walk's side (see the header): a plate stepped on first, then a button,
 * then a lever (a button and a plate put the door back by themselves), the nearest of a kind. Undefined: none.
 */
export function findOpener(ask: OpenerAsk): Opener | undefined {
  const { cells, cls, eye, axis, sign, kinds } = ask;
  const plane = coord(cells[0]!, axis);
  let best: { o: Opener; rank: number; d: number } | undefined;
  const seen = new Set<string>();
  let lo = Infinity;
  let hi = -Infinity;
  for (const c of cells) {
    lo = Math.min(lo, c.y);
    hi = Math.max(hi, c.y);
  }
  const x0 = Math.min(...cells.map((c) => c.x)) - 2;
  const x1 = Math.max(...cells.map((c) => c.x)) + 2;
  const z0 = Math.min(...cells.map((c) => c.z)) - 2;
  const z1 = Math.max(...cells.map((c) => c.z)) + 2;
  for (let x = x0; x <= x1; x++) {
    for (let z = z0; z <= z1; z++) {
      for (let y = lo - 2; y <= hi + 2; y++) {
        const c = cls(x, y, z);
        if (!c) continue;
        const kind = openerKind(c.name);
        if (!kind || !kinds.has(kind)) continue;
        if (!openerIdle(c) && !(kind === 'plate' && ask.onPlate)) continue;
        const key = `${x},${y},${z}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const p = { x, y, z };
        if (kind === 'plate') {
          // stepped on: the feet cell of the body in front
          const f = ask.feet;
          if (f?.x !== x || f.y !== y || f.z !== z || !cells.some((d) => touches(p, d))) continue;
        } else {
          if ((coord(p, axis) - plane) * sign > 0) continue; // on the far side of the door
          let touch = cells.some((d) => touches(p, d));
          if (!touch) {
            const s = supportOf(c, x, y, z);
            touch = !!s && !cells.some((d) => d.x === s.x && d.y === s.y && d.z === s.z) && cells.some((d) => touches(s, d)) && conducts(cls(s.x, s.y, s.z));
          }
          if (!touch) continue;
          if (closestDistance(eye, p) > OPENER_REACH || cornerDistance(eye, p) > OPENER_SERVER_REACH) continue;
        }
        const rank = ORDER[kind];
        const d = closestDistance(eye, p);
        if (!best || rank < best.rank || (rank === best.rank && d < best.d)) best = { o: { x, y, z, kind, name: c.name }, rank, d };
      }
    }
  }
  return best?.o;
}

/** a line for the log: `stone_button (3, -60, 4)`. */
export function openerText(o: Opener): string {
  return `${o.name} (${o.x}, ${o.y}, ${o.z})`;
}
