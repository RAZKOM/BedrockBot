// Track RF30 (docs/food.md "The pen gate", docs/dev/food.md "Pens"): into and out of a pen whose gate an animal of the
// pen will not leave. On the Realm (check 30) a chicken sat against the inside of the gate by itself; the walk out
// waited 5 s, stepped aside, waited again and opened the gate all the same on its third try, and the body pushed the
// chicken out through the gateway on each of 3 exits. From outside the same chicken kept every pen job out.
//
//   the lure   (`lure`) the animals at the gate follow a food of theirs the bot carries (wheat, seeds, carrots ...):
//              the bot holds it at a place `LURE_FROM_GATE` or more from the gate on its own side of the fence (a cell
//              a short probe reaches with no gate on its way), waits up to LURE_TICKS for the gate to be clear, then
//              puts the food away (the animals stop following it) and the walk through the gate tries again (the
//              gate rule as for any walk: it opens only when clear).
//   the step   (`stepSpots`, `stepOver`) over the fence where no animal is near: a throwaway block (STEP_BLOCKS) put
//              in the cell by the fence on the bot's side (the pillar: the body jumps and places it under its feet),
//              one jump over the 1.5 high fence from its top (the body may land on the fence's top and walk off it),
//              and the block dug again from the far side at once. The gate never opens. While the block stands an
//              animal by it could climb onto it, so the spot is one with no animal of the pen within STEP_CLEAR.
//
// The caller (pen.ts leavePen, enterPen) picks the order and the last resort (a forced open only with a real need).
import { silentLogger, type Logger } from '../../log.ts';
import type { BlockInfo, EntityInfo, ItemStack, Vec3 } from '../../world/types.ts';
import { bareType, entityFeet } from '../combat/hostiles.ts';
import { EYE_HEIGHT, lookAngles } from '../dig/look.ts';
import type { Goal } from '../nav/goals.ts';
import { REPLACEABLE } from '../place/place.ts';
import { THROWAWAY_BLOCKS } from '../survival/keeper.ts';
import { classify, type TerrainClass } from '../terrain/classify.ts';
import type { GotoOptions, SkillResult } from '../types.ts';
import { BREED_FOOD } from './breed.ts';
import { crowdedGate, GATE_CLEAR, penAnimal, withinFence } from './gate.ts';
import { closePenGates, GATE_CROWDED, inPenOrRim, insidePen, penExit, penGates, type Pen, type PenWorld } from './pen.ts';

/**
 * Blocks the step over a fence puts down and digs again: quick to dig by hand (dirt and the like, under a second), or
 * with a pickaxe carried the stone kinds too. Measured on BDS: a block standing inside by the fence with 10 animals
 * crowded round it for 30 s let 9 and 7 of them out over the fence (they jump onto it and over), so it stands only while
 * the bot is on it and the moment the dig takes after the jump.
 */
export const STEP_SOFT: readonly string[] = ['dirt', 'coarse_dirt', 'rooted_dirt', 'gravel', 'sand', 'red_sand', 'clay', 'mud', 'soul_sand', 'soul_soil', 'netherrack'];
export const STEP_STONE: readonly string[] = [...THROWAWAY_BLOCKS.filter((b) => !STEP_SOFT.includes(b)), 'stone', 'andesite', 'diorite', 'granite', 'tuff', 'deepslate', 'blackstone'];
export const STEP_BLOCKS: readonly string[] = [...STEP_SOFT, ...STEP_STONE];
/** No animal of the pen within this of the block's cell (blocks, horizontal): none can climb onto it while it stands. */
export const STEP_CLEAR = 2;
/** Ticks the step waits for a place by the fence to come clear of animals (a crowded pen), looking every 10. */
export const STEP_WAIT_TICKS = 200;
/** The step's spot is at least this far from a gate along the fence (the animals at the gate are not by it). */
export const STEP_FROM_GATE = 2;
/** Ticks the jump over the fence may take (the pillar's landing to the feet on the far floor). */
export const HOP_TICKS = 40;
/** The lure is held this far from the gate at least (blocks, horizontal). */
export const LURE_FROM_GATE = 4;
/** Ticks the lure waits for the gate to be clear. */
export const LURE_TICKS = 100;

const bare = (n: string): string => (n.startsWith('minecraft:') ? n.slice(10) : n);
const centreOf = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
const cellText = (p: Vec3): string => `${p.x} ${p.y} ${p.z}`;

/**
 * The block the step puts down: a STEP_SOFT block carried (slots 0..35), or with a pickaxe carried a STEP_STONE one too
 * (soft first, then the most carried); undefined: none (a stone block dug by hand stands for seconds: not used).
 */
export function stepBlock(slots: readonly (ItemStack | null | undefined)[]): string | undefined {
  const n = new Map<string, number>();
  let pick = false;
  for (let i = 0; i < Math.min(36, slots.length); i++) {
    const s = slots[i];
    if (!s || s.count <= 0) continue;
    const b = bare(s.name);
    if (b.endsWith('_pickaxe')) pick = true;
    if (STEP_BLOCKS.includes(b)) n.set(b, (n.get(b) ?? 0) + s.count);
  }
  const ok = [...n].filter(([b]) => STEP_SOFT.includes(b) || pick);
  return ok.sort((a, b) => Number(STEP_SOFT.includes(b[0])) - Number(STEP_SOFT.includes(a[0])) || b[1] - a[1])[0]?.[0];
}

/** The pen's animals within GATE_CLEAR of the gate at `gate` (the ones the gate rule waits for), by kind. */
export function gateCrowd(entities: Iterable<EntityInfo>, pen: Pen, gate: Vec3): { kinds: string[]; n: number } {
  const kinds: string[] = [];
  let n = 0;
  for (const e of entities) {
    if (!penAnimal(e)) continue;
    const f = entityFeet(e);
    if (!withinFence(pen, f) || Math.abs(f.y - gate.y) > 1.5) continue;
    if (Math.hypot(f.x - (gate.x + 0.5), f.z - (gate.z + 0.5)) > GATE_CLEAR) continue;
    n++;
    const k = bareType(e.type);
    if (!kinds.includes(k)) kinds.push(k);
  }
  return { kinds, n };
}

/** A food the bot carries (slots 0..35) that every kind in `kinds` follows; undefined: none. */
export function lureFood(slots: readonly (ItemStack | null | undefined)[], kinds: readonly string[]): string | undefined {
  if (kinds.length === 0) return undefined;
  const carried = new Set<string>();
  for (let i = 0; i < Math.min(36, slots.length); i++) {
    const s = slots[i];
    if (s && s.count > 0) carried.add(bare(s.name));
  }
  const want = (BREED_FOOD[kinds[0]!] ?? []).filter((f) => kinds.every((k) => (BREED_FOOD[k] ?? []).includes(f)));
  return want.find((f) => carried.has(f));
}

/** A place on the pen's ground (`cell` at the pen's feet level): feet and head clear, a floor under it. */
function standable(world: PenWorld, cell: Vec3): boolean {
  const at = (dy: number): TerrainClass | undefined => {
    const b = world.blockAt({ x: cell.x, y: cell.y + dy, z: cell.z });
    return b ? classify(b) : undefined;
  };
  const floor = at(-1);
  const feet = at(0);
  const head = at(1);
  return !!floor?.floor && !!feet && feet.boxes.length === 0 && !feet.liquid && !!head && head.boxes.length === 0;
}

/**
 * The places by the gate's side of the fence (inside the pen for `side` 'in', outside it for 'out') a lure is held at
 * or the bot steps aside to: standable, at least `from` from every gate, nearest the bot first (an inside place: an
 * interior cell; an outside one: a cell next to the fence's line).
 */
export function sideCells(world: PenWorld, pen: Pen, side: 'in' | 'out', me: Vec3, from: number): Vec3[] {
  const gates = penGates(world, pen).map((g) => g.p);
  const out: { p: Vec3; d: number }[] = [];
  const add = (x: number, z: number): void => {
    const p = { x, y: pen.y, z };
    if (gates.some((g) => Math.hypot(g.x - x, g.z - z) < from)) return;
    if (!standable(world, p)) return;
    out.push({ p, d: Math.hypot(x + 0.5 - me.x, z + 0.5 - me.z) });
  };
  if (side === 'in') {
    for (let x = pen.min.x; x <= pen.max.x; x++) for (let z = pen.min.z; z <= pen.max.z; z++) add(x, z);
  } else {
    for (let x = pen.min.x - 2; x <= pen.max.x + 2; x++) {
      add(x, pen.min.z - 2);
      add(x, pen.max.z + 2);
    }
    for (let z = pen.min.z - 1; z <= pen.max.z + 1; z++) {
      add(pen.min.x - 2, z);
      add(pen.max.x + 2, z);
    }
  }
  return out.sort((a, b) => a.d - b.d).map((c) => c.p);
}

/** A place to step over the fence: the fence cell, the cell by it inside the pen and the one outside it. */
export interface StepSpot {
  fence: Vec3;
  inside: Vec3;
  outside: Vec3;
}

/**
 * The places the bot may step over the pen's fence (`dir` 'out': from inside; 'in': from outside), best first: a fence
 * (1.5 high, not a gate, a post or a wall cell with something on it) with air over it and the cell on each side clear
 * to the head and on a floor, at least STEP_FROM_GATE from every gate, and no animal of the pen within STEP_CLEAR of the
 * cell the block goes into (nor within 1.2 of the landing cell); nearest `me` first.
 */
export function stepSpots(world: PenWorld, pen: Pen, animals: readonly Vec3[], me: Vec3, dir: 'out' | 'in'): StepSpot[] {
  const gates = penGates(world, pen).map((g) => g.p);
  const cls = (p: Vec3, dy = 0): TerrainClass | undefined => {
    const b: BlockInfo | undefined = world.blockAt({ x: p.x, y: p.y + dy, z: p.z });
    return b ? classify(b) : undefined;
  };
  const clear = (p: Vec3, dy: number): boolean => {
    const c = cls(p, dy);
    return !!c && c.boxes.length === 0 && !c.liquid;
  };
  const out: { s: StepSpot; d: number }[] = [];
  const consider = (x: number, z: number, nx: number, nz: number): void => {
    const fence = { x, y: pen.y, z };
    if (gates.some((g) => Math.hypot(g.x - x, g.z - z) < STEP_FROM_GATE)) return;
    const f = cls(fence);
    if (!f || f.openable === 'gate' || f.top <= 1 || f.top > 1.5 + 1e-6) return;
    if (!clear(fence, 1) || !clear(fence, 2)) return;
    const inside = { x: x + nx, y: pen.y, z: z + nz };
    const outside = { x: x - nx, y: pen.y, z: z - nz };
    if (!insidePen(pen, centreOf(inside))) return;
    for (const c of [inside, outside]) {
      if (!cls(c, -1)?.floor || !clear(c, 1) || !clear(c, 2)) return;
      const feet = cls(c);
      if (!feet || feet.boxes.length > 0 || feet.liquid || !REPLACEABLE.has(bare(feet.name))) return;
    }
    const block = dir === 'out' ? inside : outside;
    const land = dir === 'out' ? outside : inside;
    const near = (p: Vec3, r: number): boolean => animals.some((a) => Math.hypot(a.x - (p.x + 0.5), a.z - (p.z + 0.5)) < r && Math.abs(a.y - p.y) < 2);
    if (near(block, STEP_CLEAR) || near(land, 1.2)) return;
    out.push({ s: { fence, inside, outside }, d: Math.hypot(block.x + 0.5 - me.x, block.z + 0.5 - me.z) });
  };
  for (let x = pen.min.x; x <= pen.max.x; x++) {
    consider(x, pen.min.z - 1, 0, 1);
    consider(x, pen.max.z + 1, 0, -1);
  }
  for (let z = pen.min.z; z <= pen.max.z; z++) {
    consider(pen.min.x - 1, z, 1, 0);
    consider(pen.max.x + 1, z, -1, 0);
  }
  return out.sort((a, b) => a.d - b.d).map((c) => c.s);
}

/** What the step over the fence drives. */
export interface StepDeps {
  world: PenWorld;
  mover: { goto(goal: Goal, opts?: GotoOptions): Promise<SkillResult> };
  /** Put a block into `p` (the place skill: `p` the feet cell is the pillar). */
  place(p: Vec3, opts: { item: string }): Promise<{ ok: boolean; reason?: string | undefined }>;
  /** Dig the block at `p`. */
  dig(p: Vec3): Promise<{ ok: boolean; reason?: string | undefined }>;
  loop: {
    readonly state: { readonly pos: Vec3; readonly onGround: boolean };
    setCommand(c: { yaw?: number; pitch?: number; forward?: number; strafe?: number; jump?: boolean; sprint?: boolean; sneak?: boolean }): void;
    release(): void;
    waitTicks(n: number): Promise<void>;
  };
  inventory: { readonly slots: readonly (ItemStack | null)[] };
  log?: Logger;
  /** One line to the owner (a block the step could not dig again). */
  tell?(line: string): void;
}

export interface StepResult {
  ok: boolean;
  /** why not: `no_block`, `walk`, `place`, `hop`, `interrupted`. */
  reason?: string;
  /** the block is still standing (it could not be dug again). */
  left?: boolean;
  ticks: number;
}

/**
 * Over the fence at `s` (`dir` 'out': from inside the pen to outside): the walk to the cell by the fence on this side,
 * the pillar (a STEP_BLOCKS block under the feet), the jump over the fence, the block dug again from the far side.
 */
export async function stepOver(d: StepDeps, s: StepSpot, dir: 'out' | 'in', cancelled: () => boolean): Promise<StepResult> {
  const log = d.log ?? silentLogger;
  const start = dir === 'out' ? s.inside : s.outside;
  const land = dir === 'out' ? s.outside : s.inside;
  const item = stepBlock(d.inventory.slots);
  let ticks = 0;
  if (!item) return { ok: false, reason: 'no_block', ticks };
  const w = await d.mover.goto({ type: 'block', p: start }, { timeoutTicks: 300 });
  if (cancelled()) return { ok: false, reason: 'interrupted', ticks };
  const me0 = d.loop.state.pos;
  if (!w.ok || Math.floor(me0.x) !== start.x || Math.floor(me0.z) !== start.z) {
    log.info(`pen: no step over the fence at ${cellText(s.fence)}: the walk to ${cellText(start)} ended ${w.ok ? 'beside it' : w.reason}`);
    return { ok: false, reason: 'walk', ticks };
  }
  const placed = await d.place(start, { item });
  if (cancelled() && !placed.ok) return { ok: false, reason: 'interrupted', ticks };
  const standing = (): boolean => {
    const b = d.world.blockAt(start);
    return !!b && !REPLACEABLE.has(bare(b.name));
  };
  if (!placed.ok || !standing()) {
    log.info(`pen: no step over the fence at ${cellText(s.fence)}: the ${item} was not placed (${placed.reason ?? 'no block'})`);
    if (standing()) return { ok: false, reason: 'place', left: !(await digBack(d, start, item, log)), ticks };
    return { ok: false, reason: 'place', ticks };
  }
  // the jump over the fence: towards the landing cell, sprinting, the jump held until the body is past the fence
  const k: 'x' | 'z' = s.inside.x !== s.outside.x ? 'x' : 'z';
  const way = Math.sign(land[k] - start[k]);
  const mid = s.fence[k] + 0.5;
  const target = { x: land.x + 0.5, y: land.y + EYE_HEIGHT, z: land.z + 0.5 };
  let past = false;
  for (; ticks < HOP_TICKS && !cancelled(); ticks++) {
    const p = d.loop.state.pos;
    const beyond = (p[k] - mid) * way;
    if (beyond >= 0.6) past = true;
    if (past && d.loop.state.onGround && p.y < land.y + 0.2) break;
    const look = lookAngles({ x: p.x, y: p.y + EYE_HEIGHT, z: p.z }, target);
    d.loop.setCommand({ yaw: look.yaw, pitch: 0, forward: Math.abs(p[k] - (land[k] + 0.5)) < 0.25 && past ? 0 : 1, strafe: 0, jump: !past, sprint: !past, sneak: false });
    await d.loop.waitTicks(1);
  }
  d.loop.release();
  const at = d.loop.state.pos;
  const over = past && (at[k] - mid) * way >= 0.45 && at.y < land.y + 0.6;
  if (!over) {
    log.info(`pen: the jump over the fence at ${cellText(s.fence)} did not clear it in ${ticks} ticks (at ${at.x.toFixed(2)} ${at.y.toFixed(2)} ${at.z.toFixed(2)})`);
    // back on this side (off the block), and the block dug again
    const back = { x: start.x + (start.x - s.fence.x), y: start.y, z: start.z + (start.z - s.fence.z) };
    await d.mover.goto({ type: 'block', p: back }, { timeoutTicks: 200 });
    return { ok: false, reason: cancelled() ? 'interrupted' : 'hop', left: !(await digBack(d, start, item, log)), ticks };
  }
  const dug = await digBack(d, start, item, log);
  if (!dug) d.tell?.(`pen: the ${item} I stood on to step over the fence at ${cellText(s.fence)} is still there: dig it at ${cellText(start)}`);
  log.info(`pen: stepped over the fence at ${cellText(s.fence)} (${dir === 'out' ? 'out of' : 'into'} the pen) in ${ticks} ticks of the jump; the ${item} ${dug ? 'dug again' : 'left standing'}`);
  return { ok: true, ticks, ...(dug ? {} : { left: true }) };
}

/** The step's block at `p` dug again (twice at most); true when it is gone. */
async function digBack(d: StepDeps, p: Vec3, item: string, log: Logger): Promise<boolean> {
  for (let i = 0; i < 2; i++) {
    const b = d.world.blockAt(p);
    if (!b || REPLACEABLE.has(bare(b.name))) return true;
    const r = await d.dig(p);
    if (r.ok) return true;
    log.info(`pen: the ${item} at ${cellText(p)} was not dug again (${r.reason ?? 'failed'})`);
  }
  const b = d.world.blockAt(p);
  return !b || REPLACEABLE.has(bare(b.name));
}

// ---- out of a pen, and into one ---------------------------------------------------------------------------------------

/** What leavePen and enterPen drive. Without the RF30 parts (entities, step, hold, ...) only the gate is tried. */
export interface PenCrossDeps {
  world: PenWorld;
  mover: { goto(goal: Goal, opts?: GotoOptions): Promise<SkillResult>; useBlock?(p: Vec3, opts?: { want?: 'open' | 'closed' | 'toggle' }): Promise<SkillResult> };
  position(): Vec3;
  /** The mobs in view (the animals at the gate and by the fence). */
  entities?(): Iterable<EntityInfo>;
  /** The step over the fence: the place and dig skills, the input loop, the inventory. */
  step?: Pick<StepDeps, 'place' | 'dig' | 'loop' | 'inventory'>;
  /** A food in the hand (the lure); false when it could not be. */
  hold?(item: string): Promise<boolean>;
  /** The lure's food out of the hand. */
  stow?(): void;
  /** A short bounded probe: the walk from `from` to `goal` has a way (Track RF30: the step aside's cell, the lure's place). */
  probe?(goal: Goal, from: Vec3): Promise<boolean>;
  /** A real need to be out now (hunger with no food, low health), in words; undefined: none. The only forced open. */
  need?(): string | undefined;
  tell?(line: string): void;
  log?: Logger;
}

/** The walk to the step aside's cell or the lure's place: bounded (the RC30 walk into a shelter burned 12 s a try). */
const ASIDE_WAY = 16;
const ASIDE_TICKS = 120;
/** Places probed for the step aside or the lure at most. */
const PROBES = 6;
/** Ticks the walk out waits, standing where it is, for an animal at the gate to move off before the other ways. */
export const AT_START_TICKS = 40;

/** The crowd at the gate in words (`a chicken 0.3 from it`), as the gate rule says it. */
function crowdWords(d: PenCrossDeps, pen: Pen, gate: Vec3): string {
  let best: { k: string; d: number } | undefined;
  for (const e of d.entities?.() ?? []) {
    if (!penAnimal(e)) continue;
    const f = entityFeet(e);
    if (!withinFence(pen, f)) continue;
    const dd = Math.hypot(f.x - (gate.x + 0.5), f.z - (gate.z + 0.5));
    if (dd <= GATE_CLEAR && (!best || dd < best.d)) best = { k: bareType(e.type), d: dd };
  }
  return best ? `${/^[aeiou]/.test(best.k) ? 'an' : 'a'} ${best.k} ${best.d.toFixed(1)} from it` : 'an animal at it';
}

const gateOf = (pen: Pen, world: PenWorld, from: Vec3): Vec3 | undefined =>
  [...penGates(world, pen)].map((g) => g.p).sort((a, b) => Math.hypot(a.x + 0.5 - from.x, a.z + 0.5 - from.z) - Math.hypot(b.x + 0.5 - from.x, b.z + 0.5 - from.z))[0];

/** The first of `cells` (at most PROBES) the probe reaches from the bot (without a probe: the first). */
async function reachable(d: PenCrossDeps, cells: readonly Vec3[]): Promise<Vec3 | undefined> {
  if (!d.probe) return cells[0];
  for (const c of cells.slice(0, PROBES)) if (await d.probe({ type: 'block', p: c }, d.position())) return c;
  return undefined;
}

/** The pen's animals (feet) in view. */
function penAnimalsAt(d: PenCrossDeps, pen: Pen): Vec3[] {
  const out: Vec3[] = [];
  for (const e of d.entities?.() ?? []) if (penAnimal(e) && withinFence(pen, entityFeet(e))) out.push(entityFeet(e));
  return out;
}

/** The lure: the crowd's food held at a place LURE_FROM_GATE or more from the gate (on `side`), until the gate is clear. */
async function lure(d: PenCrossDeps, pen: Pen, gate: Vec3, side: 'in' | 'out', cancelled: () => boolean): Promise<{ ok: boolean; why: string }> {
  const log = d.log ?? silentLogger;
  if (!d.entities || !d.hold || !d.step) return { ok: false, why: 'no lure' };
  const crowd = gateCrowd(d.entities(), pen, gate);
  if (crowd.n === 0) return { ok: true, why: 'clear' };
  const food = lureFood(d.step.inventory.slots, crowd.kinds);
  if (!food) {
    // one food all of them follow (sheep and cows: wheat); none for chickens with sheep or cows
    const common = (BREED_FOOD[crowd.kinds[0]!] ?? []).filter((f) => crowd.kinds.every((k) => (BREED_FOOD[k] ?? []).includes(f)));
    return { ok: false, why: common.length ? `no ${common[0]!} to lure ${crowd.kinds.join(' and ')}` : `no one food lures ${crowd.kinds.join(' and ')}` };
  }
  const far = sideCells(d.world, pen, side, d.position(), LURE_FROM_GATE).sort((a, b) => Math.hypot(b.x - gate.x, b.z - gate.z) - Math.hypot(a.x - gate.x, a.z - gate.z));
  const at = await reachable(d, far);
  if (!at || cancelled()) return { ok: false, why: 'no place to hold the lure at' };
  if (!(await d.hold(food))) return { ok: false, why: `the ${food} could not be held` };
  const t0 = Date.now();
  await d.mover.goto({ type: 'block', p: at }, { timeoutTicks: ASIDE_TICKS, maxWay: ASIDE_WAY });
  let waited = 0;
  let clear = gateCrowd(d.entities(), pen, gate).n === 0;
  while (!clear && waited < LURE_TICKS && !cancelled()) {
    await d.step.loop.waitTicks(5);
    waited += 5;
    clear = gateCrowd(d.entities(), pen, gate).n === 0;
  }
  d.stow?.();
  log.info(`pen: the lure (${food}) at ${cellText(at)}: the gate at ${cellText(gate)} ${clear ? `clear after ${((Date.now() - t0) / 1000).toFixed(1)} s` : `still crowded after ${waited} ticks`}`);
  return clear ? { ok: true, why: `the lure (${food})` } : { ok: false, why: `the ${crowd.kinds.join(' and ')} did not follow the ${food}` };
}

/** The step over the fence (`dir`), at the best of the first two spots. */
async function step(d: PenCrossDeps, pen: Pen, dir: 'out' | 'in', cancelled: () => boolean): Promise<{ ok: boolean; why: string }> {
  if (!d.step) return { ok: false, why: 'no step' };
  const item = stepBlock(d.step.inventory.slots);
  if (!item) return { ok: false, why: 'no dirt (or stone and a pickaxe) to step over the fence on' };
  let spots = stepSpots(d.world, pen, penAnimalsAt(d, pen), d.position(), dir);
  // a crowded pen: the animals move about; a place comes clear within a few seconds as a rule
  for (let t = 0; spots.length === 0 && t < STEP_WAIT_TICKS && !cancelled(); t += 10) {
    await d.step.loop.waitTicks(10);
    spots = stepSpots(d.world, pen, penAnimalsAt(d, pen), d.position(), dir);
  }
  if (spots.length === 0) return { ok: false, why: 'no place by the fence clear of animals to step over it' };
  const sd: StepDeps = { world: d.world, mover: d.mover, ...d.step, ...(d.log ? { log: d.log } : {}), ...(d.tell ? { tell: (l: string) => d.tell?.(l) } : {}) };
  let last = '';
  for (const s of spots.slice(0, 2)) {
    if (cancelled()) break;
    const r = await stepOver(sd, s, dir, cancelled);
    if (r.ok) return { ok: true, why: `over the fence at ${cellText(s.fence)}` };
    last = r.reason ?? 'failed';
    if (r.reason === 'no_block' || r.reason === 'interrupted') break;
  }
  return { ok: false, why: `the step over the fence failed (${last})` };
}

export interface LeaveResult {
  ok: boolean;
  walked: boolean;
  closed: number;
  reason?: string | undefined;
  /** How the bot got out past a crowded gate: `the lure (wheat_seeds)`, `over the fence at x y z`, `forced (...)`. */
  how?: string;
}

/**
 * Out of a pen the bot stands in (or in whose gate it stands): walk 3 blocks out through the nearest gate (closeDoors:
 * the gate rule), then close every open gate of the pen within reach. Track RF30: a gate an animal of the pen stays at
 * (the walk ends `gate_crowded`) is not forced open (RC30: the body pushed the chicken out through it on each of 3
 * exits): the bot steps aside to a place a short probe reaches and tries the gate once more, then lures the animals at
 * it away with their food, then steps over the fence; the gate opens all the same only with a real need (`need`:
 * hunger with no food, low health), said in one line. With none of these the bot stays in the pen and says why.
 */
export async function leavePen(d: PenCrossDeps, pen: Pen, cancelled: () => boolean): Promise<LeaveResult> {
  const log = d.log ?? silentLogger;
  const me = d.position();
  if (!inPenOrRim(pen, me) || cancelled()) return { ok: true, walked: false, closed: 0 };
  const gates = penGates(d.world, pen);
  const exit = penExit(pen, me, gates.map((g) => g.p));
  const walkOut = (o: GotoOptions = {}): Promise<SkillResult> => d.mover.goto({ type: 'near', p: exit, r: 1 }, { timeoutTicks: 400, closeDoors: true, ...o });
  // the gate the walk out takes: crowded already (an animal resting at it), the bot does not walk up to it and wait
  // pressed against the animal (BDS: a chicken pressed against the shut gate by the waiting body ended in the gate's
  // own cell, half outside, with the gate never opened)
  const near = insidePen(pen, me) ? gateOf(pen, d.world, exit) : undefined;
  const crowdNow = (): number => (near && d.entities ? gateCrowd(d.entities(), pen, near).n : 0);
  let r: SkillResult;
  if (crowdNow() > 0 && d.step) {
    for (let t = 0; t < AT_START_TICKS && crowdNow() > 0 && !cancelled(); t += 5) await d.step.loop.waitTicks(5);
    r = crowdNow() > 0 ? { ok: false, reason: GATE_CROWDED, note: `the gate at ${cellText(near!)} stayed crowded: ${crowdWords(d, pen, near!)}` } : await walkOut();
  } else r = await walkOut();
  let how: string | undefined;
  const tried: string[] = [];
  if (!r.ok && r.reason === GATE_CROWDED && !cancelled()) {
    const gate = crowdedGate(r) ?? gateOf(pen, d.world, exit);
    const who = r.note?.replace(/^.*stayed crowded: /, '') ?? 'an animal at it';
    // 1. the lure: the animals at the gate follow their food away from it
    if (gate) {
      const l = await lure(d, pen, gate, 'in', cancelled);
      if (l.ok && !cancelled()) {
        r = await walkOut();
        if (r.ok) how = l.why;
      } else tried.push(l.why);
    }
    // 2. the step over the fence where no animal is near
    if (!r.ok && r.reason === GATE_CROWDED && !cancelled()) {
      const s = await step(d, pen, 'out', cancelled);
      if (s.ok) {
        how = s.why;
        r = { ok: true };
      } else tried.push(s.why);
    }
    // 3. a step aside to a place the walk reaches (a short probe), away from the gate, and the gate once more
    if (!r.ok && r.reason === GATE_CROWDED && !cancelled()) {
      const aside = await reachable(d, sideCells(d.world, pen, 'in', d.position(), GATE_CLEAR + 1));
      if (aside) {
        await d.mover.goto({ type: 'block', p: aside }, { timeoutTicks: ASIDE_TICKS, maxWay: ASIDE_WAY });
        if (!cancelled()) {
          for (let t = 0; t < AT_START_TICKS && crowdNow() > 0 && !cancelled() && d.step; t += 5) await d.step.loop.waitTicks(5);
          if (crowdNow() === 0 || !d.step) {
            r = await walkOut();
            if (r.ok) how = 'a step aside';
          }
        }
      } else tried.push('no place to step aside to');
    }
    // 4. a forced open: only with a real need
    if (!r.ok && r.reason === GATE_CROWDED && !cancelled()) {
      const need = d.need?.();
      if (need) {
        const line = `pen: I opened the gate${gate ? ` at ${cellText(gate)}` : ''} with ${who} (${need})`;
        log.info(line);
        d.tell?.(line);
        r = await walkOut({ gateForce: true });
        if (r.ok) how = `forced (${need})`;
      } else {
        const p = d.position();
        const line = `pen: I stay in the pen at ${Math.floor(p.x)} ${Math.floor(p.y)} ${Math.floor(p.z)}: ${who} at its gate; ${tried.join('; ') || 'no other way out'}`;
        log.info(line);
        d.tell?.(line);
      }
    }
    if (how) log.info(`pen: out of the pen past the crowded gate by ${how}`);
  }
  if (cancelled()) return { ok: false, walked: r.ok, closed: 0, reason: 'interrupted' };
  const closed = await closePenGates(d, pen, cancelled);
  return { ok: r.ok, walked: true, closed, reason: r.ok ? undefined : r.reason, ...(how ? { how } : {}) };
}

/**
 * Track RF30: into a pen whose gate a walk found crowded from outside (`r`: that walk's `gate_crowded`): the lure from
 * outside (the animals at the gate follow their food along the fence), then the walk in through the gate; else the
 * step over the fence. true: the bot stands in the pen (or got through the gate); the caller walks on to its target.
 */
export async function enterPen(d: PenCrossDeps, pen: Pen, r: SkillResult, cancelled: () => boolean): Promise<{ ok: boolean; how?: string; why?: string }> {
  const log = d.log ?? silentLogger;
  if (insidePen(pen, d.position())) return { ok: true };
  const gate = crowdedGate(r) ?? gateOf(pen, d.world, d.position());
  const tried: string[] = [];
  if (gate && !cancelled()) {
    const l = await lure(d, pen, gate, 'out', cancelled);
    if (l.ok && !cancelled()) {
      const inner = { x: gate.x + (gate.z < pen.min.z ? 0 : gate.z > pen.max.z ? 0 : gate.x < pen.min.x ? 1 : -1), y: pen.y, z: gate.z + (gate.z < pen.min.z ? 1 : gate.z > pen.max.z ? -1 : 0) };
      const w = await d.mover.goto({ type: 'block', p: inner }, { timeoutTicks: 300, closeDoors: true });
      if (w.ok || insidePen(pen, d.position())) {
        log.info(`pen: into the pen past the crowded gate by ${l.why}`);
        return { ok: true, how: l.why };
      }
      tried.push(`the walk in ended ${w.ok ? 'short' : w.reason}`);
    } else tried.push(l.why);
  }
  if (cancelled()) return { ok: false, why: 'interrupted' };
  const s = await step(d, pen, 'in', cancelled);
  if (s.ok) return { ok: true, how: s.why };
  tried.push(s.why);
  log.info(`pen: not into the pen${gate ? ` (the gate at ${cellText(gate)} crowded)` : ''}: ${tried.join('; ')}`);
  return { ok: false, why: tried.join('; ') };
}

/**
 * Track RF30: a walk that ended `gate_crowded` (`r`) at a pen's gate, crossed: out of the pen the bot stands in
 * (`leavePen`), or into the pen behind the gate (`enterPen`). True: the walk may go on (PveController.penCross: a
 * `!goto`, the walk home).
 */
export async function crossAfter(d: PenCrossDeps, pens: { penAt(feet: Vec3): Pen | undefined }, r: SkillResult, cancelled: () => boolean): Promise<boolean> {
  const gate = crowdedGate(r);
  if (!gate) return false;
  const me = d.position();
  const around: Pen[] = [];
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
    const pen = pens.penAt({ x: gate.x + dx + 0.5, y: gate.y, z: gate.z + dz + 0.5 });
    if (pen && !around.some((q) => q.id === pen.id)) around.push(pen);
  }
  const mine = around.find((p) => inPenOrRim(p, me) && insidePen(p, me));
  if (mine) return (await leavePen(d, mine, cancelled)).ok;
  const other = around[0];
  if (!other) return false;
  return (await enterPen(d, other, r, cancelled)).ok;
}
