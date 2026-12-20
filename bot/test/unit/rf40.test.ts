// Track RF40 (Realm check 38), docs/dev/farming.md "Trampling" and "Terraced fields": the farm's step down, finished.
//   1. a step down whose landing trampled its cell ended the goto `unreachable` (the body on a full dirt block, a block
//      over the goal's node) and the farm gave up the stand with the no-hoe line while the watch tilled the landing. The
//      step is judged by the body: a landing made is a step done, trampled or not; the end line counts the mended ones.
//   2. the landing overshot by a cell: a walk steps off a ledge at 0.211 a tick and touches down 1.08 to 1.11 past its
//      edge (BDS). The step creeps off (creepDrops) and lands on the cell chosen; the line names the cell landed on.
//   3. the run's last chest had no way (beyond the field's wall): the seeds stayed carried. The next chest is tried.
//   4. a bite while walking cost 6 corrections (the server slows a body using an item, the model did not): the input
//      loop slows the move while the bite lasts (PHYSICS.itemUseScale, no sprint).
import { describe, expect, it } from 'vitest';
import { FarmTask, stepsLine } from '../../src/skills/farm/farmer.ts';
import { TrampleWatch } from '../../src/skills/farm/trample.ts';
import { BotSkills } from '../../src/skills/index.ts';
import { PHYSICS, stepBody } from '../../src/skills/input/physics.ts';
import { IDLE_COMMAND, initialBody, type BlockQuery, type MoveCommand } from '../../src/skills/input/types.ts';
import { DROP_CREEP } from '../../src/skills/nav/follower.ts';
import { findPath, NavGrid } from '../../src/skills/nav/index.ts';
import type { GotoOptions } from '../../src/skills/types.ts';
import { EatController } from '../../src/skills/survival/eat.ts';
import type { ItemStack, Vec3 } from '../../src/world/types.ts';
import { farmSim, type Sim } from './skills/farm-sim.ts';
import { fakeWorld, harness } from './skills/fakes.ts';
import { flatGen, type GenWorld } from './skills/genworld.ts';
import { fieldCells, terraceField, tilled } from './skills/terrace-field.ts';

const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

/** a stone ledge 1 high (feet -59), z -2..0, walled behind; farmland in front z 1..5 (a fall of 1.06 off the ledge). */
function ledge(): GenWorld {
  const w = flatGen();
  w.fill({ x: -40, y: -60, z: -2 }, { x: 40, y: -60, z: 0 }, 'stone');
  w.fill({ x: -42, y: -60, z: -3 }, { x: 42, y: -55, z: -3 }, 'stone');
  w.fill({ x: -40, y: -61, z: 1 }, { x: 40, y: -61, z: 5 }, 'farmland', { moisturized_amount: 7 });
  return w;
}

describe('RF40 2: the step off a terrace lands on the cell chosen', () => {
  /** a goto from the take-off (0.5 -59 0.5) to the farmland cell in front; where the body left the ledge and touched down. */
  async function step(creepDrops: boolean): Promise<{ ok: boolean; off: number; touch: Vec3 | undefined; ticks: number }> {
    const gen = ledge();
    const h = harness({ x: 0.5, y: -59, z: 0.5 });
    const skills = new BotSkills({ loop: h.loop, world: { ...fakeWorld(gen), self: { health: 20, food: 20 } } });
    h.conn.tick(3);
    let res: { ok: boolean } | undefined;
    const opts: GotoOptions = { timeoutTicks: 200, digWay: false, maxWay: 4, ...(creepDrops ? { creepDrops: true } : {}) };
    void skills.goto({ type: 'block', p: { x: 0, y: -61, z: 1 } }, opts).then((r) => (res = r));
    let off = 0;
    let touch: Vec3 | undefined;
    let last = { ...h.loop.state.pos };
    let ticks = 0;
    for (; ticks < 300 && res === undefined; ticks++) {
      h.conn.tick();
      await flush();
      const s = h.loop.state;
      if (s.pos.y > -59.01 && s.pos.z > 0.5) off = Math.max(off, Math.abs(s.pos.z - last.z)); // the speed on the ledge
      if (!touch && s.onGround && s.pos.y < -59.5) touch = { ...s.pos };
      last = { ...s.pos };
    }
    skills.dispose();
    return { ok: res?.ok ?? false, off, touch, ticks };
  }

  it('a plain walk steps off at walking pace and lands a cell past the one planned (as on BDS: 1.08 to 1.11 past the edge)', async () => {
    const r = await step(false);
    expect(r.touch).toBeDefined();
    expect(r.off).toBeGreaterThan(0.2);
    expect(r.touch!.z - 1).toBeGreaterThan(0.85); // (BDS: 1.11 past the edge, the cell beyond)
  });

  it('creepDrops: off the ledge at DROP_CREEP or less, touched down inside the cell planned', async () => {
    const r = await step(true);
    console.log(`RF40 creep: off at ${r.off.toFixed(3)} a tick, touched down at z ${r.touch?.z.toFixed(3)} (edge z 1), ${r.ticks} ticks`);
    expect(r.ok).toBe(true);
    expect(r.off).toBeLessThanOrEqual(DROP_CREEP + 1e-6);
    expect(r.touch).toBeDefined();
    expect(Math.floor(r.touch!.z)).toBe(1);
  });
});

/**
 * The Realm's walks down a terrace (Realm check 38): a landing that trampled its cell left the body on a full dirt block,
 * a block over the goal's node, and the goto ended `unreachable after 13 ticks, 2.1 blocks`. `overshoot`: the step lands
 * a cell past the one planned (as a walk at full pace did on BDS), trampling it.
 */
function realmSteps(s: Sim, o: { overshoot?: boolean } = {}): { steps: number; overshot: string[] } {
  const goto = s.deps.skills.goto.bind(s.deps.skills);
  const out = { steps: 0, overshot: [] as string[] };
  s.deps.skills.goto = async (goal, opts?: GotoOptions) => {
    const step = opts?.maxWay === 4 && opts.timeoutTicks === 200 && goal.type === 'block';
    if (!step) return goto(goal, opts);
    out.steps++;
    const before = s.trampled.length;
    s.overshoot = o.overshoot === true;
    const r = await goto(goal, opts);
    s.overshoot = false;
    if (!r.ok) return r;
    const p = goal.type === 'block' ? goal.p : undefined;
    for (const c of s.trampled.slice(before)) {
      const [x, , z] = c.split(',').map(Number);
      if (p && (x !== p.x || z !== p.z)) out.overshot.push(c);
    }
    // a trampled landing: the body on a full block over the goal's node
    return s.trampled.length > before ? { ok: false, reason: 'unreachable' } : r;
  };
  return out;
}

const ON_T2 = { x: 369.5, y: 69.9375, z: -38.5 };

describe("RF40 1: a step down that trampled its landing is a step made (the Realm check's terraced field)", () => {
  it('every landing tramples and ends its goto `unreachable`: both terraces done, every step counted and mended (before: the stands left with the no-hoe line)', async () => {
    const w = tilled(terraceField());
    const before = fieldCells(w);
    const s = farmSim(w, ON_T2, true, false);
    const steps = realmSteps(s);
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { ...ON_T2 }, radius: 8, follow: true, route: true, say: (m) => s.said.push(m) });
    const line = f.endLine();
    console.log(`RF40 1: ${line}; steps ${steps.steps}, landings ${f.stats.landings} (trampled ${f.stats.landingsTrampled}, left ${f.stats.landingsLeft})`);
    expect(end).toBe('done');
    expect(steps.steps).toBeGreaterThanOrEqual(1);
    expect(f.stats.landings).toBe(steps.steps);
    expect(f.stats.landingsTrampled).toBe(s.trampled.length);
    expect(f.stats.landingsLeft).toBe(0);
    const after = fieldCells(w);
    expect(after.length).toBe(before.length);
    expect(after.filter((c) => c.crop?.name !== 'carrots')).toEqual([]);
    expect([...s.said, ...s.log].filter((l) => /drops onto farmland|no step down/.test(l))).toEqual([]);
    expect(line).toMatch(/^farm: done, nothing left to harvest or plant: .*; stepped down a terrace onto farmland (once|\d+ times) \(the only way\), (1 landing|\d+ landings) trampled and tilled again; /);
  });

  it('a landing a cell past the one planned: tilled and planted where it lies, the line names it, the planned cell planted too', async () => {
    const w = tilled(terraceField());
    const before = fieldCells(w);
    const s = farmSim(w, ON_T2, true, false);
    const steps = realmSteps(s, { overshoot: true });
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { ...ON_T2 }, radius: 8, follow: true, route: true, say: (m) => s.said.push(m) });
    expect(end).toBe('done');
    expect(steps.overshot.length).toBeGreaterThanOrEqual(1);
    const lines = s.log.filter((l) => l.startsWith('farm: stepped down onto the farmland at '));
    const [x, y, z] = steps.overshot[0]!.split(',');
    expect(lines[0]).toMatch(new RegExp(`^farm: stepped down onto the farmland at ${x} ${y} ${z} \\(chosen: -?\\d+ -?\\d+ -?\\d+\\) .*: trampled, tilled and planted again$`));
    const after = fieldCells(w);
    expect(after.length).toBe(before.length);
    expect(after.filter((c) => c.crop?.name !== 'carrots')).toEqual([]);
  });

  it('a step whose goto ended while the body still stood on the take-off is no step (the stand left, why said with a hoe)', async () => {
    const w = tilled(terraceField());
    const s = farmSim(w, ON_T2, true, false);
    const goto = s.deps.skills.goto.bind(s.deps.skills);
    s.deps.skills.goto = (goal, opts?: GotoOptions) => (opts?.maxWay === 4 && opts.timeoutTicks === 200 ? Promise.resolve({ ok: false, reason: 'unreachable' }) : goto(goal, opts));
    const f = new FarmTask(s.deps);
    expect(await f.start({ center: { ...ON_T2 }, radius: 8, follow: true, route: true, say: (m) => s.said.push(m) })).toBe('done');
    expect(f.stats.landings).toBe(0);
    expect(s.said.join('\n')).not.toMatch(/drops onto farmland \(it would trample it\)/);
    expect(s.said.join('\n')).toMatch(/farm: no step down a terrace to the stand at -?\d+ -?\d+ -?\d+ \(the step onto -?\d+ -?\d+ -?\d+ did not land \(unreachable\)\); leaving \d+ cells? there/);
    expect(f.endLine()).toMatch(/farmland left( \(\d+ of them empty\))?: no step down a terrace reached them \(/);
  });
});

describe('RF40 1: the end line counts every step down and the landings it mended', () => {
  it('stepsLine', () => {
    expect(stepsLine({ landings: 11, landingsTrampled: 5, landingsLeft: 0 })).toBe('stepped down a terrace onto farmland 11 times (the only way), 5 landings trampled and tilled again');
    expect(stepsLine({ landings: 1, landingsTrampled: 1, landingsLeft: 0 })).toBe('stepped down a terrace onto farmland once (the only way), 1 landing trampled and tilled again');
    expect(stepsLine({ landings: 4, landingsTrampled: 0, landingsLeft: 0 })).toBe('stepped down a terrace onto farmland 4 times (the only way)');
    expect(stepsLine({ landings: 3, landingsTrampled: 2, landingsLeft: 1 })).toBe('stepped down a terrace onto farmland 3 times (the only way), 1 landing trampled and tilled again, 1 trampled and left');
  });

  it('the watch keeps the touchdowns: the first on the ground after the air, and a trample under the body', () => {
    const gen = flatGen();
    gen.fill({ x: 0, y: -61, z: 0 }, { x: 3, y: -61, z: 0 }, 'farmland', { moisturized_amount: 7 });
    let tick = 0;
    let body = { pos: { x: 0.5, y: -59, z: 0.5 }, onGround: true };
    const watch = new TrampleWatch({
      world: { blockAt: (p) => gen.blockAt(p.x, p.y, p.z), onBlockUpdate: (fn) => gen.onBlockUpdate(fn), inventory: { count: () => 0 } },
      body: () => body,
      walking: () => true,
      tick: () => tick,
      waitTicks: () => Promise.resolve(),
      till: () => Promise.resolve({ ok: true }),
      plant: () => Promise.resolve({ ok: true }),
    });
    watch.step();
    body = { pos: { x: 1.5, y: -59.5, z: 0.5 }, onGround: false };
    tick = 5;
    watch.step();
    body = { pos: { x: 1.5, y: -60.0625, z: 0.5 }, onGround: true };
    tick = 6;
    watch.step();
    expect(watch.landedSince(0, -59.5)).toMatchObject({ soil: { x: 1, y: -61, z: 0 }, tick: 6 });
    expect(watch.landedSince(7)).toBeUndefined();
    // a trample under the body (the server's dirt) with no air tick seen
    body = { pos: { x: 2.5, y: -60, z: 0.5 }, onGround: true };
    tick = 9;
    gen.set(2, -61, 0, 'dirt');
    expect(watch.landedSince(7, -59.5)).toMatchObject({ soil: { x: 2, y: -61, z: 0 }, tick: 9 });
    watch.stop();
  });
});

describe('RF40 3: the run-end stash takes the next chest when the first has no way', () => {
  it('the nearest chest walled off beyond the field: the seeds go into the next one (before: `the seeds left were not stored`)', async () => {
    const w = flatGen();
    w.fill({ x: -2, y: -61, z: 1 }, { x: 2, y: -61, z: 3 }, 'farmland', { moisturized_amount: 7 });
    w.fill({ x: -2, y: -60, z: 1 }, { x: 2, y: -60, z: 3 }, 'carrots', { growth: 7 });
    // chest A 9 off, in a walled yard (walls 4 high, 6 round it): no way in; chest B 14 off, open
    w.fill({ x: -6, y: -60, z: -16 }, { x: 6, y: -57, z: -4 }, 'stone');
    w.fill({ x: -5, y: -60, z: -15 }, { x: 5, y: -57, z: -5 }, 'air');
    w.set(0, -60, -10, 'chest');
    w.set(0, -60, 16, 'chest');
    const s = farmSim(w, { x: 0.5, y: -60, z: 0.5 }, true, false);
    s.inv.add('carrot', 192); // 4 stacks: the field wants 15
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { x: 0.5, y: -60, z: 2.5 }, radius: 8, follow: true, stash: true, say: (m) => s.said.push(m) });
    console.log(`RF40 3: ${f.endLine()}; chest ${JSON.stringify([...s.chest])}; ${s.log.filter((l) => /chest|seeds/.test(l)).join(' | ')}`);
    expect(end).toBe('done');
    // (Track RF55: the choice weighs the walk: the walled-off chest is passed over with no walk to it, not tried and dropped)
    expect(s.log.some((l) => /^farm: chests by walk from .*0 -60 -10 \d+ off, no short way/.test(l))).toBe(true);
    expect(s.log.some((l) => l.startsWith('farm: goto chest') && l.includes('0 -60 -10'))).toBe(false);
    expect(s.log.some((l) => l.includes('the seeds left were not stored'))).toBe(false);
    expect(s.chest.get('carrot') ?? 0).toBeGreaterThan(0);
  });

  it('no way to the planned path back: findPath agrees the yard is shut', () => {
    const w = flatGen();
    w.fill({ x: -6, y: -60, z: -16 }, { x: 6, y: -57, z: -4 }, 'stone');
    w.fill({ x: -5, y: -60, z: -15 }, { x: 5, y: -57, z: -5 }, 'air');
    expect(findPath(new NavGrid(w), { x: 0, y: -60, z: 0 }, { type: 'block', p: { x: 0, y: -60, z: -9 } }, { maxCost: 2000 }).status).not.toBe('found');
  });
});

describe('RF40 4: a bite while walking slows the model as the server slows the body', () => {
  const floor: BlockQuery = { solidAt: (_x, y) => y < 0, boxesAt: (_x, y) => (y < 0 ? [[0, 0, 0, 1, 1, 1]] : []) };
  /** the body's velocity after 40 ticks of forward on flat ground (stored, after the ground's friction). */
  const pace = (c: Partial<MoveCommand>): number => {
    let b = initialBody({ x: 0.5, y: 0, z: 0.5 });
    for (let i = 0; i < 40; i++) b = stepBody(b, { ...IDLE_COMMAND, forward: 1, ...c }, floor).state;
    return Math.hypot(b.vel.x, b.vel.z);
  };

  it('useItem: the walk at itemUseScale of its pace, no sprint (BDS: 0.0216 a tick after friction, walking or sprinting)', () => {
    const walk = pace({});
    expect(pace({ useItem: true }) / walk).toBeCloseTo(PHYSICS.itemUseScale, 3);
    expect(pace({ useItem: true, sprint: true })).toBeCloseTo(pace({ useItem: true }), 6);
    expect(pace({ useItem: true })).toBeCloseTo(0.0216, 3);
  });

  it('the eater marks the use from its click to the food\'s use ticks, before the inventory says the bite ended', async () => {
    let tick = 0;
    const marks: string[] = [];
    const slots: (ItemStack | null)[] = new Array<ItemStack | null>(36).fill(null);
    slots[0] = { name: 'carrot', networkId: 1, count: 8, metadata: 0 };
    const self = { food: 10, health: 20 };
    const sent: string[] = [];
    const eater = new EatController({
      loop: {
        state: { pos: { x: 0, y: 0, z: 0 }, ready: true },
        waitTicks: (n) => {
          tick += n;
          // the server's answer 2 ticks after the use's 32 ticks
          if (tick === 34) {
            slots[0] = { ...slots[0]!, count: 7 };
            self.food = 13;
          }
          return Promise.resolve();
        },
        setItemUse: (on) => marks.push(`${on ? 'on' : 'off'} ${tick}`),
      },
      inventory: { slots, selected: 0, rawItem: () => undefined },
      self,
      hotbar: { select: () => true, rawItem: () => undefined },
      source: { queue: (name) => sent.push(name) },
    });
    const r = await eater.eat({ force: true });
    expect(r.ok).toBe(true);
    expect(sent).toEqual(['inventory_transaction']);
    expect(marks[0]).toBe('on 0');
    expect(marks[1]).toBe('off 32');
    expect(marks.at(-1)?.startsWith('off')).toBe(true);
  });
});
