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
//   goldFetch      Track RF17: none carried: the golden piece taken out of the chests at home first (the same choice)
//   Trail          point 5: where the bot stood, for the way back when the portal's walk finds none
//   stayCheck      point 6: the bounds: the time, health and food under 14, the first flight on foot, a fire escape,
//                  the radius round the portal, mended
//   strayElytra    point 7: an elytra carried that is not the piece being mended stays at home (a death there loses it)
//   lavaEdges      point 7: the cells over a lava sea beside an edge: the planner keeps a block off them as off lava
//   stayCosts      point 7: in the Nether no drop the walk cannot climb back (`maxDrop` 1, as in the End); Track NQ2:
//                  a deeper one (3 at most: no fall damage) while the throwaway blocks carried pillar the body back up
//                  from there to the portal's level (`dropAllowance`)
//   netherOffer    the trip as a source of experience for the planner (tasks/xp-plan.ts), priced by time; Track NQ2:
//                  by each portal's own past trips (`portalPrice`)
//
// Track NQ2 (docs/dev/nether.md "Digging to quartz"): the stay digs to buried quartz, as the miner does in the overworld
//   netherDigRule  every face of a block looked at on the live world before each dig: no liquid in it or beside it, no
//                  block above it that could fall (gravel, sand; soul sand by the owner's rule), nothing not loaded
//   stepRule       before the body steps into a dug cell: the cell and its head open and dry, its floor a solid block
//                  (no open fall below a dug cell)
//   lavaOpened     after each dig: a liquid in the opening or beside it; the trip closes it at once with a block and
//                  steps back
//   groundMissing  RC16: the columns round the portal not loaded yet (no ore search, no `mined out`, over them)
//   sameStack      RC16: the very item parked at home (its damage and enchantments), the one fetched back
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
/** A ghast's fireball (Track NQ2: or a blaze's) this near the body ends the stay (blocks). */
export const FIREBALL_NEAR = 12;
/** A ghast aiming at the bot ends the stay when it is this near (a ghast shoots from up to about 64 blocks). */
export const GHAST_NEAR = 64;
/** Track NQ2: a blaze aiming at the bot ends the stay when it is this near (it follows and shoots from about 48). */
export const BLAZE_NEAR = 48;
/** Fire this near the arrival's feet (blocks): the bot arrived among fires. */
export const ARRIVAL_FIRE_R = 3;
/** The trail keeps a point each time the body is this far from the last one (blocks). */
export const TRAIL_STEP = 3;
/** The trail keeps this many points at most (the oldest go first: the way back needs the newest). */
export const TRAIL_MAX = 200;
/** Lava edges: the open air over a lava cell is looked at this high (blocks: a fall from higher kills anyway). */
export const EDGE_UP = 48;

/**
 * What a trip through a new portal pays (Track NQ2, the trips that dig to buried quartz: 20 trips to new portals, 108 points
 * picked up a trip on average, 60 a minute of the stays with the empty ones, 0.67 of them reaching the piece; NQ1's trips
 * that only walked: 22 a trip, 0.65): `pickedPpm` the points picked up a minute of a stay, a little under the measured
 * rate (fresh test portals); `share` the share of them that reaches the piece (the trips' own, under the overworld mine's
 * 0.86 of decision 0110 point 7: orbs also land while the bot walks and digs with the sword or pickaxe held); `tripPoints`
 * what one trip picks up, the measured average (a portal's own trips replace it: portalPrice). A crossing with its waits
 * (`!nether` 6.8 to 7.0 s, `!overworld` 6.3 to 8.8 s, then the chunks round the arrival): about 12 s.
 */
export const XP_NETHER = Object.freeze({ pickedPpm: 50, share: 0.67, crossS: 12, tripPoints: 100 });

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
 * the portal (the fire of a fireball on netherrack does not go out, and it passes armour). Track NQ2: a blaze the same
 * (aiming within BLAZE_NEAR, its small fireball within FIREBALL_NEAR): the stays with blazes aiming went on mining under
 * their volleys until health fell under 14 (21 damage, lowest health 3; the way back under fire with the flee running
 * from the portal and back four times).
 */
export function ghastCheck(me: Vec3, entities: Iterable<TripEntity>, targetsUs: (rid: bigint) => boolean): string | undefined {
  for (const e of entities) {
    const t = bareType(e.type);
    if (t !== 'ghast' && t !== 'fireball' && t !== 'blaze' && t !== 'small_fireball') continue;
    const d = Math.hypot(e.pos.x - me.x, e.pos.y - me.y, e.pos.z - me.z);
    if (t === 'fireball' && d <= FIREBALL_NEAR) return `a ghast's fireball ${plural(Math.round(d), 'block')} off`;
    if (t === 'small_fireball' && d <= FIREBALL_NEAR) return `a blaze's fireball ${plural(Math.round(d), 'block')} off`;
    if (t === 'ghast' && d <= GHAST_NEAR && targetsUs(e.runtimeId)) return `a ghast ${plural(Math.round(d), 'block')} off aims at me`;
    if (t === 'blaze' && d <= BLAZE_NEAR && targetsUs(e.runtimeId)) return `a blaze ${plural(Math.round(d), 'block')} off aims at me`;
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
  const { step, cols } = portalColumns(blockAt, base);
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

/**
 * The columns of the portal whose lowest block is `base` at its level, along its axis, and `step` (`a` along the axis,
 * `f` across it, `dy` up).
 */
function portalColumns(blockAt: (p: Vec3) => { name: string; states?: Record<string, unknown> } | undefined, base: Vec3): { step: (p: Vec3, a: number, f: number, dy?: number) => Vec3; cols: Vec3[] } {
  const alongX = blockAt(base)?.states?.portal_axis !== 'z'; // 'x' (or unknown): the portal spans x, faces z
  const step = (p: Vec3, a: number, f: number, dy = 0): Vec3 => (alongX ? { x: p.x + a, y: p.y + dy, z: p.z + f } : { x: p.x + f, y: p.y + dy, z: p.z + a });
  const isPortal = (p: Vec3): boolean => blockAt(p)?.name === 'portal';
  const cols: Vec3[] = [base];
  for (let a = 1; a < 24 && isPortal(step(base, -a, 0)); a++) cols.unshift(step(base, -a, 0));
  for (let a = 1; a < 24 && isPortal(step(base, a, 0)); a++) cols.push(step(base, a, 0));
  return { step, cols };
}

/**
 * Track NQ2: where a block makes a cell to step into the portal whose lowest block is `base` when entryCells finds none:
 * in front of and behind each of its columns, the cell under an open front cell (it and the cell over it air), itself
 * air; the frame's bottom beside it holds the block. Nearest `base` first. The stays: an arrival portal whose front fell
 * 2 to a basalt floor held the bot in it (`stuck`, the player asked to put the block there).
 */
export function frontFloors(blockAt: (p: Vec3) => { name: string; states?: Record<string, unknown> } | undefined, base: Vec3): Vec3[] {
  const { step, cols } = portalColumns(blockAt, base);
  const out: Vec3[] = [];
  for (const f of [-1, 1]) {
    for (const c of cols) {
      const front = step(c, 0, f);
      const floor = step(c, 0, f, -1);
      if ([front, step(c, 0, f, 1), floor].every((p) => blockAt(p)?.name === 'air')) out.push(floor);
    }
  }
  return out.sort((a, b) => Math.hypot(a.x - base.x, a.z - base.z) - Math.hypot(b.x - base.x, b.z - base.z));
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

/** Track RF17 (F1): the golden armour pieces, by name. */
export const GOLDEN_ARMOUR: readonly string[] = ['golden_helmet', 'golden_chestplate', 'golden_leggings', 'golden_boots'];

/**
 * Track RF17 (F1): point 4 with none carried or worn: the golden piece to take out of the chests at home (`home`: what
 * they hold by name), the one that costs the least armour where it goes on, as goldPlan chooses; undefined: none there.
 * RC17: `!unload` had thrown the carried golden helmet away with 6 at home, and the trip reads only what is carried.
 */
export function goldFetch(home: Readonly<Record<string, number>>, worn: readonly (ItemStack | null | undefined)[]): string | undefined {
  let best: { name: string; loss: number } | undefined;
  for (const name of GOLDEN_ARMOUR) {
    if (!((home[name] ?? 0) > 0)) continue;
    const slot = armourSlotOf(name)!;
    const loss = armourScore(worn[slot]?.name) - armourScore(name);
    if (!best || loss < best.loss) best = { name, loss };
  }
  return best?.name;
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
   * (the points the body stands by are skipped), down to the first (the arrival). A loop is cut (Track NQ2): from a
   * point the way goes on before the oldest point on its level within TRAIL_STEP (the body walked out and back between
   * ore cells, and a trail walked back hop by hop went out and back again: 3 times over one stretch in a 420 s stay).
   */
  back(from: Vec3): Vec3[] {
    const out: Vec3[] = [];
    const by = (a: Vec3, b: Vec3): boolean => a.y === b.y && Math.hypot(a.x - b.x, a.z - b.z) < TRAIL_STEP;
    let i = this.points.length - 1;
    while (i >= 0 && Math.hypot(this.points[i]!.x + 0.5 - from.x, this.points[i]!.y - from.y, this.points[i]!.z + 0.5 - from.z) < TRAIL_STEP / 2) i--;
    while (i >= 0) {
      const p = this.points[i]!;
      out.push(p);
      const j = this.points.findIndex((q, k) => k < i && by(q, p));
      i = j >= 0 ? j - 1 : i - 1;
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
 * Point 7: the planner's costs while a trip is in the Nether (`on`): no drop deeper than `maxDrop` (1 by default), so
 * every walk of the stay can be walked back up (a drop of 2 or 3 needs a pillar or a dug stair, which a walk does not
 * make without `allowPlace` and `allowBreak`; the stays' way back failed from a pit the walk had dropped into) and no
 * drop off an edge (over a lava sea, the Overworld's `maxDrop` 3 and the long falls); off: `prev` as it was. Track NQ2:
 * `maxDrop` is the trip's `dropAllowance`: deeper while its throwaway blocks pillar the body back up (its way back).
 */
export function stayCosts<T extends { maxDrop?: number }>(prev: T | undefined, on: boolean, maxDrop = 1): T | { maxDrop: number } | undefined {
  if (!on) return prev;
  const drop = Math.max(1, Math.min(DROP_MAX, Math.floor(maxDrop)));
  return { ...prev, maxDrop: Math.min(prev?.maxDrop ?? drop, drop) };
}

// ---- Track NQ2: digging to quartz, the way back up --------------------------------------------------------------------

/** The deepest drop a walk of the stay takes (blocks): 3 hurts no one (fall damage starts over 3). */
export const DROP_MAX = 3;
/** Throwaway blocks kept over the pillar's height (the miner's PILLAR_SPARE: a block lost to a bad click, a re-place). */
export const DROP_SPARE = 4;

/**
 * Track NQ2 rule 2: the deepest drop a walk of the stay may take now. Each block the body goes down is a block of pillar
 * on the way back if no walk and no dug stair gets it up (the pillar is the sure way: it digs nothing): with the feet
 * `depth` blocks under the portal's level and `throwaways` blocks carried, a drop of d takes `depth + d + DROP_SPARE`
 * blocks. 1 (a step the walk climbs back) when the blocks do not cover a deeper one; at most DROP_MAX.
 */
export function dropAllowance(o: { throwaways: number; depth: number }): number {
  const room = Math.floor(o.throwaways - DROP_SPARE - Math.max(0, o.depth));
  return Math.max(1, Math.min(DROP_MAX, room));
}

/** What the dig rules read of a block: its name and collision boxes (undefined: not loaded). */
export interface DigWorld {
  blockAt(p: Vec3): { name: string; boxes: readonly unknown[] } | undefined;
}

/** A liquid (the trip digs next to none: it would flow into the opening). */
export function isLiquid(name: string): boolean {
  return /^(flowing_)?(lava|water)$/.test(name) || name === 'bubble_column';
}

/**
 * A block that could fall into a gap dug under it: gravel, sand, red sand, concrete powder, an anvil; and soul sand (the
 * owner's rule: "never under gravel or soul sand that could fall"; soul sand does not fall in the game, it is kept to
 * all the same).
 */
export function fallsInto(name: string): boolean {
  return /^(suspicious_)?(gravel|sand|red_sand)$|concrete_powder$|anvil$|^dragon_egg$|^soul_sand$/.test(name);
}

const FACES: readonly (readonly [number, number, number])[] = [
  [0, 1, 0],
  [0, -1, 0],
  [1, 0, 0],
  [-1, 0, 0],
  [0, 0, 1],
  [0, 0, -1],
];
const at = (p: Vec3, d: readonly [number, number, number]): Vec3 => ({ x: p.x + d[0], y: p.y + d[1], z: p.z + d[2] });
const fmtCell = (p: Vec3): string => `${p.x} ${p.y} ${p.z}`;

/**
 * Track NQ2 rule 1: why the trip may not dig `c` now (undefined: it may), read on the live world right before the dig:
 * not loaded; a liquid in it or on any of its six faces (above, below, the four sides: it would flow into the opening);
 * a block above it that could fall into the gap (`fallsInto`); a face not loaded (what is behind it is not known); an
 * open fall under it where a body could be (`fallUnder`). The navigator's own break rules (protected, built, a door, the
 * base) are the caller's (TunnelWorld.breakRule).
 */
export function netherDigRule(w: DigWorld, c: Vec3): string | undefined {
  const b = w.blockAt(c);
  if (!b) return `not loaded at ${fmtCell(c)}`;
  if (isLiquid(b.name)) return `${b.name} at ${fmtCell(c)}`;
  for (const d of FACES) {
    const n = at(c, d);
    const nb = w.blockAt(n);
    if (!nb) return `not loaded beside it at ${fmtCell(n)}`;
    if (isLiquid(nb.name)) return `${nb.name.replace('flowing_', '')} beside it at ${fmtCell(n)}`;
    if (d[1] === 1 && fallsInto(nb.name)) return `${nb.name} above it at ${fmtCell(n)}`;
  }
  return fallUnder(w, c);
}

/** Track NQ2 rule 1: the open cells a dug block may leave under it where a body could be over it or step into it. */
export const FALL_OPEN = 2;

/**
 * Track NQ2 rule 1, no open fall below a dug cell: why digging `c` would leave a hole a body could fall down (undefined:
 * it would not). Only where a body could be: the cell over `c` open (c is the floor of a cell one stands in, the bot's
 * own or the one beside it) or a cell beside `c` open on a solid floor (a walk at c's level steps into it); then the
 * cells under `c` down to a floor: more than FALL_OPEN open (a fall that hurts and no way back up without blocks), one
 * not loaded, or a liquid or fire at the bottom refuse it. A block in a ceiling or a cliff face with nothing to stand
 * by it is dug as before. (The final stays: a quartz in the floor beside the stand, an open fall of 44 under it onto
 * lava; dug, and the bot went down the hole and died in the lava.)
 */
export function fallUnder(w: DigWorld, c: Vec3): string | undefined {
  const open = (p: Vec3): boolean => {
    const x = w.blockAt(p);
    return !!x && x.boxes.length === 0 && !isLiquid(x.name);
  };
  const solid = (p: Vec3): boolean => (w.blockAt(p)?.boxes.length ?? 0) > 0;
  const by = open(at(c, [0, 1, 0])) || FACES.some((d) => d[1] === 0 && open(at(c, d)) && solid(at(at(c, d), [0, -1, 0])));
  if (!by) return undefined;
  for (let k = 1; k <= FALL_OPEN + 1; k++) {
    const p = { x: c.x, y: c.y - k, z: c.z };
    const x = w.blockAt(p);
    if (!x) return `the ground under it not loaded at ${fmtCell(p)}`;
    if (isLiquid(x.name) || FIRE_BLOCKS.has(x.name)) return `${x.name.replace('flowing_', '')} under it at ${fmtCell(p)}`;
    if (x.boxes.length > 0) return undefined;
  }
  return `an open fall under it at ${fmtCell(c)}`;
}

const HAZARD_FLOOR = /magma|fire|campfire|cactus|sweet_berry/;

/**
 * Track NQ2 rule 1: why the body may not step into feet cell `feet` of a dug way (undefined: it may), looked at again
 * after the digs: the feet and the head cell open (no box) and dry, nothing burning in them, the floor under the feet a
 * loaded solid block that is no hazard (no open fall below a dug cell).
 */
export function stepRule(w: DigWorld, feet: Vec3): string | undefined {
  for (const dy of [0, 1]) {
    const p = { x: feet.x, y: feet.y + dy, z: feet.z };
    const b = w.blockAt(p);
    if (!b) return `not loaded at ${fmtCell(p)}`;
    if (b.boxes.length > 0) return `${b.name} still at ${fmtCell(p)}`;
    if (isLiquid(b.name) || FIRE_BLOCKS.has(b.name)) return `${b.name} at ${fmtCell(p)}`;
  }
  const f = { x: feet.x, y: feet.y - 1, z: feet.z };
  const fb = w.blockAt(f);
  if (!fb) return `the floor not loaded at ${fmtCell(f)}`;
  if (fb.boxes.length === 0 || isLiquid(fb.name)) return `an open fall below ${fmtCell(feet)}`;
  if (HAZARD_FLOOR.test(fb.name)) return `${fb.name} under ${fmtCell(feet)}`;
  return undefined;
}

/**
 * Track NQ2 rule 3: after a dig of `c`, the liquid in the opening or on one of its faces (the cell it is in), else
 * undefined: the trip puts a block into `c` at once (the opening closed, as the break rules keep the walks' digs off
 * liquids) and steps back.
 */
export function lavaOpened(w: DigWorld, c: Vec3): Vec3 | undefined {
  if (isLiquid(w.blockAt(c)?.name ?? '')) return { ...c };
  for (const d of FACES) {
    const n = at(c, d);
    if (isLiquid(w.blockAt(n)?.name ?? '')) return n;
  }
  return undefined;
}

/**
 * RC16 fault 1: the chunk columns within `radius` blocks (horizontal) of `centre` that are not loaded yet (`isLoaded`:
 * the world's columns). The trip searches for ore only over loaded ground, and calls the quartz round a portal mined out
 * only when none is missing (the Realm: the search ran 1.2 s after the arrival with the columns still coming, found
 * nothing and called the portal mined out, twice).
 */
export function groundMissing(isLoaded: (cx: number, cz: number) => boolean, centre: Vec3, radius: number): { missing: number; of: number } {
  const x0 = Math.floor(centre.x - radius) >> 4;
  const x1 = Math.floor(centre.x + radius) >> 4;
  const z0 = Math.floor(centre.z - radius) >> 4;
  const z1 = Math.floor(centre.z + radius) >> 4;
  let missing = 0;
  let of = 0;
  for (let cx = x0; cx <= x1; cx++) {
    for (let cz = z0; cz <= z1; cz++) {
      // the column's nearest point to the centre within the radius
      const nx = Math.max(cx * 16, Math.min(centre.x, cx * 16 + 15));
      const nz = Math.max(cz * 16, Math.min(centre.z, cz * 16 + 15));
      if (Math.hypot(nx - centre.x, nz - centre.z) > radius) continue;
      of++;
      if (!isLoaded(cx, cz)) missing++;
    }
  }
  return { missing, of };
}

/** What identifies one item beyond its name (an elytra: its wear, its enchantments, a renewal's cost, a given name). */
export type StackId = Pick<ItemStack, 'name' | 'damage' | 'enchants' | 'repairCost' | 'customName'>;

/** The identity of a stack (what sameStack compares). */
export function stackId(s: StackId): StackId {
  return { name: s.name, damage: s.damage ?? 0, enchants: [...(s.enchants ?? [])].sort((a, b) => a.id - b.id || a.lvl - b.lvl), ...(s.repairCost ? { repairCost: s.repairCost } : {}), ...(s.customName ? { customName: s.customName } : {}) };
}

/**
 * RC16 fault 2: `s` is the very item `id` was (its name, wear, enchantments, prior work and given name): the trip fetches
 * back what it parked, never another of the kind (the Realm: the spare elytra at 58 of 432 came back, the Mending one at
 * 432 stayed in the chest).
 */
export function sameStack(s: StackId, id: StackId): boolean {
  const a = stackId(s);
  const b = stackId(id);
  if (a.name !== b.name || a.damage !== b.damage || (a.repairCost ?? 0) !== (b.repairCost ?? 0) || (a.customName ?? '') !== (b.customName ?? '')) return false;
  const ea = a.enchants ?? [];
  const eb = b.enchants ?? [];
  return ea.length === eb.length && ea.every((e, i) => e.id === eb[i]!.id && e.lvl === eb[i]!.lvl);
}

// ---- the source -----------------------------------------------------------------------------------------------------

/** What the planner knows of the trip (MendSourceState.nether): the overworld portal and the blocks to it. */
export interface NetherSource {
  portal: Vec3;
  walk: number;
  /** Why a trip would be refused now (no golden piece, no pickaxe, the bounds, a trip ended a short while ago). */
  refused?: string | undefined;
  /** Track RF23: the same in a few words (sourceRefusalShort: `mined out, offered again in 24 min`), for a chore's `not now`. */
  refusedShort?: string | undefined;
  /** Track NQ2: this portal's past trips (undefined: none yet: the default price). */
  history?: PortalHistory | undefined;
}

/** Track NQ2 rule 4: a portal's past trips, summed: trips that reached the Nether, their stays, the points picked up and those that reached the piece. */
export interface PortalHistory {
  trips: number;
  stayMs: number;
  picked: number;
  piece: number;
}

/** One trip more into a portal's history (a trip that never reached the Nether is no trip of it). */
export function addTrip(h: PortalHistory | undefined, r: { stayMs: number; picked: number; piece: number }): PortalHistory {
  const b = h ?? { trips: 0, stayMs: 0, picked: 0, piece: 0 };
  return { trips: b.trips + 1, stayMs: b.stayMs + Math.max(0, r.stayMs), picked: b.picked + Math.max(0, r.picked), piece: b.piece + Math.max(0, Math.min(r.piece, r.picked)) };
}

/** What a trip through a portal pays, as netherOffer prices it. */
export interface NetherPrice {
  /** Points a minute of a stay picked up. */
  pickedPpm: number;
  /** The share of them that reaches the piece. */
  share: number;
  /** The points a trip picks up. */
  tripPoints: number;
}

/**
 * Track NQ2 rule 4: the price of a trip through a portal from its own past trips: the default (XP_NETHER, one trip's
 * worth: `tripPoints` picked up in the minutes `pickedPpm` takes for them, `share` of them to the piece) with every trip
 * through it added: points a minute picked up over the stays, the share that reached the piece, the points a trip picked
 * up. A new portal is priced by the default; a portal whose trips brought nothing falls fast (two empty trips: a third of
 * the default a trip).
 */
export function portalPrice(h: PortalHistory | undefined): NetherPrice {
  const d = XP_NETHER;
  if (!h || h.trips <= 0) return { pickedPpm: d.pickedPpm, share: d.share, tripPoints: d.tripPoints };
  const priorMin = d.tripPoints / d.pickedPpm;
  return {
    pickedPpm: (d.tripPoints + h.picked) / (priorMin + h.stayMs / 60_000),
    share: (d.tripPoints * d.share + h.piece) / (d.tripPoints + h.picked),
    tripPoints: (d.tripPoints + h.picked) / (1 + h.trips),
  };
}

/** A trip the planner chose is not chosen again this soon after the last one ended (ms): a typed `!mend nether` is. */
export const NETHER_AGAIN_MS = 10 * 60_000;

/**
 * Track RF18 (F1): a portal whose last trip found no quartz left is not offered to the planner for this long (ms); then
 * it is offered again at the price its trips set (portalPrice: an empty trip lowers it). Before, the refusal lasted until
 * a restart, and RC18's first trip called a portal mined out from where it stood: the next trip, 25 minutes later, dug 37
 * quartz there in 2 minutes. A typed `!mend nether` goes at any time. Track PF1: the wait after the first mined-out end;
 * each mined-out end after it that mined nothing doubles it (netherMinedOutWait).
 */
export const NETHER_MINED_OUT_MS = 30 * 60_000;

/** Track PF1: the longest mined-out wait (ms): quartz never grows back, so a portal mined out again and again is left a day. */
export const NETHER_MINED_OUT_MAX_MS = 24 * 60 * 60_000;

/**
 * Track PF1: the mined-out wait after `run` mined-out ends in a row through one portal (1: the first, the trip that mined
 * the last ores; each one after it that mined nothing doubles it, up to NETHER_MINED_OUT_MAX_MS). On the Realm the chore
 * went back every 30 minutes and after every restart to a portal whose quartz a trip had mined out: 7 trips of 112 s in
 * 4 hours, every one `+0 uses ... no more quartz within 24 blocks of the portal`.
 */
export function netherMinedOutWait(run: number): number {
  return Math.min(NETHER_MINED_OUT_MS * 2 ** (Math.max(1, Math.floor(run)) - 1), NETHER_MINED_OUT_MAX_MS);
}

/** Track PF1: a wait in words: `27 minutes` under two hours, else `3 hours` (`short`: `27 min`, `3 h`). */
function waitWords(ms: number, short = false): string {
  const min = Math.max(1, Math.ceil(ms / 60_000));
  if (min < 120) return short ? `${min} min` : plural(min, 'minute');
  const h = Math.ceil(min / 60);
  return short ? `${h} h` : plural(h, 'hour');
}

/** What sourceRefusal reads: the kit, the vitals and how the last trip through this portal ended. */
export interface SourceState {
  gold: boolean;
  pickaxe: boolean;
  health: number;
  food: number;
  /**
   * The last trip through this portal (undefined: none since the start): ms since it ended, what it gave. Track RF22
   * (F7): `unreached`, its stay ended with ores left from where the body stood (`no more quartz I could reach from where I
   * stood`): not mined out, and still no trip again within NETHER_AGAIN_MS.
   */
  last?: { agoMs: number; mended: boolean; quartz: number; minedOut: boolean; unreached?: boolean | undefined; waitMs?: number | undefined } | undefined;
}

/** Track PF1: the mined-out wait of `last` (its `waitMs`, else NETHER_MINED_OUT_MS: the first mined-out end). */
function minedOutWaitOf(l: NonNullable<SourceState['last']>): number {
  return l.waitMs ?? NETHER_MINED_OUT_MS;
}

/**
 * Why the planner should not take a trip now (it is offered with the reason, so never chosen): no golden piece or
 * pickaxe, health or food under NETHER_BELOW, the last trip through this portal ended NETHER_MINED_OUT_MS ago or less
 * with no quartz left round the portal (the next would go to the same ores: the stays' second visits to a portal mined
 * nothing; a typed `!mend nether` still goes; Track PF1: longer after mined-out ends in a row, `waitMs`), or one ended
 * NETHER_AGAIN_MS ago or less without mending.
 */
export function sourceRefusal(s: SourceState): string | undefined {
  if (!s.gold) return 'no golden armour piece to wear there';
  if (!s.pickaxe) return 'no pickaxe';
  if (s.health < NETHER_BELOW || s.food < NETHER_BELOW) return `health or food under ${NETHER_BELOW}`;
  const l = s.last;
  // (Track RF18, F1: for NETHER_MINED_OUT_MS, not until a restart; `quartz` is what that trip mined, not what is left)
  if (l?.minedOut && l.agoMs < minedOutWaitOf(l)) {
    const min = Math.max(1, Math.round(l.agoMs / 60_000));
    return `the last trip, ${plural(min, 'minute')} ago, found no more quartz near the portal (it mined ${plural(l.quartz, 'quartz', 'quartz')}); offered again in ${waitWords(minedOutWaitOf(l) - l.agoMs)}`;
  }
  // (Track RF22, F7: an end with ores left from where the body stood says so; it waits as any end that did not mend)
  if (l?.unreached && l.agoMs < NETHER_AGAIN_MS) {
    return `the last trip, ${plural(Math.max(1, Math.round(l.agoMs / 60_000)), 'minute')} ago, reached no more quartz from where it stood (it mined ${plural(l.quartz, 'quartz', 'quartz')}); offered again in ${plural(Math.max(1, Math.ceil((NETHER_AGAIN_MS - l.agoMs) / 60_000)), 'minute')}`;
  }
  if (l && !l.mended && l.agoMs < NETHER_AGAIN_MS) return `the last trip ended ${plural(Math.max(1, Math.round(l.agoMs / 60_000)), 'minute')} ago`;
  return undefined;
}

/**
 * Track RF23 (RC23 F3): sourceRefusal in a few words, for the mend chore's `not now` and `!mend status` when the portal
 * was passed over (`the portal: mined out, offered again in 24 min`); undefined: no refusal. Before, they said what paid
 * the most (the night's fights) and nothing of the portal refused.
 */
export function sourceRefusalShort(s: SourceState): string | undefined {
  if (!s.gold) return 'no golden armour piece';
  if (!s.pickaxe) return 'no pickaxe';
  if (s.health < NETHER_BELOW || s.food < NETHER_BELOW) return `health or food under ${NETHER_BELOW}`;
  const l = s.last;
  const again = (ms: number): string => `offered again in ${Math.max(1, Math.ceil((ms - (l?.agoMs ?? 0)) / 60_000))} min`;
  if (l?.minedOut && l.agoMs < minedOutWaitOf(l)) return `mined out, offered again in ${waitWords(minedOutWaitOf(l) - l.agoMs, true)}`;
  if (l?.unreached && l.agoMs < NETHER_AGAIN_MS) return `no quartz in reach last trip, ${again(NETHER_AGAIN_MS)}`;
  if (l && !l.mended && l.agoMs < NETHER_AGAIN_MS) return `a trip ended ${Math.max(1, Math.round(l.agoMs / 60_000))} min ago, ${again(NETHER_AGAIN_MS)}`;
  return undefined;
}

/**
 * Track RF22 (F7): two overworld portal waypoints within this many blocks (on each axis) are the same portal. A trip's
 * arrival back records the portal block found near the body (portal.ts onArrival), one of the frame's, so the waypoint
 * moves between trips (RC22: x 329 z 63, then z 32), and the last trip's end and the portal's history were kept by the
 * waypoint's exact cell: the chore chose the portal again 1 s after a trip ended `no more quartz within 24 blocks of the
 * portal`. A frame is at most 23 wide; another portal this close is the same place's.
 */
export const SAME_PORTAL_R = 8;

/** Track RF22 (F7): `a` and `b` are the same portal (SAME_PORTAL_R). */
export function samePortal(a: Vec3, b: Vec3): boolean {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.z - b.z)) <= SAME_PORTAL_R;
}

/** What a trip's end tells the next pick (NetherTripReport's part). */
export interface TripEnd {
  refused?: boolean | undefined;
  why: string;
  quartz: number;
  minedOut: boolean;
  unreached?: boolean | undefined;
  stayMs: number;
  picked: number;
  piece: number;
}

/** Track PF1: one trip's end as the memory keeps it (wall-clock ms). */
export interface TripEndNote {
  at: number;
  portal: Vec3;
  mended: boolean;
  quartz: number;
  minedOut: boolean;
  unreached: boolean;
  /** The mined-out wait it set when longer than NETHER_MINED_OUT_MS (netherMinedOutWait). */
  waitMs?: number | undefined;
}

/** Track PF1: what the memory keeps of one overworld portal: its trips' history and its mined-out ends in a row. */
export interface PortalNote {
  portal: Vec3;
  history?: PortalHistory | undefined;
  /** Mined-out ends in a row: 1 for the trip that mined the last ores, one more for each after it that mined none. */
  outRun?: number | undefined;
}

/** Track PF1: the memory as kept in its file (`<server>.trips.json`, tasks/process/nether-owed.ts). */
export interface PortalMemoryData {
  v: 1;
  last?: TripEndNote | undefined;
  portals: PortalNote[];
}

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isCell = (x: unknown): x is Vec3 => !!x && typeof x === 'object' && isNum((x as Vec3).x) && isNum((x as Vec3).y) && isNum((x as Vec3).z);

/** Track PF1: a file's data made whole (an old or hand-edited file: what does not parse is dropped). */
export function portalMemoryData(d: unknown): PortalMemoryData {
  const raw = (d && typeof d === 'object' ? d : {}) as Partial<Record<keyof PortalMemoryData, unknown>>;
  const out: PortalMemoryData = { v: 1, portals: [] };
  const l = raw.last as Partial<TripEndNote> | undefined;
  if (l && isNum(l.at) && isCell(l.portal)) {
    out.last = { at: l.at, portal: { x: l.portal.x, y: l.portal.y, z: l.portal.z }, mended: l.mended === true, quartz: isNum(l.quartz) ? l.quartz : 0, minedOut: l.minedOut === true, unreached: l.unreached === true, ...(isNum(l.waitMs) ? { waitMs: l.waitMs } : {}) };
  }
  for (const x of Array.isArray(raw.portals) ? (raw.portals as unknown[]) : []) {
    const p = x as Partial<PortalNote> | undefined;
    if (!p || !isCell(p.portal)) continue;
    const h = p.history;
    const history = h && isNum(h.trips) && isNum(h.stayMs) && isNum(h.picked) && isNum(h.piece) ? { trips: h.trips, stayMs: h.stayMs, picked: h.picked, piece: h.piece } : undefined;
    out.portals.push({ portal: { x: p.portal.x, y: p.portal.y, z: p.portal.z }, ...(history ? { history } : {}), ...(isNum(p.outRun) && p.outRun > 0 ? { outRun: Math.floor(p.outRun) } : {}) });
  }
  return out;
}

/**
 * Track RF22 (F7): the trips' memory the planner's offers read (chat/commands-nether-trip.ts): the last trip's end and each
 * portal's history (Track NQ2 rule 4), a portal matched by samePortal, not by its waypoint's exact cell. Track PF1: each
 * portal's mined-out ends in a row (the wait grows: netherMinedOutWait), a trip that never reached the Nether leaves a
 * mined-out wait as it was, and the whole memory is kept across a restart (`data` in, `save` after each end; times on
 * the wall clock). On the Realm every restart forgot the mined-out end and the chore went back at once.
 */
export class PortalMemory {
  private lastEnd: TripEndNote | undefined;
  private readonly portals: PortalNote[];
  private readonly save: ((d: PortalMemoryData) => void) | undefined;

  constructor(o: { data?: PortalMemoryData | undefined; save?: (d: PortalMemoryData) => void } = {}) {
    this.lastEnd = o.data?.last ? { ...o.data.last } : undefined;
    this.portals = (o.data?.portals ?? []).map((p) => ({ ...p }));
    this.save = o.save;
  }

  /** A trip through `portal` ended at `at` (ms): a refused one (it never left) sets nothing. */
  end(portal: Vec3 | undefined, at: number, r: TripEnd): void {
    if (r.refused || !portal) return;
    const prev = this.last(portal, at);
    // Track PF1: a trip that never reached the Nether and mined nothing (a stop on the way) says nothing of the ore: a
    // mined-out wait under way stands (before, its end took the place of the mined-out one: 10 minutes, not 30)
    if (!r.minedOut && r.quartz === 0 && r.stayMs <= 0 && prev?.minedOut && prev.agoMs < minedOutWaitOf(prev)) return;
    let e = this.portals.find((p) => samePortal(p.portal, portal));
    if (!e) {
      e = { portal: { ...portal } };
      this.portals.push(e);
    }
    // Track PF1: mined-out ends in a row; one that mined quartz is the first of a run, a trip that mined some ends it
    if (r.minedOut) e.outRun = r.quartz > 0 ? 1 : (e.outRun ?? 0) + 1;
    else if (r.quartz > 0) delete e.outRun;
    const waitMs = r.minedOut ? netherMinedOutWait(e.outRun ?? 1) : NETHER_MINED_OUT_MS;
    this.lastEnd = { at, portal: { ...portal }, mended: r.why === 'mended', quartz: r.quartz, minedOut: r.minedOut, unreached: r.unreached ?? false, ...(waitMs > NETHER_MINED_OUT_MS ? { waitMs } : {}) };
    // a trip that stayed in the Nether prices the next through this portal
    if (r.stayMs > 0) e.history = addTrip(e.history, r);
    this.save?.(this.data());
  }

  /** The last trip's end when it was through `portal` (sourceRefusal's `last`), at `now` (ms). */
  last(portal: Vec3, now: number): SourceState['last'] {
    const l = this.lastEnd;
    if (!l || !samePortal(l.portal, portal)) return undefined;
    return { agoMs: now - l.at, mended: l.mended, quartz: l.quartz, minedOut: l.minedOut, ...(l.unreached ? { unreached: true } : {}), ...(l.waitMs !== undefined ? { waitMs: l.waitMs } : {}) };
  }

  /** The past trips through `portal`. */
  history(portal: Vec3): PortalHistory | undefined {
    return this.portals.find((p) => samePortal(p.portal, portal))?.history;
  }

  /** Track PF1: the memory as its file keeps it. */
  data(): PortalMemoryData {
    return { v: 1, ...(this.lastEnd ? { last: { ...this.lastEnd, portal: { ...this.lastEnd.portal } } } : {}), portals: this.portals.map((p) => ({ ...p, portal: { ...p.portal }, ...(p.history ? { history: { ...p.history } } : {}) })) };
  }
}

/** The step a mend job runs for it (tasks/process/mend.ts MendStep `nether`). */
export interface NetherStep {
  kind: 'nether';
  portal: Vec3;
  /** The stay's bound (minutes). */
  minutes: number;
  xp: number;
  /** Track RF19: the trip under way (the chore's) adopted by a typed `!mend`: waited for and counted, none started. */
  adopt?: true;
}

/** Points a minute of a stay that reach the piece (`price`: a portal's, portalPrice; default XP_NETHER's). */
export const netherPpm = (price: NetherPrice = portalPrice(undefined)): number => price.pickedPpm * price.share;

/**
 * The trip as the planner prices it (tasks/xp-plan.ts): the points a minute of a stay that reach the piece, the walk to
 * the portal and back with the two crossings before it pays, at most what one trip picks up (XP_NETHER.tripPoints) that
 * reaches the piece. Its step stays as long as those points ask (NETHER_STAY_MIN at least). Track NQ2: the portal's own
 * past trips set the rate, the share and what a trip picks up (`portalPrice`); a new portal the default.
 */
export function netherOffer(n: NetherSource, points: number): XpOffer<NetherStep> {
  const price = portalPrice(n.history);
  const ppm = netherPpm(price);
  // at most what one trip picks up, the share of it that reaches the piece (before: a 10-minute stay's 344)
  const cap = Math.min(ppm * NETHER_STAY_MAX, price.tripPoints * price.share);
  const minutes = Math.max(NETHER_STAY_MIN, Math.min(NETHER_STAY_MAX, Math.ceil(Math.min(points, cap) / Math.max(ppm, 1e-6))));
  const trips = n.history?.trips ?? 0;
  return {
    kind: 'nether',
    ppm,
    setupS: 2 * walkSeconds(n.walk) + 2 * XP_NETHER.crossS,
    cap,
    what: `a trip to the Nether for quartz (the portal ${plural(Math.round(n.walk), 'block')} off${trips ? `, ${plural(Math.round(price.tripPoints), 'point')} a trip there` : ''})`,
    step: { kind: 'nether', portal: n.portal, minutes, xp: price.pickedPpm },
    walk: n.walk,
    ...(n.refused ? { refused: n.refused } : {}),
  };
}
