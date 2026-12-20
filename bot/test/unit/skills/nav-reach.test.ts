// docs/dev/pathfinding.md "Reachability", decisions/0072-reachability.md: the "why unreachable" parts
// (nav/reach.ts: the relaxed options, the rules read off a path, the sealed pocket, the cause words), the frontier end
// for a goal in unloaded world (nav/astar.ts PathOptions.frontier), the planner never standing on a cell its own path
// dug, and the guide's section.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { R1_STATIONS } from '../../../../packs/truth/src/water-layout.ts';
import { findPath, type PathNode } from '../../../src/skills/nav/astar.ts';
import { breakTicksWith } from '../../../src/skills/nav/baritone/helper.ts';
import { VOX_BLOCKS } from '../../../src/skills/nav/bench/vox.ts';
import { benchWorld } from '../../../src/skills/nav/bench/worlds.ts';
import { DIG_WAY_MAX_BLOCKS } from '../../../src/skills/nav/digway.ts';
import { NavGrid } from '../../../src/skills/nav/grid.ts';
import { BIG_SEARCH, EXPLAIN_MAX_SEARCHES, FRONTIER_MAX_LEGS, OFF_PATH_LOOP } from '../../../src/skills/nav/navigator.ts';
import { EXPLAIN_WEIGHT, REACH_RULES, RELAXED_DIG_BLOCKS, RELAXED_THROWAWAY, RULE_WORDS, causeTag, causeWords, goalCells, goalNeedsPlace, goalSealed, relaxOptions, rulesOnPath, sealedPocket } from '../../../src/skills/nav/reach.ts';
import { fallPolicy } from '../../../src/skills/fall/policy.ts';
import { wireSize } from '../../../src/chat/style.ts';
import { GenWorld, flatGen } from './genworld.ts';

const POLICY = fallPolicy({ enabled: true, health: 20, healthKnown: true, absorption: 0, margin: 8, epf: 0, burning: false, hostileDistance: Infinity, bucket: false, clutchOn: false, waterWorks: true, clutchMax: 40 })!;
const INV = { slots: ['iron_pickaxe', 'iron_shovel'].map((name) => ({ name, count: 1 })), selected: 0 };

describe('Track R1: the relaxed options (nav/reach.ts relaxOptions)', () => {
  const owner = { allowBreak: true, digWay: { left: 9 }, protectedArea: { x: 0, y: 0, z: 0, r: 48 }, falls: POLICY, costs: { dig: 60 } };

  it('every "why" search digs, weighted, the dig price off; the owner budget is kept unless dig_budget is lifted', () => {
    const o = relaxOptions(owner, [], { dug: 3 });
    expect(o.allowBreak).toBe(true);
    expect(o.digWay).toEqual({ left: 9 });
    expect(o.costs?.dig).toBe(0);
    expect(o.relax?.weight).toBe(EXPLAIN_WEIGHT);
    expect(o.protectedArea).toEqual(owner.protectedArea);
    expect(o.allowPlace).toBeUndefined();
    // the dig way off and no allowBreak: no dig at all under the owner's rules
    expect(relaxOptions({}, [], { dug: 0 }).digWay).toEqual({ left: 0 });
  });

  it('each rule lifts its own part only', () => {
    expect(relaxOptions(owner, ['protected_area'], { dug: 0 }).protectedArea).toBeUndefined();
    expect(relaxOptions(owner, ['built'], { dug: 0 }).relax).toMatchObject({ built: true });
    expect(relaxOptions(owner, ['liquid'], { dug: 0 }).relax).toMatchObject({ liquid: true });
    expect(relaxOptions(owner, ['gravity'], { dug: 0 }).relax).toMatchObject({ gravity: true });
    expect(relaxOptions(owner, ['falls'], { hp: 20, dug: 0 }).falls?.hpBudget).toBe(19);
    expect(relaxOptions(owner, ['falls'], { hp: 9, dug: 0 }).falls?.hpBudget).toBe(Math.max(POLICY.hpBudget, 8));
    const d = relaxOptions(owner, ['dig_budget'], { dug: 0 });
    expect(d.digWay).toEqual({ left: RELAXED_DIG_BLOCKS });
    expect(d.relax).toMatchObject({ slow: true });
    const p = relaxOptions(owner, ['place'], { dug: 0 });
    expect(p.allowPlace).toBe(true);
    expect(p.throwaway).toBe(RELAXED_THROWAWAY);
    const all = relaxOptions(owner, REACH_RULES, { dug: 0 });
    expect(all.relax).toMatchObject({ built: true, liquid: true, gravity: true, slow: true });
  });
});

describe('Track R1: the rules read off a path (rulesOnPath)', () => {
  const node = (x: number, y: number, z: number, feet: number, extra: Partial<PathNode> = {}): PathNode => ({ x, y, z, feet, move: 'walk', cost: 1, ...extra });

  it('a dug built block, a fall over the budget, a placed block, more digs than the budget', () => {
    const g = flatGen();
    g.put(1, -60, 0, 'stone_bricks');
    g.put(2, -60, 0, 'stone');
    const grid = new NavGrid(g);
    const owner = { breakTicks: (c: Parameters<typeof breakTicksWith>[0]) => breakTicksWith(c, INV), digWay: { left: 1 }, falls: POLICY };
    expect(rulesOnPath(grid, [node(0, -60, 0, -60), node(1, -60, 0, -60, { act: { dig: [{ x: 1, y: -60, z: 0 }] } })], owner)).toEqual(['built']);
    expect(rulesOnPath(grid, [node(0, -60, 0, -60), node(2, -60, 0, -60, { act: { dig: [{ x: 2, y: -60, z: 0 }] } })], owner)).toEqual([]);
    expect(rulesOnPath(grid, [node(0, -60, 0, -60), node(1, -60, 0, -60, { act: { dig: [{ x: 1, y: -60, z: 0 }, { x: 2, y: -60, z: 0 }] } })], owner)).toEqual(['built', 'dig_budget']);
    // a 20-block fall onto grass (17 HP) over the 12 HP budget
    expect(rulesOnPath(grid, [node(0, -40, 0, -40), node(0, -60, 0, -60, { move: 'drop' })], owner)).toEqual(['falls']);
    expect(rulesOnPath(grid, [node(0, -60, 0, -60), node(0, -59, 0, -59, { move: 'pillar', act: { place: { p: { x: 0, y: -60, z: 0 }, face: 'up' } } })], owner)).toEqual(['place']);
  });

  it('a dug cell with water beside it, under gravel, inside the protected area', () => {
    const g = flatGen();
    g.put(1, -60, 0, 'stone');
    g.put(1, -60, 1, 'water');
    g.put(3, -60, 0, 'stone');
    g.put(3, -59, 0, 'gravel');
    const grid = new NavGrid(g);
    const dig = (x: number) => [node(0, -60, 0, -60), node(x, -60, 0, -60, { act: { dig: [{ x, y: -60, z: 0 }] } })];
    expect(rulesOnPath(grid, dig(1), {})).toEqual(['liquid']);
    expect(rulesOnPath(grid, dig(3), {})).toEqual(['gravity']);
    expect(rulesOnPath(new NavGrid(flatGen()), [node(0, -60, 0, -60), node(0, -61, 0, -61, { act: { dig: [{ x: 0, y: -61, z: 0 }] } })], { protectedArea: { x: 0.5, y: -60, z: 0.5, r: 8 } })).toEqual(['protected_area']);
  });
});

describe('Track R1: the sealed pocket (sealedPocket) and the cause words', () => {
  it('a room in bedrock is sealed; with one cell of stone in its shell, or the start inside, it is not', () => {
    const g = flatGen();
    g.fill({ x: 8, y: -61, z: 8 }, { x: 12, y: -57, z: 12 }, 'bedrock');
    g.fill({ x: 9, y: -60, z: 9 }, { x: 11, y: -59, z: 11 }, 'air');
    const goal = { x: 10, y: -60, z: 10 };
    expect(sealedPocket(new NavGrid(g), goal, { x: 0, y: -60, z: 0 })).toBe(true);
    expect(sealedPocket(new NavGrid(g), goal, { x: 9, y: -60, z: 9 })).toBe(false);
    g.put(12, -60, 10, 'stone');
    expect(sealedPocket(new NavGrid(g), goal, { x: 0, y: -60, z: 0 })).toBe(false);
  });

  it('goalSealed: a goal no goto digs into, under the break rules; any opening, the start inside or unloaded world: not sealed', () => {
    const room = (): GenWorld => {
      const g = flatGen();
      g.fill({ x: 8, y: -61, z: 8 }, { x: 12, y: -57, z: 12 }, 'bedrock');
      g.fill({ x: 9, y: -60, z: 9 }, { x: 11, y: -59, z: 11 }, 'air');
      return g;
    };
    const far = { x: 0, y: -60, z: 0 };
    const block = { type: 'block' as const, p: { x: 10, y: -60, z: 10 } };
    expect(goalSealed(new NavGrid(room()), block, far, {})).toBe(18);
    expect(goalSealed(new NavGrid(room()), block, { x: 9, y: -60, z: 9 }, {})).toBeUndefined();
    // the miner's goal: every member's cells (one member outside the room: not sealed)
    const three = (x: number, z: number) => ({ type: 'threeBlocks' as const, p: { x, y: -59, z } });
    expect(goalSealed(new NavGrid(room()), { type: 'any', goals: [three(10, 10), three(9, 11)] }, far, {})).toBe(18);
    expect(goalSealed(new NavGrid(room()), { type: 'any', goals: [three(10, 10), three(20, 20)] }, far, {})).toBeUndefined();
    // a stone block in the shell is dug; a door is opened
    for (const name of ['stone', 'wooden_door']) {
      const g = room();
      g.put(12, -60, 10, name);
      expect(goalSealed(new NavGrid(g), block, far, {}), name).toBeUndefined();
    }
    // lava walls it in
    const lava = room();
    lava.fill({ x: 12, y: -60, z: 9 }, { x: 12, y: -59, z: 11 }, 'lava');
    expect(goalSealed(new NavGrid(lava), block, far, {})).toBe(18);
    // a shell of stone the rules never dig: inside the base (protectedArea), not sealed without it
    const stone = flatGen();
    stone.fill({ x: 8, y: -61, z: 8 }, { x: 12, y: -57, z: 12 }, 'stone');
    stone.fill({ x: 9, y: -60, z: 9 }, { x: 11, y: -59, z: 11 }, 'air');
    expect(goalSealed(new NavGrid(stone), block, far, { protectedArea: { x: 10.5, y: -59, z: 10.5, r: 5 } })).toBe(18);
    expect(goalSealed(new NavGrid(stone), block, far, {})).toBeUndefined();
    // no goal cell can hold the feet (each one beside lava): sealed with none inside
    const hot = flatGen();
    hot.fill({ x: 8, y: -62, z: 8 }, { x: 12, y: -56, z: 12 }, 'lava');
    hot.fill({ x: 9, y: -61, z: 9 }, { x: 11, y: -57, z: 11 }, 'stone');
    expect(goalSealed(new NavGrid(hot), { type: 'twoBlocks', p: { x: 10, y: -59, z: 9 } }, far, {})).toBe(0);
    // open ground is never sealed (the flood runs into the box edge: unloaded)
    expect(goalSealed(new NavGrid(flatGen()), { type: 'block', p: far }, { x: 20, y: -60, z: 20 }, {})).toBeUndefined();
  });

  it('goalCells: the feet cells of each goal kind; none for a goal with no small set of cells', () => {
    expect(goalCells({ type: 'threeBlocks', p: { x: 1.5, y: 5, z: 2 } })).toEqual([
      { x: 1, y: 5, z: 2 },
      { x: 1, y: 4, z: 2 },
      { x: 1, y: 3, z: 2 },
    ]);
    // a getToBlock: the 8 columns round it and its own, 2 under to 1 over (on top, the cells beside, 2 below)
    expect(goalCells({ type: 'getToBlock', p: { x: 0, y: 0, z: 0 } })).toHaveLength(9 * 4);
    expect(goalCells({ type: 'getToBlock', p: { x: 0, y: 0, z: 0 }, low: 3 })).toHaveLength(9 * 5);
    expect(goalCells({ type: 'near', p: { x: 0, y: 0, z: 0 }, r: 5 })).toBeUndefined();
    expect(goalCells({ type: 'xz', x: 0, z: 0 })).toBeUndefined();
    expect(goalCells({ type: 'any', goals: [{ type: 'block', p: { x: 0, y: 0, z: 0 } }, { type: 'surface' }] })).toBeUndefined();
  });

  it('open ground is never sealed (the flood runs into the box edge: unloaded)', () => {
    expect(sealedPocket(new NavGrid(flatGen()), { x: 0, y: -60, z: 0 }, { x: 20, y: -60, z: 20 })).toBe(false);
  });

  it('tags and words for each class; the longest reply stays far under the 480-byte wire limit', () => {
    expect(causeTag({ cls: 'world', rules: [] })).toBe('world');
    expect(causeTag({ cls: 'rule', rules: ['protected_area', 'built'] })).toBe('rule:protected_area+built');
    expect(causeTag({ cls: 'unloaded', rules: [] })).toBe('unloaded');
    expect(causeTag({ cls: 'budget', rules: [] })).toBe('budget');
    // (Track RF55: a player's line says the rule's words, never its name)
    for (const r of REACH_RULES) expect(causeWords({ cls: 'rule', rules: [r] })).toBe(RULE_WORDS[r]);
    const longest = `goto: unreachable (${causeWords({ cls: 'rule', rules: [...REACH_RULES] })})`;
    expect(wireSize(longest)).toBeLessThan(480);
  });
});

describe('Track R1: the frontier end (PathOptions.frontier)', () => {
  // the box ends at x 31; a bedrock wall at x 30..31 the whole height; the goal 30 blocks past the box (unloaded)
  function walled(): GenWorld {
    const g = flatGen({ x: -32, y: -64, z: -32 }, { x: 64, y: 24, z: 64 });
    g.fill({ x: 30, y: -61, z: -32 }, { x: 31, y: -41, z: 31 }, 'bedrock');
    return g;
  }
  const goal = { type: 'block' as const, p: { x: 60, y: -60, z: 0 } };

  it('without it: no progress (the start is the loaded node closest to the goal)', () => {
    const r = findPath(new NavGrid(walled()), { x: 28, y: -60, z: 0 }, goal, { maxNodes: 200_000, maxMs: 10_000 });
    expect(r.status).toBe('partial');
    expect(r.reason).toBe('no_progress');
  });

  it('with it: a partial path to the most promising edge of the loaded world', () => {
    const r = findPath(new NavGrid(walled()), { x: 28, y: -60, z: 0 }, goal, { maxNodes: 200_000, maxMs: 10_000, frontier: true });
    expect(r.status).toBe('partial');
    expect(r.frontier).toBe(true);
    expect(r.reason).toBeUndefined();
    const end = r.path.at(-1)!;
    expect(Math.abs(end.z)).toBeGreaterThanOrEqual(30); // the box's z edge next to the wall: the shortest way round
    expect(end.x).toBeGreaterThan(20);
  });

  it('never for a goal in the loaded world', () => {
    const r = findPath(new NavGrid(walled()), { x: 28, y: -60, z: 0 }, { type: 'block', p: { x: -20, y: -50, z: 0 } }, { maxNodes: 200_000, maxMs: 10_000, frontier: true });
    expect(r.frontier).toBeUndefined();
  });
});

describe('Track R1: a path never stands on a cell it dug (nav/astar.ts dugOnTheWay)', () => {
  it('the bench pits world 3 (the 1-wide stair up a tower): no node stands on an earlier dig', () => {
    const bw = benchWorld('pits', 3);
    const pair = bw.pairs[10]!;
    const m = 40;
    const x0 = Math.max(0, Math.min(pair.start.x, pair.goal.x) - m);
    const z0 = Math.max(0, Math.min(pair.start.z, pair.goal.z) - m);
    const x1 = Math.min(bw.vox.sx - 1, Math.max(pair.start.x, pair.goal.x) + m);
    const z1 = Math.min(bw.vox.sz - 1, Math.max(pair.start.z, pair.goal.z) + m);
    const g = new GenWorld({ x: x0, y: -64, z: z0 }, { x: x1 - x0 + 1, y: 128, z: z1 - z0 + 1 });
    for (let y = -64; y < 64; y++)
      for (let z = z0; z <= z1; z++)
        for (let x = x0; x <= x1; x++) {
          const id = bw.vox.get(x, y, z);
          if (id > 0) g.put(x, y, z, VOX_BLOCKS[id]![0], VOX_BLOCKS[id]![1]);
        }
    const r = findPath(new NavGrid(g), pair.start, { type: 'block', p: pair.goal }, {
      maxNodes: 400_000,
      maxMs: 30_000,
      breakTicks: (c) => breakTicksWith(c, INV),
      costs: { dig: 60 },
      allowBreak: true,
      digWay: { left: DIG_WAY_MAX_BLOCKS },
    });
    const dug = new Set<string>();
    for (const n of r.path) {
      const floor = `${n.x},${Math.floor(n.feet + 1e-6) - (n.feet - Math.floor(n.feet + 1e-6) > 0.25 ? 0 : 1)},${n.z}`;
      expect(dug.has(floor), `node ${n.x},${n.y},${n.z} (${n.move}) stands on a cell dug before it`).toBe(false);
      for (const d of n.act?.dig ?? []) dug.add(`${d.x},${d.y},${d.z}`);
    }
  }, 60_000);
});

describe('a goal only a placed block reaches (goalNeedsPlace, decision 0072 addendum)', () => {
  // the flat world's grass at -61 (feet -60); the tree at 10 10, its top leaf at -55, the goal on it
  const tree = (): GenWorld => {
    const g = flatGen();
    g.fill({ x: 10, y: -60, z: 10 }, { x: 10, y: -57, z: 10 }, 'oak_log', { pillar_axis: 'y' });
    const leaf = (x: number, y: number, z: number): void => g.put(x, y, z, 'oak_leaves', { persistent_bit: 1, update_bit: 0 });
    for (const [y, r] of [[-58, 2], [-57, 2], [-56, 1]] as const)
      for (let dx = -r; dx <= r; dx++)
        for (let dz = -r; dz <= r; dz++) if (!(r === 2 && Math.abs(dx) === 2 && Math.abs(dz) === 2) && !(dx === 0 && dz === 0 && y <= -57)) leaf(10 + dx, y, 10 + dz);
    for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] as const) leaf(10 + dx, -55, 10 + dz);
    return g;
  };
  const top = { type: 'block' as const, p: { x: 10, y: -54, z: 10 } };
  const far = { x: 0, y: -60, z: 0 };

  it('a treetop: only a pillar gets onto it, from anywhere on the ground', () => {
    const n = goalNeedsPlace(new NavGrid(tree()), top, far);
    expect(n).toBeGreaterThan(10); // the leaves' tops and the trunk's top cells
    expect(goalNeedsPlace(new NavGrid(tree()), top, { x: 7, y: -60, z: 10 })).toBe(n); // under the leaves too
    // from inside the leaves the goal is reached: no proof
    expect(goalNeedsPlace(new NavGrid(tree()), top, { x: 10, y: -55, z: 9 })).toBeUndefined();
  });

  it('a post 2 high: one placed block; a block 5 wide is dug into (a stair), a post 1 high jumped onto', () => {
    const post = flatGen();
    post.fill({ x: 10, y: -60, z: 10 }, { x: 10, y: -59, z: 10 }, 'stone');
    expect(goalNeedsPlace(new NavGrid(post), { type: 'block', p: { x: 10, y: -58, z: 10 } }, far)).toBe(1);
    const block = flatGen();
    block.fill({ x: 8, y: -60, z: 8 }, { x: 12, y: -59, z: 12 }, 'stone');
    expect(goalNeedsPlace(new NavGrid(block), { type: 'block', p: { x: 10, y: -58, z: 10 } }, far)).toBeUndefined();
    const low = flatGen();
    low.put(10, -60, 10, 'stone');
    expect(goalNeedsPlace(new NavGrid(low), { type: 'block', p: { x: 10, y: -59, z: 10 } }, far)).toBeUndefined();
    // a cell in the air over nothing: no node at all (0)
    expect(goalNeedsPlace(new NavGrid(flatGen()), { type: 'block', p: { x: 10, y: -55, z: 10 } }, far)).toBe(0);
  });

  it('a ladder, water or a slime block near the goal, or unloaded world in reach: it cannot tell', () => {
    for (const [name, states] of [['ladder', { facing_direction: 2 }], ['water', { liquid_depth: 0 }], ['slime', {}]] as const) {
      const g = flatGen();
      g.fill({ x: 10, y: -60, z: 10 }, { x: 10, y: -59, z: 10 }, 'stone');
      g.put(11, -60, 10, name, states);
      expect(goalNeedsPlace(new NavGrid(g), { type: 'block', p: { x: 10, y: -58, z: 10 } }, far), name).toBeUndefined();
    }
    const edge = flatGen();
    edge.fill({ x: 62, y: -60, z: 10 }, { x: 62, y: -59, z: 10 }, 'stone'); // the world's last column but one
    expect(goalNeedsPlace(new NavGrid(edge), { type: 'block', p: { x: 62, y: -58, z: 10 } }, far)).toBeUndefined();
  });
});

describe('Track R1: the guide (docs/dev/pathfinding.md "Reachability")', () => {
  const doc = readFileSync(new URL('../../../../docs/dev/pathfinding.md', import.meta.url), 'utf8');
  const at = doc.indexOf('\n## Reachability\n');
  const s = doc.slice(at, doc.indexOf('\n## ', at + 4));

  it('has the section, links the decision, names every rule, station and constant with its value', () => {
    expect(at).toBeGreaterThan(0);
    expect(s).toContain('decisions/0072-reachability.md');
    expect(() => readFileSync(new URL('../../../../docs/decisions/0072-reachability.md', import.meta.url), 'utf8')).not.toThrow();
    for (const r of REACH_RULES) expect(s, r).toContain(`\`${r}\``);
    for (const st of R1_STATIONS) expect(s, st).toContain(`\`${st}\``);
    for (const [k, v] of [['BIG_SEARCH', BIG_SEARCH], ['EXPLAIN_MAX_SEARCHES', EXPLAIN_MAX_SEARCHES], ['EXPLAIN_WEIGHT', EXPLAIN_WEIGHT], ['FRONTIER_MAX_LEGS', FRONTIER_MAX_LEGS], ['OFF_PATH_LOOP', OFF_PATH_LOOP]] as const)
      expect(s, `${k} ${v}`).toMatch(new RegExp(`\`${k}\`\\s+${v}\\b`));
  });
});
