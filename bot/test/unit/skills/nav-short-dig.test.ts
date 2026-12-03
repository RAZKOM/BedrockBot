// docs/dev/pathfinding.md "A short walk that digs"; decisions/0072-reachability.md "Addendum: a short walk that
// digs": a goto that digs anyway towards a goal a few blocks off. The Realm's mine (2026-12-01): walks to ore 3 to 12
// blocks away planned 2 to 10 s each (`the plan was cut by its budget with no progress (378515 expanded)`, then 4 x
// the budget, then the long dig search), at the owner's dig price of 500. The scenes rebuild that: rolling ground 320
// wide loaded 10 chunks round the body (as a Realm's view), the owner's live settings (allowBreak, allowPlace with
// cobblestone, digPenalty 500), the planner worker at the live budgets, and the miner's goal (an `any` of Baritone's
// `threeBlocks` round each ore). Before the short steps the plain search was cut at its budget with no progress in
// stone3, hole and deep (139 000 nodes, then 247 000 to 450 000 more: 386 000 to 587 000 a walk); with them each walk
// plans in 850 to 5 700 nodes.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { CLIMB_RISE_BLOCKS } from '../../../src/skills/mine/tunnel.ts';
import { SHORT_DIG_GOAL, SHORT_DIG_SCALE, SHORT_DIG_WEIGHT } from '../../../src/skills/nav/digway.ts';
import { surfaceFeet, type BenchWorld } from '../../../src/skills/nav/bench/worlds.ts';
import { MIN_Y, V, Vox } from '../../../src/skills/nav/bench/vox.ts';
import type { NavGoal } from '../../../src/skills/nav/goals.ts';
import { goalDistance } from '../../../src/skills/nav/navigator.ts';
import { PLACE_MAX_NODES, PLACE_MAX_READS } from '../../../src/skills/nav/reach.ts';
import type { Vec3 } from '../../../src/world/types.ts';
import { runPair, type PairRun, type SimOptions } from './reach-sim.ts';

/** The most nodes a short walk that digs expands over all its plans (measured 851 to 5 627; before: 1 082 to 587 493). */
const SHORT_NODES = 8000;

interface Scene {
  bw: BenchWorld;
  start: Vec3;
  goal: NavGoal;
}

/** Rolling ground size x size (the grass about y `base`), deepslate, stone, 3 dirt; a start column flat round it. */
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

const three = (p: Vec3): NavGoal => ({ type: 'threeBlocks', p });

function scene(tag: 'walk' | 'stone3' | 'hole' | 'deep' | 'pocket'): Scene {
  const { bw, x, z, top } = ground(320, 128, 4, 10);
  const v = bw.vox;
  switch (tag) {
    case 'walk':
      // a cell on the ground 8 off: walked, nothing dug, as before
      return { bw, start: { x, y: top + 1, z }, goal: { type: 'block', p: { x: x + 6, y: surfaceFeet(v, x + 6, z + 5)!, z: z + 5 } } };
    case 'stone3':
      // on the ground, the nearest stone under the dirt beside the body (`!mine stone`: "nearest stone ..., 3 blocks")
      return { bw, start: { x, y: top + 1, z }, goal: { type: 'any', goals: [three({ x: x + 1, y: top - 3, z }), three({ x: x + 5, y: top - 4, z: z + 2 })] } };
    case 'hole':
      // the body in the hole it dug for the last ore (grass, dirt, ore), the next ore 4 off and 1 under its floor, two farther
      for (let y = top - 2; y <= top; y++) v.set(x, y, z, V.air);
      return { bw, start: { x, y: top - 2, z }, goal: { type: 'any', goals: [three({ x: x - 4, y: top - 3, z: z - 1 }), three({ x: x + 9, y: top - 8, z: z + 6 }), three({ x: x - 12, y: top - 5, z: z + 9 })] } };
    case 'deep':
      // the same hole, the ore 6 off and 4 under its floor
      for (let y = top - 2; y <= top; y++) v.set(x, y, z, V.air);
      return { bw, start: { x, y: top - 2, z }, goal: { type: 'any', goals: [three({ x: x - 6, y: top - 6, z: z + 1 })] } };
    case 'pocket': {
      // a closed pocket 20 under the ground, the ore 7 off in the rock
      const y0 = top - 20;
      v.fill({ x: x - 1, y: y0, z: z - 1 }, { x: x + 1, y: y0 + 1, z: z + 1 }, V.air);
      return { bw, start: { x, y: y0, z }, goal: { type: 'any', goals: [three({ x: x + 7, y: y0 + 1, z: z + 2 })] } };
    }
  }
}

/** The owner's live settings (docs/dev/pathfinding.md "The live settings"), the live budgets. */
const LIVE: SimOptions = { allowBreak: true, allowPlace: true, digPenalty: 500, blocks: [{ name: 'cobblestone', count: 64 }], speed: 1, timeoutTicks: 2400, logLines: 200, gotoOpts: { explain: false } };

const run = (s: Scene, o: SimOptions = {}): Promise<PairRun> => runPair(s.bw, { start: s.start, goal: s.start, tag: 'short' }, new Map(), { ...LIVE, goal: s.goal, ...o });
const expanded = (r: PairRun): number => (r.planList ?? []).reduce((n, p) => n + p.expanded, 0);

describe('a short walk that digs: the walk within the near bound, then the short dig search (decision 0072 addendum)', () => {
  it('a walk on open ground is planned as before: one plan, found, nothing dug', async () => {
    const r = await run(scene('walk'));
    expect(r.ok, r.log.join('\n')).toBe(true);
    expect(r.dug).toBe(0);
    expect(r.planList?.map((p) => p.status)).toEqual(['found']);
    expect(r.log.some((l) => l.includes('short dig search'))).toBe(false);
  });

  for (const tag of ['stone3', 'hole', 'deep', 'pocket'] as const) {
    it(`${tag}: the ore is reached within ${SHORT_NODES} nodes, the plain search never cut by its budget`, async () => {
      const r = await run(scene(tag));
      expect(r.ok, r.log.join('\n')).toBe(true);
      expect(expanded(r), r.log.join('\n')).toBeLessThan(SHORT_NODES);
      expect(r.planList?.some((p) => p.limited)).toBe(false);
      expect(r.log.some((l) => l.includes('cut by its budget'))).toBe(false);
      expect(r.log.some((l) => l.includes('goto: the short dig search found a way'))).toBe(true);
      expect(r.dug).toBeLessThanOrEqual(14);
    });
  }

  it('at the dig way price of 60 or less the plain search plans as before (no short step)', async () => {
    const r = await run(scene('hole'), { digPenalty: 60 });
    expect(r.ok, r.log.join('\n')).toBe(true);
    expect(r.log.some((l) => l.includes('short dig search'))).toBe(false);
  });

  it("a cell no goto may dig (a build's placed cell) on the cheap dug line is never dug by the short steps", async () => {
    // the cells the short dig search dug with nothing kept, then the same walk with those cells kept
    const dugCells = (r: PairRun): Vec3[] =>
      r.log.flatMap((l) => {
        const m = /\[sim\] dig (-?\d+),(-?\d+),(-?\d+)/.exec(l);
        return m ? [{ x: Number(m[1]), y: Number(m[2]), z: Number(m[3]) }] : [];
      });
    const free = await run(scene('hole'));
    const line = dugCells(free);
    expect(line.length, free.log.join('\n')).toBeGreaterThan(0);
    const s = scene('hole');
    const r = await run(s, { kept: line });
    const k = (c: Vec3): string => `${c.x},${c.y},${c.z}`;
    const kept = new Set(line.map(k));
    expect(dugCells(r).filter((c) => kept.has(k(c))), r.log.join('\n')).toEqual([]);
    for (const c of line) expect(s.bw.vox.get(c.x, c.y, c.z)).not.toBe(V.air);
    expect(r.log.some((l) => l.includes('short dig search'))).toBe(true);
  });

  it('a goal with no way at all ends as before: the same result, the same reason', async () => {
    // the body shut in a cell of bedrock under the ground, the ore 5 off in the stone
    const mk = (): Scene => {
      const { bw, x, z, top } = ground(320, 128, 4, 10);
      const y0 = top - 12;
      bw.vox.fill({ x: x - 1, y: y0 - 1, z: z - 1 }, { x: x + 1, y: y0 + 2, z: z + 1 }, V.bedrock);
      bw.vox.fill({ x, y: y0, z }, { x, y: y0 + 1, z }, V.air);
      return { bw, start: { x, y: y0, z }, goal: { type: 'any', goals: [three({ x: x + 5, y: y0, z: z + 1 })] } };
    };
    const after = await run(mk());
    const before = await run(mk(), { noShortDig: true });
    expect(before.ok).toBe(false);
    expect({ ok: after.ok, reason: after.reason, why: after.why, cause: after.cause, dug: after.dug }).toEqual({ ok: false, reason: before.reason, why: before.why, cause: before.cause, dug: before.dug });
    expect(after.log.some((l) => l.includes('the short dig search found no whole way'))).toBe(true);
  });

  // decisions/0072-reachability.md "Addendum: a goal with no way at all": the ore in a shell no goto digs (bedrock, or
  // lava two blocks round its column: the stone between is beside lava), the body in its hole 6 blocks off. Before, the
  // ladder ran to its end: 2 046 154 nodes (bedrock) and 1 992 096 (lava) at 500, 1 681 340 and 1 241 925 at 60, the
  // same result and words (`no progress possible (no partial end 5+ blocks from the start; 91565 expanded, search limit hit)`)
  const sealed = (wall: 'bedrock' | 'lava', far = false): Scene & { p: Vec3 } => {
    const { bw, x, z, top } = ground(320, 128, 4, 10);
    const v = bw.vox;
    for (let y = top - 2; y <= top; y++) v.set(x, y, z, V.air);
    const p = { x: x + (far ? 30 : 5), y: top - 4, z: z + 2 };
    if (wall === 'bedrock') {
      v.fill({ x: p.x - 1, y: p.y - 3, z: p.z - 1 }, { x: p.x + 1, y: p.y + 1, z: p.z + 1 }, V.bedrock);
      v.fill({ x: p.x, y: p.y - 2, z: p.z }, { x: p.x, y: p.y, z: p.z }, V.stone);
    } else {
      v.fill({ x: p.x - 2, y: p.y - 4, z: p.z - 2 }, { x: p.x + 2, y: p.y + 2, z: p.z + 2 }, V.lava);
      v.fill({ x: p.x - 1, y: p.y - 3, z: p.z - 1 }, { x: p.x + 1, y: p.y + 1, z: p.z + 1 }, V.stone);
    }
    return { bw, start: { x, y: top - 2, z }, goal: { type: 'any', goals: [three(p)] }, p };
  };
  const NO_PATH = /^no path \(exhaustive search, \d+ nodes expanded\)$/;
  const NO_PROGRESS = /^no progress possible \(no partial end 5\+ blocks from the start; \d+ expanded, search limit hit\)$/;

  for (const wall of ['bedrock', 'lava'] as const) {
    it(`an ore sealed off by ${wall}: unreachable at the walk within the near bound, in its words; at 60 after one plain search`, async () => {
      const r = await run(sealed(wall));
      expect({ ok: r.ok, reason: r.reason, sealed: r.sealed }, r.log.join('\n')).toEqual({ ok: false, reason: 'unreachable', sealed: 3 });
      expect(r.why).toMatch(NO_PATH);
      expect(expanded(r)).toBeLessThan(5000);
      expect(r.log.some((l) => l.includes('short dig search ('))).toBe(false);
      const at60 = await run(sealed(wall), { digPenalty: 60 });
      expect({ ok: at60.ok, reason: at60.reason, sealed: at60.sealed }, at60.log.join('\n')).toEqual({ ok: false, reason: 'unreachable', sealed: 3 });
      expect(at60.why).toMatch(NO_PROGRESS);
      expect(expanded(at60)).toBeLessThan(200_000);
    });
  }

  it('an ore sealed off 30 blocks away: the plain search once, then the answer', async () => {
    const r = await run(sealed('bedrock', true));
    expect({ ok: r.ok, reason: r.reason, sealed: r.sealed }, r.log.join('\n')).toEqual({ ok: false, reason: 'unreachable', sealed: 3 });
    expect(expanded(r)).toBeLessThan(200_000);
  });

  it('a `!goto` into a sealed cell ends as before: stopped short with the world cause and the same note', async () => {
    const s = sealed('bedrock');
    const p = s.p;
    const r = await run({ ...s, goal: { type: 'block', p: { x: p.x, y: p.y - 1, z: p.z } } }, { gotoOpts: { explain: true, beside: true } });
    expect({ ok: r.ok, reason: r.reason, cause: r.cause, sealed: r.sealed }, r.log.join('\n')).toEqual({ ok: false, reason: 'stopped short', cause: 'world', sealed: 3 });
    expect(r.note).toMatch(/^6\.2 blocks from the goal's cell -?\d+,-?\d+,-?\d+ \(stone\): no walk, swim or dig gets nearer$/);
    expect(expanded(r)).toBeLessThan(5000);
  });

  it('goalDistance: the nearest member of an `any`; none for a goal with no place', () => {
    const from = { x: 0, y: 0, z: 0 };
    expect(goalDistance({ type: 'any', goals: [three({ x: 10, y: 0, z: 0 }), { type: 'block', p: { x: 3.7, y: 4.2, z: 0 } }, { type: 'xz', x: 1, z: 1 }] }, from)).toBe(5);
    expect(goalDistance({ type: 'xz', x: 1, z: 1 }, from)).toBeUndefined();
    expect(goalDistance({ type: 'yLevel', y: 5 }, from)).toBeUndefined();
  });

  it('the guide names the constants with their values; the decision has its addendum', () => {
    const doc = readFileSync(new URL('../../../../docs/dev/pathfinding.md', import.meta.url), 'utf8');
    const adr = readFileSync(new URL('../../../../docs/decisions/0072-reachability.md', import.meta.url), 'utf8');
    const at = doc.indexOf('\n### A short walk that digs\n');
    expect(at).toBeGreaterThan(0);
    const part = doc.slice(at, doc.indexOf('\n## ', at));
    for (const [k, v] of [['SHORT_DIG_GOAL', SHORT_DIG_GOAL], ['SHORT_DIG_WEIGHT', SHORT_DIG_WEIGHT], ['SHORT_DIG_SCALE', SHORT_DIG_SCALE], ['CLIMB_RISE_BLOCKS', CLIMB_RISE_BLOCKS]] as const) expect(part).toContain(`${k} = ${v}`);
    expect(adr).toContain('\n## Addendum: a short walk that digs');
  });
});

// decisions/0072-reachability.md "Addendum: a goal only a placed block reaches". The Realm (2026-12-03): a `!goto` to a
// treetop 4.6 to 7 blocks off searched 69 s (the levels, the 4 x search, the long dig search, the "why" search's pillar
// in 44 nodes, then an open walk weighted that dug two logs and planned 8 s more) before it said the rest needs a
// placed block. The scenes: a clearing in the rolling ground, the owner's live settings without throwaway blocks
// (allowBreak, digPenalty 500, nothing to place), the `!goto` command's options (explain, beside).
describe('a goal only a placed block reaches: the answer at the first no-way plan (decision 0072 addendum)', () => {
  /** the ground flat at `top` from (x0, z0) to (x1, z1): grass, dirt, stone under it, air over it. */
  const clear = (v: Vox, x0: number, z0: number, x1: number, z1: number, top: number): void => {
    for (let x = x0; x <= x1; x++)
      for (let z = z0; z <= z1; z++) {
        for (let y = top - 30; y < top - 3; y++) if (v.get(x, y, z) === V.air) v.set(x, y, z, V.stone);
        for (let y = top - 3; y < top; y++) v.set(x, y, z, V.dirt);
        v.set(x, top, z, V.grass);
        for (let y = top + 1; y <= top + 40; y++) v.set(x, y, z, V.air);
      }
  };
  /** a tree (a trunk of 4 logs, leaves round its top) or a post of stone 2 high (one placed block over the ground) `off` blocks from the start; a block of stone 5 x 5 x 2 (a stair is dug into it). */
  const lifted = (kind: 'tree' | 'post' | 'block', off = 4): Scene & { p: Vec3 } => {
    const { bw, x, z, top } = ground(320, 128, 4, 10);
    const v = bw.vox;
    const tx = x + off;
    const tz = z + 1;
    clear(v, x - 8, z - 8, tx + 8, z + 9, top);
    let p: Vec3;
    if (kind === 'tree') {
      v.fill({ x: tx, y: top + 1, z: tz }, { x: tx, y: top + 4, z: tz }, V.log);
      for (const [y, r] of [[top + 3, 2], [top + 4, 2], [top + 5, 1]] as const)
        for (let dx = -r; dx <= r; dx++)
          for (let dz = -r; dz <= r; dz++) if (!(r === 2 && Math.abs(dx) === 2 && Math.abs(dz) === 2) && !(dx === 0 && dz === 0 && y <= top + 4)) v.set(tx + dx, y, tz + dz, V.leaves);
      for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] as const) v.set(tx + dx, top + 6, tz + dz, V.leaves);
      p = { x: tx, y: top + 7, z: tz };
    } else if (kind === 'post') {
      v.fill({ x: tx, y: top + 1, z: tz }, { x: tx, y: top + 2, z: tz }, V.stone);
      p = { x: tx, y: top + 3, z: tz };
    } else {
      v.fill({ x: tx - 2, y: top + 1, z: tz - 2 }, { x: tx + 2, y: top + 2, z: tz + 2 }, V.stone);
      p = { x: tx, y: top + 3, z: tz };
    }
    return { bw, start: { x, y: top + 1, z }, goal: { type: 'block', p }, p };
  };
  /** the `!goto` command with nothing to place. */
  const GOTO: SimOptions = { allowPlace: false, blocks: [], gotoOpts: { explain: true, beside: true } };
  const OPEN_WALK = 'planning on with them weighted';
  const line = (tag: string, before: PairRun, after: PairRun): string =>
    `${tag}: before ${expanded(before)} nodes, ${before.ticks} ticks, ${before.plans} plans, dug ${before.dug}, ${before.reason ?? 'ok'} (${before.note ?? ''}); after ${expanded(after)} nodes, ${after.ticks} ticks, ${after.plans} plans, dug ${after.dug}, ${after.placeOnly} cells, ${after.reason ?? 'ok'} (${after.note ?? ''})`;

  for (const kind of ['tree', 'post'] as const) {
    it(`a ${kind}: the same answer and words as before, without the ladder or an open walk`, async () => {
      const before = await run(lifted(kind), { ...GOTO, noPlaceEnd: true });
      const after = await run(lifted(kind), GOTO);
      const words = (r: PairRun): string => (r.note ?? '').replace(/[\d.]+ blocks?/g, 'D blocks');
      expect({ ok: after.ok, reason: after.reason, cause: after.cause, words: words(after) }, after.log.join('\n')).toEqual({ ok: before.ok, reason: before.reason, cause: before.cause, words: words(before) });
      expect(after.note ?? '', after.log.join('\n')).toContain('the rest needs a block placed');
      expect(after.placeOnly, after.log.join('\n')).toBeGreaterThan(0);
      expect(after.log.some((l) => l.includes(OPEN_WALK))).toBe(false);
      expect(after.dug).toBe(0);
      expect(expanded(after)).toBeLessThan(expanded(before) / 10);
      expect(after.ticks).toBeLessThan(before.ticks);
      console.log(line(kind, before, after)); // decision 0072's "Measured: a goal only a placed block reaches"
    });
  }

  it('a tree 24 blocks off: walked under it, then the answer from there (before: from where the first walk ended)', async () => {
    // before: the partial walks ended farther than the near end (NEAR_END) from the cell, and every search
    // after it found nothing nearer, so the answer was `unreachable`; the near walk now ends under the tree
    const before = await run(lifted('tree', 24), { ...GOTO, noPlaceEnd: true });
    const after = await run(lifted('tree', 24), GOTO);
    expect({ ok: before.ok, reason: before.reason, cause: before.cause }, before.log.join('\n')).toEqual({ ok: false, reason: 'unreachable', cause: 'rule:place' });
    expect({ ok: after.ok, reason: after.reason, cause: after.cause }, after.log.join('\n')).toEqual({ ok: false, reason: 'stopped short', cause: 'rule:place' });
    expect(after.note).toMatch(/^[\d.]+ blocks from the goal's cell \S+ \(air\): the rest needs a block placed, and a goto places none$/);
    expect(after.placeOnly, after.log.join('\n')).toBeGreaterThan(0);
    expect(after.log.some((l) => l.includes(OPEN_WALK))).toBe(false);
    expect(after.dug).toBe(0);
    expect(expanded(after)).toBeLessThan(expanded(before) / 10);
    expect(after.ticks).toBeLessThan(before.ticks);
    console.log(line('tree 24 off', before, after));
  });

  it('the guide names the flood and its bounds; the decision has its addendum', () => {
    const doc = readFileSync(new URL('../../../../docs/dev/pathfinding.md', import.meta.url), 'utf8');
    const adr = readFileSync(new URL('../../../../docs/decisions/0072-reachability.md', import.meta.url), 'utf8');
    for (const [k, v] of [['PLACE_MAX_NODES', PLACE_MAX_NODES], ['PLACE_MAX_READS', PLACE_MAX_READS]] as const) expect(doc).toContain(`\`${k} = ${v}\``);
    expect(doc).toContain('`goalNeedsPlace`');
    expect(adr).toContain('\n## Addendum: a goal only a placed block reaches');
    expect(adr).toContain('\n## Measured: a goal only a placed block reaches');
  });

  it('a block a stair is dug into: no proof, walked onto as before', async () => {
    const r = await run(lifted('block'), GOTO);
    expect(r.ok, r.log.join('\n')).toBe(true);
    expect(r.note).toBeUndefined();
    expect(r.placeOnly).toBeUndefined();
  });
});
