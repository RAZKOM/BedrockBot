// docs/dev/mining.md "The way back walks the mine's own way"; skills/mine/trail.ts. The closed loop (reach-sim: the real
// navigator, follower and planner worker at the live budgets) walks back from the far end of a mine to where it began,
// once as one goto (before) and once along the cells the run stood in, a leg at a time (trailGoto). The mines are built
// as the branch run digs them (branch.ts stairStep / flatStep) in rolling ground 320 wide loaded 10 chunks round the body.
import { describe, expect, it } from 'vitest';
import { flatStep, stairStep, turnLeft, turnRight, type Dir } from '../../../src/skills/mine/branch.ts';
import { Trail, trailGoto } from '../../../src/skills/mine/trail.ts';
import { surfaceFeet, type BenchWorld } from '../../../src/skills/nav/bench/worlds.ts';
import { MIN_Y, V, Vox } from '../../../src/skills/nav/bench/vox.ts';
import type { Goal } from '../../../src/skills/nav/goals.ts';
import type { GotoReport } from '../../../src/skills/nav/navigator.ts';
import type { Vec3 } from '../../../src/world/types.ts';
import { runPair, type PairRun, type SimOptions } from './reach-sim.ts';

function ground(size: number, height: number, base: number, loadRadius: number): { bw: BenchWorld; x: number; z: number; top: number } {
  const v = new Vox(size, size, height);
  const h = (x: number, z: number): number => base + Math.round(3 * Math.sin(x / 9) + 3 * Math.cos(z / 11) + 2 * Math.sin((x + z) / 7));
  for (let z = 0; z < v.sz; z++)
    for (let x = 0; x < v.sx; x++) {
      const top = h(x, z);
      for (let y = MIN_Y; y <= top; y++) v.set(x, y, z, y === MIN_Y ? V.bedrock : y < -20 ? V.deepslate : y === top ? V.grass : y > top - 4 ? V.dirt : V.stone);
    }
  const bw: BenchWorld = { cls: 'hills', seed: 0, vox: v, loadRadius, coarse: false, pairs: [] };
  const c = size >> 1;
  for (let r = 0; r < 40; r++)
    for (const [dx, dz] of [[r, 0], [0, r], [-r, 0], [0, -r]] as const) {
      const x = c + dx;
      const z = c + dz;
      const f = surfaceFeet(v, x, z);
      if (f === undefined) continue;
      let flat = true;
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) if (surfaceFeet(v, x + a, z + b) !== f) flat = false;
      if (flat) return { bw, x, z, top: f - 1 };
    }
  throw new Error('no flat spot');
}

const air = (v: Vox, cells: readonly Vec3[]): void => {
  for (const c of cells) v.set(c.x, c.y, c.z, V.air);
};

/** A branch run: a staircase from `start` down to y, a main tunnel with `pairs` pairs of branches; the feet cells walked, in order. */
function branchMine(v: Vox, start: Vec3, dir: Dir, y: number, pairs: number, blen: number): Vec3[] {
  const walked: Vec3[] = [start];
  let tip = start;
  while (tip.y > y) {
    const s = stairStep(tip, dir, -1);
    air(v, s.dig);
    tip = s.feet;
    walked.push(tip);
  }
  for (let p = 0; p < pairs; p++) {
    for (let i = 0; i < 3; i++) {
      const s = flatStep(tip, dir);
      air(v, s.dig);
      tip = s.feet;
      walked.push(tip);
    }
    for (const side of [turnLeft(dir), turnRight(dir)]) {
      let bt = tip;
      const out: Vec3[] = [];
      for (let i = 0; i < blen; i++) {
        const s = flatStep(bt, side);
        air(v, s.dig);
        bt = s.feet;
        out.push(bt);
      }
      walked.push(...out, ...out.slice(0, -1).reverse(), tip);
    }
  }
  return walked;
}

/**
 * Where the miner went on from the tunnel's end (mode baritone's walks): down a one-wide shaft it dug to an ore 4 under
 * its feet, along a 2-high cut, down 3 more off a ledge it cut, and on to the last ore: drops a walk does not climb back.
 */
function minerWalks(v: Vox, from: Vec3, dir: Dir): Vec3[] {
  const walked: Vec3[] = [];
  let at = { ...from };
  const shaft = (n: number): void => {
    for (let i = 0; i < n; i++) {
      at = { ...at, y: at.y - 1 };
      v.set(at.x, at.y, at.z, V.air);
    }
    walked.push({ ...at });
  };
  const cut = (n: number, d: Dir): void => {
    for (let i = 0; i < n; i++) {
      const s = flatStep(at, d);
      air(v, s.dig);
      at = s.feet;
      walked.push({ ...at });
    }
  };
  cut(2, dir);
  shaft(4);
  cut(6, turnRight(dir));
  cut(1, dir);
  air(v, [{ ...at, y: at.y + 2 }]);
  shaft(3);
  cut(5, dir);
  return walked;
}

interface Totals {
  gotos: number;
  nodes: number;
  cut: number;
  longDig: number;
}

/**
 * trailGoto over the cells `walked` (each a feet cell the run stood in), the gotos' reports summed. `branch`: as the
 * branch run's walk back wires it (chat/commands-explore.ts): waypoints only where the navigator's grid stands a body,
 * the climb of a leg with a pillar allowed.
 */
function trailWalk(walked: readonly Vec3[], start: Vec3, tot: Totals, body: { pos: Vec3 }, branch = false): SimOptions['walk'] {
  const t = new Trail();
  for (const c of walked) t.note({ x: c.x + 0.5, y: c.y, z: c.z + 0.5 });
  body.pos = { x: start.x + 0.5, y: start.y, z: start.z + 0.5 };
  return (skills, goal, opts) => {
    const stand = (q: Vec3): boolean => {
      const f = skills.nav.grid.stand(q.x, q.y, q.z);
      return f === undefined || Number.isFinite(f);
    };
    return trailGoto(
      async (g, o) => {
        const r = await skills.goto(g, o);
        count(skills.nav.lastReport, tot);
        return r;
      },
      t,
      { position: () => body.pos, ...(branch ? { stand, climbPlace: true } : {}) },
    )(goal as Goal, opts);
  };
}

function count(rep: GotoReport | undefined, tot: Totals): void {
  tot.gotos++;
  for (const p of rep?.plans ?? []) {
    tot.nodes += p.expanded;
    if (p.limited) tot.cut++;
  }
  tot.longDig += rep?.longDigPlans ?? 0;
}

const run = (bw: BenchWorld, start: Vec3, goal: Vec3, o: SimOptions = {}): Promise<PairRun> =>
  runPair(bw, { start, goal, tag: 'back' }, new Map(), { allowBreak: true, allowPlace: false, digPenalty: 60, speed: 1, timeoutTicks: 6000, logLines: 400, gotoOpts: { explain: false }, ...o });

/** The walk back as one goto, then along the trail: the results and the totals. */
async function both(bw: BenchWorld, walked: Vec3[], o: SimOptions = {}, branch = false): Promise<{ plain: PairRun; plainT: Totals; trail: PairRun; trailT: Totals }> {
  const start = walked[0]!;
  const end = walked.at(-1)!;
  const plainT: Totals = { gotos: 0, nodes: 0, cut: 0, longDig: 0 };
  const plain = await run(bw, end, start, o);
  count(plain.planList ? ({ plans: plain.planList, longDigPlans: plain.log.filter((l) => l.includes('the long dig search found')).length } as unknown as GotoReport) : undefined, plainT);
  const trailT: Totals = { gotos: 0, nodes: 0, cut: 0, longDig: 0 };
  const body = { pos: { x: 0, y: 0, z: 0 } };
  const walk = trailWalk(walked, end, trailT, body, branch);
  const trail = await run(bw, end, start, { ...o, walk, trace: (_t, pos) => (body.pos = { ...pos }) });
  const line = (n: string, r: PairRun, t: Totals): string => `${n}: ${r.ok ? 'arrived' : r.reason} ${r.ticks} ticks, ${r.dug} dug, ${t.gotos} gotos, ${t.nodes} nodes, ${t.cut} cut, ${t.longDig} long dig`;
  console.log(`${line('one goto', plain, plainT)}\n${line('the trail', trail, trailT)}`);
  return { plain, plainT, trail, trailT };
}

describe('the way back from a mine walks the mine\'s own way (trail.ts)', () => {
  it('a branch run (a staircase 80 down, 4 pairs of branches): back along it in legs, nothing dug', async () => {
    const { bw, x, z, top } = ground(320, 128, 40, 10);
    const walked = branchMine(bw.vox, { x, y: top + 1, z }, [1, 0], -40, 4, 8);
    const r = await both(bw, walked);
    expect(r.plain.ok, r.plain.log.join('\n')).toBe(true);
    expect(r.trail.ok, r.trail.log.join('\n')).toBe(true);
    expect(r.trail.dug).toBe(0);
    expect(r.trailT.cut).toBe(0);
    expect(r.trail.ticks).toBeLessThan(r.plain.ticks * 1.15);
  }, 600_000);

  it("the miner's own walks past the tunnel (a shaft dug down, a drop off a ledge): the legs climb its drops back, a few blocks dug", async () => {
    const { bw, x, z, top } = ground(320, 128, 40, 10);
    const walked = branchMine(bw.vox, { x, y: top + 1, z }, [1, 0], -40, 2, 6);
    walked.push(...minerWalks(bw.vox, walked.at(-1)!, [1, 0]));
    const r = await both(bw, walked);
    expect(r.trail.ok, r.trail.log.join('\n')).toBe(true);
    expect(r.trail.dug).toBeLessThanOrEqual(16);
    expect(r.trailT.longDig).toBe(0);
  }, 600_000);

  it('a shaft dug straight down 20 (each cell of it stood in, its floor dug next): no waypoint in its air, the leg pillars back up its column', async () => {
    const { bw, x, z, top } = ground(320, 128, 40, 10);
    const walked = branchMine(bw.vox, { x, y: top + 1, z }, [1, 0], -20, 1, 6);
    let at = { ...walked.at(-1)! };
    for (const d of [[1, 0], [1, 0]] as const) {
      const s = flatStep(at, d);
      air(bw.vox, s.dig);
      at = s.feet;
      walked.push(at);
    }
    for (let i = 0; i < 20; i++) {
      at = { ...at, y: at.y - 1 };
      bw.vox.set(at.x, at.y, at.z, V.air);
      walked.push({ ...at });
    }
    for (let i = 0; i < 4; i++) {
      const s = flatStep(at, [0, 1]);
      air(bw.vox, s.dig);
      at = s.feet;
      walked.push(at);
    }
    const r = await both(bw, walked, { blocks: [{ name: 'cobblestone', count: 64 }] }, true);
    expect(r.trail.ok, r.trail.log.join('\n')).toBe(true);
    expect(r.trailT.longDig).toBe(0);
    expect(r.trail.placed).toBeGreaterThanOrEqual(15);
    expect(r.trail.dug).toBeLessThanOrEqual(8);
    expect(r.trail.ticks).toBeLessThan(r.plain.ticks);
  }, 600_000);
});
