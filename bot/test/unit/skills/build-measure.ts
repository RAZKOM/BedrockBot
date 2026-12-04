// Track B21 (decision 0154): the offline measure of a sparse build (a valley map art): its job's sections planned one
// after the other on a flat world as the job plans them (each from where the last one left the bot, on the world the
// sections before built), every step applied, and each walk of the plan checked against the world as it is at that step
// from where the bot really stands (not from the faces of the section's area, which the planner takes as reached): a
// walk no flood from the bot gets to is a cell the order walled in. Counted: the cells placed and skipped, the scaffold
// columns and their blocks, the stand moves and the blocks walked, and a time from the rates the Realm measured.
import { placeSections, sectionsOf, tiles } from '../../../src/skills/build/job.ts';
import { planBuild, type Plan, type PlanOptions } from '../../../src/skills/build/plan.ts';
import { add, key, SECTION_CELLS, type BuildBlock, type BuildSpec, type Cell } from '../../../src/skills/build/types.ts';
import { columnsOf, keepRuleOf } from '../../../src/skills/build/descent.ts';
import { walkwayFlood, walkwayKind, walkwayPath, type WalkwayRule } from '../../../src/skills/build/walkway.ts';
import { FLOOR_Y, FlatWorld } from './build-fakes.ts';
import type { Structure } from '../../../src/skills/build/formats/mcstructure.ts';
import { MAP_COLOURS } from '../../../src/skills/build/mapart.ts';
import { parseSpec } from '../../../src/skills/build/spec.ts';

const F = FLOOR_Y + 1;
// (Track B22: the generated art and its spec, moved here from build-b21.test.ts so the B22 tests use them too)


/** Seconds a column block costs, up and down (Track B3/B8, measured on BDS). */
export const PILLAR_S = 1.47;
/** Seconds a placed cell costs (the Realm's time line: place 1 951 s for 12 391 cells). */
export const PLACE_S = 0.16;
/** Seconds a walk to a new stand costs (the Realm's time line: walk 5 026 s for 2 124 walks). */
export const WALK_S = 2.4;
/**
 * Track B22: of PILLAR_S, the part a block left standing still costs (the jump up; the dig down is saved), and a
 * way down off a kept column by water (the step off, the fall, the pickup). From the e2e (docs/build.md "Scaffold the
 * build hides").
 */
export const PILLAR_UP_S = 0.75;
export const DROP_S = 3;

export interface Measure {
  sections: number;
  cells: number;
  placed: number;
  skipped: number;
  reasons: Record<string, number>;
  /** Scaffold columns put up (a column grown counts once), their blocks, the highest. */
  columns: number;
  columnBlocks: number;
  highest: number;
  /** Track B22: column blocks left standing (hidden by the build), and the ways down off them by water. */
  kept: number;
  drops: number;
  /** Track B22: the first cells left skipped, with their reason. */
  firstSkipped?: string[];
  /** Support scaffold blocks (placed and dug). */
  supports: number;
  /** Walks to a new stand or a column's base, and the blocks they walked. */
  moves: number;
  walked: number;
  /** Walks no flood from the bot reaches (the cell's stand walled in), of them to a column's base. */
  unreachable: number;
  unreachableBases: number;
  firstUnreachable: string[];
  planMs: number;
  /** Track B28: walks along the build to a walkway stand, their blocks and seconds (walkway.ts WALKWAY_S), the kept tops stayed on, the ways down off a walkway by water before a walk. */
  walkways?: number;
  walkwayBlocks?: number;
  walkwaySeconds?: number;
  stays?: number;
  offs?: number;
  /** Seconds by the rates above, and cells an hour. */
  seconds: number;
  perHour: number;
}

/** The world's solid cells in a box, kept in step with the FlatWorld (a fast flood). */
class Grid {
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly sx: number;
  readonly sy: number;
  readonly sz: number;
  readonly solid: Uint8Array;
  readonly stamp: Uint32Array;
  readonly dist: Int32Array;
  gen = 0;
  constructor(box: { min: Cell; max: Cell }) {
    this.minX = box.min.x;
    this.minY = box.min.y;
    this.minZ = box.min.z;
    this.sx = box.max.x - box.min.x + 1;
    this.sy = box.max.y - box.min.y + 1;
    this.sz = box.max.z - box.min.z + 1;
    const n = this.sx * this.sy * this.sz;
    this.solid = new Uint8Array(n);
    this.stamp = new Uint32Array(n);
    this.dist = new Int32Array(n);
    for (let y = this.minY; y <= Math.min(FLOOR_Y, box.max.y); y++) for (let x = 0; x < this.sx; x++) for (let z = 0; z < this.sz; z++) this.solid[this.idx(x + this.minX, y, z + this.minZ)] = 1;
  }
  idx(x: number, y: number, z: number): number {
    return x - this.minX + this.sx * (z - this.minZ + this.sz * (y - this.minY));
  }
  inside(x: number, y: number, z: number): boolean {
    return x >= this.minX && x < this.minX + this.sx && y >= this.minY && y < this.minY + this.sy && z >= this.minZ && z < this.minZ + this.sz;
  }
  set(p: Cell, solid: boolean): void {
    if (this.inside(p.x, p.y, p.z)) this.solid[this.idx(p.x, p.y, p.z)] = solid ? 1 : 0;
  }
  isSolid(x: number, y: number, z: number): boolean {
    if (!this.inside(x, y, z)) return y <= FLOOR_Y;
    return this.solid[this.idx(x, y, z)] === 1;
  }
  stand(x: number, y: number, z: number): boolean {
    return !this.isSolid(x, y, z) && !this.isSolid(x, y + 1, z) && this.isSolid(x, y - 1, z);
  }
  edge(x: number, z: number): boolean {
    return x <= this.minX || x >= this.minX + this.sx - 1 || z <= this.minZ || z >= this.minZ + this.sz - 1;
  }
}

const SIDES = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;

/**
 * The moves of a walk (the navigator's, cautiously): a step up of one with room over the head, on the level, a drop of
 * up to 3 with the column over the landing free. `rev`: the moves backwards (for a flood from the goal).
 */
function* moves(g: Grid, x: number, y: number, z: number, rev: boolean): Generator<[number, number, number]> {
  for (const [dx, dz] of SIDES) {
    const nx = x + dx;
    const nz = z + dz;
    for (const dy0 of [1, 0, -1, -2, -3]) {
      const dy = rev ? -dy0 : dy0;
      const ny = y + dy;
      if (!g.stand(nx, ny, nz)) continue;
      // the walk from (a) to (b): a = the lower start when going up
      const [ax, ay, az, bx, by, bz] = rev ? [nx, ny, nz, x, y, z] : [x, y, z, nx, ny, nz];
      if (by > ay && g.isSolid(ax, ay + 2, az)) continue;
      let clear = true;
      for (let yy = by + 2; yy <= ay + 1; yy++) if (g.isSolid(bx, yy, bz)) clear = false;
      if (!clear) continue;
      yield [nx, ny, nz];
    }
  }
}

const FLOOD_CAP = 400_000;

/** A flood from `from` (feet cell): the goal's distance, or `out` (it reached the box's sides), or undefined. */
function flood(g: Grid, from: Cell, goal: Cell | undefined, rev: boolean): { d?: number; out?: { at: Cell; d: number } } {
  g.gen++;
  if (g.gen === 0xffffffff) {
    g.stamp.fill(0);
    g.gen = 1;
  }
  if (!g.inside(from.x, from.y, from.z)) return { out: { at: from, d: 0 } };
  const q: number[] = [from.x, from.y, from.z];
  g.stamp[g.idx(from.x, from.y, from.z)] = g.gen;
  g.dist[g.idx(from.x, from.y, from.z)] = 0;
  let out: { at: Cell; d: number } | undefined;
  for (let h = 0; h < q.length && h < FLOOD_CAP * 3; h += 3) {
    const x = q[h]!;
    const y = q[h + 1]!;
    const z = q[h + 2]!;
    const d = g.dist[g.idx(x, y, z)]!;
    if (goal?.x === x && goal.y === y && goal.z === z) return { d };
    if (!out && g.edge(x, z)) {
      out = { at: { x, y, z }, d };
      if (!goal) return { out };
    }
    for (const [nx, ny, nz] of moves(g, x, y, z, rev)) {
      if (!g.inside(nx, ny, nz)) continue;
      const i = g.idx(nx, ny, nz);
      if (g.stamp[i] === g.gen) continue;
      g.stamp[i] = g.gen;
      g.dist[i] = d + 1;
      q.push(nx, ny, nz);
    }
  }
  if (q.length >= FLOOD_CAP * 3) return { d: 0 }; // too big to tell: taken as reached
  return out ? { out } : {};
}

/** The blocks of a walk from `a` to `b` (through the open ground round the build when it has to), or undefined: none. */
export function walkLength(g: Grid, a: Cell, b: Cell): number | undefined {
  if (a.x === b.x && a.y === b.y && a.z === b.z) return 0;
  const f = flood(g, a, b, false);
  if (f.d !== undefined) return f.d;
  if (!f.out) return undefined;
  const r = flood(g, b, undefined, true);
  if (!r.out) return undefined;
  return f.out.d + r.out.d + Math.abs(f.out.at.x - r.out.at.x) + Math.abs(f.out.at.z - r.out.at.z);
}

interface State {
  at: Cell;
  m: Measure;
  /** Track B22: the scaffold runs left standing, `[x, y, z, n]` (the job's progress). */
  kept: number[][];
  /** Track B28: up on the build (a walkway, a kept top stayed on): a walk off it comes down by water first. */
  up?: boolean;
  /** Track B28: the build's cells (walkway floors once placed). */
  build?: Set<string>;
}

/** Track B28: the walkway rule of the measure (as the planner's: the build's cells and the kept runs, the bucket carried). */
function walkRule(st: State): WalkwayRule {
  const kept = new Set<string>();
  for (const [x, y, z, n] of st.kept) for (let k = 0; k < n!; k++) kept.add(`${x},${y! + k},${z}`);
  return { floor: (c) => st.build?.has(key(c)) === true || kept.has(key(c)), safeEdge: 3, water: true };
}

/** Apply a plan's steps to the world (the planner's own view of each), checking and counting each walk. */
function apply(w: FlatWorld, g: Grid, plan: Plan, st: State): void {
  const m = st.m;
  const go = (to: Cell, base: boolean): void => {
    if (key(to) === key(st.at)) return;
    m.moves++;
    if (st.up) {
      // Track B28: off the walkway by water first, then the walk from the landing (taken as the ground under it)
      st.up = false;
      m.offs = (m.offs ?? 0) + 1;
      m.walked += Math.abs(to.x - st.at.x) + Math.abs(to.z - st.at.z);
      st.at = to;
      return;
    }
    const d = walkLength(g, st.at, to);
    if (d === undefined) {
      m.unreachable++;
      if (base) m.unreachableBases++;
      if (m.firstUnreachable.length < 8) m.firstUnreachable.push(`${base ? 'base' : 'stand'} ${to.x} ${to.y} ${to.z} from ${st.at.x} ${st.at.y} ${st.at.z}`);
      m.walked += Math.abs(to.x - st.at.x) + Math.abs(to.z - st.at.z);
    } else m.walked += d;
    st.at = to;
  };
  const set = (p: Cell, name: string): void => {
    w.set(p, name);
    g.set(p, name !== 'air');
  };
  for (const s of plan.steps) {
    if (s.op === 'place' && s.walkway && s.stand) {
      // Track B28: a walk along the build, priced by the walkway flood on the world as it is
      if (key(s.stand) !== key(st.at)) {
        const fl = walkwayFlood(w, st.at, walkRule(st));
        const n = fl.get(key(s.stand));
        const path = n ? walkwayPath(fl, s.stand) : undefined;
        if (!n || !path) {
          m.unreachable++;
          if (m.firstUnreachable.length < 8) m.firstUnreachable.push(`walkway ${s.stand.x} ${s.stand.y} ${s.stand.z} from ${st.at.x} ${st.at.y} ${st.at.z}`);
        } else {
          m.walkways = (m.walkways ?? 0) + 1;
          m.walkwayBlocks = (m.walkwayBlocks ?? 0) + path.length - 1;
          m.walkwaySeconds = (m.walkwaySeconds ?? 0) + n.s;
        }
        st.at = s.stand;
      }
      st.up = walkwayKind(w, st.at, walkRule(st)) === 'walkway';
      set(s.pos, s.name);
      m.placed++;
      continue;
    }
    if (s.op === 'place') {
      if (s.stand) go(s.stand, false);
      set(s.pos, s.name);
      m.placed++;
    } else if (s.op === 'scaffold') {
      if (s.stand) go(s.stand, false);
      set(s.pos, 'netherrack');
      m.supports++;
    } else if (s.op === 'unscaffold') {
      if (s.stand) go(s.stand, false);
      set(s.pos, 'air');
    } else if (s.op === 'pillar') {
      const on = st.at.x === s.base.x && st.at.z === s.base.z && st.at.y > s.base.y;
      const from = on ? st.at.y - s.base.y : 0;
      if (!on) {
        go(s.base, true);
        m.columns++;
      }
      for (let k = from; k < s.height; k++) set(add(s.base, 0, k, 0), 'netherrack');
      m.columnBlocks += s.height - from;
      m.highest = Math.max(m.highest, s.height);
      st.at = add(s.base, 0, s.height, 0);
    } else if (s.op === 'descend') {
      const keep = s.keep ?? 0;
      for (let k = keep; k < s.height; k++) set(add(s.base, 0, k, 0), 'air');
      m.kept += keep;
      if (keep) st.kept.push([s.base.x, s.base.y, s.base.z, keep]);
      if (s.way === 'water') m.drops++;
      st.at = keep && s.land ? s.land : s.base;
      if (s.stay) {
        // Track B28: up on the kept top
        st.at = add(s.base, 0, keep, 0);
        st.up = true;
        m.stays = (m.stays ?? 0) + 1;
      }
    } else if (s.op === 'dig') {
      if (s.stand) go(s.stand, false);
      set(s.pos, 'air');
    }
  }
}

/**
 * The job of `spec` (a sparse build: tiles) measured offline from `start`: every section planned with `o` as the job
 * plans it (free, the spec's column), applied, the skipped cells tried once more in a sweep at the end.
 */
export function measureJob(spec: BuildSpec, start: Cell, o: Omit<PlanOptions, 'start' | 'area' | 'keep'> & { keep?: { water: boolean } } = {}): Measure {
  const w = new FlatWorld();
  const sec = placeSections(spec, start);
  const box = sec.box;
  const g = new Grid({ min: { x: box.min.x - 10, y: FLOOR_Y - 2, z: box.min.z - 10 }, max: { x: box.max.x + 10, y: box.max.y + 8, z: box.max.z + 10 } });
  const m: Measure = { sections: 0, cells: sec.cells, placed: 0, skipped: 0, reasons: {}, columns: 0, columnBlocks: 0, highest: 0, kept: 0, drops: 0, supports: 0, moves: 0, walked: 0, unreachable: 0, unreachableBases: 0, firstUnreachable: [], planMs: 0, seconds: 0, perHour: 0 };
  const st: State = { at: { ...start }, m, kept: [], build: new Set(spec.places.map((p) => key(p.pos))) };
  const { keep: keepAs, ...rest } = o;
  const opts: Omit<PlanOptions, 'start' | 'area'> = { scaffold: true, safeEdge: 3, maxColumn: 6, ...(spec.free ? { free: true } : {}), ...rest };
  // Track B22: the job's keep rule over each section's area (the whole build's columns)
  const cols = keepAs ? columnsOf(spec) : undefined;
  if (spec.column && spec.column > (opts.maxColumn ?? 6)) opts.maxColumn = spec.column;
  const skipped = new Map<string, string>();
  const run = (s: BuildSpec, area: PlanOptions['area']): void => {
    const t0 = performance.now();
    const keep = cols && area ? keepRuleOf(spec, area, keepAs!.water, cols, st.kept) : undefined;
    const plan = planBuild(w, s, { ...opts, start: st.at, ...(area ? { area } : {}), ...(keep ? { keep } : {}) });
    m.planMs += performance.now() - t0;
    m.sections++;
    for (const k of plan.skipped) skipped.set(key(k.pos), k.reason);
    for (const st2 of plan.steps) if (st2.op === 'place') skipped.delete(key(st2.pos));
    apply(w, g, plan, st);
  };
  for (const se of sec.sections) run(se.spec, se.area);
  // the sweep: the skipped cells once more, in tiles
  const left = spec.places.filter((p) => skipped.has(key(p.pos)));
  if (left.length) {
    for (const part of tiles(left, box, st.at, SECTION_CELLS)) {
      const ss = sectionsOf({ kind: 'file', label: `${spec.label} [sweep]`, places: part }, st.at);
      for (const se of ss.sections) run(se.spec, se.area);
    }
  }
  m.skipped = skipped.size;
  m.firstSkipped = [...skipped].slice(0, 6).map(([k, r]) => `${k.replaceAll(',', ' ')} ${r}`);
  for (const r of skipped.values()) m.reasons[r] = (m.reasons[r] ?? 0) + 1;
  m.seconds = (m.columnBlocks - m.kept) * PILLAR_S + m.kept * PILLAR_UP_S + (m.drops + (m.offs ?? 0)) * DROP_S + m.placed * PLACE_S + m.moves * WALK_S + (m.walkwaySeconds ?? 0);
  m.perHour = m.seconds > 0 ? Math.round((m.placed / m.seconds) * 3600) : 0;
  return m;
}

/** One line for the log (and the results file). */
export function measureLine(name: string, m: Measure): string {
  const r = Object.entries(m.reasons)
    .map(([k, v]) => `${v} ${k}`)
    .join(', ');
  return `${name}: ${m.placed} placed of ${m.cells}, ${m.skipped} skipped${r ? ` (${r})` : ''}${m.firstSkipped?.length ? ` [${m.firstSkipped.join('; ')}]` : ''}; ${m.sections} sections; ${m.columns} columns of ${m.columnBlocks} blocks (${(m.columnBlocks / Math.max(1, m.placed)).toFixed(2)} a cell, highest ${m.highest}${m.kept ? `; ${m.kept} left standing, ${m.drops} water drops` : ''}), ${m.supports} support scaffolds; ${m.moves} walks of ${m.walked} blocks (${(m.placed / Math.max(1, m.moves)).toFixed(1)} cells a walk), ${m.unreachable} unreachable (${m.unreachableBases} to a column's base)${m.firstUnreachable.length ? ` [${m.firstUnreachable.join('; ')}]` : ''}${m.walkways || m.stays ? `; walkways: ${m.walkways ?? 0} walks of ${m.walkwayBlocks ?? 0} blocks in ${Math.round(m.walkwaySeconds ?? 0)} s, ${m.stays ?? 0} kept tops stayed on, ${m.offs ?? 0} ways down off the build` : ''}; about ${Math.round(m.seconds / 3600)} h at the Realm's rates (${m.perHour} cells an hour); planned in ${Math.round(m.planMs / 1000)} s`;
}

const KINDS = Object.keys(MAP_COLOURS).filter((k) => !/grass|leaves|purple_concrete|mycelium|amethyst/.test(k)).slice(0, 27);

/** A small deterministic random (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * A tall staircase map art (a dark picture: long descents north to south, short climbs and levels between), `sx` strips
 * of `sz` columns (z 0 the noob line): re-heighted by valley its strips stand 20 and more high.
 */
export function tallArt(sx: number, sz: number, seed: number): Structure {
  const r = rng(seed);
  const blocks: BuildBlock[] = [];
  let maxY = 0;
  for (let x = 0; x < sx; x++) {
    const ys: number[] = [0];
    let z = 1;
    while (z < sz) {
      const kind = r();
      const len = kind < 0.6 ? 8 + Math.floor(r() * 18) : 1 + Math.floor(r() * 6);
      const dir = kind < 0.6 ? -1 : kind < 0.8 ? 0 : 1;
      for (let i = 0; i < len && z < sz; i++, z++) ys.push(ys[z - 1]! + dir);
    }
    const lo = Math.min(...ys);
    for (let k = 0; k < sz; k++) {
      const y = ys[k]! - lo;
      maxY = Math.max(maxY, y);
      blocks.push({ pos: { x, y, z: k }, name: KINDS[Math.floor(r() * KINDS.length)]! });
    }
  }
  return { name: 'tall', size: { x: sx, y: maxY + 1, z: sz }, blocks };
}

/** The `!build file <art> map 0 F 0 valley` spec of a structure on the flat test world (the bot north of the art). */
export function valleySpec(s: Structure) {
  const r = parseSpec(['file', 'art', 'map', '0', String(F), '0', 'valley'], { load: () => s, solid: (_x, y) => y < F, allowUnknown: true });
  if (!r.ok) throw new Error(r.error);
  return r.spec;
}

export type { BuildBlock };
