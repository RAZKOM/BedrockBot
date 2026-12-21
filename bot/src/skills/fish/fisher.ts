// Track XP1 (decision 0110 addendum, docs/dev/survival.md "Fishing for experience"): fishing with a rod, as an experience
// source of the mend job. The bot stands on dry ground by open water, looks at the water, casts, waits for the bite,
// reels in and holds a damaged Mending piece while the catch's orbs come. Measured on BDS 1.26.60.6
// (test/e2e/xp-sources.test.ts XP_PROBE=fish, bds-farm):
//
//   cast     inventory_transaction item_use click_air with the rod held (useItemTransaction, as a bite of food starts):
//            the server throws a `minecraft:fishing_hook` entity along the look (add_entity)
//   bite     entity_event `fish_hook_hook` on the hook entity (the server's `fish_hook_bubble`, `fish_hook_tease` and
//            `fish_hook_position` come before it, as the fish swims up)
//   reel     the same click again: the catch flies to the body, its orbs spawn, the hook is removed (remove_entity);
//            one use of the rod
//
//   findFishSpot  pure: a standing cell on dry ground by open water from which a cast's hook, flown as the server flies it
//                 (castFlight), comes down in the water and floats where it is at least 2 deep and wide enough; nearest
//                 the point asked about. Its aim (yaw and pitch) is the cast's.
//   Fisher        one cast to the reel (cast, bite, reel) on the wire
//
// Track RF27 (Realm check 27: 9 of 9 casts dry at two small ponds and one lake bank, every cast in the water at two other
// stands of the same lake): the spot finder used to aim the look at a water cell 2 to 5 blocks off and check the
// straight line from the eye to it. The hook does not go there. Measured on BDS 1.26.65 (test/e2e/rf27-fish-cocoa.test.ts
// RF27_CASE=probe: casts at pitches -20 to 75 from a bank 0 to 3 blocks over a wide pool, the hook's own add_entity and
// move packets, one a tick):
//   - it is thrown from 1.24 over the feet (0.38 under the eye) and 0.15 ahead, whatever the pitch, and moves
//     2.63 x 0.91 blocks along the look in its first tick with 0.074 off its rise; each tick after, its speed is 0.91
//     of the last with 0.166 more fall (`HOOK_FLIGHT`: every position of the probe within 0.01);
//   - the tick after the one it enters the water in it moves 0.82 of that tick's way across, then half the last each
//     tick, below the surface, and floats up where it stops: from a bank 1 block over the surface it settled 12.8 blocks
//     out at pitch 0, 7.8 at pitch 20 (the look at a cell 4.5 off), 5.0 at 40 and 3.3 at 60;
//   - at pitch 75 it came down on the bank itself.
// So a look at a cell 4 to 5 blocks off sends the hook 3 or more blocks past it, and its path runs under the eye's
// straight line: from a bank 3.5 blocks back from a pond (the Realm's second pond stand) at pitch 19 it meets the bank's
// top 0.24 before the water; on the Realm's lake bank a grass block 1 high stood beside the stand on the water's side and
// the line from the eye passed over it. Now the flight is flown over the cells, a little short and a little long as well
// (`FLIGHT_SPREAD`, for a server that throws it a little otherwise), and the aim is the pitch and yaw whose hook comes
// down in the water clear of every block and floats where the water is 2 deep and goes on `FLOAT_MARGIN` round it.
import { silentLogger, type Logger } from '../../log.ts';
import type { ItemV4 } from '../../world/packets.ts';
import type { EntityInfo, ItemStack, Vec3 } from '../../world/types.ts';
import { EYE_HEIGHT, lookAngles } from '../dig/look.ts';
import { useItemTransaction } from '../survival/eat.ts';
import type { TerrainClass } from '../terrain/classify.ts';

export const FISH_ROD = 'fishing_rod';
/** The hook entity's type. */
export const FISH_HOOK = 'fishing_hook';
/** The water's top cell this many blocks under the feet at most (a cast from a bank; the probe flew casts from 4). */
export const FISH_DROP_MAX = 4;
/** A cast with no bite in this long is reeled in and cast again (ms). */
export const FISH_BITE_MS = 60_000;
/** The hook must come within this long of the cast (ms). */
const HOOK_MS = 3000;
/** This long after the cast the hook has landed: one not floating on water then is reeled in (ms). */
export const FISH_WATER_MS = 3000;
/** A bite the hand was away for (a hold) is lost this long after it (ms): the fish swims off. */
const BITE_LOST_MS = 1500;

/** The hook's flight as measured on BDS (the file comment): its throw over the feet, its speed and the ticks after. */
export const HOOK_FLIGHT = Object.freeze({ up: 1.242, ahead: 0.15, speed: 2.63, drag: 0.91, firstFall: 0.074, gravity: 0.166, entry: 0.82, waterDrag: 0.5 });
/** The flight is also flown this much slower and faster (another server's throw, a look the wire rounds). */
export const FLIGHT_SPREAD = 0.08;
/** Where the hook floats the water goes on this far round it (blocks, across), 2 deep. */
export const FLOAT_MARGIN = 0.7;
/** The pitches a cast may take (degrees down): steeper ones came down on the bank. */
export const CAST_PITCHES: readonly number[] = Object.freeze([-10, -5, 0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60]);
/** The hook comes down this far out at most (blocks across: pitch -10 from 4 over the water). */
export const CAST_REACH = 19;
/** A cast is chosen for this much deep water round where its hook floats (blocks), then to float about CAST_NEAR blocks out. */
export const CAST_ROOM = 1.45;
export const CAST_NEAR = 7;
/** The hook's half width (blocks): a block this near its path stops it. */
const HOOK_HALF = 0.15;

/** The cell classes the spot finder reads (skills/terrain/query.ts classAt). */
export type FishCells = (x: number, y: number, z: number) => (Pick<TerrainClass, 'liquid' | 'floor' | 'boxes' | 'danger'> & { name?: string }) | undefined;

/**
 * A cast's look (degrees, as player_auth_input's): `toward`, where the hook is meant to float; `from`, the eye it was
 * planned from (the body more than STAND_SLACK off it: the look is found again from where it is, aimFrom).
 */
export interface CastAim {
  yaw: number;
  pitch: number;
  toward?: Vec3;
  from?: Vec3;
}

/** The body this far (blocks, across) off the eye a cast was planned from: the look is found again. */
const STAND_SLACK = 0.25;

export interface FishSpot {
  /** The feet cell the bot stands in to cast. */
  stand: Vec3;
  /** The water surface cell the hook floats in. */
  water: Vec3;
  /** The cast's look from the stand's centre (Track RF27): the hook flown with it floats in `water`; none: the look at `water`'s top. */
  aim?: CastAim;
  /** Track RF62: the walk to the stand found by a bounded plan with no digging (blocks), when it was probed. */
  walk?: number;
}

const isWater = (c: ReturnType<FishCells>): boolean => c?.liquid === 'water';
const open = (c: ReturnType<FishCells>): boolean => !!c && c.liquid === undefined && c.boxes.length === 0 && !c.danger;

/** A point (block-local `lx` `ly` `lz`) inside one of a cell's boxes (a box the fakes give as no array: the whole cell). */
function inBoxes(c: NonNullable<ReturnType<FishCells>>, lx: number, ly: number, lz: number): boolean {
  for (const b of c.boxes as readonly unknown[]) {
    if (!Array.isArray(b)) return true;
    const [x0, y0, z0, x1, y1, z1] = b as number[];
    if (lx >= x0! && lx <= x1! && ly >= y0! && ly <= y1! && lz >= z0! && lz <= z1!) return true;
  }
  return false;
}

/** What the hook at `p` meets: water, a block (or an unknown cell), or nothing. */
function meets(cells: FishCells, p: Vec3, half = HOOK_HALF): 'water' | 'block' | undefined {
  const pts: [number, number, number][] = [
    [p.x, p.y, p.z],
    [p.x + half, p.y, p.z],
    [p.x - half, p.y, p.z],
    [p.x, p.y, p.z + half],
    [p.x, p.y, p.z - half],
    [p.x, p.y - half, p.z],
  ];
  let wet = false;
  let first = true;
  for (const [x, y, z] of pts) {
    const centre = first;
    first = false;
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const c = cells(bx, by, bz);
    if (!c) return 'block';
    if (c.liquid === 'water') {
      // (a water cell's surface is 8/9 up: over it the hook is still in the air)
      if (centre && y - by <= 0.9) wet = true;
      continue;
    }
    if (c.boxes.length > 0 && inBoxes(c, x - bx, y - by, z - bz)) return 'block';
  }
  return wet ? 'water' : undefined;
}

export interface HookFlight {
  /** It came down in the water, or on a block (or out of the known world, or nowhere in reach). */
  lands: 'water' | 'dry';
  /** Where it met the water or the block. */
  at: Vec3;
  /** Where it floats (in the water: after its glide under the surface). */
  settle: Vec3;
}

/**
 * The hook's flight from the eye `eye` with the look `yaw` `pitch` (degrees, as lookAngles gives them) over `cells`
 * (HOOK_FLIGHT; `speed`: a factor on its speed, the spread): where it comes down and where it floats. Its path is
 * looked along in steps of 0.2 at most, its middle and `half` to each side and under it (0: its middle alone, the line
 * BDS let a hook through 0.01 under a block's top on).
 */
export function castFlight(cells: FishCells, eye: Vec3, yaw: number, pitch: number, speed = 1, half = HOOK_HALF): HookFlight {
  const f = HOOK_FLIGHT;
  const yr = (yaw * Math.PI) / 180;
  const pr = (pitch * Math.PI) / 180;
  const hx = -Math.sin(yr);
  const hz = Math.cos(yr);
  const p = { x: eye.x + hx * f.ahead, y: eye.y - EYE_HEIGHT + f.up, z: eye.z + hz * f.ahead };
  const k = f.speed * speed * f.drag;
  const v = { x: hx * Math.cos(pr) * k, y: -Math.sin(pr) * k - f.firstFall, z: hz * Math.cos(pr) * k };
  if (meets(cells, p, half) === 'block') return { lands: 'dry', at: { ...p }, settle: { ...p } };
  for (let t = 0; t < 80; t++) {
    const n = Math.max(1, Math.ceil(Math.hypot(v.x, v.y, v.z) / 0.2));
    let wet = false;
    for (let i = 0; i < n; i++) {
      p.x += v.x / n;
      p.y += v.y / n;
      p.z += v.z / n;
      const m = meets(cells, p, half);
      if (m === 'block') return { lands: 'dry', at: { ...p }, settle: { ...p } };
      if (m === 'water') wet = true;
    }
    // (the tick it enters the water in it ends where it would in the air; the glide is from there)
    if (wet) return glide(cells, { ...p }, { x: v.x * f.entry, z: v.z * f.entry });
    v.x *= f.drag;
    v.z *= f.drag;
    v.y = v.y * f.drag - f.gravity;
    if (p.y < eye.y - 40) break;
  }
  return { lands: 'dry', at: { ...p }, settle: { ...p } };
}

/** The glide under the surface from where the hook is the tick it entered the water: on across until it stops or meets a bank or the bottom's rise. */
function glide(cells: FishCells, at: Vec3, v: { x: number; z: number }): HookFlight {
  // (it glides in the surface's cell or the one under it: the water's top over it)
  let y = Math.floor(at.y);
  while (isWater(cells(Math.floor(at.x), y + 1, Math.floor(at.z)))) y++;
  const deep = at.y < y;
  const p = { x: at.x, z: at.z };
  const through = (x: number, z: number): boolean => {
    for (const yy of deep ? [y, y - 1] : [y]) {
      const c = cells(Math.floor(x), yy, Math.floor(z));
      if (!c || (c.liquid !== 'water' && c.boxes.length > 0)) return false;
    }
    return true;
  };
  for (let t = 0; t < 40; t++) {
    const s = Math.hypot(v.x, v.z);
    if (s < 0.01) break;
    const n = Math.max(1, Math.ceil(s / 0.2));
    let stopped = false;
    for (let i = 0; i < n; i++) {
      const nx = p.x + v.x / n;
      const nz = p.z + v.z / n;
      if (!through(nx + Math.sign(v.x) * HOOK_HALF, nz + Math.sign(v.z) * HOOK_HALF)) {
        stopped = true;
        break;
      }
      p.x = nx;
      p.z = nz;
    }
    if (stopped) break;
    v.x *= HOOK_FLIGHT.waterDrag;
    v.z *= HOOK_FLIGHT.waterDrag;
  }
  return { lands: 'water', at, settle: { x: p.x, y: y + 0.9, z: p.z } };
}

/** A cell of open surface water 2 deep: water with air over it and water under it. */
function deepSurface(cells: FishCells, x: number, y: number, z: number): boolean {
  return isWater(cells(x, y, z)) && isWater(cells(x, y - 1, z)) && open(cells(x, y + 1, z));
}

/** The hook floats at `p` with deep surface water FLOAT_MARGIN round it (`margin`: another distance). */
export function floatsAt(cells: FishCells, p: Vec3, margin = FLOAT_MARGIN): boolean {
  const y = Math.floor(p.y);
  for (const [dx, dz] of [
    [0, 0],
    [margin, 0],
    [-margin, 0],
    [0, margin],
    [0, -margin],
    [margin * 0.7, margin * 0.7],
    [margin * 0.7, -margin * 0.7],
    [-margin * 0.7, margin * 0.7],
    [-margin * 0.7, -margin * 0.7],
  ] as const) {
    if (!deepSurface(cells, Math.floor(p.x + dx), y, Math.floor(p.z + dz))) return false;
  }
  return true;
}

/**
 * The cast from the stand `stand` (its feet cell; the eye over the cell's centre) whose hook comes down in the water and
 * floats in deep water FLOAT_MARGIN round it, flown at its speed and FLIGHT_SPREAD slower and faster: the look toward
 * each part of the water within CAST_REACH, the pitches CAST_PITCHES. Of those that do, the one whose hook floats with
 * the most water round it (to CAST_ROOM), then the one that floats nearest CAST_NEAR blocks out (a hook far off is
 * slow to see and its path long). `budget`: flights left for the search (counted down).
 */
export function planCast(cells: FishCells, stand: Vec3, surface: readonly Vec3[], budget: { flights: number }): { aim: CastAim; water: Vec3; room: number } | undefined {
  const eye = { x: stand.x + 0.5, y: stand.y + EYE_HEIGHT, z: stand.z + 0.5 };
  // the yaws toward the surface in reach, 5 degrees apart
  const yaws = new Set<number>();
  for (const w of surface) {
    if (w.y >= stand.y || w.y < stand.y - FISH_DROP_MAX) continue;
    const h = Math.hypot(w.x + 0.5 - eye.x, w.z + 0.5 - eye.z);
    if (h < 1.5 || h > CAST_REACH) continue;
    yaws.add(Math.round(lookAngles(eye, { x: w.x + 0.5, y: w.y, z: w.z + 0.5 }).yaw / 5) * 5);
  }
  let best: { aim: CastAim; water: Vec3; room: number; off: number } | undefined;
  for (const yaw of yaws) {
    for (const pitch of CAST_PITCHES) {
      if (budget.flights <= 0) return best;
      budget.flights--;
      const fl = castFlight(cells, eye, yaw, pitch);
      if (fl.lands !== 'water' || !floatsAt(cells, fl.settle)) continue;
      const room = roomAt(cells, fl.settle);
      const off = Math.abs(Math.hypot(fl.settle.x - eye.x, fl.settle.z - eye.z) - CAST_NEAR);
      if (best && (room < best.room || (room === best.room && off >= best.off))) continue;
      budget.flights -= 2;
      const ok = [1 - FLIGHT_SPREAD, 1 + FLIGHT_SPREAD].every((s) => {
        const v = castFlight(cells, eye, yaw, pitch, s);
        return v.lands === 'water' && floatsAt(cells, v.settle, FLOAT_MARGIN / 2);
      });
      if (!ok) continue;
      best = { aim: { yaw, pitch, toward: { ...fl.settle }, from: eye }, water: { x: Math.floor(fl.settle.x), y: Math.floor(fl.settle.y), z: Math.floor(fl.settle.z) }, room, off };
    }
  }
  return best;
}

/**
 * The look from the eye `eye` (the body off the stand's centre) whose hook floats nearest `toward` in deep water: the
 * yaw to it and the pitch of CAST_PITCHES (and halfway between) that does; undefined when none does.
 */
export function aimFrom(cells: FishCells, eye: Vec3, toward: Vec3): CastAim | undefined {
  const yaw = lookAngles(eye, toward).yaw;
  let best: { aim: CastAim; d: number } | undefined;
  for (let pitch = CAST_PITCHES[0]!; pitch <= CAST_PITCHES[CAST_PITCHES.length - 1]!; pitch += 2.5) {
    const fl = castFlight(cells, eye, yaw, pitch);
    if (fl.lands !== 'water' || !floatsAt(cells, fl.settle, FLOAT_MARGIN / 2)) continue;
    const d = Math.hypot(fl.settle.x - toward.x, fl.settle.z - toward.z);
    if (!best || d < best.d) best = { aim: { yaw, pitch, toward }, d };
  }
  return best?.aim;
}

/** How far the deep surface water goes on round `p` (blocks, to CAST_ROOM, in steps of a quarter). */
function roomAt(cells: FishCells, p: Vec3): number {
  let r = FLOAT_MARGIN;
  while (r + 0.25 <= CAST_ROOM && floatsAt(cells, p, r + 0.25)) r += 0.25;
  return r;
}

/** A water cell with open air over it (where a hook floats). */
function surface(cells: FishCells, x: number, y: number, z: number): boolean {
  return isWater(cells(x, y, z)) && open(cells(x, y + 1, z));
}

/** Open water: the cell and its 8 neighbours are surface cells. */
export function openWater(cells: FishCells, x: number, y: number, z: number): boolean {
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) if (!surface(cells, x + dx, y, z + dz)) return false;
  return true;
}

/** The hook at `p` floats on water (its cell or the one just under it is water). */
export function hookInWater(cells: FishCells, p: Vec3): boolean {
  const x = Math.floor(p.x);
  const z = Math.floor(p.z);
  return isWater(cells(x, Math.floor(p.y), z)) || isWater(cells(x, Math.floor(p.y - 0.3), z));
}

/** At most this many stands are tried by one search, and this many flights flown (a dry shore costs no more). */
const SPOT_STANDS = 48;
const SPOT_FLIGHTS = 12_000;
/** A stand is tried only this near (blocks across) a deep surface cell. */
const STAND_NEAR_WATER = 9;
/**
 * Track RF64: a stand whose cast found no way to the water passes over the stands this near it (blocks across, and 1 up
 * or down) for the rest of the search: they share its view of the water.
 */
export const STAND_FAIL_NEAR = 2;

/** Track RF64: what a search that found no stand saw: stands tried, and the deep water nearest the start. */
export interface FishSearchInfo {
  tried: number;
  water?: Vec3;
}

/**
 * A place to fish near `around`: a feet cell on solid ground (not in water, nothing over the head) from which a cast's
 * hook comes down in the water and floats in deep water (planCast), the surface at most FISH_DROP_MAX under the feet;
 * nearest `around` first. `r`: blocks round `around` searched. `skip`: stands not to offer (Track RF27: one whose casts
 * did not reach the water; the next one of the same water is offered instead). The water is found first (one pass over
 * the area), then the cells near it are tried as places to stand, nearest first; the cells read are kept for the search.
 */
export function findFishSpot(cells0: FishCells, around: Vec3, r: number, dy = 8, skip?: (stand: Vec3) => boolean): FishSpot | undefined {
  return findFishSpots(cells0, around, r, dy, skip, 1)[0];
}

/**
 * Track RF62: up to `max` places to fish near `around` (findFishSpot's rules), nearest first, one search: the caller ranks
 * them by the walk to each (chat/commands-fish.ts: a stand on a planter inside the owner's trapdoors was the nearest and no
 * walk reached it).
 */
export function findFishSpots(cells0: FishCells, around: Vec3, r: number, dy = 8, skip?: (stand: Vec3) => boolean, max = 1, info?: FishSearchInfo): FishSpot[] {
  const found: FishSpot[] = [];
  const memo = new Map<string, ReturnType<FishCells>>();
  const cells: FishCells = (x, y, z) => {
    const k = `${x},${y},${z}`;
    if (memo.has(k)) return memo.get(k);
    const c = cells0(x, y, z);
    memo.set(k, c);
    return c;
  };
  const ax = Math.floor(around.x);
  const ay = Math.floor(around.y);
  const az = Math.floor(around.z);
  const R = r + STAND_NEAR_WATER;
  // the deep surface cells (water 2 deep with open air over it) in reach of any standing cell (one pass, the cells read
  // once: the memo is for the flights)
  const W = 2 * R + 1;
  const idx = (x: number, z: number): number => (x - ax + R) * W + (z - az + R);
  const deep: Vec3[] = [];
  const far = new Int16Array(W * W).fill(32_000);
  for (let x = ax - R; x <= ax + R; x++) {
    for (let z = az - R; z <= az + R; z++) {
      let under = cells0(x, ay - dy - FISH_DROP_MAX - 1, z);
      let here = cells0(x, ay - dy - FISH_DROP_MAX, z);
      for (let y = ay - dy - FISH_DROP_MAX; y < ay + dy; y++) {
        const up = cells0(x, y + 1, z);
        if (isWater(here) && isWater(under) && open(up)) {
          deep.push({ x, y, z });
          far[idx(x, z)] = 0;
        }
        under = here;
        here = up;
      }
    }
  }
  if (deep.length === 0) return found;
  if (info) {
    let best = Infinity;
    for (const w of deep) {
      const dd = Math.hypot(w.x - ax, w.z - az);
      if (dd < best) {
        best = dd;
        info.water = { ...w };
      }
    }
  }
  // (how far each column is from deep water, in blocks across: two passes)
  for (let i = 0; i < W; i++)
    for (let j = 0; j < W; j++) {
      const k = i * W + j;
      if (i > 0) far[k] = Math.min(far[k]!, far[k - W]! + 1, j > 0 ? far[k - W - 1]! + 1 : 32_000, j < W - 1 ? far[k - W + 1]! + 1 : 32_000);
      if (j > 0) far[k] = Math.min(far[k]!, far[k - 1]! + 1);
    }
  for (let i = W - 1; i >= 0; i--)
    for (let j = W - 1; j >= 0; j--) {
      const k = i * W + j;
      if (i < W - 1) far[k] = Math.min(far[k]!, far[k + W]! + 1, j < W - 1 ? far[k + W + 1]! + 1 : 32_000, j > 0 ? far[k + W - 1]! + 1 : 32_000);
      if (j < W - 1) far[k] = Math.min(far[k]!, far[k + 1]! + 1);
    }
  // the standing cells near that water, nearest `around` first
  const stands: { p: Vec3; near: number }[] = [];
  for (let x = ax - r; x <= ax + r; x++) {
    for (let z = az - r; z <= az + r; z++) {
      if (Math.hypot(x - ax, z - az) > r || far[idx(x, z)]! > STAND_NEAR_WATER) continue;
      for (let y = ay - dy; y <= ay + dy; y++) {
        const floor = cells(x, y - 1, z);
        if (!floor?.floor || floor.liquid !== undefined || floor.danger || !open(cells(x, y, z)) || !open(cells(x, y + 1, z))) continue;
        const p = { x, y, z };
        if (skip?.(p)) continue;
        stands.push({ p, near: Math.hypot(x - ax, y - ay, z - az) });
      }
    }
  }
  stands.sort((a, b) => a.near - b.near);
  const budget = { flights: SPOT_FLIGHTS };
  let tried = 0;
  // Track RF64 (Realm check 60: `!fish` from the home point said `no open water within 32` with a pond 30 off: its 48
  // tries went to the nearer lawn cells by a narrow arm of the pond, all of whose casts failed): only a stand with water
  // in reach counts as a try, and a failed stand passes over the stands round it (STAND_FAIL_NEAR) uncounted
  const failed: Vec3[] = [];
  for (const s of stands) {
    if (tried >= SPOT_STANDS || budget.flights <= 0) break;
    if (failed.some((f) => Math.abs(f.x - s.p.x) <= STAND_FAIL_NEAR && Math.abs(f.z - s.p.z) <= STAND_FAIL_NEAR && Math.abs(f.y - s.p.y) <= 1)) continue;
    const surface = deep.filter((w) => w.y < s.p.y && w.y >= s.p.y - FISH_DROP_MAX && Math.hypot(w.x - s.p.x, w.z - s.p.z) <= CAST_REACH);
    if (surface.length === 0) continue;
    tried++;
    const plan = planCast(cells, s.p, surface, budget);
    if (plan) {
      found.push({ stand: s.p, water: plan.water, aim: plan.aim });
      if (found.length >= max) break;
    } else failed.push(s.p);
  }
  if (info) info.tried = tried;
  return found;
}

/** The rod to fish with: a carried rod with uses over `keep`, the most Lure then the most uses first (its slot), else undefined. */
export function rodSlot(slots: readonly (ItemStack | null)[], ok: (s: ItemStack) => boolean): number | undefined {
  let best: { i: number; left: number } | undefined;
  slots.slice(0, 36).forEach((s, i) => {
    if (s?.name !== FISH_ROD || !ok(s)) return;
    // Track RF12 (W4, W12): the rod with the most Lure first (it bites in a third of the time), then the least worn
    const lure = s.enchants?.find((e) => e.id === 24)?.lvl ?? 0;
    const left = 1000 * lure - (s.damage ?? 0);
    if (!best || left > best.left) best = { i, left };
  });
  return best?.i;
}

export interface FisherDeps {
  loop: { readonly state: { pos: Vec3 }; setCommand(c: { yaw?: number; pitch?: number }): void; waitTicks(n: number): Promise<void> };
  source: { queue(name: string, params: object): void; on(name: string, fn: (p: Record<string, unknown>) => void): () => void };
  inventory: { readonly slots: readonly (ItemStack | null)[]; readonly selected: number; rawItem(window: number, slot: number): ItemV4 | undefined };
  select(slot: number): void;
  entities(): ReadonlyMap<bigint, EntityInfo>;
  /** The cells, for the look whether the hook landed on water (none: not looked at). */
  cells?: FishCells;
  log?: Logger;
}

export interface CastResult {
  /** A fish bit and the rod was reeled in at the bite. */
  bite: boolean;
  /**
   * Why no bite: `no hook` (the cast threw none), `no bite` (FISH_BITE_MS), `not in the water` (the hook landed on dry
   * ground: reeled in), `the hook is gone`, `the hand left the rod` (a hold took the hand while the hook was out: the
   * server takes the hook in), `cancelled`, `the rod is gone`.
   */
  why?: string;
  /** Ms from the cast to the bite. */
  ms: number;
  /** Where the hook floated (a second after the cast). */
  hook?: Vec3;
  /** Track RF27: where it first stopped falling (came down on the water or a block), and where it was at the look whether it floats (FISH_WATER_MS), with the block there. */
  land?: Vec3;
  settle?: Vec3;
  on?: string;
}

/** `at 3.2 61.0 -4.5` (one decimal). */
export const fmtPos = (p: Vec3): string => `${p.x.toFixed(1)} ${p.y.toFixed(1)} ${p.z.toFixed(1)}`;

interface HookEvent {
  runtime_entity_id: bigint | number;
  event_id: string | number;
}

/** The wire of one cast (see the file comment). */
export class Fisher {
  private readonly d: FisherDeps;
  private readonly log: Logger;
  /** Casts and bites so far (the status, the tests). */
  readonly stats = { casts: 0, bites: 0, empty: 0, dry: 0 };
  /** A hook this fisher threw and could not reel in (the hand was away): the next cast reels it in first. */
  private out: bigint | undefined;

  constructor(d: FisherDeps) {
    this.d = d;
    this.log = d.log ?? silentLogger;
  }

  private eye(): Vec3 {
    const p = this.d.loop.state.pos;
    return { x: p.x, y: p.y + EYE_HEIGHT, z: p.z };
  }

  private use(slot: number): boolean {
    const raw = this.d.inventory.rawItem(0, slot);
    if (!raw) return false;
    this.d.source.queue('inventory_transaction', useItemTransaction({ hotbarSlot: slot, held: raw, eye: this.eye() }));
    return true;
  }

  /** The newest hook entity (the one this cast threw: none other is looked for). */
  private hook(before: ReadonlySet<bigint>): EntityInfo | undefined {
    for (const e of this.d.entities().values()) if (e.type.endsWith(FISH_HOOK) && !before.has(e.runtimeId)) return e;
    return undefined;
  }

  /**
   * One cast: the rod in hotbar slot `slot` selected, the look (`aim`: a spot's CastAim, its yaw taken to where the hook
   * is meant to float from where the body stands; a cell: at its top), the cast, the bite (or `maxMs`), the reel;
   * `afterReel` runs the tick after the reel (the Mending hold). A cast that threw no hook, or whose hook went before a
   * bite, is reeled in as it is.
   */
  async cast(slot: number, aim: Vec3 | CastAim, o: { cancelled: () => boolean; maxMs?: number; afterReel?: () => Promise<void> }): Promise<CastResult> {
    const loop = this.d.loop;
    const inv = this.d.inventory;
    const maxMs = o.maxMs ?? FISH_BITE_MS;
    if (inv.slots[slot]?.name !== FISH_ROD) return { bite: false, why: 'the rod is gone', ms: 0 };
    // the rod's slot is announced before every cast, selected or not: a server's equipment packet after the last reel
    // can move the model's selection where the server's did not move
    this.d.select(slot);
    const eye = this.eye();
    if ('pitch' in aim) {
      // the body off the eye the cast was planned from: the look again from where it is (the flight changes with it)
      const moved = aim.from !== undefined && Math.hypot(aim.from.x - eye.x, aim.from.z - eye.z) > STAND_SLACK;
      const again = moved && aim.toward && this.d.cells ? aimFrom(this.d.cells, eye, aim.toward) : undefined;
      if (moved) this.log.debug(`fish: the body ${Math.hypot(aim.from!.x - eye.x, aim.from!.z - eye.z).toFixed(2)} off the stand's centre: ${again ? `pitch ${again.pitch} now` : 'the planned look'}`);
      loop.setCommand(again ? { yaw: again.yaw, pitch: again.pitch } : { yaw: aim.yaw, pitch: aim.pitch });
    } else loop.setCommand(lookAngles(eye, { x: aim.x + 0.5, y: aim.y + 0.9, z: aim.z + 0.5 }));
    await loop.waitTicks(3);
    if (this.out !== undefined && this.d.entities().has(this.out)) {
      // a hook left out while the hand was away: this use reels it in
      this.use(slot);
      await loop.waitTicks(5);
    }
    this.out = undefined;
    const before = new Set<bigint>();
    for (const e of this.d.entities().values()) if (e.type.endsWith(FISH_HOOK)) before.add(e.runtimeId);
    let bitten: bigint | undefined;
    let bitAt = 0;
    const off = this.d.source.on('entity_event', (raw) => {
      const p = raw as unknown as HookEvent;
      if (String(p.event_id) === 'fish_hook_hook') {
        bitten = BigInt(p.runtime_entity_id);
        bitAt = Date.now();
      }
    });
    const t0 = Date.now();
    const hand = (): boolean => inv.selected === slot && inv.slots[slot]?.name === FISH_ROD;
    try {
      if (!this.use(slot)) return { bite: false, why: 'the rod is gone', ms: 0 };
      this.stats.casts++;
      let h: EntityInfo | undefined;
      while (!h && Date.now() - t0 < HOOK_MS) {
        await loop.waitTicks(1);
        h = this.hook(before);
      }
      if (!h) return { bite: false, why: 'no hook', ms: Date.now() - t0 };
      const id = h.runtimeId;
      let at: Vec3 | undefined;
      let looked = false;
      // Track RF27: where it came down (the first water it met, or where it stopped) and where it was at the look
      let land: Vec3 | undefined;
      let settle: Vec3 | undefined;
      let on: string | undefined;
      let prev = { ...h.pos };
      const where = (): Partial<CastResult> => ({ ...(at ? { hook: at } : {}), ...(land ? { land } : {}), ...(settle ? { settle } : {}), ...(on ? { on } : {}) });
      /** The hand left the rod during the cast (a hold of the watcher's): the server takes the hook in. */
      let left = false;
      for (;;) {
        await loop.waitTicks(1);
        const ms = Date.now() - t0;
        if (at === undefined && ms >= 1000) at = { ...(this.d.entities().get(id)?.pos ?? h.pos) };
        const now = this.d.entities().get(id)?.pos;
        if (now && !land) {
          const c = this.d.cells?.(Math.floor(now.x), Math.floor(now.y), Math.floor(now.z));
          if (c?.liquid === 'water' || Math.hypot(now.x - prev.x, now.y - prev.y, now.z - prev.z) < 0.03) land = { ...now };
        }
        if (now) prev = { ...now };
        if (bitten !== undefined && bitten !== id) bitten = undefined; // another's hook
        if (bitten === id && hand()) break;
        // (a hold has the hand: measured on BDS, the server takes the hook in as the hand leaves the rod; a bite the hand
        // was away for is lost after a moment)
        if (!hand()) left = true;
        if (bitten === id && Date.now() - bitAt > BITE_LOST_MS) bitten = undefined;
        if (o.cancelled()) {
          this.reel(slot, id);
          return { bite: false, why: 'cancelled', ms, ...where() };
        }
        if (!this.d.entities().has(id)) return { bite: false, why: left ? 'the hand left the rod' : 'the hook is gone', ms, ...where() };
        if (inv.slots[slot]?.name !== FISH_ROD) {
          this.out = id;
          return { bite: false, why: 'the rod is gone', ms, ...where() };
        }
        if (!looked && ms >= FISH_WATER_MS && this.d.cells) {
          looked = true;
          const p = this.d.entities().get(id)?.pos;
          if (p) {
            settle = { ...p };
            const c = this.d.cells(Math.floor(p.x), Math.floor(p.y - 0.3), Math.floor(p.z));
            on = c?.liquid ?? c?.name ?? (c && c.boxes.length > 0 ? 'a block' : 'air');
          }
          if (p && !hookInWater(this.d.cells, p)) {
            this.reel(slot, id);
            this.stats.dry++;
            return { bite: false, why: 'not in the water', ms, ...where(), hook: { ...p } };
          }
        }
        if (ms > maxMs) {
          this.reel(slot, id);
          this.stats.empty++;
          return { bite: false, why: 'no bite', ms, ...where() };
        }
      }
      this.reel(slot, id);
      this.stats.bites++;
      if (o.afterReel) {
        await loop.waitTicks(1);
        await o.afterReel();
      }
      return { bite: true, ms: bitAt - t0, ...where() };
    } finally {
      off();
    }
  }

  /** The reel: the rod's use, when the hand holds it; else the hook is left for the next cast to reel in. */
  private reel(slot: number, id: bigint): void {
    if (this.d.inventory.slots[slot]?.name === FISH_ROD && this.d.inventory.selected === slot) this.use(slot);
    else {
      this.out = id;
      this.log.info('fish: the rod is not in the hand to reel in (the next cast reels the hook in)');
    }
  }
}
