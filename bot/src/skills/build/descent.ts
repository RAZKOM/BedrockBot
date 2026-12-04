// Track B22 (decision 0160, docs/build.md "Scaffold the build hides"): the scaffold blocks a finished build hides stay
// where they are, and the bot comes down off a column without digging it: a step down where the drop is harmless, or a
// drop onto water it pours on the way (the fall guard's clutch, skills/fall/clutch.ts). Pure rules here (the planner
// runs them in its worker): which scaffold cells may stay (`KeepRule`), where a column top comes down (`landings`,
// `chooseLanding`). The runner and the job carry them out (runner.ts descend, job.ts comeDown).
import { silentLogger, type Logger } from '../../log.ts';
import type { Vec3 } from '../../world/types.ts';
import { isWaterloggable } from '../fall/waterlog.ts';
import { PHYSICS } from '../input/physics.ts';
import { isInteractive } from '../place/place.ts';
import { canStand, isLiquid, passable, type BlockLike, type BlockReader } from './sim.ts';
import { add, fmtCell, key, type BuildSpec, type Cell } from './types.ts';

/** A drop of this many blocks costs no health: a plain step off the edge (the navigator's own drop). */
export const STEP_DROP = 3;
/**
 * The deepest drop the water descent takes. The fall guard's clutch was measured with no damage from 15, 20, 30 and
 * 50 blocks (decision 0049); a fall over about 50 is near the body's top speed (3.9 blocks a tick), where the click
 * leaves 1 tick of lead. A deeper column is dug down to this height first.
 */
export const WATER_DROP_MAX = 48;
/** Water drops are taken only with at least this much health (a failed clutch from a short drop then still leaves some). */
export const WATER_DROP_HEALTH = 12;
/** Cells a general (not map art) keep rule looks along a row for the build's cells that hide a scaffold cell from the side. */
export const KEEP_SIDE_LOOK = 64;

/**
 * Which scaffold cells may stay (plain data: it crosses to the plan worker). `cols`: for each column (x, z) of the area
 * planned, the heights of the whole build's cells in it ([x, z, ...ys]); a scaffold cell may stay only below the
 * column's highest build cell and never in a build cell. `map`: a map art (the map shows a column's top block only);
 * otherwise the cell must also have a build cell at its height on each of the four sides (in the row, within
 * KEEP_SIDE_LOOK).
 */
export interface KeepRule {
  map: boolean;
  cols: number[][];
  /** The bot carries a water bucket: a kept column may stand higher than a harmless drop (the water descent). */
  water: boolean;
  /** Scaffold runs kept before, `[x, y, z, n]` (the progress): up on them is up on the build. */
  kept?: number[][];
  /** Columns `[x, z]` dug as before, never kept (a cell the plan with them kept leaves; planSteps). */
  noKeep?: number[][];
}

/** The plan side of a KeepRule: `may(c)` (a scaffold cell the finished build hides), indexed once. */
export class Keeper {
  private readonly ys = new Map<string, Set<number>>();
  private readonly top = new Map<string, number>();
  /** Track B22: scaffold cells left hidden (the rule's runs, and those the plan keeps as it goes). */
  private readonly keptSet = new Set<string>();
  private readonly noKeep: Set<string>;
  readonly rule: KeepRule;
  constructor(rule: KeepRule) {
    this.rule = rule;
    this.noKeep = new Set((rule.noKeep ?? []).map((c) => `${c[0]},${c[1]}`));
    for (const r of rule.kept ?? []) this.keptRun({ x: r[0]!, y: r[1]!, z: r[2]! }, r[3]!);
    for (const c of rule.cols) {
      const [x, z, ...ys] = c;
      const k = `${x},${z}`;
      this.ys.set(k, new Set(ys));
      this.top.set(k, ys.length ? Math.max(...ys) : -Infinity);
    }
  }

  /** `n` scaffold cells from `base` up are left. */
  keptRun(base: Cell, n: number): void {
    for (let k = 0; k < n; k++) this.keptSet.add(`${base.x},${base.y + k},${base.z}`);
  }

  /** A scaffold cell left hidden. */
  kept(c: Cell): boolean {
    return this.keptSet.has(`${c.x},${c.y},${c.z}`);
  }

  /** Up on the build: a build cell or a scaffold cell left hidden (never the ground under the build). */
  onBuild(c: Cell): boolean {
    return this.buildCell(c) || this.kept(c);
  }

  /** A build cell of the whole build (in the area the rule covers). */
  buildCell(c: Cell): boolean {
    return this.ys.get(`${c.x},${c.z}`)?.has(c.y) === true;
  }

  /** A scaffold block at `c` is hidden by the finished build: it may stay. */
  may(c: Cell): boolean {
    const k = `${c.x},${c.z}`;
    const ys = this.ys.get(k);
    if (!ys || ys.has(c.y) || c.y >= (this.top.get(k) ?? -Infinity) || this.noKeep.has(k)) return false;
    if (this.rule.map) return true;
    // a general build: walled in at its height on all four sides by the build's own cells
    for (const [dx, dz] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      let hit = false;
      for (let i = 1; i <= KEEP_SIDE_LOOK && !hit; i++) {
        const s = this.ys.get(`${c.x + dx * i},${c.z + dz * i}`);
        if (s === undefined) break; // past the build's footprint
        if (s.has(c.y)) hit = true;
      }
      if (!hit) return false;
    }
    return true;
  }
}

/**
 * The keep rule of a build over an area's columns (the job: every section's plan, with the whole build's cells). Only
 * place kinds; undefined for a clear or a replace (they dig everything) or when no column of the build is in the area.
 */
export function keepRuleOf(spec: BuildSpec, area: { min: Cell; max: Cell }, water: boolean, byColumn?: ReadonlyMap<string, number[]>, kept?: readonly number[][]): KeepRule | undefined {
  if (spec.kind === 'clear' || spec.kind === 'replace') return undefined;
  const cols = byColumn ?? columnsOf(spec);
  const out: number[][] = [];
  for (const [k, ys] of cols) {
    const i = k.indexOf(',');
    const x = Number(k.slice(0, i));
    const z = Number(k.slice(i + 1));
    if (x < area.min.x || x > area.max.x || z < area.min.z || z > area.max.z) continue;
    out.push([x, z, ...ys]);
  }
  const k = (kept ?? []).filter((r) => r[0]! >= area.min.x - 1 && r[0]! <= area.max.x + 1 && r[2]! >= area.min.z - 1 && r[2]! <= area.max.z + 1);
  return out.length ? { map: spec.map === true, cols: out, water, ...(k.length ? { kept: k } : {}) } : undefined;
}

/** The build's cells by column (`x,z` -> heights). */
export function columnsOf(spec: BuildSpec): Map<string, number[]> {
  const m = new Map<string, number[]>();
  for (const b of spec.places) {
    const k = `${b.pos.x},${b.pos.z}`;
    let l = m.get(k);
    if (!l) m.set(k, (l = []));
    l.push(b.pos.y);
  }
  return m;
}

/** A place a column top comes down to: the feet cell landed in, the drop, and whether water there breaks the fall. */
export interface Landing {
  land: Cell;
  drop: number;
  /** The block landed on takes a water source on its top (a full block, not waterloggable, not one a click uses). */
  water: boolean;
}

/** A full solid cube a water bucket puts its source above (waterlog.ts clutchTarget's rule, by the block's shape and name). */
export function takesWater(b: BlockLike | undefined): boolean {
  if (b?.boxes.length !== 1) return false;
  const [x0, y0, z0, x1, y1, z1] = b.boxes[0]!;
  const full = (x0 ?? 1) <= 1e-6 && (y0 ?? 1) <= 1e-6 && (z0 ?? 1) <= 1e-6 && (x1 ?? 0) >= 1 - 1e-6 && (y1 ?? 0) >= 1 - 1e-6 && (z1 ?? 0) >= 1 - 1e-6;
  const n = b.name.startsWith('minecraft:') ? b.name.slice(10) : b.name;
  return full && !isWaterloggable(n) && !isInteractive(n);
}

const SIDES4: readonly Cell[] = [
  { x: 1, y: 0, z: 0 },
  { x: -1, y: 0, z: 0 },
  { x: 0, y: 0, z: 1 },
  { x: 0, y: 0, z: -1 },
];

/**
 * The places one step off `top` (feet cell on a column or a build's top) leads to: for each of the four sides whose feet
 * and head cells are free, the cell the body falls to (the first free cell over a block it can stand on), `max` deep at
 * most. A side over a liquid, an unknown cell or a block nobody stands on gives nothing. `blocked` (the planner's cells
 * the build fills later) are free now: a fall passes them, a landing in one is refused (the build places it). `low`: a
 * landing it refuses is no way down (one up on the build again, where no walk goes on).
 */
export function landings(w: BlockReader, top: Cell, max: number, blocked?: (c: Cell) => boolean, low?: (land: Cell) => boolean): Landing[] {
  const out: Landing[] = [];
  for (const s of SIDES4) {
    const n = add(top, s.x, 0, s.z);
    if (!passable(w.blockAt(n)) || !passable(w.blockAt(add(n, 0, 1, 0)))) continue;
    let d = 0;
    while (d <= max && passable(w.blockAt(add(n, 0, -(d + 1), 0)))) d++;
    if (d > max) continue;
    const land = add(n, 0, -d, 0);
    if (blocked?.(land) || blocked?.(add(land, 0, 1, 0))) continue;
    if (!canStand(w, land)) continue;
    if (low && !low(land)) continue;
    out.push({ land, drop: d, water: takesWater(w.blockAt(add(land, 0, -1, 0))) });
  }
  return out;
}

/**
 * The way down off a top (`landings`): a harmless step (a drop of at most STEP_DROP) first, the smallest drop; else, with
 * a water bucket, the smallest drop onto a block that takes the water, WATER_DROP_MAX at most. `toward`: a tie goes to
 * the landing nearest it (the next work). Undefined: no way down without digging.
 */
export function chooseLanding(cands: readonly Landing[], water: boolean, toward?: Cell): (Landing & { way: 'step' | 'water' }) | undefined {
  const near = (l: Landing) => (toward ? Math.hypot(l.land.x - toward.x, l.land.z - toward.z) : 0);
  const by = (a: Landing, b: Landing) => a.drop - b.drop || near(a) - near(b);
  const step = cands.filter((l) => l.drop <= STEP_DROP).sort(by)[0];
  if (step) return { ...step, way: 'step' };
  if (!water) return undefined;
  const w = cands.filter((l) => l.water && l.drop <= WATER_DROP_MAX).sort(by)[0];
  return w ? { ...w, way: 'water' } : undefined;
}

// ---- carrying it out (the runner's descend, the job's way down before a walk)

/** What the water descent moves the body with (commands-build.ts wires it to the input loop and the fall guard). */
export interface DropDeps {
  position(): Vec3 | undefined;
  onGround(): boolean;
  inWater(): boolean;
  waitTicks(n: number): Promise<void>;
  /** Hold these keys (the input loop's command, merged). */
  move(c: { forward?: number; yaw?: number; sneak?: boolean; sprint?: boolean; jump?: boolean }): void;
  /** The water bucket into the hotbar (the fall guard clicks from there): true, or why not. */
  bucketReady(): Promise<true | string>;
  /**
   * The fall guard clutches this fall whatever it costs (FallGuard.wanted). Track B28: `from`, the feet height the fall
   * starts at (FallGuard.wantedFrom: the fall it counts is at least the way down from there).
   */
  want(on: boolean, from?: number): void;
  /**
   * Track B28: the server's last correction of the body (its feet height, whether it stands, the corrections so far);
   * undefined before any. The drop does not end on a stand the server does not agree with.
   */
  fix?(): { y: number; onGround: boolean; count: number } | undefined;
  /** The fall guard's clutch is still running (armed, its water out, being picked up). */
  clutching(): boolean;
  health(): number;
  log?: Logger;
}

/** The result of a water drop: `hpLost` the health it cost, `ticks` from the step off to the water picked up. */
export interface DropResult {
  ok: boolean;
  why?: string;
  hpLost: number;
  ticks: number;
  /** Track B27: how far sideways from the landing cell's middle the body came down (blocks). */
  off?: number;
}

/**
 * Track B27: a water drop's fall carries the speed the body stepped off with. It leaves the top's edge at about 0.115
 * blocks a tick and keeps most of it (air inertia 0.91 a tick): by the movement model it comes down 1.0 to 1.2 blocks
 * past the landing's middle, over the next cell's edge (a drop of 8, 14 and 30 from a 1-wide top: x 2.48, 2.60 and 2.73
 * for a landing cell from 1 to 2). On the Realm's valley art 26 of 114 water drops came down on the art beside the
 * landing (a strip higher than it), stranded there (`shut in`, walks `unreachable`). So once in the air the body holds
 * the back key (B27: while it still moved away from the top or was past the landing's middle, 20 ticks at most, then
 * let go and drifted back to the top's side; Track B28: airKey). Whole keys only: BDS corrects a fractional move (a step
 * off at 0.2 of the forward key came down 1.5 to 1.7 past the middle on bds-build, 67 of 125 drops, as the server and
 * the bot disagreed).
 *
 * Track B28 (decision 0169 addendum 2): the box held this far off the top's face in the air. A Realm drop of 15 (B27's
 * brake, its drift stopped by the column's side) came to rest with the box 0.0002 inside the column's cells: the
 * prediction stood on each cell top of the column (`onGround` at 7 above the landing), the drop ended there and the rest
 * of the fall, which the server kept, was not clutched (2.4 HP). So the air keys aim the body's rest point, its place
 * once its speed is spent (inertia 0.91 a tick), at the landing's middle within DROP_BAND, and push away from the face
 * whenever it would come nearer than this (the offline model: the body's middle 0.91 to 1.11 from the top's middle).
 */
export const FACE_GAP = 0.08;
/** Track B28: how far from the landing's middle the rest point may lie before a key moves it (blocks; a tick's key moves it about 0.2). */
export const DROP_BAND = 0.06;
/** Track B28: a stand more than this over the landing is no landing (the prediction on a face, a block in the way). */
export const LAND_NEAR = 1.2;
/** Track B28: a server correction this recent (ticks) that has the body falling over the landing holds the drop's end. */
export const FIX_FRESH = 5;
/** Track B28: ticks the body may stand over the landing, keys towards the landing's middle, before it counts as landed elsewhere. */
export const HIGH_GROUND_TICKS = 40;

/** The body's half width (the box is 0.6 wide). */
const HALF = 0.3;
/** Where the rest of the air's speed carries the body: this many times the last tick's move. */
const AIR_REST = PHYSICS.airInertia / (1 - PHYSICS.airInertia);

/**
 * Track B28: the whole key held in the air on the way down: `past` how far the body's middle is from the top's middle
 * along the drop's axis, `v` its move along it the last tick, `dl` the landing's middle (the top's face at 0.5). Forward
 * when its rest point would come within FACE_GAP of the face or lie short of the landing's middle by more than
 * DROP_BAND, back when past it by more, else none.
 */
export function airKey(past: number, v: number, dl: number): -1 | 0 | 1 {
  const near = 0.5 + HALF + FACE_GAP;
  const rest = past + v * AIR_REST;
  if (rest < near || (past < near && v <= 0)) return 1;
  if (rest > dl + DROP_BAND) return -1;
  if (rest < dl - DROP_BAND) return 1;
  return 0;
}

/** Bedrock yaw towards (dx, dz): 0 = +z (south), 90 = -x, -90 = +x, 180 = -z. */
export function yawTowards(dx: number, dz: number): number {
  return (Math.atan2(-dx, dz) * 180) / Math.PI;
}

/**
 * Step off the top the body stands on towards `land` (a side cell's fall, `landings`) and let the fall guard clutch the
 * fall with the water bucket (it pours the water on the landing block's top and picks it up again). The body walks
 * forward until it leaves the ground, lets go, falls, and waits for the clutch to end.
 */
export async function waterDrop(d: DropDeps, land: Cell, cancelled: () => boolean = () => false): Promise<DropResult> {
  const log = d.log ?? silentLogger;
  const ready = await d.bucketReady();
  if (ready !== true) return { ok: false, why: ready, hpLost: 0, ticks: 0 };
  const p0 = d.position();
  if (!p0) return { ok: false, why: 'no position', hpLost: 0, ticks: 0 };
  const h0 = d.health();
  let ticks = 0;
  d.want(true, p0.y);
  try {
    const yaw = yawTowards(land.x + 0.5 - p0.x, land.z + 0.5 - p0.z);
    // (Track B27: how far the body is from the top's middle towards the landing)
    const mid = { x: Math.floor(p0.x) + 0.5, z: Math.floor(p0.z) + 0.5 };
    const dl = Math.hypot(land.x + 0.5 - mid.x, land.z + 0.5 - mid.z) || 1;
    const dir = { x: (land.x + 0.5 - mid.x) / dl, z: (land.z + 0.5 - mid.z) / dl };
    const past = (): number => {
      const p = d.position();
      return p ? (p.x - mid.x) * dir.x + (p.z - mid.z) * dir.z : 0;
    };
    // (Track B27: to the edge sneaking, whose edge rule holds the body on the top, then off it with the sneak let go: the
    // first tick after it moves as a sneak's, so the body leaves slowly)
    d.move({ forward: 1, yaw, sneak: true, sprint: false, jump: false });
    let at = past();
    for (let still = 0; still < 2 && d.onGround() && ticks < 40 && !cancelled(); ) {
      await d.waitTicks(1);
      ticks++;
      const now = past();
      still = now - at < 0.005 ? still + 1 : 0;
      at = now;
    }
    d.move({ forward: 1, yaw, sneak: false, sprint: false, jump: false });
    while (d.onGround() && ticks < 60 && !cancelled()) {
      await d.waitTicks(1);
      ticks++;
    }
    if (d.onGround()) {
      d.move({ forward: 0 });
      return { ok: false, why: 'did not step off', hpLost: 0, ticks };
    }
    // (Track B27: a back key in the air, or the fall lands a cell past the landing. Track B28: whole keys that aim the
    // body's rest point at the landing's middle and keep the box FACE_GAP off the top's face, airKey)
    let key: number | undefined;
    const hold = (k: number): void => {
      if (k === key) return;
      key = k;
      d.move({ forward: k, yaw, sneak: false, sprint: false, jump: false });
    };
    hold(-1);
    let last = past();
    let fixN = d.fix?.()?.count ?? 0;
    let fix: { y: number; onGround: boolean; at: number } | undefined;
    const serverFalls = (): boolean => !!fix && ticks - fix.at <= FIX_FRESH && !fix.onGround && fix.y > land.y + LAND_NEAR;
    let high = 0;
    // the fall (about 50 blocks in 50 ticks at most): it ends in water (the clutch's), or on a stand by the landing the
    // server does not contradict; never on a stand the prediction reports higher up (Track B28)
    while (ticks < 200 && !cancelled()) {
      await d.waitTicks(1);
      ticks++;
      const f = d.fix?.();
      if (f && f.count !== fixN) {
        fixN = f.count;
        fix = { y: f.y, onGround: f.onGround, at: ticks };
      }
      if (d.inWater()) break;
      const p = d.position();
      if (!p) break;
      const now = past();
      if (d.onGround()) {
        if (p.y <= land.y + LAND_NEAR && !serverFalls()) break;
        // standing over the landing (the prediction on the top's face, a block in the way) or the server has the body
        // falling: towards the landing's middle, off whatever it stands on, and the drop goes on
        if (high++ === 0) log.info(`build: water drop towards ${fmtCell(land)}: standing at ${p.x.toFixed(4)} ${p.y.toFixed(2)} ${p.z.toFixed(4)}, ${(p.y - land.y).toFixed(1)} over the landing${fix ? `, the server's last ${fix.onGround ? 'standing' : 'falling'} at ${fix.y.toFixed(2)}` : ''}: on towards its middle`);
        if (high >= HIGH_GROUND_TICKS && !serverFalls()) break;
        hold(now < dl - 0.02 ? 1 : now > dl + 0.02 ? -1 : 0);
      } else hold(airKey(now, now - last, dl));
      last = now;
    }
    d.move({ forward: 0 });
    // the clutch picks its water up (the fall guard holds the follower meanwhile)
    // (Track B28: and while the server still has the body falling: the fall guard keeps wanting the clutch)
    for (let i = 0; i < 140 && (d.clutching() || serverFalls()) && !cancelled(); i++) {
      await d.waitTicks(1);
      ticks++;
      const f = d.fix?.();
      if (f && f.count !== fixN) {
        fixN = f.count;
        fix = { y: f.y, onGround: f.onGround, at: ticks };
      }
    }
    await d.waitTicks(2);
  } finally {
    d.want(false);
    d.move({ forward: 0 });
  }
  const p = d.position();
  const hpLost = Math.max(0, h0 - d.health());
  const there = !!p && Math.abs(p.x - (land.x + 0.5)) <= 1.5 && Math.abs(p.z - (land.z + 0.5)) <= 1.5 && p.y <= land.y + 1.2;
  if (!there) log.warn(`build: water drop towards ${fmtCell(land)} ended at ${p ? `${p.x.toFixed(1)} ${p.y.toFixed(1)} ${p.z.toFixed(1)}` : '?'}`);
  const off = p ? Math.round(Math.hypot(p.x - (land.x + 0.5), p.z - (land.z + 0.5)) * 100) / 100 : undefined;
  return { ok: there && d.health() > 0, ...(there ? {} : { why: 'landed elsewhere' }), hpLost, ticks, ...(off !== undefined ? { off } : {}) };
}

/** What the way down before a walk uses (the job's comeDown, wired in commands-build.ts). */
export interface DownDeps extends BlockReader {
  position(): Vec3 | undefined;
  onGround(): boolean;
  waitTicks(n: number): Promise<void>;
  goto(goal: { type: 'block'; p: Cell }): Promise<{ ok: boolean; reason?: string }>;
  dig(c: Cell): Promise<{ ok: boolean; reason?: string }>;
  /** The water descent (undefined: none can be made; `canWater` says why not now). */
  waterDrop?(land: Cell, cancelled: () => boolean): Promise<DropResult>;
  canWater?(): string | undefined;
  log?: Logger;
}

/** The flood the way down looks over: this far sideways, this many stands. */
export const DOWN_RADIUS = 24;
export const DOWN_CELLS = 4000;

/** The stands a walk gets to from `from` (steps of 1 up, drops of 3), at most `max` within `radius` sideways. */
export function standsFrom(w: BlockReader, from: Cell, radius: number, max: number): { cells: Cell[]; whole: boolean } {
  const seen = new Set<string>([key(from)]);
  const cells: Cell[] = [from];
  // (the cells pushed while it runs are visited too)
  for (const f of cells) {
    for (const s of SIDES4) {
      const nx = f.x + s.x;
      const nz = f.z + s.z;
      if (Math.abs(nx - from.x) > radius || Math.abs(nz - from.z) > radius) continue;
      // the side's feet and head cells at the body's height free: a step across or a drop; else a step up (head room)
      const across = passable(w.blockAt({ x: nx, y: f.y, z: nz })) && passable(w.blockAt({ x: nx, y: f.y + 1, z: nz }));
      let n: Cell | undefined;
      if (across) {
        for (let d = 0; d <= STEP_DROP; d++) {
          const c = { x: nx, y: f.y - d, z: nz };
          if (d > 0 && !passable(w.blockAt(c))) break;
          if (canStand(w, c)) {
            n = c;
            break;
          }
        }
      } else {
        const up = { x: nx, y: f.y + 1, z: nz };
        if (passable(w.blockAt(add(f, 0, 2, 0))) && canStand(w, up)) n = up;
      }
      if (!n || seen.has(key(n))) continue;
      seen.add(key(n));
      if (cells.length >= max) return { cells, whole: false };
      cells.push(n);
    }
  }
  return { cells, whole: true };
}

/** Track B22: how far sideways and how many stands a kept column's landing looks to be open (landingOpen). */
export const OPEN_RADIUS = 10;
export const OPEN_CELLS = 1500;

/**
 * Track B22: is a kept column's landing open: does a walk from it get out of a small pocket (OPEN_RADIUS sideways, or
 * more than OPEN_CELLS stands)? A landing the build and the kept blocks wall in (the offline measure of a valley art: a
 * strip top 3 high between taller strips, a pit between strips and the kept block) is no way down.
 */
export function landingOpen(w: BlockReader, from: Cell, radius = OPEN_RADIUS, max = OPEN_CELLS): boolean {
  const f = standsFrom(w, from, radius, max);
  return !f.whole || f.cells.some((c) => Math.max(Math.abs(c.x - from.x), Math.abs(c.z - from.z)) >= radius);
}

/**
 * Track B22: how high the feet are over the first block below that is no block of the build (the ground under it): 1 on
 * a ground floor, the strip's height on a strip top. Undefined when nothing is found within `max`.
 */
export function heightOver(w: BlockReader, feet: Cell, onBuild: (c: Cell) => boolean, max = 400): number | undefined {
  for (let k = 1; k <= max; k++) {
    const c = add(feet, 0, -k, 0);
    const b = w.blockAt(c);
    if (!b) return undefined;
    if (!onBuild(c) && !passable(b)) return k - 1;
  }
  return undefined;
}

/**
 * Track B22: is the bot up on the build with no walk down? `onBuild(c)`: a block of the build (or a scaffold block it
 * left) under a stand. Stranded when it stands on one more than STEP_DROP over the ground (a ground floor or a room
 * inside a house is never stranded: nothing is dug there) and no walk (steps of 1 up, drops of 3) gets to a stand on
 * anything else; `sure` when every such walk was looked at (DOWN_RADIUS sideways), not cut at DOWN_CELLS.
 */
export function stranded(w: BlockReader, feet: Cell, onBuild: (c: Cell) => boolean): { stranded: boolean; sure: boolean; stands: Cell[] } {
  if (!onBuild(add(feet, 0, -1, 0))) return { stranded: false, sure: true, stands: [] };
  const h = heightOver(w, feet, onBuild);
  if (h !== undefined && h <= STEP_DROP) return { stranded: false, sure: true, stands: [] };
  const f = standsFrom(w, feet, DOWN_RADIUS, DOWN_CELLS);
  if (f.cells.some((c) => !onBuild(add(c, 0, -1, 0)))) return { stranded: false, sure: true, stands: f.cells };
  return { stranded: true, sure: f.whole, stands: f.cells };
}

export type DownWay = 'none' | 'water' | 'dig';

/**
 * Track B22: before a walk the build starts (a fetch round, a section, the way back), the bot up on the build with no
 * walk down gets down (the Realm: a round began on a strip 57 over the ground, the walk home failed in 0 s and the build
 * sat idle for hours). With a water bucket: the least drop onto a block that takes water (WATER_DROP_MAX at most) off
 * any stand it can walk to, walked to, then the water descent. Otherwise, or when that fails, it digs (only when
 * `sure`, or `force` after a walk failed): the block under the feet, one at a time, landing on each (never into a liquid
 * or over a drop deeper than STEP_DROP), until a walk down is there; `dug` hears of each block (a cell of the build is
 * placed again by the build's own check).
 */
export async function comeDown(d: DownDeps, o: { onBuild: (c: Cell) => boolean; force?: boolean; digFirst?: boolean; cancelled?: () => boolean; dug?: (c: Cell) => void }): Promise<{ way: DownWay; why?: string; drop?: number; hpLost?: number; blocks?: number }> {
  const log = d.log ?? silentLogger;
  const cancelled = o.cancelled ?? (() => false);
  for (let i = 0; i < 40 && !d.onGround(); i++) await d.waitTicks(1);
  const feetNow = (): Cell | undefined => {
    const p = d.position();
    return p ? { x: Math.floor(p.x), y: Math.floor(p.y + 1e-3), z: Math.floor(p.z) } : undefined;
  };
  const f0 = feetNow();
  if (!f0) return { way: 'none', why: 'no position' };
  const s = stranded(d, f0, o.onBuild);
  if (!s.stranded) return { way: 'none' };
  // the water descent, off the stand with the least drop onto a block that takes water
  const noWater = d.waterDrop ? d.canWater?.() : 'no water bucket';
  if (!noWater) {
    let best: { from: Cell; l: Landing; cost: number } | undefined;
    for (const c of s.stands) {
      // (onto the ground: within STEP_DROP of the first block below that is no block of the build)
      for (const l of landings(d, c, WATER_DROP_MAX, undefined, (land) => (heightOver(d, land, o.onBuild) ?? Infinity) <= STEP_DROP)) {
        if (!l.water || l.drop <= STEP_DROP) continue;
        const cost = l.drop + 0.25 * Math.hypot(c.x - f0.x, c.z - f0.z);
        if (!best || cost < best.cost) best = { from: c, l, cost };
      }
    }
    if (best) {
      if (key(best.from) !== key(f0)) {
        const r = await d.goto({ type: 'block', p: best.from });
        if (!r.ok) log.info(`build: the walk to the drop at ${fmtCell(best.from)} failed: ${r.reason ?? '?'}`);
      }
      const at = feetNow();
      if (at && key(at) === key(best.from) && !cancelled()) {
        const r = await d.waterDrop!(best.l.land, cancelled);
        log.info(`build: water drop of ${best.l.drop} from ${fmtCell(best.from)} (stranded on the build) onto ${fmtCell(best.l.land)}: ${r.ok ? 'down' : `failed (${r.why ?? '?'})`}, ${r.hpLost} HP lost, ${r.ticks} ticks`);
        if (r.ok) return { way: 'water', drop: best.l.drop, hpLost: r.hpLost };
      }
    }
  }
  if (!s.sure && !o.force) return { way: 'none', why: `up on the build, a walk down not proved${noWater ? ` (no water descent: ${noWater})` : ''}` };
  // (a build that is no map art digs only after a walk from here failed: an upper floor behind a closed door is not
  // dug into on the flood's word alone)
  if (o.digFirst === false && !o.force) return { way: 'none', why: `up on the build with no walk down${noWater ? ` (no water descent: ${noWater})` : ''}` };
  // dig down under the feet
  let blocks = 0;
  for (let i = 0; i < 160 && !cancelled(); i++) {
    const f = feetNow();
    if (!f) break;
    if (!stranded(d, f, o.onBuild).stranded) {
      log.info(`build: came down by digging ${blocks} block${blocks === 1 ? '' : 's'} under me (stranded on the build${noWater ? `; no water descent: ${noWater}` : ''})`);
      return { way: 'dig', blocks };
    }
    const under = add(f, 0, -1, 0);
    const b = d.blockAt(under);
    if (!b || b.boxes.length === 0) break;
    let fall = 0;
    while (fall <= STEP_DROP && passable(d.blockAt(add(under, 0, -(fall + 1), 0)))) fall++;
    const below = d.blockAt(add(under, 0, -(fall + 1), 0));
    if (fall > STEP_DROP || !below || isLiquid(below)) return { way: 'none', why: `stranded on the build at ${fmtCell(f)}: digging down would drop me ${!below ? 'into the unknown' : isLiquid(below) ? `into ${below.name}` : `${fall + 1} blocks`}`, blocks };
    const r = await d.dig(under);
    if (!r.ok) return { way: 'none', why: `stranded on the build at ${fmtCell(f)}: the dig under me failed (${r.reason ?? '?'})`, blocks };
    blocks++;
    o.dug?.(under);
    await d.waitTicks(2);
    for (let k = 0; k < 40 && !d.onGround(); k++) await d.waitTicks(1);
  }
  return { way: 'none', why: 'stranded on the build: no way down', blocks };
}
