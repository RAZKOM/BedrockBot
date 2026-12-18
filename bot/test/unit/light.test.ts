// Track LT1 (docs/light.md, decision 0174): the light model against the levels BDS gave (fixtures/light-scenes-1.26.65.json,
// from test/e2e/light-measure.test.ts), the spawn rule, the torch planner (cover, walls first, never by redstone or on
// a farm), the survival job, the instant plan and the words.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { BlockInfo, Vec3 } from '../../src/world/types.ts';
import { computeLight, dimOf, emitOf, type BlockAt } from '../../src/skills/light/model.ts';
import { SAFE_LIGHT, SPAWN_RULE, darkFor, darkSpots, spawnSpot } from '../../src/skills/light/spawn.ts';
import { machineCells, planLight, wallFacing, type TorchSpot } from '../../src/skills/light/plan.ts';
import { LightJob, planArea, walkOrder } from '../../src/skills/light/job.ts';
import { parseLightArgs, radiusBox } from '../../src/skills/light/args.ts';
import { lightPlan, sendable } from '../../src/skills/operator/operator.ts';
import { lightEndLine, lightResult } from '../../src/tasks/process/light.ts';
import { lightPreview } from '../../src/chat/commands-light.ts';
import { queueRefusal } from '../../src/tasks/queue.ts';
import { readyRegistry } from './world/helpers.ts';

const reg = readyRegistry();
const infos = new Map<string, BlockInfo>();
/** The registry's block (its collision boxes) by name and states. */
function info(name: string, states?: Record<string, unknown>): BlockInfo {
  const k = `${name}${states ? JSON.stringify(states) : ''}`;
  let b = infos.get(k);
  if (!b) {
    const id = reg.stateIdOf(name, states);
    if (id === undefined) throw new Error(`no state for ${k}`);
    b = reg.blockInfo(id);
    infos.set(k, b);
  }
  return b;
}

const key = (p: Vec3): string => `${p.x},${p.y},${p.z}`;
const GROUND = -61; // grass top

/** A flat world: grass at GROUND, dirt under, air over; `set` changes cells. */
class World {
  readonly cells = new Map<string, BlockInfo>();
  set(p: Vec3, name: string, states?: Record<string, unknown>): void {
    this.cells.set(key(p), info(name, states));
  }
  fill(a: Vec3, b: Vec3, name: string, states?: Record<string, unknown>): void {
    for (let y = Math.min(a.y, b.y); y <= Math.max(a.y, b.y); y++)
      for (let z = Math.min(a.z, b.z); z <= Math.max(a.z, b.z); z++) for (let x = Math.min(a.x, b.x); x <= Math.max(a.x, b.x); x++) this.set({ x, y, z }, name, states);
  }
  blockAt: BlockAt = (p) => this.cells.get(key(p)) ?? (p.y > GROUND ? info('air') : info(p.y === GROUND ? 'grass_block' : 'dirt'));
  columnTop = (): number => 40;
}

/** The dark spots left once `torches` are lit (their light added to the world as it is). */
function darkAfter(w: World, box: { min: Vec3; max: Vec3 }, torches: readonly TorchSpot[]): Vec3[] {
  const g = computeLight(w.blockAt, box, { columnTop: w.columnTop, extra: torches.map((t) => ({ p: t.p, light: 14 })) });
  return darkSpots(w.blockAt, g, box).night;
}

/** A closed stone room: the floor at y GROUND (stone), the inside 1..h over it. */
function room(w: World, min: Vec3, sx: number, sz: number, h = 3): { min: Vec3; max: Vec3 } {
  w.fill({ x: min.x - 1, y: GROUND, z: min.z - 1 }, { x: min.x + sx, y: GROUND + h + 1, z: min.z + sz }, 'stone');
  w.fill({ x: min.x, y: GROUND + 1, z: min.z }, { x: min.x + sx - 1, y: GROUND + h, z: min.z + sz - 1 }, 'air');
  return { min: { x: min.x, y: GROUND + 1, z: min.z }, max: { x: min.x + sx - 1, y: GROUND + h, z: min.z + sz - 1 } };
}

// ---- the model against BDS ------------------------------------------------------------------------------------------

interface Scene {
  name: string;
  time: string;
  from: Vec3;
  size: Vec3;
  palette: { name: string; states: Record<string, unknown> }[];
  runs: [number, number][];
  light: string;
  sky: string;
}
const scenes = (JSON.parse(readFileSync(new URL('./fixtures/light-scenes-1.26.65.json', import.meta.url), 'utf8')) as { scenes: Scene[] }).scenes;

describe('the light model against BDS 1.26.65 (truth:light)', () => {
  for (const s of scenes) {
    it(`${s.name} at ${s.time}: every open cell's light and sky light as the server gave them`, () => {
      const cells: { name: string; states: Record<string, unknown> }[] = [];
      for (const [i, n] of s.runs) for (let k = 0; k < n; k++) cells.push(s.palette[i]!);
      const { from, size } = s;
      const blockAt: BlockAt = (p) => {
        const x = p.x - from.x;
        const y = p.y - from.y;
        const z = p.z - from.z;
        if (y >= size.y) return { name: 'air', states: {}, boxes: [] };
        if (x < 0 || y < 0 || z < 0 || x >= size.x || z >= size.z) return { name: 'stone', states: {}, boxes: [] };
        const c = cells[(y * size.z + z) * size.x + x]!;
        return { name: c.name, states: c.states, boxes: [] };
      };
      const max = { x: from.x + size.x - 1, y: from.y + size.y - 1, z: from.z + size.z - 1 };
      const g = computeLight(blockAt, { min: from, max }, { columnTop: () => max.y + 20 }, 0);
      // the night takes 11 off the sky (4 at midnight in the open), sunrise 6
      const dark = s.time === 'midnight' ? 11 : 0;
      const wrong: string[] = [];
      let open = 0;
      for (let y = 0; y < size.y; y++)
        for (let z = 0; z < size.z; z++)
          for (let x = 0; x < size.x; x++) {
            const i = (y * size.z + z) * size.x + x;
            const p = { x: from.x + x, y: from.y + y, z: from.z + z };
            if (g.dim[g.index(p)]! >= 15) continue; // a solid cell: the server says 0 there, the model its source
            open++;
            const sky = Math.max(0, g.skyAt(p) - dark);
            const light = Math.max(g.blockAt(p), sky);
            if (sky !== parseInt(s.sky[i]!, 16) || light !== parseInt(s.light[i]!, 16)) wrong.push(`${x} ${y} ${z} ${cells[i]!.name}: ${light}/${sky}, server ${s.light[i]}/${s.sky[i]}`);
          }
      expect(open).toBeGreaterThan(100);
      expect(wrong.slice(0, 5)).toEqual([]);
    });
  }

  it('the sources and filters the scenes showed', () => {
    expect(emitOf({ name: 'torch', states: {} })).toBe(14);
    expect(emitOf({ name: 'lantern', states: {} })).toBe(15);
    expect(emitOf({ name: 'soul_torch', states: {} })).toBe(10);
    expect(emitOf({ name: 'redstone_torch', states: {} })).toBe(7);
    expect(emitOf({ name: 'campfire', states: { extinguished: true } })).toBe(0);
    expect(dimOf({ name: 'ice' })).toBe(3);
    expect(dimOf({ name: 'oak_leaves' })).toBe(1);
    expect(dimOf({ name: 'glass' })).toBe(0);
  });
});

// ---- the spawn rule ------------------------------------------------------------------------------------------------

describe('the spawn rule', () => {
  it('a hostile needs block light 0; by day the sky dark as well', () => {
    expect(SPAWN_RULE.maxBlockLight).toBe(0);
    expect(SAFE_LIGHT).toBe(1);
    expect(darkFor(0, 15, 'night')).toBe(true);
    expect(darkFor(1, 0, 'night')).toBe(false);
    expect(darkFor(0, 15, 'day')).toBe(false);
    expect(darkFor(0, 0, 'day')).toBe(true);
  });

  it('a spawn spot: a whole top under it, two open cells; not on glass or a slab, not in water', () => {
    const w = new World();
    const at = { x: 0, y: GROUND + 1, z: 0 };
    expect(spawnSpot(w.blockAt, at)).toBe(true);
    w.set({ x: 0, y: GROUND + 2, z: 0 }, 'stone');
    expect(spawnSpot(w.blockAt, at)).toBe(false); // one block of room
    w.set({ x: 0, y: GROUND + 2, z: 0 }, 'air');
    w.set({ x: 0, y: GROUND + 1, z: 0 }, 'water');
    expect(spawnSpot(w.blockAt, at)).toBe(false);
    w.set({ x: 0, y: GROUND + 1, z: 0 }, 'air');
    // measured on BDS (75 cells of each by day under a roof): none on glass, leaves or upside-down stairs; some on a
    // top slab, ice and in a snow layer of one (it has no collision box)
    for (const [name, states, ok] of [
      ['glass', undefined, false],
      ['oak_leaves', undefined, false],
      ['oak_stairs', { upside_down_bit: 1 }, false],
      ['oak_slab', { 'minecraft:vertical_half': 'top' }, true],
      ['oak_slab', { 'minecraft:vertical_half': 'bottom' }, false],
      ['ice', undefined, true],
      ['farmland', undefined, true],
    ] as const) {
      w.set({ x: 0, y: GROUND, z: 0 }, name, states);
      expect(spawnSpot(w.blockAt, at), name).toBe(ok);
    }
    w.set({ x: 0, y: GROUND, z: 0 }, 'stone');
    w.set(at, 'snow_layer', { height: 0 });
    expect(spawnSpot(w.blockAt, at)).toBe(true);
    w.set(at, 'white_carpet');
    expect(spawnSpot(w.blockAt, at)).toBe(false);
  });
});

// ---- the planner ---------------------------------------------------------------------------------------------------

describe('the torch planner', () => {
  it('a dark room 15 x 15: every spot lit with 3 torches at most', () => {
    const w = new World();
    const box = room(w, { x: 0, y: 0, z: 0 }, 15, 15);
    const g = computeLight(w.blockAt, box, { columnTop: w.columnTop });
    const p = planLight({ blockAt: w.blockAt, box, grid: g });
    expect(p.dark.length).toBe(225);
    expect(p.darkDay).toBe(225);
    expect(p.torches.length).toBeLessThanOrEqual(3);
    expect(p.unlit).toEqual([]);
    expect(darkAfter(w, box, p.torches)).toEqual([]);
  });

  it('a room 40 x 24 with pillars: every spot lit, few torches', () => {
    const w = new World();
    const box = room(w, { x: 100, y: 0, z: 0 }, 40, 24);
    for (let x = 104; x < 140; x += 6) for (let z = 4; z < 24; z += 6) w.fill({ x, y: GROUND + 1, z }, { x, y: GROUND + 3, z }, 'stone');
    const g = computeLight(w.blockAt, box, { columnTop: w.columnTop });
    const p = planLight({ blockAt: w.blockAt, box, grid: g });
    expect(p.unlit).toEqual([]);
    expect(darkAfter(w, box, p.torches)).toEqual([]);
    expect(p.torches.length).toBeLessThanOrEqual(8);
    // a wall before a floor where both light the same spots
    expect(p.torches.filter((t) => t.kind === 'wall').length).toBeGreaterThan(0);
  });

  it('an open yard 33 x 33 at night: lit with posts and floors, none of the sky counted by night', () => {
    const w = new World();
    const box = { min: { x: 300, y: GROUND + 1, z: 0 }, max: { x: 332, y: GROUND + 3, z: 32 } };
    w.set({ x: 316, y: GROUND + 1, z: 16 }, 'oak_fence');
    const g = computeLight(w.blockAt, box, { columnTop: w.columnTop });
    const p = planLight({ blockAt: w.blockAt, box, grid: g });
    expect(p.dark.length).toBe(33 * 33 - 1);
    expect(p.darkDay).toBe(0); // the sky lights it by day
    expect(darkAfter(w, box, p.torches)).toEqual([]);
    expect(p.torches.length).toBeLessThanOrEqual(10);
  });

  it('the torches stay off redstone and machines (26 cells round), farmland and crops', () => {
    const w = new World();
    const box = room(w, { x: 500, y: 0, z: 0 }, 13, 13);
    const y = GROUND + 1;
    w.fill({ x: 500, y, z: 6 }, { x: 512, y, z: 6 }, 'redstone_wire'); // a dust line across the room
    w.set({ x: 503, y, z: 3 }, 'unpowered_repeater');
    w.set({ x: 509, y, z: 3 }, 'hopper');
    w.set({ x: 500, y: GROUND + 1, z: 9 }, 'lever');
    w.set({ x: 500, y: GROUND + 1, z: 10 }, 'wooden_door');
    w.fill({ x: 505, y: GROUND, z: 9 }, { x: 509, y: GROUND, z: 12 }, 'farmland');
    w.fill({ x: 505, y, z: 9 }, { x: 509, y, z: 12 }, 'wheat');
    const g = computeLight(w.blockAt, box, { columnTop: w.columnTop });
    const p = planLight({ blockAt: w.blockAt, box, grid: g });
    const machine = machineCells(w.blockAt, box);
    expect(machine.has(key({ x: 500, y: GROUND + 1, z: 10 }))).toBe(true); // the door the lever is on
    for (const t of p.torches) {
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) expect(machine.has(key({ x: t.p.x + dx, y: t.p.y + dy, z: t.p.z + dz })), `torch at ${key(t.p)}`).toBe(false);
      expect(w.blockAt({ ...t.p, y: t.p.y - 1 })!.name).not.toBe('farmland');
      expect(w.blockAt(t.support)!.name).not.toMatch(/farmland|wheat|redstone|repeater|hopper/);
    }
    expect(p.skipped['next to redstone']).toBeGreaterThan(0);
    // what is still dark is under or by the machine, and said
    expect(darkAfter(w, box, p.torches).length).toBe(p.unlit.length);
  });

  it('a wall torch: its facing names the wall side, its click the wall face toward it', () => {
    expect(wallFacing('east')).toBe('east');
    const w = new World();
    const box = room(w, { x: 700, y: 0, z: 0 }, 1, 9);
    const g = computeLight(w.blockAt, box, { columnTop: w.columnTop });
    const p = planLight({ blockAt: w.blockAt, box, grid: g });
    for (const t of p.torches.filter((x) => x.kind === 'wall')) {
      const d = { x: t.support.x - t.p.x, z: t.support.z - t.p.z };
      const dir = d.x === 1 ? 'east' : d.x === -1 ? 'west' : d.z === 1 ? 'south' : 'north';
      expect(t.facing).toBe(dir);
      expect(t.face).toBe({ east: 'west', west: 'east', south: 'north', north: 'south' }[dir]);
    }
    expect(p.torches.length).toBeGreaterThan(0);
  });
});

// ---- the survival job ----------------------------------------------------------------------------------------------

function fakeJob(w: World, torches: number) {
  let have = torches;
  const placed: Vec3[] = [];
  let at: Vec3 = { x: 0, y: GROUND + 1, z: 0 };
  const deps = {
    blockAt: w.blockAt,
    columnTop: w.columnTop,
    position: () => at,
    goto: (g: { p?: Vec3 }) => {
      if (g.p) at = g.p;
      return Promise.resolve({ ok: true });
    },
    place: (p: Vec3, o: { face?: string }) => {
      if (have <= 0) return Promise.resolve({ ok: false, reason: 'no_item' });
      have--;
      w.set(p, 'torch', { torch_facing_direction: o.face === 'up' ? 'top' : ({ west: 'east', east: 'west', north: 'south', south: 'north' } as Record<string, string>)[o.face!]! });
      placed.push(p);
      return Promise.resolve({ ok: true });
    },
    carried: () => have,
    getTorches: (n: number) => Promise.resolve(have >= n ? undefined : `${have} of ${n} torches: short of 1 coal`),
  };
  return { deps, placed };
}

describe('the survival job', () => {
  it('places every planned torch and ends with no dark spot', async () => {
    const w = new World();
    const box = room(w, { x: 900, y: 0, z: 0 }, 21, 21);
    const f = fakeJob(w, 64);
    const planned = planArea(f.deps, box).torches.length;
    const job = new LightJob(f.deps as never, box, () => 0);
    const end = await job.run(() => false);
    expect(end.placed).toBe(planned);
    expect(end.darkBefore).toBe(21 * 21);
    expect(end.darkAfter).toBe(0);
    expect(lightResult('21 round me', end).state).toBe('done');
    expect(lightEndLine('21 round me', end)).toBe(`light: done: 21 round me: placed ${planned} torches in 1 s, no dark spawn spot left`);
  });

  it('short of torches: the ones that light the most go first, and it says why the rest are dark', async () => {
    const w = new World();
    const box = room(w, { x: 1000, y: 0, z: 0 }, 30, 30);
    const f = fakeJob(w, 1);
    const end = await new LightJob(f.deps as never, box, () => 0).run(() => false);
    expect(end.placed).toBe(1);
    expect(end.darkAfter).toBeGreaterThan(0);
    expect(end.why).toMatch(/short of 1 coal/);
    expect(lightResult('r', end).state).toBe('partial');
  });

  it('walks to the nearest next', () => {
    const s = (x: number): TorchSpot => ({ p: { x, y: 0, z: 0 }, kind: 'floor', support: { x, y: -1, z: 0 }, face: 'up', facing: 'top', lights: 1 });
    expect(walkOrder([s(10), s(1), s(5), s(-3)], { x: 0, y: 0, z: 0 }).map((t) => t.p.x)).toEqual([1, 5, 10, -3]);
  });
});

// ---- instant, the words --------------------------------------------------------------------------------------------

describe('instant and the words', () => {
  it('instant: one /setblock ... keep a torch; the torches are the undo (Track RF26: no structure saved)', () => {
    const t = [
      { p: { x: 1, y: 2, z: 3 }, facing: 'top' },
      { p: { x: 9, y: 2, z: -4 }, facing: 'north' },
    ];
    const p = lightPlan(t, { torches: 2, area: '8 round me', dark: 40 });
    expect(p.steps.map((s) => s.cmd)).toEqual(['/setblock 1 2 3 torch ["torch_facing_direction"="top"] keep', '/setblock 9 2 -4 torch ["torch_facing_direction"="north"] keep']);
    expect(p.steps.every((s) => sendable(s.cmd))).toBe(true);
    expect(p.saves).toEqual([]);
    expect(p.light?.bounds).toEqual({ min: { x: 1, y: 2, z: -4 }, max: { x: 9, y: 2, z: 3 } });
    expect(p.label).toBe('light 2 torches in 8 round me');
  });

  it('the area words', () => {
    const ctx = { feet: { x: 10, y: 64, z: -5 }, waypoint: (n: string) => (n === 'home' ? { x: 0, y: 70, z: 0 } : n === 'cave' ? 'waypoint cave has no height' : undefined), design: (n: string) => (n === 'hut' ? { min: { x: 5, y: 64, z: 5 }, max: { x: 11, y: 70, z: 9 } } : undefined) };
    expect(parseLightArgs(['12'], ctx)).toEqual({ box: radiusBox({ x: 10, y: 64, z: -5 }, 12), label: '12 round me (10 64 -5)', instant: false, yes: false });
    expect(parseLightArgs(['20', 'home', 'instant'], ctx)).toMatchObject({ box: { min: { x: -20, y: 62, z: -20 }, max: { x: 20, y: 86, z: 20 } }, instant: true });
    expect(parseLightArgs(['4', '1', '2', '3', 'yes'], ctx)).toMatchObject({ box: { min: { x: -3, y: -2, z: -1 }, max: { x: 5, y: 6, z: 7 } }, yes: true });
    expect(parseLightArgs(['hut'], ctx)).toMatchObject({ box: { min: { x: 3, y: 64, z: 3 }, max: { x: 13, y: 71, z: 11 } }, label: 'design hut' });
    expect(parseLightArgs(['home'], ctx)).toMatchObject({ label: '16 round home' });
    expect(parseLightArgs(['3', '4', '5', '1', '2', '0'], ctx)).toMatchObject({ box: { min: { x: 1, y: 2, z: 0 }, max: { x: 3, y: 4, z: 5 } } });
    expect(parseLightArgs(['cave'], ctx)).toEqual({ error: 'light: waypoint cave has no height' });
    expect(parseLightArgs(['65'], ctx)).toEqual({ error: 'light: the radius goes from 1 to 64' });
    expect('error' in parseLightArgs(['nowhere'], ctx)).toBe(true);
    expect('error' in parseLightArgs(['0', '0', '0', '400', '200', '400'], ctx)).toBe(true);
  });

  it('the preview gives the count before anything is placed', () => {
    const w = new World();
    const box = room(w, { x: 1200, y: 0, z: 0 }, 15, 15);
    const p = planArea({ blockAt: w.blockAt, columnTop: w.columnTop }, box);
    const lines = lightPreview('7 round me', p, 3, false);
    expect(lines[0]).toMatch(new RegExp(`^light: 7 round me: 225 dark spawn spots of 225 \\(225 dark by day too\\): ${p.torches.length} torch(es)? \\(.*\\); 3 carried$`));
    expect(lightPreview('x', { ...p, dark: [] }, 0, true)).toEqual(['light: x: no dark spawn spot (225 spots, all lit)']);
  });
});

describe('the queue', () => {
  it('holds `!light` with yes at the end only (its preview waits for one)', () => {
    const has = (): boolean => true;
    expect(queueRefusal('light', ['16'], has)).toMatch(/^it asks first/);
    expect(queueRefusal('light', ['16', 'yes'], has)).toBeUndefined();
    expect(queueRefusal('light', ['hut', 'instant', 'yes'], has)).toBeUndefined();
    expect(queueRefusal('light', ['yes'], has)).toMatch(/^it answers a preview/);
    expect(queueRefusal('light', ['status'], has)).toBeUndefined();
  });
});
