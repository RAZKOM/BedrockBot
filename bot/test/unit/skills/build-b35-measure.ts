// Track B35: the offline measure of a tall build planned as the job plans it, on a world with the game's real block
// shapes (a stair's two boxes, a slab's half, a ladder's panel, a pane's cross), not a world of full cubes. Each section
// is planned from where the last one left the bot (and walked into as the job does, decision 0149), its steps applied
// to the world, and every walk of the plan checked against the world as it is then from where the bot really stands.
// Counted: the cells placed and skipped (with the reasons), the columns and their blocks, the support scaffold blocks,
// the walks and their blocks, the walks no flood gets to, and a time from the rates the Realm measured
// (build-measure.ts).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readLayers } from '../../../src/skills/build/formats/layers.ts';
import { placeStructure } from '../../../src/skills/build/formats/index.ts';
import { withoutUnheld } from '../../../src/skills/build/hang.ts';
import { placeSections, sectionsOf, tiles } from '../../../src/skills/build/job.ts';
import { planBuild, type Plan, type PlanOptions } from '../../../src/skills/build/plan.ts';
import { feetFree, halfFloor, halfTop, passable, standTop, type BlockLike, type BlockReader } from '../../../src/skills/build/sim.ts';
import { sameBlock } from '../../../src/skills/build/states.ts';
import { add, key, SECTION_CELLS, type BuildBlock, type BuildSpec, type Cell } from '../../../src/skills/build/types.ts';
import { readyRegistry } from '../world/helpers.ts';
import { PILLAR_S, PLACE_S, WALK_S } from './build-measure.ts';

/** The ground's top block (y) of the measure's world; feet stand at GROUND + 1. */
export const GROUND = -61;
const FULL: readonly (readonly number[])[] = [[0, 0, 0, 1, 1, 1]];
const AIR: BlockLike = { name: 'air', boxes: [] };

/** The game's collision boxes of a block (the registry of the recorded login), undefined when unknown. */
export function shapeOf(name: string, states: Readonly<Record<string, unknown>> | undefined): readonly (readonly number[])[] | undefined {
  const reg = readyRegistry();
  try {
    const id = reg.stateIdOf(name, states);
    return id === undefined ? undefined : reg.blockInfo(id).boxes;
  } catch {
    return undefined;
  }
}

/** A flat world (grass at GROUND, dirt under it) whose blocks have the game's shapes. */
export class ShapeWorld implements BlockReader {
  readonly cells = new Map<string, BlockLike>();

  blockAt(p: Cell): BlockLike | undefined {
    const b = this.cells.get(key(p));
    if (b) return b;
    if (p.y > GROUND) return AIR;
    return { name: p.y === GROUND ? 'grass_block' : 'dirt', boxes: FULL, hardness: 0.6 };
  }

  set(p: Cell, name: string, states?: Readonly<Record<string, unknown>>): void {
    if (name === 'air') {
      this.cells.set(key(p), AIR);
      return;
    }
    const boxes = name === 'scaffold' || name === 'netherrack' ? FULL : (shapeOf(name, states) ?? FULL);
    this.cells.set(key(p), { name, boxes, hardness: 1, ...(states ? { states } : {}) });
  }
}

/** A design-like fixture: a layer file with its site work (cells relative to the structure's corner). */
export interface SiteFixture {
  text: string;
  site: { block: string | { name: string; states?: Record<string, unknown> }; cells: [number, number, number][] }[];
}

export function loadFixture(name: string): SiteFixture {
  const text = readFileSync(fileURLToPath(new URL(`../fixtures/build/${name}.json`, import.meta.url)), 'utf8');
  const o = JSON.parse(text) as { site?: SiteFixture['site'] };
  return { text, site: o.site ?? [] };
}

/** The structure's spec with its corner at `at` (a file build's: the blocks nothing holds refused first). */
export function fileSpec(text: string, at: Cell, label = 'file'): BuildSpec {
  const s = readLayers(text, label);
  return withoutUnheld({ kind: 'file', label, places: placeStructure(s, at) });
}

/** The site work set into the world (already built), relative to `at`. */
export function setSite(w: ShapeWorld, f: SiteFixture, at: Cell): void {
  for (const s of f.site) {
    const name = typeof s.block === 'string' ? s.block : s.block.name;
    const states = typeof s.block === 'string' ? undefined : s.block.states;
    for (const [x, y, z] of s.cells) {
      const p = { x: at.x + x, y: at.y + y, z: at.z + z };
      if (p.y <= GROUND && name !== 'gravel') continue; // the flat ground is there already
      w.set(p, name, states);
    }
  }
}

const SIDES = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;
const CLIMB = /ladder|vine|scaffolding/;
const OPENS = /(^|_)door$|fence_gate$/;
const through = (b: { name: string } | undefined): boolean => !!b && OPENS.test(b.name) && b.name !== 'iron_door';

/** The height the feet are at in cell f, or undefined (no body there): on a full top, a half top, or holding a ladder. */
function feetAt(w: BlockReader, f: Cell): number | undefined {
  // (Track B42: on a bottom slab in its own cell, the navigator's node for it: the feet half a block up)
  if (halfFloor(w, f)) return f.y + 0.5;
  if (!feetFree(w.blockAt(f)) && !CLIMB.test(w.blockAt(f)?.name ?? '') && !through(w.blockAt(f))) return undefined;
  if (!passable(w.blockAt(add(f, 0, 1, 0))) && !CLIMB.test(w.blockAt(add(f, 0, 1, 0))?.name ?? '') && !through(w.blockAt(add(f, 0, 1, 0)))) return undefined;
  const under = w.blockAt(add(f, 0, -1, 0));
  if (standTop(under)) return f.y;
  if (halfTop(under)) return f.y - 0.5;
  if (CLIMB.test(w.blockAt(f)?.name ?? '') || CLIMB.test(under?.name ?? '')) return f.y;
  return undefined;
}

/**
 * The navigator's walk, cautiously: steps up of at most 1.25 with the head room, drops of up to 3, ladders climbed up
 * and down. The blocks walked from `a` to `b`, or undefined. Bounded by `r` round both.
 */
export function walkLen(w: BlockReader, a: Cell, b: Cell, r = 24, cap = 60_000): number | undefined {
  if (key(a) === key(b)) return 0;
  const lo = { x: Math.min(a.x, b.x) - r, z: Math.min(a.z, b.z) - r };
  const hi = { x: Math.max(a.x, b.x) + r, z: Math.max(a.z, b.z) + r };
  const seen = new Map<string, number>([[key(a), 0]]);
  const q: Cell[] = [a];
  for (let h = 0; h < q.length && h < cap; h++) {
    const c = q[h]!;
    const d = seen.get(key(c))!;
    const y0 = feetAt(w, c) ?? c.y;
    const climb = CLIMB.test(w.blockAt(c)?.name ?? '');
    const next: Cell[] = [];
    if (climb) next.push(add(c, 0, 1, 0), add(c, 0, -1, 0));
    else if (CLIMB.test(w.blockAt(add(c, 0, -1, 0))?.name ?? '')) next.push(add(c, 0, -1, 0));
    for (const [dx, dz] of SIDES) for (const dy of [1, 0, -1, -2, -3]) next.push({ x: c.x + dx, y: c.y + dy, z: c.z + dz });
    for (const n of next) {
      if (n.x < lo.x || n.x > hi.x || n.z < lo.z || n.z > hi.z || seen.has(key(n))) continue;
      const y1 = feetAt(w, n);
      if (y1 === undefined) continue;
      const vertical = n.x === c.x && n.z === c.z;
      if (!vertical) {
        if (y1 - y0 > 1.25) continue;
        if (n.y > c.y && !passable(w.blockAt(add(c, 0, 2, 0)))) continue;
        let clear = true;
        for (let yy = n.y + 2; yy <= c.y + 1; yy++) if (!passable(w.blockAt({ x: n.x, y: yy, z: n.z }))) clear = false;
        if (!clear) continue;
      }
      seen.set(key(n), d + 1);
      if (key(n) === key(b)) return d + 1;
      q.push(n);
    }
  }
  return undefined;
}

export interface B35Measure {
  cells: number;
  placed: number;
  skipped: number;
  reasons: Record<string, number>;
  firstSkipped: string[];
  columns: number;
  columnBlocks: number;
  highest: number;
  supports: number;
  moves: number;
  walked: number;
  unreachable: number;
  firstUnreachable: string[];
  walkIns: number;
  sections: number;
  planMs: number;
  seconds: number;
  /** The plan's steps of each kind (place from a column top, place from a stand). */
  fromTop: number;
  fromStand: number;
  /** Scaffold blocks left standing at the end (columns and supports not dug). */
  scaffoldLeft: number;
  /** Track B39: the ways up made into storeys no walk reaches (hatches dug), their ladders, and the build's cells not holding their block at the end. */
  ways: number;
  wayLadders: number;
  wrongAtEnd: number;
}

export interface MeasureOptions extends Omit<PlanOptions, 'start' | 'area'> {
  /** The job's walk-in (decision 0149): walk to an unreached cell's stand and plan again, up to 3 times. */
  walkIn?: boolean;
  /** Track B39: each plan as it is applied (the measure's own looks). */
  onPlan?: (plan: Plan) => void;
}

/** The job of `spec` measured offline from `start` on `w` (a ShapeWorld with the site set), as BuildJob plans it. */
export function measureB35(w: ShapeWorld, spec: BuildSpec, start: Cell, o: MeasureOptions = {}): B35Measure {
  const sec = placeSections(spec, start);
  const m: B35Measure = { cells: sec.cells, placed: 0, skipped: 0, reasons: {}, firstSkipped: [], columns: 0, columnBlocks: 0, highest: 0, supports: 0, moves: 0, walked: 0, unreachable: 0, firstUnreachable: [], walkIns: 0, sections: 0, planMs: 0, seconds: 0, fromTop: 0, fromStand: 0, scaffoldLeft: 0, ways: 0, wayLadders: 0, wrongAtEnd: 0 };
  let at = { ...start };
  const { walkIn = true, onPlan, ...rest } = o;
  const opts: Omit<PlanOptions, 'start' | 'area'> = { scaffold: true, safeEdge: 3, maxColumn: 6, shapeOf, ...rest };
  const skipped = new Map<string, string>();
  const scaffold = new Set<string>();
  const go = (to: Cell): void => {
    if (key(to) === key(at)) return;
    m.moves++;
    const d = walkLen(w, at, to);
    if (d === undefined) {
      m.unreachable++;
      if (m.firstUnreachable.length < 8) m.firstUnreachable.push(`${to.x} ${to.y} ${to.z} from ${at.x} ${at.y} ${at.z}`);
      m.walked += Math.abs(to.x - at.x) + Math.abs(to.z - at.z);
    } else m.walked += d;
    at = to;
  };
  const byKey = new Map(spec.places.map((b) => [key(b.pos), b] as const));
  const setCell = (p: Cell, name: string): void => {
    const b = byKey.get(key(p));
    w.set(p, name, b?.name === name ? b.states : undefined);
  };
  const apply = (plan: Plan): void => {
    for (const s of plan.steps) {
      if (s.op === 'place' && (s.temp || s.again)) {
        // Track B39: a way up's ladder (scaffold), its hatch placed again (counted when it was first placed)
        if (s.stand) go(s.stand);
        if (s.temp) {
          w.set(s.pos, s.name, s.pl?.final);
          scaffold.add(key(s.pos));
          m.wayLadders++;
        } else setCell(s.pos, s.name);
      } else if (s.op === 'place') {
        if (s.stand) {
          go(s.stand);
          m.fromStand++;
        } else m.fromTop++;
        setCell(s.pos, s.name);
        m.placed++;
        for (const e of s.pl?.extra ?? []) {
          const c = add(s.pos, e.offset.x, e.offset.y, e.offset.z);
          setCell(c, e.name);
        }
      } else if (s.op === 'scaffold') {
        if (s.stand) go(s.stand);
        w.set(s.pos, 'netherrack');
        scaffold.add(key(s.pos));
        m.supports++;
      } else if (s.op === 'unscaffold') {
        if (s.stand) go(s.stand);
        w.set(s.pos, 'air');
        scaffold.delete(key(s.pos));
      } else if (s.op === 'pillar') {
        const on = at.x === s.base.x && at.z === s.base.z && at.y > s.base.y;
        const from = on ? at.y - s.base.y : 0;
        if (!on) {
          go(s.base);
          m.columns++;
        }
        for (let k = from; k < s.height; k++) {
          w.set(add(s.base, 0, k, 0), 'netherrack');
          scaffold.add(key(add(s.base, 0, k, 0)));
        }
        m.columnBlocks += s.height - from;
        m.highest = Math.max(m.highest, s.height);
        at = add(s.base, 0, s.height, 0);
      } else if (s.op === 'descend') {
        const keep = s.keep ?? 0;
        for (let k = keep; k < s.height; k++) {
          w.set(add(s.base, 0, k, 0), 'air');
          scaffold.delete(key(add(s.base, 0, k, 0)));
        }
        at = keep && s.land ? s.land : s.base;
        if (s.stay) at = add(s.base, 0, keep, 0);
      } else if (s.op === 'dig') {
        if (s.stand) go(s.stand);
        if (s.way && !scaffold.has(key(s.pos))) m.ways++;
        scaffold.delete(key(s.pos));
        w.set(s.pos, 'air');
      }
    }
  };
  const run = (s: BuildSpec, area: PlanOptions['area']): void => {
    const t0 = performance.now();
    let plan = planBuild(w, s, { ...opts, start: at, ...(area ? { area } : {}) });
    m.planMs += performance.now() - t0;
    m.sections++;
    if (walkIn) {
      const tried = new Set<string>();
      for (let i = 0; i < 3 && plan.unreached?.length; i++) {
        const to = plan.unreached
          .map((u) => u.stand)
          .filter((c) => !tried.has(key(c)))
          .sort((a, b) => Math.hypot(a.x - at.x, a.y - at.y, a.z - at.z) - Math.hypot(b.x - at.x, b.y - at.y, b.z - at.z))[0];
        if (!to) break;
        tried.add(key(to));
        if (walkLen(w, at, to) === undefined) continue; // (the navigator gets there no more than this walk)
        m.walkIns++;
        go(to);
        const n = plan.unreached.length;
        const t1 = performance.now();
        const next = planBuild(w, s, { ...opts, start: at, ...(area ? { area } : {}) });
        m.planMs += performance.now() - t1;
        const better = (next.unreached?.length ?? 0) < n;
        plan = next;
        if (!better) break;
      }
    }
    for (const k of plan.skipped) skipped.set(key(k.pos), k.reason);
    for (const st of plan.steps) if (st.op === 'place') skipped.delete(key(st.pos));
    onPlan?.(plan);
    apply(plan);
  };
  for (const se of sec.sections) run(se.spec, se.area);
  // the sweep: the skipped cells once more
  const left = spec.places.filter((p) => skipped.has(key(p.pos)));
  if (left.length) {
    for (const part of tiles(left, sec.box, at, SECTION_CELLS)) {
      const ss = sectionsOf({ kind: 'file', label: `${spec.label} [sweep]`, places: part }, at);
      for (const se of ss.sections) run(se.spec, se.area);
    }
  }
  m.skipped = skipped.size;
  m.firstSkipped = [...skipped].slice(0, 12).map(([k, r]) => `${k.replaceAll(',', ' ')} ${r}`);
  for (const r of skipped.values()) m.reasons[r] = (m.reasons[r] ?? 0) + 1;
  m.scaffoldLeft = scaffold.size;
  for (const b of spec.places) if (!sameBlock(b.name, w.blockAt(b.pos)?.name ?? 'air')) m.wrongAtEnd++;
  m.seconds = m.columnBlocks * PILLAR_S + m.placed * PLACE_S + m.moves * WALK_S;
  return m;
}

export function b35Line(name: string, m: B35Measure): string {
  const r = Object.entries(m.reasons)
    .map(([k, v]) => `${v} ${k}`)
    .join(', ');
  return `${name}: ${m.placed} placed of ${m.cells}, ${m.skipped} skipped${r ? ` (${r})` : ''}${m.firstSkipped.length ? ` [${m.firstSkipped.join('; ')}]` : ''}; ${m.sections} plans, ${m.walkIns} walk-ins; ${m.columns} columns of ${m.columnBlocks} blocks (highest ${m.highest}), ${m.supports} support scaffolds, ${m.scaffoldLeft} scaffold left; ${m.ways} ways up (${m.wayLadders} ladders); ${m.wrongAtEnd} cells not as planned at the end; ${m.fromStand} placed from stands, ${m.fromTop} from column tops; ${m.moves} walks of ${m.walked} blocks, ${m.unreachable} unreachable${m.firstUnreachable.length ? ` [${m.firstUnreachable.join('; ')}]` : ''}; about ${Math.round(m.seconds / 60)} min at the Realm's rates; planned in ${Math.round(m.planMs / 1000)} s`;
}

export type { BuildBlock };
