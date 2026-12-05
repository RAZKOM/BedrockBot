// Builder types (wave 9, Track AL; docs/build.md). A build is a list of placements (cell, block name,
// optional states) and / or digs; the planner (plan.ts) turns it into ordered steps with scaffold
// cells, the runner (runner.ts) executes them on the bot.
import type { Vec3 } from '../../world/types.ts';

export type Cell = Vec3;

export interface BuildBlock {
  pos: Cell;
  /** Block name without namespace (`cobblestone`). */
  name: string;
  /** Block states from a structure file: the click gives them and the runner verifies them (states.ts, decision 0124). */
  states?: Readonly<Record<string, unknown>>;
  /**
   * Track B30 (decision 0160 addendum): a valley map art's support (mapart.ts mapSupports), not a pixel: the supports are
   * chosen once, when the build starts, and kept in its progress (a resume builds the same cells).
   */
  support?: true;
  /**
   * Track B31 (decision 0160 addendum 2): a map art's pixel built as another block of the same map colour that the game
   * never turns into another block (mapart.ts MAP_STABLE: a dirt pixel as coarse_dirt): the file's block.
   */
  was?: string;
}

export type BuildKind = 'fill' | 'clear' | 'replace' | 'wall' | 'floor' | 'pillar' | 'file';

/** What a `!build` command asks for, before planning. */
export interface BuildSpec {
  kind: BuildKind;
  /** `fill 5x3x5 cobblestone`, `file arch at 10 -60 3 (90)`. */
  label: string;
  /** Cells to fill (place kinds). */
  places: BuildBlock[];
  /** Box to clear (clear) or to replace in (replace). */
  box?: { min: Cell; max: Cell };
  /** replace: from -> to. */
  replace?: { from: string; to: string };
  /**
   * Track B6 (decision 0131): cells left out of `places` before planning (`skip missing`: what cannot be got), listed
   * with the plan's own refusals.
   */
  refused?: { pos: Cell; name: string; reason: string }[];
  /** Track B8 (decision 0133): a valley map art: planned with PlanOptions.free (a stand places all it reaches). */
  free?: boolean;
  /**
   * Track B8: the scaffold column this build may pillar up to (a valley map art: its own height and the reach, at most
   * MAP_COLUMN_MAX), over the `buildColumnMax` setting when that is lower: every block of the art is reachable.
   */
  column?: number;
  /** Track B22 (decision 0160): a map art (the map shows each column's top block only: what is under it is hidden). */
  map?: boolean;
  /** Track B8: what was chosen, said with the plan line (`valley 77 high, was 145; y -60 over ground -61; ...`). */
  note?: string;
  /** Track B31: a map art's pixels built as another block (mapart.ts stablePixels), by kind. */
  stable?: { from: string; to: string; n: number }[];
  /**
   * Track B31: a clear's cells to dig (in its box): only these, highest first (a map art's pixel round digs the blocks
   * over its tops and its wrong tops of one part in one section). Without it a clear digs its whole box.
   */
  digs?: Cell[];
}

/**
 * The largest build accepted (cells to place or dig). Track B3 (decision 0128): 4096 before; a build larger than one
 * section (SECTION_CELLS) is planned a section at a time as it goes (job.ts).
 */
export const MAX_BUILD_CELLS = 262_144;
/** Track B3: the most cells one plan holds (a section of a large build; the planner's own limit). */
export const SECTION_CELLS = 4096;

export const key = (p: Cell): string => `${p.x},${p.y},${p.z}`;
export const cellOf = (p: Vec3): Cell => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) });
export const fmtCell = (p: Cell): string => `${p.x} ${p.y} ${p.z}`;
export const add = (p: Cell, dx: number, dy: number, dz: number): Cell => ({ x: p.x + dx, y: p.y + dy, z: p.z + dz });

/** Strip `minecraft:` and lower-case. */
export function blockId(name: string): string {
  const n = name.trim().toLowerCase();
  return n.startsWith('minecraft:') ? n.slice(10) : n;
}

/** Blocks a structure file uses for "no block here" (never placed, nothing required). */
export function isAirName(name: string): boolean {
  const n = blockId(name);
  return n === 'air' || n === 'cave_air' || n === 'void_air' || n === 'structure_void';
}

// The item that places a block (`itemFor`, with Track B2's banner and sign rows) and the builder's refusals
// (`unsupportedBlock`) live in states.ts with the block states (decision 0124).
