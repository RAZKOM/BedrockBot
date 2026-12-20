// Track DR1, docs/dev/pathfinding.md "Iron doors": a walk passes a closed iron door with its own button, lever or
// pressure plate on its side (nav/redstone.ts), and an iron trapdoor with its own lever. The planner on generated
// worlds, then closed loops whose "server" is a small redstone model: a stone button powers its door for 20 ticks
// after the press, a lever while it is on, a plate while the body stands on it and 20 ticks after; a wire joins an
// opener to the door it drives (one may drive another door than the one beside it).
import { describe, expect, it } from 'vitest';
import { BotSkills } from '../../../src/skills/index.ts';
import { NavGrid, findPath, type NavActions, type PathNode, type PathOptions } from '../../../src/skills/nav/index.ts';
import { findOpener, openerOf, supportOf, DOOR_OPENERS } from '../../../src/skills/nav/redstone.ts';
import { ironDoorPocket } from '../../../src/skills/nav/reach.ts';
import type { NavGoal } from '../../../src/skills/nav/goals.ts';
import type { InputLoop } from '../../../src/skills/input/inputLoop.ts';
import type { GotoOptions, SkillResult } from '../../../src/skills/types.ts';
import type { Vec3 } from '../../../src/world/types.ts';
import { fakeWorld, harness } from './fakes.ts';
import { flatGen, type GenWorld } from './genworld.ts';

const flush = (): Promise<void> => new Promise((r) => setImmediate(r));
const uses = (path: readonly PathNode[]) => path.flatMap((n) => n.act?.use ?? []);
const IRON: PathOptions = { allowOpen: true, ironDoors: true };

const DOOR = { x: 0, y: -60, z: 5 };
const OUTSIDE = { x: 0, y: -60, z: 9 };
const INSIDE = { x: 0, y: -60, z: 0 };

/**
 * A closed room x -4..4, z -4..5 (3-high stone walls, no roof: too high to jump) with an iron door in the south
 * wall at (0, -60..-59, 5): Bedrock 'west' puts the closed panel at z 0..0.1825, so a walk along z needs it open.
 */
function room(): GenWorld {
  const gen = flatGen({ x: -16, y: -64, z: -16 }, { x: 32, y: 24, z: 32 });
  gen.fill({ x: -4, y: -60, z: -4 }, { x: 4, y: -58, z: -4 }, 'stone');
  gen.fill({ x: -4, y: -60, z: 5 }, { x: 4, y: -58, z: 5 }, 'stone');
  gen.fill({ x: -4, y: -60, z: -4 }, { x: -4, y: -58, z: 5 }, 'stone');
  gen.fill({ x: 4, y: -60, z: -4 }, { x: 4, y: -58, z: 5 }, 'stone');
  gen.put(0, -60, 5, 'iron_door', { 'minecraft:cardinal_direction': 'west', upper_block_bit: 0, open_bit: 0 });
  gen.put(0, -59, 5, 'iron_door', { 'minecraft:cardinal_direction': 'west', upper_block_bit: 1, open_bit: 0 });
  return gen;
}

/** the usual openers of the room's door: outside (z 6) and inside (z 4). */
const BUTTON_OUT = { x: 1, y: -59, z: 6 }; // on the wall beside the door's upper half, facing south
const BUTTON_IN = { x: 1, y: -59, z: 4 }; // the same on the inside face
const LEVER_OUT = { x: -1, y: -60, z: 6 }; // on the wall beside the lower half
const PLATE_OUT = { x: 0, y: -60, z: 6 };
const PLATE_IN = { x: 0, y: -60, z: 4 };

describe('redstone: what opens an iron door (nav/redstone.ts)', () => {
  it("a button's and a lever's support is where its state points from; a plate lies on the block below", () => {
    expect(supportOf({ name: 'stone_button', states: { facing_direction: 3 } }, 1, -59, 6)).toEqual({ x: 1, y: -59, z: 5 });
    expect(supportOf({ name: 'stone_button', states: { facing_direction: 1 } }, 1, -59, 6)).toEqual({ x: 1, y: -60, z: 6 });
    expect(supportOf({ name: 'lever', states: { lever_direction: 'south' } }, -1, -60, 6)).toEqual({ x: -1, y: -60, z: 5 });
    expect(supportOf({ name: 'lever', states: { lever_direction: 'up_east_west' } }, 1, -53, -3)).toEqual({ x: 1, y: -54, z: -3 });
    expect(supportOf({ name: 'lever', states: { lever_direction: 'down_north_south' } }, 1, -55, -3)).toEqual({ x: 1, y: -54, z: -3 });
    expect(supportOf({ name: 'stone_pressure_plate', states: {} }, 0, -60, 6)).toEqual({ x: 0, y: -61, z: 6 });
  });

  it('touching the door or through a powered support, idle, on the walk side, in reach; never a glass support or a far button', () => {
    const ask = (gen: GenWorld, sign: number, feet?: Vec3) => {
      const grid = new NavGrid(gen);
      return findOpener({ cls: (x, y, z) => grid.cls(x, y, z), cells: [DOOR, { x: 0, y: -59, z: 5 }], eye: { x: 0.5, y: sign < 0 ? -58.38 : -58.38, z: sign < 0 ? 6.5 : 4.5 }, ...(feet ? { feet } : {}), axis: 2, sign, kinds: DOOR_OPENERS });
    };
    const g = room();
    g.put(BUTTON_OUT.x, BUTTON_OUT.y, BUTTON_OUT.z, 'stone_button', { facing_direction: 3, button_pressed_bit: 0 });
    expect(ask(g, -1)).toMatchObject({ ...BUTTON_OUT, kind: 'button' });
    expect(ask(g, 1)).toBeUndefined(); // from inside it is on the far face
    g.put(BUTTON_OUT.x, BUTTON_OUT.y, BUTTON_OUT.z, 'stone_button', { facing_direction: 3, button_pressed_bit: 1 });
    expect(ask(g, -1)).toBeUndefined(); // pressed and the door still shut: it drives something else
    // two blocks along the wall: its support does not touch the door
    const far = room();
    far.put(2, -59, 6, 'stone_button', { facing_direction: 3, button_pressed_bit: 0 });
    expect(ask(far, -1)).toBeUndefined();
    // on glass: no power through it
    const glass = room();
    glass.put(1, -59, 5, 'glass');
    glass.put(BUTTON_OUT.x, BUTTON_OUT.y, BUTTON_OUT.z, 'stone_button', { facing_direction: 3, button_pressed_bit: 0 });
    expect(ask(glass, -1)).toBeUndefined();
    // a lever already on with the door shut drives something else
    const on = room();
    on.put(LEVER_OUT.x, LEVER_OUT.y, LEVER_OUT.z, 'lever', { lever_direction: 'south', open_bit: 1 });
    expect(ask(on, -1)).toBeUndefined();
    // a plate counts only under the body in front
    const plate = room();
    plate.put(PLATE_OUT.x, PLATE_OUT.y, PLATE_OUT.z, 'stone_pressure_plate', { redstone_signal: 0 });
    expect(ask(plate, -1)).toBeUndefined();
    expect(ask(plate, -1, PLATE_OUT)).toMatchObject({ ...PLATE_OUT, kind: 'plate' });
  });
});

describe('planner: through an iron door with its opener', () => {
  it('a button outside: the way in carries the button on the door; without the setting the door is a wall', () => {
    const gen = room();
    gen.put(BUTTON_OUT.x, BUTTON_OUT.y, BUTTON_OUT.z, 'stone_button', { facing_direction: 3, button_pressed_bit: 0 });
    const r = findPath(new NavGrid(gen), OUTSIDE, { type: 'block', p: INSIDE }, IRON);
    expect(r.status).toBe('found');
    const u = uses(r.path);
    expect(u).toEqual([{ ...DOOR, by: { ...BUTTON_OUT, kind: 'button', name: 'stone_button' } }]);
    expect(openerOf(u[0]!)?.kind).toBe('button');
    expect(findPath(new NavGrid(gen), OUTSIDE, { type: 'block', p: INSIDE }, { allowOpen: true }).status).not.toBe('found');
    // the way back out: the button is on the far face
    expect(findPath(new NavGrid(gen), INSIDE, { type: 'block', p: OUTSIDE }, IRON).status).not.toBe('found');
  });

  it('an opener only inside: a wall from outside, a doorway from inside', () => {
    const gen = room();
    gen.put(BUTTON_IN.x, BUTTON_IN.y, BUTTON_IN.z, 'stone_button', { facing_direction: 2, button_pressed_bit: 0 });
    expect(findPath(new NavGrid(gen), OUTSIDE, { type: 'block', p: INSIDE }, IRON).status).not.toBe('found');
    const out = findPath(new NavGrid(gen), INSIDE, { type: 'block', p: OUTSIDE }, IRON);
    expect(out.status).toBe('found');
    expect(uses(out.path).map((u) => openerOf(u))).toEqual([expect.objectContaining({ ...BUTTON_IN, kind: 'button' })]);
  });

  it('plates: the walk steps on the one in front (no click), the inner one on the way out', () => {
    const gen = room();
    gen.put(PLATE_OUT.x, PLATE_OUT.y, PLATE_OUT.z, 'stone_pressure_plate', { redstone_signal: 0 });
    gen.put(PLATE_IN.x, PLATE_IN.y, PLATE_IN.z, 'stone_pressure_plate', { redstone_signal: 0 });
    const inn = findPath(new NavGrid(gen), OUTSIDE, { type: 'block', p: INSIDE }, IRON);
    expect(uses(inn.path).map((u) => openerOf(u))).toEqual([expect.objectContaining({ ...PLATE_OUT, kind: 'plate' })]);
    const k = inn.path.findIndex((n) => n.act?.use);
    expect(inn.path[k - 1]).toMatchObject(PLATE_OUT); // the node before the door stands on the plate
    const out = findPath(new NavGrid(gen), INSIDE, { type: 'block', p: OUTSIDE }, IRON);
    expect(uses(out.path).map((u) => openerOf(u))).toEqual([expect.objectContaining({ ...PLATE_IN, kind: 'plate' })]);
  });

  // Track DR2: on the Realm the plate's update came before the door's; the plan made between the two (a block changed by
  // the path) refused the pressed plate as "it drives something else" and found no way, standing on it.
  it("standing on the plate in front, pressed, the door not open yet: the plate is the walk's own, the way goes through", () => {
    const gen = room();
    gen.put(PLATE_OUT.x, PLATE_OUT.y, PLATE_OUT.z, 'stone_pressure_plate', { redstone_signal: 15 });
    const r = findPath(new NavGrid(gen), PLATE_OUT, { type: 'block', p: INSIDE }, IRON);
    expect(r.status).toBe('found');
    expect(uses(r.path).map((u) => openerOf(u))).toEqual([expect.objectContaining({ ...PLATE_OUT, kind: 'plate' })]);
    // a pressed plate the body does not stand on is still someone else's: from outside the door is a wall
    expect(findPath(new NavGrid(gen), OUTSIDE, { type: 'block', p: INSIDE }, IRON).status).not.toBe('found');
  });

  it('no stop in a doorway a button opened: a door right behind it that needs an action is no way; behind a lever it is', () => {
    // an airlock: the iron door at z 6 (a button outside it), the wooden door at z 5 right behind it
    const make = (opener: 'button' | 'lever') => {
      const gen = room();
      gen.fill({ x: -4, y: -60, z: 6 }, { x: 4, y: -58, z: 6 }, 'stone');
      gen.put(0, -60, 6, 'iron_door', { 'minecraft:cardinal_direction': 'west', upper_block_bit: 0, open_bit: 0 });
      gen.put(0, -59, 6, 'iron_door', { 'minecraft:cardinal_direction': 'west', upper_block_bit: 1, open_bit: 0 });
      gen.put(0, -60, 5, 'wooden_door', { 'minecraft:cardinal_direction': 'west', upper_block_bit: 0, open_bit: 0 });
      gen.put(0, -59, 5, 'wooden_door', { 'minecraft:cardinal_direction': 'west', upper_block_bit: 1, open_bit: 0 });
      if (opener === 'button') gen.put(1, -59, 7, 'stone_button', { facing_direction: 3, button_pressed_bit: 0 });
      else gen.put(-1, -60, 7, 'lever', { lever_direction: 'south', open_bit: 0 });
      return gen;
    };
    // the wooden door would be opened from inside the iron doorway, which shuts after the button's pulse
    expect(findPath(new NavGrid(make('button')), OUTSIDE, { type: 'block', p: INSIDE }, IRON).status).not.toBe('found');
    const r = findPath(new NavGrid(make('lever')), OUTSIDE, { type: 'block', p: INSIDE }, IRON);
    expect(r.status).toBe('found');
    expect(uses(r.path).map((u) => openerOf(u)?.kind ?? 'hand')).toEqual(['lever', 'hand']);
  });

  it('an iron trapdoor over a ladder with a lever beside it: down from the platform and up from the room; a button is no opener of a hatch', () => {
    const gen = hatchWorld();
    const down = findPath(new NavGrid(gen), PLATFORM, { type: 'block', p: ROOM }, IRON);
    expect(down.status).toBe('found');
    expect(uses(down.path)).toEqual([{ ...HATCH, by: { ...HATCH_LEVER, kind: 'lever', name: 'lever' } }]);
    const up = findPath(new NavGrid(gen), ROOM, { type: 'block', p: PLATFORM }, IRON);
    expect(up.status).toBe('found');
    expect(uses(up.path).map((u) => openerOf(u)?.kind)).toEqual(['lever']);
    const button = hatchWorld();
    button.put(HATCH_LEVER.x, HATCH_LEVER.y, HATCH_LEVER.z, 'stone_button', { facing_direction: 1, button_pressed_bit: 0 });
    expect(findPath(new NavGrid(button), PLATFORM, { type: 'block', p: ROOM }, IRON).status).not.toBe('found');
    expect(findPath(new NavGrid(gen), PLATFORM, { type: 'block', p: ROOM }, { allowOpen: true }).status).not.toBe('found');
  });
});

// ---- closed loops ----------------------------------------------------------------------------------

/** the iron trapdoor world (nav-trapdoor.test.ts 'B'): a ladder in column (0, -3) up to the roof hole, the hatch on it. */
const HATCH = { x: 0, y: -53, z: -3 };
const HATCH_LEVER = { x: 1, y: -53, z: -3 }; // on the roof beside the hatch
const PLATFORM = { x: 2, y: -53, z: 2 };
const ROOM = { x: 2, y: -60, z: 2 };
function hatchWorld(): GenWorld {
  const gen = flatGen({ x: -16, y: -64, z: -16 }, { x: 32, y: 24, z: 32 });
  gen.fill({ x: -4, y: -60, z: -4 }, { x: 4, y: -54, z: 4 }, 'stone');
  gen.fill({ x: -3, y: -60, z: -3 }, { x: 3, y: -55, z: 3 }, 'air');
  gen.fill({ x: 0, y: -60, z: -3 }, { x: 0, y: -54, z: -3 }, 'ladder', { facing_direction: 3 });
  gen.put(HATCH.x, HATCH.y, HATCH.z, 'iron_trapdoor', { direction: 3, open_bit: 0, upside_down_bit: 0 });
  gen.put(HATCH_LEVER.x, HATCH_LEVER.y, HATCH_LEVER.z, 'lever', { lever_direction: 'up_east_west', open_bit: 0 });
  return gen;
}

interface Wire {
  opener: Vec3;
  /** the door's lower half / the hatch it drives. */
  door: Vec3;
}

const key = (p: Vec3) => `${p.x},${p.y},${p.z}`;
const bitOf = (v: unknown) => Number(v ?? 0) === 1;

/** a small redstone model on a GenWorld (see the header); `use` is the fake UseSkill. */
class Redstone {
  t = 0;
  /** the tick a pressed button lets go. */
  private readonly until = new Map<string, number>();
  /** the tick a plate lets go after the body left it. */
  private readonly plateUntil = new Map<string, number>();
  readonly log: string[] = [];
  /** ticks a door was shut with the body in its cells after it had opened. */
  shutOnBody = 0;
  private opened = new Set<string>();

  readonly gen: GenWorld;
  readonly wires: readonly Wire[];
  readonly loop: InputLoop;
  readonly pulse: number;
  /** Track DR2: ticks from the power's change to the door's (a server sends the plate's update before the door's). */
  readonly lag: number;
  private readonly due = new Map<string, { want: boolean; at: number }>();

  constructor(gen: GenWorld, wires: readonly Wire[], loop: InputLoop, pulse = 20, lag = 0) {
    this.gen = gen;
    this.wires = wires;
    this.loop = loop;
    this.pulse = pulse;
    this.lag = lag;
  }

  private powered(door: Vec3): boolean {
    for (const w of this.wires) {
      if (key(w.door) !== key(door)) continue;
      const b = this.gen.blockAt(w.opener.x, w.opener.y, w.opener.z)!;
      if (b.name === 'lever' && bitOf(b.states.open_bit)) return true;
      if (b.name.endsWith('_button') && bitOf(b.states.button_pressed_bit)) return true;
      if (b.name.endsWith('_pressure_plate') && Number(b.states.redstone_signal ?? 0) > 0) return true;
    }
    return false;
  }

  private update(): void {
    for (const [k, t] of this.until) {
      if (this.t < t) continue;
      this.until.delete(k);
      const [x, y, z] = k.split(',').map(Number) as [number, number, number];
      const b = this.gen.blockAt(x, y, z)!;
      this.gen.set(x, y, z, b.name, { ...b.states, button_pressed_bit: 0 });
    }
    const pos = this.loop.state.pos;
    const feet = { x: Math.floor(pos.x), y: Math.floor(pos.y + 1e-3), z: Math.floor(pos.z) };
    for (const w of this.wires) {
      const b = this.gen.blockAt(w.opener.x, w.opener.y, w.opener.z)!;
      if (!b.name.endsWith('_pressure_plate')) continue;
      const k = key(w.opener);
      if (key(feet) === k) this.plateUntil.set(k, this.t + this.pulse);
      const on = (this.plateUntil.get(k) ?? -1) > this.t;
      if (on !== Number(b.states.redstone_signal ?? 0) > 0) this.gen.set(w.opener.x, w.opener.y, w.opener.z, b.name, { ...b.states, redstone_signal: on ? 15 : 0 });
    }
    for (const door of new Set(this.wires.map((w) => key(w.door)))) {
      const [x, y, z] = door.split(',').map(Number) as [number, number, number];
      const b = this.gen.blockAt(x, y, z)!;
      const want = this.powered({ x, y, z });
      if (want === bitOf(b.states.open_bit)) this.due.delete(door);
      let d = this.due.get(door);
      if (want !== bitOf(b.states.open_bit) && d?.want !== want) this.due.set(door, (d = { want, at: this.t + this.lag }));
      if (want !== bitOf(b.states.open_bit) && d && this.t >= d.at) {
        this.due.delete(door);
        this.gen.set(x, y, z, b.name, { ...b.states, open_bit: want ? 1 : 0 });
        this.log.push(`${b.name} ${door} ${want ? 'opens' : 'shuts'} at ${this.t}`);
        if (want) this.opened.add(door);
      }
      // the body's box (0.6 wide) in the door's column, the door shut after it had opened
      const inCells = Math.abs(pos.x - (x + 0.5)) < 0.8 && Math.abs(pos.z - (z + 0.5)) < 0.8 && pos.y < y + 2 && pos.y + 1.8 > y;
      if (!want && this.opened.has(door) && inCells) this.shutOnBody++;
    }
  }

  tick(): void {
    this.t++;
    this.update();
  }

  readonly actions = (): NavActions => ({
    useBlock: async (p) => {
      const b = this.gen.blockAt(p.x, p.y, p.z)!;
      if (b.name === 'iron_door' || b.name === 'iron_trapdoor') return { ok: false, reason: 'not_usable' };
      await this.loop.waitTicks(2); // the server's answer
      if (b.name.endsWith('_button')) {
        if (bitOf(b.states.button_pressed_bit)) return { ok: false, reason: 'already_pressed' };
        this.log.push(`press ${key(p)} at ${this.t}`);
        this.gen.set(p.x, p.y, p.z, b.name, { ...b.states, button_pressed_bit: 1 });
        this.until.set(key(p), this.t + this.pulse);
      } else {
        const open = bitOf(b.states.open_bit) ? 0 : 1;
        this.log.push(`${b.name === 'lever' ? 'lever' : 'use'} ${key(p)} -> ${open ? 'on' : 'off'}`);
        this.gen.set(p.x, p.y, p.z, b.name, { ...b.states, open_bit: open });
      }
      this.update();
      return { ok: true };
    },
  });
}

async function drive(gen: GenWorld, start: Vec3, goal: NavGoal, wires: readonly Wire[], o: { goto?: GotoOptions; iron?: boolean; pulse?: number; lag?: number; maxTicks?: number } = {}) {
  const { conn, loop } = harness(start);
  const red = new Redstone(gen, wires, loop, o.pulse, o.lag);
  const lines: string[] = [];
  const line = (m: string) => void lines.push(m);
  const skills = new BotSkills({ loop, world: fakeWorld(gen), actions: red.actions(), logger: { debug: () => {}, info: line, warn: line, error: line } });
  if (o.iron !== undefined) skills.nav.ironDoors = () => o.iron!;
  conn.tick(3);
  let result: SkillResult | undefined;
  const p = skills.goto(goal, o.goto).then((r) => (result = r));
  let t = 0;
  while (skills.nav.busy && t < (o.maxTicks ?? 2000)) {
    red.tick();
    conn.tick();
    await flush();
    t++;
  }
  skills.cancel();
  await p;
  return { result, pos: loop.state.pos, red, lines, rep: skills.status().lastGoto!, ticks: t };
}

describe('closed loop: iron doors (Track DR1)', () => {
  for (const [name, pulse] of [['stone_button', 20], ['wooden_button', 30]] as const) {
    it(`a ${name} outside: pressed, the walk goes through at once and is past the door before it shuts (${pulse} ticks)`, async () => {
      const gen = room();
      gen.put(BUTTON_OUT.x, BUTTON_OUT.y, BUTTON_OUT.z, name, { facing_direction: 3, button_pressed_bit: 0 });
      const run = await drive(gen, { x: 0.5, y: -60, z: 9.5 }, { type: 'block', p: INSIDE }, [{ opener: BUTTON_OUT, door: DOOR }], { pulse });
      expect(run.result, [...run.red.log, ...run.lines].join('\n')).toEqual({ ok: true });
      expect(run.red.log.filter((l) => l.startsWith('press'))).toHaveLength(1);
      expect(run.red.log.some((l) => l.includes('shuts'))).toBe(true); // the pulse ended during the walk
      expect(run.red.shutOnBody).toBe(0); // never shut on the body: no stop in the doorway
      expect(run.rep.actions).toMatchObject({ use: 1, failed: 0 });
    });
  }

  it('a lever outside: flipped on, walked through, flipped back from inside (the door shut again)', async () => {
    const gen = room();
    gen.put(LEVER_OUT.x, LEVER_OUT.y, LEVER_OUT.z, 'lever', { lever_direction: 'south', open_bit: 0 });
    const run = await drive(gen, { x: 0.5, y: -60, z: 9.5 }, { type: 'block', p: INSIDE }, [{ opener: LEVER_OUT, door: DOOR }]);
    expect(run.result, [...run.red.log, ...run.lines].join('\n')).toEqual({ ok: true });
    expect(run.red.log.filter((l) => l.startsWith('lever'))).toEqual(['lever -1,-60,6 -> on', 'lever -1,-60,6 -> off']);
    expect(gen.blockAt(LEVER_OUT.x, LEVER_OUT.y, LEVER_OUT.z)?.states.open_bit).toBe(0);
    expect(gen.blockAt(DOOR.x, DOOR.y, DOOR.z)?.states.open_bit).toBe(0);
    expect(run.rep.actions).toMatchObject({ use: 1, close: 1, failed: 0 });
    expect(run.lines.some((l) => l.includes('left on'))).toBe(false);
  });

  it('a lever the walk did not flip is never flipped: the door it holds open is walked through, the lever left on', async () => {
    const gen = room();
    gen.put(LEVER_OUT.x, LEVER_OUT.y, LEVER_OUT.z, 'lever', { lever_direction: 'south', open_bit: 1 });
    gen.put(DOOR.x, DOOR.y, DOOR.z, 'iron_door', { 'minecraft:cardinal_direction': 'west', upper_block_bit: 0, open_bit: 1 });
    const run = await drive(gen, { x: 0.5, y: -60, z: 9.5 }, { type: 'block', p: INSIDE }, [{ opener: LEVER_OUT, door: DOOR }]);
    expect(run.result).toEqual({ ok: true });
    expect(run.red.log).toEqual([]);
    expect(gen.blockAt(LEVER_OUT.x, LEVER_OUT.y, LEVER_OUT.z)?.states.open_bit).toBe(1);
  });

  it('pressure plates: stepped on in front of the door (no click), and the way back out over the inner plate', async () => {
    const gen = room();
    gen.put(PLATE_OUT.x, PLATE_OUT.y, PLATE_OUT.z, 'stone_pressure_plate', { redstone_signal: 0 });
    gen.put(PLATE_IN.x, PLATE_IN.y, PLATE_IN.z, 'stone_pressure_plate', { redstone_signal: 0 });
    const wires = [
      { opener: PLATE_OUT, door: DOOR },
      { opener: PLATE_IN, door: DOOR },
    ];
    const inn = await drive(gen, { x: 0.5, y: -60, z: 9.5 }, { type: 'block', p: INSIDE }, wires);
    expect(inn.result, [...inn.red.log, ...inn.lines].join('\n')).toEqual({ ok: true });
    expect(inn.red.log.filter((l) => l.startsWith('press') || l.startsWith('use') || l.startsWith('lever'))).toEqual([]);
    expect(inn.red.shutOnBody).toBe(0);
    const out = await drive(gen, { x: 0.5, y: -60, z: 0.5 }, { type: 'block', p: OUTSIDE }, wires);
    expect(out.result, [...out.red.log, ...out.lines].join('\n')).toEqual({ ok: true });
    expect(out.red.log.some((l) => l.includes('opens'))).toBe(true);
    expect(out.red.shutOnBody).toBe(0);
    expect(Math.hypot(out.pos.x - 0.5, out.pos.z - 9.5)).toBeLessThan(0.5);
  });

  it('plates whose door opens 2 ticks after the plate (as on a server): in and out with no plan that finds no way', async () => {
    const gen = room();
    gen.put(PLATE_OUT.x, PLATE_OUT.y, PLATE_OUT.z, 'stone_pressure_plate', { redstone_signal: 0 });
    gen.put(PLATE_IN.x, PLATE_IN.y, PLATE_IN.z, 'stone_pressure_plate', { redstone_signal: 0 });
    const wires = [
      { opener: PLATE_OUT, door: DOOR },
      { opener: PLATE_IN, door: DOOR },
    ];
    for (const [start, goal] of [
      [{ x: 0.5, y: -60, z: 9.5 }, INSIDE],
      [{ x: 0.5, y: -60, z: 0.5 }, OUTSIDE],
    ] as const) {
      const run = await drive(gen, start, { type: 'block', p: goal }, wires, { lag: 2 });
      const all = [...run.red.log, ...run.lines].join('\n');
      expect(run.result, all).toEqual({ ok: true });
      expect(run.lines.filter((l) => l.includes(' none, ')), all).toEqual([]);
      expect(run.red.shutOnBody).toBe(0);
    }
  });

  it('a button only inside: a wall from outside, unreachable, nothing pressed', async () => {
    const gen = room();
    gen.put(BUTTON_IN.x, BUTTON_IN.y, BUTTON_IN.z, 'stone_button', { facing_direction: 2, button_pressed_bit: 0 });
    const run = await drive(gen, { x: 0.5, y: -60, z: 9.5 }, { type: 'block', p: INSIDE }, [{ opener: BUTTON_IN, door: DOOR }]);
    expect(run.result).toEqual({ ok: false, reason: 'unreachable' });
    expect(run.red.log).toEqual([]);
  });

  it('ironDoors off: the door with its button is a wall', async () => {
    const gen = room();
    gen.put(BUTTON_OUT.x, BUTTON_OUT.y, BUTTON_OUT.z, 'stone_button', { facing_direction: 3, button_pressed_bit: 0 });
    const run = await drive(gen, { x: 0.5, y: -60, z: 9.5 }, { type: 'block', p: INSIDE }, [{ opener: BUTTON_OUT, door: DOOR }], { iron: false });
    expect(run.result).toEqual({ ok: false, reason: 'unreachable' });
    expect(run.red.log).toEqual([]);
  });

  it('a lever that drives another door: the door stays shut, the lever goes back, the walk goes round through the wooden door', async () => {
    const gen = room();
    gen.put(LEVER_OUT.x, LEVER_OUT.y, LEVER_OUT.z, 'lever', { lever_direction: 'south', open_bit: 0 });
    // a wooden door in the west wall (closed panel on its east edge: in the way of a walk along x)
    gen.put(-4, -60, 0, 'wooden_door', { 'minecraft:cardinal_direction': 'north', upper_block_bit: 0, open_bit: 0 });
    gen.put(-4, -59, 0, 'wooden_door', { 'minecraft:cardinal_direction': 'north', upper_block_bit: 1, open_bit: 0 });
    const elsewhere = { x: 10, y: -60, z: 10 };
    gen.put(elsewhere.x, elsewhere.y, elsewhere.z, 'iron_door', { 'minecraft:cardinal_direction': 'west', upper_block_bit: 0, open_bit: 0 });
    // the walk from the door's front (so the iron door is the shortest way)
    const run = await drive(gen, { x: 0.5, y: -60, z: 7.5 }, { type: 'block', p: { x: 0, y: -60, z: 3 } }, [{ opener: LEVER_OUT, door: elsewhere }]);
    expect(run.result, [...run.red.log, ...run.lines].join('\n')).toEqual({ ok: true });
    expect(run.red.log.filter((l) => l.startsWith('lever'))).toEqual(['lever -1,-60,6 -> on', 'lever -1,-60,6 -> off']);
    expect(run.red.log.some((l) => l.startsWith('use -4,-60,0'))).toBe(true); // through the wooden door
    expect(gen.blockAt(DOOR.x, DOOR.y, DOOR.z)?.states.open_bit).toBe(0);
    expect(gen.blockAt(LEVER_OUT.x, LEVER_OUT.y, LEVER_OUT.z)?.states.open_bit).toBe(0);
    expect(run.lines.some((l) => l.includes('iron_door (0, -60, 5) stayed shut after the lever (-1, -60, 6): a wall'))).toBe(true);
  });

  it('an iron trapdoor with its lever: down from the platform and up again, the lever flipped back each time', async () => {
    const gen = hatchWorld();
    const wires = [{ opener: HATCH_LEVER, door: HATCH }];
    const down = await drive(gen, { x: 2.5, y: -53, z: 2.5 }, { type: 'block', p: ROOM }, wires);
    expect(down.result, [...down.red.log, ...down.lines].join('\n')).toEqual({ ok: true });
    expect(down.red.log.filter((l) => l.startsWith('lever'))).toEqual(['lever 1,-53,-3 -> on', 'lever 1,-53,-3 -> off']);
    expect(Math.abs(down.pos.y + 60)).toBeLessThan(1e-6);
    const up = await drive(gen, { x: 2.5, y: -60, z: 2.5 }, { type: 'block', p: PLATFORM }, wires);
    expect(up.result, [...up.red.log, ...up.lines].join('\n')).toEqual({ ok: true });
    expect(up.red.log.filter((l) => l.startsWith('lever'))).toEqual(['lever 1,-53,-3 -> on', 'lever 1,-53,-3 -> off']);
    expect(Math.abs(up.pos.y + 53)).toBeLessThan(1e-6);
    expect(gen.blockAt(HATCH.x, HATCH.y, HATCH.z)?.states.open_bit).toBe(0);
  });

  it('a hatch dropped through into water: its lever cannot go back from the water, a line says it stays on', async () => {
    const gen = hatchWorld();
    gen.fill({ x: 0, y: -60, z: -3 }, { x: 0, y: -54, z: -3 }, 'air'); // no ladder: a fall
    gen.fill({ x: -1, y: -61, z: -3 }, { x: 1, y: -60, z: -2 }, 'water');
    const run = await drive(gen, { x: 2.5, y: -53, z: 2.5 }, { type: 'block', p: ROOM }, [{ opener: HATCH_LEVER, door: HATCH }]);
    expect(run.result, [...run.red.log, ...run.lines].join('\n')).toEqual({ ok: true });
    expect(run.red.log.filter((l) => l.startsWith('lever'))).toEqual(['lever 1,-53,-3 -> on']);
    expect(run.lines.filter((l) => l.includes('left on'))).toEqual(['goto: lever (1, -53, -3) left on (the body swims where it would be flipped back)']);
  });
});

// ---- Track DR2: a door that opens only from the far side, said at once ------------------------------

/**
 * the room roofed and floored in stone bricks (a built block: the dig way digs natural terrain only), so the iron door
 * is its only way: x -4..4, y -61..-57, z -4..5, the inside x -3..3, y -60..-58, z -3..4.
 */
function shutRoom(): GenWorld {
  const gen = flatGen({ x: -16, y: -64, z: -16 }, { x: 32, y: 24, z: 32 });
  gen.fill({ x: -4, y: -61, z: -4 }, { x: 4, y: -57, z: 5 }, 'stone_bricks');
  gen.fill({ x: -3, y: -60, z: -3 }, { x: 3, y: -58, z: 4 }, 'air');
  gen.put(0, -60, 5, 'iron_door', { 'minecraft:cardinal_direction': 'west', upper_block_bit: 0, open_bit: 0 });
  gen.put(0, -59, 5, 'iron_door', { 'minecraft:cardinal_direction': 'west', upper_block_bit: 1, open_bit: 0 });
  return gen;
}

/** the `!goto` command's options (chat/commands-nav.ts). */
const BANG_GOTO: GotoOptions = { explain: true, beside: true, besideDig: false };

describe('closed loop: an iron door that opens only from the far side (Track DR2)', () => {
  it('a button only inside: `the iron door at 0 -60 5 opens only from the other side` within a second, no "why" search', async () => {
    const gen = shutRoom();
    gen.put(BUTTON_IN.x, BUTTON_IN.y, BUTTON_IN.z, 'stone_button', { facing_direction: 2, button_pressed_bit: 0 });
    const run = await drive(gen, { x: 0.5, y: -60, z: 9.5 }, { type: 'block', p: INSIDE }, [{ opener: BUTTON_IN, door: DOOR }], { goto: BANG_GOTO });
    const all = [...run.red.log, ...run.lines].join('\n');
    expect(run.result, all).toEqual({ ok: false, reason: 'unreachable', cause: 'door', note: 'the iron door at 0 -60 5 opens only from the other side' });
    expect(run.ticks, all).toBeLessThan(20);
    expect(run.red.log).toEqual([]);
  });

  it('shut in: the body inside, the button only outside: the same words from the inside', async () => {
    const gen = shutRoom();
    gen.put(BUTTON_OUT.x, BUTTON_OUT.y, BUTTON_OUT.z, 'stone_button', { facing_direction: 3, button_pressed_bit: 0 });
    const run = await drive(gen, { x: 0.5, y: -60, z: 0.5 }, { type: 'block', p: OUTSIDE }, [{ opener: BUTTON_OUT, door: DOOR }], { goto: BANG_GOTO });
    // (Track RF61: the body's own pocket: shut in, with the door's words for every job from there)
    expect(run.result).toEqual({ ok: false, reason: 'unreachable', cause: 'door', note: 'the iron door at 0 -60 5 opens only from the other side', shut: 56, shutDoor: 'the iron door at 0 -60 5 opens only from the other side' });
    expect(run.ticks).toBeLessThan(20);
  });

  it("Track RF61 (Realm check 57): every goto from inside is shut in with the door's words: a job's plain goto (the get's take) and a digging walk (the scan's); from outside none", async () => {
    // (on the Realm: `!goto` named the door, the scan's walk said `no way out without digging`, the get's take carried no
    // `shut` and went on to `!mine sand`)
    for (const goto of [undefined, { digWay: true } as GotoOptions, { allowBreak: true } as GotoOptions]) {
      const gen = shutRoom();
      gen.put(BUTTON_OUT.x, BUTTON_OUT.y, BUTTON_OUT.z, 'stone_button', { facing_direction: 3, button_pressed_bit: 0 });
      const run = await drive(gen, { x: 0.5, y: -60, z: 0.5 }, { type: 'block', p: { x: 0, y: -60, z: 12 } }, [{ opener: BUTTON_OUT, door: DOOR }], { ...(goto ? { goto } : {}), maxTicks: 6000 });
      const all = [...run.red.log, ...run.lines].join('\n');
      expect(run.result, `${JSON.stringify(goto)}\n${all}`).toMatchObject({ ok: false, reason: 'unreachable', shut: 56, shutDoor: 'the iron door at 0 -60 5 opens only from the other side' });
      expect(run.red.log).toEqual([]);
    }
    // the goal's pocket, the body outside: no shut (as before)
    const inner = shutRoom();
    inner.put(BUTTON_IN.x, BUTTON_IN.y, BUTTON_IN.z, 'stone_button', { facing_direction: 2, button_pressed_bit: 0 });
    const out = await drive(inner, { x: 0.5, y: -60, z: 9.5 }, { type: 'block', p: INSIDE }, [{ opener: BUTTON_IN, door: DOOR }]);
    expect(out.result?.ok).toBe(false);
    expect(out.result).not.toHaveProperty('shut');
    expect(out.result).not.toHaveProperty('shutDoor');
  });

  it('no opener on either side: the door has none on this side', async () => {
    const run = await drive(shutRoom(), { x: 0.5, y: -60, z: 9.5 }, { type: 'block', p: INSIDE }, [], { goto: BANG_GOTO });
    expect(run.result).toEqual({ ok: false, reason: 'unreachable', cause: 'door', note: 'the iron door at 0 -60 5 has no button, lever or plate on this side' });
  });

  it('other cases keep their words: an opener outside is walked through; a room with no door is no door cause; nor iron doors off', async () => {
    const open = shutRoom();
    open.put(BUTTON_OUT.x, BUTTON_OUT.y, BUTTON_OUT.z, 'stone_button', { facing_direction: 3, button_pressed_bit: 0 });
    const walked = await drive(open, { x: 0.5, y: -60, z: 9.5 }, { type: 'block', p: INSIDE }, [{ opener: BUTTON_OUT, door: DOOR }], { goto: BANG_GOTO });
    expect(walked.result).toEqual({ ok: true });
    const walled = shutRoom();
    walled.fill({ x: 0, y: -60, z: 5 }, { x: 0, y: -59, z: 5 }, 'stone_bricks');
    const world = await drive(walled, { x: 0.5, y: -60, z: 9.5 }, { type: 'block', p: INSIDE }, [], { goto: BANG_GOTO, maxTicks: 4000 });
    expect(world.result?.ok).toBe(false);
    expect((world.result as { cause?: string } | undefined)?.cause).not.toBe('door');
    const off = await drive(shutRoom(), { x: 0.5, y: -60, z: 9.5 }, { type: 'block', p: INSIDE }, [], { goto: BANG_GOTO, iron: false, maxTicks: 4000 });
    expect(off.result?.ok).toBe(false);
    expect((off.result as { cause?: string } | undefined)?.cause).not.toBe('door');
  });
});

describe('reach.ts ironDoorPocket (Track DR2)', () => {
  const rules = { allowGravityAbove: false };
  it('the room shut by its door: the door and the side its opener is on; a digging goto, the door open, natural walls or an opener outside: no claim', () => {
    const gen = shutRoom();
    gen.put(BUTTON_IN.x, BUTTON_IN.y, BUTTON_IN.z, 'stone_button', { facing_direction: 2, button_pressed_bit: 0 });
    const goal: NavGoal = { type: 'block', p: INSIDE };
    expect(ironDoorPocket(new NavGrid(gen), goal, OUTSIDE, rules, false)).toEqual({ ...DOOR, otherSide: true });
    // a goto that digs breaks no built block either
    expect(ironDoorPocket(new NavGrid(gen), goal, OUTSIDE, rules, true)).toEqual({ ...DOOR, otherSide: true });
    // from inside out the button is on the walk's side: no claim
    expect(ironDoorPocket(new NavGrid(gen), { type: 'block', p: OUTSIDE }, INSIDE, rules, false)).toBeUndefined();
    // the door open: no pocket
    const opened = shutRoom();
    opened.put(0, -60, 5, 'iron_door', { 'minecraft:cardinal_direction': 'west', upper_block_bit: 0, open_bit: 1 });
    expect(ironDoorPocket(new NavGrid(opened), goal, OUTSIDE, rules, false)).toBeUndefined();
    // walls of stone (natural terrain: the dig way digs it): no claim
    const natural = room();
    natural.fill({ x: -4, y: -57, z: -4 }, { x: 4, y: -57, z: 5 }, 'stone');
    expect(ironDoorPocket(new NavGrid(natural), goal, OUTSIDE, rules, false)).toBeUndefined();
    expect(ironDoorPocket(new NavGrid(natural), goal, OUTSIDE, rules, true)).toBeUndefined();
    // an opener outside: the planner's matter
    gen.put(LEVER_OUT.x, LEVER_OUT.y, LEVER_OUT.z, 'lever', { lever_direction: 'south', open_bit: 0 });
    expect(ironDoorPocket(new NavGrid(gen), goal, OUTSIDE, rules, false)).toBeUndefined();
  });
});
