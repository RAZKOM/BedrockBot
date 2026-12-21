// The bow (docs/dev/pve.md "The bow", decision 0172): the arrow's flight as the server flies it, the aim with the drop
// and the target's motion, the line of fire (blocks and bystanders), the bow and the arrows carried, the shooter (draw,
// aim, release, hits counted) and the rule for when the bow is the better weapon (bowTarget). `mobBow` turns it on.
import type { EntityInfo, ItemStack, Vec3 } from '../../world/types.ts';
import type { ItemV4 } from '../../world/packets.ts';
import type { Logger } from '../../log.ts';
import { yawTowards, angleDiff } from '../nav/follower.ts';
import { ARCHER_TYPES, bareType, entityFeet, entitySize, isCreeper, isFlying, isPlayerEntity, type MobTracker } from './hostiles.ts';
import type { GridLike } from './targeting.ts';
import { releaseItemTransaction, useItemTransaction } from '../survival/eat.ts';
import { wireItemOf } from '../place/place.ts';
import { durabilityLeft, maxDurability } from '../survival/tools.ts';
import { ARROW_KEEP } from '../inventory/junk.ts';

/** The arrow's flight (measured on BDS: docs/dev/pve.md "The bow"). */
export interface ArrowModel {
  /** speed at the spawn of a full draw, blocks a tick */
  speed: number;
  /** taken off the vertical speed every tick */
  gravity: number;
  /** the speed kept every tick */
  drag: number;
  /** the arrow spawns this far over the eye (negative: under) */
  spawnDy: number;
  /** the speed kept every tick in water (Track BW2); undefined: water is not modelled (air everywhere) */
  waterDrag?: number;
}

/**
 * Bedrock's arrow, measured on BDS 1.26.60 (bow-probe `draw`, 30 shots at pitch 0 and -30): it spawns 0.1 under the eye
 * with the view's direction at the draw's speed; each tick it moves by its speed, then keeps 0.99 of it and loses 0.05
 * of the vertical (fitted on every tick of every path: drag 0.989 to 0.992, gravity 0.0494 to 0.0506). In water it keeps
 * WATER_DRAG of its speed a tick (bow-probe `water`, Track BW2).
 */
export const WATER_DRAG = 0.6;
export const ARROW_MODEL: ArrowModel = { speed: 3.0, gravity: 0.05, drag: 0.99, spawnDy: -0.1, waterDrag: WATER_DRAG };

/** The arrow at `p` is in water: the grid's water cell, under its surface (full under more water) (Track BW2). */
export function inWater(grid: GridLike | undefined, p: Vec3): boolean {
  if (!grid) return false;
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  const z = Math.floor(p.z);
  const c = grid.cls(x, y, z);
  if (c?.liquid !== 'water') return false;
  return p.y - y <= c.liquidHeight + 1e-6 || grid.cls(x, y + 1, z)?.liquid === 'water';
}

/** the part of the step from `a` to `b` in water (Track BW2: 4 points along it). */
function wetPart(grid: GridLike | undefined, a: Vec3, b: Vec3): number {
  let n = 0;
  for (let i = 1; i <= 4; i++) {
    const f = i / 4;
    if (inWater(grid, { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, z: a.z + (b.z - a.z) * f })) n++;
  }
  return n / 4;
}

/** a draw of this many ticks or more is a full one (the server's use count; measured: 20, 22, 25, 30 and 40 all 3.0). */
export const FULL_DRAW = 20;
/** the crossbow's bolt (measured: 3.12 to 3.17 at the spawn), the ticks its load takes (the server's use count: 25). */
export const BOLT_SPEED = 3.15;
export const CROSSBOW_LOAD = 25;

/**
 * the arrow's speed (blocks a tick) of a draw the server counted `ticks` long: 3 x (f^2 + 2f) / 3 with f = ticks / 20, at
 * most 3; under 0.1 of the full power no arrow (measured: 2 ticks none, 3 ticks 0.32, 4 0.44, 7 0.82, 8 0.96, 10 1.25).
 */
export function bowSpeed(ticks: number): number {
  const f = Math.max(0, ticks) / FULL_DRAW;
  const power = Math.min(1, (f * f + 2 * f) / 3);
  return power < 0.1 ? 0 : 3 * power;
}

const D2R = Math.PI / 180;

/** The way yaw / pitch (Bedrock degrees: yaw 0 = +z, 90 = -x; pitch +90 = straight down) point, as a unit vector. */
export function viewDir(yaw: number, pitch: number): Vec3 {
  const cp = Math.cos(pitch * D2R);
  return { x: -Math.sin(yaw * D2R) * cp, y: -Math.sin(pitch * D2R), z: Math.cos(yaw * D2R) * cp };
}

/**
 * The arrow's place each tick after the spawn: it moves by its speed, then the speed keeps `drag` (`waterDrag` where it
 * is in water, with a `grid`: Track BW2) and loses `gravity` (the order measured). `ticks` + 1 points, the spawn first.
 */
export function flight(model: ArrowModel, eye: Vec3, yaw: number, pitch: number, speed: number, ticks: number, grid?: GridLike): Vec3[] {
  const d = viewDir(yaw, pitch);
  let p = { x: eye.x, y: eye.y + model.spawnDy, z: eye.z };
  let v = { x: d.x * speed, y: d.y * speed, z: d.z * speed };
  const out = [p];
  for (let i = 0; i < ticks; i++) {
    p = { x: p.x + v.x, y: p.y + v.y, z: p.z + v.z };
    const k = model.waterDrag !== undefined && inWater(grid, p) ? model.waterDrag : model.drag;
    v = { x: v.x * k, y: v.y * k - model.gravity, z: v.z * k };
    out.push(p);
  }
  return out;
}

/**
 * Track BW2: where an arrow shot at `pitch` along `yaw` is when it has flown `dist` level blocks, with the water on its
 * way (`grid`): the height over the spawn, the ticks, its speed there and the blocks it flew in water. undefined when it
 * never gets there (it stops in the water, falls below `floor`, 200 ticks).
 */
export function throughAt(model: ArrowModel, eye: Vec3, yaw: number, pitch: number, speed: number, dist: number, grid: GridLike | undefined, floor = -64): { dy: number; ticks: number; speed: number; wet: number } | undefined {
  const d = viewDir(yaw, pitch);
  const s = { x: eye.x, y: eye.y + model.spawnDy, z: eye.z };
  let p = s;
  let v = { x: d.x * speed, y: d.y * speed, z: d.z * speed };
  let h = 0;
  let wet = 0;
  for (let t = 0; t < 200; t++) {
    const q = { x: p.x + v.x, y: p.y + v.y, z: p.z + v.z };
    const h2 = Math.hypot(q.x - s.x, q.z - s.z);
    const w = model.waterDrag !== undefined && inWater(grid, q);
    const step = Math.hypot(v.x, v.y, v.z);
    if (h2 >= dist) {
      const f = h2 - h > 1e-9 ? (dist - h) / (h2 - h) : 0;
      const end = { x: p.x + (q.x - p.x) * f, y: p.y + (q.y - p.y) * f, z: p.z + (q.z - p.z) * f };
      return { dy: end.y - s.y, ticks: t + f, speed: step, wet: wet + (model.waterDrag !== undefined ? step * f * wetPart(grid, p, end) : 0) };
    }
    if (model.waterDrag !== undefined) wet += step * wetPart(grid, p, q);
    if (Math.hypot(v.x, v.z) < 0.02 || q.y - s.y < floor) return undefined;
    h = h2;
    p = q;
    const k = w ? model.waterDrag! : model.drag;
    v = { x: v.x * k, y: v.y * k - model.gravity, z: v.z * k };
  }
  return undefined;
}

/**
 * The height (over the spawn) an arrow shot at `pitch` has where it has flown `dist` level blocks, and the ticks it took
 * (fractional); undefined when it never gets there (it falls below `floor` first, or 200 ticks).
 */
export function heightAt(model: ArrowModel, pitch: number, speed: number, dist: number, floor = -64): { dy: number; ticks: number } | undefined {
  const c = Math.cos(pitch * D2R);
  let h = 0;
  let y = 0;
  let vh = c * speed;
  let vy = -Math.sin(pitch * D2R) * speed;
  for (let t = 0; t < 200; t++) {
    const h2 = h + vh;
    const y2 = y + vy;
    if (h2 >= dist) {
      const f = vh > 1e-9 ? (dist - h) / vh : 0;
      return { dy: y + (y2 - y) * f, ticks: t + f };
    }
    h = h2;
    y = y2;
    if (y < floor) return undefined;
    vh *= model.drag;
    vy = vy * model.drag - model.gravity;
  }
  return undefined;
}

/** The highest pitch upward the aim takes (the low arc's limit: beyond it the arrow lands nearer again). */
const PITCH_UP = -45;
const PITCH_DOWN = 85;

/**
 * The pitch (low arc) that puts an arrow of `speed` `dy` over (under) its spawn at `dist` level blocks, and its flight
 * ticks; undefined when out of range.
 */
export function solvePitch(model: ArrowModel, dist: number, dy: number, speed: number): { pitch: number; ticks: number } | undefined {
  if (dist < 0.3) return { pitch: dy > 0 ? -89 : 89, ticks: Math.abs(dy) / speed };
  const floor = Math.min(dy, 0) - 64;
  const at = (p: number): number | undefined => heightAt(model, p, speed, dist, floor)?.dy;
  const top = at(PITCH_UP);
  if (top === undefined || top < dy) return undefined; // too far even at the best angle
  let lo = PITCH_UP; // too high (or on the mark)
  let hi = PITCH_DOWN;
  const bottom = at(hi);
  if (bottom !== undefined && bottom > dy) return undefined; // under the feet, closer than any arc reaches down
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    const h = at(mid);
    if (h !== undefined && h >= dy) lo = mid;
    else hi = mid;
  }
  const r = heightAt(model, lo, speed, dist, floor);
  return r ? { pitch: lo, ticks: r.ticks } : undefined;
}

/** Where on a mob the aim goes: the middle of its box. */
export function bodyPoint(e: Pick<EntityInfo, 'type' | 'pos' | 'username'>): Vec3 {
  const f = entityFeet(e);
  return { x: f.x, y: f.y + entitySize(e.type).h * 0.5, z: f.z };
}

export interface AimTarget {
  type: string;
  /** the position as the server sends it (the feet for a mob) */
  pos: Vec3;
  /** blocks a tick (TargetTrack) */
  vel: Vec3;
  username?: string;
}

export interface Aim {
  yaw: number;
  pitch: number;
  /** flight ticks to the point */
  ticks: number;
  /** where the arrow is aimed to meet the target (the body's middle then) */
  point: Vec3;
  /** level blocks to the point */
  dist: number;
  /** Track BW2: the blocks it flies in water to the point (undefined or 0: none) and its speed there (blocks a tick) */
  wet?: number;
  arrive?: number;
}

/**
 * ticks between the aim and the arrow's spawn: the release goes out before the tick's input and the server spawns the
 * arrow on its next tick (the probe: the spawn 0 to 1 tick after the release's tick).
 */
export const RELEASE_LAG = 2;

/**
 * The aim at a target: the body's middle where it will be when the arrow arrives (its level motion carried on for the
 * flight's ticks and RELEASE_LAG; the vertical motion only for a flyer: a mob on the ground stays on it), the low arc for
 * the drop. `charge` 0..1 scales the speed. undefined: out of range.
 */
export function aimAt(model: ArrowModel, eye: Vec3, t: AimTarget, charge = 1, lag = RELEASE_LAG, grid?: GridLike): Aim | undefined {
  const speed = model.speed * Math.max(0, Math.min(1, charge));
  if (speed <= 0) return undefined;
  const base = bodyPoint(t);
  const spawn = { x: eye.x, y: eye.y + model.spawnDy, z: eye.z };
  const fly = isFlying(t.type);
  let ticks = 0;
  let best: Aim | undefined;
  for (let i = 0; i < 4; i++) {
    const lead = ticks + lag;
    const p = { x: base.x + t.vel.x * lead, y: base.y + (fly ? t.vel.y * lead : 0), z: base.z + t.vel.z * lead };
    const dx = p.x - spawn.x;
    const dz = p.z - spawn.z;
    const dist = Math.hypot(dx, dz);
    const s = solvePitch(model, dist, p.y - spawn.y, speed);
    if (!s) return best;
    best = { yaw: dist > 1e-6 ? yawTowards(dx, dz) : 0, pitch: s.pitch, ticks: s.ticks, point: p, dist };
    if (Math.abs(s.ticks - ticks) < 0.25) break;
    ticks = s.ticks;
  }
  // Track BW2: water on the way slows the arrow (RC17: drowned 15 to 27 off in water, 9 hits in 119 shots aimed as in
  // air): the aim again through it, with where it gets to and how fast
  if (!best || !grid || model.waterDrag === undefined || !wetWay(model, eye, best, speed, grid)) return best;
  // (no arc gets there through the water: the air aim, marked as one the water stops: wetShot)
  return aimThrough(model, eye, t, speed, lag, grid) ?? { ...best, wet: Infinity, arrive: 0 };
}

/** an air aim's arrow meets water before its point (the tick points, and the point itself). */
function wetWay(model: ArrowModel, eye: Vec3, a: Aim, speed: number, grid: GridLike): boolean {
  if (inWater(grid, a.point)) return true;
  const pts = flight(model, eye, a.yaw, a.pitch, speed, Math.ceil(a.ticks)); // (no grid: the air path)
  return pts.some((p) => Math.hypot(p.x - eye.x, p.z - eye.z) <= a.dist && inWater(grid, p));
}

/** an aim through water may pass over the body's middle by up to half its height less this (blocks). */
const WET_AIM_TOL = 0.15;

/** aimAt's lead and low arc with the water on the way (throughAt): undefined when no arc gets there. */
function aimThrough(model: ArrowModel, eye: Vec3, t: AimTarget, speed: number, lag: number, grid: GridLike): Aim | undefined {
  const base = bodyPoint(t);
  const spawn = { x: eye.x, y: eye.y + model.spawnDy, z: eye.z };
  const fly = isFlying(t.type);
  let ticks = 0;
  let best: Aim | undefined;
  for (let i = 0; i < 4; i++) {
    const lead = ticks + lag;
    const p = { x: base.x + t.vel.x * lead, y: base.y + (fly ? t.vel.y * lead : 0), z: base.z + t.vel.z * lead };
    const dx = p.x - spawn.x;
    const dz = p.z - spawn.z;
    const dist = Math.hypot(dx, dz);
    const yaw = dist > 1e-6 ? yawTowards(dx, dz) : 0;
    const dy = p.y - spawn.y;
    const at = (pitch: number) => throughAt(model, eye, yaw, pitch, speed, dist, grid, Math.min(dy, 0) - 64);
    const top = at(PITCH_UP);
    if (!top || top.dy < dy) return best;
    let lo = PITCH_UP;
    let hi = PITCH_DOWN;
    const bottom = at(hi);
    if (bottom && bottom.dy > dy) return best;
    for (let k = 0; k < 30; k++) {
      const mid = (lo + hi) / 2;
      const r = at(mid);
      if (r && r.dy >= dy) lo = mid;
      else hi = mid;
    }
    const r = at(lo);
    // (an arc that only just gets that far, over the body's top, is none: the water stops the arrow first; one that
    // gets there over the middle still meets the body: the probe's drowned 1 under the surface, 10 off, hit 2 of 2)
    if (!r || r.dy - dy > entitySize(t.type).h / 2 - WET_AIM_TOL) return best;
    best = { yaw, pitch: lo, ticks: r.ticks, point: p, dist, wet: r.wet, arrive: r.speed };
    if (Math.abs(r.ticks - ticks) < 0.25) break;
    ticks = r.ticks;
  }
  return best;
}

/** A mob's motion from its last positions (the server's moves; `vel` from set_entity_motion is only the knockback). */
export class TargetTrack {
  private readonly pts = new Map<bigint, Vec3[]>();
  /** note every mob's place once a tick. */
  note(entities: Iterable<EntityInfo>, ids?: ReadonlySet<bigint>): void {
    for (const e of entities) {
      if (ids && !ids.has(e.runtimeId)) continue;
      let a = this.pts.get(e.runtimeId);
      if (!a) this.pts.set(e.runtimeId, (a = []));
      a.push({ x: e.pos.x, y: e.pos.y, z: e.pos.z });
      if (a.length > TRACK_TICKS + 1) a.shift();
    }
    if (this.pts.size > 256) this.pts.delete(this.pts.keys().next().value!);
  }
  /** blocks a tick over the last TRACK_TICKS ticks noted (0 while fewer are known). */
  vel(id: bigint): Vec3 {
    const a = this.pts.get(id);
    if (!a || a.length < 3) return { x: 0, y: 0, z: 0 };
    const n = a.length - 1;
    const p = a[n]!;
    const q = a[0]!;
    return { x: (p.x - q.x) / n, y: (p.y - q.y) / n, z: (p.z - q.z) / n };
  }
  forget(id: bigint): void {
    this.pts.delete(id);
  }
}

/** the ticks a mob's motion is averaged over. */
export const TRACK_TICKS = 5;

// ---- the line of fire ----------------------------------------------------------------------------

/** Blocks with no collision box that an arrow still hits (Track BW2): an item frame (a chest's label) is never shot. */
const ARROW_HITS_NAMES = new Set(['frame', 'glow_frame']);

/** An arrow stops in any block with a collision box where it passes (a slab, a fence, glass, leaves), and in an item frame. */
export function arrowStops(grid: GridLike, p: Vec3): boolean {
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  const z = Math.floor(p.z);
  const c = grid.cls(x, y, z);
  if (c && ARROW_HITS_NAMES.has(c.name)) return true;
  if (!c || c.boxes.length === 0) return false;
  const lx = p.x - x;
  const ly = p.y - y;
  const lz = p.z - z;
  const m = 0.05;
  return c.boxes.some((b) => lx >= b[0] - m && lx <= b[3] + m && ly >= b[1] - m && ly <= b[4] + m && lz >= b[2] - m && lz <= b[5] + m);
}

/**
 * Track BW3: a point of the path this near a block's collision box, in any cell round it, is a stop before the target
 * (arrowStops looks only in the point's own cell, so a path 0.04 over a pillar's top edge passed: RC18, 3 misses in a row
 * at a zombie on a pillar's top 13.2 off). Measured on bds-pve (bow-probe `edge`: a held zombie on a pillar's top 11 to
 * 12 off, the path's least distance to the top's near edge): 0.07 and more hit 15 of 15, 0.05 missed 3 of 3 (the arrow
 * in the edge), 0.02 hit 2 of 3, 0 missed 3 of 3; the arrows' own spread was about 0.1 at 12 blocks. Twice the least that
 * held, for the spread and the release's slack (AIM_SLACK).
 */
export const ARROW_CLEAR = 0.15;

/** Track BW3: a point within `clear` of a collision box in any cell round it (an item frame's cell counts whole). */
export function arrowNear(grid: GridLike, p: Vec3, clear: number): boolean {
  for (let x = Math.floor(p.x - clear); x <= Math.floor(p.x + clear); x++) {
    for (let y = Math.floor(p.y - clear); y <= Math.floor(p.y + clear); y++) {
      for (let z = Math.floor(p.z - clear); z <= Math.floor(p.z + clear); z++) {
        const c = grid.cls(x, y, z);
        if (!c) continue;
        const lx = p.x - x;
        const ly = p.y - y;
        const lz = p.z - z;
        if (ARROW_HITS_NAMES.has(c.name) && lx >= 0 && lx <= 1 && ly >= 0 && ly <= 1 && lz >= 0 && lz <= 1) return true;
        for (const b of c.boxes) {
          const ox = Math.max(b[0] - lx, 0, lx - b[3]);
          const oy = Math.max(b[1] - ly, 0, ly - b[4]);
          const oz = Math.max(b[2] - lz, 0, lz - b[5]);
          if (ox * ox + oy * oy + oz * oz <= clear * clear) return true;
        }
      }
    }
  }
  return false;
}

/**
 * The arrow's path for an aim, points at most 0.25 apart: to the point aimed at (`to`), then on for `over` level blocks
 * (a miss flies on), both ending where it meets a block. `stop` is set when a block stops it before the point, or (Track
 * BW3) when it passes within `clear` of one there (the body's own BODY_SLACK and the bow's first CLEAR_FROM aside). The
 * water on its way slows it (the grid's, Track BW2).
 */
export function arrowPath(model: ArrowModel, eye: Vec3, aim: Pick<Aim, 'yaw' | 'pitch' | 'dist'>, speed: number, grid: GridLike | undefined, over = OVERSHOOT, clear = ARROW_CLEAR): { to: Vec3[]; over: Vec3[]; stop?: Vec3 } {
  const ticks = Math.min(200, Math.ceil((aim.dist + over) / Math.max(0.3, speed * 0.6)) + 4);
  const pts = flight(model, eye, aim.yaw, aim.pitch, speed, ticks, grid);
  const spawn = pts[0]!;
  const to: Vec3[] = [];
  const beyond: Vec3[] = [];
  let low = spawn.y;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) / 0.25));
    for (let k = i === 0 ? 0 : 1; k <= n; k++) {
      const p = { x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n, z: a.z + ((b.z - a.z) * k) / n };
      const h = Math.hypot(p.x - spawn.x, p.z - spawn.z);
      if (h > aim.dist + over) return { to, over: beyond };
      if (h <= aim.dist) low = Math.min(low, p.y);
      else if (p.y < low - MISS_DROP) return { to, over: beyond }; // (Track RF63: down past any ground near the line)
      if (grid && arrowStops(grid, p)) return h < aim.dist - BODY_SLACK ? { to, over: beyond, stop: p } : { to, over: beyond };
      if (grid && clear > 0 && h > CLEAR_FROM && h < aim.dist - BODY_SLACK && arrowNear(grid, p, clear)) return { to, over: beyond, stop: p };
      (h <= aim.dist ? to : beyond).push(p);
    }
  }
  return { to, over: beyond };
}

/**
 * a miss is followed this many level blocks past the target, or until it meets a block or falls MISS_DROP under its
 * lowest point so far (who stands there is in the line too). Track RF63: 16 before; a miss at a flying mob comes down
 * far past that (ARROW_MODEL), and on the Realm a pen about 38 blocks behind such a shot lost a chicken that night (its
 * cause not in the log): a pen animal anywhere under the miss's path is a bystander.
 */
export const OVERSHOOT = 64;
/** Track RF63: a followed miss ends this far under the lowest point of its path so far (blocks; no grid: no ground). */
export const MISS_DROP = 8;
/** a block this close before the aim point is the target's own cell edge (a mob against a wall), not a stop. */
const BODY_SLACK = 0.6;
/**
 * Track BW3: the clearance is not asked this near the bow (level blocks): the arrow is there before the aim's slack has
 * grown, and a bot at a wall or under a low roof shoots past it as before.
 */
const CLEAR_FROM = 1;
/** the room kept round a player along the line (blocks, to the body's axis). */
export const PLAYER_MARGIN = 2;
/** the room kept round any other bystander (to its box's side). */
export const BYSTANDER_MARGIN = 1;

/** The distance from p to the body's vertical axis segment (feet to the top). */
function bodyDist(p: Vec3, feet: Vec3, h: number): number {
  const y = Math.max(feet.y, Math.min(feet.y + h, p.y));
  return Math.hypot(p.x - feet.x, p.y - y, p.z - feet.z);
}

/**
 * Track BW2: what an arrow flies through or never harms: dropped items, orbs, projectiles, clouds, lightning, fangs, falling
 * blocks, lit TNT. Every other entity that is no threat is a bystander (an armour stand, a painting, a cart, a boat and
 * whoever rides it, an end crystal: RC17 shot through an armour stand and broke it).
 */
const ARROW_PASSES: ReadonlySet<string> = new Set(['item', 'xp_orb', 'arrow', 'thrown_trident', 'snowball', 'egg', 'ender_pearl', 'fireball', 'small_fireball', 'wind_charge_projectile', 'breeze_wind_charge_projectile', 'splash_potion', 'lingering_potion', 'xp_bottle', 'fishing_hook', 'lightning_bolt', 'area_effect_cloud', 'evocation_fang', 'shulker_bullet', 'wither_skull', 'wither_skull_dangerous', 'llama_spit', 'dragon_fireball', 'eye_of_ender_signal', 'fireworks_rocket', 'falling_block', 'tnt']);

/** the box of a thing that is no mob (Bedrock's sizes; a painting's place is its middle, up to 4 wide: 2 kept round it). */
function thingBox(e: EntityInfo): { feet: Vec3; w: number; h: number } | undefined {
  const t = bareType(e.type);
  if (t === 'painting') return { feet: { x: e.pos.x, y: e.pos.y - 1, z: e.pos.z }, w: 2, h: 2 };
  if (t === 'armor_stand') return { feet: e.pos, w: 0.5, h: 1.975 };
  if (t === 'leash_knot') return { feet: e.pos, w: 0.375, h: 0.5 };
  if (t === 'ender_crystal') return { feet: e.pos, w: 2, h: 2 };
  if (t === 'boat' || t === 'chest_boat' || t.endsWith('_boat')) return { feet: e.pos, w: 1.4, h: 0.455 };
  if (t === 'minecart' || t.endsWith('_minecart')) return { feet: e.pos, w: 0.98, h: 0.7 };
  return undefined;
}

/**
 * Who an arrow on this path could hit that must never be hit: any player (the owner too), any mob that is no threat
 * (`threat`: a hostile, or a neutral one that targets or hit the bot): a pet, a villager, an iron golem, a passive mob, a
 * neutral mob that leaves the bot alone; and any other entity an arrow would hit (Track BW2: an armour stand, a painting,
 * a cart, a boat). Items, orbs and projectiles are none (ARROW_PASSES). The first found, or undefined.
 */
export function bystander(points: readonly Vec3[], entities: Iterable<EntityInfo>, o: { self: bigint; target: bigint; threat: (e: EntityInfo) => boolean }): EntityInfo | undefined {
  if (points.length === 0) return undefined;
  let lo = { x: Infinity, y: Infinity, z: Infinity };
  let hi = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (const p of points) {
    lo = { x: Math.min(lo.x, p.x), y: Math.min(lo.y, p.y), z: Math.min(lo.z, p.z) };
    hi = { x: Math.max(hi.x, p.x), y: Math.max(hi.y, p.y), z: Math.max(hi.z, p.z) };
  }
  for (const e of entities) {
    if (e.runtimeId === o.self || e.runtimeId === o.target) continue;
    const player = isPlayerEntity(e);
    if (!player && (ARROW_PASSES.has(bareType(e.type)) || o.threat(e))) continue;
    const thing = player ? undefined : thingBox(e);
    const f = thing?.feet ?? entityFeet(e);
    const size = thing ?? entitySize(e.type);
    const margin = player ? PLAYER_MARGIN : BYSTANDER_MARGIN + size.w / 2;
    if (f.x < lo.x - margin || f.x > hi.x + margin || f.z < lo.z - margin || f.z > hi.z + margin || f.y > hi.y + margin || f.y + size.h < lo.y - margin) continue;
    for (const p of points) if (bodyDist(p, f, size.h) <= margin) return e;
  }
  return undefined;
}

// ---- the bow and the arrows ----------------------------------------------------------------------

const bare = (n: string): string => (n.startsWith('minecraft:') ? n.slice(10) : n);

/** Bedrock enchantment ids (the item's `ench` list). */
export const ENCH_POWER = 19;
export const ENCH_INFINITY = 22;

const level = (it: Pick<ItemStack, 'enchants'>, id: number): number => {
  const e = it.enchants?.find((x) => x.id === id);
  return e ? ((e as { lvl?: number }).lvl ?? 1) : 0;
};

/** Infinity: a shot takes no arrow (one must still be carried; measured with the probe's `ammo` case). */
export function hasInfinity(it: Pick<ItemStack, 'enchants'>): boolean {
  return level(it, ENCH_INFINITY) > 0;
}

/** Track BK1: a bow with fewer uses left than this share of a new one's is worn (the kit takes a better one at home). */
export const BOW_WORN_SHARE = 0.1;
/** The uses a new bow has (survival/tools.ts). */
export const bowMax = (): number => maxDurability('bow') ?? 384;

/** Fewer than BOW_WORN_SHARE of a new bow's uses left. */
export function bowWorn(it: Pick<ItemStack, 'name' | 'damage'>): boolean {
  return (durabilityLeft({ name: 'bow', damage: it.damage }) ?? bowMax()) < bowMax() * BOW_WORN_SHARE;
}

/**
 * Track BK2: every bow that is not worn (bowWorn) ranks above every worn one, whatever their enchantments. RC20: the kit
 * took a Power II bow with 15 of 384 uses over about 49 plain ones with 200 to 380 (Power's 50 a level outranked the uses'
 * at most 38.5), shot it to its end in about 14 shots, and the field junk rule kept it as the bow's gear and threw away a
 * plain one with 356.
 */
const BOW_FRESH = 1000;

/**
 * A bow's worth for the shooter: an intact one, one that is not worn (Track BK2), Infinity, then Power, then the most uses
 * left. 0: no bow, or one whose next use breaks it.
 */
export function bowScore(it: Pick<ItemStack, 'name' | 'count' | 'damage' | 'enchants'> | null | undefined): number {
  if (!it || it.count <= 0 || bare(it.name) !== 'bow') return 0;
  const left = 385 - (it.damage ?? 0);
  if (left <= 1) return 0; // its last use breaks it
  return 1000 + (bowWorn(it) ? 0 : BOW_FRESH) + (hasInfinity(it) ? 500 : 0) + level(it, ENCH_POWER) * 50 + Math.min(385, left) / 10;
}

/**
 * A crossbow's worth: an intact one, under any bow (a bow shoots every 21 ticks, the crossbow loads for 25 and then
 * takes a click; measured: the load takes the arrow, the click looses it at 3.15 blocks a tick). 0: no crossbow.
 */
export function crossbowScore(it: Pick<ItemStack, 'name' | 'count' | 'damage' | 'enchants'> | null | undefined): number {
  if (!it || it.count <= 0 || bare(it.name) !== 'crossbow') return 0;
  const left = 465 - (it.damage ?? 0);
  return left <= 1 ? 0 : 100 + Math.min(465, left) / 10;
}

/** the shooter's weapon: the bow first, else the crossbow. */
export const rangedScore = (it: Pick<ItemStack, 'name' | 'count' | 'damage' | 'enchants'> | null | undefined): number => Math.max(bowScore(it), crossbowScore(it));

/** The inventory slot (0..35) of the best bow, else of the best crossbow, or undefined. */
export function bestBowSlot(slots: readonly (ItemStack | null | undefined)[]): number | undefined {
  let best: number | undefined;
  let bs = 0;
  for (let i = 0; i < Math.min(36, slots.length); i++) {
    const s = rangedScore(slots[i]);
    if (s > bs) {
      bs = s;
      best = i;
    }
  }
  return best;
}

/** Arrows carried in inventory slots 0..35 (tipped arrows are `arrow` with a metadata in Bedrock). */
export function arrowsCarried(slots: readonly (ItemStack | null | undefined)[]): number {
  let n = 0;
  for (let i = 0; i < Math.min(36, slots.length); i++) {
    const s = slots[i];
    if (s && s.count > 0 && bare(s.name) === 'arrow') n += s.count;
  }
  return n;
}

/**
 * `mobBow`: the slots that are the bot's own ranged gear: the best bow (the bow choice's ranking: one that is not worn
 * first) and its arrow stacks, the biggest first while fewer than `arrowKeep` are kept (Track BK2: the rest go to the
 * chests at home like loot, never junk while `mobBow` is on; before, every stack was kept). The unload
 * keeps them and the junk rule counts them as gear (never thrown); other bows are judged as before (the spare ones are
 * junk). None with no bow that shoots: a spent bow is no gear.
 */
export function bowGearSlots(slots: readonly (ItemStack | null | undefined)[], arrowKeep: number = ARROW_KEEP): Set<number> {
  const out = new Set<number>();
  const b = bestBowSlot(slots);
  if (b === undefined) return out;
  out.add(b);
  const arrows: { i: number; n: number }[] = [];
  for (let i = 0; i < Math.min(36, slots.length); i++) if (slots[i] && slots[i]!.count > 0 && bare(slots[i]!.name) === 'arrow') arrows.push({ i, n: slots[i]!.count });
  let kept = 0;
  for (const a of arrows.sort((x, y) => y.n - x.n || Number(y.i < 9) - Number(x.i < 9) || x.i - y.i)) {
    if (kept >= arrowKeep) break;
    out.add(a.i);
    kept += a.n;
  }
  return out;
}

// ---- when to shoot -------------------------------------------------------------------------------

/** the farthest the bow is used (level blocks): measured hit rates (docs/dev/pve.md "The bow"). */
export const BOW_RANGE = 24;
/** a melee mob this close is the sword's: the bow is put away (blocks, feet to feet). */
export const MELEE_NEAR = 6;
/** an archer or witch closer than this is the sword's (it is in reach, or a step from it). */
export const RANGED_NEAR = 4;
/** a creeper is shot from this far until it is MELEE_NEAR. */
export const CREEPER_SHOOT = 16;
/**
 * a creeper closer than this is not drawn on: it walks about 0.13 a tick, 2.7 blocks in a draw, and a draw cut at
 * MELEE_NEAR looses nothing (the gauntlet's creepers 7 off: no shot in 4 runs).
 */
export const CREEPER_MIN = 9;

export type BowWhy = 'archer' | 'witch' | 'flyer' | 'creeper' | 'out_of_reach' | 'no_blade';

export interface BowPick {
  e: EntityInfo;
  why: BowWhy;
  aim: Aim;
  dist: number;
  /** Track BW4: a phantom's reason (phantomShot): it dives at the bot, or it is near with a likely kill */
  phantom?: 'dive' | 'kill';
}

export interface BowView {
  me: Vec3;
  entities: Iterable<EntityInfo>;
  self: bigint;
  /** a hostile, or a neutral that targets or hit the bot (targeting.isThreat) */
  threat: (e: EntityInfo) => boolean;
  /** the sword cannot get at it: no cell to stand by it (targeting.reachability false) or the path probe found none */
  unreachable(e: EntityInfo): boolean;
  /** left alone for now (a shot it took ended with no line, a recent give-up) */
  ignored(e: EntityInfo): boolean;
  /** the mob's motion (TargetTrack) */
  vel(e: EntityInfo): Vec3;
  grid?: GridLike | undefined;
  /** a sword or an axe is carried (false: the bow is the better weapon at any range, a creeper within MELEE_NEAR aside) */
  blade?: boolean;
  /** the farthest target (feet to feet, level): guard's area */
  range: number;
  model?: ArrowModel;
  /** Track BW2: the mob hit the bot within BOW_HIT_MS (it comes before every target farther off) */
  hitUs?(e: EntityInfo): boolean;
  /**
   * Track BW3: the mob the sword has: guard's fight (`fighting`: it holds the body) or the mob guard picked to fight now
   * (it is about to); bowMay's rules. RC18: at night guard's fights were cut 5 times by the bow, and a spider 4.4 off went
   * from one to the other 4 times in 1.5 s.
   */
  sword?: { e: EntityInfo; fighting: boolean } | undefined;
  /** Track BW3: a job (a command, a chore, the walk home) has the body or waits for it: only a threat to the body is shot (bowMay). */
  job?: boolean;
  /** Track BW3: the mob targets the bot (its `target_eid`). */
  targetsUs?(e: EntityInfo): boolean;
  /** Track BW3: a melee mob the sword cannot get at is shot only this near (level blocks; guard's radius). */
  meleeRange?: number;
  /** Track BW4: a flyer's motion (blocks a tick) from its last positions: a phantom's dive (phantomDiving). */
  motion?(e: EntityInfo): Vec3 | undefined;
  /** Track BW4: the mob's health as the server last sent it (a phantom with a likely kill: phantomShot). */
  health?(e: EntityInfo): number | undefined;
  /** Track BW4: the arrows carried (Infinity with a bow of Infinity): a phantom is not shot down to ARROW_RESERVE. */
  arrows?: number;
  /** Track BW4: the mob showed a hurt within `ms` (a phantom just struck climbs away: phantomShot). */
  hurtWithin?(e: EntityInfo, ms: number): boolean;
}

const EYE = 1.62;

/**
 * Track BW2: a mob that hit the bot this recently comes before every target farther off (ms): an archer shoots every 3 s
 * or so, and a shorter memory let the bow take its far target back while the sword was still on the way to it.
 */
export const BOW_HIT_MS = 10_000;
/**
 * Track BW2: an arrow through water is shot only when it gets to the body at this speed or more (blocks a tick) after at
 * most WATER_REACH blocks of water (RC17: drowned 15 to 27 off in water, 9 hits in 119 shots). The probe (a drowned held
 * with its head 1 under the surface of a basin, 6 to 18 off): every shot hit, 5.8 to 8.9 damage where the arrow came at
 * 1.8 a tick, 2.4 to 7.9 at 1.1, 1.7 to 4.8 at 0.4 to 0.66 (a full draw in air: 6.1 to 10.7); its head 5 under, no arc got
 * there and every shot missed. The damage goes with the speed at the hit (about 2 a block a tick, and the full draw's critical part), so under
 * 1.2 it is half or less.
 */
export const WATER_MIN_SPEED = 1.2;
export const WATER_REACH = 5;

/**
 * Track BW3: guard's mob this near is the sword's even when another mob hit the bot: a zombie walks the 2 blocks to
 * MELEE_NEAR in about the 21 ticks of a draw (it walks 0.1 to 0.16 a tick), so a draw started then ends with no arrow
 * loosed (RC18: `combat: zombie interrupted after 6 ticks`, then `left to the sword (zombie close by): 0 shots`).
 */
export const SWORD_HOLD = MELEE_NEAR + 2;
/** Track BW3: the mobs the bow is for (decision 0172's rule 5): guard's pick of one of these may go to the bow. */
const BOW_KINDS: ReadonlySet<BowWhy> = new Set(['archer', 'witch', 'flyer', 'creeper']);

/**
 * Track BW4: arrows kept for the ground threats: a phantom is not shot with this many or fewer carried (a bow of Infinity
 * takes none). RC19: one night's phantoms took the arrows from 64 to 9 in about 10 minutes, 33 shots for 5 kills.
 */
export const ARROW_RESERVE = 16;
/**
 * Track BW4: a phantom not diving is shot only this near (blocks, feet to feet) and with a likely kill: its health at most
 * PHANTOM_KILL_HP, two arrows' least damage (a full draw did 6.1 to 10.7; a phantom has 20). RC19's phantoms took 2 hits
 * of the 2 shots an episode and flew off out of range: 31 hits of 33 shots and 5 kills.
 */
export const PHANTOM_NEAR = 12;
export const PHANTOM_KILL_HP = 12;
/**
 * Track BW4: a phantom dives at the bot when it comes at its body at DIVE_CLOSE or more a tick, heading within about 45
 * degrees of it (DIVE_HEADING of its speed). Measured on BDS (the probe's phantoms summoned 6 to 30 over the bot, their
 * moves as the bot sees them over 5 ticks): a dive came at the body at 0.15 to 0.57 a tick, 0.8 to 1.0 of its speed;
 * after its strike it climbed away (-0.2 to -0.8), and one drifting or circling moved across the line (-0.1 to 0.1).
 */
export const DIVE_CLOSE = 0.15;
const DIVE_HEADING = 0.7;
/** Track BW4: a phantom shot that missed once is left alone (BOW_MISS_GIVE_UP_MS): arrows shot up are not picked up. */
export const PHANTOM_MISSES = 1;
/**
 * Track BW4: a diving phantom this near the bot's body (blocks, body to body) is the sword's: the dive is shot only when
 * the release comes before it is this near. Measured on BDS: the bow taken up for dives from 5 to 10 off loosed nothing
 * before the phantom was 4.1 to 4.6 off, where the reflex struck it with the bow in the hand (1 damage; with the sword
 * in it 9).
 */
export const PHANTOM_STRIKE = 5;
/** the ticks from the draw's start to the release: a full draw, and the look sent the tick before (RELEASE_LAG). */
const RELEASE_TICKS = FULL_DRAW + RELEASE_LAG;
/**
 * Track BW4: a dive is taken up only with this many times the ticks to the release before it is PHANTOM_STRIKE off (under
 * fire, once: the dive speeds up as it comes). On BDS, dives taken up from 11.5 to 12.6 off at the plain margin came into
 * reach 0.1 to 0.6 s later with no release, the bow in the hand.
 */
const DIVE_START_SLACK = 1.5;
/**
 * Track BK2: and with the dive's speed taken as at least this (a tick) when it comes slower, with DIVE_PULL_TICKS for the
 * hand: a dive speeds up as it comes. RC20 (natural phantoms): 8 of 11 episodes ended `it dives into reach before the
 * release` 0.25 to 0.8 s after the start, 7 with no shot, taken up 10.7 to 13.8 off; the one taken up 15.3 off loosed
 * its arrow. On BDS the dives came at 0.15 to 0.2 a tick when taken up and at 0.38 to 0.51 near the bot. Over BW4's BDS
 * tracks (every phantom's moves as the bot saw them, each take-up run as the shooter would): the slack alone took up 99
 * dives, 45 released, 23 into reach, 31 flew off; with this floor 48, 31, 1 and 16. A slow dive is taken up from 14.6
 * off at the nearest.
 */
export const DIVE_SPEED = 0.4;
/** Track BK2: the ticks from a dive's take-up to the draw's start (the bow into the hand, the pull). */
const DIVE_PULL_TICKS = 2;
/**
 * Track BW4: a phantom hurt this recently (ms) is not taken up as near and hurt: a struck phantom turns and climbs away. On
 * BDS, taken up 5.4 to 6.9 off just after the sword's strike, every such episode ended `it flew off` in 0.25 to 0.3 s
 * with no release.
 */
export const PHANTOM_CLIMB_MS = 2_000;

export function isPhantom(e: Pick<EntityInfo, 'type'>): boolean {
  return bareType(e.type) === 'phantom';
}

/** Track BW4: the speed a diving phantom comes at the bot's body (a tick) and its distance from it, or undefined. */
function phantomDive(v: Pick<BowView, 'me' | 'motion'>, e: EntityInfo): { closing: number; d: number } | undefined {
  const m = v.motion?.(e);
  if (!m) return undefined;
  const b = bodyPoint(e);
  const to = { x: v.me.x - b.x, y: v.me.y + 0.9 - b.y, z: v.me.z - b.z };
  const d = Math.hypot(to.x, to.y, to.z);
  if (d < 1e-6) return { closing: Math.hypot(m.x, m.y, m.z), d };
  const closing = (m.x * to.x + m.y * to.y + m.z * to.z) / d;
  return closing >= DIVE_CLOSE && closing >= DIVE_HEADING * Math.hypot(m.x, m.y, m.z) ? { closing, d } : undefined;
}

/** Track BW4: the phantom comes at the bot's body (its motion within about 45 degrees of it, DIVE_CLOSE or more a tick). */
export function phantomDiving(v: Pick<BowView, 'me' | 'motion'>, e: EntityInfo): boolean {
  return phantomDive(v, e) !== undefined;
}

/**
 * Track BW4: why a phantom is one to shoot now, or undefined: more than ARROW_RESERVE arrows carried, and it dives at the
 * bot with the release before it is PHANTOM_STRIKE from the body (`dive`; to take it up, DIVE_START_SLACK times the ticks
 * to the release, and the pull and the release before it at DIVE_SPEED: Track BK2), or, not diving, it is within
 * PHANTOM_NEAR and farther than PHANTOM_STRIKE with at most PHANTOM_KILL_HP health, not leaving the bot at DIVE_CLOSE or
 * more a tick, not hurt within PHANTOM_CLIMB_MS when taken up, and still within PHANTOM_NEAR at the release (`kill`).
 * `drawn`: the ticks of the draw done, under fire; undefined to take it up. In words for the shooter's end when it no
 * longer is (phantomLeft).
 */
export function phantomShot(v: Pick<BowView, 'me' | 'motion' | 'health' | 'arrows' | 'hurtWithin'>, e: EntityInfo, drawn?: number): 'dive' | 'kill' | undefined {
  if ((v.arrows ?? Infinity) <= ARROW_RESERVE) return undefined;
  const need = drawn === undefined ? RELEASE_TICKS * DIVE_START_SLACK : Math.max(RELEASE_LAG, RELEASE_TICKS - drawn);
  const dive = phantomDive(v, e);
  if (dive) {
    const room = dive.d - PHANTOM_STRIKE;
    if (room / dive.closing < need) return undefined;
    // to take it up, also before it would come into reach at DIVE_SPEED (Track BK2)
    return drawn !== undefined || room / Math.max(dive.closing, DIVE_SPEED) >= RELEASE_TICKS + DIVE_PULL_TICKS ? 'dive' : undefined;
  }
  const hp = v.health?.(e);
  if (hp === undefined || hp > PHANTOM_KILL_HP || (drawn === undefined && v.hurtWithin?.(e, PHANTOM_CLIMB_MS) === true)) return undefined;
  const m = v.motion?.(e) ?? { x: 0, y: 0, z: 0 };
  const b = bodyPoint(e);
  const to = { x: v.me.x - b.x, y: v.me.y + 0.9 - b.y, z: v.me.z - b.z };
  const d = Math.hypot(to.x, to.y, to.z);
  if (d <= PHANTOM_STRIKE || (m.x * to.x + m.y * to.y + m.z * to.z) / d <= -DIVE_CLOSE) return undefined;
  const f = entityFeet(e);
  const at = (k: number): number => Math.hypot(f.x + m.x * k - v.me.x, f.y + m.y * k - v.me.y, f.z + m.z * k - v.me.z);
  return at(0) <= PHANTOM_NEAR && at(Math.max(RELEASE_LAG, RELEASE_TICKS - (drawn ?? 0))) <= PHANTOM_NEAR ? 'kill' : undefined;
}

/**
 * Track BW4: why a phantom under fire is no longer one to shoot (the shooter's `left`, `drawn` ticks of the draw done), or
 * undefined: a dive that comes within PHANTOM_STRIKE before the release is the sword's (`cancelled`: the weapon is held
 * again for the strike), else it flew off or the arrows are down to the reserve (`out_of_range`).
 */
export function phantomLeft(v: Pick<BowView, 'me' | 'motion' | 'health' | 'arrows' | 'hurtWithin'>, e: EntityInfo, drawn: number): ShootLeft | undefined {
  if (phantomShot(v, e, drawn)) return undefined;
  if ((v.arrows ?? Infinity) <= ARROW_RESERVE) return { end: 'out_of_range', why: `the last ${ARROW_RESERVE} arrows are kept` };
  if (phantomDiving(v, e)) return { end: 'cancelled', why: 'it dives into reach before the release' };
  return { end: 'out_of_range', why: 'it flew off' };
}

/**
 * Track BW4: why the rule would shoot `e` from where the bot stands (before the turn rules, the range and the line), or
 * undefined. With a sword or an axe an archer the sword can get at is the sword's: the gauntlet's live kit (netherite)
 * cleared one at 7 in 2.4 to 3 s by the rush and in 4.2 to 5.5 s by the bow, and 4 of them with 1.4 to 2 damage by the
 * rush and 4.1 to 4.2 by the bow (standing still to draw, the others' arrows land). Not a witch: she is shot from
 * RANGED_NEAR (a lone one took 4.9 to 5.1 s against 1.8 to 1.9, 0 damage both; in the crowd of 8 her potions cost 21 to 27
 * health a run with the rush, none with the bow).
 */
function whyOf(v: Pick<BowView, 'me' | 'blade' | 'unreachable'>, e: EntityInfo): BowWhy | undefined {
  const t = bareType(e.type);
  const f = entityFeet(e);
  const d3 = Math.hypot(f.x - v.me.x, f.y - v.me.y, f.z - v.me.z);
  const ranged = ARCHER_TYPES.has(t) || t === 'witch';
  const flyer = isFlying(e.type);
  if (ranged && d3 >= RANGED_NEAR && (t === 'witch' || v.blade === false || v.unreachable(e))) return t === 'witch' ? 'witch' : 'archer';
  if (flyer && d3 >= 2) return 'flyer';
  if (isCreeper(e.type) && d3 >= CREEPER_MIN && d3 <= CREEPER_SHOOT) return 'creeper';
  if (!ranged && !flyer && v.unreachable(e)) return 'out_of_reach';
  if (!ranged && !flyer && !isCreeper(e.type) && v.blade === false) return 'no_blade';
  return undefined;
}

/**
 * Track BW3: the turn rules on top of the rule's pick (bowChoice), RC18's faults. A melee mob the sword cannot get at is
 * taken only within `meleeRange` (guard's radius: farther off it is no threat to the bot, and if it finds a way the sword
 * meets it; RC18 shot zombies 22 to 25 off, cutting guard's fights). With a blade carried: while guard fights
 * (`sword.fighting`) its own mob is not taken, and another only when it is a threat to the body (bodyThreat: it hit the
 * bot, or a creeper in the band that comes on) with guard's mob farther than SWORD_HOLD; guard's pick this round (no fight
 * yet) goes to the bow only when it is a mob the bow is for (BOW_KINDS). Track BW4: guard's pick that is no such mob
 * (between two kills, guard's next zombie: RC19 shot a phantom 14.9 off and a skeleton 20.8 off then, `bow started (was
 * guard)`) holds the turn as its fight does; with guard's pick a mob the bow is for, another mob is taken as before. With
 * no guard mob and a job holding the body or waiting for it (`job`) only a threat to the body.
 */
export function bowMay(v: Pick<BowView, 'me' | 'blade' | 'sword' | 'job' | 'targetsUs' | 'meleeRange' | 'unreachable' | 'motion'>, e: EntityInfo, why: BowWhy, level: number, hit: boolean): boolean {
  if (why === 'out_of_reach' && level > (v.meleeRange ?? Infinity)) return false;
  const s = v.blade === false ? undefined : v.sword;
  if (s) {
    if (s.e.runtimeId === e.runtimeId) return !s.fighting && BOW_KINDS.has(why);
    if (!s.fighting) {
      const sw = whyOf(v, s.e);
      if (sw !== undefined && BOW_KINDS.has(sw)) return true;
    }
    const f = entityFeet(s.e);
    return Math.hypot(f.x - v.me.x, f.y - v.me.y, f.z - v.me.z) > SWORD_HOLD && bodyThreat(v, e, why, hit);
  }
  return !v.job || bodyThreat(v, e, why, hit);
}

/**
 * Track BW3: a threat to the body: it hit the bot (BOW_HIT_MS), or a creeper in the bow's band that targets the bot (it
 * comes on). Track BW4: or a phantom diving at it.
 */
function bodyThreat(v: Pick<BowView, 'me' | 'targetsUs' | 'motion'>, e: EntityInfo, why: BowWhy, hit: boolean): boolean {
  return hit || (why === 'creeper' && v.targetsUs?.(e) === true) || (why === 'flyer' && isPhantom(e) && phantomDiving(v, e));
}

/** Track BW2: an aim whose arrow is too slow when it gets there through the water, or flies too far in it. */
export function wetShot(a: Pick<Aim, 'wet' | 'arrive'>): boolean {
  return (a.wet ?? 0) > 0 && ((a.arrive ?? 0) < WATER_MIN_SPEED || (a.wet ?? 0) > WATER_REACH);
}

/**
 * The mob the bow goes for, and why, or undefined (the sword's turn, or nothing to shoot). See docs/dev/pve.md "The bow":
 * nothing while a melee threat (not an archer, witch or flyer) is within MELEE_NEAR; then the threats within reach of
 * an arrow and `range`, with a full-draw aim, an arrow path no block stops and no bystander near: an archer or witch
 * from RANGED_NEAR on, a flyer, a creeper from MELEE_NEAR to CREEPER_SHOOT, any other threat the sword cannot get at
 * (across water, a gap, up a cliff); with no sword or axe carried (`blade` false) any other threat at any range, a creeper
 * within MELEE_NEAR still the fist's. The nearest creeper first, then the nearest.
 */
/** A melee threat (not an archer, witch or flyer) within MELEE_NEAR that the sword can get at: the sword's turn. */
export function meleeClose(v: Pick<BowView, 'me' | 'entities' | 'self' | 'threat' | 'unreachable' | 'blade'>): EntityInfo | undefined {
  for (const e of v.entities) {
    if (e.runtimeId === v.self || !v.threat(e)) continue;
    const t = bareType(e.type);
    if (ARCHER_TYPES.has(t) || t === 'witch' || isFlying(e.type)) continue;
    if (v.blade === false && !isCreeper(e.type)) continue; // no blade: the bow beats the fist at any range
    const f = entityFeet(e);
    if (Math.hypot(f.x - v.me.x, f.y - v.me.y, f.z - v.me.z) < MELEE_NEAR && !v.unreachable(e)) return e;
  }
  return undefined;
}

export function bowTarget(v: BowView): BowPick | undefined {
  return bowChoice(v).pick;
}

/** Track BW2: a mob the rule would shoot but for a block in the line from here (a mob on a pillar top, back from its edge). */
export interface BowBlocked {
  e: EntityInfo;
  why: BowWhy;
  dist: number;
  /** where the block stops the arrow */
  stop: Vec3;
}

/**
 * Track BW2: a threat other than `target` that hit the bot within BOW_HIT_MS and stands nearer than the target (feet to
 * feet): it comes first (RC17: the bow held a drowned 28 off for 6 s while a skeleton 15 off shot the bot). Track BW4:
 * not over a creeper, which comes first in bowChoice too (the gauntlet's mixed 4: a creeper 9.5 off taken up and given
 * up for a skeleton's hit 13 times in 0.4 s, `left to the sword (skeleton #… hit me)`).
 */
export function hitterFirst(v: Pick<BowView, 'me' | 'entities' | 'self' | 'threat' | 'hitUs'>, target: EntityInfo): EntityInfo | undefined {
  if (!v.hitUs || isCreeper(target.type)) return undefined;
  const tf = entityFeet(target);
  const td = Math.hypot(tf.x - v.me.x, tf.y - v.me.y, tf.z - v.me.z);
  for (const e of v.entities) {
    if (e.runtimeId === v.self || e.runtimeId === target.runtimeId || !v.threat(e) || !v.hitUs(e)) continue;
    const f = entityFeet(e);
    if (Math.hypot(f.x - v.me.x, f.y - v.me.y, f.z - v.me.z) < td) return e;
  }
  return undefined;
}

/**
 * bowTarget's pick, and (Track BW2) the first mob it would shoot but for a block in the line (`blocked`: lineStand looks
 * for a place with a line on it). A mob that hit the bot within BOW_HIT_MS comes first, and no target farther off than it
 * is taken while it has no shot (the sword's or the flight's turn); an arrow through water only within WATER_REACH and
 * WATER_MIN_SPEED (wetShot). Track BW3: only mobs bowMay allows (the sword's turn, a job's, a far melee mob), and the first
 * mob held back by a bystander in the line (`inLine`: said, not walked for). Track BW4: a phantom only as phantomShot
 * allows; a flyer is never `blocked` (no walk for a line on it).
 */
export function bowChoice(v: BowView): { pick?: BowPick; blocked?: BowBlocked; inLine?: BowInLine } {
  const model = v.model ?? ARROW_MODEL;
  const eye = { x: v.me.x, y: v.me.y + EYE, z: v.me.z };
  const cands: { e: EntityInfo; why: BowWhy; d: number; rank: number; hit: boolean; phantom?: 'dive' | 'kill' }[] = [];
  const ents = [...v.entities];
  // a melee mob close by: the sword's (a creeper too: the fight's own back-off rule)
  if (meleeClose({ ...v, entities: ents })) return {};
  let hitD = Infinity;
  for (const e of ents) {
    if (e.runtimeId === v.self || !v.threat(e) || !v.hitUs?.(e)) continue;
    const f = entityFeet(e);
    hitD = Math.min(hitD, Math.hypot(f.x - v.me.x, f.y - v.me.y, f.z - v.me.z));
  }
  for (const e of ents) {
    if (e.runtimeId === v.self || !v.threat(e)) continue;
    const f = entityFeet(e);
    const d = Math.hypot(f.x - v.me.x, f.z - v.me.z);
    const d3 = Math.hypot(d, f.y - v.me.y);
    if (v.ignored(e) || d > Math.min(BOW_RANGE, v.range)) continue;
    const why = whyOf(v, e);
    if (!why) continue;
    // (Track BW4: a phantom only diving at the bot or near with a likely kill, and never down to ARROW_RESERVE arrows)
    const phantom = why === 'flyer' && isPhantom(e) ? phantomShot(v, e) : undefined;
    if (why === 'flyer' && isPhantom(e) && !phantom) continue;
    const hit = v.hitUs?.(e) === true;
    // (Track BW3: the sword's turn, a job's, a far melee mob: bowMay)
    if (!bowMay(v, e, why, d, hit)) continue;
    cands.push({ e, why, d: d3, rank: (why === 'creeper' ? -1000 : 0) + (hit ? -500 : 0) + d3, hit, ...(phantom ? { phantom } : {}) });
  }
  cands.sort((a, b) => a.rank - b.rank);
  let blocked: BowBlocked | undefined;
  let inLine: BowInLine | undefined;
  const more = (): { blocked?: BowBlocked; inLine?: BowInLine } => ({ ...(blocked ? { blocked } : {}), ...(inLine ? { inLine } : {}) });
  for (const c of cands) {
    // (Track BW2: a mob that hit the bot first; while it has no shot, nothing farther off)
    if (!c.hit && c.why !== 'creeper' && c.d > hitD) continue;
    const aim = aimAt(model, eye, { type: c.e.type, pos: c.e.pos, vel: v.vel(c.e), ...(c.e.username ? { username: c.e.username } : {}) }, 1, RELEASE_LAG, v.grid);
    if (!aim || wetShot(aim)) continue;
    const path = arrowPath(model, eye, aim, model.speed, v.grid, OVERSHOOT, ARROW_CLEAR);
    if (path.stop) {
      // (Track BW4: no walk for a line on a flyer: it is elsewhere by the end of the walk; RC19 stepped 4 blocks for a phantom 6.3 off)
      if (!isFlying(c.e.type)) blocked ??= { e: c.e, why: c.why, dist: c.d, stop: path.stop };
      continue;
    }
    const who = bystander([...path.to, ...path.over], ents, { self: v.self, target: c.e.runtimeId, threat: v.threat });
    if (who) {
      inLine ??= { e: c.e, why: c.why, dist: c.d, who };
      continue;
    }
    return { pick: { e: c.e, why: c.why, aim, dist: c.d, ...(c.phantom ? { phantom: c.phantom } : {}) }, ...more() };
  }
  return more();
}

/** Track BW3: a mob the rule would shoot but for a bystander in the line (an armour stand, a villager, a player). */
export interface BowInLine {
  e: EntityInfo;
  why: BowWhy;
  dist: number;
  who: EntityInfo;
}

/**
 * Track BW3: a thing in the line in plain words (RC18 said `villager_v2 near the line`): `a villager`, `an armour stand`,
 * `a minecart`, a player by name; any other kind by its name with an article.
 */
export function thingName(e: Pick<EntityInfo, 'type' | 'username'>): string {
  if (isPlayerEntity(e)) return e.username ?? 'a player';
  const t = bareType(e.type).replace(/_v2$/, '');
  const named = THING_NAMES[t];
  if (named) return named;
  const words = t.replace(/_/g, ' ');
  return `${/^[aeiou]/.test(words) ? 'an' : 'a'} ${words}`;
}

const THING_NAMES: Readonly<Record<string, string>> = {
  armor_stand: 'an armour stand',
  ender_crystal: 'an end crystal',
  boat: 'a boat',
  chest_boat: 'a boat with a chest',
  minecart: 'a minecart',
  chest_minecart: 'a minecart with a chest',
  hopper_minecart: 'a minecart with a hopper',
  tnt_minecart: 'a minecart with TNT',
  command_block_minecart: 'a minecart with a command block',
  leash_knot: 'a leash knot',
  npc: 'an NPC',
  wolf: 'a wolf',
  cat: 'a cat',
};

/** Track BW2: the farthest walk (blocks, level) to a place that regains a line, and the most places looked at. */
export const STAND_WALK = 12;
const STAND_TRIES = 400;
/** Track BW2: the line must hold from this far nearer the mob too (blocks). */
const STAND_SLACK = 0.6;
/** Track BW4: a creeper is kept this far inside CREEPER_SHOOT from the place (blocks): the walk ends within a block of it. */
export const STAND_BAND = 1;

/**
 * Track BW2 (RC17: a zombie on a pillar's top, knocked back from its edge by the first hit, was out of the line for the 40
 * s left and nothing was done): the nearest place within STAND_WALK of the feet the body can stand on (the first place to
 * stand in each column from the feet's level, dry, `inArea`: the guard's area) with a full-draw line on `e` from there: an
 * aim within BOW_RANGE, no block before the body, not too much water, no bystander; never nearer the mob than a block
 * less than now, nor nearer than RANGED_NEAR (a creeper: CREEPER_MIN). A melee mob out of the sword's reach (`why`
 * `out_of_reach`) stays within `meleeRange` (level) of the place, as bowMay takes it (Track BW3: with ARROW_CLEAR the
 * nearest line on a zombie at a pillar's back edge was 10 blocks back, 21 off, where the rule no longer shot it). Track
 * BW4: the place keeps the mob in the rule's band for it: within `range` (level, guard's area), and a creeper within
 * CREEPER_SHOOT less STAND_BAND (RC19: a creeper 15.4 off and 7 up, a place 8 blocks back, the creeper about 17 off from
 * there and never shot; the probe's copy: 19.2 off). The feet there, or undefined.
 */
export function lineStand(v: BowView, e: EntityInfo, inArea?: (feet: Vec3) => boolean, why?: BowWhy): Vec3 | undefined {
  const grid = v.grid;
  if (!grid) return undefined;
  const model = v.model ?? ARROW_MODEL;
  const ents = [...v.entities];
  const fx = Math.floor(v.me.x);
  const fy = Math.floor(v.me.y);
  const fz = Math.floor(v.me.z);
  const tf = entityFeet(e);
  const creeper = isCreeper(e.type);
  const near = Math.max(creeper ? CREEPER_MIN : RANGED_NEAR, Math.hypot(tf.x - v.me.x, tf.y - v.me.y, tf.z - v.me.z) - 1);
  const far = Math.min(BOW_RANGE, v.range, why === 'out_of_reach' ? (v.meleeRange ?? Infinity) : Infinity);
  // (Track BW4: a creeper stays in the band from where the walk ends: it ends near its goal, not on it)
  const far3 = creeper ? CREEPER_SHOOT - STAND_BAND : Infinity;
  const cols: { dx: number; dz: number; d: number }[] = [];
  for (let dx = -STAND_WALK; dx <= STAND_WALK; dx++) {
    for (let dz = -STAND_WALK; dz <= STAND_WALK; dz++) {
      const d = Math.hypot(dx, dz);
      if (d >= 1 && d <= STAND_WALK) cols.push({ dx, dz, d });
    }
  }
  cols.sort((a, b) => a.d - b.d);
  let tries = 0;
  for (const c of cols) {
    for (const dy of [0, 1, -1, 2, -2, 3, -3]) {
      const x = fx + c.dx;
      const y = fy + dy;
      const z = fz + c.dz;
      const s = grid.stand(x, y, z);
      if (s === undefined || Number.isNaN(s) || grid.cls(x, y, z)?.liquid) continue;
      const feet = { x: x + 0.5, y: s, z: z + 0.5 };
      if (inArea && !inArea(feet)) break;
      const level = Math.hypot(tf.x - feet.x, tf.z - feet.z);
      const d3 = Math.hypot(level, tf.y - feet.y);
      if (level > far || d3 < near || d3 > far3) break;
      if (++tries > STAND_TRIES) return undefined;
      // the line from the cell's middle and from STAND_SLACK nearer the mob (a walk ends near its goal, not on it: on
      // bds-pve a place picked at the line's very edge had a block in the way from where the bot stopped)
      const toward = level > 1e-6 ? STAND_SLACK / level : 0;
      const clear = (at: Vec3): boolean => {
        const eye = { x: at.x, y: at.y + EYE, z: at.z };
        const aim = aimAt(model, eye, { type: e.type, pos: e.pos, vel: { x: 0, y: 0, z: 0 }, ...(e.username ? { username: e.username } : {}) }, 1, RELEASE_LAG, grid);
        if (!aim || wetShot(aim)) return false;
        const path = arrowPath(model, eye, aim, model.speed, grid, OVERSHOOT, ARROW_CLEAR);
        return !path.stop && !bystander([...path.to, ...path.over], ents, { self: v.self, target: e.runtimeId, threat: v.threat });
      };
      if (!clear(feet) || !clear({ x: feet.x + (tf.x - feet.x) * toward, y: feet.y, z: feet.z + (tf.z - feet.z) * toward })) break;
      return feet;
    }
  }
  return undefined;
}

// ---- the shooter ---------------------------------------------------------------------------------

export interface BowLoop {
  readonly state: { readonly pos: Vec3 };
  setCommand(c: { yaw?: number; pitch?: number; forward?: number; strafe?: number; sprint?: boolean; jump?: boolean; sneak?: boolean }): void;
  onBeforeStep(fn: () => void): () => void;
}

export interface BowDeps {
  loop: BowLoop;
  queue(name: string, params: Record<string, unknown>): void;
  inventory: { readonly slots: readonly (ItemStack | null)[]; readonly selected: number; rawItem?(window: number, slot: number): ItemV4 | undefined };
  hotbar: { select(slot: number): boolean; rawItem(slot: number): ItemV4 | undefined };
  /** bring the best bow into the hotbar and hold it (combat's puller); resolves true when held. */
  equip(): Promise<boolean>;
  /** put the bow away (the best weapon held again: a draw ends with it, no arrow loosed). */
  unequip(): void;
  entities(): ReadonlyMap<bigint, EntityInfo>;
  mobs: Pick<MobTracker, 'get'>;
  grid(): GridLike | undefined;
  threat: (e: EntityInfo) => boolean;
  self(): bigint;
  log?: Logger;
  model?: ArrowModel;
}

export type ShootEnd = 'dead' | 'gone' | 'no_bow' | 'no_arrows' | 'out_of_range' | 'no_line' | 'misses' | 'timeout' | 'cancelled';
/** Track BW4: a target no longer one to shoot (ShootOptions.left): how the episode ends, and why in words. */
export interface ShootLeft {
  end: 'out_of_range' | 'cancelled';
  why: string;
}

export interface ShootResult {
  end: ShootEnd;
  shots: number;
  hits: number;
  /** what was in the line (a block, a bystander) when it ended no_line */
  why?: string;
  /** Track BW2: it ended no_line for a block in the line (a place with a line may be walked to: lineStand) */
  blocked?: boolean;
  /** Track BW4: shots at the target still in flight at the end (their hits are counted in `stats`, not in `hits`) */
  flying?: number;
}

/** Track BW2: this many misses in a row end the episode (`misses`): the target is left alone a while. */
export const MISS_LIMIT = 3;

/** the range bands of the hit counts (level blocks at the release). */
export const RANGE_BANDS = [8, 16, 24] as const;
export const bandOf = (d: number): string => {
  let lo = 0;
  for (const b of RANGE_BANDS) {
    if (d < b) return `${lo}-${b}`;
    lo = b;
  }
  return `${lo}+`;
};

export interface BowStats {
  shots: number;
  hits: number;
  misses: number;
  arrows: number;
  kills: number;
  byRange: Record<string, { shots: number; hits: number }>;
}

/** a released aim within this many blocks (sideways, up or down at the target) of the current one is on. */
const AIM_SLACK = 0.25;
/** no shot for this long (blocked, a bystander in the line, out of range): the episode ends. */
const NO_SHOT_TICKS = 40;
/**
 * Track BW4: the pulls of the bow an episode: a pull the hand lost (the eater's bite fetched in the same ticks: RC19,
 * `not shot: no bow to hold` and then `eat: carrot from slot 3`) or a draw the hand lost (a strike, a bite) is tried again
 * after EQUIP_RETRY_TICKS while a bow is carried.
 */
export const EQUIP_TRIES = 3;
const EQUIP_RETRY_TICKS = 5;
/** Track BW4: the target no longer one to shoot (ShootOptions.left, `out_of_range`) this many ticks in a row ends the episode. */
const LEFT_TICKS = 5;
/** a hit counts within the flight's ticks and this many more. */
const HIT_WINDOW = 10;

/**
 * Draws, aims every tick, lets go: decision 0172. The release goes out before the tick's input, so the server takes the
 * previous tick's look: each tick sends the aim for a release on the next, and the release goes only when that look is
 * within AIM_SLACK at the target of the aim for a release now, the draw is full (FULL_DRAW + 1 ticks since the use) and
 * the path is clear of blocks and bystanders. A hit is the target's hurt within the flight's ticks and HIT_WINDOW.
 */
export class BowShooter {
  readonly stats: BowStats = { shots: 0, hits: 0, misses: 0, arrows: 0, kills: 0, byRange: {} };
  private ep: { target: bigint; resolve: (r: ShootResult) => void; shots: number; hits: number; misses: number; o: ShootOptions; ticks: number; noShot: number; drawAt: number | undefined; sent: { yaw: number; pitch: number } | undefined; equipping: boolean; equips: number; equipWait: number; left: number; why?: string; blocked?: boolean } | undefined;
  private readonly pending: { target: bigint; hurts: number; until: number; band: string }[] = [];
  private readonly track = new TargetTrack();
  private tickNo = 0;
  /** the hotbar slot of the crossbow this shooter loaded and has not fired (a load stays over episodes). */
  private loaded: number | undefined;
  /** the tick hook: while an episode runs or a shot is in flight. */
  private off: (() => void) | undefined;
  private readonly d: BowDeps;
  /**
   * Track RF63: the last arrow loosed (performance.now(), its mob, the aim and the eye): an animal's death line says a shot
   * of the bot's own in the seconds before (Realm check 59: a pen chicken died with a missed arrow at a phantom in flight).
   */
  lastShot: { at: number; target: bigint; yaw: number; pitch: number; from: Vec3 } | undefined;

  constructor(d: BowDeps) {
    this.d = d;
  }

  get busy(): boolean {
    return this.ep !== undefined;
  }

  /** Shoot at `target` until it dies, leaves, the bow or the arrows run out, no shot comes for 2 s, the timeout or cancel(). */
  shoot(target: bigint, o: ShootOptions = {}): Promise<ShootResult> {
    this.cancel();
    return new Promise((resolve) => {
      const ep: NonNullable<BowShooter['ep']> = { target, resolve, shots: 0, hits: 0, misses: 0, o, ticks: 0, noShot: 0, drawAt: undefined, sent: undefined, equipping: false, equips: 0, equipWait: 0, left: 0 };
      this.ep = ep;
      this.off ??= this.d.loop.onBeforeStep(() => this.onTick());
    });
  }

  cancel(): void {
    if (this.ep) this.end(this.ep, 'cancelled');
  }

  private end(ep: NonNullable<BowShooter['ep']>, end: ShootEnd, why?: string): void {
    if (this.ep !== ep) return;
    this.ep = undefined;
    if (ep.drawAt !== undefined) this.d.unequip(); // the draw ends with the slot change: no arrow loosed
    const flying = this.pending.filter((p) => p.target === ep.target).length;
    ep.resolve({ end, shots: ep.shots, hits: ep.hits, ...(why ? { why } : {}), ...(end === 'no_line' && ep.blocked ? { blocked: true } : {}), ...(flying ? { flying } : {}) });
  }

  private eye(): Vec3 {
    const p = this.d.loop.state.pos;
    return { x: p.x, y: p.y + EYE, z: p.z };
  }

  private held(slot: number): ItemV4 {
    return wireItemOf(this.d.inventory.slots[slot] ?? null, this.d.inventory.rawItem?.(0, slot) ?? this.d.hotbar.rawItem(slot));
  }

  /** the hits of the shots in flight (any episode). */
  private checkHits(): void {
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const s = this.pending[i]!;
      const m = this.d.mobs.get(s.target);
      const hit = m !== undefined && (m.hurts > s.hurts || m.dead);
      if (!hit && this.tickNo <= s.until) continue;
      this.pending.splice(i, 1);
      const b = (this.stats.byRange[s.band] ??= { shots: 0, hits: 0 });
      const mine = this.ep?.target === s.target ? this.ep : undefined;
      if (hit) {
        this.stats.hits++;
        b.hits++;
        if (mine) {
          mine.hits++;
          mine.misses = 0;
        }
      } else {
        this.stats.misses++;
        if (mine) mine.misses++;
      }
    }
  }

  private onTick(): void {
    this.tickNo++;
    this.checkHits();
    if (this.ep) this.step(this.ep);
    if (!this.ep && this.pending.length === 0 && this.off) {
      this.off();
      this.off = undefined;
    }
  }

  private step(ep: NonNullable<BowShooter['ep']>): void {
    ep.ticks++;
    const e = this.d.entities().get(ep.target);
    const st = this.d.mobs.get(ep.target);
    if (st?.dead) {
      this.stats.kills++;
      return this.end(ep, 'dead');
    }
    if (!e) return this.end(ep, 'gone');
    if (ep.ticks > (ep.o.timeoutTicks ?? 600)) return this.end(ep, 'timeout');
    const stop = ep.o.stop?.();
    if (stop) return this.end(ep, 'cancelled', stop);
    // Track BW2: MISS_LIMIT misses in a row (RC17: 24 shots and 2 hits on a drowned swimming 26 off): left alone a while
    // (Track BW4: a phantom after one, PHANTOM_MISSES)
    const missLimit = ep.o.missLimit ?? MISS_LIMIT;
    if (ep.misses >= missLimit) return this.end(ep, 'misses', missLimit === 1 ? 'a miss' : `${ep.misses} misses in a row`);
    // Track BW4: the target is no longer one to shoot (a phantom that flew off: out of range in LEFT_TICKS, not after 2 s;
    // one that dives into reach before the release: the sword's at once)
    const left = ep.o.left?.(ep.drawAt !== undefined ? this.tickNo - ep.drawAt : 0);
    if (left !== undefined) {
      if (left.end === 'cancelled' || ++ep.left >= LEFT_TICKS) return this.end(ep, left.end, left.why);
    } else ep.left = 0;
    this.track.note([e]);
    if (ep.equipping) return;
    const inv = this.d.inventory;
    const slot = inv.selected;
    const weapon = inv.slots[slot];
    if (rangedScore(weapon) <= 0) {
      // the bow gone (it broke in the hand): no bow; Track BW4: the hand taken while a bow is carried (a bite, a strike, a
      // pull that lost the hand): pulled again, EQUIP_TRIES an episode
      if (bestBowSlot(inv.slots) === undefined) return this.end(ep, 'no_bow');
      ep.drawAt = undefined;
      ep.sent = undefined;
      if (ep.equipWait > 0) {
        ep.equipWait--;
        return;
      }
      if (ep.equips >= EQUIP_TRIES) return this.end(ep, 'no_bow', `the hand was taken ${ep.equips} times`);
      ep.equips++;
      ep.equipping = true;
      void this.d.equip().then((ok) => {
        ep.equipping = false;
        if (!ok) ep.equipWait = EQUIP_RETRY_TICKS;
      });
      return;
    }
    const crossbow = bowScore(weapon) <= 0;
    const loaded = crossbow && this.loaded === slot;
    if (arrowsCarried(inv.slots) <= 0 && !loaded) return this.end(ep, 'no_arrows');
    const model = this.d.model ?? ARROW_MODEL;
    const shotModel = crossbow ? { ...model, speed: BOLT_SPEED } : model;
    const eye = this.eye();
    const target = { type: e.type, pos: e.pos, vel: this.track.vel(e.runtimeId), ...(e.username ? { username: e.username } : {}) };
    // the look sent now is for a release next tick (the server takes the look of the tick before a release)
    const grid = this.d.grid();
    const aim = aimAt(shotModel, eye, target, 1, RELEASE_LAG, grid);
    const range = ep.o.maxRange ?? BOW_RANGE;
    if (!aim || aim.dist > range + 2 || wetShot(aim)) {
      // (Track BW2: an arrow the water on the way slows too much is no shot)
      const wet = aim !== undefined && aim.dist <= range + 2;
      if (wet) ep.why = 'the water slows the arrow';
      if (++ep.noShot > NO_SHOT_TICKS) return wet ? this.end(ep, 'no_line', ep.why) : this.end(ep, 'out_of_range');
      this.d.loop.setCommand({ forward: 0, strafe: 0, sprint: false, jump: false, sneak: false });
      return;
    }
    const sent = ep.sent;
    ep.sent = { yaw: aim.yaw, pitch: aim.pitch };
    this.d.loop.setCommand({ yaw: aim.yaw, pitch: aim.pitch, forward: 0, strafe: 0, sprint: false, jump: false, sneak: false });
    if (crossbow && !loaded) {
      // the load: the use held CROSSBOW_LOAD ticks (and 2 more), then let go; it takes the arrow
      if (ep.drawAt === undefined) {
        this.d.queue('inventory_transaction', useItemTransaction({ hotbarSlot: slot, held: this.held(slot), eye }));
        ep.drawAt = this.tickNo;
      } else if (this.tickNo - ep.drawAt >= CROSSBOW_LOAD + 2) {
        this.d.queue('inventory_transaction', releaseItemTransaction({ hotbarSlot: slot, held: this.held(slot), eye }));
        ep.drawAt = undefined;
        this.loaded = slot;
        this.stats.arrows++;
      }
      return;
    }
    if (!crossbow && ep.drawAt === undefined) {
      this.d.queue('inventory_transaction', useItemTransaction({ hotbarSlot: slot, held: this.held(slot), eye }));
      ep.drawAt = this.tickNo;
      return;
    }
    if ((!crossbow && this.tickNo - ep.drawAt! < FULL_DRAW + 1) || !sent) return;
    // a release now flies on last tick's look: it holds when it is the aim for a release now (a tick less of lag), within
    // AIM_SLACK at the target (a mob that turned or stopped since: no shot this tick)
    const now = aimAt(shotModel, eye, target, 1, RELEASE_LAG - 1, grid) ?? aim;
    const reach = Math.hypot(now.dist, now.point.y - eye.y);
    const off = Math.max(Math.abs(angleDiff(sent.yaw, now.yaw)), Math.abs(sent.pitch - now.pitch)) * D2R * reach;
    if (off > AIM_SLACK) {
      // an aim that never holds (the bot knocked about by hits, a mob that jumps about) ends the shot like a blocked line:
      // the gauntlet's bare kit stood at full draw 15 s in a crowd with no arrow loosed and died
      ep.why = 'the aim does not hold';
      if (++ep.noShot > NO_SHOT_TICKS) return this.end(ep, 'no_line', ep.why);
      return;
    }
    const path = arrowPath(shotModel, eye, { yaw: sent.yaw, pitch: sent.pitch, dist: now.dist }, shotModel.speed, grid, OVERSHOOT, ARROW_CLEAR);
    const who = path.stop ? undefined : bystander([...path.to, ...path.over], this.d.entities().values(), { self: this.d.self(), target: e.runtimeId, threat: this.d.threat });
    if (path.stop || who) {
      ep.why = path.stop ? `a block at ${Math.floor(path.stop.x)} ${Math.floor(path.stop.y)} ${Math.floor(path.stop.z)}` : `${thingName(who!)} in the line`;
      ep.blocked = path.stop !== undefined;
      if (++ep.noShot > NO_SHOT_TICKS) return this.end(ep, 'no_line', ep.why);
      return;
    }
    ep.noShot = 0;
    if (crossbow) {
      // a loaded crossbow fires on a click
      this.d.queue('inventory_transaction', useItemTransaction({ hotbarSlot: slot, held: this.held(slot), eye }));
      this.loaded = undefined;
    } else {
      this.d.queue('inventory_transaction', releaseItemTransaction({ hotbarSlot: slot, held: this.held(slot), eye }));
      ep.drawAt = undefined;
      if (!hasInfinity(weapon!)) this.stats.arrows++;
    }
    ep.shots++;
    this.stats.shots++;
    this.lastShot = { at: performance.now(), target: e.runtimeId, yaw: sent.yaw, pitch: sent.pitch, from: { ...eye } };
    const band = bandOf(aim.dist);
    (this.stats.byRange[band] ??= { shots: 0, hits: 0 }).shots++;
    this.pending.push({ target: e.runtimeId, hurts: st?.hurts ?? 0, until: this.tickNo + Math.ceil(aim.ticks) + RELEASE_LAG + HIT_WINDOW, band });
    this.d.log?.debug(`bow: shot ${bareType(e.type)} #${e.runtimeId} at ${aim.dist.toFixed(1)} (pitch ${aim.pitch.toFixed(1)}, ${aim.ticks.toFixed(1)} ticks${crossbow ? ', crossbow' : ''})`);
  }
}

export interface ShootOptions {
  /** give up after this many ticks (default 600) */
  timeoutTicks?: number;
  /** the farthest shot (level blocks, default BOW_RANGE) */
  maxRange?: number;
  /** a reason to stop now (a melee mob close by), checked every tick */
  stop?: () => string | undefined;
  /** Track BW4: this many misses in a row end the episode (default MISS_LIMIT; a phantom: PHANTOM_MISSES) */
  missLimit?: number;
  /**
   * Track BW4: why the target is no longer one to shoot (a phantom: phantomLeft), asked every tick with the ticks of the
   * draw done: `cancelled` ends the episode at once (the sword's), `out_of_range` after LEFT_TICKS of it in a row.
   */
  left?: (drawn: number) => ShootLeft | undefined;
}
