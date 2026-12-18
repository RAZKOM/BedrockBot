// Nether processes (docs/nether.md): portal travel as a user process (`!nether`,
// `!overworld`) and the fire / lava escape as an auto process above flee.
//
// PortalProcess, one trip through a nether portal:
//   find    the remembered `portal` waypoint of this dimension (world/dimension.ts dimWaypointName:
//           `portal` in the overworld, `nether_portal` in the Nether), else the nearest `portal` block
//           within `portalRadius` (loaded columns, then the world cache's marks); none: fails with what
//           is missing (`!portal build` builds one: chat/commands-portal-build.ts)
//   walk    to the cell in front of or behind the portal's lowest block (the portal is 1 thick; its
//           `portal_axis` says which way it faces); a far waypoint first gets a `near` walk to it
//   enter   one step in by hand (the planner never walks into a portal: `portal` is a hazard in
//           terrain/classify.ts, so no walk ever travels by accident), then stand still
//   wait    for the change (BDS moves the player after 4 s in the portal: measured 4.0 to 4.4 s),
//           at most 15 s, then once more after stepping out and in (Track NQ1: the server sends a body on only after
//           a fresh entry, so a body already in the portal steps off it first, its whole box off the portal's cells,
//           onto a magma floor sneaking where nothing in front stands; nowhere to step off: one wait, then `stuck`)
//   arrive  the server's dimension_change_ack (world/dimension.ts answers it), chunks around, the
//           portal block at the arrival recorded as this dimension's `portal` waypoint and the
//           departure portal as the other's (and both in the portal book, Track NP1); then one step out of the
//           portal, a place to stand made first where there is none (Track NP1: fixArrival)
//
// FireProcess: when the bot burns and loses health (skills/survival/fire.ts BurnWatch), it gets to a cell that does not
// burn and is not next to fire or lava and eats. the fire it stands in is put out, the ways out are tried
// nearest first with the planner's answer (a failed walk drops its cell), out of lava by a climb, the fire on the way
// is put out or walked through by hand, else a fire resistance potion, else a pillar (docs/survival.md "The fire
// escape").
import type { Vec3 } from '../../connection/types.ts';
import { silentLogger, type Logger } from '../../log.ts';
import { yawTowards } from '../../skills/nav/follower.ts';
import type { NavGoal } from '../../skills/nav/goals.ts';
import { climbWalk, clearOfFire, fireEscape, fireOuts, fireToPutOut, isFireCell, straightWalk, type BurnWatch, type FireGrid } from '../../skills/survival/fire.ts';
import type { SkillResult } from '../../skills/types.ts';
import { dimensionName, dimWaypointName, type DimensionChange } from '../../world/dimension.ts';
import { entryCells, stepOffCells, type PortalStepOff } from '../nether-trip.ts'; // Track NQ1: the cells a body steps into a portal from, and off it
import type { BlockInfo } from '../../world/types.ts';
import type { ProcessMover } from './goto.ts';
import { BaseProcess, PRIORITY, type ProcessStatus, type StopReason } from './manager.ts';

/** Default search radius for portal blocks (setting `portalRadius`). */
export const DEFAULT_PORTAL_RADIUS = 64;
/** How long to stand in the portal before giving up on one attempt, ms. */
export const PORTAL_WAIT_MS = 15_000;
/**
 * Track NQ1: ticks a body stays off a portal it was in before stepping in again. BDS takes an entry only after the body
 * was off the portal a moment (the stays: a step in at once after stepping out of the arrival portal waited 15 s in
 * vain, 6 of 20 stays; a step off for 20 ticks and in again went through, every time).
 */
export const PORTAL_OFF_TICKS = 20;

export interface PortalWorld {
  readonly self: { readonly dimension: number; readonly pos: Vec3 };
  blockAt(p: Vec3): BlockInfo | undefined;
  find(pred: (b: BlockInfo, p: Vec3) => boolean, opts: { origin: Vec3; radius: number; max: number }): Vec3[];
  readonly dimensions: { onChange(fn: (e: DimensionChange) => void): () => void; readonly changing: boolean };
  waitForChunks(radius: number, opts?: { center?: Vec3; timeoutMs?: number }): Promise<void>;
}

export interface PortalLoop {
  readonly state: { readonly pos: Vec3; readonly ready: boolean };
  setCommand(c: Partial<{ forward: number; strafe: number; yaw: number; pitch: number; jump: boolean; sneak: boolean; sprint: boolean }>): void;
  release(): void;
  waitTicks(n: number): Promise<void>;
}

/** The waypoint store's part the trips use (waypoints/store.ts satisfies it). */
export interface PortalWaypoints {
  get(name: string): { x: number; y: number | null; z: number } | undefined;
  set(name: string, p: { x: number; y: number | null; z: number }, opts?: { auto?: boolean }): unknown;
}

export interface PortalDeps {
  world: PortalWorld;
  loop: PortalLoop;
  mover: ProcessMover;
  /** The navigator's grid (stand checks for the cells beside the portal; `perch`: a magma floor to step off onto). */
  grid: { stand(x: number, y: number, z: number): number | undefined; perch?(x: number, y: number, z: number): number | undefined };
  waypoints?: PortalWaypoints | undefined;
  position(): Vec3 | undefined;
  radius?: () => number;
  log?: Logger;
  now?: () => number;
  /** Track NP1: a trip left through the portal `from` (its lowest block) and came out of `to` (the portal book). */
  onTrip?(from: { dim: number; pos: Vec3 }, to: { dim: number; pos: Vec3 }): void;
  /**
   * Track NP1: the arrival portal has no cell to step out onto (over lava, a drop, in a wall): make one (skills/portal/
   * frame.ts arrivalFix: natural blocks dug, throwaway blocks into the floor, never the frame); what was done, else
   * undefined.
   */
  fixArrival?(base: Vec3): Promise<string | undefined>;
}

/** `stuck` (Track NQ1): the body is in a portal it cannot step off and in again (nothing to stand on in front of it). */
export type PortalOutcome = SkillResult & { from?: number; to?: number; departure?: Vec3; arrival?: Vec3; ms?: number; stuck?: boolean; /** Track NP1: what made a place to stand in front of the arrival portal. */ platform?: string };

export type PortalPhase = 'find' | 'walk' | 'enter' | 'wait' | 'arrive' | 'out';

const key = (p: Vec3): string => `${p.x},${p.y},${p.z}`;

/** The lowest portal block of the column at `p` (portals are 2+ high). */
export function portalBase(world: Pick<PortalWorld, 'blockAt'>, p: Vec3): Vec3 {
  let y = p.y;
  while (world.blockAt({ x: p.x, y: y - 1, z: p.z })?.name === 'portal' && p.y - y < 24) y--;
  return { x: p.x, y, z: p.z };
}

/** The two cells a body enters a portal block from: in front of and behind it (`portal_axis` x: the portal spans x, faces z). */
export function portalSides(world: Pick<PortalWorld, 'blockAt'>, base: Vec3): Vec3[] {
  const axis = world.blockAt(base)?.states.portal_axis;
  const faceZ = axis !== 'z'; // 'x' (or unknown): step in along z
  return faceZ
    ? [
        { x: base.x, y: base.y, z: base.z - 1 },
        { x: base.x, y: base.y, z: base.z + 1 },
      ]
    : [
        { x: base.x - 1, y: base.y, z: base.z },
        { x: base.x + 1, y: base.y, z: base.z },
      ];
}

/** Track NQ1: the feet height of a body in feet cell `p` (the navigator's grid: NaN for none; undefined: not known). */
export function feetIn(grid: { stand(x: number, y: number, z: number): number | undefined }, p: Vec3): number | undefined {
  return grid.stand(p.x, p.y, p.z);
}

/** The body's half width: its box is 0.6 wide. */
const HALF_WIDTH = 0.3;

/**
 * Track NQ1: does a body with its feet at `pos` touch a portal block (its box, 0.6 wide and 1.8 high, in any portal
 * cell). The server sends a body on only after it entered afresh: one still touching the portal never left it.
 */
export function touchesPortal(world: Pick<PortalWorld, 'blockAt'>, pos: Vec3): boolean {
  const e = 1e-3;
  for (const dx of [-HALF_WIDTH + e, HALF_WIDTH - e]) {
    for (const dz of [-HALF_WIDTH + e, HALF_WIDTH - e]) {
      for (const dy of [0.01, 0.9, 1.79]) {
        if (world.blockAt({ x: Math.floor(pos.x + dx), y: Math.floor(pos.y + dy), z: Math.floor(pos.z + dz) })?.name === 'portal') return true;
      }
    }
  }
  return false;
}

/** Nearest portal block within `radius` of `from` (lowest block of its column), or undefined. */
export function findPortal(world: Pick<PortalWorld, 'find' | 'blockAt'>, from: Vec3, radius: number): Vec3 | undefined {
  const found = world.find((b) => b.name === 'portal', { origin: from, radius, max: 64 });
  let best: Vec3 | undefined;
  let bd = Infinity;
  for (const p of found) {
    const d = Math.hypot(p.x + 0.5 - from.x, p.y - from.y, p.z + 0.5 - from.z);
    if (d < bd) {
      bd = d;
      best = p;
    }
  }
  return best && world.blockAt(best) ? portalBase(world, best) : best;
}

export class PortalProcess extends BaseProcess {
  readonly name = 'portal';
  readonly kind = 'user' as const;
  readonly target: number;
  phase: PortalPhase = 'find';
  /** The portal block used to leave (lowest of its column). */
  departure: Vec3 | undefined;
  private readonly d: PortalDeps;
  private readonly log: Logger;
  private readonly now: () => number;
  private resolve!: (r: PortalOutcome) => void;
  readonly result: Promise<PortalOutcome>;
  private attempts = 0;
  private startAt = 0;
  private from: number;
  private offChange: (() => void) | undefined;
  /** The server's ack of the change into the target (world/dimension.ts 'arrived'). */
  arrived: DimensionChange | undefined;
  /** ms from standing in the portal to the change_dimension. */
  private inPortalMs: number | undefined;
  private line = 'looking for a portal';

  constructor(target: number, deps: PortalDeps) {
    super();
    this.target = target;
    this.d = deps;
    this.log = deps.log ?? silentLogger;
    this.now = deps.now ?? (() => performance.now());
    this.from = deps.world.self.dimension;
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    this.offChange = deps.world.dimensions.onChange((e) => {
      if (e.phase === 'arrived' && e.to === this.target) this.arrived = e;
    });
  }

  get priority(): number {
    return PRIORITY.user;
  }

  status(): ProcessStatus {
    return { line: `portal to the ${dimensionName(this.target)}: ${this.line}` };
  }

  protected run(t: number): void {
    void this.trip(t).then(
      (r) => {
        if (t !== this.token || !r) return;
        this.end(r);
      },
      (e: unknown) => {
        if (t === this.token) this.end({ ok: false, reason: e instanceof Error ? e.message : String(e) });
      },
    );
  }

  protected halt(): void {
    this.d.loop.release();
    this.d.mover.cancel();
  }

  protected override onStopped(reason: StopReason): void {
    this.offChange?.();
    this.resolve({ ok: false, reason: reason === 'replaced' ? 'replaced' : 'interrupted' });
  }

  private end(r: PortalOutcome): void {
    this.offChange?.();
    this.d.loop.release();
    this.resolve(r);
    this.finish();
  }

  /** One attempt from the current state (a resume starts here again); undefined = superseded. */
  private async trip(t: number): Promise<PortalOutcome | undefined> {
    const { world } = this.d;
    if (world.self.dimension === this.target && !world.dimensions.changing) return this.onArrival(t);
    this.from = world.self.dimension;
    this.phase = 'find';
    const portal = await this.locate(t);
    if (t !== this.token) return undefined;
    if (!('base' in portal)) return portal;
    const base = portal.base;
    this.departure = base;
    // walk to a cell the body steps in from (Track NQ1: every column's front and back, a step down in, the frame's sides)
    this.phase = 'walk';
    const sides = entryCells((p) => world.blockAt(p), base, (p) => feetIn(this.d.grid, p));
    // (Track NQ1: a body in this portal, back at once after an arrival, steps off it first: the server sends a body on
    // only after a fresh entry; with nowhere to step off it waits there once. A body on a magma cell beside the portal,
    // stepped off onto it, steps in from there.)
    const offs = this.stepOffs(base);
    const me = this.d.position() ?? world.self.pos;
    const inside = world.blockAt(floorCell(me))?.name === 'portal' && Math.hypot(me.x - base.x - 0.5, me.z - base.z - 0.5) < 4;
    const onOff = inside ? undefined : offs.find((o) => o.sneak && Math.hypot(o.stand.x + 0.5 - me.x, o.stand.z + 0.5 - me.z) < 0.6);
    let into: Vec3;
    const byMe = (a: PortalStepOff, b: PortalStepOff): number => Math.hypot(a.stand.x + 0.5 - me.x, a.stand.z + 0.5 - me.z) - Math.hypot(b.stand.x + 0.5 - me.x, b.stand.z + 0.5 - me.z);
    let off: PortalStepOff | undefined = [...offs].sort(byMe)[0];
    if (inside) {
      into = floorCell(me);
      if (off) {
        this.line = `stepping out of the portal at ${base.x} ${base.y} ${base.z} to step in again`;
        if (!(await this.stepOff(t, off))) {
          if (t !== this.token) return undefined;
          return { ok: false, reason: `could not step out of the portal at ${key(base)} to step in again`, stuck: true };
        }
        await this.d.loop.waitTicks(PORTAL_OFF_TICKS);
        if (t !== this.token) return undefined;
        into = off.into;
      }
    } else if (onOff) {
      into = onOff.into;
      off = onOff;
    } else {
      if (sides.length === 0) return { ok: false, reason: `no free cell in front of the portal at ${key(base)}` };
      this.line = `walking to the portal at ${base.x} ${base.y} ${base.z}`;
      const goal: NavGoal = sides.length === 1 ? { type: 'block', p: sides[0]!.stand } : { type: 'any', goals: sides.map((e) => ({ type: 'block' as const, p: e.stand })) };
      // (Track NQ1: a body that starts by the portal may have just stepped out of it: off it a moment before stepping in)
      const byPortal = Math.hypot(me.x - base.x - 0.5, me.z - base.z - 0.5) < 3;
      const w = await this.d.mover.goto(goal, { timeoutTicks: 6000 });
      if (t !== this.token) return undefined;
      if (!w.ok) return { ok: false, reason: `could not reach the portal at ${key(base)}: ${w.reason ?? 'failed'}` };
      if (byPortal) {
        await this.d.loop.waitTicks(PORTAL_OFF_TICKS);
        if (t !== this.token) return undefined;
      }
      // the cell walked to, and the portal block stepped into from it
      const at = this.d.position() ?? world.self.pos;
      const e = [...sides].sort((a, b) => Math.hypot(a.stand.x + 0.5 - at.x, a.stand.z + 0.5 - at.z) - Math.hypot(b.stand.x + 0.5 - at.x, b.stand.z + 0.5 - at.z))[0]!;
      into = e.into;
      off = { stand: e.stand, into: e.into, sneak: false };
    }
    // step in and wait
    for (; this.attempts < 2; this.attempts++) {
      this.phase = 'enter';
      this.line = `stepping into the portal at ${base.x} ${base.y} ${base.z}`;
      await this.stepTo(t, { x: into.x + 0.5, y: into.y, z: into.z + 0.5 }, 0.3, off?.sneak === true);
      if (t !== this.token) return undefined;
      this.phase = 'wait';
      this.line = `waiting in the portal at ${base.x} ${base.y} ${base.z}`;
      this.startAt = this.now();
      while (this.now() - this.startAt < PORTAL_WAIT_MS) {
        await this.d.loop.waitTicks(1);
        if (t !== this.token) return undefined;
        if (world.self.dimension === this.target) {
          this.inPortalMs = Math.round(this.now() - this.startAt);
          return this.onArrival(t);
        }
      }
      // the server did not move us (it sends a body on only after a fresh entry): the whole box off the portal and in
      // again (Track NQ1: onto a magma floor sneaking where no cell in front stands; nowhere: no second wait)
      this.log.warn(`portal: no dimension change after ${PORTAL_WAIT_MS / 1000} s in the portal at ${key(base)} (attempt ${this.attempts + 1})`);
      if (this.attempts > 0) break;
      if (!off) return { ok: false, reason: `the portal at ${key(base)} has no place in front of it to step out onto and in again`, stuck: true };
      if (!(await this.stepOff(t, off))) {
        if (t !== this.token) return undefined;
        return { ok: false, reason: `could not step out of the portal at ${key(base)} to step in again`, stuck: true };
      }
      await this.d.loop.waitTicks(PORTAL_OFF_TICKS);
      if (t !== this.token) return undefined;
      into = off.into;
    }
    return { ok: false, reason: `stood in the portal at ${key(base)} twice for ${PORTAL_WAIT_MS / 1000} s without travelling` };
  }

  /** The portal to use: this dimension's `portal` waypoint, else the nearest portal block. */
  private async locate(t: number): Promise<{ base: Vec3 } | PortalOutcome> {
    const { world } = this.d;
    const me = this.d.position() ?? world.self.pos;
    const radius = this.d.radius?.() ?? DEFAULT_PORTAL_RADIUS;
    const wpName = dimWaypointName(this.from, 'portal');
    const wp = this.d.waypoints?.get(wpName);
    if (wp && wp.y !== null) {
      const p = { x: wp.x, y: wp.y, z: wp.z };
      if (world.blockAt(p) === undefined && Math.hypot(p.x - me.x, p.z - me.z) > 8) {
        // remembered but not loaded: walk there first
        this.line = `walking to the remembered portal at ${p.x} ${p.y} ${p.z}`;
        const r = await this.d.mover.goto({ type: 'near', p, r: 4 }, { timeoutTicks: 12_000 });
        if (t !== this.token) return { ok: false, reason: 'interrupted' };
        if (!r.ok) return { ok: false, reason: `could not reach the remembered portal (${wpName} ${p.x} ${p.y} ${p.z}): ${r.reason ?? 'failed'}` };
      }
      if (world.blockAt(p)?.name === 'portal') return { base: portalBase(world, p) };
      this.log.info(`portal: waypoint ${wpName} ${key(p)} holds no portal block now; searching`);
    }
    const found = findPortal(world, this.d.position() ?? world.self.pos, radius);
    if (found) return { base: found };
    return {
      ok: false,
      reason:
        `no nether portal known in the ${dimensionName(this.from)}: no ${wpName} waypoint and no portal block within ${radius} blocks ` +
        '(!portal build makes one, or stand in front of one and say !wp set portal)',
    };
  }

  /** Walk straight at `to` until the body is within `r` of it horizontally (at most 2 s); `sneak` held on the way and after. */
  private async stepTo(t: number, to: Vec3, r: number, sneak = false): Promise<void> {
    const loop = this.d.loop;
    for (let i = 0; i < 40; i++) {
      const p = loop.state.pos;
      const dx = to.x - p.x;
      const dz = to.z - p.z;
      const d = Math.hypot(dx, dz);
      if (d <= r) break;
      loop.setCommand({ forward: d > 0.8 ? 1 : d > 0.3 ? 0.6 : 0.3, strafe: 0, sprint: false, jump: false, sneak, yaw: yawTowards(dx, dz) });
      await loop.waitTicks(1);
      if (t !== this.token) break;
    }
    if (sneak) loop.setCommand({ forward: 0, strafe: 0, jump: false, sneak: true });
    else loop.release();
    await loop.waitTicks(4);
  }

  /** Track NQ1: where a body in or by the portal at `base` steps off it (stepOffCells: the entry cells, else magma sneaking). */
  private stepOffs(base: Vec3): PortalStepOff[] {
    const { world, grid } = this.d;
    return stepOffCells((p) => world.blockAt(p), base, (p) => feetIn(grid, p), (p) => grid.perch?.(p.x, p.y, p.z));
  }

  /**
   * Track NQ1: the whole box off the portal onto `off` (its centre within 0.1 of the cell's; the stays: a step to within
   * 0.3 left the box in the portal's cell at times, and the server sent the body on only after a second step off, 15 s
   * later), sneaking on a magma floor; true when the box touches no portal cell.
   */
  private async stepOff(t: number, off: PortalStepOff): Promise<boolean> {
    const { world } = this.d;
    const to = { x: off.stand.x + 0.5, y: off.stand.y, z: off.stand.z + 0.5 };
    for (let i = 0; i < 2; i++) {
      await this.stepTo(t, to, 0.1, off.sneak);
      if (t !== this.token) return false;
      if (!touchesPortal(world, this.d.position() ?? world.self.pos)) return true;
    }
    return false;
  }

  /** In the target dimension: wait for the ground, record both portals, step out. */
  private async onArrival(t: number): Promise<PortalOutcome | undefined> {
    const { world } = this.d;
    this.phase = 'arrive';
    this.line = `arrived in the ${dimensionName(this.target)}`;
    const ms = this.inPortalMs;
    // BDS ignores movement until the client answered its dimension_change_ack (world/dimension.ts does):
    // wait for it, then for the move_player with the exact position, then for the chunks around
    const ackBy = this.now() + 30_000;
    while (world.dimensions.changing && this.now() < ackBy) {
      await this.d.loop.waitTicks(2);
      if (t !== this.token) return undefined;
    }
    await this.d.loop.waitTicks(10);
    await world.waitForChunks(1, { timeoutMs: 20_000 }).catch(() => undefined);
    if (t !== this.token) return undefined;
    const here = this.d.position() ?? world.self.pos;
    const near = findPortal(world, here, 4);
    if (near && this.d.waypoints) {
      this.d.waypoints.set(dimWaypointName(this.target, 'portal'), near, { auto: true });
      if (this.departure && this.from !== this.target) this.d.waypoints.set(dimWaypointName(this.from, 'portal'), this.departure, { auto: true });
    }
    if (near && this.departure && this.from !== this.target) this.d.onTrip?.({ dim: this.from, pos: this.departure }, { dim: this.target, pos: near });
    // out of the portal (else the next trip needs a step out first, and the planner treats it as a hazard)
    this.phase = 'out';
    let platform: string | undefined;
    if (near) {
      // (Track NQ1: in front of any column of the portal, a step up, beside the frame: entryCells; the whole box off the
      // portal, else the next trip through it waits in vain. A magma floor is no place to stand: the body stays in.)
      let out = entryCells((p) => world.blockAt(p), near, (p) => feetIn(this.d.grid, p), true);
      if (!out.length && this.d.fixArrival) {
        // Track NP1: nothing to stand on in front of it (over lava, a drop, a wall): a place made, never the frame broken
        this.line = `making a place to stand in front of the portal at ${near.x} ${near.y} ${near.z}`;
        platform = await this.d.fixArrival(near);
        if (t !== this.token) return undefined;
        if (platform) {
          await this.d.loop.waitTicks(4);
          out = entryCells((p) => world.blockAt(p), near, (p) => feetIn(this.d.grid, p), true);
        }
      }
      if (out.length) {
        const goal: NavGoal = out.length === 1 ? { type: 'block', p: out[0]!.stand } : { type: 'any', goals: out.map((e) => ({ type: 'block' as const, p: e.stand })) };
        const me = this.d.position() ?? here;
        if (touchesPortal(world, me)) {
          // the start cell is a hazard to the planner: off by hand onto the nearest
          const o = [...out].sort((a, b) => Math.hypot(a.stand.x + 0.5 - me.x, a.stand.z + 0.5 - me.z) - Math.hypot(b.stand.x + 0.5 - me.x, b.stand.z + 0.5 - me.z))[0]!;
          await this.stepOff(t, { stand: o.stand, into: o.into, sneak: false });
        } else {
          await this.d.mover.goto(goal, { timeoutTicks: 200 });
        }
      }
    }
    if (t !== this.token) return undefined;
    return { ok: true, from: this.from, to: this.target, ...(this.departure ? { departure: this.departure } : {}), ...(near ? { arrival: near } : {}), ...(ms !== undefined ? { ms } : {}), ...(platform ? { platform } : {}) };
  }
}

export interface FireDeps {
  watch: BurnWatch;
  grid: FireGrid;
  mover: ProcessMover;
  position(): Vec3 | undefined;
  /** Eat now (the survival kit's forced eat), optional. */
  eat?: () => Promise<unknown>;
  log?: Logger;
  /** strike the fire block in cell `p` (fire and soul fire go out at once); true when the cell holds no fire after. */
  extinguish?: (p: Vec3) => Promise<boolean>;
  /** does the planner find a walk from the body to the feet cell `to` (a short search on the cached grid): false no, undefined no start node. */
  plans?: (from: Vec3, to: Vec3) => boolean | undefined;
  /** the input loop, for a straight walk by hand through fire the planner never enters. */
  loop?: PortalLoop;
  /** drink a carried fire resistance potion; true when drunk. */
  drinkFireResistance?: () => Promise<boolean>;
  /** place a block in the feet cell (pillar up one: a block placed into fire or lava replaces it); true when the feet rose. */
  pillar?: () => Promise<boolean>;
  /** the bot's health (the potion after the way out). */
  health?: () => number;
  now?: () => number;
}

/** one escape's time bound, ms. */
export const FIRE_EPISODE_MS = 20_000;
/** one escape's steps at most (a put-out, a walk, a hand walk, a drink, a pillar each count one). */
export const FIRE_STEPS = 16;
/** the ways out the planner is asked about each step (nearest first). */
export const FIRE_PLAN_TRIES = 8;
/** still burning out of the fire at this health or less: drink a fire resistance potion when one is carried. */
export const FIRE_POTION_HEALTH = 10;

/** How one escape ended. */
export type FireEnd = 'out' | 'resisted' | 'none' | 'gone';

const cellKey = (p: Vec3): string => `${p.x},${p.y},${p.z}`;
/** The feet cell of a body at `p`. */
const floorCell = (p: Vec3): Vec3 => ({ x: Math.floor(p.x), y: Math.floor(p.y + 1e-6), z: Math.floor(p.z) });

/**
 * Escape from fire / lava damage (priority above flee: lava kills in seconds). put out the fire the body stands
 * in, walk to the nearest way out the planner plans (a failed walk drops that cell, the next is tried at once), in lava
 * swim and climb out by hand, else put out the fire on the straight line to a way out, else walk it by hand through the
 * fire, else drink a fire resistance potion, else pillar up one (docs/dev/survival.md "The fire escape").
 */
export class FireProcess extends BaseProcess {
  readonly name = 'fire';
  readonly kind = 'auto' as const;
  protected override persistent = true;
  private readonly d: FireDeps;
  private readonly log: Logger;
  private readonly now: () => number;
  private episode: { to: Vec3 | undefined; startAt: number; step: string } | undefined;
  private ateAt = -Infinity;
  readonly stats = { escapes: 0, noEscape: 0, eats: 0, putOut: 0, walks: 0, failedWalks: 0, handWalks: 0, climbs: 0, drinks: 0, pillars: 0 };
  /** how the last escape ended. */
  lastEnd: FireEnd | undefined;
  /** Track NQ1: true while a carried fire resistance potion goes first (the quartz trip in the Nether); settable. */
  drinkFirst: (() => boolean) | undefined;

  constructor(deps: FireDeps) {
    super();
    this.d = deps;
    this.log = deps.log ?? silentLogger;
    this.now = deps.now ?? (() => performance.now());
  }

  get priority(): number {
    return PRIORITY.flee + 1;
  }

  override wants(): boolean {
    this.d.watch.sample();
    if (this.episode !== undefined) return true;
    if (!this.d.watch.hurtByFire()) return false;
    if (this.d.watch.fireResistant()) return false; // fire and lava do not hurt it now
    // already on a cell clear of fire and lava: the flames on the body go out by themselves (about 8 s)
    const me = this.d.position();
    if (!me) return false;
    return fireEscape(this.d.grid, me, 0) === undefined; // radius 0: the own cell, when it is clear
  }

  status(): ProcessStatus {
    const e = this.episode;
    const to = e?.to;
    return { line: to ? `escaping the fire to ${to.x} ${to.y} ${to.z} (${e.step})` : `burning: ${e?.step ?? 'eating'}` };
  }

  protected run(t: number): void {
    const me = this.d.position();
    if (!me) return;
    const outs = fireOuts(this.d.grid, me);
    const first = outs[0];
    this.episode = { to: first?.p, startAt: this.now(), step: 'start' };
    if (first) this.stats.escapes++;
    else this.stats.noEscape++;
    this.log.warn(
      `fire: burning and hurt at ${me.x.toFixed(1)} ${me.y.toFixed(1)} ${me.z.toFixed(1)}; ${first ? `${outs.length} way(s) out within 6, the nearest ${first.kind} ${first.p.x} ${first.p.y} ${first.p.z}` : 'no safe cell within 6 blocks'}`,
    );
    void (async () => {
      const end = await this.escape(t).catch((e: unknown) => {
        this.log.warn(`fire: the escape failed: ${String(e)}`);
        return 'none' as const;
      });
      if (t !== this.token) return;
      this.lastEnd = end;
      if (end === 'none' && first) this.stats.noEscape++;
      const me2 = this.d.position();
      const inFire = me2 ? !clearOfFire(this.d.grid, floorCell(me2)) : true;
      this.log.info(`fire: ${end === 'out' ? 'out of the fire' : end === 'resisted' ? 'fire resistance on' : 'no way out found'} after ${((this.now() - (this.episode?.startAt ?? this.now())) / 1000).toFixed(1)} s`);
      // still burning out of the fire, health low: a fire resistance potion ends the burning's damage
      if (end === 'out' && !inFire && this.d.watch.burning() && (this.d.health?.() ?? 20) <= FIRE_POTION_HEALTH && !this.d.watch.fireResistant()) await this.drink(t);
      if (t !== this.token) return;
      if (this.d.eat && !inFire && this.now() - this.ateAt > 10_000) {
        this.ateAt = this.now();
        this.stats.eats++;
        await this.d.eat().catch(() => undefined);
      }
      if (t !== this.token) return;
      // nothing worked: a second before the next try (the fire may burn out; not a try every tick)
      if (end === 'none') await (this.d.loop ? this.d.loop.waitTicks(20) : new Promise((r) => setTimeout(r, 1000)));
      if (t !== this.token) return;
      this.episode = undefined;
      this.yieldControl();
    })();
  }

  /** the steps of one escape (see the class comment). */
  private async escape(t: number): Promise<FireEnd> {
    const grid = this.d.grid;
    const tried = new Set<string>();
    const putOutFailed = new Set<string>();
    const handTried = new Set<string>();
    let drank = false;
    let pillared = false;
    const deadline = this.now() + FIRE_EPISODE_MS;
    // Track NQ1: the potion first while the quartz trip runs (the Nether's fire and lava kill faster than a walk out)
    if (this.drinkFirst?.() && !this.d.watch.fireResistant() && this.d.drinkFireResistance) {
      drank = true;
      if (await this.drink(t)) return 'resisted';
      if (t !== this.token) return 'gone';
    }
    for (let step = 0; step < FIRE_STEPS && this.now() < deadline; step++) {
      if (t !== this.token) return 'gone';
      const me = this.d.position();
      if (!me) return 'none';
      const cell = floorCell(me);
      // 1 the fire the body stands in: a strike puts it out
      if (this.d.extinguish) {
        for (const p of [cell, { x: cell.x, y: cell.y + 1, z: cell.z }]) {
          if (!isFireCell(grid, p) || putOutFailed.has(cellKey(p))) continue;
          this.step('putting out the fire it stands in');
          if (!(await this.putOut(p))) putOutFailed.add(cellKey(p));
          if (t !== this.token) return 'gone';
        }
      }
      if (this.d.watch.fireResistant()) return 'resisted';
      if (clearOfFire(grid, cell) && !this.inLava()) return 'out';
      const all = fireOuts(grid, me);
      const outs = all.filter((o) => !tried.has(cellKey(o.p)));
      // 2a in lava a block deep (a burnt floor over it; the planner has no node to start from there, and a walk it plans
      // from the body's fall fails at once): swim and climb out by hand first, the nearest way out, failed walks or not
      if (this.inLava() && this.d.loop) {
        const up = all.find((o) => o.kind !== 'snow' && !handTried.has(cellKey(o.p)) && climbWalk(grid, me, o.p));
        if (up) {
          handTried.add(cellKey(up.p));
          if (this.episode) this.episode.to = up.p;
          this.step(`climbing out of the lava to ${up.p.x} ${up.p.y} ${up.p.z}`);
          this.stats.climbs++;
          await this.walkStraight(t, up.p, true);
          continue;
        }
      }
      // 2 a walk the planner plans, nearest first; a walk that fails drops its cell and the next goes at once
      let walked = false;
      let noStart = false;
      for (const o of outs.slice(0, FIRE_PLAN_TRIES)) {
        const plan = this.d.plans?.(me, o.p);
        if (plan === false) {
          tried.add(cellKey(o.p));
          continue;
        }
        if (plan === undefined && this.d.plans) {
          noStart = true; // no start node (fire round the feet): put out or step first
          break;
        }
        if (this.episode) this.episode.to = o.p;
        this.step(`walking to the ${o.kind} ${o.p.x} ${o.p.y} ${o.p.z}`);
        this.stats.walks++;
        const r = await this.d.mover.goto({ type: 'block', p: o.p }, { timeoutTicks: 120, sprint: true });
        if (t !== this.token) return 'gone';
        const at = this.d.position();
        if (r.ok && at && (clearOfFire(grid, floorCell(at)) || o.kind !== 'cell')) return 'out';
        tried.add(cellKey(o.p));
        this.stats.failedWalks++;
        this.log.info(`fire: the walk to ${o.p.x} ${o.p.y} ${o.p.z} ${r.ok ? 'ended in the fire again' : `failed (${r.reason ?? 'failed'})`}; the next way out`);
        walked = true;
        break;
      }
      if (walked) continue;
      // 3 the fire on the straight line to the nearest way out the body can walk to straight (else round the body): put out
      const line = outs.find((o) => o.kind !== 'snow' && straightWalk(grid, me, o.p));
      if (this.d.extinguish) {
        const cells = fireToPutOut(grid, me, line?.p).filter((p) => !putOutFailed.has(cellKey(p)));
        if (cells.length > 0) {
          this.step(`putting out ${cells.length} fire(s)${line ? ` on the way to ${line.p.x} ${line.p.y} ${line.p.z}` : ' round it'}`);
          let any = false;
          for (const p of cells.slice(0, 6)) {
            if (await this.putOut(p)) any = true;
            else putOutFailed.add(cellKey(p));
            if (t !== this.token) return 'gone';
          }
          if (any) {
            for (const k of [...tried]) if (k) tried.delete(k); // the scene changed: every way out may plan now
            continue;
          }
        }
      }
      // 4 by hand, straight through the fire (the planner never enters a fire cell)
      if (line && this.d.loop && !handTried.has(cellKey(line.p))) {
        handTried.add(cellKey(line.p));
        if (this.episode) this.episode.to = line.p;
        this.step(`walking straight through the fire to ${line.p.x} ${line.p.y} ${line.p.z}`);
        this.stats.handWalks++;
        await this.walkStraight(t, line.p);
        continue;
      }
      if (noStart && outs.length > 0 && !this.d.loop && !this.d.extinguish) {
        // the old rule without the new deps: the nearest way out, walked by the navigator
        const o = outs[0]!;
        tried.add(cellKey(o.p));
        this.stats.walks++;
        await this.d.mover.goto({ type: 'block', p: o.p }, { timeoutTicks: 120, sprint: true });
        continue;
      }
      // 5 a fire resistance potion
      if (!drank && this.d.drinkFireResistance) {
        drank = true;
        if (await this.drink(t)) return 'resisted';
        continue;
      }
      // 6 pillar up one out of the fire or the lava (a block placed into the feet cell replaces it)
      if (!pillared && this.d.pillar && (isFireCell(grid, cell) || this.inLava())) {
        pillared = true;
        this.step('pillaring up out of it');
        this.stats.pillars++;
        await this.d.pillar().catch(() => false);
        continue;
      }
      return 'none';
    }
    return 'none';
  }

  private step(s: string): void {
    if (this.episode) this.episode.step = s;
    this.log.info(`fire: ${s}`);
  }

  private inLava(): boolean {
    return this.d.watch.touchesLava();
  }

  private async putOut(p: Vec3): Promise<boolean> {
    const ok = await this.d.extinguish!(p).catch(() => false);
    if (ok) this.stats.putOut++;
    return ok;
  }

  private async drink(t: number): Promise<boolean> {
    if (!this.d.drinkFireResistance) return false;
    if (this.episode) this.episode.step = 'a fire resistance potion, if one is carried';
    const ok = await this.d.drinkFireResistance().catch(() => false);
    if (t !== this.token) return false;
    if (ok) {
      this.stats.drinks++;
      this.log.info('fire: drank a fire resistance potion');
    }
    return ok;
  }

  /**
   * walk straight at the centre of cell `to`, sprinting, at most 2 s (PortalProcess.stepTo with a sprint);
   * `climb`: out of lava, the jump key held while the body touches lava, at most 5 s (lava 2 deep: the rise alone
   * about 2 s), no sprint.
   */
  private async walkStraight(t: number, to: Vec3, climb = false): Promise<void> {
    const loop = this.d.loop!;
    const cx = to.x + 0.5;
    const cz = to.z + 0.5;
    for (let i = 0; i < (climb ? 100 : 40); i++) {
      const p = loop.state.pos;
      const dx = cx - p.x;
      const dz = cz - p.z;
      if (Math.hypot(dx, dz) <= 0.3 && (!climb || !this.inLava())) break;
      const jump = climb && this.inLava();
      loop.setCommand({ forward: Math.hypot(dx, dz) > 0.8 || jump ? 1 : 0.6, strafe: 0, sprint: !climb && Math.hypot(dx, dz) > 1.2, jump, sneak: false, yaw: yawTowards(dx, dz) });
      await loop.waitTicks(1);
      if (t !== this.token) break;
    }
    loop.release();
    await loop.waitTicks(2);
  }

  protected halt(): void {
    this.d.mover.cancel();
    this.d.loop?.release();
  }

  protected override reset(): void {
    this.episode = undefined;
  }
}
