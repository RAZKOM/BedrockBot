// Track B28 (decision 0169, docs/build.md "Walkways"): the build's own blocks at height as stands and steps. A stand on
// a block of the build (a placed cell, or a scaffold cell the build keeps hidden: decision 0160) beside a drop deeper
// than the plan's safe edge (Track B3) is a walkway cell: the body holds the sneak key there, whose edge rule keeps it
// from stepping off, and comes down by the build's own ways (a step down the art, the water drop, the column it came
// up). Pure rules and the body's moves here; the planner prices them against a column (plan.ts), the runner walks them
// (runner.ts walkwayTo, offWalkway) and the job passes the rule on (job.ts).
import { silentLogger, type Logger } from '../../log.ts';
import type { Vec3 } from '../../world/types.ts';
import { airKey, yawTowards } from './descent.ts';
import { canStand, edgeDrop, passable, type Area, type BlockLike, type BlockReader, type StandRules } from './sim.ts';
import { add, fmtCell, key, type Cell } from './types.ts';

/**
 * The plan's time model, in seconds: a cell reached from a walkway against a column (plan.ts walkwayFor). Measured on
 * bds-build (BDS 1.26.60) unless said otherwise; the e2e named is where.
 */
export const WALKWAY_S = {
  /**
   * A level step along the build: the sneak held and the body centred on each cell, as walkPath walks every step (e2e
   * build-walkway "level": 11 blocks of a 1-wide strip 15 up in 190 ticks, the same both ways, at the e2e area and at x
   * 9 600: 0.86 s a block).
   */
  sneakBlock: 0.86,
  /** A step down of one or two blocks (stepDown: centred, to the edge sneaking, off it, the air keys, the landing centred; e2e build-walkway "down": 1 in 26 ticks, 2 in 31: the deeper's 1.55 s). */
  stepDown: 1.55,
  /** A step up one block, a jump (stepUp; e2e build-walkway "up": 13 ticks, 3 of 3, beside the drop too; the flood still takes it only where no deep drop is beside either end). */
  stepUp: 0.65,
  /** A walk by the navigator to a stand or a column's base (the Realm's time line: walk 5 026 s for 2 124 walks; test/unit/skills/build-measure.ts WALK_S). */
  walkStart: 2.4,
  /** A column block put up: the jump and the place (Track B22's e2e, build-measure.ts PILLAR_UP_S). */
  pillarUp: 0.75,
  /** A column block dug again on the way down (Track B3/B8 measured 1.47 s a block up and down: build-measure.ts PILLAR_S, less pillarUp). */
  digDown: 0.72,
  /** The way down by water off a kept column or a walkway: the step off, the fall, the pickup (build-measure.ts DROP_S). */
  waterDrop: 3,
} as const;

/** The deepest step down a walkway walks (measured: 1 and 2; a step of 3 costs no health but was not measured on a strip). */
export const WALKWAY_DOWN = 2;
/** Cells a walkway search visits at most (the planner's and the runner's). */
export const WALKWAY_NODES = 4000;
/** How far from where it starts a walkway search goes (blocks, each axis). */
export const WALKWAY_RADIUS = 32;

/** What a walkway search reads: the world and the build. */
export interface WalkwayRule {
  /** `c` is a block of the build (a placed cell, a scaffold cell left hidden), never a scaffold block still to dig. */
  floor(c: Cell): boolean;
  /** Track B3: a stand beside a drop deeper than this is held by the sneak (a fall off it costs health). */
  safeEdge: number;
  /** A water bucket is carried: a walkway may run beside a drop a fall off costs health on (the fall guard's clutch). */
  water: boolean;
  rules?: StandRules;
  /** Only stands in this area (the plan's section). */
  area?: Area | undefined;
  radius?: number;
  maxNodes?: number;
}

/** A stand beside a drop deeper than the safe edge (a fall off it costs health). */
export function deepEdge(w: BlockReader, f: Cell, safeEdge: number): boolean {
  return edgeDrop(w, f, safeEdge + 1) > safeEdge;
}

/** What a stand is to a walk along the build: `walkway` (on the build, beside a deep drop: sneaking), `build` (on the build, no deep drop beside), `ground` (a stand off the build), or undefined (no stand, or a deep edge with no bucket). */
export type WalkwayKind = 'walkway' | 'build' | 'ground';

export function walkwayKind(w: BlockReader, f: Cell, r: WalkwayRule): WalkwayKind | undefined {
  if (!canStand(w, f, r.rules)) return undefined;
  const onBuild = r.floor(add(f, 0, -1, 0));
  const deep = deepEdge(w, f, r.safeEdge);
  if (!deep) return onBuild ? 'build' : 'ground';
  // (beside a deep drop only on a full cube: the floor the sneak's edge rule was measured on)
  return onBuild && r.water && fullCube(w.blockAt(add(f, 0, -1, 0))) ? 'walkway' : undefined;
}

/** A full cube: the floor the sneak's edge rule was measured on (e2e build-walkway: stone). */
export function fullCube(b: BlockLike | undefined): boolean {
  if (b?.boxes.length !== 1) return false;
  const x = b.boxes[0]!;
  return (x[0] ?? 0) <= 0 && (x[1] ?? 0) <= 0 && (x[2] ?? 0) <= 0 && (x[3] ?? 1) >= 1 && (x[4] ?? 1) >= 1 && (x[5] ?? 1) >= 1;
}

/** A cell reached by a walk along the build: its cost (seconds), the cell it came from, what it is. */
export interface WalkwayNode {
  f: Cell;
  s: number;
  prev?: string;
  kind: WalkwayKind | 'start';
  /** The step into it: 0 level, below 0 down, 1 up. */
  dy: number;
}

const SIDES: readonly [number, number][] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

const inArea = (a: Area | undefined, p: Cell): boolean => !a || (p.x >= a.min.x && p.x <= a.max.x && p.y >= a.min.y && p.y <= a.max.y && p.z >= a.min.z && p.z <= a.max.z);

/**
 * The walks along the build from `from` (the feet; taken as they are): level steps, steps down of up to WALKWAY_DOWN
 * with the cells the body passes through free, and a step up of one only where neither end is beside a deep drop (no
 * jump beside one). Cells on the build are walked on; a stand off it (the ground) is reached but not walked from (the
 * navigator's). The cheapest by WALKWAY_S (each step as walkPath walks it).
 */
export function walkwayFlood(w: BlockReader, from: Cell, r: WalkwayRule): Map<string, WalkwayNode> {
  const out = new Map<string, WalkwayNode>();
  const radius = r.radius ?? WALKWAY_RADIUS;
  const max = r.maxNodes ?? WALKWAY_NODES;
  const startKind = walkwayKind(w, from, r);
  out.set(key(from), { f: from, s: 0, kind: startKind ?? 'start', dy: 0 });
  // a small binary heap on cost
  const heap: WalkwayNode[] = [out.get(key(from))!];
  const done = new Set<string>();
  const push = (n: WalkwayNode): void => {
    heap.push(n);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p]!.s <= heap[i]!.s) break;
      [heap[p], heap[i]] = [heap[i]!, heap[p]!];
      i = p;
    }
  };
  const pop = (): WalkwayNode | undefined => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length && last) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const a = 2 * i + 1;
        const b = a + 1;
        let m = i;
        if (a < heap.length && heap[a]!.s < heap[m]!.s) m = a;
        if (b < heap.length && heap[b]!.s < heap[m]!.s) m = b;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i]!, heap[m]!];
        i = m;
      }
    }
    return top;
  };
  const deepAt = new Map<string, boolean>();
  const deep = (f: Cell): boolean => {
    const k = key(f);
    let v = deepAt.get(k);
    if (v === undefined) deepAt.set(k, (v = deepEdge(w, f, r.safeEdge)));
    return v;
  };
  while (heap.length && done.size < max) {
    const c = pop()!;
    const ck = key(c.f);
    if (done.has(ck)) continue;
    done.add(ck);
    // the ground is reached, not walked from (a walk there is the navigator's); the start is always walked from
    if (c.kind === 'ground' && ck !== key(from)) continue;
    for (const [dx, dz] of SIDES) {
      for (const dy of [0, -1, -2, -3, 1]) {
        if (dy < -WALKWAY_DOWN) continue;
        const n = { x: c.f.x + dx, y: c.f.y + dy, z: c.f.z + dz };
        if (Math.abs(n.x - from.x) > radius || Math.abs(n.z - from.z) > radius || Math.abs(n.y - from.y) > radius || !inArea(r.area, n)) continue;
        const nk = key(n);
        if (done.has(nk)) continue;
        const kind = walkwayKind(w, n, r);
        if (!kind) continue;
        if (dy === 1) {
          // a jump: never beside a deep drop, and room over the head where it starts
          if (deep(c.f) || kind === 'walkway' || !passable(w.blockAt(add(c.f, 0, 2, 0)))) continue;
        } else if (dy < 0) {
          // the body crosses at the start's height: free from over the landing's head up to the start's head
          let free = true;
          for (let y = n.y + 2; y <= c.f.y + 1 && free; y++) free = passable(w.blockAt({ x: n.x, y, z: n.z }));
          if (!free) continue;
        }
        // (every step as walkPath walks it: sneaking, centred on the cell; a step down or up in place of the level step)
        const s = c.s + (dy < 0 ? WALKWAY_S.stepDown : dy > 0 ? WALKWAY_S.stepUp : WALKWAY_S.sneakBlock);
        const old = out.get(nk);
        if (old && old.s <= s) continue;
        const node: WalkwayNode = { f: n, s, prev: ck, kind, dy };
        out.set(nk, node);
        push(node);
      }
    }
  }
  return out;
}

/** The cells of the walk to `to` (the start first), or undefined: the flood did not reach it. */
export function walkwayPath(flood: ReadonlyMap<string, WalkwayNode>, to: Cell): Cell[] | undefined {
  const out: Cell[] = [];
  let k: string | undefined = key(to);
  for (let i = 0; k !== undefined && i < 100_000; i++) {
    const n = flood.get(k);
    if (!n) return undefined;
    out.push(n.f);
    k = n.prev;
  }
  return out.reverse();
}

// ---- the body on a walkway (the runner's mover; commands-build.ts wires it to the input loop)

/** What the walkway moves the body with. */
export interface WalkDeps {
  position(): Vec3 | undefined;
  onGround(): boolean;
  waitTicks(n: number): Promise<void>;
  /** Hold these keys (the input loop's command, merged). Whole keys only: BDS corrects a fractional move (Track B27). */
  move(c: { forward?: number; strafe?: number; yaw?: number; pitch?: number; sneak?: boolean; sprint?: boolean; jump?: boolean }): void;
  log?: Logger;
}

/** The body is held within this of a cell's middle (each axis) once a step ends. */
export const WALK_CENTRE = 0.2;
/** Ticks a level step may take (sneaking: about 0.4 s a block measured; a body held back by the edge rule stops it). */
export const STEP_TICKS = 40;

/** The sneak key down and no other key: the edge rule holds the body on the cell. */
export function holdEdge(d: Pick<WalkDeps, 'move'>): void {
  d.move({ forward: 0, strafe: 0, sneak: true, sprint: false, jump: false });
}

export interface StepResult {
  ok: boolean;
  why?: string;
  ticks: number;
}

const feetOf = (p: Vec3): Cell => ({ x: Math.floor(p.x), y: Math.floor(p.y + 1e-3), z: Math.floor(p.z) });
const within = (p: Vec3 | undefined, c: Cell, m: number): boolean => !!p && Math.abs(c.x + 0.5 - p.x) <= m && Math.abs(c.z + 0.5 - p.z) <= m;

/**
 * To the middle of cell `c` (the body stands on it or on the cell beside it at the same height), sneaking: the yaw at
 * the middle each tick, the forward key whole, until within WALK_CENTRE / 2.
 */
export async function centreOn(d: WalkDeps, c: Cell, cancelled: () => boolean = () => false, ticks = STEP_TICKS): Promise<StepResult> {
  let t = 0;
  for (; t < ticks && !within(d.position(), c, WALK_CENTRE / 2) && !cancelled(); t++) {
    const p = d.position();
    if (!p) break;
    d.move({ yaw: yawTowards(c.x + 0.5 - p.x, c.z + 0.5 - p.z), pitch: 0, forward: 1, strafe: 0, sprint: false, jump: false, sneak: true });
    await d.waitTicks(1);
  }
  holdEdge(d);
  await d.waitTicks(2);
  t += 2;
  const p = d.position();
  const ok = within(p, c, WALK_CENTRE) && !!p && feetOf(p).y === c.y;
  return ok ? { ok, ticks: t } : { ok, why: cancelled() ? 'interrupted' : `not on ${fmtCell(c)}${p ? ` (at ${p.x.toFixed(2)} ${p.y.toFixed(2)} ${p.z.toFixed(2)})` : ''}`, ticks: t };
}

/**
 * Down from the cell the body stands on to the side cell `to` (1 to 3 lower): centred, to the edge sneaking (its rule
 * holds the body there), off it with the sneak let go and the forward key whole along the axis (the first tick moves
 * as a sneak's: the body leaves slowly), in the air whole keys that aim it at the landing's middle and keep its box off
 * the upper cell's face (descent.ts airKey), the sneak held again the tick it lands, centred on the landing. As the
 * water drop (descent.ts waterDrop) without the water.
 */
export async function stepDown(d: WalkDeps, from: Cell, to: Cell, cancelled: () => boolean = () => false): Promise<StepResult> {
  let ticks = 0;
  const c0 = await centreOn(d, from, cancelled);
  ticks += c0.ticks;
  if (!c0.ok) return { ok: false, why: `centring: ${c0.why ?? '?'}`, ticks };
  const dx = Math.sign(to.x - from.x);
  const dz = Math.sign(to.z - from.z);
  const yaw = yawTowards(dx, dz);
  const mid = { x: from.x + 0.5, z: from.z + 0.5 };
  const past = (): number => {
    const p = d.position();
    return p ? (p.x - mid.x) * dx + (p.z - mid.z) * dz : 0;
  };
  try {
    d.move({ yaw, pitch: 0, forward: 1, strafe: 0, sneak: true, sprint: false, jump: false });
    let at = past();
    for (let still = 0; still < 2 && d.onGround() && ticks < 60 && !cancelled(); ) {
      await d.waitTicks(1);
      ticks++;
      const now = past();
      still = now - at < 0.005 ? still + 1 : 0;
      at = now;
    }
    if (cancelled()) return { ok: false, why: 'interrupted', ticks };
    d.move({ forward: 1, sneak: false });
    const t1 = ticks;
    while (d.onGround() && ticks - t1 < 20 && !cancelled()) {
      await d.waitTicks(1);
      ticks++;
    }
    if (d.onGround()) return { ok: false, why: 'did not step off', ticks };
    d.move({ forward: -1, sneak: false });
    let key = -1;
    let last = past();
    // (the landing's middle is 1 block on from the start's)
    for (let i = 0; i < 40 && !d.onGround() && !cancelled(); i++) {
      await d.waitTicks(1);
      ticks++;
      const now = past();
      const k = airKey(now, now - last, 1);
      if (k !== key) {
        d.move({ forward: k, sneak: false });
        key = k;
      }
      last = now;
    }
  } finally {
    holdEdge(d);
  }
  await d.waitTicks(1);
  ticks++;
  const p = d.position();
  if (!p || feetOf(p).y !== to.y || !within(p, to, 0.8)) return { ok: false, why: `landed at ${p ? `${p.x.toFixed(2)} ${p.y.toFixed(2)} ${p.z.toFixed(2)}` : '?'}, not on ${fmtCell(to)}`, ticks };
  const c1 = await centreOn(d, to, cancelled);
  ticks += c1.ticks;
  return c1.ok ? { ok: true, ticks } : { ok: false, why: `centring on the landing: ${c1.why ?? '?'}`, ticks };
}

/** Up one block onto the side cell `to` (neither end beside a deep drop: a jump, no sneak). */
export async function stepUp(d: WalkDeps, from: Cell, to: Cell, cancelled: () => boolean = () => false): Promise<StepResult> {
  let ticks = 0;
  const yaw = yawTowards(to.x - from.x, to.z - from.z);
  try {
    for (; ticks < STEP_TICKS && !cancelled(); ticks++) {
      const p = d.position();
      if (p && feetOf(p).y === to.y && d.onGround() && within(p, to, 0.35)) break;
      d.move({ yaw, pitch: 0, forward: 1, strafe: 0, sneak: false, sprint: false, jump: true });
      await d.waitTicks(1);
    }
  } finally {
    d.move({ forward: 0, jump: false });
  }
  const c = await centreOn(d, to, cancelled);
  return c.ok ? { ok: true, ticks: ticks + c.ticks } : { ok: false, why: `up: ${c.why ?? '?'}`, ticks: ticks + c.ticks };
}

/**
 * Walk `path` (from walkwayPath: the cell the body stands on first) one step a time: a level step is a centring on the
 * next cell, sneaking; a step down stepDown; a step up stepUp. The sneak is held at the end.
 */
export async function walkPath(d: WalkDeps, path: readonly Cell[], cancelled: () => boolean = () => false): Promise<StepResult & { steps: number; down: number }> {
  const log = d.log ?? silentLogger;
  let ticks = 0;
  let down = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    const r = b.y < a.y ? await stepDown(d, a, b, cancelled) : b.y > a.y ? await stepUp(d, a, b, cancelled) : await centreOn(d, b, cancelled);
    ticks += r.ticks;
    if (b.y < a.y) down++;
    if (!r.ok) {
      log.info(`build: walkway step ${i} of ${path.length - 1} from ${fmtCell(a)} to ${fmtCell(b)} failed: ${r.why ?? '?'}`);
      return { ok: false, why: r.why ?? 'step failed', ticks, steps: i - 1, down };
    }
  }
  holdEdge(d);
  return { ok: true, ticks, steps: path.length - 1, down };
}
