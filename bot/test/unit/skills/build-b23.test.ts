// decision 0167, docs/build.md "Shulker boxes" and "Room at home": a build never loses what it carries. A box is set
// down only where its drop stays in reach; a pickup is a pickup only when the inventory gained the box; a box not
// picked up is looked for where its drop fell and, given up, is an alert with what it held; the runner on a column top
// or a strip at height walks down before box work; the scaffold still standing is kept from other walks' digs; a round
// short of room at home puts full boxes' stacks, whole boxes and worn spare tools into the chests (room.ts).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { BuildController, type BuildHost } from '../../../src/chat/commands-build.ts';
import { silentLogger } from '../../../src/log.ts';
import { BuildProgress } from '../../../src/skills/build/progress.ts';
import { boxStacks, spareTools, wholeBoxes, type RoomBox } from '../../../src/skills/build/room.ts';
import { type Plan } from '../../../src/skills/build/plan.ts';
import { BuildRunner, type RunnerSupply } from '../../../src/skills/build/runner.ts';
import type { Cell } from '../../../src/skills/build/types.ts';
import { isShulkerBox } from '../../../src/skills/container/chest.ts';
import { cellKey } from '../../../src/skills/nav/grid.ts';
import { MIN_Y, V, Vox } from '../../../src/skills/nav/bench/vox.ts';
import type { BenchWorld } from '../../../src/skills/nav/bench/worlds.ts';
import { BOX_DROP_FALL, BOX_HIGH, boxDropSafe, BoxOps, MAX_FETCH_TRIES } from '../../../src/skills/supply/boxes.ts';
import { ProcessManager } from '../../../src/tasks/process/manager.ts';
import type { Vec3 } from '../../../src/world/types.ts';
import { FakeBot, FakeInventory, FlatWorld } from './build-fakes.ts';
import { block, fakeHome, item, nbt } from './home-fakes.ts';
import { runPair } from './reach-sim.ts';

const never = () => false;
const stacks = (name: string, n: number, count = 64) => Array.from({ length: n }, () => ({ name, count }));
const solid = (name = 'stone') => ({ name, boxes: [[0, 0, 0, 1, 1, 1]] as const });
const air = { name: 'air', boxes: [] as const };

/** A world of solid cells by key over air (y < floor: stone). */
function world(cells: Iterable<Vec3>, floor = -100) {
  const set = new Set([...cells].map((c) => `${c.x},${c.y},${c.z}`));
  return (p: Vec3) => (set.has(`${p.x},${p.y},${p.z}`) || p.y < floor ? solid() : air);
}

describe('boxDropSafe (decision 0167): a box only where its drop stays in reach', () => {
  it('flat ground: yes; a column top or a 1-wide strip at height: no; the middle of a platform at height: yes', () => {
    const ground = world([], 0);
    expect(boxDropSafe(ground, { x: 0, y: 0, z: 0 })).toBe(true);
    const column = world([{ x: 0, y: 19, z: 0 }], 0);
    expect(boxDropSafe(column, { x: 0, y: 20, z: 0 })).toBe(false);
    const strip = world(Array.from({ length: 11 }, (_, i) => ({ x: i - 5, y: 19, z: 0 })), 0);
    expect(boxDropSafe(strip, { x: 1, y: 20, z: 0 })).toBe(false);
    const plat: Vec3[] = [];
    for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) plat.push({ x, y: 19, z });
    const p = world(plat, 0);
    expect(boxDropSafe(p, { x: 0, y: 20, z: 0 })).toBe(true);
    expect(boxDropSafe(p, { x: 2, y: 20, z: 0 })).toBe(false); // on its edge
  });

  it(`a wall beside counts; a step down of ${BOX_DROP_FALL} is in reach, one more is not; water and unloaded cells are not`, () => {
    // a ledge whose outer side is BOX_DROP_FALL down
    const ledge = (fall: number) => (p: Vec3) => (p.x <= 0 ? (p.y < 10 ? solid() : air) : p.y < 10 - fall ? solid() : air);
    expect(boxDropSafe(ledge(BOX_DROP_FALL), { x: 0, y: 10, z: 0 })).toBe(true);
    expect(boxDropSafe(ledge(BOX_DROP_FALL + 1), { x: 0, y: 10, z: 0 })).toBe(false);
    const walled = (p: Vec3) => (p.y < 10 && p.x === 0 && p.z === 0 ? solid() : p.y === 10 && !(p.x === 0 && p.z === 0) ? solid() : air);
    expect(boxDropSafe(walled, { x: 0, y: 10, z: 0 })).toBe(true); // a column top walled in on all sides
    const wet = (p: Vec3) => (p.y < 0 ? solid() : p.y === 0 && p.x === 1 && p.z === 0 ? { name: 'water', boxes: [] } : air);
    expect(boxDropSafe(wet, { x: 0, y: 0, z: 0 })).toBe(false);
    const unloaded = (p: Vec3) => (p.x === 1 ? undefined : p.y < 0 ? solid() : air);
    expect(boxDropSafe(unloaded, { x: 0, y: 0, z: 0 })).toBe(false);
  });

  it('BoxOps.place on a strip at height refuses with why; on a platform it places', async () => {
    for (const [wide, ok] of [[0, false], [3, true]] as const) {
      const h = fakeHome({ containers: {}, inv: [item('undyed_shulker_box', 1)], invRaws: [nbt(stacks('cobblestone', 3))] });
      h.setPos({ x: 0.5, y: 10, z: 0.5 });
      const up = (p: Vec3) => (p.y === 9 && Math.abs(p.x) <= 5 && Math.abs(p.z) <= wide ? block('stone') : h.blockAt(p));
      const ops = new BoxOps({ state: h.logistics.boxes.state, skills: h.logistics.skillsForBoxes(), inventory: h.inventory, blockAt: up, position: h.position, keepName: () => 'bot_loot', selectHotbar: h.select });
      const r = await ops.place(0, never);
      if (ok) expect('at' in r).toBe(true);
      else expect(r).toEqual({ reason: `no free cell for the box next to the bot (${BOX_HIGH})`, slot: 0 });
    }
  });
});

describe('the truth of a pickup (decision 0167)', () => {
  /** A box standing at 2 0 0 (cobblestone), the bot carrying two more; collect moves a carried box to slot 5 and gains none. */
  function moved() {
    const h = fakeHome({ containers: { '2,0,0': { kind: 'red_shulker_box', items: [item('cobblestone', 64)] } }, inv: [item('undyed_shulker_box', 1), item('blue_shulker_box', 1)] });
    const skills = h.logistics.skillsForBoxes();
    let drops: Vec3[] = [];
    const lines: string[] = [];
    const ops = new BoxOps({
      state: h.logistics.boxes.state,
      skills: {
        ...skills,
        collect: async (...a: Parameters<typeof skills.collect>) => {
          // a keeper move or a resync while the pickup runs: a carried box changes slots
          if (h.inv[1] && !h.inv[5]) {
            h.inv[5] = h.inv[1];
            h.invRaws[5] = h.invRaws[1];
            h.inv[1] = null;
            h.invRaws[1] = undefined;
          }
          return skills.collect(...a);
        },
      },
      inventory: h.inventory,
      blockAt: h.blockAt,
      position: h.position,
      keepName: () => 'bot_loot',
      boxDrops: () => drops,
      log: { ...silentLogger, info: (m: string) => lines.push(m), warn: (m: string) => lines.push(m) },
    });
    return { h, ops, lines, setDrops: (d: Vec3[]) => (drops = d) };
  }

  it('a box that only moved between slots is no pickup: the box is left and looked for where its drop lies', async () => {
    const { h, ops, lines, setDrops } = moved();
    h.fail.pickup = true;
    const r = await ops.breakAndPickUp({ x: 2, y: 0, z: 0 }, never);
    expect(r).toBe('the box was not picked up again (left at 2 0 0)');
    expect(ops.leftBoxes).toEqual([{ x: 2, y: 0, z: 0 }]);
    // its drop lies 6 blocks off (fallen off the stand): the walk goes there, the pickup gains it
    h.fail.pickup = false;
    setDrops([{ x: 2.5, y: 0, z: 6.5 }]);
    expect(await ops.fetchLeft(never)).toBe(true);
    expect(h.calls.filter((c) => c.startsWith('goto'))).toEqual(['goto 2,0,6']);
    expect(lines.some((l) => l.includes('the box left at 2 0 0: picked up on the second try'))).toBe(true);
    expect(h.inv.filter((x) => x && isShulkerBox(x.name))).toHaveLength(3);
  });

  it('a box given up is told with what it held (BoxState.onLost)', async () => {
    const h = fakeHome({ containers: {}, inv: [item('undyed_shulker_box', 1)], invRaws: [nbt(stacks('cobblestone', 3))] });
    const ops = new BoxOps({ state: h.logistics.boxes.state, skills: h.logistics.skillsForBoxes(), inventory: h.inventory, blockAt: h.blockAt, position: h.position, keepName: () => 'bot_loot', selectHotbar: h.select });
    const lost: { at: Vec3; held: Readonly<Record<string, number>> | undefined }[] = [];
    ops.state.onLost = (at, held) => lost.push({ at, held });
    h.fail.pickup = true;
    const r = await ops.takeBack(0, { cobblestone: 64 }, { requests: 0 }, never);
    expect(r.taken).toEqual({ cobblestone: 64 });
    expect(ops.leftBoxes).toHaveLength(1);
    for (let i = 0; i < MAX_FETCH_TRIES + 1; i++) await ops.fetchLeft(never);
    expect(ops.leftBoxes).toEqual([]);
    expect(lost).toHaveLength(1);
    expect(lost[0]!.held).toEqual({ cobblestone: 128 });
  });
});

describe('room at home (room.ts)', () => {
  const tool = (name: string, damage: number, mending = false) => ({ name, count: 1, damage, ...(mending ? { enchants: [{ id: 26 }] } : {}) });

  it('spareTools: the worse of an item carried twice or more, never the best, never a Mending one, the most worn first', () => {
    const slots = [tool('netherite_pickaxe', 0), tool('netherite_pickaxe', 2020), tool('netherite_pickaxe', 1500), tool('netherite_pickaxe', 2000, true), tool('iron_axe', 200), { name: 'elytra', count: 1, damage: 400 }, { name: 'elytra', count: 1, damage: 10 }, { name: 'firework_rocket', count: 64 }];
    expect(spareTools(slots)).toEqual([1, 2]);
    expect(spareTools(slots, new Set([1]))).toEqual([2]);
    // two equal ones: neither is worse
    expect(spareTools([tool('iron_axe', 5), tool('iron_axe', 5)])).toEqual([]);
  });

  const box = (slot: number, contents: Record<string, number>, used: number, o: Partial<RoomBox> = {}): RoomBox => ({ slot, name: 'white_shulker_box', contents, used, named: false, ...o });
  const soon = (k: string) => k === 'blue_terracotta' || k === 'white_wool';

  it('wholeBoxes: a box with nothing the next sections place, the fullest first; never a named or an own box', () => {
    const boxes = [box(3, { netherite_scrap: 640 }, 10), box(4, { gunpowder: 1728 }, 27), box(5, { blue_terracotta: 64, gunpowder: 64 }, 2), box(6, {}, 0), box(7, { tnt: 64 }, 1, { named: true }), box(8, { tnt: 64 }, 1, { name: 'red_shulker_box' })];
    expect(wholeBoxes(boxes, soon, (n) => n === 'red_shulker_box')).toEqual([4, 3]);
  });

  it('boxStacks: a full box holding kinds placed soon and others: the others', () => {
    const boxes = [box(3, { blue_terracotta: 640, gunpowder: 1088 }, 27), box(4, { white_wool: 64 * 26, tnt: 64 }, 27), box(5, { blue_terracotta: 64, tnt: 64 }, 2), box(6, { gunpowder: 1728 }, 27)];
    expect(boxStacks(boxes, soon)).toEqual([
      { slot: 3, items: { gunpowder: 1088 } },
      { slot: 4, items: { tnt: 64 } },
    ]);
  });
});

describe('the runner up on the build walks down for box work (decision 0167)', () => {
  const F = -60;
  /** A strip 1 wide at feet F + 20 along x -3..3, a stair down along +x to the ground; a row to place on the ground. */
  function scene() {
    const w = new FlatWorld();
    for (let x = -3; x <= 3; x++) w.set({ x, y: F + 19, z: 0 }, 'stone');
    for (let k = 1; k <= 19; k++) for (let y = F; y <= F + 19 - k; y++) w.set({ x: 3 + k, y, z: 0 }, 'stone');
    const steps = [0, 1].map((i) => ({ op: 'place' as const, pos: { x: 2 + i, y: F, z: 6 }, name: 'stone_bricks', item: 'stone_bricks' }));
    const plan: Plan = { spec: { kind: 'file', label: 'row', places: steps.map((s) => ({ pos: s.pos, name: s.name })) }, steps, work: 2, already: 0, occupied: 0, skipped: [], scaffolds: 0, scaffoldPeak: 0, materials: { stone_bricks: 2 }, ms: 0 };
    const bot = new FakeBot(w, new FakeInventory({ dirt: 16 }), { x: 0.5, y: F + 20, z: 0.5 });
    return { w, plan, bot };
  }
  /** Boxes that refuse a cell (as BoxOps.place: no drop-safe cell) while the bot is more than 3 over the ground. */
  function supply(bot: FakeBot, dropOnTake?: Cell) {
    const calls: string[] = [];
    const left: Cell[] = [];
    let held = 64;
    const s: RunnerSupply = {
      carried: () => held,
      ensure: () => Promise.resolve({ ok: false, loose: 0, fromBoxes: 0 }),
      stow: () => Promise.resolve({ stowed: 0 }),
      contents: () => new Map([['stone_bricks', held]]),
      freeSlots: () => 30,
      takeMany: (want) => {
        if (bot.feet.y > F + 3) {
          calls.push(`take refused at y ${bot.feet.y - F}`);
          return Promise.resolve({ taken: {}, boxes: 0, reason: `no free cell for the box next to the bot (${BOX_HIGH})` });
        }
        const n = Math.min(want.stone_bricks ?? 0, held);
        held -= n;
        bot.inv.add('stone_bricks', n);
        calls.push(`take ${n} at y ${bot.feet.y - F}`);
        if (dropOnTake) left.push(dropOnTake); // the box's drop not picked up
        return Promise.resolve({ taken: { stone_bricks: n }, boxes: 1 });
      },
      outstanding: () => ({ standing: [], left: [...left] }),
      recover: () => {
        calls.push(`recover ${left.length} at y ${bot.feet.y - F}`);
        left.length = 0;
        return Promise.resolve();
      },
    };
    return { s, calls };
  }

  it('no cell where a drop stays in reach on the strip: it walks down the stair to the ground, then takes', async () => {
    const { plan, bot } = scene();
    const { s, calls } = supply(bot);
    const lines: string[] = [];
    const r = new BuildRunner(plan, { ...bot.deps(), supply: s, log: { ...silentLogger, info: (m: string) => lines.push(m) } });
    expect(await r.run()).toEqual({ state: 'done' });
    expect(calls.find((c) => c.startsWith('take'))).toBe('take refused at y 20');
    const took = calls.find((c) => c.startsWith('take 2'));
    expect(took).toBeDefined();
    expect(Number(took!.split(' ').at(-1))).toBeLessThanOrEqual(3);
    expect(lines.some((l) => l.includes('for a shulker box where its drop stays in reach: walking down to'))).toBe(true);
  });

  it('a box left on the ground after the box work is walked to and picked up before anything else', async () => {
    const { plan, bot } = scene();
    bot.feet = { x: 0.5, y: F, z: 3.5 };
    const { s, calls } = supply(bot, { x: 1, y: F, z: 2 });
    const r = new BuildRunner(plan, { ...bot.deps(), supply: s });
    expect(await r.run()).toEqual({ state: 'done' });
    // (the recover at the start finds none; the one right after the take walks to the box)
    expect(calls.slice(0, 3)).toEqual(['recover 0 at y 0', 'take 2 at y 0', 'recover 1 at y 0']);
  });
});

describe('the scaffold still standing is kept from other walks (decision 0167)', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'b23-kept-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  it('keptCells: the placed cells, the scaffold blocks out and the runs left hidden', () => {
    const file = join(tmp, 'p.json');
    const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 3, y: 3, z: 3 } };
    const p = new BuildProgress(file, { args: ['fill'], feet: { x: 0, y: 0, z: 0 }, label: 'b', kind: 'fill', box, total: 64, fetch: false });
    p.mark({ x: 1, y: 0, z: 1 });
    const gen = p.scaffoldGen;
    p.scaffold({ x: 5, y: 1, z: 5 }, true);
    p.keep({ x: 6, y: 0, z: 6 }, 2);
    expect(p.scaffoldGen).toBe(gen + 2);
    p.flush();
    const h = { world: new FlatWorld(), position: () => ({ x: 0, y: 0, z: 0 }), inventory: new FakeInventory(), throwawayMin: () => 16, scaffold: () => true, processes: new ProcessManager(), runner: () => undefined as never, dispatch: () => undefined, load: () => undefined as never, say: () => undefined, log: silentLogger, progressFile: () => file } as unknown as BuildHost;
    const kept = new BuildController(h).keptCells();
    for (const [x, y, z] of [[1, 0, 1], [5, 1, 5], [6, 0, 6], [6, 1, 6]] as const) expect(kept?.has(cellKey(x, y, z)), `${x} ${y} ${z}`).toBe(true);
    expect(kept?.has(cellKey(6, 2, 6))).toBe(false);
  });

  it('a walk that digs plans round a scaffold block kept, where it dug through it before', async () => {
    // flat stone, a wall of scaffold dirt 3 high across the straight way with room round its ends
    const v = new Vox(48, 48, 96);
    for (let z = 0; z < v.sz; z++) for (let x = 0; x < v.sx; x++) for (let y = MIN_Y; y <= 0; y++) v.set(x, y, z, y === MIN_Y ? V.bedrock : V.stone);
    const wall: Vec3[] = [];
    for (let x = 18; x <= 30; x++) for (let y = 1; y <= 3; y++) wall.push({ x, y, z: 24 });
    for (const c of wall) v.set(c.x, c.y, c.z, V.dirt);
    const bw: BenchWorld = { cls: 'hills', seed: 0, vox: v, loadRadius: 2, coarse: false, pairs: [] };
    const start = { x: 24, y: 1, z: 20 };
    const goal = { x: 24, y: 1, z: 28 };
    const opts = { allowBreak: true, allowPlace: false, digPenalty: 1, speed: 1, timeoutTicks: 2400, gotoOpts: { explain: false }, goal: { type: 'block' as const, p: goal } };
    const free = await runPair(bw, { start, goal, tag: 'wall' }, new Map(), opts);
    expect(free.ok, free.log.join('\n')).toBe(true);
    expect(free.dug, free.log.join('\n')).toBeGreaterThan(0);
    const kept = await runPair(bw, { start, goal, tag: 'wall' }, new Map(), { ...opts, kept: wall });
    expect(kept.ok, kept.log.join('\n')).toBe(true);
    expect(kept.dug).toBe(0);
    for (const c of wall) expect(v.get(c.x, c.y, c.z)).toBe(V.dirt);
  });
});
