// Pen detection (docs/dev/food.md "Pens"): is a mob standing inside a fenced area?
//
// A small flood fill on one layer (the mob's feet level) over the terrain classes of the loaded
// blocks, 4-connected, starting at the mob's cell. A cell is a wall when a mob cannot walk into it:
// a fence, wall or fence gate (open or closed: an open gate is still the owner's pen) or anything
// else at least 1.5 high, or a block with a collision box whose cell above also has one (a two-high
// wall). Everything else (air, grass, flowers, a single solid block a mob can hop onto, water) is open.
// The mob is penned when the fill stays within `PEN_RADIUS` (12) blocks of the start on both axes and
// at least one wall cell it touched is a fence, wall or gate (a cave pocket or a house without
// fences is not a pen). A cell that is not loaded counts as open (unknown: not a pen).
//
// The fill visits at most (2 x 12 + 1)^2 = 625 cells; the result is kept for every cell of the
// filled area (a second mob in the same pen costs one map lookup) for `ttlMs` (10 s), so fences
// built or broken are seen within that time.
import type { BlockInfo, Vec3 } from '../../world/types.ts';
import { classify, type TerrainClass } from '../terrain/classify.ts';
import type { Goal } from '../nav/goals.ts';
import type { GotoOptions, SkillResult } from '../types.ts';

export const PEN_RADIUS = 12;

/**
 * The pen at a point the owner gave (`chorePen`, `!breed pen`): the feet block inside the pen, or the ground
 * block under it (what the debug screen shows under the feet), or one above: the first of the three levels
 * whose fill finds a fenced pen. undefined when none does.
 */
export function penNear(penAt: (feet: Vec3) => Pen | undefined, p: Vec3): Pen | undefined {
  for (const dy of [0, 1, -1]) {
    const pen = penAt({ x: Math.floor(p.x) + 0.5, y: Math.floor(p.y) + dy, z: Math.floor(p.z) + 0.5 });
    if (pen) return pen;
  }
  return undefined;
}
/** A pen keeps at least this many adults of each kind (the hunt never goes below it). */
export const PEN_KEEP = 2;

export interface PenWorld {
  blockAt(p: Vec3): BlockInfo | undefined;
}

export interface Pen {
  /** `x,y,z` of the interior's lowest (x, then z) cell: the same for every mob of the pen. */
  id: string;
  /** Feet level of the interior. */
  y: number;
  min: { x: number; z: number };
  max: { x: number; z: number };
  /** Interior cells. */
  cells: number;
  /** Fence / wall / gate cells on the rim. */
  fences: number;
}

/** A fence, wall, fence gate, or anything as high as one (1.5). */
export function fenceLike(c: TerrainClass): boolean {
  return c.connect === 'fence' || c.openable === 'gate' || c.name.endsWith('_wall') || c.top > 1;
}

const ck = (x: number, z: number): string => `${x},${z}`;

/**
 * The pen around the feet position `feet` (a mob's), or undefined when the fill escapes, reaches an
 * unloaded block, or meets no fence. Pure apart from the world lookups.
 */
export function detectPen(world: PenWorld, feet: Vec3, radius = PEN_RADIUS, interior?: string[]): Pen | undefined {
  const x0 = Math.floor(feet.x);
  const z0 = Math.floor(feet.z);
  // a mob on a slab or a path block stands a little above its cell: the cell it is in
  const y = Math.floor(feet.y + 0.01);
  const cls = (x: number, yy: number, z: number): TerrainClass | null | undefined => {
    const b = world.blockAt({ x, y: yy, z });
    return b ? classify(b) : null;
  };
  /** 1 wall (fence-like), 2 wall (two-high), 0 open, -1 unknown. */
  const kind = (x: number, z: number): number => {
    const c = cls(x, y, z);
    if (c === null || c === undefined) return -1;
    if (fenceLike(c)) return 1; // an open gate (no collision box) is still the pen's wall
    if (c.boxes.length === 0) return 0;
    const up = cls(x, y + 1, z);
    if (up === null || up === undefined) return -1;
    return up.boxes.length > 0 ? 2 : 0;
  };
  const seen = new Set<string>([ck(x0, z0)]);
  const stack: [number, number][] = [[x0, z0]];
  const walls = new Set<string>();
  let fences = 0;
  let cells = 0;
  let minX = x0;
  let maxX = x0;
  let minZ = z0;
  let maxZ = z0;
  let first = { x: x0, z: z0 };
  while (stack.length) {
    const [x, z] = stack.pop()!;
    if (Math.abs(x - x0) > radius || Math.abs(z - z0) > radius) return undefined;
    cells++;
    interior?.push(ck(x, z));
    if (x < first.x || (x === first.x && z < first.z)) first = { x, z };
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
    for (const [dx, dz] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const nx = x + dx;
      const nz = z + dz;
      const k = ck(nx, nz);
      if (seen.has(k) || walls.has(k)) continue;
      const w = kind(nx, nz);
      if (w < 0) return undefined;
      if (w > 0) {
        walls.add(k);
        if (w === 1) fences++;
        continue;
      }
      seen.add(k);
      stack.push([nx, nz]);
    }
  }
  if (fences === 0) return undefined;
  return { id: `${first.x},${y},${first.z}`, y, min: { x: minX, z: minZ }, max: { x: maxX, z: maxZ }, cells, fences };
}

/** detectPen with a per-cell memory (`ttlMs`), for many mobs every second. */
export class PenDetector {
  private readonly world: PenWorld;
  private readonly now: () => number;
  private readonly ttlMs: number;
  /** `x,y,z` -> pen (or null = not penned) and when it was computed. */
  private readonly memo = new Map<string, { pen: Pen | null; at: number }>();
  /** Fills run (tests and status). */
  fills = 0;

  constructor(world: PenWorld, opts: { now?: () => number; ttlMs?: number } = {}) {
    this.world = world;
    this.now = opts.now ?? (() => performance.now());
    this.ttlMs = opts.ttlMs ?? 10_000;
  }

  /** The pen around a feet position, or undefined. */
  penAt(feet: Vec3): Pen | undefined {
    const x = Math.floor(feet.x);
    const y = Math.floor(feet.y + 0.01);
    const z = Math.floor(feet.z);
    const k = `${x},${y},${z}`;
    const now = this.now();
    const m = this.memo.get(k);
    if (m && now - m.at < this.ttlMs) return m.pen ?? undefined;
    this.fills++;
    const interior: string[] = [];
    const pen = detectPen(this.world, feet, PEN_RADIUS, interior) ?? null;
    if (this.memo.size > 20_000) this.memo.clear();
    // every interior cell answers for the whole pen (a second mob in it costs one lookup)
    if (pen) for (const c of interior) this.memo.set(`${c.slice(0, c.indexOf(','))},${y},${c.slice(c.indexOf(',') + 1)}`, { pen, at: now });
    else this.memo.set(k, { pen: null, at: now });
    return pen ?? undefined;
  }

  /** Forget everything (blocks changed a lot, tests). */
  clear(): void {
    this.memo.clear();
  }
}

/** Is the feet position inside the pen or on its rim (the fence line, e.g. standing in the open gate)? */
export function inPenOrRim(pen: Pen, p: Vec3): boolean {
  return p.x >= pen.min.x - 1 && p.x < pen.max.x + 2 && p.z >= pen.min.z - 1 && p.z < pen.max.z + 2 && Math.abs(Math.floor(p.y + 0.01) - pen.y) <= 2;
}

/** Fence gates on the pen's rim (its fence line), open or closed. */
export function penGates(world: PenWorld, pen: Pen): { p: Vec3; open: boolean }[] {
  const out: { p: Vec3; open: boolean }[] = [];
  const at = (x: number, z: number): void => {
    const p = { x, y: pen.y, z };
    const b = world.blockAt(p);
    if (!b) return;
    const c = classify(b);
    if (c.openable === 'gate') out.push({ p, open: c.open });
  };
  for (let x = pen.min.x - 1; x <= pen.max.x + 1; x++) {
    at(x, pen.min.z - 1);
    at(x, pen.max.z + 1);
  }
  for (let z = pen.min.z; z <= pen.max.z; z++) {
    at(pen.min.x - 1, z);
    at(pen.max.x + 1, z);
  }
  return out;
}

/**
 * A spot 3 blocks outside the fence: straight out of the gate nearest to `me` when there is one,
 * else past the side nearest to `me`.
 */
export function penExit(pen: Pen, me: Vec3, gates: readonly Vec3[] = []): Vec3 {
  const g = [...gates].sort((a, b) => Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z))[0];
  if (g) {
    const dx = g.x < pen.min.x ? -3 : g.x > pen.max.x ? 3 : 0;
    const dz = g.z < pen.min.z ? -3 : g.z > pen.max.z ? 3 : 0;
    return { x: g.x + dx + 0.5, y: pen.y, z: g.z + dz + 0.5 };
  }
  const cx = (pen.min.x + pen.max.x) / 2 + 0.5;
  const cz = (pen.min.z + pen.max.z) / 2 + 0.5;
  const sides = [
    { d: me.x - pen.min.x, x: pen.min.x - 4 + 0.5, z: cz },
    { d: pen.max.x - me.x, x: pen.max.x + 4 + 0.5, z: cz },
    { d: me.z - pen.min.z, x: cx, z: pen.min.z - 4 + 0.5 },
    { d: pen.max.z - me.z, x: cx, z: pen.max.z + 4 + 0.5 },
  ].sort((a, b) => a.d - b.d);
  return { x: sides[0]!.x, y: pen.y, z: sides[0]!.z };
}

export interface PenLeaveDeps {
  world: PenWorld;
  mover: { goto(goal: Goal, opts?: GotoOptions): Promise<SkillResult>; useBlock?(p: Vec3, opts?: { want?: 'open' | 'closed' | 'toggle' }): Promise<SkillResult> };
  position(): Vec3;
}

/** Track RF29 (gate.ts): the goto's failure reason at a pen gate that stayed crowded (nav/navigator.ts gateWait). */
export const GATE_CROWDED = 'gate_crowded';
/** A walk that failed for a reason that skips its target (no way, or a pen gate that stayed crowded: gate.ts). */
export function walkSkips(r: SkillResult): r is Extract<SkillResult, { ok: false }> {
  return !r.ok && (r.reason === 'unreachable' || r.reason === GATE_CROWDED);
}

// Track RF30: the walk out of a pen (`leavePen`) and into one past a crowded gate (`enterPen`) are in cross.ts.

/** Close every open gate of the pen within reach (4.5 blocks) of the bot. Returns how many were closed. */
export async function closePenGates(d: PenLeaveDeps, pen: Pen, cancelled: () => boolean, out?: Vec3[]): Promise<number> {
  let closed = 0;
  for (const g of penGates(d.world, pen)) {
    const here = d.position();
    if (!g.open || !d.mover.useBlock || Math.hypot(g.p.x + 0.5 - here.x, g.p.z + 0.5 - here.z) > 4.5) continue;
    const u = await d.mover.useBlock(g.p, { want: 'closed' });
    if (u.ok) {
      closed++;
      out?.push(g.p);
    }
    if (cancelled()) break;
  }
  return closed;
}

/**
 * Track RF64 (Realm check 60: `shear: left the pen (ok, 0 gate(s) closed)` while the guard's watch closed the gate the
 * walk in had left open; `eggs: left the pen (gate_crowded, ...)` while the bot stayed in): a pen job's line for its walk
 * out (cross.ts leavePen's result), by the world: the gates shut since the leave began (by its walk, its close, or the
 * guard's watch) and any still open; `stayed in the pen` when it did not get out.
 */
export function leaveLine(job: string, r: { ok: boolean; closed: number; reason?: string | undefined; open?: readonly Vec3[] | undefined }): string {
  const n = r.closed;
  const open = r.open?.length ? `; ${r.open.length === 1 ? 'a gate' : `${r.open.length} gates`} still open at ${r.open.map((p) => `${p.x} ${p.y} ${p.z}`).join(', ')}` : '';
  const shut = `${n} gate${n === 1 ? '' : 's'} closed${open}`;
  return r.ok ? `${job}: left the pen (${shut})` : `${job}: stayed in the pen (${r.reason ?? 'failed'}; ${shut})`;
}

/** Strictly inside the pen's interior box (not on the fence line). */
export function insidePen(pen: Pen, p: Vec3): boolean {
  return p.x >= pen.min.x && p.x < pen.max.x + 1 && p.z >= pen.min.z && p.z < pen.max.z + 1 && Math.abs(Math.floor(p.y + 0.01) - pen.y) <= 2;
}

/** Track RF30: the gate a walk ended `gate_crowded` at (the navigator's note `the gate at x y z stayed crowded: ...`). */
export function crowdedGate(r: { ok: boolean; reason?: string; note?: string | undefined }): Vec3 | undefined {
  if (r.ok || r.reason !== 'gate_crowded') return undefined;
  const m = /the gate at (-?\d+) (-?\d+) (-?\d+)/.exec(r.note ?? '');
  return m ? { x: Number(m[1]), y: Number(m[2]), z: Number(m[3]) } : undefined;
}

/**
 * Track RF30: what a job left behind a crowded pen gate, for its end line (`4 sheep behind the crowded gate at 20264 95
 * -462`): the gate (the first one seen) and the targets by kind. A job whose only shortfall is this is done, not failed
 * (it chose to keep the animals in).
 */
export class GateMisses {
  gate: Vec3 | undefined;
  private readonly kinds = new Map<string, number>();
  private readonly seen = new Set<string>();

  /** A target (`id`: once per target) of `kind` a walk could not reach past the crowded gate (its result `r`). */
  add(r: { ok: boolean; reason?: string; note?: string | undefined }, kind: string, id?: string | bigint, n = 1): boolean {
    if (r.ok || r.reason !== 'gate_crowded') return false;
    this.gate ??= crowdedGate(r);
    const key = id === undefined ? undefined : String(id);
    if (key !== undefined) {
      if (this.seen.has(key)) return true;
      this.seen.add(key);
    }
    this.kinds.set(kind, (this.kinds.get(kind) ?? 0) + n);
    return true;
  }

  get size(): number {
    let n = 0;
    for (const v of this.kinds.values()) n += v;
    return n;
  }

  /** `4 sheep behind the crowded gate at x y z` (`2 cows and 1 sheep ...`); '' when none. */
  line(): string {
    if (this.size === 0) return '';
    const what = [...this.kinds].map(([k, n]) => `${n} ${n === 1 || k === 'sheep' ? k : `${k}s`}`).join(' and ');
    return `${what} behind the crowded gate${this.gate ? ` at ${`${this.gate.x} ${this.gate.y} ${this.gate.z}`}` : ''}`;
  }

  clear(): void {
    this.gate = undefined;
    this.kinds.clear();
    this.seen.clear();
  }
}

/**
 * Track RF31 (Realm check 31): a pen job's walk to a target past a crowded gate, once a run for each pen. Into the
 * target's pen (`enterPen`: the lure, the step over the fence) once; a pen not got into is shut for the rest of the run:
 * its other targets are counted behind the gate with no walk (RC31: each of 5 sheep's walks waited 5 s more at the
 * gate). A target in no pen (a wild sheep) with the bot in a pen whose gate is crowded is walked to after the bot gets
 * out (`leavePen`, once a run); it is never counted "behind the crowded gate" (RC31's end line counted a wild sheep
 * outside the pen so).
 */
/** What GatePast drives (a pen job's deps). */
export interface GatePastDeps {
  enterPen?(pen: Pen, r: SkillResult, cancelled: () => boolean): Promise<{ ok: boolean }>;
  /** Track RF32: a block to step over the fence on is carried (cross.ts stepBlock): the gate is not waited at. Track RF41: or a food every animal of `pen` follows. */
  canStep?(pen?: Pen): boolean;
  leavePen?(pen: Pen, cancelled: () => boolean): Promise<{ ok: boolean }>;
  penAt?(feet: Vec3): Pen | undefined;
}

export class GatePast {
  private readonly entered = new Set<string>();
  private readonly shut = new Map<string, SkillResult>();
  private readonly left = new Set<string>();

  clear(): void {
    this.entered.clear();
    this.shut.clear();
    this.left.clear();
  }

  /**
   * The walk to a target in `pen0` (undefined: in no pen) by `approach`, past a crowded gate as above. Track RF32: into a
   * pen not entered yet with a step possible (`canStep`), the walk does not wait at its crowded gate (`gateWait` 0): the
   * step comes at once (RC32: a 5 s wait at the gate before each step in, two before the first).
   */
  async walk(o: { pen0: Pen | undefined; me: () => Vec3; approach: (g?: GotoOptions) => Promise<SkillResult>; cancelled: () => boolean }, d: GatePastDeps): Promise<SkillResult> {
    const { pen0, cancelled } = o;
    const shut = pen0 && !insidePen(pen0, o.me()) ? this.shut.get(pen0.id) : undefined;
    if (shut) return shut;
    const fast = pen0 && d.enterPen && !this.entered.has(pen0.id) && !insidePen(pen0, o.me()) && d.canStep?.(pen0) === true;
    let r = await o.approach(fast ? { gateWait: 0 } : undefined);
    if (cancelled() || r.ok || r.reason !== GATE_CROWDED) return r;
    if (pen0) {
      if (d.enterPen && !this.entered.has(pen0.id) && !insidePen(pen0, o.me())) {
        this.entered.add(pen0.id);
        const e = await d.enterPen(pen0, r, cancelled);
        if (cancelled()) return r;
        if (e.ok) r = await o.approach();
      }
      if (!r.ok && r.reason === GATE_CROWDED) this.shut.set(pen0.id, r);
      return r;
    }
    const mine = d.penAt?.(o.me());
    if (mine && insidePen(mine, o.me()) && d.leavePen && !this.left.has(mine.id)) {
      this.left.add(mine.id);
      const l = await d.leavePen(mine, cancelled);
      if (l.ok && !cancelled()) r = await o.approach();
    }
    return r;
  }
}

/** Track RF64: ticks a pen job stands for a hostile (its fight left to the guard) before the hostile ends the job. */
export const PEN_THREAT_WAIT = 200;
/** Track RF64: the stands for a hostile one pen job makes over all its passes; past them a hostile ends it at once. */
export const PEN_THREAT_WAITS = 4;
/** Track RF64: the hostile is asked for this often (ticks) during a stand. */
export const PEN_THREAT_STEP = 5;

/**
 * Track RF64 (Realm check 60: at night `!eggs` ended after 2 eggs, `!shear` after 2 of 14 and 1 of 14, each at the first
 * hostile its pass saw right after a guard fight, and none went on): a pen job (eggs, shear, milk) that sees a hostile
 * stands where it is instead of ending: the guard's fight takes the body meanwhile (the pass ends `interrupted` and the
 * job goes on after the fight, as after any pre-emption), or the hostile goes and the pass goes on. The job ends
 * `hostile` only when the hostile stays PEN_THREAT_WAIT ticks, or once it stood PEN_THREAT_WAITS times. One per job (its
 * process keeps it over its passes).
 */
export class ThreatHold {
  /** Stands made so far. */
  waits = 0;
  readonly max: number;
  readonly ticks: number;

  constructor(max = PEN_THREAT_WAITS, ticks = PEN_THREAT_WAIT) {
    this.max = max;
    this.ticks = ticks;
  }

  /**
   * `why`: the hostile seen. `clear`: it is gone, the pass goes on; `cancelled`: the pass was stopped (the guard's fight
   * took the body); `stays`: the job ends `hostile`.
   */
  async hold(o: { job: string; why: string; threat: () => string | undefined; cancelled: () => boolean; waitTicks: (n: number) => Promise<void>; log?: (line: string) => void }): Promise<'clear' | 'cancelled' | 'stays'> {
    const log = o.log ?? (() => undefined);
    if (this.waits >= this.max) {
      log(`${o.job}: ${o.why}: stopping (stood for a hostile ${this.max} times in this job)`);
      return 'stays';
    }
    this.waits++;
    log(`${o.job}: ${o.why}: standing up to ${Math.round(this.ticks / 20)} s for it to go or for the guard's fight (${this.waits} of ${this.max})`);
    for (let t = 0; t < this.ticks; ) {
      await o.waitTicks(PEN_THREAT_STEP);
      t += PEN_THREAT_STEP;
      if (o.cancelled()) return 'cancelled';
      if (!o.threat()) {
        log(`${o.job}: no hostile after ${(t / 20).toFixed(1)} s: going on`);
        return 'clear';
      }
    }
    log(`${o.job}: ${o.threat() ?? o.why} still there after ${Math.round(this.ticks / 20)} s: stopping`);
    return 'stays';
  }
}
