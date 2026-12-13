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
// in the air (a turn is the slow moment), and every step checked: the next cells on the heading must be ground the body
// walks onto (the same level, a step down that does not hurt, a block up it jumps onto) with room for the body (no
// liquid, nothing that hurts); else the other way, else straight out, else along the edge, else to the nearest place
// where no arrow can push it over an edge (Track M16: off a narrow ledge, back from its end), else no dodge (the caller
// runs the ordinary flight).
import type { Vec3 } from '../../world/types.ts';
import { fallDamage, SAFE_FALL } from '../fall/damage.ts';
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
/**
 * Track M16: an arrow's push lifts the body as it moves it (a knock is a hop), so the drops on a push line are counted
 * with this on top before the fall rules (fall/damage.ts) say whether they hurt: a push may take the body down steps of 2
 * blocks in all (a hillside of 1 in 2 or 1 in 1), not 3. On bds-gaunt a push off a 3-block drop cost 1 health.
 */
export const PUSH_LIFT = 1;
/**
 * Track M16: a heading that runs with a shooter's push line (more than 60 degrees towards it) keeps the margin from this
 * far on along it: the sprint's own carry when the arrow hits (0.28 blocks a tick, about 0.6 more after the keys let go).
 */
export const RUN_CARRY = 1;
/** Track M16: the nearest place that keeps the margin is looked for this many steps out, at most this many cells. */
export const REFUGE_STEPS = 12;
const REFUGE_NODES = 600;
/** a place out of every shooter's sight at most this many steps past the nearest place that keeps the margin is taken instead. */
export const COVER_EXTRA = 4;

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
  /** Track M16: what a drop off a ledge may cost (refuge); none: no drop that hurts. */
  leave?: LeaveBudget;
}

export interface DodgeStep {
  /** Yaw to sprint along (degrees). */
  yaw: number;
  dir: 1 | -1;
  flipped: boolean;
  /** Distance to the nearest shooter. */
  d: number;
  /** Track M16: the heading goes up a block soon: jump. */
  jump: boolean;
  /** Track M16: the way to the nearest place that keeps the margin (no way across or along was safe). */
  refuge?: boolean;
  /** Track M16: that way is a drop off the ledge that costs health (the only place left). */
  leave?: boolean;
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

/** The ground the body comes to (groundAt). */
export type Ground = { y: number; drop: number; name: string | undefined } | 'wall' | undefined;

/**
 * Track M16: the ground feet moving at level `y` come to in the column of (x, z): the same level (a safe cell), a block up
 * (`up`: a block in the way with room over it; the caller jumps onto it), or a drop onto the first floor below (`drop`
 * blocks, at most `maxDrop`). 'wall': something in the way at that level the body does not get onto. undefined: no ground
 * to stand on (a liquid, something that hurts, a drop deeper than `maxDrop`, a box that is no floor on the way down, a cell
 * not known).
 */
export function groundAt(grid: GridLike, x: number, y: number, z: number, up: boolean, maxDrop: number): Ground {
  const fx = Math.floor(x);
  const fz = Math.floor(z);
  const feet = grid.cls(fx, y, fz);
  const head = grid.cls(fx, y + 1, fz);
  if (!feet || !head) return undefined;
  if (feet.liquid || feet.danger || head.liquid || head.danger) return undefined;
  if (feet.boxes.length > 0) return up && head.boxes.length === 0 && safeCell(grid, x, y + 1, z) ? { y: y + 1, drop: 0, name: feet.name } : 'wall';
  if (head.boxes.length > 0) return 'wall';
  for (let k = 0; k <= maxDrop; k++) {
    const under = grid.cls(fx, y - 1 - k, fz);
    if (!under || under.liquid || under.danger) return undefined;
    if (under.floor) return { y: y - k, drop: k, name: under.name };
    if (under.boxes.length > 0) return undefined;
  }
  return undefined;
}

/** A floor under the body's box (its centre or a corner) for feet at level y. */
function floorUnder(grid: GridLike, me: Vec3, y: number): boolean {
  for (const [ox, oz] of [[0, 0], [-0.3, -0.3], [0.3, -0.3], [-0.3, 0.3], [0.3, 0.3]] as const) {
    if (grid.cls(Math.floor(me.x + ox), y - 1, Math.floor(me.z + oz))?.floor) return true;
  }
  return false;
}

/** Track M16: the level the body stands at: its feet cell's, or in a jump (or a step down) the ground a block under it. */
export function feetLevel(grid: GridLike, me: Vec3): number {
  const y = Math.floor(me.y + 1e-3);
  if (floorUnder(grid, me, y)) return y;
  if (floorUnder(grid, me, y - 1)) return y - 1;
  return y;
}

/** The free cell over a column (room for a jump from it). */
function roomOver(grid: GridLike, x: number, y: number, z: number): boolean {
  const c = grid.cls(Math.floor(x), y, Math.floor(z));
  return c?.boxes.length === 0 && !c.liquid && !c.danger;
}

/**
 * The heading's next cells (0.8, 1.6 and 2.4 out) are ground the body walks onto: `level` the same level only (the potion
 * step), `down` a drop that does not hurt too (the fall rules, the drops on the way summed), `steps` a block up as well
 * (the dodge: it jumps). Undefined: not clear; else whether to jump now (a block up within 1.6).
 */
function ahead(grid: GridLike, me: Vec3, hx: number, hz: number, mode: 'level' | 'down' | 'steps'): { jump: boolean } | undefined {
  let y = feetLevel(grid, me);
  if (mode === 'level') {
    for (const k of [0.8, 1.6, 2.4]) if (!safeCell(grid, me.x + hx * k, y, me.z + hz * k)) return undefined;
    return { jump: false };
  }
  let fallen = 0;
  let jump = false;
  let px = me.x;
  let pz = me.z;
  for (const k of [0.8, 1.6, 2.4]) {
    const x = me.x + hx * k;
    const z = me.z + hz * k;
    const g = groundAt(grid, x, y, z, mode === 'steps', SAFE_FALL);
    if (!g || g === 'wall') return undefined;
    if (g.y > y) {
      if (!roomOver(grid, px, y + 2, pz)) return undefined; // no room for the jump where it starts
      if (k < 2) jump = true;
      fallen = 0;
    } else if (g.drop > 0) {
      fallen += g.drop; // at a sprint a step down can be cleared and the next one fallen with it: counted together
      if (fallDamage(fallen, g.name) > 0) return undefined;
    }
    y = g.y;
    px = x;
    pz = z;
  }
  return { jump };
}

/**
 * A run by hand along (hx, hz) (the flight on foot's sprint when no plan starts, PveRules.fleeNoFall) keeps to safe
 * cells (a step down that does not hurt too: Track M16): that heading when its next cells are safe, else the nearest of
 * 30, 60 and 90 degrees off it either way that is; undefined when none is (the body stands). Without a map: the heading
 * as it is.
 */
export function safeHeading(grid: GridLike | undefined, me: Vec3, hx: number, hz: number): { x: number; z: number } | undefined {
  const n = Math.hypot(hx, hz);
  if (n < 1e-9) return undefined;
  if (!grid) return { x: hx / n, z: hz / n };
  for (const deg of [0, 30, -30, 60, -60, 90, -90]) {
    const r = (deg * Math.PI) / 180;
    const x = (hx * Math.cos(r) - hz * Math.sin(r)) / n;
    const z = (hx * Math.sin(r) + hz * Math.cos(r)) / n;
    if (ahead(grid, me, x, z, 'down')) return { x, z };
  }
  return undefined;
}

/**
 * An arrow's push along (ux, uz) cannot put the body somewhere that hurts: following the ground out to EDGE_MARGIN (a
 * sample every half block), a wall comes first (the push ends against it), or every step is ground and the drops crossed,
 * summed with the push's own lift (PUSH_LIFT), are a fall that does not hurt (Track M16: a hillside's steps count, not only
 * the cell at the end; a block up carries the body on). A liquid, something that hurts, a deeper drop or a cell not known
 * on the way: not safe.
 */
export function pushSafe(grid: GridLike, me: Vec3, ux: number, uz: number): boolean {
  let y = feetLevel(grid, me);
  let fallen = 0;
  for (let k = EDGE_STEP; k <= EDGE_MARGIN + 1e-9; k += EDGE_STEP) {
    const g = groundAt(grid, me.x + ux * k, y, me.z + uz * k, true, SAFE_FALL);
    if (g === 'wall') return true; // the push stops there
    if (!g) return false;
    if (g.y > y) fallen = 0;
    else fallen += g.drop;
    if (fallen > 0 && fallDamage(fallen + PUSH_LIFT, g.name) > 0) return false;
    y = g.y;
  }
  return true;
}

/** The segment from a shooter's eye to (x, y, z) passes through a full solid cell (sampled every 0.25 blocks, the ends excluded). */
function hidden(grid: GridLike, s: Vec3, x: number, y: number, z: number): boolean {
  const a = { x: s.x, y: s.y + 1.5, z: s.z };
  const d = Math.hypot(x - a.x, y - a.y, z - a.z);
  const n = Math.max(2, Math.ceil(d / 0.25));
  for (let i = 1; i < n; i++) {
    const t = i / n;
    const cx = Math.floor(a.x + (x - a.x) * t);
    const cy = Math.floor(a.y + (y - a.y) * t);
    const cz = Math.floor(a.z + (z - a.z) * t);
    if (cx === Math.floor(x) && cy === Math.floor(y) && cz === Math.floor(z)) continue;
    const c = grid.cls(cx, cy, cz);
    if (c && c.boxes.length > 0 && c.top >= 1 && !c.leaves) return true;
  }
  return false;
}

/** A cell of the refuge search: where the feet stand, its steps from the body, the first step of the way to it, and whether it is the landing of a drop that costs health (leaving a ledge). */
interface RefugeNode {
  x: number;
  y: number;
  z: number;
  steps: number;
  first: RefugeNode | undefined;
  leave: boolean;
}

/** Every shooter's push line through feet at `p` keeps the margin. */
function keepsMargin(grid: GridLike, p: Vec3, shooters: readonly DodgeShooter[]): boolean {
  for (const s of shooters) {
    const px = p.x - s.pos.x;
    const pz = p.z - s.pos.z;
    const n = Math.hypot(px, pz);
    if (n < 1e-6) return false;
    if (!pushSafe(grid, p, px / n, pz / n)) return false;
  }
  return true;
}

/** The dodge can go on from feet at `p`: a way across the nearest shooter's line (either side) is ground it walks. */
function crossable(grid: GridLike, p: Vec3, shooters: readonly DodgeShooter[]): boolean {
  let s = shooters[0]!;
  for (const o of shooters) if (Math.hypot(o.pos.x - p.x, o.pos.z - p.z) < Math.hypot(s.pos.x - p.x, s.pos.z - p.z)) s = o;
  const px = p.x - s.pos.x;
  const pz = p.z - s.pos.z;
  const n = Math.hypot(px, pz);
  if (n < 1e-6) return false;
  return ahead(grid, p, -pz / n, px / n, 'steps') !== undefined || ahead(grid, p, pz / n, -px / n, 'steps') !== undefined;
}

/** Out of every shooter's sight: a full block on the line from its eye to the body's head and to its chest. */
function covered(grid: GridLike, p: Vec3, shooters: readonly DodgeShooter[]): boolean {
  return shooters.every((s) => hidden(grid, s.pos, p.x, p.y + 1.6, p.z) && hidden(grid, s.pos, p.x, p.y + 0.9, p.z));
}

/** Track M16: what a drop off a ledge may cost (the fall policy's budget once no hostile is near, its armour factor). */
export interface LeaveBudget {
  hp: number;
  factor: number;
}

/** Deepest drop the refuge search looks at for a way off a ledge. */
const LEAVE_SCAN = 24;

/**
 * Track M16, the refuge: no heading across or along is safe (a ledge 1 wide with the shooter at its end and its end
 * behind; a ledge whose push lines all go over an edge). Over ground the body walks (a block up, a step down that does not
 * hurt), REFUGE_STEPS at most, the nearest place where no shooter's arrow can push it over an edge and the dodge can go on
 * (a way across there) or the shooters cannot see it (one out of sight within COVER_EXTRA steps more is taken instead);
 * else, with `leave` (the fall policy's budget), the nearest drop off the ledge that budget pays for onto such a place
 * ("leave the ledge when it is the only place left": on bds-gaunt a bot held at a dead end's margin took 22 to 28 from
 * arrows and died once in 4 runs; pushed off the end it took 6 and lived); else the nearest place that keeps the margin
 * alone (the body held there, in the line of fire). The first step of the way (its yaw, a jump), `stand` when the body is
 * at that place, `leave` for a drop, and the place (`to`, its cell); undefined when there is none.
 */
export function refuge(grid: GridLike, me: Vec3, shooters: readonly DodgeShooter[], leave?: LeaveBudget): { yaw: number; jump: boolean; stand: boolean; leave: boolean; to: Vec3 } | undefined {
  if (shooters.length === 0) return undefined;
  const sx = Math.floor(me.x);
  const sz = Math.floor(me.z);
  const sy = feetLevel(grid, me);
  const start: RefugeNode = { x: sx, y: sy, z: sz, steps: 0, first: undefined, leave: false };
  const seen = new Set<string>([`${sx},${sz}`]);
  const queue: RefugeNode[] = [start];
  let good: RefugeNode | undefined; // keeps the margin and the dodge goes on there (or out of sight)
  let screened: RefugeNode | undefined; // the same, out of sight
  let off: RefugeNode | undefined; // the nearest landing off the ledge onto such a place
  let hold: RefugeNode | undefined; // keeps the margin only
  for (let i = 0; i < queue.length && i < REFUGE_NODES; i++) {
    const n = queue[i]!;
    if (good && n.steps > good.steps + COVER_EXTRA) break;
    const p = n === start ? me : { x: n.x + 0.5, y: n.y, z: n.z + 0.5 };
    if (keepsMargin(grid, p, shooters)) {
      const cov = covered(grid, p, shooters);
      if (cov || crossable(grid, p, shooters)) {
        if (n.leave) off ??= n;
        else {
          good ??= n;
          if (cov) {
            screened = n;
            break;
          }
        }
      } else if (!n.leave) hold ??= n;
    }
    if (n.leave || n.steps >= REFUGE_STEPS) continue; // a landing ends its way
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = n.x + dx;
      const nz = n.z + dz;
      const k = `${nx},${nz}`;
      if (seen.has(k)) continue;
      const g = groundAt(grid, nx + 0.5, n.y, nz + 0.5, true, leave ? LEAVE_SCAN : SAFE_FALL);
      if (!g || g === 'wall') continue;
      if (g.y > n.y && !roomOver(grid, n.x + 0.5, n.y + 2, n.z + 0.5)) continue;
      const hurt = g.drop > 0 ? fallDamage(g.drop, g.name, leave?.factor ?? 1) : 0;
      if (hurt > 0 && (!leave || hurt > leave.hp + 1e-9)) continue;
      seen.add(k);
      const m: RefugeNode = { x: nx, y: g.y, z: nz, steps: n.steps + 1, first: undefined, leave: hurt > 0 };
      m.first = n === start ? m : n.first;
      queue.push(m);
    }
  }
  const pick = screened ?? good ?? off ?? hold;
  if (!pick) return undefined;
  const to = { x: pick.x, y: pick.y, z: pick.z };
  if (pick === start) {
    // the body's own cell; it stands (still off its centre with the margin not kept: to the centre)
    if (keepsMargin(grid, me, shooters)) return { yaw: 0, jump: false, stand: true, leave: false, to };
    const cx = sx + 0.5 - me.x;
    const cz = sz + 0.5 - me.z;
    if (Math.hypot(cx, cz) < 0.1) return { yaw: 0, jump: false, stand: true, leave: false, to };
    return { yaw: yawTowards(cx, cz), jump: false, stand: false, leave: false, to };
  }
  const f = pick.first!;
  return { yaw: yawTowards(f.x + 0.5 - me.x, f.z + 0.5 - me.z), jump: f.y > sy, stand: false, leave: pick.leave, to };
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
  for (const s of sides) if (ahead(i.grid, i.me, s.x, s.z, 'level')) return { yaw: yawTowards(s.x, s.z) };
  return undefined;
}

/** One tick of the dodge (see the file comment); undefined = no safe way across, along or to a refuge (run the ordinary flight). */
export function dodgeStep(i: DodgeInput): DodgeStep | undefined {
  if (!i.grid || i.shooters.length === 0) return undefined;
  const grid = i.grid;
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
  const shooterLines = lines.length;
  lines.push({ x: ux, z: uz });
  const unsafe: { x: number; z: number }[] = [];
  let shotOver = false; // a shooter's own push line has an edge on it (not only the way out)
  lines.forEach((p, k) => {
    if (pushSafe(grid, i.me, p.x, p.z)) return;
    unsafe.push(p);
    if (k < shooterLines) shotOver = true;
    ix -= p.x;
    iz -= p.z;
  });
  const inN = Math.hypot(ix, iz);
  const edgeBehind = inN > 1e-6;
  const inx = edgeBehind ? ix / inN : 0;
  const inz = edgeBehind ? iz / inN : 0;
  const toRefuge = (): DodgeStep | undefined => {
    // (at the place already with no heading: boxed in, the ordinary flight's walk sees farther than these few steps)
    const r = refuge(grid, i.me, i.shooters, i.leave);
    if (!r || r.stand) return undefined;
    return { yaw: r.yaw, dir: i.dir, flipped: false, d, jump: r.jump, refuge: true, ...(r.leave ? { leave: true } : {}) };
  };
  // Track M16: an arrow can push the body over an edge and the way in, away from it, is no ground (a ledge 1 wide with the
  // shooter to its side: every heading along the ledge keeps the edge on the push line): no dodge there, off to the refuge
  if (shotOver && !ahead(grid, i.me, inx, inz, 'steps')) {
    const r = toRefuge();
    if (r) return r;
  }
  const out = edgeBehind ? 0 : witch || d < DODGE_CLOSE ? 1.5 : d < lo ? 0.6 : d > hi ? -0.3 : 0.25;
  const heading = (dir: 1 | -1): { x: number; z: number } => {
    const tx = -uz * dir;
    const tz = ux * dir;
    const hx = tx + out * ux + 0.5 * inx;
    const hz = tz + out * uz + 0.5 * inz;
    const n = Math.hypot(hx, hz);
    return { x: hx / n, z: hz / n };
  };
  // a heading the dodge may take: ground ahead it walks onto (a hillside's steps too, Track M16), and no part of it along a
  // push line with an edge on it (each line on its own: the sum of two can point a little towards one of them)
  // Track M16: a heading that runs with a shooter's push line keeps the margin from where the body is RUN_CARRY on: hit
  // while it runs that way, the run's own speed adds to the push (on bds-gaunt a body running out along a ledge at the
  // margin was put 5.6 blocks on, over the end)
  const carried = (h: { x: number; z: number }): boolean => {
    const at = { x: i.me.x + h.x * RUN_CARRY, y: i.me.y, z: i.me.z + h.z * RUN_CARRY };
    return lines.slice(0, shooterLines).every((p) => h.x * p.x + h.z * p.z <= 0.5 || pushSafe(grid, at, p.x, p.z));
  };
  const ok = (h: { x: number; z: number }): { jump: boolean } | undefined => (unsafe.every((p) => h.x * p.x + h.z * p.z <= 1e-6) && carried(h) ? ahead(grid, i.me, h.x, h.z, 'steps') : undefined);
  let dir = i.dir;
  let flipped = false;
  // a turn now and then (keeps the bot near), never with a shot in the air
  if (!i.inFlight && i.sinceFlip >= DODGE_FLIP_TICKS) {
    dir = dir === 1 ? -1 : 1;
    flipped = true;
  }
  let h = heading(dir);
  let a = ok(h);
  if (!a) {
    const other: 1 | -1 = dir === 1 ? -1 : 1;
    const h2 = heading(other);
    const a2 = ok(h2);
    const straight = { x: ux, z: uz };
    const a3 = a2 ? undefined : ok(straight);
    if (a2) {
      dir = other;
      flipped = !flipped;
      h = h2;
      a = a2;
    } else if (a3) {
      h = straight;
      a = a3;
    } else {
      // at an edge on the way out (a cliff, a ledge's end, water): straight across with no drift out, this way or
      // the other, so the bot runs along the edge instead of giving the body to the ordinary flight (on bds-gaunt that
      // flight took the 8-block drop off a plateau's edge in 3 runs of 3, 6 health each)
      const along = ([dir, other] as const).map((dd) => ({ d: dd, x: -uz * dd, z: ux * dd })).map((v) => ({ ...v, a: ok(v) })).find((v) => v.a);
      // (Track M12 tried straight in, away from the edge, here at once: the falls went from 5 runs of 20 to 1, but the body
      // stood in the line of fire for up to 39 s, mostly on a hillside it could not cross then, and one run of 20 died to
      // arrows. Track M16: the hillside is crossed now; with no way along either, the refuge)
      if (!along) return toRefuge();
      if (along.d !== dir) {
        dir = along.d;
        flipped = !flipped;
      }
      h = { x: along.x, z: along.z };
      a = along.a;
    }
  }
  return { yaw: yawTowards(h.x, h.z), dir, flipped, d, jump: a!.jump };
}
