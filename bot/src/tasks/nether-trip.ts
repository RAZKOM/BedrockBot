// Track NQ1 (decision 0041 "Open points: a Nether trip for experience", points 1 and 3 to 7; docs/dev/nether.md "The
// quartz trip"): the rules of a trip to the Nether for quartz, pure (what the bot knows in, the decision out); the job is
// tasks/process/nether-trip.ts, its wiring chat/commands-nether-trip.ts.
//
//   ghastCheck     point 1: a ghast that aims at the bot, or a ghast's fireball near it: the stay ends, back through the
//                  portal (fire resistance is drunk at the first burn when one is carried: the job's tick)
//   arrivalCheck   point 3: back at once when the bot arrives burning, among fires, or at a portal with no standable
//                  cell to come back to (entryCells: the portal's walk steps in from the frame's side too, and from a
//                  floor with a low top; stepOffCells: the whole box off the portal's cells before stepping in again)
//   goldPlan       point 4: the golden piece worn for the stay (the one that costs the least armour); none: refused
//   Trail          point 5: where the bot stood, for the way back when the portal's walk finds none
//   stayCheck      point 6: the bounds: the time, health and food under 14, the first flight on foot, a fire escape,
//                  the radius round the portal, mended
//   strayElytra    point 7: an elytra carried that is not the piece being mended stays at home (a death there loses it)
//   lavaEdges      point 7: the cells over a lava sea beside an edge: the planner keeps a block off them as off lava
//   stayCosts      point 7: in the Nether no drop the walk cannot climb back (`maxDrop` 1, as in the End): every place
//                  the stay walks to has a way back up to the portal without digging or placing
//   netherOffer    the trip as a source of experience for the planner (tasks/xp-plan.ts), priced by time
import { plural } from '../chat/style.ts';
import type { Vec3 } from '../connection/types.ts';
import { bareType } from '../skills/combat/hostiles.ts';
import { armourScore, armourSlotOf, type ArmourSlot } from '../skills/survival/armour.ts';
import type { MendPiece } from '../skills/survival/mend.ts';
import { walkSeconds } from '../skills/items/upkeep.ts';
import { FIRE_BLOCKS } from '../skills/survival/fire.ts';
import type { ItemStack } from '../world/types.ts';
import type { XpOffer } from './xp-plan.ts';

/** Health and food under this end the stay (and keep a trip from starting): the bounds the stays were run with. */
export const NETHER_BELOW = 14;
/** The stay's default bound (minutes): the trip the stays were measured with stayed at most 3. */
export const NETHER_STAY_MIN = 3;
/** The longest stay a job may ask for (minutes). */
export const NETHER_STAY_MAX = 10;
/**
 * The ore is mined within this many blocks of the portal (the stays' miner took the nearest ore it saw and went out to
 * 50; on a generated Nether a median of about 220 quartz ores lay within 32 of a site and some within 16 at 6 of 10).
 */
export const NETHER_RADIUS = 24;
/** The body this much farther from the portal than NETHER_RADIUS ends the stay (a chase, a fall). */
export const NETHER_STRAY = 8;
/** A ghast's fireball this near the body ends the stay (blocks). */
export const FIREBALL_NEAR = 12;
/** A ghast aiming at the bot ends the stay when it is this near (a ghast shoots from up to about 64 blocks). */
export const GHAST_NEAR = 64;
/** Fire this near the arrival's feet (blocks): the bot arrived among fires. */
export const ARRIVAL_FIRE_R = 3;
/** The trail keeps a point each time the body is this far from the last one (blocks). */
export const TRAIL_STEP = 3;
/** The trail keeps this many points at most (the oldest go first: the way back needs the newest). */
export const TRAIL_MAX = 200;
/** Lava edges: the open air over a lava cell is looked at this high (blocks: a fall from higher kills anyway). */
export const EDGE_UP = 48;

/**
 * What a stay pays: the points picked up a minute (the stays with the live kit: 195 to 303 points in 5 minutes, 104 to
 * 189 in 160 s; a median of about 49 a minute with the miner going out to 50, so the radius is priced lower) and the share
 * of an ore's points that reaches the piece held at the break (decision 0110 point 7: 318 of 371). A crossing with its
 * waits (`!nether` 6.8 to 7.0 s, `!overworld` 6.3 to 8.8 s, then the chunks round the arrival): about 12 s.
 * `tripPoints`: the most one trip picks up, the quartz a walk reaches within NETHER_RADIUS of a portal (the built trip's
 * stays: 117 at the best of 40 portals, nothing at 21 of them, 22 a trip on average; the miner's stays went out to 50).
 */
export const XP_NETHER = Object.freeze({ pickedPpm: 40, share: 0.86, crossS: 12, tripPoints: 120 });

// ---- point 1: ghasts ---------------------------------------------------------------------------------------------

/** What the ghast rule reads of an entity. */
export interface TripEntity {
  runtimeId: bigint;
  type: string;
  pos: Vec3;
}

/**
 * Point 1: a ghast that aims at the bot (its `target_eid`, the mob tracker's targetsUs) within GHAST_NEAR, or a ghast's
 * fireball within FIREBALL_NEAR of the body: why the stay ends, else undefined. No dodge and no deflection: the way out is
 * the portal (the fire of a fireball on netherrack does not go out, and it passes armour).
 */
export function ghastCheck(me: Vec3, entities: Iterable<TripEntity>, targetsUs: (rid: bigint) => boolean): string | undefined {
  for (const e of entities) {
    const t = bareType(e.type);
    if (t !== 'ghast' && t !== 'fireball') continue;
    const d = Math.hypot(e.pos.x - me.x, e.pos.y - me.y, e.pos.z - me.z);
    if (t === 'fireball' && d <= FIREBALL_NEAR) return `a ghast's fireball ${plural(Math.round(d), 'block')} off`;
    if (t === 'ghast' && d <= GHAST_NEAR && targetsUs(e.runtimeId)) return `a ghast ${plural(Math.round(d), 'block')} off aims at me`;
  }
  return undefined;
}

// ---- point 3: the arrival -------------------------------------------------------------------------------------------

/** What the arrival check reads. */
export interface ArrivalState {
  /** The body burns (its `onfire` flag). */
  burning: boolean;
  /** Fire cells within ARRIVAL_FIRE_R of the feet. */
  fires: number;
  /** Cells a body can stand on to step into the arrival portal again (entryCells that stand). */
  exits: number;
}

/** Point 3: why the bot goes back through the portal at once, or undefined (the stay may start). */
export function arrivalCheck(a: ArrivalState): string | undefined {
  if (a.burning) return 'I arrived burning';
  if (a.fires > 0) return `I arrived among fires (${a.fires} within ${ARRIVAL_FIRE_R} blocks)`;
  if (a.exits === 0) return 'the portal I arrived in has no place to stand in front of it';
  return undefined;
}

/** A cell to step into a portal from: `stand` (the feet cell walked to) and `into` (the portal block stepped into). */
export interface PortalEntry {
  stand: Vec3;
  into: Vec3;
  /** `front`: in front of or behind a portal column; `step`: one up in front (a step down in); `frame`: in front of or behind the frame's side, stepping in on a slant. */
  kind: 'front' | 'step' | 'frame';
}

/** A floor a body steps up from into a portal without a jump: its top at most this far under the portal's floor. */
export const STEP_UP = 0.5;

/**
 * Point 3: every cell a body can step into the portal whose lowest block is `base` from, the plain cells in front first,
 * each kind nearest `base` first: in front of and behind each column of the portal (its whole width, not only the column found), one up in front
 * where the cell in front is a block (a step down into the portal), and in front of and behind the frame's sides (the
 * cells beside the outer columns: the body steps in on a slant along the frame). `stands` says which a body stands on
 * (the navigator's grid: its feet height, NaN for no; or true / false); undefined (not known yet) counts as standing when
 * `known` is false. A cell in front whose floor is a block with a low top (soul sand's 0.875, a slab's half) is
 * stood in one down, its feet within STEP_UP of the portal's floor (the stays: a portal on soul sand had none before).
 */
export function entryCells(blockAt: (p: Vec3) => { name: string; states?: Record<string, unknown> } | undefined, base: Vec3, stands: (p: Vec3) => boolean | number | undefined, known = false): PortalEntry[] {
  const alongX = blockAt(base)?.states?.portal_axis !== 'z'; // 'x' (or unknown): the portal spans x, faces z
  const step = (p: Vec3, a: number, f: number, dy = 0): Vec3 => (alongX ? { x: p.x + a, y: p.y + dy, z: p.z + f } : { x: p.x + f, y: p.y + dy, z: p.z + a });
  const isPortal = (p: Vec3): boolean => blockAt(p)?.name === 'portal';
  // the portal's columns at the base level, along its axis
  const cols: Vec3[] = [base];
  for (let a = 1; a < 24 && isPortal(step(base, -a, 0)); a++) cols.unshift(step(base, -a, 0));
  for (let a = 1; a < 24 && isPortal(step(base, a, 0)); a++) cols.push(step(base, a, 0));
  const out: PortalEntry[] = [];
  const ok = (p: Vec3): boolean => {
    const s = stands(p);
    return s === undefined ? !known : typeof s === 'number' ? !Number.isNaN(s) : s;
  };
  const no = (p: Vec3): boolean => {
    const s = stands(p);
    return typeof s === 'number' ? Number.isNaN(s) : s === false;
  };
  for (const f of [-1, 1]) {
    for (const c of cols) {
      const front = step(c, 0, f);
      const low = step(c, 0, f, -1);
      const lowFeet = stands(low);
      if (ok(front)) out.push({ stand: front, into: c, kind: 'front' });
      else if (no(front) && blockAt(front)?.name === 'air' && blockAt(low)?.name !== 'air' && typeof lowFeet === 'number' && lowFeet >= c.y - STEP_UP) out.push({ stand: low, into: c, kind: 'front' });
      else if (no(front) && blockAt(front)?.name !== 'air' && ok(step(c, 0, f, 1))) out.push({ stand: step(c, 0, f, 1), into: c, kind: 'step' });
    }
    // beside the frame's sides: the outer columns entered on a slant
    const first = cols[0]!;
    const last = cols[cols.length - 1]!;
    for (const [c, a] of [
      [first, -1],
      [last, 1],
    ] as const) {
      const p = step(c, a, f);
      if (ok(p)) out.push({ stand: p, into: c, kind: 'frame' });
    }
  }
  const rank = { front: 0, step: 1, frame: 2 } as const;
  return out.sort((x, y) => rank[x.kind] - rank[y.kind] || Math.hypot(x.stand.x - base.x, x.stand.z - base.z) - Math.hypot(y.stand.x - base.x, y.stand.z - base.z));
}

/** A cell to leave a portal for a moment: `stand` the feet cell, `into` the portal block beside it, `sneak` held there. */
export interface PortalStepOff {
  stand: Vec3;
  into: Vec3;
  sneak: boolean;
}

/**
 * Point 3: where a body in the portal whose lowest block is `base` steps off it to step in again. The server sends a body
 * on only after it entered the portal afresh: a body that arrived in it, or waited in it in vain, has to take its whole
 * box off the portal's cells first (the stays: a step to the edge of the portal's own cell, over its frame, was no
 * step off: two waits of 15 s in vain, twice). The entry cells first (`entryCells`), else a cell in front of or behind a
 * column whose floor is magma, stood on sneaking (sneaking keeps magma from hurting; `perch` gives the feet height there,
 * the stand rule takes magma for no floor). None: a body there cannot use the portal until a block is put in front of it.
 */
export function stepOffCells(
  blockAt: (p: Vec3) => { name: string; states?: Record<string, unknown> } | undefined,
  base: Vec3,
  stands: (p: Vec3) => boolean | number | undefined,
  perch: (p: Vec3) => number | undefined,
): PortalStepOff[] {
  // no fire in the feet or the head cell (the stays: a fire a ghast's fireball lit on the magma in front, stepped into: 8
  // of burning)
  const fireFree = (p: Vec3): boolean => !FIRE_BLOCKS.has(blockAt(p)?.name ?? '') && !FIRE_BLOCKS.has(blockAt({ x: p.x, y: p.y + 1, z: p.z })?.name ?? '');
  const out: PortalStepOff[] = entryCells(blockAt, base, stands, true)
    .filter((e) => fireFree(e.stand))
    .map((e) => ({ stand: e.stand, into: e.into, sneak: false }));
  if (out.length) return out;
  const alongX = blockAt(base)?.states?.portal_axis !== 'z';
  const cols: Vec3[] = [base];
  const along = (p: Vec3, a: number): Vec3 => (alongX ? { x: p.x + a, y: p.y, z: p.z } : { x: p.x, y: p.y, z: p.z + a });
  for (let a = 1; a < 24 && blockAt(along(base, -a))?.name === 'portal'; a++) cols.push(along(base, -a));
  for (let a = 1; a < 24 && blockAt(along(base, a))?.name === 'portal'; a++) cols.push(along(base, a));
  for (const c of cols) {
    for (const f of [-1, 1]) {
      const p = alongX ? { x: c.x, y: c.y, z: c.z + f } : { x: c.x + f, y: c.y, z: c.z };
      const feet = perch(p);
      if (feet === undefined || Number.isNaN(feet) || Math.abs(feet - c.y) > STEP_UP) continue;
      if (blockAt({ x: p.x, y: p.y - 1, z: p.z })?.name !== 'magma' || !fireFree(p)) continue;
      out.push({ stand: p, into: c, sneak: true });
    }
  }
  return out;
}

// ---- point 4: gold --------------------------------------------------------------------------------------------------

/** The golden piece for the stay: already worn, or the one to put on (inventory slot `from`), or undefined (none). */
export type GoldPlan = { worn: string } | { from: number; item: string; slot: ArmourSlot; replaces: string | null };

/**
 * Point 4: piglins leave a player who wears any golden armour piece alone (the stays: with a golden helmet none of 8
 * targeted the bot at two sites; without, 2 to 7 a stay did and their crossbows did 9 and 15.1). A golden piece worn:
 * nothing to do; else the carried golden piece that costs the least armour where it goes on (a golden helmet for a
 * netherite one costs 1 point, golden boots 2); none: the trip is refused.
 */
export function goldPlan(slots: readonly (ItemStack | null | undefined)[], worn: readonly (ItemStack | null | undefined)[]): GoldPlan | undefined {
  for (const w of worn) if (w && isGolden(w.name)) return { worn: w.name };
  let best: { from: number; item: string; slot: ArmourSlot; replaces: string | null; loss: number } | undefined;
  for (let i = 0; i < Math.min(36, slots.length); i++) {
    const it = slots[i];
    if (!it || it.count <= 0 || !isGolden(it.name)) continue;
    const slot = armourSlotOf(it.name);
    if (slot === undefined) continue;
    const cur = worn[slot] ?? null;
    const loss = armourScore(cur?.name) - armourScore(it.name);
    if (!best || loss < best.loss) best = { from: i, item: it.name, slot, replaces: cur?.name ?? null, loss };
  }
  if (!best) return undefined;
  const { loss: _loss, ...plan } = best;
  return plan;
}

/** A golden armour piece (helmet, chestplate, leggings, boots). */
export function isGolden(name: string): boolean {
  const n = bareType(name);
  return n.startsWith('golden_') && armourSlotOf(n) !== undefined;
}

// ---- point 5: the trail -----------------------------------------------------------------------------------------------

/** Point 5: the cells the body stood on in the Nether (a point every TRAIL_STEP blocks), newest last. */
export class Trail {
  readonly points: Vec3[] = [];

  /** The body at `p` (its feet): kept when TRAIL_STEP or more from the last point. */
  add(p: Vec3): void {
    const c = { x: Math.floor(p.x), y: Math.floor(p.y + 1e-6), z: Math.floor(p.z) };
    const last = this.points[this.points.length - 1];
    if (last && Math.hypot(c.x - last.x, c.y - last.y, c.z - last.z) < TRAIL_STEP) return;
    this.points.push(c);
    if (this.points.length > TRAIL_MAX) this.points.shift();
  }

  /**
   * The way back from `from`: the points newest first, starting at the newest one at least TRAIL_STEP / 2 from the body
   * (the points the body stands by are skipped), down to the first (the arrival).
   */
  back(from: Vec3): Vec3[] {
    const out: Vec3[] = [];
    for (let i = this.points.length - 1; i >= 0; i--) {
      const p = this.points[i]!;
      if (out.length === 0 && Math.hypot(p.x + 0.5 - from.x, p.y - from.y, p.z + 0.5 - from.z) < TRAIL_STEP / 2) continue;
      out.push(p);
    }
    return out;
  }
}

// ---- point 6: the bounds ----------------------------------------------------------------------------------------------

/** What the stay's bounds read. */
export interface StayState {
  /** ms in the stay, and its bound. */
  ms: number;
  maxMs: number;
  health: number;
  food: number;
  /** Flights on foot and fire escapes since the stay began. */
  flees: number;
  fireEscapes: number;
  /** Blocks from the body to the portal (3D). */
  fromPortal: number;
  /** Points the piece still wants (0: mended). */
  need: number;
}

/** Point 6: why the stay ends now, or undefined. */
export function stayCheck(s: StayState): string | undefined {
  if (s.need <= 0) return 'mended';
  if (s.health < NETHER_BELOW) return `health ${Math.floor(s.health)} under ${NETHER_BELOW}`;
  if (s.food < NETHER_BELOW) return `food ${Math.floor(s.food)} under ${NETHER_BELOW}`;
  if (s.flees > 0) return 'a flight on foot';
  if (s.fireEscapes > 0) return 'a fire escape';
  if (s.fromPortal > NETHER_RADIUS + NETHER_STRAY) return `${plural(Math.round(s.fromPortal), 'block')} from the portal`;
  if (s.ms >= s.maxMs) return `the ${Math.round(s.maxMs / 60_000)}-minute bound`;
  return undefined;
}

// ---- point 7: one job ---------------------------------------------------------------------------------------------------

/**
 * Point 7: the inventory slots of an elytra carried that is not the piece being mended (`piece`: its name and slot, or
 * undefined): a death in the Nether loses what is carried, so these stay at home for the trip.
 */
export function strayElytra(slots: readonly (ItemStack | null | undefined)[], piece: Pick<MendPiece, 'name' | 'where' | 'slot'> | undefined): number[] {
  const out: number[] = [];
  for (let i = 0; i < Math.min(36, slots.length); i++) {
    if (bareType(slots[i]?.name ?? '') !== 'elytra') continue;
    if (piece?.name === 'elytra' && piece.where !== 'worn' && piece.slot === i) continue;
    out.push(i);
  }
  return out;
}

/** What lavaEdges reads: a block's name and whether it has a collision box. */
export interface EdgeWorld {
  blockAt(p: Vec3): { name: string; solid: boolean } | undefined;
}

const LAVA = new Set(['lava', 'flowing_lava']);

/**
 * Point 7: no drop at an edge over a lava sea. The open air over each lava cell (`lava`: the surface cells the lava index
 * keeps), up to EDGE_UP above it, that is beside a cell a body stands in (air on a block with a collision box): those air
 * cells, given to the planner as lava (nav/avoidance.ts: 60 ticks a step beside them, 8 one further), so a walk keeps a
 * free block between the body and an edge over lava as it does beside a lava lake. `band`: only the cells in these heights
 * (the planner's levels round the body; the columns are still walked up from the lava).
 */
export function lavaEdges(world: EdgeWorld, lava: readonly Vec3[], band?: { lo: number; hi: number }): Vec3[] {
  const air = (x: number, y: number, z: number): boolean => {
    const b = world.blockAt({ x, y, z });
    return b !== undefined && !b.solid && !LAVA.has(b.name) && !b.name.includes('fire') && b.name !== 'portal';
  };
  const floor = (x: number, y: number, z: number): boolean => {
    const b = world.blockAt({ x, y, z });
    return b !== undefined && b.solid && !LAVA.has(b.name);
  };
  // a number per cell, relative to the first lava cell (the lava index keeps lava within 20 blocks of the body)
  const ox = lava[0]?.x ?? 0;
  const oz = lava[0]?.z ?? 0;
  const cellKey = (x: number, y: number, z: number): number => ((x - ox + 4096) * 8192 + (z - oz + 4096)) * 1024 + (y + 512);
  const over = new Set<number>();
  const cells: Vec3[] = [];
  for (const l of lava) {
    for (let dy = 1; dy <= EDGE_UP; dy++) {
      const y = l.y + dy;
      if (band && y > band.hi) break;
      const k = cellKey(l.x, y, l.z);
      if (over.has(k) || !air(l.x, y, l.z)) break;
      over.add(k);
      if (!band || y >= band.lo) cells.push({ x: l.x, y, z: l.z });
    }
  }
  const out: Vec3[] = [];
  for (const c of cells) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const x = c.x + dx;
      const z = c.z + dz;
      if (over.has(cellKey(x, c.y, z))) continue;
      if (air(x, c.y, z) && floor(x, c.y - 1, z)) {
        out.push(c);
        break;
      }
    }
  }
  return out;
}

/**
 * Point 7: the planner's costs while a trip is in the Nether (`on`): no drop deeper than a block, so every walk of the
 * stay can be walked back up (a drop of 2 or 3 needs a pillar or a dug stair, which a walk does not make without
 * `allowPlace` and `allowBreak`; the stays' way back failed from a pit the walk had dropped into) and no drop off an
 * edge (over a lava sea, the Overworld's `maxDrop` 3 and the long falls); off: `prev` as it was.
 */
export function stayCosts<T extends { maxDrop?: number }>(prev: T | undefined, on: boolean): T | { maxDrop: number } | undefined {
  if (!on) return prev;
  return { ...prev, maxDrop: Math.min(prev?.maxDrop ?? 1, 1) };
}

// ---- the source -----------------------------------------------------------------------------------------------------

/** What the planner knows of the trip (MendSourceState.nether): the overworld portal and the blocks to it. */
export interface NetherSource {
  portal: Vec3;
  walk: number;
  /** Why a trip would be refused now (no golden piece, no pickaxe, the bounds, a trip ended a short while ago). */
  refused?: string | undefined;
}

/** A trip the planner chose is not chosen again this soon after the last one ended (ms): a typed `!mend nether` is. */
export const NETHER_AGAIN_MS = 10 * 60_000;

/** What sourceRefusal reads: the kit, the vitals and how the last trip through this portal ended. */
export interface SourceState {
  gold: boolean;
  pickaxe: boolean;
  health: number;
  food: number;
  /** The last trip through this portal (undefined: none since the start): ms since it ended, what it gave. */
  last?: { agoMs: number; mended: boolean; quartz: number; minedOut: boolean } | undefined;
}

/**
 * Why the planner should not take a trip now (it is offered with the reason, so never chosen): no golden piece or
 * pickaxe, health or food under NETHER_BELOW, the last trip through this portal ended with no quartz left that a walk
 * reaches (the next would walk to the same ores: the stays' second visits to a portal mined nothing; a typed `!mend
 * nether` still goes), or one ended NETHER_AGAIN_MS ago or less without mending.
 */
export function sourceRefusal(s: SourceState): string | undefined {
  if (!s.gold) return 'no golden armour piece to wear there';
  if (!s.pickaxe) return 'no pickaxe';
  if (s.health < NETHER_BELOW || s.food < NETHER_BELOW) return `health or food under ${NETHER_BELOW}`;
  const l = s.last;
  if (l?.minedOut) return `the quartz near the portal that a walk reaches is mined out (the last trip: ${plural(l.quartz, 'ore')})`;
  if (l && !l.mended && l.agoMs < NETHER_AGAIN_MS) return `the last trip ended ${plural(Math.max(1, Math.round(l.agoMs / 60_000)), 'minute')} ago`;
  return undefined;
}

/** The step a mend job runs for it (tasks/process/mend.ts MendStep `nether`). */
export interface NetherStep {
  kind: 'nether';
  portal: Vec3;
  /** The stay's bound (minutes). */
  minutes: number;
  xp: number;
}

/** Points a minute of a stay that reach the piece. */
export const netherPpm = (): number => XP_NETHER.pickedPpm * XP_NETHER.share;

/**
 * The trip as the planner prices it (tasks/xp-plan.ts): the points a minute of a stay that reach the piece, the walk to
 * the portal and back with the two crossings before it pays, at most what one trip picks up (XP_NETHER.tripPoints) that
 * reaches the piece. Its step stays as long as those points ask (NETHER_STAY_MIN at least).
 */
export function netherOffer(n: NetherSource, points: number): XpOffer<NetherStep> {
  const ppm = netherPpm();
  // at most what one trip picks up, the share of it that reaches the piece (before: a 10-minute stay's 344)
  const cap = Math.min(ppm * NETHER_STAY_MAX, XP_NETHER.tripPoints * XP_NETHER.share);
  const minutes = Math.max(NETHER_STAY_MIN, Math.min(NETHER_STAY_MAX, Math.ceil(Math.min(points, cap) / ppm)));
  return {
    kind: 'nether',
    ppm,
    setupS: 2 * walkSeconds(n.walk) + 2 * XP_NETHER.crossS,
    cap,
    what: `a trip to the Nether for quartz (the portal ${plural(Math.round(n.walk), 'block')} off)`,
    step: { kind: 'nether', portal: n.portal, minutes, xp: XP_NETHER.pickedPpm },
    walk: n.walk,
    ...(n.refused ? { refused: n.refused } : {}),
  };
}
