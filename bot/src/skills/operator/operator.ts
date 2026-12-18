// Operator mode (decision 0157, docs/operator.md, docs/dev/operator.md): on a world where the bot is op'd, the owner's
// box jobs done with the game's own commands, `/fill`, `/clone` and `/structure`, in one go instead of block by block.
// Everything here is pure but the book's file: the words of each command, the parts a box is sent in, what the preview
// counts and warns about (read from the world model), the commands themselves, and the undo book.
//
//   words     !fill <box> <block> [hollow|outline|keep|replace <block>], !empty <box>, !clone <box> to <corner> [masked]
//             [move], !structure save|load|list|delete, !undo; a box is read as !quarry reads it (quarry.ts
//             parseBoxWords) or as two waypoints; a trailing `yes` runs at once (the panel's Run now, a queued job)
//   parts     the game takes at most 32 768 blocks a /fill or /clone, and one structure is at most 64 x 384 x 64, so a
//             larger box goes in parts: tiles of at most 64 x 64 as the quarry's layers (layerParts), as many layers
//             each as 32 768 allow; air top first (nothing falls into a part already done), a block bottom first.
//             hollow and outline over several parts are sent as their faces (and the inside as air)
//   preview   the box, its size and the blocks it replaces by kind; warnings for containers, blocks someone built and
//             a site the builder keeps; refused: a player in or on the box (the bot too), a running build's site, a box
//             not loaded, outside the world or over OPERATOR_MAX_BLOCKS
//   undo      before a change what is there is saved as structures bbundo_<n> (bbundo_<n>_<k> in parts); !undo loads
//             them back and deletes them; the book keeps the newest UNDO_KEEP (the older ones' structures are deleted)
//   commands  only /fill, /setblock, /clone and /structure (sendable()); never /clear, never anything else
//   builds    Track B33 (decision 0157 addendum "instant builds"): `!build design|preset|file ... instant` is a plan of kind
//             `build`, its commands planned by instant.ts; the same preview, saves, undo and job as the others
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Vec3 } from '../../world/types.ts';
import { waypointsLocation } from '../../waypoints/store.ts';
import { boxCells, boxSize, layerParts, parseBoxWords, playerOver, runs, type Box } from '../mine/quarry.ts';
import { pathBlocks, probePath, type ProbeNav } from '../home/reach.ts';
import type { NavGoal } from '../nav/goals.ts';
import { isBuiltBlock } from '../terrain/classify.ts';
import { standsFor, type InstantInfo } from './instant.ts';

/** The most blocks one /fill or /clone takes (the game's limit). */
export const COMMAND_BLOCKS = 32_768;
/** The largest structure one /structure save holds (the game's limit), so the most an undo part may be. */
export const STRUCTURE_MAX: Readonly<Vec3> = { x: 64, y: 384, z: 64 };
/** A part's tile side (the quarry's part side: a layer of 64 x 64, 8 of them a part). */
export const PART_SIDE = 64;
/** The most blocks one operator command changes (the builder's largest build): a larger box is refused. */
export const OPERATOR_MAX_BLOCKS = 262_144;
/**
 * Undo entries kept of each kind; an older one's structures are deleted. Track RF26 (Realm check 27: an instant
 * `!light` pushed out the save of a build): an entry with structure saves is pushed out only by another with saves, a
 * torch list (an instant `!light`, `torches`) only by another torch list, so a cheap torch job never costs a build's
 * undo. The book holds at most UNDO_KEEP of each.
 */
export const UNDO_KEEP = 10;
/** The structures of the undo book: `bbundo_<n>` (`bbundo_<n>_<k>` in parts); a `!structure` name may not start so. */
export const UNDO_PREFIX = 'bbundo_';
/** A preview waits this long for its `yes`. */
export const PREVIEW_TTL_MS = 5 * 60_000;
export const WORLD_MIN_Y = -64;
export const WORLD_MAX_Y = 319;
/** The commands of operator mode (the owner's: chat/roles.ts). */
export const OPERATOR_COMMANDS = ['fill', 'empty', 'clone', 'structure', 'undo'] as const;
export type OperatorCommand = (typeof OPERATOR_COMMANDS)[number];

export const BOX_WORDS = 'a box is x1 y1 z1 x2 y2 z2, here <w> <d> <depth> [direction], or two waypoints';
export const FILL_USAGE = `usage: !fill <box> <block> [hollow|outline|keep|replace <block>] (${BOX_WORDS}); it shows what changes, !fill yes runs it`;
export const EMPTY_USAGE = `usage: !empty <box> (every block in it becomes air; ${BOX_WORDS}); it shows what changes, !empty yes runs it`;
export const CLONE_USAGE = `usage: !clone <box> to <x y z | waypoint> [masked] [move] (the corner is the copy's lowest north-west one; ${BOX_WORDS}); !clone yes runs it`;
export const STRUCTURE_USAGE = 'usage: !structure save <name> <box> | load <name> <x y z | waypoint> [rotate 90|180|270] [mirror x|z|xz] | list | delete <name>; !structure yes runs a load it showed';
export const UNDO_USAGE = 'usage: !undo [yes|list] (shows what the last !fill, !empty, !clone or !structure load changed; !undo yes puts it back)';

// ---- words ----------------------------------------------------------------------------------------------------------

export interface ParseCtx {
  /** The bot's feet cell (a `here` box starts from it). */
  feet: Vec3;
  yaw: number | undefined;
  /** A waypoint's cell, a string that says why not, or undefined when there is none. */
  waypoint?: (name: string) => Vec3 | string | undefined;
  /** The game knows the block (the registry); not given: not checked. */
  known?: (name: string) => boolean;
}

export interface Confirm {
  confirm: 'yes' | 'no';
}
export type FillMode = { kind: 'all' } | { kind: 'keep' } | { kind: 'hollow' } | { kind: 'outline' } | { kind: 'replace'; from: string };
export interface FillAsk {
  op: 'fill';
  box: Box;
  block: string;
  mode: FillMode;
  yes: boolean;
  /** `!empty`: the same as a fill with air, said as an empty. */
  empty: boolean;
}
export interface CloneAsk {
  op: 'clone';
  box: Box;
  /** The copy's lowest north-west corner. */
  to: Vec3;
  masked: boolean;
  move: boolean;
  yes: boolean;
}
export type Rotation = 0 | 90 | 180 | 270;
export type Mirror = 'none' | 'x' | 'z' | 'xz';
export interface LoadAsk {
  op: 'load';
  name: string;
  to: Vec3;
  rotate: Rotation;
  mirror: Mirror;
  yes: boolean;
}
export interface SaveAsk {
  op: 'save';
  name: string;
  box: Box;
}
export type StructureAsk = SaveAsk | LoadAsk | { op: 'list' } | { op: 'delete'; name: string } | Confirm;
export type UndoAsk = { op: 'preview' } | { op: 'list' } | Confirm;
interface Err {
  error: string;
}

const lower = (s: string | undefined): string => (s ?? '').toLowerCase();
const isInt = (s: string | undefined): boolean => s !== undefined && /^-?\d+$/.test(s);

/** A block word as the game takes it (`minecraft:` dropped), or undefined. */
export function blockWord(s: string | undefined): string | undefined {
  const t = lower(s).replace(/^minecraft:/, '');
  return /^[a-z][a-z0-9_]{0,63}$/.test(t) ? t : undefined;
}

/** A name for `!structure`: 1 to 32 of a-z 0-9 _, or why not. */
export function structureName(s: string | undefined): string | Err {
  const t = lower(s);
  if (!/^[a-z0-9_]{1,32}$/.test(t)) return { error: `structure: cannot use "${(s ?? '').slice(0, 40)}" as a name (1 to 32 of a-z, 0-9 and _)` };
  if (t.startsWith(UNDO_PREFIX)) return { error: `structure: cannot use ${t}: names starting ${UNDO_PREFIX} are kept for !undo` };
  return t;
}

/** `yes` / `no` alone, else the words with a trailing `yes` taken off. */
function confirmOf(args: readonly string[]): Confirm | { words: string[]; yes: boolean } {
  if (args.length === 1 && (lower(args[0]) === 'yes' || lower(args[0]) === 'no')) return { confirm: lower(args[0]) as 'yes' | 'no' };
  const yes = args.length > 1 && lower(args.at(-1)) === 'yes';
  return { words: yes ? args.slice(0, -1) : [...args], yes };
}

/** A corner: `x y z` or a waypoint name, and the words it took. */
export function parseCorner(args: readonly string[], ctx: ParseCtx, usage: string): { at: Vec3; used: number } | Err {
  if (isInt(args[0])) {
    if (!isInt(args[1]) || !isInt(args[2])) return { error: usage };
    return { at: { x: Number(args[0]), y: Number(args[1]), z: Number(args[2]) }, used: 3 };
  }
  if (!args[0] || !ctx.waypoint) return { error: usage };
  const c = ctx.waypoint(args[0]);
  if (c === undefined) return { error: `no waypoint "${args[0]}" (!wp lists them); ${usage}` };
  if (typeof c === 'string') return { error: c };
  return { at: { x: Math.floor(c.x), y: Math.floor(c.y), z: Math.floor(c.z) }, used: 1 };
}

const unknownBlock = (cmd: string, b: string): Err => ({ error: `${cmd}: cannot run it: no block called "${b}" (a block id such as oak_planks, stone or glass)` });

/** `!fill` (and `!empty`, `empty` true) words. */
export function parseFillArgs(args: readonly string[], ctx: ParseCtx, empty = false): FillAsk | Confirm | Err {
  const usage = empty ? EMPTY_USAGE : FILL_USAGE;
  if (args.length === 0) return { error: usage };
  const c = confirmOf(args);
  if ('confirm' in c) return c;
  const b = parseBoxWords(c.words, ctx.feet, ctx.yaw, usage, ctx.waypoint);
  if ('error' in b) return b;
  const rest = c.words.slice(b.used);
  if (empty) return rest.length ? { error: usage } : { op: 'fill', box: b.box, block: 'air', mode: { kind: 'all' }, yes: c.yes, empty: true };
  const block = blockWord(rest[0]);
  if (!block) return { error: usage };
  let mode: FillMode = { kind: 'all' };
  const m = lower(rest[1]);
  if (rest.length === 2 && (m === 'hollow' || m === 'outline' || m === 'keep')) mode = { kind: m };
  else if (rest.length === 3 && m === 'replace') {
    const from = blockWord(rest[2]);
    if (!from) return { error: usage };
    mode = { kind: 'replace', from };
  } else if (rest.length !== 1) return { error: usage };
  for (const n of [block, ...(mode.kind === 'replace' ? [mode.from] : [])]) if (ctx.known && !ctx.known(n)) return unknownBlock('fill', n);
  return { op: 'fill', box: b.box, block, mode, yes: c.yes, empty: false };
}

/** `!clone` words. */
export function parseCloneArgs(args: readonly string[], ctx: ParseCtx): CloneAsk | Confirm | Err {
  if (args.length === 0) return { error: CLONE_USAGE };
  const c = confirmOf(args);
  if ('confirm' in c) return c;
  const b = parseBoxWords(c.words, ctx.feet, ctx.yaw, CLONE_USAGE, ctx.waypoint);
  if ('error' in b) return b;
  const rest = c.words.slice(b.used);
  if (lower(rest[0]) !== 'to') return { error: CLONE_USAGE };
  const at = parseCorner(rest.slice(1), ctx, CLONE_USAGE);
  if ('error' in at) return at;
  const flags = rest.slice(1 + at.used).map(lower);
  if (flags.some((f) => f !== 'masked' && f !== 'move') || new Set(flags).size !== flags.length) return { error: CLONE_USAGE };
  return { op: 'clone', box: b.box, to: at.at, masked: flags.includes('masked'), move: flags.includes('move'), yes: c.yes };
}

/** `!structure` words. */
export function parseStructureArgs(args: readonly string[], ctx: ParseCtx): StructureAsk | Err {
  const sub = lower(args[0]);
  if (args.length === 1 && (sub === 'yes' || sub === 'no')) return { confirm: sub };
  if (sub === 'list' && args.length === 1) return { op: 'list' };
  if (sub === 'delete' && args.length === 2) {
    const n = structureName(args[1]);
    return typeof n === 'string' ? { op: 'delete', name: n } : n;
  }
  if (sub === 'save') {
    const n = structureName(args[1]);
    if (typeof n !== 'string') return n;
    const b = parseBoxWords(args.slice(2), ctx.feet, ctx.yaw, STRUCTURE_USAGE, ctx.waypoint);
    if ('error' in b) return b;
    if (2 + b.used !== args.length) return { error: STRUCTURE_USAGE };
    return { op: 'save', name: n, box: b.box };
  }
  if (sub === 'load') {
    const c = confirmOf(args.slice(1));
    if ('confirm' in c) return { error: STRUCTURE_USAGE };
    const n = structureName(c.words[0]);
    if (typeof n !== 'string') return n;
    const at = parseCorner(c.words.slice(1), ctx, STRUCTURE_USAGE);
    if ('error' in at) return at;
    let rotate: Rotation = 0;
    let mirror: Mirror = 'none';
    const rest = c.words.slice(1 + at.used).map(lower);
    for (let i = 0; i < rest.length; i += 2) {
      const [k, v] = [rest[i], rest[i + 1]];
      if (k === 'rotate' && (v === '90' || v === '180' || v === '270')) rotate = Number(v) as Rotation;
      else if (k === 'mirror' && (v === 'x' || v === 'z' || v === 'xz')) mirror = v;
      else return { error: STRUCTURE_USAGE };
    }
    return { op: 'load', name: n, to: at.at, rotate, mirror, yes: c.yes };
  }
  return { error: STRUCTURE_USAGE };
}

/** `!undo` words. */
export function parseUndoArgs(args: readonly string[]): UndoAsk | Err {
  const a = lower(args[0]);
  if (args.length === 0) return { op: 'preview' };
  if (args.length === 1 && (a === 'yes' || a === 'no')) return { confirm: a };
  if (args.length === 1 && a === 'list') return { op: 'list' };
  return { error: UNDO_USAGE };
}

// ---- boxes and parts ------------------------------------------------------------------------------------------------

const at = (p: Vec3): string => `${p.x} ${p.y} ${p.z}`;
const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });

/** `12 x 4 x 9` (x, y, z). */
export function sizeWords(b: Box): string {
  const s = boxSize(b);
  return `${s.x} x ${s.y} x ${s.z}`;
}

/** `12 x 4 x 9 (432 blocks) at 1 2 3 to 12 5 11`. */
export function boxWords(b: Box): string {
  return `${sizeWords(b)} (${boxCells(b)} block${boxCells(b) === 1 ? '' : 's'}) at ${at(b.min)} to ${at(b.max)}`;
}

export function boxesOverlap(a: Box, b: Box): boolean {
  return a.min.x <= b.max.x && b.min.x <= a.max.x && a.min.y <= b.max.y && b.min.y <= a.max.y && a.min.z <= b.max.z && b.min.z <= a.max.z;
}

/** One command and one structure take the whole box. */
export function fitsOne(b: Box): boolean {
  const s = boxSize(b);
  return s.x * s.y * s.z <= COMMAND_BLOCKS && s.x <= STRUCTURE_MAX.x && s.y <= STRUCTURE_MAX.y && s.z <= STRUCTURE_MAX.z;
}

/**
 * The parts box `b` is sent in: the box itself when it fits one command and one structure; else tiles of at most
 * `side` a side (the quarry's layerParts, row by row) and as many layers each as `max` blocks allow (a structure's
 * height at most), the layers top first (`topFirst`: a part made air never gets what falls from the one above it) or
 * bottom first.
 */
export function splitBox(b: Box, topFirst: boolean, max = COMMAND_BLOCKS, side = PART_SIDE): Box[] {
  if (fitsOne(b) && boxCells(b) <= max) return [b];
  const s = boxSize(b);
  const tiles = layerParts(b, b.min.y, undefined, side);
  const tx = Math.max(...tiles.map((t) => t.max.x - t.min.x + 1));
  const tz = Math.max(...tiles.map((t) => t.max.z - t.min.z + 1));
  const h = Math.max(1, Math.min(STRUCTURE_MAX.y, Math.floor(max / (tx * tz))));
  const slabs = runs(b.min.y, s.y, h);
  if (topFirst) slabs.reverse();
  const out: Box[] = [];
  for (const [y0, y1] of slabs) for (const t of tiles) out.push({ min: { ...t.min, y: y0 }, max: { ...t.max, y: y1 } });
  return out;
}

/** The faces of a box (bottom, top, then the four sides between them), none overlapping; a box 2 or less thick is all face. */
export function shellBoxes(b: Box): Box[] {
  const s = boxSize(b);
  if (s.x <= 2 || s.y <= 2 || s.z <= 2) return [b];
  const { min, max } = b;
  const y0 = min.y + 1;
  const y1 = max.y - 1;
  return [
    { min, max: { ...max, y: min.y } },
    { min: { ...min, y: max.y }, max },
    { min: { x: min.x, y: y0, z: min.z }, max: { x: max.x, y: y1, z: min.z } },
    { min: { x: min.x, y: y0, z: max.z }, max: { x: max.x, y: y1, z: max.z } },
    { min: { x: min.x, y: y0, z: min.z + 1 }, max: { x: min.x, y: y1, z: max.z - 1 } },
    { min: { x: max.x, y: y0, z: min.z + 1 }, max: { x: max.x, y: y1, z: max.z - 1 } },
  ];
}

/** The inside of a box (undefined when it has none). */
export function innerBox(b: Box): Box | undefined {
  const s = boxSize(b);
  if (s.x <= 2 || s.y <= 2 || s.z <= 2) return undefined;
  return { min: add(b.min, { x: 1, y: 1, z: 1 }), max: sub(b.max, { x: 1, y: 1, z: 1 }) };
}

const onShell = (b: Box, c: Vec3): boolean => c.x === b.min.x || c.x === b.max.x || c.y === b.min.y || c.y === b.max.y || c.z === b.min.z || c.z === b.max.z;

// ---- commands -------------------------------------------------------------------------------------------------------

/** Every command operator mode sends starts so (/testforblock only asks; it changes nothing): never /clear (the inventory command), never anything of !run's refusals. */
const SENDABLE = /^\/(fill|setblock|clone|structure|testforblock) /;

export function sendable(cmd: string): boolean {
  return SENDABLE.test(cmd) && !/[\r\n]/.test(cmd);
}

export function fillCommand(b: Box, block: string, mode: FillMode): string {
  const m = mode.kind === 'all' ? '' : mode.kind === 'replace' ? ` replace ${mode.from}` : ` ${mode.kind}`;
  return `/fill ${at(b.min)} ${at(b.max)} ${block}${m}`;
}

export function cloneCommand(src: Box, dest: Vec3, masked: boolean, move: boolean): string {
  return `/clone ${at(src.min)} ${at(src.max)} ${at(dest)} ${masked ? 'masked' : 'replace'} ${move ? 'move' : 'normal'}`;
}

/** Blocks and their block entities (chests keep what they hold), no entities, on the world's disk. */
export function saveCommand(name: string, b: Box): string {
  return `/structure save ${name} ${at(b.min)} ${at(b.max)} false disk true`;
}

export function loadCommand(name: string, to: Vec3, rotate: Rotation = 0, mirror: Mirror = 'none'): string {
  return `/structure load ${name} ${at(to)} ${rotate}_degrees ${mirror} false true`;
}

export function deleteCommand(name: string): string {
  return `/structure delete ${name}`;
}

/** The structure names of undo entry `n` in `parts` parts. */
export function undoNames(n: number, parts: number): string[] {
  return parts === 1 ? [`${UNDO_PREFIX}${n}`] : Array.from({ length: parts }, (_, k) => `${UNDO_PREFIX}${n}_${k + 1}`);
}

// ---- plans ----------------------------------------------------------------------------------------------------------

export interface OpStep {
  cmd: string;
  /** The box the command changes. */
  box: Box;
  /** A fill's block and mode, and the box its mode reads (a hollow's shell is the whole box's). */
  fill?: { block: string; mode: FillMode; whole: Box };
  /** Track B37: the cells a `/clone` copies from (a step that changes them goes first). */
  reads?: Box;
  /** Track B37: an instant build's phase (instant.ts PHASE): a later phase never goes before an earlier one. */
  phase?: number;
}

/**
 * Track B37: whether step `b` may be sent before the earlier step `a`, which waits (a player stands where it sets
 * cells): the same phase (a falling block never before the plain block that holds it up), and neither changes a cell
 * the other changes or copies from (a later fill over the same cells, or a `/clone` of what `a` builds, would come out
 * otherwise).
 */
export function mayOvertake(a: Pick<OpStep, 'box' | 'reads' | 'phase'>, b: Pick<OpStep, 'box' | 'reads' | 'phase'>): boolean {
  if ((a.phase ?? 0) !== (b.phase ?? 0)) return false;
  if (boxesOverlap(a.box, b.box)) return false;
  if (b.reads && boxesOverlap(a.box, b.reads)) return false;
  return !(a.reads && boxesOverlap(a.reads, b.box));
}

/**
 * Track B37: the next of `steps` to send (`sent[i]`: sent already), with a player standing over some (`blocked`): the
 * first in order not blocked and free to go before every earlier step still waiting (mayOvertake); `wait`: the first
 * blocked one, when every step left waits for a player; undefined when all are sent. The steps put aside go in their
 * own order as soon as nobody stands in them, so the world ends as the plan's order would have left it.
 */
export function nextStep<S extends Pick<OpStep, 'box' | 'reads' | 'phase'>>(steps: readonly S[], sent: readonly boolean[], blocked: (s: S) => boolean): { go: number } | { wait: number } | undefined {
  const aside: S[] = [];
  let first: number | undefined;
  for (let i = 0; i < steps.length; i++) {
    if (sent[i]) continue;
    const s = steps[i]!;
    if (blocked(s)) {
      first ??= i;
      aside.push(s);
      continue;
    }
    if (aside.every((a) => mayOvertake(a, s))) return { go: i };
    aside.push(s);
  }
  return first === undefined ? undefined : { wait: first };
}

export type PlanKind = 'fill' | 'clone' | 'load' | 'undo' | 'build' | 'light';

export interface OpPlan {
  kind: PlanKind;
  /** The chat command (`fill`, `empty`, `clone`, `structure`, `undo`; `build` for an instant build, `light` for `!light ... instant`). */
  command: OperatorCommand | 'build' | 'light';
  /** What it does, in a few words: `fill 12 x 4 x 9 at 1 2 3 to 12 5 11 with oak_planks`. */
  label: string;
  /** The boxes it changes (checked, counted, saved for undo). */
  changes: Box[];
  /** The boxes it only reads (a clone's source, unless `move`). */
  reads: Box[];
  steps: OpStep[];
  /** What is saved for !undo first (none for !undo itself). */
  saves: Box[];
  /** Cells the changed boxes hold. */
  blocks: number;
  fill?: FillAsk;
  clone?: CloneAsk;
  load?: LoadAsk & { size: Vec3 };
  undo?: UndoEntry;
  /** Track B33: an instant build (instant.ts). */
  build?: InstantInfo;
  /** Track LT1: `!light ... instant`, the torches set (skills/light): how many, and the area in words. */
  light?: LightInfo;
}

/** Track LT1: an instant `!light`. */
export interface LightInfo {
  torches: number;
  /** The area in words (`33 x 17 x 33 at 1 2 3 to 33 18 35`). */
  area: string;
  /** Spawn spots it lights (dark at night before). */
  dark: number;
  /** The command rate (buildInstantRate). */
  perMinute?: number;
  /** The box round the torches. */
  bounds?: Box;
}

/**
 * Track RF26: undo entries pushed out of the book, in words for the end line of the job that pushed them out (never
 * silently: Realm check 27 lost a build's save to an instant `!light` and nothing said so).
 */
export function droppedWords(out: readonly UndoEntry[]): string | undefined {
  if (!out.length) return undefined;
  const labels = out.map((e) => e.label);
  return `!undo no longer keeps ${labels.slice(0, 2).join(' and ')}${labels.length > 2 ? ` and ${labels.length - 2} older` : ''} (it keeps the last ${UNDO_KEEP} ${out[0]!.torches ? 'torch jobs' : 'saves'})`;
}

/** Track RF26: the command that takes a torch an instant `!light` set away again (anything else in the cell stays). */
export function torchUndoCommand(p: Vec3): string {
  return `/fill ${at(p)} ${at(p)} air replace torch`;
}

/** `1 torch`, `12 torches`. */
export const torchWords = (n: number): string => `${n} torch${n === 1 ? '' : 'es'}`;

/**
 * Track LT1 (docs/light.md "Instant"): `!light ... instant` as a plan: one `/setblock ... keep` a torch (a cell taken
 * since the plan is left as it is). Track RF26: nothing is saved first (a structure of the torches' whole box pushed a
 * build's save out of the undo book): the torches set are the undo entry (`torches`), taken away by `/fill ... air
 * replace torch` (torchUndoCommand), a torch at a time, so whatever was put in a cell since stays.
 */
/**
 * The end line of an instant `!light`: `light: done: <area>: 12 torches in 1.7 s; !undo takes them away`. Track RF28:
 * the area named, as the survival end line names it (the Realm's said `light: done: 12 torches in 1.7 s; ...`).
 */
export function lightDoneLine(area: string, placed: number, secs: string, skipped: number, lostNote = ''): string {
  return `light: done: ${area}: ${torchWords(placed)} in ${secs} s${skipped ? ` (${skipped} left out: the cell was taken)` : ''}; !undo takes them away${lostNote}`;
}

export function lightPlan(torches: readonly { p: Vec3; facing: string }[], info: LightInfo): OpPlan {
  const steps: OpStep[] = torches.map((t) => ({ cmd: `/setblock ${at(t.p)} torch ["torch_facing_direction"="${t.facing}"] keep`, box: { min: { ...t.p }, max: { ...t.p } } }));
  const bounds = boundsOf(steps.map((s) => s.box));
  return {
    kind: 'light',
    command: 'light',
    label: `light ${torchWords(torches.length)} in ${info.area}`,
    changes: steps.map((s) => s.box),
    reads: [],
    steps,
    saves: [],
    blocks: steps.length,
    light: { ...info, bounds },
  };
}

function modeWords(m: FillMode): string {
  return m.kind === 'all' ? '' : m.kind === 'replace' ? ` in place of ${m.from}` : ` (${m.kind})`;
}

/** The fills a fill asks for: the box itself in one command, else hollow and outline as their faces (and the inside as air). */
export function fillOps(a: Pick<FillAsk, 'box' | 'block' | 'mode'>): { box: Box; block: string; mode: FillMode }[] {
  const { box, block, mode } = a;
  if (fitsOne(box) || (mode.kind !== 'hollow' && mode.kind !== 'outline')) return [{ box, block, mode }];
  const out: { box: Box; block: string; mode: FillMode }[] = [];
  const inner = mode.kind === 'hollow' ? innerBox(box) : undefined;
  if (inner) out.push({ box: inner, block: 'air', mode: { kind: 'all' } });
  for (const f of shellBoxes(box)) out.push({ box: f, block, mode: { kind: 'all' } });
  return out;
}

export function fillPlan(a: FillAsk): OpPlan {
  const steps: OpStep[] = [];
  for (const op of fillOps(a)) for (const p of splitBox(op.box, op.block === 'air')) steps.push({ cmd: fillCommand(p, op.block, op.mode), box: p, fill: { block: op.block, mode: op.mode, whole: op.box } });
  const where = `${sizeWords(a.box)} at ${at(a.box.min)} to ${at(a.box.max)}`;
  return {
    kind: 'fill',
    command: a.empty ? 'empty' : 'fill',
    label: a.empty ? `empty ${where}` : `fill ${where} with ${a.block}${modeWords(a.mode)}`,
    changes: [a.box],
    reads: [],
    steps,
    saves: steps.map((s) => s.box),
    blocks: boxCells(a.box),
    fill: a,
  };
}

/** The copy's box: the source's size from the corner `to`. */
export function cloneDest(a: Pick<CloneAsk, 'box' | 'to'>): Box {
  return { min: { ...a.to }, max: add(a.to, sub(a.box.max, a.box.min)) };
}

export function clonePlan(a: CloneAsk): OpPlan {
  const dest = cloneDest(a);
  const parts = splitBox(a.box, false);
  const steps = parts.map((p) => {
    const d = add(a.to, sub(p.min, a.box.min));
    return { cmd: cloneCommand(p, d, a.masked, a.move), box: { min: d, max: add(d, sub(p.max, p.min)) }, reads: p };
  });
  const flags = [a.masked ? 'masked' : '', a.move ? 'move' : ''].filter(Boolean).join(', ');
  return {
    kind: 'clone',
    command: 'clone',
    label: `clone ${sizeWords(a.box)} at ${at(a.box.min)} to ${at(a.box.max)} onto ${at(dest.min)} to ${at(dest.max)}${flags ? ` (${flags})` : ''}`,
    changes: a.move ? [dest, a.box] : [dest],
    reads: a.move ? [] : [a.box],
    steps,
    saves: [...steps.map((s) => s.box), ...(a.move ? parts : [])],
    blocks: boxCells(dest) + (a.move ? boxCells(a.box) : 0),
    clone: a,
  };
}

/** The size a structure of size `s` takes once rotated. */
export function rotatedSize(s: Vec3, rotate: Rotation): Vec3 {
  return rotate === 90 || rotate === 270 ? { x: s.z, y: s.y, z: s.x } : { ...s };
}

export function loadPlan(a: LoadAsk, size: Vec3): OpPlan {
  const r = rotatedSize(size, a.rotate);
  const target = { min: { ...a.to }, max: add(a.to, { x: r.x - 1, y: r.y - 1, z: r.z - 1 }) };
  const turned = [a.rotate ? `rotated ${a.rotate}` : '', a.mirror !== 'none' ? `mirrored ${a.mirror}` : ''].filter(Boolean).join(', ');
  return {
    kind: 'load',
    command: 'structure',
    label: `structure ${a.name} (${sizeWords(target)}${turned ? `, ${turned}` : ''}) at ${at(target.min)} to ${at(target.max)}`,
    changes: [target],
    reads: [],
    steps: [{ cmd: loadCommand(a.name, a.to, a.rotate, a.mirror), box: target }],
    saves: splitBox(target, false),
    blocks: boxCells(target),
    load: { ...a, size },
  };
}

/** Track B36: the undo of an instant build in parts (it goes to each part as the build did: no limit, no reach asked first). */
export function undoInParts(p: OpPlan): boolean {
  return p.kind === 'undo' && !!p.undo?.parts.some((x) => x.g !== undefined);
}

/** The box round all of `boxes`. */
export function boundsOf(boxes: readonly Box[]): Box {
  const min = { x: Infinity, y: Infinity, z: Infinity };
  const max = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (const b of boxes)
    for (const k of ['x', 'y', 'z'] as const) {
      min[k] = Math.min(min[k], b.min[k]);
      max[k] = Math.max(max[k], b.max[k]);
    }
  return { min, max };
}

const inBox = (b: Box, c: Vec3): boolean => c.x >= b.min.x && c.x <= b.max.x && c.y >= b.min.y && c.y <= b.max.y && c.z >= b.min.z && c.z <= b.max.z;

/**
 * Track RF13 (W2): for each of `bs`, its cells in none of the boxes before it (`fn` each), so a cell in several is met
 * once: a stopped instant build resumed saved a part's box again into the same undo entry, and the undo preview said
 * `5 148 blocks`, `8 chest` for 4. The undo itself still loads every save, the newest first (the oldest state last).
 */
export function eachCellOnce(bs: readonly Box[], fn: (c: Vec3, box: Box) => void, whole?: (b: Box) => void): void {
  bs.forEach((b, i) => {
    const before = bs.slice(0, i).filter((o) => boxesOverlap(o, b));
    if (!before.length && whole) return whole(b);
    for (let y = b.min.y; y <= b.max.y; y++)
      for (let z = b.min.z; z <= b.max.z; z++)
        for (let x = b.min.x; x <= b.max.x; x++) {
          const c = { x, y, z };
          if (!before.some((o) => inBox(o, c))) fn(c, b);
        }
  });
}

/** Track RF13 (W2): the cells of `bs`, each counted once. */
export function cellsOnce(bs: readonly Box[]): number {
  let n = 0;
  eachCellOnce(
    bs,
    () => n++,
    (b) => (n += boxCells(b)),
  );
  return n;
}

export function undoPlan(e: UndoEntry): OpPlan {
  if (e.torches) {
    // Track RF26: an instant `!light`'s torches, a torch at a time
    const boxes = e.torches.map((p) => ({ min: { ...p }, max: { ...p } }));
    return { kind: 'undo', command: 'undo', label: `undo ${e.label}`, changes: boxes, reads: [], steps: e.torches.map((p, i) => ({ cmd: torchUndoCommand(p), box: boxes[i]! })), saves: [], blocks: boxes.length, undo: e };
  }
  // (Track B36: an instant build's parts go back last first, each part's saves in the order they were made)
  const parts = e.parts.some((p) => p.g !== undefined) ? e.parts.map((p, i) => ({ p, i })).sort((a, b) => (b.p.g ?? 0) - (a.p.g ?? 0) || a.i - b.i).map((x) => x.p) : e.parts;
  const boxes = parts.map((p) => ({ min: p.min, max: p.max }));
  return {
    kind: 'undo',
    command: 'undo',
    label: `undo ${e.label}`,
    changes: boxes,
    reads: [],
    steps: parts.map((p) => ({ cmd: loadCommand(p.name, p.min), box: { min: p.min, max: p.max } })),
    saves: [],
    // (Track RF13: a box saved again by a resume counted once)
    blocks: cellsOnce(boxes),
    undo: e,
  };
}

// ---- what changes, read from the world model ------------------------------------------------------------------------

export type BlockAt = (p: Vec3) => { name: string } | undefined;

/** What a plan does to the cells: per new block the blocks it replaces, the cells left as they are, the first cell not loaded. */
export interface Tally {
  /** New block -> (block there now -> cells). `?` for a structure (the bot cannot see what it holds). */
  into: Map<string, Map<string, number>>;
  /** Cells that already are the new block. */
  same: number;
  /** Cells the command leaves (keep, replace, masked air). */
  kept: number;
  unloaded?: Vec3;
  /** A clone: the blocks the copy puts down where something else is (by kind). */
  copy?: Map<string, number>;
}

/** The group key of a clone's cells in Tally.into (the copy's blocks are in Tally.copy). */
export const COPY = '@copy';
/** Track B33: the group key of an instant build's cells in Tally.into. */
export const BUILD = '@build';

const bare = (n: string): string => n.replace(/^minecraft:/, '');

function bump(m: Map<string, Map<string, number>>, to: string, from: string): void {
  let g = m.get(to);
  if (!g) m.set(to, (g = new Map<string, number>()));
  g.set(from, (g.get(from) ?? 0) + 1);
}

/** Walk box `b` (y, z, x), calling `fn` with each cell's block; the first cell not loaded stops it. */
function walk(b: Box, blockAt: BlockAt, fn: (c: Vec3, name: string) => void): Vec3 | undefined {
  for (let y = b.min.y; y <= b.max.y; y++)
    for (let z = b.min.z; z <= b.max.z; z++)
      for (let x = b.min.x; x <= b.max.x; x++) {
        const c = { x, y, z };
        const blk = blockAt(c);
        if (!blk) return c;
        fn(c, bare(blk.name));
      }
  return undefined;
}

/** The new block of one cell of a fill of `block` over `whole` (undefined: the cell is left). */
export function cellTarget(block: string, mode: FillMode, whole: Box, c: Vec3, name: string): string | undefined {
  switch (mode.kind) {
    case 'all':
      return block;
    case 'keep':
      return name === 'air' ? block : undefined;
    case 'replace':
      return name === mode.from ? block : undefined;
    case 'hollow':
      return onShell(whole, c) ? block : 'air';
    case 'outline':
      return onShell(whole, c) ? block : undefined;
  }
}

/** The cells a fill step changes by the world model (undefined: not a fill, or a cell not loaded). */
export function stepChanges(s: OpStep, blockAt: BlockAt): number | undefined {
  const f = s.fill;
  if (!f) return undefined;
  let n = 0;
  const u = walk(s.box, blockAt, (c, name) => {
    const to = cellTarget(f.block, f.mode, f.whole, c, name);
    if (to !== undefined && to !== name) n++;
  });
  return u ? undefined : n;
}

/** What plan `p` changes, cell by cell, from the world model. */
export function tallyPlan(p: OpPlan, blockAt: BlockAt): Tally {
  const t: Tally = { into: new Map(), same: 0, kept: 0 };
  const count = (to: string | undefined, from: string): void => {
    if (to === undefined) t.kept++;
    else if (to === from) t.same++;
    else bump(t.into, to, from);
  };
  const go = (b: Box, fn: (c: Vec3, name: string) => void): boolean => {
    const u = walk(b, blockAt, fn);
    if (u) t.unloaded = u;
    return !u;
  };
  if (p.light) {
    // Track LT1: a torch goes only where air is (`keep`): anything else there is left
    for (const b of p.changes) {
      const blk = blockAt(b.min);
      if (!blk) {
        t.unloaded = b.min;
        break;
      }
      const n = bare(blk.name);
      if (n === 'air' || n === 'cave_air') bump(t.into, 'torch', n);
      else t.kept++;
    }
    return t;
  }
  if (p.build) {
    // Track B33: read when the build was planned (the grid's cells): what each cell it sets holds now
    if (p.build.replaced.size) t.into.set(BUILD, new Map(p.build.replaced));
    t.same = p.build.same;
    return t;
  }
  if (p.fill) {
    const a = p.fill;
    go(a.box, (c, n) => count(cellTarget(a.block, a.mode, a.box, c, n), n));
  } else if (p.clone) {
    const a = p.clone;
    const off = sub(a.box.min, a.to);
    // the source is read first (it must be loaded too)
    const src = new Map<string, string>();
    if (!go(a.box, (c, n) => src.set(`${c.x},${c.y},${c.z}`, n))) return t;
    const copy = new Map<string, number>();
    if (!go(cloneDest(a), (c, n) => {
      const s = src.get(`${c.x + off.x},${c.y + off.y},${c.z + off.z}`) ?? 'air';
      if (a.masked && s === 'air') t.kept++;
      else if (s === n) t.same++;
      else {
        bump(t.into, COPY, n);
        copy.set(s, (copy.get(s) ?? 0) + 1);
      }
    })) return t;
    t.copy = copy;
    // a move leaves air where the box was (the copy never overlaps it: refused)
    if (a.move) for (const n of src.values()) count('air', n);
  } else {
    // (Track RF13: a cell in several of the boxes, an undo's part saved again by a resume, counted once)
    let missing: Vec3 | undefined;
    eachCellOnce(p.changes, (c) => {
      if (missing) return;
      const blk = blockAt(c);
      if (!blk) missing = c;
      else bump(t.into, '?', bare(blk.name));
    });
    if (missing) t.unloaded = missing;
  }
  return t;
}

/** `301 stone, 88 dirt, 43 air` (the most first; past `n` kinds: `and 12 more of 3 kinds`). */
export function kindsWords(m: ReadonlyMap<string, number>, n = 4): string {
  const rows = [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const shown = rows.slice(0, n).map(([k, v]) => `${v} ${k}`);
  const rest = rows.slice(n);
  const more = rest.reduce((s, [, v]) => s + v, 0);
  return `${shown.join(', ')}${rest.length ? ` and ${more} more of ${rest.length} kind${rest.length === 1 ? '' : 's'}` : ''}`;
}

/** The changes in words: `301 stone, 88 dirt, 43 air -> oak_planks`; groups joined by `; `. */
export function changeWords(t: Tally, structure?: string): string {
  const groups = [...t.into].sort((a, b) => sumOf(b[1]) - sumOf(a[1]));
  const parts = groups.map(([to, from]) => (to === '?' ? `${kindsWords(from)} -> ${structure ?? 'what was saved'}` : to === COPY ? `${kindsWords(from)} -> the copy's ${kindsWords(t.copy ?? new Map(), 3)}` : `${kindsWords(from)} -> ${to}`));
  return parts.join('; ');
}

const sumOf = (m: ReadonlyMap<string, number>): number => [...m.values()].reduce((s, v) => s + v, 0);

/** Cells the plan changes (by the tally). */
export function changedCells(t: Tally): number {
  let n = 0;
  for (const g of t.into.values()) n += sumOf(g);
  return n;
}

// ---- refusals and warnings ------------------------------------------------------------------------------------------

/** Blocks whose items go with them when a command replaces them (an ender chest's are the player's own, kept). */
const HOLDS_ITEMS = new Set(['chest', 'trapped_chest', 'barrel', 'furnace', 'lit_furnace', 'blast_furnace', 'lit_blast_furnace', 'smoker', 'lit_smoker', 'hopper', 'dispenser', 'dropper', 'crafter', 'brewing_stand', 'lectern', 'jukebox', 'chiseled_bookshelf', 'decorated_pot']);

export function holdsItems(name: string): boolean {
  const n = bare(name);
  return HOLDS_ITEMS.has(n) || n.endsWith('shulker_box');
}

export interface Site {
  /** `file house`, `fill 5x3x5`. */
  label: string;
  box: Box;
  /** The builder is working on it now (or it goes on by itself after a restart). */
  running: boolean;
  /** `running`, `stopped`, `done`. */
  state: string;
}

export interface Facts {
  blockAt: BlockAt;
  /** The other players the bot sees: names and feet. */
  players: readonly { name: string; feet: Vec3 }[];
  /** The bot's feet. */
  self: Vec3 | undefined;
  sites: readonly Site[];
}

export interface Checked {
  /** Why it may not run (undefined: it may). */
  refusal?: string;
  warnings: string[];
  tally?: Tally;
}

/** The first chunk column of `b` the world model does not have (a cell of it), undefined when all are loaded. */
export function unloadedIn(b: Box, blockAt: BlockAt): Vec3 | undefined {
  const y = Math.max(WORLD_MIN_Y, Math.min(WORLD_MAX_Y, b.min.y));
  const xs: number[] = [];
  for (let x = b.min.x; x <= b.max.x; x = (Math.floor(x / 16) + 1) * 16) xs.push(x);
  const zs: number[] = [];
  for (let z = b.min.z; z <= b.max.z; z = (Math.floor(z / 16) + 1) * 16) zs.push(z);
  for (const x of xs) for (const z of zs) if (!blockAt({ x, y, z })) return { x, y, z };
  return undefined;
}

// ---- the server's command reach ---------------------------------------------------------------------------------------
// A command changes or saves blocks only where the server ticks the world: the chunks within its simulation distance of
// a player, a disc round the player's chunk. Elsewhere it answers commands.generic.outOfWorld (a /structure save 5
// chunks from the bot on a Realm), whether the bot has the chunk or not. Every server ticks at least 4 chunks round a
// player (the game's lowest simulation distance, a Realm's and BDS's default), so a box within 4 chunks of the bot needs
// no question; for a corner farther out the server is asked with one /testforblock first (decision 0157, "Addendum: the
// command reach"), as a server set farther takes commands there too.

/** Chunks round a player every server takes commands in (the lowest simulation distance). */
export const COMMAND_REACH_CHUNKS = 4;

const chunkOf = (v: number): number => Math.floor(v / 16);

/** Is the chunk of `p` within `r` chunks of the chunk of `self` (a disc of chunks, as the server ticks them)? */
export function inCommandReach(p: { x: number; z: number }, self: { x: number; z: number }, r = COMMAND_REACH_CHUNKS): boolean {
  const dx = chunkOf(p.x) - chunkOf(self.x);
  const dz = chunkOf(p.z) - chunkOf(self.z);
  return dx * dx + dz * dz <= r * r;
}

/**
 * The corners of `boxes` (x and z; y the box's lowest in the world) whose chunk is beyond COMMAND_REACH_CHUNKS of
 * `self`, one a chunk, the farthest first. A box's farthest chunk is one of its corners' (the chunk distance grows
 * outwards in every direction), so the server taking commands at these takes them in the whole box.
 */
export function farCorners(boxes: readonly Box[], self: Vec3): Vec3[] {
  const out = new Map<string, Vec3>();
  for (const b of boxes) {
    const y = Math.max(WORLD_MIN_Y, Math.min(WORLD_MAX_Y, b.min.y));
    for (const x of [b.min.x, b.max.x])
      for (const z of [b.min.z, b.max.z]) {
        if (inCommandReach({ x, z }, self)) continue;
        const k = `${chunkOf(x)},${chunkOf(z)}`;
        if (!out.has(k)) out.set(k, { x, y, z });
      }
  }
  const far = (p: Vec3): number => (p.x + 0.5 - self.x) ** 2 + (p.z + 0.5 - self.z) ** 2;
  return [...out.values()].sort((a, b) => far(b) - far(a));
}

/** Track B36: every corner of `box` (x and z) within the reach every server has from `from` (Track RF16: or `r` chunks). */
export function boxInReach(box: Box, from: { x: number; z: number }, r = COMMAND_REACH_CHUNKS): boolean {
  return [box.min.x, box.max.x].every((x) => [box.min.z, box.max.z].every((z) => inCommandReach({ x, z }, from, r)));
}

/** Track RF16 (F8): a server's answer to reachCommand: the corner's chunk distance from the bot's chunk, squared, and whether it takes commands there. */
export interface ReachAnswer {
  d2: number;
  ok: boolean;
}

/** Track RF16 (F8): the chunk distance of `p` from `self`, squared (inCommandReach's measure). */
export function chunkD2(p: { x: number; z: number }, self: { x: number; z: number }): number {
  return (chunkOf(p.x) - chunkOf(self.x)) ** 2 + (chunkOf(p.z) - chunkOf(self.z)) ** 2;
}

/**
 * Track RF16 (F8): the server's reach (chunks) its answers show: the farthest a corner was taken at nearer than every
 * corner refused, never under COMMAND_REACH_CHUNKS. A Realm took commands at a chunk distance of 4.1 (17 squared) and
 * refused them at 4.2 (18) and beyond.
 */
export function serverReach(answers: readonly ReachAnswer[]): number {
  const no = Math.min(Infinity, ...answers.filter((a) => !a.ok).map((a) => a.d2));
  const yes = Math.max(COMMAND_REACH_CHUNKS ** 2, ...answers.filter((a) => a.ok && a.d2 < no).map((a) => a.d2));
  return Math.sqrt(yes);
}

/** Track RF16 (F8): the most questions (reachCommand) a preview asks to learn the server's reach. */
export const REACH_PROBES = 3;

/**
 * Track RF16 (F8): the corners a preview asks the server about to learn its reach from `self` (one a chunk distance, the
 * nearest first, past what `known` answers settle): the far corners (farCorners) of `boxes`. Ask them in order and stop
 * at the first refusal.
 */
export function reachProbes(boxes: readonly Box[], self: Vec3, known: readonly ReachAnswer[], most = REACH_PROBES): Vec3[] {
  const no = Math.min(Infinity, ...known.filter((a) => !a.ok).map((a) => a.d2));
  const yes = Math.max(COMMAND_REACH_CHUNKS ** 2, ...known.filter((a) => a.ok && a.d2 < no).map((a) => a.d2));
  const by = new Map<number, Vec3>();
  for (const p of farCorners(boxes, self)) {
    const d2 = chunkD2(p, self);
    if (d2 > yes && d2 < no && !by.has(d2)) by.set(d2, p);
  }
  return [...by.entries()].sort((a, b) => a[0] - b[0]).slice(0, most).map(([, p]) => p);
}

/**
 * Track B36: where a walk to within the server's reach of `box` goes (the walk takes the cheapest of them): beside the
 * whole build `whole` first (no wall it puts up shuts the bot in), the nearest to `from` first, then beside the box; at
 * most 12. Columns (x, z).
 */
export function nearStands(box: Box, whole: Box, from: { x: number; z: number }): { x: number; z: number }[] {
  const dist = (s: { x: number; z: number }): number => (s.x + 0.5 - from.x) ** 2 + (s.z + 0.5 - from.z) ** 2;
  const outside = standsFor(whole, () => true).filter((s) => boxInReach(box, { x: s.x + 0.5, z: s.z + 0.5 }));
  return [...outside.sort((a, c) => dist(a) - dist(c)), ...standsFor(box, inCommandReach).sort((a, c) => dist(a) - dist(c))].slice(0, 12);
}

/**
 * Track RF18 (F2): a walk to a part goes to the places beside it (nearStands) from which the most of the parts sent after
 * it are within the server's reach, among those nearly as near as the nearest (AHEAD_SLACK times its straight line and
 * AHEAD_BLOCKS more). RC18's castle: the places east and west of the site were 54 and 55 blocks from the bot; from the
 * east every later part was in reach, from the west three more walks were needed. The job's walk took the east (its
 * navigator's choice), the preview's plan of the same walk the west, and so it priced four walks (290 blocks) against
 * the job's one (33 blocks). Both now take this goal: the job's walk and the preview's plan of it.
 */
export const AHEAD_SLACK = 1.25;
export const AHEAD_BLOCKS = 8;

/**
 * Track RF18 (F2): the goal of a walk to `box` from `from` (columns, as nearStands): of the places nearStands gives, those
 * within AHEAD_SLACK of the nearest that have the most of `later` (the boxes the job sends after this one) within
 * `reach` chunks; every place when `later` says nothing.
 */
export function walkGoals(box: Box, whole: Box, from: { x: number; z: number }, later: readonly Box[] = [], reach = COMMAND_REACH_CHUNKS): { x: number; z: number }[] {
  const stands = nearStands(box, whole, from);
  if (stands.length < 2 || later.length === 0) return stands;
  const seen = new Set<string>();
  const boxes = later.filter((b) => {
    const k = `${b.min.x},${b.min.z},${b.max.x},${b.max.z}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const dist = (q: { x: number; z: number }): number => Math.hypot(q.x + 0.5 - from.x, q.z + 0.5 - from.z);
  const nearest = Math.min(...stands.map(dist));
  const near = stands.filter((q) => dist(q) <= nearest * AHEAD_SLACK + AHEAD_BLOCKS);
  const score = (q: { x: number; z: number }): number => boxes.filter((b) => boxInReach(b, { x: q.x + 0.5, z: q.z + 0.5 }, reach)).length;
  const scores = near.map(score);
  const best = Math.max(...scores);
  return near.filter((_, i) => scores[i] === best);
}

/**
 * Track RF14 (W2): the bot's pace on a walk to a part, blocks a second along its way: the Realm's walks to the parts of
 * a 4 390-command castle went 82.9 blocks in 380 ticks, 62.8 in 287 and 54.9 in 257 (4.27 to 4.38 a second; RC15).
 */
export const WALK_BLOCKS_PER_S = 4.3;

/** Track RF15 (F1): a point of the ground's plan (x, z; a column's middle is its cell + 0.5). */
export interface XZ {
  x: number;
  z: number;
}

/**
 * Track RF15 (F1): the ring a walk round a build keeps to: the footprint of `whole` one block out on each side (a
 * column's cells span x .. x + 1), so the places beside the build (2 out, nearStands) lie outside it.
 */
export function buildRing(whole: Box): { x0: number; z0: number; x1: number; z1: number } {
  return { x0: whole.min.x - 1, z0: whole.min.z - 1, x1: whole.max.x + 2, z1: whole.max.z + 2 };
}

const insideRing = (r: ReturnType<typeof buildRing>, p: XZ): boolean => p.x > r.x0 && p.x < r.x1 && p.z > r.z0 && p.z < r.z1;

/** Does the straight line from `a` to `b` pass through the inside of the ring (along its edge or a corner is outside)? */
function crossesRing(r: ReturnType<typeof buildRing>, a: XZ, b: XZ): boolean {
  // the part of the line within the ring's box (Liang-Barsky), then whether its middle is inside
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  for (const [p, q] of [
    [-dx, a.x - r.x0],
    [dx, r.x1 - a.x],
    [-dz, a.z - r.z0],
    [dz, r.z1 - a.z],
  ] as const) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 > t1) return false;
  }
  if (t1 - t0 < 1e-9) return false;
  const tm = (t0 + t1) / 2;
  return insideRing(r, { x: a.x + tm * dx, z: a.z + tm * dz });
}

/**
 * Track RF15 (F1): how far a walk from `a` to `b` goes round the build `whole` (its ring, buildRing): the straight line
 * when it passes the ring by (or either end is inside the ring, the bot on the site), else the shorter way round its
 * corners. Blocks along the ground's plan.
 */
export function detourBlocks(whole: Box, a: XZ, b: XZ): number {
  const r = buildRing(whole);
  const straight = Math.hypot(b.x - a.x, b.z - a.z);
  if (insideRing(r, a) || insideRing(r, b) || !crossesRing(r, a, b)) return straight;
  // the shortest way over the ring's corners (6 points: a, b, the 4 corners; a line along an edge is allowed)
  const pts: XZ[] = [a, b, { x: r.x0, z: r.z0 }, { x: r.x1, z: r.z0 }, { x: r.x1, z: r.z1 }, { x: r.x0, z: r.z1 }];
  const dist = pts.map((_, i) => (i === 0 ? 0 : Infinity));
  const done = new Set<number>();
  for (;;) {
    let u = -1;
    for (let i = 0; i < pts.length; i++) if (!done.has(i) && (u < 0 || dist[i]! < dist[u]!)) u = i;
    if (u < 0 || dist[u] === Infinity) break;
    if (u === 1) return dist[1]!;
    done.add(u);
    for (let v = 0; v < pts.length; v++) {
      if (done.has(v) || crossesRing(r, pts[u]!, pts[v]!)) continue;
      const d = dist[u]! + Math.hypot(pts[v]!.x - pts[u]!.x, pts[v]!.z - pts[u]!.z);
      if (d < dist[v]!) dist[v] = d;
    }
  }
  return straight;
}

/**
 * Track RF15 (F1): a walk round a build whose ground nobody planned (walkBlocks without the navigator's way) is its way
 * round the build's ring times this: the ground's own detours (hills, water). RC15's castle on hills by water: the walks
 * to its parts went 1.46 to 1.66 times their way round the ring (62.8 blocks for 43, 54.9 for 33, 82.9 for 51); the
 * flight's unconfirmed walks take the same (skills/fly/landprice.ts UNKNOWN_DETOUR).
 */
export const UNPLANNED_DETOUR = 1.5;

/** Track RF15 (F1): a point a walk of walkBlocks starts or ends at: a column's middle, with its feet when known. */
export type WalkAt = XZ & { y?: number };

/**
 * Track RF15 (F1): one walk of walkBlocks: from `at` to the places `stands` (nearStands, as walkNear walks to them;
 * `inside`, whether the walk starts on the ring, buildRing, of what is built), the place it ends at and its blocks;
 * undefined when it cannot say (then the way round what is built is taken). Track RF17 (F2): `built`, the boxes the job
 * has sent before this walk (their walls are up when it walks); undefined: the whole build (RF15's rule).
 */
export type WalkLeg = (at: WalkAt, stands: readonly XZ[], inside: boolean, built?: readonly Box[]) => Promise<{ to: WalkAt; blocks: number } | undefined> | { to: WalkAt; blocks: number } | undefined;

/** Track RF15 (F1): the navigator's plan of one walk of the preview's walkBlocks: at most this many nodes ... */
export const WALK_PROBE_NODES = 40_000;
/** ... and this long (ms, in slices: the bot keeps its ticks) ... */
export const WALK_PROBE_MS = 1000;
/** ... and all of a preview's plans together this long; the walks after it go round the build's ring (detourBlocks). */
export const WALK_PROBES_MS = 4000;
/** Track RF15 (F1): the price (ticks) of a step onto the build's ring in a walk that starts off it: its walls come up as it goes. */
export const RING_STEP_TICKS = 40;

/**
 * Track RF15 (F1): a walk of walkBlocks planned by the navigator over the known world (skills/home/reach.ts probePath, the
 * walk's own rules: no digging, breaking, placing or long fall) to any of the places, the ring (buildRing) of each box
 * built before it (`built`; undefined: `whole`) priced away from a walk that does not start on it; undefined when it
 * cannot plan it (no feet known, no node there, no way found within the budget or in the loaded world, the preview's
 * time for plans spent). Track RF17 (F2): only what the job has built when it walks is priced: the whole build's ring sent
 * RC17's preview round a castle on hills by water (77 s of walking) while the job, with one part built, walked across
 * the site once (60.8 blocks, 13.2 s).
 */
export function probeLeg(nav: ProbeNav, whole: Box, now: () => number = () => performance.now()): WalkLeg {
  let spent = 0;
  return async (at, stands, _inside, built) => {
    if (at.y === undefined || spent >= WALK_PROBES_MS) return undefined;
    const t0 = now();
    // (the rings the walk does not start on: a walk from the site goes off it as it lies)
    const rings = (built ?? [whole]).map(buildRing).filter((r) => !insideRing(r, at));
    const onRing = (x: number, z: number): boolean => rings.some((r) => x + 0.5 > r.x0 && x + 0.5 < r.x1 && z + 0.5 > r.z0 && z + 0.5 < r.z1);
    const goal: NavGoal = { type: 'any', goals: stands.map((s) => ({ type: 'xz' as const, x: Math.floor(s.x), z: Math.floor(s.z) })) };
    const r = await probePath(nav, goal, { x: at.x, y: at.y, z: at.z }, { nodes: WALK_PROBE_NODES, ms: Math.min(WALK_PROBE_MS, WALK_PROBES_MS - spent), noLongFalls: true, ...(rings.length ? { cellCost: (x: number, _y: number, z: number) => (onRing(x, z) ? RING_STEP_TICKS : 0) } : {}) });
    spent += now() - t0;
    if (r?.status !== 'found' || r.path.length === 0) return undefined;
    const end = r.path[r.path.length - 1]!;
    return { to: { x: end.x + 0.5, y: end.feet, z: end.z + 0.5 }, blocks: pathBlocks(r.path) };
  };
}

/**
 * Track RF14 (W2), Track RF15 (F1): about how far the bot walks to send a build's parts from `from`: the boxes in the
 * order the job comes to them (a part's later passes too); a box out of the reach every server has from where the bot
 * then stands is walked to, to the places walkNear walks to (nearStands), along `leg` when it says the way (the
 * navigator's plan over the known world), else round what is built: the shortest way round its ring (detourBlocks) to
 * the nearest of them by it, a place inside the ring only from inside it or when none is outside (walkNear's walks go
 * round what the build has put up), times UNPLANNED_DETOUR. RC15: the castle's preview said 30 s of walking by the
 * straight lines, the bot walked 79 s. Track RF17 (F2): each walk as the job walks it, with the walls of the boxes sent
 * before it up and no other (`built`): RC17's preview went round the whole castle's ring, 77 s, and the job, with one
 * part built, walked across the site once in 13.2 s, every other part then in the server's reach. `legs`, when given,
 * gets a word for each walk (`to x z: N blocks`). Track RF18 (F2): each walk to the job's own goal (walkGoals: the
 * places from which the most of the boxes after it are in `reach`; `ahead` false: the nearest of nearStands, as walkNear
 * with no later parts known). Blocks.
 */
export async function walkBlocks(boxes: readonly Box[], whole: Box, from: WalkAt, leg?: WalkLeg, reach = COMMAND_REACH_CHUNKS, legs?: string[], ahead = true): Promise<number> {
  let at: WalkAt = { ...from };
  let total = 0;
  const built: Box[] = [];
  for (const [i, box] of boxes.entries()) {
    // (Track RF16, F8: within the server's own reach, `reach` (serverReach): walkNear asks it and walks none)
    if (boxInReach(box, at, reach)) {
      built.push(box);
      continue;
    }
    const mid = (c: { x: number; z: number }): XZ => ({ x: c.x + 0.5, z: c.z + 0.5 });
    const all = nearStands(box, whole, at).map(mid);
    // (Track RF18, F2: the job's own goal: the places from which the most of the parts after it are in reach)
    // (`ahead` false: a walk to the nearest of them, as walkNear walks with no parts after it known)
    const stands = (ahead ? walkGoals(box, whole, at, boxes.slice(i + 1), reach) : nearStands(box, whole, at)).map(mid);
    if (!stands.length) {
      built.push(box);
      continue;
    }
    const up = built.length ? boundsOf(built) : undefined;
    const ring = up ? buildRing(up) : undefined;
    const inside = !!ring && insideRing(ring, at);
    // (as the job: the whole of nearStands when no way to those is found)
    const walked = (await leg?.(at, stands, inside, [...built])) ?? (stands.length < all.length ? await leg?.(at, all, inside, [...built]) : undefined);
    built.push(box);
    if (walked) {
      total += walked.blocks;
      legs?.push(`to ${Math.floor(walked.to.x)} ${Math.floor(walked.to.z)}: ${walked.blocks.toFixed(1)} blocks`);
      at = walked.to;
      continue;
    }
    const outside = ring ? stands.filter((s) => !insideRing(ring, s)) : stands;
    const usable = inside || outside.length === 0 ? stands : outside;
    let best: XZ | undefined;
    let bestD = Infinity;
    for (const s of usable) {
      const dd = up ? detourBlocks(up, at, s) : Math.hypot(s.x - at.x, s.z - at.z);
      if (dd < bestD) {
        bestD = dd;
        best = s;
      }
    }
    if (!best) continue;
    total += bestD * UNPLANNED_DETOUR;
    legs?.push(`to ${Math.floor(best.x)} ${Math.floor(best.z)}: ${(bestD * UNPLANNED_DETOUR).toFixed(1)} blocks (not planned)`);
    at = best;
  }
  return total;
}

/** Why a box the world model lacks a cell of (`u`) is refused: far, walk near it; near, the chunk is still to come. */
export function notLoadedWords(u: Vec3, self: Vec3 | undefined): string {
  if (self && inCommandReach(u, self)) return `I do not have that part of the world from the server yet (${at(u)}): wait a moment, then ask again`;
  return `the box is not loaded (${at(u)}): !goto near it first, then ask again`;
}

/** The question for a corner: one /testforblock, which changes nothing. */
export function reachCommand(p: Vec3): string {
  return `/testforblock ${at(p)} air`;
}

/** The server's answer to reachCommand: it takes commands there (true), it does not (false), or it did not say (undefined). */
export function reachOf(r: Answer): boolean | undefined {
  const id = r.messageId ?? '';
  if (r.ok || /testforblock\.failed/i.test(id)) return true;
  if (/outofworld|notloaded|unloaded/i.test(id)) return false;
  return undefined;
}

/**
 * The refusal of a box the server takes no commands at (corner `p`), with what to do: move the bot to the middle of the
 * box when the whole box is within COMMAND_REACH_CHUNKS of it there, else split the box (and move the bot, when it is
 * not at the middle already).
 */
export function outOfReachWords(cmd: string, boxes: readonly Box[], p: Vec3, self: Vec3): string {
  const lo = { x: Math.min(...boxes.map((b) => b.min.x)), z: Math.min(...boxes.map((b) => b.min.z)) };
  const hi = { x: Math.max(...boxes.map((b) => b.max.x)), z: Math.max(...boxes.map((b) => b.max.z)) };
  const mid = { x: Math.floor((lo.x + hi.x) / 2), y: Math.floor(self.y), z: Math.floor((lo.z + hi.z) / 2) };
  const fits = [lo.x, hi.x].every((x) => [lo.z, hi.z].every((z) => inCommandReach({ x, z }, mid)));
  const atMid = chunkOf(mid.x) === chunkOf(self.x) && chunkOf(mid.z) === chunkOf(self.z);
  const away = Math.round(Math.hypot(p.x + 0.5 - self.x, p.z + 0.5 - self.z));
  const go = `move me to the box's middle (!goto ${at(mid)})`;
  const split = `split the box (each part within ${COMMAND_REACH_CHUNKS * 16} blocks of me)`;
  const what = fits && !atMid ? go : atMid ? split : `${go} and split the box`;
  return `${cmd}: cannot run it: ${p.x} ${p.z} is out of the server's reach from me (${away} blocks): ${what}, then ask again; nothing was changed`;
}

/**
 * May plan `p` run, and what should the owner know first. Refused: a box outside the world or over
 * OPERATOR_MAX_BLOCKS, not loaded, with a player in or on a changed box (the bot too), or over a running build's site;
 * a fill with nothing to change. Warned: containers and blocks someone built among the cells it replaces, a site the
 * builder keeps. `tally`: false for the checks without the count (a quick recheck).
 */
export function checkPlan(p: OpPlan, f: Facts, tally = true): Checked {
  const no = (why: string): Checked => ({ refusal: `${p.command}: cannot run it: ${why}`, warnings: [] });
  const all = [...p.changes, ...p.reads];
  for (const b of all) {
    if (b.min.y < WORLD_MIN_Y) return no(`the box reaches below the world (y ${WORLD_MIN_Y} is the lowest)`);
    if (b.max.y > WORLD_MAX_Y) return no(`the box reaches above the world (y ${WORLD_MAX_Y} is the highest)`);
  }
  // (Track B36: an instant build has its own limit, INSTANT_MAX, and reads its cells part by part; one in parts takes the
  // bot off each part before it is sent)
  const walks = undoInParts(p);
  const parts = p.build ? p.build.parts.length : walks ? 2 : 0;
  if (!p.build && !walks && p.blocks > OPERATOR_MAX_BLOCKS) return no(`${p.blocks} blocks is more than one go takes (${OPERATOR_MAX_BLOCKS}): do it in smaller boxes`);
  if (!p.build && !walks)
    for (const b of all) {
      const u = unloadedIn(b, f.blockAt);
      if (u) return no(notLoadedWords(u, f.self));
    }
  // (Track B37: an instant build and the undo of one in parts wait, command by command, for a player in their way)
  const waits = !!p.build || walks;
  let stands: string | undefined;
  for (const b of p.changes) {
    const pl = f.players.find((q) => playerOver(b, [q.feet]));
    if (pl && !waits) return no(`${pl.name} is in or on the box (at ${at(floorV(pl.feet))}): ask them to step off, then ask again`);
    if (pl) stands ??= `${pl.name} stands in it (at ${at(floorV(pl.feet))}): the blocks where they stand wait until they step out`;
    if (f.self && parts <= 1 && playerOver(b, [f.self])) return no(`I am in or on the box (at ${at(floorV(f.self))}): move me off it first (!goto), then ask again`);
  }
  if (p.clone && boxesOverlap(p.clone.box, cloneDest(p.clone))) return no('the copy would overlap its own box: put the corner farther away');
  const warnings: string[] = stands ? [stands] : [];
  for (const s of f.sites) {
    if (!p.changes.some((b) => boxesOverlap(b, s.box))) continue;
    if (s.running) return no(`the box overlaps the build running at ${at(s.box.min)} to ${at(s.box.max)} (${s.label}): !build stop first, or pick another box`);
    warnings.push(`it overlaps the site of the build ${s.label} (${s.state}) at ${at(s.box.min)} to ${at(s.box.max)}`);
  }
  if (!tally) return { warnings };
  const t = tallyPlan(p, f.blockAt);
  if (t.unloaded && walks) return { warnings };
  if (t.unloaded) return no(notLoadedWords(t.unloaded, f.self));
  if (p.kind !== 'load' && p.kind !== 'undo' && !p.build?.unplanned && changedCells(t) === 0) return { refusal: `${p.command}: nothing to change (${t.same ? `${t.same} already as asked` : 'no block there matches'}${t.kept ? `, ${t.kept} left as they are` : ''})`, warnings: [], tally: t };
  const replaced = new Map<string, number>();
  for (const g of t.into.values()) for (const [k, v] of g) replaced.set(k, (replaced.get(k) ?? 0) + v);
  const items = new Map([...replaced].filter(([k]) => holdsItems(k)));
  // an undo replaces what the change put there: only what holds items is worth a word
  const built = new Map([...replaced].filter(([k]) => p.kind !== 'undo' && !holdsItems(k) && isBuiltBlock(k)));
  const careful: string[] = [];
  if (items.size) careful.push(`${kindsWords(items, 3)} (what ${sumOf(items) === 1 ? 'it holds' : 'they hold'} goes too; !undo puts it back)`);
  if (built.size) careful.push(`${sumOf(built)} block${sumOf(built) === 1 ? '' : 's'} someone built (${kindsWords(built, 3)})`);
  if (careful.length) warnings.unshift(`it replaces ${careful.join(' and ')}`);
  return { warnings, tally: t };
}

const floorV = (p: Vec3): Vec3 => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) });

// ---- the lines ------------------------------------------------------------------------------------------------------

const plural = (n: number, w: string): string => `${n} ${w}${n === 1 ? '' : 's'}`;

/** `40 s`, `3 min`, `1 h 20 min`. */
export function secondsWords(s: number): string {
  if (s < 90) return `${Math.max(1, Math.round(s))} s`;
  const m = Math.round(s / 60);
  return m < 90 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

/**
 * Track B33: about how long `n` commands take through the runner (skills/test/command.ts): one at a time, each its gap
 * and its answer (about `each` s: 0.15 s measured on BDS), and at most `perMinute` within any minute (a minute's worth
 * goes at once, the next waits for room).
 */
export function commandSeconds(n: number, perMinute: number, each = 0.2): number {
  const full = Math.floor(Math.max(0, n - 1) / Math.max(1, perMinute));
  return full * 60 + (n - full * perMinute) * each;
}

/**
 * Track B33: an instant build's preview line: what is built where, its cells and commands, what it replaces by kind,
 * what is there already and what it leaves (a block someone built in its cells).
 */
export function buildSummary(b: InstantInfo, box: Box, t: Tally | undefined): string {
  const copies = b.copies ? ` (${b.copies} of them ${b.copies === 1 ? 'a copy' : 'copies'} of what it built before)` : '';
  const replaced = t?.into.get(BUILD);
  // (Track B36: a build in parts says how many; the parts not loaded yet are guessed from the others)
  const guess = b.unplanned ? `; about ${b.estimate} more for ${plural(b.unplanned, 'part')} I plan when I get there` : '';
  const inParts = b.parts.length > 1 ? `, in ${plural(b.parts.length, 'part')} of whole columns` : '';
  const parts = [`${plural(b.cells, 'block')} to set in ${plural(b.commands, 'command')}${copies}${guess}${inParts}, in ${boxWords(box)}`];
  if (replaced?.size) parts.push(`it replaces ${kindsWords(replaced)}`);
  if (b.same) parts.push(`${b.same} already as planned`);
  if (b.left.length) parts.push(`${plural(b.left.length, 'cell')} holding a block someone built left as ${b.left.length === 1 ? 'it is' : 'they are'}`);
  return `build: ${b.what} instantly: ${parts.join('; ')}`;
}

/**
 * Track B36: how long `n` commands take at `perMinute`, and at the most `buildInstantRate` takes when that is faster:
 * `about 41 min at 60 a minute (!set buildInstantRate 240: about 10 min)`.
 */
export function rateWords(n: number, perMinute: number, most = INSTANT_RATE_MAX, extraS = 0): string {
  const t = commandSeconds(n, perMinute) + extraS;
  const faster = perMinute < most ? commandSeconds(n, most) + extraS : t;
  return `about ${secondsWords(t)} at ${perMinute} a minute${faster < t - 30 ? ` (!set buildInstantRate ${most}: about ${secondsWords(faster)})` : ''}`;
}

/** The most commands a minute `buildInstantRate` takes (config/settings.ts). */
export const INSTANT_RATE_MAX = 240;

/**
 * Track CB1 (decision 0157 addendum "commands in flight"): an instant build's window with `buildInstantInFlight` over 1:
 * none in practice, the count in flight sets the pace (32 in flight at an answer a tick pair is about 21 000 a minute).
 */
export const IN_FLIGHT_PER_MINUTE = 100_000;
/** Track CB1: a command's answer one at a time with no gap: 91 ms on BDS (the bot's tick out, the server's tick back). */
export const ANSWER_S = 0.091;
/** Track CB1: the least time a command takes however many are in flight (BDS, 128 in flight: the castle's 5 821 in 3.6 s). */
export const IN_FLIGHT_FLOOR_S = 0.0006;

/**
 * Track RF13 (W4): an instant build reads back what it set after this wait (the server's last changes reach the bot's
 * world model; commands-operator.ts READ_BACK_MS): the preview's time counts it (once: the end's, a walk's more).
 */
export const READ_BACK_S = 1.5;

/** Track CB1: about how long `n` commands take with `k` in flight: an answer's time shared by `k`, never under the floor. */
export function inFlightSeconds(n: number, k: number): number {
  return n * Math.max(IN_FLIGHT_FLOOR_S, ANSWER_S / Math.max(1, k));
}

/** How many commands a plan sends, in words: `1 command` / `4 parts, 8 commands with the undo saves`. */
export function commandWords(p: OpPlan): string {
  const n = p.steps.length + p.saves.length;
  if (p.kind === 'undo') return `${p.steps.length} command${p.steps.length === 1 ? '' : 's'}`;
  if (p.build) {
    const cmds = p.steps.length + p.build.estimate;
    // (Track CB1: the saves go one at a time between the parts, the commands `inFlight` at a time)
    const k = p.build.inFlight ?? 1;
    // (Track RF13: and the read-back's wait; Track RF14, W2: and the walks to the parts)
    const extra = READ_BACK_S + (p.build.walkS ?? 0);
    const walk = (p.build.walkS ?? 0) >= 1 ? `, ${secondsWords(p.build.walkS!)} of it walking` : '';
    const time = `${k > 1 ? `about ${secondsWords(inFlightSeconds(cmds, k) + p.saves.length * ANSWER_S + extra)} with ${k} in flight` : rateWords(cmds + p.saves.length, p.build.perMinute, INSTANT_RATE_MAX, extra)}${walk}`;
    return `${plural(cmds, 'command')}${p.build.estimate ? ' or so' : ''} after ${plural(p.saves.length, 'save')} for !undo, ${time}`;
  }
  if (p.light) return `${plural(p.steps.length, 'command')} after ${plural(p.saves.length, 'save')} for !undo, ${rateWords(p.steps.length + p.saves.length, p.light.perMinute ?? 60, INSTANT_RATE_MAX, 0)}`;
  if (p.steps.length === 1 && p.saves.length <= 1) return 'one command, after saving what is there for !undo';
  return `${p.steps.length} part${p.steps.length === 1 ? '' : 's'} of at most ${COMMAND_BLOCKS} blocks, ${n} commands with the saves for !undo`;
}

/** The preview: what changes (one line), the warnings (one line or none), and what runs it. */
export function previewLines(p: OpPlan, c: Checked, ago?: string): { summary: string; careful: string | undefined; hint: string; note?: string } {
  const cmd = p.command;
  const t = c.tally;
  let summary: string;
  if (p.fill) summary = `${cmd}: ${boxWords(p.fill.box)}: ${t ? changeWords(t) : '?'}${t?.same ? `; ${t.same} already ${p.fill.block}` : ''}${t?.kept ? `; ${t.kept} left as they are` : ''}`;
  else if (p.clone) summary = `clone: ${boxWords(p.clone.box)} onto ${at(cloneDest(p.clone).min)} to ${at(cloneDest(p.clone).max)}${p.clone.move ? ' (moved: the box becomes air)' : ''}: ${t ? changeWords(t) : '?'}${t?.same ? `; ${t.same} the same already` : ''}${t?.kept ? `; ${t.kept} left as they are (masked)` : ''}`;
  else if (p.build) summary = buildSummary(p.build, p.build.box, t);
  else if (p.light) summary = `light: ${torchWords(p.light.torches)} by /setblock in ${p.light.area}, lighting ${p.light.dark} dark spawn spot${p.light.dark === 1 ? '' : 's'}${t?.kept ? `; ${t.kept} taken since, left as they are` : ''}`;
  else if (p.load) summary = `structure: load ${p.load.name} at ${boxWords(p.changes[0]!)}${p.load.rotate ? `, rotated ${p.load.rotate}` : ''}${p.load.mirror !== 'none' ? `, mirrored ${p.load.mirror}` : ''}: ${t ? changeWords(t, p.load.name) : '?'}`;
  else if (p.undo?.torches) summary = `undo: takes away the ${torchWords(p.undo.torches.length)} ${p.undo.label} set${ago ? ` ${ago}` : ''}${t ? ` (${t.into.get('?')?.get('torch') ?? 0} still there)` : ''}`;
  else summary = `undo: puts back what ${p.undo?.label ?? 'the last command'} changed${ago ? ` ${ago}` : ''}: ${p.changes.map((b) => `${at(b.min)} to ${at(b.max)}`).slice(0, 2).join(', ')}${p.changes.length > 2 ? ` and ${p.changes.length - 2} more parts` : ''} (${p.blocks} blocks${t ? `, now ${kindsWords(t.into.get('?') ?? new Map(), 3)}` : ''})`;
  const careful = c.warnings.length ? `${cmd}: careful: ${c.warnings.join('; ')}` : undefined;
  const hint = `${cmd}: !${cmd} yes runs it (${commandWords(p)}); !${cmd} no drops it`;
  // (Track BD2: what the build chose for the place, a line of its own: a map art's square and level)
  const note = p.build?.note ? { note: `${cmd}: ${p.build.note}` } : {};
  if (p.build?.refused.length) {
    const why = [...new Set(p.build.refused.map((r) => r.reason))].slice(0, 2).join('; ');
    const extra = `${plural(p.build.refused.length, 'block')} of it no command sets (${why})`;
    return { summary, careful: careful ? `${careful}; ${extra}` : `${cmd}: careful: ${extra}`, hint, ...note };
  }
  return { summary, careful, hint, ...note };
}

// ---- the server's answer --------------------------------------------------------------------------------------------

export interface Answer {
  ok: boolean;
  successCount: number;
  messageId?: string;
  params: readonly string[];
  error?: string;
  /** Track RF6 (skills/test/command.ts): it ran and changed nothing (`commands.fill.success [0]`). */
  none?: true;
}

/** A refused or unanswered command in words a player reads, with the server's own words in brackets. */
export function serverWords(r: Answer): string {
  if (r.error) return r.error === 'timeout' ? 'the server did not answer in time' : r.error === 'not_spawned' ? 'I am not in the game' : r.error === 'rate_limited' ? 'too many commands this minute' : r.error.replace(/_/g, ' ');
  const id = r.messageId ?? 'no message';
  const words = r.params.length ? `${id} [${r.params.join(', ').slice(0, 80)}]` : id;
  let plain = '';
  if (/permission|not\s*op/i.test(id)) plain = "I am not op'd: op me, then ask again";
  else if (/cheat|disabled/i.test(id)) plain = 'cheats are off on this world';
  else if (/toomany/i.test(id)) plain = 'too many blocks for one command';
  else if (/outofworld|notloaded|unloaded|loaded/i.test(id)) plain = "out of the server's reach from me: move me to the box's middle, or split the box";
  else if (/overlap/i.test(id)) plain = 'the copy overlaps its own box';
  else if (/notfound|doesnotexist|unknown/i.test(id)) plain = 'the server does not know it';
  return plain ? `${plain} (${words})` : words;
}

/** The blocks a /fill or /clone answer says it changed (its first number), else its success count. */
export function changedOf(r: Answer): number {
  const n = r.params.map(Number).find((v) => Number.isFinite(v));
  return n ?? r.successCount;
}

// ---- the book: the undo entries and the structures saved by name ----------------------------------------------------

export interface UndoPart {
  name: string;
  min: Vec3;
  max: Vec3;
  /** Track B36: an instant build's part (its order in the job, a resumed job's after it): undone last first. */
  g?: number;
}

export interface UndoEntry {
  n: number;
  /** The plan's label (`fill 12 x 4 x 9 at ... with oak_planks`). */
  label: string;
  /** Date.now() of the save. */
  at: number;
  parts: UndoPart[];
  /** Track RF26: an instant `!light`'s torches (no structure: `parts` empty), each taken away by torchUndoCommand. */
  torches?: Vec3[];
}

export interface StructureEntry {
  name: string;
  size: Vec3;
  /** Where it was saved from. */
  from: Box;
  at: number;
}

export interface BookData {
  v: 1;
  next: number;
  undo: UndoEntry[];
  structures: StructureEntry[];
  /** Track B36: the instant build that did not finish (`!build resume` goes on with it). */
  instant?: InstantResume;
}

/** Track B36: an instant build not finished: its words, what it is, its undo entry, when it started. */
export interface InstantResume {
  args: string[];
  what: string;
  /** Its undo entry (its saves so far); undefined: nothing saved yet. */
  n?: number;
  at: number;
  /**
   * Track B38: the boxes its commands changed so far (`[x1, y1, z1, x2, y2, z2]`, instant.ts Touched): a plan of it again
   * takes them as the build's own, not the ground.
   */
  touched?: number[][];
  /** Track RF13: how far it got when it stopped (`57 of 131 commands done (43%), 1 of 3 parts done`), for `!build status`. */
  stop?: string;
}

/** The book's file: BEDROCKBOT_OPERATOR_DIR/<server>.json, else <config dir>/operator/<server>.json, else none (memory). */
export function operatorFile(values: Readonly<Record<string, unknown>> | undefined, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (!values) return undefined;
  const loc = waypointsLocation(values, env);
  const name = `${loc.server.replace(/[^\w.-]/g, '_')}.json`;
  if (env.BEDROCKBOT_OPERATOR_DIR) return join(env.BEDROCKBOT_OPERATOR_DIR, name);
  return loc.file ? join(dirname(dirname(loc.file)), 'operator', name) : undefined;
}

const isVec = (v: unknown): v is Vec3 => typeof v === 'object' && v !== null && ['x', 'y', 'z'].every((k) => Number.isInteger((v as Record<string, unknown>)[k]));

/**
 * What the bot saved: the undo entries (newest last, at most UNDO_KEEP) and the structures `!structure save` made. Kept
 * in a file (atomically: a temporary file, then a rename) so a restart still knows what `!undo` puts back.
 */
export class OperatorBook {
  private data: BookData = { v: 1, next: 1, undo: [], structures: [] };
  private readonly file: string | undefined;
  private readonly warn: (m: string) => void;

  constructor(file: string | undefined, warn: (m: string) => void = () => undefined) {
    this.file = file;
    this.warn = warn;
    this.load();
  }

  private load(): void {
    if (!this.file || !existsSync(this.file)) return;
    try {
      const d = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<BookData>;
      if (d?.v !== 1) throw new Error('not an operator book (v 1)');
      const undo = (Array.isArray(d.undo) ? d.undo : []).filter((e) => Number.isInteger(e?.n) && Array.isArray(e.parts) && e.parts.every((p) => typeof p?.name === 'string' && isVec(p.min) && isVec(p.max)) && (e.torches === undefined || (Array.isArray(e.torches) && e.torches.every(isVec))));
      const structures = (Array.isArray(d.structures) ? d.structures : []).filter((s) => typeof s?.name === 'string' && isVec(s.size) && isVec(s.from?.min) && isVec(s.from?.max));
      const next = Math.max(Number.isInteger(d.next) ? d.next! : 1, ...undo.map((e) => e.n + 1));
      const i = d.instant;
      const instantOk = i && Array.isArray(i.args) && i.args.every((a) => typeof a === 'string') && typeof i.what === 'string' && typeof i.at === 'number' && (i.n === undefined || Number.isInteger(i.n));
      // (Track B38: a touched list not of boxes is dropped, the build kept)
      const touchedOk = (t: unknown): boolean => Array.isArray(t) && t.every((b) => Array.isArray(b) && b.length === 6 && b.every((v) => Number.isInteger(v)));
      const instant = instantOk
        ? {
            args: i.args,
            what: i.what,
            at: i.at,
            ...(i.n !== undefined ? { n: i.n } : {}),
            ...(i.touched !== undefined && touchedOk(i.touched) ? { touched: i.touched } : {}),
            ...(typeof i.stop === 'string' ? { stop: i.stop } : {}),
          }
        : undefined;
      this.data = { v: 1, next, undo, structures, ...(instant ? { instant } : {}) };
    } catch (e) {
      this.warn(`operator: ${this.file} could not be read (${e instanceof Error ? e.message : String(e)}): starting an empty book`);
    }
  }

  private save(): void {
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(this.data)}\n`);
      renameSync(tmp, this.file);
    } catch (e) {
      this.warn(`operator: the book was not saved to ${this.file}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  get path(): string | undefined {
    return this.file;
  }

  /** The number of the next undo entry (taken: never given twice). */
  takeNumber(): number {
    const n = this.data.next++;
    this.save();
    return n;
  }

  /**
   * Add an undo entry; the entries it pushes out are returned for their structures to go: the oldest of its own kind
   * (structure saves, or a torch list: Track RF26) past the newest UNDO_KEEP of that kind. Another kind is never pushed out.
   */
  addUndo(e: UndoEntry): UndoEntry[] {
    this.data.undo.push(e);
    const kind = (x: UndoEntry): boolean => !!x.torches;
    const same = this.data.undo.filter((x) => kind(x) === kind(e));
    const out = same.length > UNDO_KEEP ? same.slice(0, same.length - UNDO_KEEP) : [];
    if (out.length) this.data.undo = this.data.undo.filter((x) => !out.includes(x));
    this.save();
    return out;
  }

  dropUndo(n: number): void {
    const before = this.data.undo.length;
    this.data.undo = this.data.undo.filter((e) => e.n !== n);
    // (Track B36: an undone build is not resumed)
    if (this.data.instant?.n === n) delete this.data.instant;
    if (this.data.undo.length !== before) this.save();
  }

  /** Track B36: more saves of entry `n` (an instant build's next part); false when the entry is gone. */
  extendUndo(n: number, parts: readonly UndoPart[]): boolean {
    const e = this.data.undo.find((x) => x.n === n);
    if (!e) return false;
    e.parts.push(...parts);
    this.save();
    return true;
  }

  /** Track B36: drop the saves `names` from entry `n`; false when no other save is left in it (the entry stays). */
  dropUndoParts(n: number, names: readonly string[]): boolean {
    const e = this.data.undo.find((x) => x.n === n);
    if (!e) return false;
    const keep = e.parts.filter((p) => !names.includes(p.name));
    if (!keep.length) return false;
    e.parts = keep;
    this.save();
    return true;
  }

  /** Track B36: the instant build `!build resume` goes on with, if any. */
  instantResume(): InstantResume | undefined {
    return this.data.instant;
  }

  /** Track B36: keep (or with undefined, forget) the instant build not finished. */
  setInstantResume(r: InstantResume | undefined): void {
    if (r) this.data.instant = r;
    else if (!this.data.instant) return;
    else delete this.data.instant;
    this.save();
  }

  lastUndo(): UndoEntry | undefined {
    return this.data.undo.at(-1);
  }

  undoEntry(n: number): UndoEntry | undefined {
    return this.data.undo.find((e) => e.n === n);
  }

  undos(): readonly UndoEntry[] {
    return this.data.undo;
  }

  structure(name: string): StructureEntry | undefined {
    return this.data.structures.find((s) => s.name === name);
  }

  structures(): readonly StructureEntry[] {
    return this.data.structures;
  }

  putStructure(s: StructureEntry): void {
    this.data.structures = [...this.data.structures.filter((x) => x.name !== s.name), s];
    this.save();
  }

  dropStructure(name: string): void {
    this.data.structures = this.data.structures.filter((s) => s.name !== name);
    this.save();
  }
}

/** `3 min ago`, `2 h ago`, `just now`. */
export function agoWords(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 10) return 'just now';
  if (s < 90) return `${s} s ago`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}
