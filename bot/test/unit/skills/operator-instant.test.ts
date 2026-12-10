// Track B33 (decision 0157 addendum "Instant builds", skills/operator/instant.ts): a build's final grid as a short list
// of /fill, /setblock and /clone. Every plan is checked by simulating it on the grid: the result is the build exactly,
// the cells the build leaves untouched; and the order rules (what hangs after its holder, what falls after its support,
// liquids last), the game's limit of 32 768 cells a command, the copies, the counts against one command a cell.
import { describe, expect, it } from 'vitest';
import { loadPresets } from '../../../src/skills/build/design/presets.ts';
import { placeAnswer } from '../../../src/skills/build/design/answer.ts';
import { blockSchema } from '../../../src/skills/build/formats/java.ts';
import type { BuildBlock, Cell } from '../../../src/skills/build/types.ts';
import {
  AIR,
  commandOf,
  commandStates,
  FILL_MAX,
  gridOf,
  instantTargets,
  keepsContents,
  kindOf,
  naivePlan,
  opBox,
  opsFit,
  phaseOf,
  PHASE,
  planInstant,
  planInstantAsync,
  planWith,
  simulate,
  STRATEGIES,
  wrongAfter,
  wrongCells,
  type CheckCell,
  type Grid,
  type GridInput,
  type NowCell,
  type Op,
  type Target,
} from '../../../src/skills/operator/instant.ts';

const PRESETS = loadPresets().presets;
const schema = blockSchema()!;
const k3 = (p: Cell): string => `${p.x},${p.y},${p.z}`;

/** A flat world: grass at y -1, air over it; cells set over it. */
function flatNow(set = new Map<string, string>()): (p: Cell) => NowCell | undefined {
  return (p) => {
    const name = set.get(k3(p)) ?? (p.y >= 0 ? 'air' : p.y === -1 ? 'grass_block' : 'dirt');
    const air = name === 'air';
    return { block: { name, boxes: air ? [] : [[0, 0, 0, 1, 1, 1]] }, free: air, liquid: name === 'water', built: /planks|chest|bricks/.test(name) };
  };
}

function gridFor(blocks: BuildBlock[], digs: Cell[] = [], set?: Map<string, string>): Grid {
  const t = instantTargets({ blocks, digs }, flatNow(set), schema);
  const g = gridOf(t.input);
  if ('error' in g) throw new Error(g.error);
  return g;
}

const box = (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, name: string, states?: Record<string, unknown>): BuildBlock[] => {
  const out: BuildBlock[] = [];
  for (let y = y1; y <= y2; y++) for (let z = z1; z <= z2; z++) for (let x = x1; x <= x2; x++) out.push({ pos: { x, y, z }, name, ...(states ? { states } : {}) });
  return out;
};
/** Later blocks over earlier ones in the same cell. */
const over = (...parts: BuildBlock[][]): BuildBlock[] => [...new Map(parts.flat().map((b) => [k3(b.pos), b])).values()];

const texts = (g: Grid, ops: readonly Op[]): string[] => ops.map((o) => commandOf(g, o));

describe('the commands', () => {
  it('one cell is a /setblock, a box a /fill; states as the game reads them; a clone replaces', () => {
    const g = gridFor(box(0, 0, 0, 2, 0, 0, 'oak_stairs', { weirdo_direction: 1, upside_down_bit: 1 }));
    const k = g.kinds.findIndex((x) => x.name === 'oak_stairs');
    expect(commandOf(g, { op: 'fill', box: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } }, kind: k, phase: 0 })).toBe('/setblock 0 0 0 oak_stairs ["upside_down_bit"=true,"weirdo_direction"=1]');
    expect(commandOf(g, { op: 'fill', box: { min: { x: 0, y: 0, z: 0 }, max: { x: 2, y: 0, z: 0 } }, kind: k, phase: 0 })).toBe('/fill 0 0 0 2 0 0 oak_stairs ["upside_down_bit"=true,"weirdo_direction"=1]');
    expect(commandOf(g, { op: 'clone', src: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } }, to: { x: 2, y: 0, z: 0 }, phase: 0 })).toBe('/clone 0 0 0 0 0 0 2 0 0 replace normal');
  });

  it("the states a command gives are the palette's: bits as booleans, values it lists, any other left out", () => {
    expect(commandStates('oak_stairs', { weirdo_direction: '2', upside_down_bit: 0, colour: 'red' }, schema)).toEqual({ weirdo_direction: 2, upside_down_bit: false });
    expect(commandStates('oak_log', { pillar_axis: 'x' }, schema)).toEqual({ pillar_axis: 'x' });
    expect(commandStates('oak_log', { pillar_axis: 'w' }, schema)).toEqual({});
    expect(kindOf('minecraft:Stone').key).toBe('stone');
  });

  it('the phases: plain, what falls, what hangs, liquids', () => {
    expect(phaseOf('cobblestone')).toBe(PHASE.plain);
    expect(phaseOf('sand')).toBe(PHASE.falls);
    expect(phaseOf('red_concrete_powder')).toBe(PHASE.falls);
    expect(phaseOf('torch')).toBe(PHASE.hangs);
    expect(phaseOf('wooden_door')).toBe(PHASE.hangs);
    expect(phaseOf('white_carpet')).toBe(PHASE.hangs);
    expect(phaseOf('water')).toBe(PHASE.liquid);
    expect(keepsContents('chest') && keepsContents('oak_standing_sign') && !keepsContents('oak_planks')).toBe(true);
  });
});

describe('the plan: exact by simulation, few commands', () => {
  it('a solid box is one /fill', () => {
    const g = gridFor(box(0, 0, 0, 4, 3, 4, 'oak_planks'));
    const r = planInstant(g, { budgetMs: 0 });
    expect(texts(g, r.ops)).toEqual(['/fill 0 0 0 4 3 4 oak_planks']);
    expect(r).toMatchObject({ cells: 100, naive: 100 });
  });

  it('a hollow box (its inside air) is one /fill ... hollow', () => {
    const shell = box(0, 0, 0, 6, 4, 6, 'cobblestone').filter((b) => b.pos.x % 6 === 0 || b.pos.y % 4 === 0 || b.pos.z % 6 === 0);
    const g = gridFor(shell, [], new Map(box(1, 1, 1, 5, 3, 5, 'stone').map((b) => [k3(b.pos), 'stone'])));
    // (the inside holds stone now: the build's box takes it as fixed unless dug; here it is dug)
    const digs = box(1, 1, 1, 5, 3, 5, 'air').map((b) => b.pos);
    const g2 = gridFor(shell, digs, new Map(box(1, 1, 1, 5, 3, 5, 'stone').map((b) => [k3(b.pos), 'stone'])));
    const r = planInstant(g2, { budgetMs: 0 });
    expect(texts(g2, r.ops)).toEqual(['/fill 0 0 0 6 4 6 cobblestone hollow']);
    expect(wrongCells(g2, r.ops)).toEqual([]);
    // without the digs the stone inside stays: no box covers it
    const r1 = planInstant(g, { budgetMs: 0 });
    expect(wrongCells(g, r1.ops)).toEqual([]);
    for (const o of r1.ops) expect(texts(g, [o])[0]).not.toMatch(/hollow/);
  });

  it('a wall with a window: the wall over it, then the window (overpainting)', () => {
    const g = gridFor(over(box(0, 0, 0, 8, 3, 0, 'oak_planks'), box(3, 1, 0, 5, 2, 0, 'glass')));
    const r = planInstant(g, { budgetMs: 0 });
    expect(texts(g, r.ops)).toEqual(['/fill 0 0 0 8 3 0 oak_planks', '/fill 3 1 0 5 2 0 glass']);
  });

  it('every strategy, on random builds with cells left as they are: the result is the build, the rest untouched, each command within the limits', () => {
    let seed = 7;
    const rnd = (): number => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
    const names = ['stone', 'oak_planks', 'glass', 'air', 'cobblestone'];
    for (let run = 0; run < 25; run++) {
      const sx = 3 + Math.floor(rnd() * 7);
      const sy = 2 + Math.floor(rnd() * 5);
      const sz = 3 + Math.floor(rnd() * 7);
      const targets: Target[] = [];
      const held: Cell[] = [];
      const now = new Map<string, string>();
      for (let y = 0; y < sy; y++)
        for (let z = 0; z < sz; z++)
          for (let x = 0; x < sx; x++) {
            const pos = { x, y, z };
            const r = rnd();
            if (r < 0.1) {
              held.push(pos);
              now.set(k3(pos), 'chest');
            } else if (r < 0.2) now.set(k3(pos), 'dirt');
            else {
              // blocks in runs (a build's walls), some cells right already
              const name = names[Math.floor((x + (rnd() < 0.7 ? 0 : 1) + y * 3) / 3) % names.length]!;
              targets.push({ pos, kind: kindOf(name), phase: PHASE.plain, done: rnd() < 0.1 && now.get(k3(pos)) === undefined && name === 'air' });
            }
          }
      const input: GridInput = { targets, held, now: (p) => (now.has(k3(p)) ? kindOf(now.get(k3(p))!) : AIR) };
      const g = gridOf(input);
      if ('error' in g) throw new Error(g.error);
      for (const s of STRATEGIES) {
        const ops = planWith(g, s, [{ x: 3, y: 0, z: 0 }]);
        expect(ops, `${run} ${s}`).toBeDefined();
        expect(wrongCells(g, ops!)).toEqual([]);
        expect(opsFit(g, ops!)).toBe(true);
      }
      const r = planInstant(g, { budgetMs: 0 });
      expect(r.ops.length).toBeLessThanOrEqual(naivePlan(g).length);
      // the cells it leaves are never inside a command's box
      for (const o of r.ops) {
        const b = opBox(o);
        for (const h of held) expect(h.x >= b.min.x && h.x <= b.max.x && h.y >= b.min.y && h.y <= b.max.y && h.z >= b.min.z && h.z <= b.max.z).toBe(false);
      }
    }
  });

  it('a box larger than one command takes goes in parts of at most 32 768 cells', () => {
    const g = gridFor(box(0, 0, 0, 39, 39, 39, 'stone'));
    const r = planInstant(g, { budgetMs: 0 });
    expect(r.ops.length).toBeGreaterThanOrEqual(2);
    expect(r.ops.length).toBeLessThanOrEqual(3);
    for (const o of r.ops) {
      const b = opBox(o);
      expect((b.max.x - b.min.x + 1) * (b.max.y - b.min.y + 1) * (b.max.z - b.min.z + 1)).toBeLessThanOrEqual(FILL_MAX);
    }
    expect(wrongCells(g, r.ops)).toEqual([]);
  });
});

describe('the order rules', () => {
  const kinds = (g: Grid, ops: readonly Op[]) => texts(g, ops).map((t) => t.split(' ')[t.startsWith('/setblock') ? 4 : 7]);

  it('a torch after the wall it hangs on, sand after the block under it, water last; a door: its lower half alone (the game sets both)', () => {
    const blocks = over(
      box(0, 0, 0, 4, 2, 0, 'cobblestone'),
      [{ pos: { x: 2, y: 1, z: 1 }, name: 'torch', states: { torch_facing_direction: 'south' } }],
      box(0, 0, 2, 2, 0, 2, 'cobblestone'),
      box(0, 1, 2, 2, 1, 2, 'sand'),
      [{ pos: { x: 4, y: 0, z: 2 }, name: 'water' }],
      [{ pos: { x: 4, y: 0, z: 4 }, name: 'wooden_door', states: { 'minecraft:cardinal_direction': 'west', door_hinge_bit: 0, open_bit: 0, upper_block_bit: 0 } }],
    );
    const g = gridFor(blocks);
    const r = planInstant(g, { budgetMs: 0 });
    const ks = kinds(g, r.ops);
    const at = (n: string) => ks.findIndex((x) => x === n);
    const last = (n: string) => ks.lastIndexOf(n);
    expect(last('cobblestone')).toBeLessThan(at('sand'));
    expect(last('cobblestone')).toBeLessThan(at('torch'));
    expect(ks.at(-1)).toBe('water');
    const doors = texts(g, r.ops).filter((t) => t.includes('wooden_door'));
    expect(doors).toHaveLength(1);
    expect(doors[0]).toMatch(/^\/setblock 4 0 4 wooden_door \["minecraft:cardinal_direction"="west","open_bit"=false\]$/);
    expect(wrongCells(g, r.ops)).toEqual([]);
    // the upper half: air until the lower half's command, then read back as the door's upper half
    const t = instantTargets({ blocks, digs: [] }, flatNow(), schema);
    expect(t.also).toEqual([{ pos: { x: 4, y: 1, z: 4 }, name: 'wooden_door', states: { door_hinge_bit: false, 'minecraft:cardinal_direction': 'west', open_bit: false, upper_block_bit: true } }]);
    expect(t.input.targets.find((c) => c.pos.x === 4 && c.pos.y === 1 && c.pos.z === 4)?.kind).toBe(AIR);
  });

  it('a bed: its command names the head cell (the game sets the foot behind it); the foot read back', () => {
    const blocks: BuildBlock[] = [...box(0, 0, 0, 3, 0, 3, 'oak_planks'), { pos: { x: 1, y: 1, z: 1 }, name: 'bed', states: { direction: 0 } }];
    const t = instantTargets({ blocks, digs: [] }, flatNow(), schema);
    expect(t.also).toEqual([{ pos: { x: 1, y: 1, z: 1 }, name: 'bed', states: { direction: 0, head_piece_bit: false } }]);
    const g = gridFor(blocks);
    const r = planInstant(g, { budgetMs: 0 });
    const beds = texts(g, r.ops).filter((x) => x.includes(' bed'));
    expect(beds).toEqual(['/setblock 1 1 2 bed ["direction"=0]']);
    expect(texts(g, r.ops).at(-1)).toBe(beds[0]);
    expect(wrongCells(g, r.ops)).toEqual([]);
  });

  it('a hanging block is never under a box of a block planned before it, so no later box covers it', () => {
    // a lantern row under a roof: the roof may be overpainted, the lanterns come after it
    const blocks = over(box(0, 3, 0, 5, 3, 5, 'oak_planks'), box(1, 2, 1, 4, 2, 1, 'lantern', { hanging: 1 }));
    const g = gridFor(blocks);
    const r = planInstant(g, { budgetMs: 0 });
    const firstLantern = texts(g, r.ops).findIndex((t) => t.includes('lantern'));
    for (const t of texts(g, r.ops).slice(firstLantern)) expect(t).toMatch(/lantern/);
  });
});

describe('the build cells', () => {
  it("a player's block in a build cell is left, a chest that is the build's block already keeps its items, water in a dug cell stays", () => {
    const set = new Map([
      [k3({ x: 1, y: 0, z: 0 }), 'stone_bricks'], // built (the rig calls bricks built)
      [k3({ x: 2, y: 0, z: 0 }), 'chest'],
      [k3({ x: 3, y: 0, z: 0 }), 'water'],
    ]);
    const t = instantTargets({ blocks: [...box(0, 0, 0, 1, 0, 0, 'cobblestone'), { pos: { x: 2, y: 0, z: 0 }, name: 'chest' }], digs: [{ x: 3, y: 0, z: 0 }] }, flatNow(set), schema);
    expect(t.left).toEqual([{ pos: { x: 1, y: 0, z: 0 }, name: 'stone_bricks', want: 'cobblestone' }]);
    expect(t.kept).toBe(1);
    expect(t.input.held).toHaveLength(3);
    expect(t.toSet).toBe(1);
    // a block another version put there (mayReplace) is replaced
    const t2 = instantTargets({ blocks: box(0, 0, 0, 1, 0, 0, 'cobblestone'), digs: [], mayReplace: (_p, n) => n.block.name === 'stone_bricks' }, flatNow(set), schema);
    expect(t2.left).toEqual([]);
    expect(t2.toSet).toBe(2);
  });

  it('a cell not loaded is named; read back names the cells not as planned', () => {
    const t = instantTargets({ blocks: box(0, 0, 0, 2, 0, 0, 'cobblestone'), digs: [] }, (p) => (p.x === 2 ? undefined : flatNow()(p)), schema);
    expect(t.unloaded).toEqual({ x: 2, y: 0, z: 0 });
    const check: CheckCell[] = [
      { pos: { x: 0, y: 0, z: 0 }, name: 'cobblestone', states: {} },
      { pos: { x: 1, y: 0, z: 0 }, name: 'oak_log', states: { pillar_axis: 'x' } },
      { pos: { x: 2, y: 0, z: 0 }, name: 'air', states: {} },
    ];
    const world = new Map<string, { name: string; states?: Record<string, unknown> }>([
      ['0,0,0', { name: 'cobblestone' }],
      ['1,0,0', { name: 'oak_log', states: { pillar_axis: 'y' } }],
      ['2,0,0', { name: 'air' }],
    ]);
    expect(wrongAfter(check, (p) => world.get(k3(p)))).toEqual([{ pos: { x: 1, y: 0, z: 0 }, want: 'oak_log', have: 'oak_log' }]);
  });
});

describe('the presets and a bridge: far fewer commands than blocks', () => {
  function preset(name: string, repeat?: number): Grid {
    const a = placeAnswer({ name, about: name, structure: { preset: name, ...(repeat ? { repeat } : {}) }, origin: [0, 0, 0], rotation: 0 } as never, { x: 0, y: 0, z: 0 }, PRESETS);
    if (!a.ok) throw new Error(a.errors.join('; '));
    return gridFor([...a.placed.places], a.placed.clears);
  }

  // (the presets redrawn as programs, decision 0170 addendum 5: more detail a block, so fewer blocks a command; the
  // large house 6.0 and the watch tower 4.2 measured)
  it.each([
    ['large_house', 6],
    ['starter_house', 5],
    ['watch_tower', 4],
    ['storage_room', 6],
  ] as const)('%s: exact, at least %i blocks a command (one plan of each strategy)', (name, per) => {
    const g = preset(name);
    const r = planInstant(g, { budgetMs: 0 });
    expect(wrongCells(g, r.ops)).toEqual([]);
    expect(r.cells / r.ops.length).toBeGreaterThanOrEqual(per);
    expect(r.ops.length).toBeLessThan(r.tried['per-kind']!);
  });

  it('a span drawn out 8 copies: the copies are /clones of the ones before', () => {
    const g = preset('bridge_segment', 8);
    const r = planInstant(g, { budgetMs: 0 });
    expect(wrongCells(g, r.ops)).toEqual([]);
    expect(r.clones).toBeGreaterThan(0);
    expect(r.ops.length).toBeLessThanOrEqual(20);
    expect(r.cells).toBe(168);
  });

  it('after PLAN_MAX_MS no further first pass starts: the best plan so far, checked', () => {
    const g = preset('starter_house');
    let clock = 0;
    const r = planInstant(g, { budgetMs: 0, maxMs: 5, now: () => (clock += 10) });
    expect(Object.keys(r.tried)).toEqual(['largest']);
    expect(r.strategy).toBe('largest');
    expect(wrongCells(g, r.ops)).toEqual([]);
    expect(Object.keys(planInstant(g, { budgetMs: 0 }).tried)).toEqual(['largest', 'air-first', 'rarest', 'per-kind']);
  });

  it('planned a slice at a time on the main thread: the same plan', async () => {
    const g = preset('starter_house');
    const a = planInstant(g, { budgetMs: 0 });
    const b = await planInstantAsync(g, { budgetMs: 0 });
    expect(texts(g, b.ops)).toEqual(texts(g, a.ops));
    expect(simulate(g, b.ops)).toEqual(simulate(g, a.ops));
  });
});
