// The dodge (docs/dev/pve.md "Never die to common mobs", decision 0079): a bot with no blade does not
// stand and trade with an archer or a witch, and does not run from one in a straight line either (its arrows come along
// the line it runs on). It runs across their line of fire, by hand, a step at a time where the ground is known to be safe.
//
// What it stands on (measured on BDS 1.26.60 with test/e2e/gaunt-probe.test.ts):
// - a skeleton aims at where the bot is when it lets go, not where it will be (the aim off the bot's line: within 1 block
//   at 6, 10 and 14 blocks while the bot ran across at 0.21 blocks a tick); the arrow flies 5 to 15 ticks;
// - standing, 7 of 9 arrows hit; running across at sprint, 2 of 13, both at a turn (the body slow for a few ticks);
// - a witch throws from 8 blocks (none from 12), every 61 ticks, the potion flies 4 ticks at 4 blocks and 10 at 8; side
//   steps at each throw put the potion 3.7 blocks off and halve what it does (poison 12.6 s instead of 45);
// - a 2-high block between, or a 2-deep hole, stops a held archer or witch from throwing at all (0 shots in 15 to 25 s).
//
// So: across the nearest shooter's line at sprint, with a drift out of its range (DODGE_BAND), turning only when no shot is
// in the air (a turn is the slow moment), and every step checked: the next two cells on the heading must have a floor
// under them (no drop, no liquid, nothing that hurts) and room for the body; else the other way, else straight out, else
// no dodge (the caller runs the ordinary flight).
import type { Vec3 } from '../../world/types.ts';
import { yawTowards } from '../nav/follower.ts';
import type { GridLike } from './targeting.ts';

/** Who is dodged: the archers (arrows) and the witch (potions). */
export type ShooterKind = 'archer' | 'witch';

/** Distance band (feet to feet, level) the dodge keeps from the nearest shooter: inside `lo` it drifts out faster. */
export const DODGE_BAND: Readonly<Record<ShooterKind, readonly [number, number]>> = {
  archer: [10, 18],
  witch: [13, 20], // she throws from 8, not from 12
};
/** Within this of a shooter the dodge is mostly straight out. */
export const DODGE_CLOSE = 6;
/** Turn round at most this often (ticks) without a reason: keeps the bot near where it was. */
export const DODGE_FLIP_TICKS = 60;
/**
 * the dodge keeps this much safe ground on each shooter's push line (the way its arrow knocks the body: from the shooter
 * through the bot), every cell on the way. Measured on bds-gaunt (gaunt-probe `knock`): bare, an arrow moves the body 1.5
 * to 2.1 blocks along its line in the next 20 ticks (median 1.7, standing or sprinting, from 6 to 14 out; 13 hits), the live
 * armour 0.7 to 1.1; the most, 2.1, plus the body's half width (0.3), rounded up. 1.3 before: an arrow put a body 1 from
 * the edge over it (an 8-block cliff, 6 health).
 */
export const EDGE_MARGIN = 2.5;
/** the push line's cells are looked at this far apart, from the body out to EDGE_MARGIN. */
const EDGE_STEP = 0.5;

export interface DodgeShooter {
  pos: Vec3;
  kind: ShooterKind;
}

export interface DodgeInput {
  me: Vec3;
  /** The shooters with a line on the bot, within 16. */
  shooters: readonly DodgeShooter[];
  /** +1 / -1: which way across the line. */
  dir: 1 | -1;
  /** An arrow or a potion is in the air towards the bot: no turn now (a turn is the slow moment). */
  inFlight: boolean;
  /** Ticks since the last turn. */
  sinceFlip: number;
  grid: GridLike | undefined;
}

export interface DodgeStep {
  /** Yaw to sprint along (degrees). */
  yaw: number;
  dir: 1 | -1;
  flipped: boolean;
  /** Distance to the nearest shooter. */
  d: number;
}

/** Feet can stand at (x, y, z) and step there from the same level: a floor under it, room for the body, nothing that hurts or is liquid. */
export function safeCell(grid: GridLike, x: number, y: number, z: number): boolean {
  const fx = Math.floor(x);
  const fz = Math.floor(z);
  const under = grid.cls(fx, y - 1, fz);
  const feet = grid.cls(fx, y, fz);
  const head = grid.cls(fx, y + 1, fz);
  if (!under || !feet || !head) return false;
  if (!under.floor || under.danger || under.liquid) return false;
  for (const c of [feet, head]) if (c.boxes.length > 0 || c.liquid || c.danger) return false;
  return true;
}

/** The heading's next two cells are safe (see the file comment). */
function clearAlong(grid: GridLike, me: Vec3, hx: number, hz: number): boolean {
  const y = Math.floor(me.y + 1e-3);
  for (const k of [0.8, 1.6, 2.4]) if (!safeCell(grid, me.x + hx * k, y, me.z + hz * k)) return false;
  return true;
}

/**
 * A run by hand along (hx, hz) (the flight on foot's sprint when no plan starts, PveRules.fleeNoFall) keeps to safe
 * cells: that heading when its next cells are safe, else the nearest of 30, 60 and 90 degrees off it either way that is;
 * undefined when none is (the body stands). Without a map: the heading as it is.
 */
export function safeHeading(grid: GridLike | undefined, me: Vec3, hx: number, hz: number): { x: number; z: number } | undefined {
  const n = Math.hypot(hx, hz);
  if (n < 1e-9) return undefined;
  if (!grid) return { x: hx / n, z: hz / n };
  for (const deg of [0, 30, -30, 60, -60, 90, -90]) {
    const r = (deg * Math.PI) / 180;
    const x = (hx * Math.cos(r) - hz * Math.sin(r)) / n;
    const z = (hx * Math.sin(r) + hz * Math.cos(r)) / n;
    if (clearAlong(grid, me, x, z)) return { x, z };
  }
  return undefined;
}

/**
 * An arrow's push along (ux, uz) cannot put the body somewhere unsafe: every cell on the line out to EDGE_MARGIN is a safe
 * cell, or a wall comes first (the push ends against it). A drop, a liquid, something that hurts or a cell not known on the
 * way: not safe.
 */
export function pushSafe(grid: GridLike, me: Vec3, ux: number, uz: number): boolean {
  const y = Math.floor(me.y + 1e-3);
  for (let k = EDGE_STEP; k <= EDGE_MARGIN + 1e-9; k += EDGE_STEP) {
    const x = me.x + ux * k;
    const z = me.z + uz * k;
    const feet = grid.cls(Math.floor(x), y, Math.floor(z));
    if (feet && feet.boxes.length > 0 && !feet.liquid && !feet.danger) return true; // a wall: the push stops there
    if (!safeCell(grid, x, y, z)) return false;
  }
  return true;
}

/** Ticks the potion side step lasts at most (a potion thrown from 8 flies 10 to 12). */
export const POTION_STEP_TICKS = 12;

/**
 * The side step from a witch's potion in the air (the reflex's, with the keys free; tasks/pve.ts potionStep): at right angles
 * to the potion's flight (to the line from it when it hardly moves), the side whose next cells are safe, the one away from
 * `avoid` (the nearest melee mob) when both are. Measured: a side step at each throw put the potion 3.7 blocks off and halved
 * what it did (poison 45 s to 12.6). Undefined when neither side is safe.
 */
export function potionSideStep(i: { me: Vec3; potion: Vec3; vel: Vec3; avoid?: Vec3; grid: GridLike | undefined }): { yaw: number } | undefined {
  if (!i.grid) return undefined;
  let fx = i.vel.x;
  let fz = i.vel.z;
  if (Math.hypot(fx, fz) < 0.05) {
    fx = i.me.x - i.potion.x;
    fz = i.me.z - i.potion.z;
  }
  const n = Math.hypot(fx, fz);
  if (n < 1e-6) return undefined;
  const sides = [
    { x: -fz / n, z: fx / n },
    { x: fz / n, z: -fx / n },
  ];
  if (i.avoid) {
    const ax = i.avoid.x - i.me.x;
    const az = i.avoid.z - i.me.z;
    sides.sort((a, b) => a.x * ax + a.z * az - (b.x * ax + b.z * az));
  }
  for (const s of sides) if (clearAlong(i.grid, i.me, s.x, s.z)) return { yaw: yawTowards(s.x, s.z) };
  return undefined;
}

/** One tick of the dodge (see the file comment); undefined = no safe way across or out (run the ordinary flight). */
export function dodgeStep(i: DodgeInput): DodgeStep | undefined {
  if (!i.grid || i.shooters.length === 0) return undefined;
  let s = i.shooters[0]!;
  let d = Math.hypot(s.pos.x - i.me.x, s.pos.z - i.me.z);
  // the way out: away from all of them, the near ones weighing most (one shooter: straight away from it). With several,
  // the nearest alone flips the heading whenever another becomes the nearest (a bare skeleton-4 run stood in a 3-block
  // patch for 10 s that way, round 2)
  let ax = 0;
  let az = 0;
  for (const o of i.shooters) {
    const od = Math.max(0.5, Math.hypot(o.pos.x - i.me.x, o.pos.z - i.me.z));
    ax += (i.me.x - o.pos.x) / (od * od);
    az += (i.me.z - o.pos.z) / (od * od);
    if (od < d) {
      s = o;
      d = od;
    }
  }
  let an = Math.hypot(ax, az);
  if (an < 1e-6) {
    ax = i.me.x - s.pos.x;
    az = i.me.z - s.pos.z;
    an = Math.max(1e-6, Math.hypot(ax, az));
  }
  const ux = ax / an;
  const uz = az / an;
  // a witch anywhere inside her band, or anyone within DODGE_CLOSE: mostly out (her splash reaches past a side step; an
  // arrow from 3 blocks flies 2 ticks, too short to step out of its way)
  const witch = i.shooters.some((o) => o.kind === 'witch' && Math.hypot(o.pos.x - i.me.x, o.pos.z - i.me.z) < DODGE_BAND.witch[0]);
  const [lo, hi] = DODGE_BAND[witch ? 'witch' : s.kind];
  // an edge on a push line (no safe ground EDGE_MARGIN out the way an arrow knocks the body: from any shooter through
  // the bot, or along the way out): drift back in, away from it, whatever the band says, and never head towards it. On
  // bds-gaunt the dodge stood 1 from a plateau's edge and an arrow put it over (8 blocks, 6 health)
  let ix = 0;
  let iz = 0;
  const lines = i.shooters.map((o) => {
    const px = i.me.x - o.pos.x;
    const pz = i.me.z - o.pos.z;
    const pn = Math.max(1e-6, Math.hypot(px, pz));
    return { x: px / pn, z: pz / pn };
  });
  lines.push({ x: ux, z: uz });
  const unsafe: { x: number; z: number }[] = [];
  for (const p of lines) {
    if (pushSafe(i.grid, i.me, p.x, p.z)) continue;
    unsafe.push(p);
    ix -= p.x;
    iz -= p.z;
  }
  const inN = Math.hypot(ix, iz);
  const edgeBehind = inN > 1e-6;
  const inx = edgeBehind ? ix / inN : 0;
  const inz = edgeBehind ? iz / inN : 0;
  const out = edgeBehind ? 0 : witch || d < DODGE_CLOSE ? 1.5 : d < lo ? 0.6 : d > hi ? -0.3 : 0.25;
  const heading = (dir: 1 | -1): { x: number; z: number } => {
    const tx = -uz * dir;
    const tz = ux * dir;
    const hx = tx + out * ux + 0.5 * inx;
    const hz = tz + out * uz + 0.5 * inz;
    const n = Math.hypot(hx, hz);
    return { x: hx / n, z: hz / n };
  };
  // a heading the dodge may take: safe cells ahead, and no part of it along a push line with an edge on it (each line on
  // its own: the sum of two can point a little towards one of them)
  const ok = (h: { x: number; z: number }): boolean => clearAlong(i.grid!, i.me, h.x, h.z) && unsafe.every((p) => h.x * p.x + h.z * p.z <= 1e-6);
  let dir = i.dir;
  let flipped = false;
  // a turn now and then (keeps the bot near), never with a shot in the air
  if (!i.inFlight && i.sinceFlip >= DODGE_FLIP_TICKS) {
    dir = dir === 1 ? -1 : 1;
    flipped = true;
  }
  let h = heading(dir);
  if (!ok(h)) {
    const other: 1 | -1 = dir === 1 ? -1 : 1;
    const h2 = heading(other);
    if (ok(h2)) {
      dir = other;
      flipped = !flipped;
      h = h2;
    } else if (ok({ x: ux, z: uz })) {
      h = { x: ux, z: uz };
    } else {
      // at an edge on the way out (a cliff, a ledge's end, water): straight across with no drift out, this way or
      // the other, so the bot runs along the edge instead of giving the body to the ordinary flight (on bds-gaunt that
      // flight took the 8-block drop off a plateau's edge in 3 runs of 3, 6 health each)
      const along = ([dir, other] as const).map((d) => ({ d, x: -uz * d, z: ux * d })).find((a) => ok(a));
      // (Track M12 tried straight in, away from the edge, here: the falls went from 5 runs of 20 to 1, but the body stood
      // in the line of fire for up to 39 s and one run of 20 died to arrows: the ordinary flight it is)
      if (!along) return undefined;
      if (along.d !== dir) {
        dir = along.d;
        flipped = !flipped;
      }
      h = { x: along.x, z: along.z };
    }
  }
  return { yaw: yawTowards(h.x, h.z), dir, flipped, d };
}
