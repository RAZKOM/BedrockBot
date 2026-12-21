// Track RF64, on fakes: the leftovers of Realm check 60. (1) No pen gate opens with an animal of the pen at it unless
// the bot itself is in real danger; a gate a walk left open is shut before the guard's fight takes the body away; a
// chore's walk (the guard's pickup after a fight, the mend's orbs) never goes into or out of a pen. (2) A pen job stands
// for a hostile and goes on after the guard's fight. (3) The pen jobs' lines count by the world. (4) The quarry's shovel
// plan and take use one wear rule, and the take falls back to the next kind. (5) The quarry's stairs start from the
// ground beside the box (no climb out built outside it), and the site check says what the stop would. Lows: the cook's
// estimate, the fish stand search, undead horses, the bow's no-line notes.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { homeShovels, noShovelWhy } from '../../src/chat/commands-quarry.ts';
import { SMELT_FETCH_S, smeltEta, SPLIT_SETUP_S } from '../../src/chat/commands-smelt.ts';
import { collectItems, type CollectDeps } from '../../src/skills/collect/collect.ts';
import { findFishSpots, STAND_FAIL_NEAR, type FishCells, type FishSearchInfo } from '../../src/skills/fish/fisher.ts';
import { gatesShut } from '../../src/skills/food/cross.ts';
import { EggPicker } from '../../src/skills/food/eggs.ts';
import { GATE_DANGER_CREEPER, PenGateGuard } from '../../src/skills/food/gate.ts';
import { leaveLine, PEN_THREAT_WAIT, PEN_THREAT_WAITS, ThreatHold } from '../../src/skills/food/pen.ts';
import { Shearer, SheepTracker } from '../../src/skills/food/shear.ts';
import { boxOf, checkQuarrySite, quarrySpec, QuarryJob, stairsBroken, stairTop, type QuarryHost } from '../../src/skills/mine/quarry.ts';
import { blockInfoOf } from '../../src/skills/terrain/shapes.ts';
import { NO_STAND_INFO_MAX } from '../../src/tasks/bow-guard.ts';
import { EggsProcess, eggsReply, type EggsDeps } from '../../src/tasks/process/eggs.ts';
import { shearWool } from '../../src/tasks/process/shear.ts';
import { PveController, UNDEAD_ANIMALS } from '../../src/tasks/pve.ts';
import { RuntimeSettings } from '../../src/config/settings.ts';
import type { ChestRecord } from '../../src/world/cache/chests.ts';
import { Inventory } from '../../src/world/inventory.ts';
import type { BlockInfo, EntityInfo, ItemStack, Vec3 } from '../../src/world/types.ts';
import { key } from '../../src/skills/build/types.ts';
import { FakeBot, FakeInventory, FLOOR_Y, FlatWorld } from './skills/build-fakes.ts';
import { FakeLoop, FakeMover, FakeSource, mob } from './skills/pve-fakes.ts';

const flush = (): Promise<void> => new Promise((r) => setImmediate(r));
/** A pen job's hold (on the code before Track RF64 there is none: the case then shows the old behaviour). */
const newHold = (): ThreatHold | undefined => (typeof ThreatHold === 'function' ? new ThreatHold() : undefined);
const src = (p: string): string => readFileSync(new URL(`../../src/${p}`, import.meta.url), 'utf8');
const item = (name: string, count = 1, extra: Partial<ItemStack> = {}): ItemStack => ({ name, networkId: 1, count, metadata: 0, ...extra });

function ent(rid: number, type: string, x: number, z: number, y = 0, extra: Partial<EntityInfo> = {}): EntityInfo {
  return { runtimeId: BigInt(rid), uniqueId: BigInt(rid), type: `minecraft:${type}`, pos: { x, y, z }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, headYaw: 0, onGround: true, updatedAt: 0, ...extra };
}
function egg(rid: number, x: number, z: number): EntityInfo {
  return { ...ent(rid, 'item', x, z), item: item('egg') };
}

/** A flat world (grass at y -1), a 7 x 7 oak-fence pen at x 0..6, z 0..6, y 0 with its gate at (3, 0, 0) (rf29.test.ts's). */
class PenWorld {
  readonly blocks = new Map<string, BlockInfo>();
  set(x: number, y: number, z: number, name: string, states: Record<string, unknown> = {}): void {
    this.blocks.set(`${x},${y},${z}`, blockInfoOf(name, states));
  }
  blockAt(p: Vec3): BlockInfo | undefined {
    const x = Math.floor(p.x);
    const y = Math.floor(p.y);
    const z = Math.floor(p.z);
    if (Math.abs(x) > 64 || Math.abs(z) > 64) return undefined;
    return this.blocks.get(`${x},${y},${z}`) ?? (y < 0 ? blockInfoOf('grass_block') : blockInfoOf('air'));
  }
  pen(): Vec3 {
    for (let x = 0; x < 7; x++) for (let z = 0; z < 7; z++) if (x === 0 || x === 6 || z === 0 || z === 6) this.set(x, 0, z, 'oak_fence');
    this.set(3, 0, 0, 'fence_gate', { open_bit: 0 });
    return { x: 3, y: 0, z: 0 };
  }
}

// ---- 1 -------------------------------------------------------------------------------------------------------------

describe('Track RF64 (1): no pen gate opens with an animal at it unless the bot is in real danger', () => {
  it('danger: health under the flee mark, or a creeper with its fuse lit within 6; a zombie by the gate is none (before: `threat` opened a crowded gate at once)', () => {
    const w = new PenWorld();
    const gate = w.pen();
    const mobs = [ent(1, 'chicken', 3.5, 1.2), ent(2, 'zombie', 9.8, 0.5)];
    let hp = 20;
    const lit = new Set<bigint>();
    const g = new PenGateGuard({ entities: () => mobs, blockAt: (p) => w.blockAt(p), waitTicks: () => flush(), me: () => ({ x: 3.5, y: 0, z: 3.5 }), health: () => hp, lowHealth: () => 8, fusing: (rid) => lit.has(rid) });
    // RC60: a chicken at the gate, a zombie 6.3 off it: crowded, a threat, no danger
    expect(g.crowd(gate)).toBe('a chicken 0.7 from it');
    expect(g.threat(gate)).toBe('a zombie 6.3 off');
    expect(g.danger()).toBeUndefined();
    hp = 5;
    expect(g.danger()).toBe('health 5.0, under 8');
    hp = 20;
    mobs.push(ent(3, 'creeper', 3.5, 7.5));
    expect(g.danger()).toBeUndefined(); // no fuse lit
    lit.add(3n);
    expect(GATE_DANGER_CREEPER).toBe(6);
    expect(g.danger()).toBe('a creeper 4.0 off with its fuse lit');
    mobs[2] = ent(3, 'creeper', 3.5, 12.5); // 9 off: none
    expect(g.danger()).toBeUndefined();
  });

  it('closeLeft: a gate a walk left open is shut before the fight, the body first out of the gateway to the side it is on; none in danger', async () => {
    const w = new PenWorld();
    const gate = w.pen();
    let me: Vec3 = { x: 3.5, y: 0, z: 0.7 }; // in the gateway, on the pen's side of its middle
    const steps: Vec3[] = [];
    const closes: Vec3[] = [];
    let hp = 20;
    const lines: string[] = [];
    const g = new PenGateGuard({
      entities: () => [ent(1, 'sheep', 3.5, 2.5)],
      blockAt: (p) => w.blockAt(p),
      waitTicks: () => new Promise<void>(() => undefined), // the guard's own watch never gets its turn here
      me: () => me,
      close: (p) => {
        closes.push(p);
        w.set(3, 0, 0, 'fence_gate', { open_bit: 0 });
        return Promise.resolve({ ok: true });
      },
      stepTo: (p) => {
        steps.push(p);
        me = { x: p.x + 0.5, y: p.y, z: p.z + 0.5 };
        return Promise.resolve(true);
      },
      health: () => hp,
      lowHealth: () => 8,
      log: { info: (m: string) => lines.push(m), debug: () => undefined, warn: () => undefined, error: () => undefined },
    });
    w.set(3, 0, 0, 'fence_gate', { open_bit: 1 });
    g.opened(gate);
    expect(g.leftOpen()).toEqual([gate]);
    expect(await g.closeLeft()).toBe(1);
    expect(steps).toEqual([{ x: 3, y: 0, z: 1 }]); // into the pen: the side the body was on
    expect(closes).toEqual([gate]);
    expect(lines).toContain('pen: the gate at 3 0 0 a walk left open is shut before the fight');
    expect(g.leftOpen()).toEqual([]);
    // the bot in real danger: the fight or the flight first, the gate left to the watch
    hp = 4;
    w.set(3, 0, 0, 'fence_gate', { open_bit: 1 });
    g.opened(gate);
    expect(await g.closeLeft()).toBe(0);
    expect(closes).toHaveLength(1);
  });

  it('across: a chore\'s walk into or out of a pen that holds an animal, in words; the same side, or an empty pen: none', () => {
    const w = new PenWorld();
    w.pen();
    const mobs = [ent(1, 'sheep', 3.5, 4.5)];
    const g = new PenGateGuard({ entities: () => mobs, blockAt: (p) => w.blockAt(p), waitTicks: () => flush() });
    const out = { x: 3.5, y: 0, z: -4.5 };
    const wool = { x: 2.5, y: 0.1, z: 3.5 };
    expect(g.across(out, wool)).toBe('it lies in the pen at 1 0 1 (no chore walks into a pen)');
    expect(g.across({ x: 4.5, y: 0, z: 4.5 }, { x: 10.5, y: 0, z: 3.5 })).toBe('I stand in the pen at 1 0 1 and it lies outside (no chore walks out of a pen)');
    expect(g.across({ x: 4.5, y: 0, z: 4.5 }, wool)).toBeUndefined();
    expect(g.across(out, { x: 10.5, y: 0, z: 3.5 })).toBeUndefined();
    // pressed against the fence from inside (a little in its cell): still the pen's
    expect(g.across(out, { x: 3.5, y: 0, z: 6.2 })).toBe('it lies in the pen at 1 0 1 (no chore walks into a pen)');
    mobs.length = 0; // a fenced yard with no animal: nothing to let out
    expect(g.across(out, wool)).toBeUndefined();
  });

  it('collect with `across`: a drop inside the pen is left where it lies, the one outside picked up (RC60: the guard\'s pickup walked into the pen for 3 wool)', async () => {
    const ents = new Map<bigint, EntityInfo>([
      [1n, { ...ent(1, 'item', 2.5, 3.5, 0.1), item: item('white_wool', 3), updatedAt: -1e9 }],
      [2n, { ...ent(2, 'item', 3.5, -3.5, 0.1), item: item('rotten_flesh'), updatedAt: -1e9 }],
    ]);
    let pos: Vec3 = { x: 3.5, y: 0, z: -5.5 };
    let tick = 0n;
    const walked: Vec3[] = [];
    const slots: (ItemStack | null)[] = [];
    const lines: string[] = [];
    const deps: CollectDeps = {
      entities: () => ents,
      state: () => ({ pos, corrections: 0, tick }),
      goto: (g) => {
        const p = g.type === 'any' ? (g.goals[0] as { p: Vec3 }).p : (g as { p: Vec3 }).p;
        walked.push(p);
        pos = { x: p.x, y: p.y, z: p.z };
        for (const [id, e] of ents) if (Math.hypot(e.pos.x - pos.x, e.pos.z - pos.z) < 1.5) {
          ents.delete(id);
          slots.push(e.item!);
        }
        return Promise.resolve({ ok: true });
      },
      waitTicks: (n) => {
        tick += BigInt(n);
        return Promise.resolve();
      },
      inventory: { slots, room: () => 64, count: () => 0 },
      cancelled: () => false,
      now: () => 0,
      logger: { info: (m: string) => lines.push(m), debug: () => undefined, warn: () => undefined, error: () => undefined },
    };
    const w = new PenWorld();
    w.pen();
    const g = new PenGateGuard({ entities: () => [ent(9, 'sheep', 3.5, 4.5)], blockAt: (p) => w.blockAt(p), waitTicks: () => flush() });
    const r = await collectItems(12, 200, deps, { across: (from, to) => g.across(from, to) });
    expect(ents.has(1n)).toBe(true); // the wool stays in the pen
    expect(ents.has(2n)).toBe(false);
    expect(r.pickedUp).toBe(1);
    expect(walked.every((p) => p.z < 0.5)).toBe(true);
    expect(lines.some((l) => l.startsWith('collect: white_wool at 2.5 0.1 3.5 not walked to (it lies in the pen at 1 0 1 (no chore walks into a pen)): left where it lies'))).toBe(true);
  });

  it('the guard: the gates a walk left open are shut before its fight starts, and its pickup after the fight crosses no pen\'s fence', async () => {
    const src0 = new FakeSource();
    const loop = new FakeLoop();
    const collects: unknown[] = [];
    const mover = Object.assign(new FakeMover(), {
      collect: (_r: number, _t: number, o?: unknown) => {
        collects.push(o);
        return Promise.resolve({ ok: true });
      },
    });
    const ents = new Map<bigint, EntityInfo>();
    const pve = new PveController({ source: src0, world: { entities: ents, inventory: new Inventory(() => null, () => 1n), self: { runtimeId: 1n, health: 20 } }, loop, skills: mover, home: () => ({ x: 0, y: -60, z: 0 }), shelter: () => undefined, inactive: () => false, options: { guard: { on: true, radius: 16 } } });
    pve.settings.set('mobReflex', false);
    src0.emit('start_game', { entity_id: -42n });
    src0.emit('set_health', { health: 20 });
    let shut: (() => void) | undefined;
    let asked = 0;
    pve.gateLeft = () => {
      asked++;
      return new Promise<number>((r) => (shut = () => r(1)));
    };
    const across = (): string | undefined => 'it lies in the pen at 1 0 1 (no chore walks into a pen)';
    pve.penAcross = across;
    ents.set(7n, mob(7n, 'minecraft:zombie', { x: 0.5, y: -60, z: 10.5 }));
    loop.step(5);
    expect(pve.behaviour()).toBe('fighting zombie');
    expect(asked).toBe(1);
    loop.step(3);
    expect(mover.gotos).toHaveLength(0); // the gate first (before: the chase walked at once, the gate open behind it)
    shut!();
    await flush();
    loop.step(2);
    expect(mover.gotos.at(-1)?.goal).toMatchObject({ type: 'near' });
    loop.pos = { x: 0.5, y: -60, z: 8.5 };
    src0.emit('entity_event', { runtime_entity_id: 7n, event_id: 'death_animation', data: 0 });
    loop.step(1);
    await flush();
    expect(collects).toHaveLength(1);
    expect((collects[0] as { across?: unknown }).across).toBe(across);
    pve.dispose();
  });

  it('the mend\'s walk to orbs is refused across a pen\'s fence (wired)', () => {
    expect(src('chat/commands-mend.ts')).toMatch(/const across = guard instanceof PenGateGuard \? guard\.across\(mobility\.loop\.state\.pos, to\) : undefined;\n\s+if \(across\) return \{ why: across \};/);
  });
});

// ---- 2 and 3: the pen jobs ------------------------------------------------------------------------------------------

/** A fake connection the sheep tracker subscribes to. */
function conn() {
  return { on: () => () => undefined, emit: () => undefined };
}

/** Two woolly sheep (white #1, red #2); a click with the shears shears one; `threat` and `cancelled` as the case asks. */
function shearRig(o: { threat?: () => string | undefined } = {}) {
  const entities = new Map<bigint, EntityInfo>([[1n, ent(1, 'sheep', 6, 0)], [2n, ent(2, 'sheep', 8, 1)]]);
  const tracker = new SheepTracker(conn());
  tracker.apply(1n, [{ key: 'color', value: 0 }]);
  tracker.apply(2n, [{ key: 'color', value: 14 }]);
  const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
  slots[1] = item('shears', 1, { damage: 4 });
  const inv = { slots, selected: 1 };
  const pos = { x: 0, y: 0, z: 0 };
  let clicks = 0;
  let ticks = 0;
  const lines: string[] = [];
  const lying: { colour: string; n: number }[] = [];
  const shearer = new Shearer({
    entities: () => entities,
    mover: {
      goto: (g) => {
        if (g.type === 'near') Object.assign(pos, { x: g.p.x - 1, z: g.p.z });
        return Promise.resolve({ ok: true });
      },
    },
    loop: {
      state: { pos },
      setCommand: () => undefined,
      waitTicks: (n: number) => {
        ticks += n;
        return Promise.resolve();
      },
    },
    inventory: inv,
    hotbar: {
      select: (s) => {
        inv.selected = s;
        return true;
      },
      rawItem: (s) => (slots[s] ? { network_id: 7, count: slots[s].count, metadata: 0, has_stack_id: false, block_runtime_id: 0 } : undefined),
    },
    puller: { pull: () => Promise.resolve({ ok: true }) },
    source: {
      queue: (name, params) => {
        if (name !== 'inventory_transaction') return;
        clicks++;
        const td = (params.transaction as { transaction_data: { entity_runtime_id: bigint } }).transaction_data;
        tracker.apply(td.entity_runtime_id, [{ key: 'flags', value: { sheared: true } }]);
        lying.push({ colour: tracker.colourOf(td.entity_runtime_id), n: 2 });
      },
    },
    isBaby: () => false,
    sheep: tracker,
    pickUp: () => {
      const got: Record<string, number> = {};
      for (const w of lying.splice(0)) {
        const name = `${w.colour}_wool`;
        const k = slots.findIndex((x, i) => i >= 9 && (x === null || x.name === name));
        slots[k] = item(name, (slots[k]?.count ?? 0) + w.n);
        got[name] = (got[name] ?? 0) + w.n;
      }
      return Promise.resolve(got);
    },
    wearLimit: () => 10,
    threat: () => o.threat?.(),
    log: { info: (m: string) => lines.push(m), debug: () => undefined, warn: () => undefined, error: () => undefined },
  });
  const areas = [{ center: { x: 0, y: 0, z: 0 }, radius: 16, dy: 4 }];
  return { shearer, slots, areas, lines, clicks: () => clicks, ticks: () => ticks };
}

describe('Track RF64 (2): a pen job stands for a hostile and goes on', () => {
  it('ThreatHold: `clear` once the hostile goes, `cancelled` when the guard\'s fight takes the body, `stays` after its wait or past its stands', async () => {
    expect([PEN_THREAT_WAITS, PEN_THREAT_WAIT]).toEqual([4, 200]);
    let t = 0;
    const wait = (n: number): Promise<void> => {
      t += n;
      return Promise.resolve();
    };
    const h = new ThreatHold(2, 40);
    expect(await h.hold({ job: 'eggs', why: 'a zombie 7 blocks away', threat: () => (t < 20 ? 'a zombie' : undefined), cancelled: () => false, waitTicks: wait })).toBe('clear');
    expect(await h.hold({ job: 'eggs', why: 'a zombie', threat: () => 'a zombie', cancelled: () => t > 30, waitTicks: wait })).toBe('cancelled');
    expect(await h.hold({ job: 'eggs', why: 'a zombie', threat: () => 'a zombie', cancelled: () => false, waitTicks: wait })).toBe('stays'); // past its 2 stands
    const lines: string[] = [];
    expect(await new ThreatHold(4, 40).hold({ job: 'shear', why: 'a zombie', threat: () => 'a zombie 3 blocks away', cancelled: () => false, waitTicks: wait, log: (l) => lines.push(l) })).toBe('stays');
    expect(lines).toEqual(['shear: a zombie: standing up to 2 s for it to go or for the guard\'s fight (1 of 4)', 'shear: a zombie 3 blocks away still there after 2 s: stopping']);
  });

  it('`!shear` at night: a hostile seen after the first sheep is stood for and both are sheared (before: `hostile` after 1, never resumed)', async () => {
    let seen = 0;
    const r = shearRig({ threat: () => (r.clicks() >= 1 && seen++ < 6 ? 'a zombie 7 blocks away' : undefined) });
    const res = await r.shearer.shear({ areas: r.areas, hold: newHold() }, () => false);
    expect(res).toMatchObject({ reason: 'done', sheared: 2, sheep: { white: 1, red: 1 } });
    expect(r.lines.some((l) => l.startsWith('shear: a zombie 7 blocks away: standing up to 10 s'))).toBe(true);
    // with no hold (the chores, the old callers): the hostile ends the pass at once
    const o = shearRig({ threat: () => (o.clicks() >= 1 ? 'a zombie 7 blocks away' : undefined) });
    expect(await o.shearer.shear({ areas: o.areas }, () => false)).toMatchObject({ reason: 'hostile', sheared: 1 });
  });

  it('`!eggs` at night: the picker stands for the hostile and picks up the rest (before: `hostile` with the eggs left)', async () => {
    const entities = new Map<bigint, EntityInfo>([[1n, egg(1, 3.5, 0.5)], [2n, egg(2, 6.5, 0.5)]]);
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    const pos = { x: 0, y: 0, z: 0 };
    let t = 0;
    const picker = new EggPicker({
      entities: () => entities,
      mover: { goto: () => Promise.resolve({ ok: true }) },
      position: () => pos,
      inventory: { slots },
      collect: (origin, r) => {
        for (const [k, e] of [...entities]) {
          if (Math.hypot(e.pos.x - origin.x, e.pos.z - origin.z) > r) continue;
          const i = slots.findIndex((s) => s === null || s.name === 'egg');
          slots[i] = item('egg', (slots[i]?.count ?? 0) + 1);
          entities.delete(k);
        }
        return Promise.resolve({ gained: {} });
      },
      threat: () => (t < 60 ? 'a zombie 7 blocks away' : undefined),
      waitTicks: (n) => {
        t += n;
        return Promise.resolve();
      },
    });
    const r = await picker.pick([{ center: { x: 0, y: 0, z: 0 }, radius: 16, dy: 4 }], () => false, { hold: newHold() });
    expect(r).toMatchObject({ ok: true, reason: 'done', picked: { egg: 2 }, seen: 2, left: 0 });
  });

  it('wired: `!shear` and `!milk` keep one hold over their passes; `!eggs` hands its own to every pass', () => {
    expect(src('tasks/process/shear.ts')).toMatch(/hold: opts\.hold \?\? new ThreatHold\(\)/);
    expect(src('tasks/process/milk.ts')).toMatch(/hold: opts\.hold \?\? new ThreatHold\(\)/);
    expect(src('tasks/process/eggs.ts')).toMatch(/\{ hold: this\.hold, seen: this\.seen \}/);
    expect(src('chat/commands-shear.ts')).toMatch(/waitTicks: \(n\) => mobility\.loop\.waitTicks\(n\)/);
  });
});

describe('Track RF64 (3): the pen jobs count by the world', () => {
  it('a sheep the world shows sheared counts when the guard cut the pass right after the click (RC60: `1 sheep sheared` for 2)', async () => {
    const r = shearRig();
    const res = await r.shearer.shear({ areas: r.areas }, () => r.clicks() >= 1);
    expect(res).toMatchObject({ reason: 'interrupted', sheared: 1 });
    expect(r.clicks()).toBe(1);
  });

  it('shearWool: the wool that came in since the command, never less than the passes counted', () => {
    expect(shearWool({ black_wool: 2 }, { white_wool: 5 }, { white_wool: 5, black_wool: 2, gray_wool: 3 })).toEqual({ black_wool: 2, gray_wool: 3 });
    expect(shearWool({ white_wool: 4 }, {}, { white_wool: 1 })).toEqual({ white_wool: 4 }); // stored meanwhile
  });

  it('`!eggs` over two passes (the guard\'s fight between): the eggs of both, every egg seen once (RC60: `none picked up of 1 seen` after 2)', async () => {
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    slots[3] = item('egg', 5);
    const calls: { seen?: Map<bigint, number> }[] = [];
    let release: (() => void) | undefined;
    const d = {
      processes: undefined,
      settings: new RuntimeSettings(),
      picker: {
        targets: () => [],
        pick: async (_a: unknown, _c: () => boolean, o: { seen?: Map<bigint, number> } = {}) => {
          calls.push(o);
          if (calls.length === 1) {
            o.seen?.set(11n, 1).set(12n, 1).set(13n, 1);
            slots[3] = item('egg', 7); // 2 picked up, then the guard's fight cut the pass
            await new Promise<void>((r) => (release = r));
            return { ok: true, reason: 'interrupted', picked: { egg: 2 }, seen: 3, left: 1, pens: 1, ms: 9000 };
          }
          o.seen?.set(13n, 1); // the third, seen again: one egg
          return { ok: false, reason: 'done', picked: {}, seen: 1, left: 1, pens: 0, ms: 2000 };
        },
      },
      inventory: { slots },
      position: () => ({ x: 0.5, y: 64, z: 0.5 }),
      home: () => undefined,
      isDay: () => false,
      threat: () => undefined,
      cancel: () => undefined,
      now: () => 0,
    } as unknown as EggsDeps;
    const p = new EggsProcess(d, 16);
    p.start();
    await flush();
    p.pause(); // the guard pre-empts
    release!();
    await flush();
    p.resume();
    const r = await p.result;
    expect(calls).toHaveLength(2);
    expect(calls[1]!.seen).toBe(calls[0]!.seen); // one record of the eggs seen over the job
    expect(r).toMatchObject({ ok: true, picked: { egg: 2 }, seen: 3, left: 1 });
    expect(eggsReply(r, 7)).toMatch(/^eggs: 2 eggs picked up in \d+ s, .* 7 carried; 1 left lying$/);
  });

  it('an egg laid after the job\'s last look is said as new, not as one it failed to reach', async () => {
    const entities = new Map<bigint, EntityInfo>([[1n, egg(1, 3.5, 0.5)]]);
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    let cut = false;
    const picker = new EggPicker({
      entities: () => entities,
      mover: { goto: () => Promise.resolve({ ok: true }) },
      position: () => ({ x: 0, y: 0, z: 0 }),
      inventory: { slots },
      collect: () => {
        entities.delete(1n);
        slots[0] = item('egg', 1);
        entities.set(2n, egg(2, 9.5, 2.5)); // laid while the pickup ran; then the guard's fight cuts the pass
        cut = true;
        return Promise.resolve({ gained: {} });
      },
    });
    const r = await picker.pick([{ center: { x: 0, y: 0, z: 0 }, radius: 16, dy: 4 }], () => cut, { seen: new Map() });
    expect(r).toMatchObject({ reason: 'interrupted', picked: { egg: 1 }, seen: 1, left: 1, fresh: 1 });
    expect(eggsReply({ ...r, ms: 4000 }, 1)).toBe('eggs: 1 egg picked up in 4 s, 4.0 s an egg; 1 carried; stopped; 1 left lying, new since I looked');
    expect(eggsReply({ ok: true, reason: 'done', picked: { egg: 2 }, seen: 4, left: 3, fresh: 1, pens: 1, ms: 4000 }, 2)).toBe('eggs: 2 eggs picked up in 4 s, 2.0 s an egg; 2 carried; 3 left lying, 1 of them new since I looked');
  });

  it('the walk out of a pen: the gates by the world (the guard\'s watch closed one: counted); `stayed in the pen` when the bot did not get out', () => {
    const g = { x: 3, y: 0, z: 0 };
    const g2 = { x: 6, y: 0, z: 3 };
    // RC60: the gate the walk in left open was closed by the watch during the walk out: `0 gate(s) closed` before
    expect(gatesShut([{ p: g, open: false }], [g], [])).toEqual({ closed: 1, open: [] });
    expect(gatesShut([{ p: g, open: false }, { p: g2, open: true }], [g, g2], [g])).toEqual({ closed: 1, open: [g2] });
    expect(leaveLine('shear', { ok: true, closed: 1 })).toBe('shear: left the pen (1 gate closed)');
    expect(leaveLine('eggs', { ok: true, closed: 0, open: [g2] })).toBe('eggs: left the pen (0 gates closed; a gate still open at 6 0 3)');
    // RC60: `eggs: left the pen (gate_crowded, 0 gate(s) closed)` while the bot stayed inside
    expect(leaveLine('eggs', { ok: false, closed: 0, reason: 'gate_crowded' })).toBe('eggs: stayed in the pen (gate_crowded; 0 gates closed)');
  });
});

// ---- 4 -------------------------------------------------------------------------------------------------------------

describe('Track RF64 (4): the quarry\'s shovel by one wear rule', () => {
  const rec = (contents: Record<string, number>, gearLeft?: Record<string, number[]>, x = 330): ChestRecord => ({ x, y: 58, z: -49, kind: 'chest', size: 27, free: 20, stacks: 7, contents, room: {}, boxes: { empty: 0, full: 0 }, readAt: 1, ...(gearLeft ? { gearLeft } : {}) }) as unknown as ChestRecord;

  it('RC60: the only iron shovel worn 10/250 at toolWearLimit 10, 2 stone shovels in another chest: the plan names the stone one (before: `an iron_shovel from the chests at home`, the take brought none)', () => {
    const recs = [rec({ iron_shovel: 1 }, { iron_shovel: [10] }), rec({ stone_shovel: 2 }, undefined, 335)];
    expect(homeShovels(recs, 10)).toEqual({ kinds: ['stone_shovel'], worn: 1 });
    expect(homeShovels(recs, 9).kinds).toEqual(['iron_shovel', 'stone_shovel']);
    expect(homeShovels([rec({ iron_shovel: 1 }, { iron_shovel: [3] })], 10)).toEqual({ kinds: [], worn: 1 });
    // uses not read for every piece: all counted (the take reads them at the chest)
    expect(homeShovels([rec({ iron_shovel: 2 }, { iron_shovel: [3] })], 10).kinds).toEqual(['iron_shovel']);
    expect(noShovelWhy('worn', ['stick'])).toBe('the shovels in the chests at home are worn; no stick to craft a stone one');
  });

  it('wired: the plan and the take use homeShovels; the take tries the next kind and then a craft before the hand', () => {
    const s = src('chat/commands-quarry.ts');
    expect(s).toMatch(/const h = homeShovels\(hc\.logistics\.records\(\), Number\(d\.settings\.get\('toolWearLimit'\)\)\);/);
    expect(s).toMatch(/for \(const kind of sp \? \[src\.kind, \.\.\.kinds\.filter\(\(k\) => k !== src\.kind\)\] : \[\]\)/);
    expect(s).toMatch(/const craft = src\.from === 'craft' \? src : shovelSource\(toolOk, false\);/);
  });
});

// ---- 5 -------------------------------------------------------------------------------------------------------------

/** The navigator's break rules in miniature (quarry.test.ts's): air and liquids stay, built blocks stay. */
function rule(w: FlatWorld, p: Vec3): string | undefined {
  const b = w.blockAt(p)!;
  if (/(^|_)(water|lava)$/.test(b.name)) return 'liquid';
  if (b.boxes.length === 0) return 'air';
  return undefined;
}

function quarryRig() {
  const world = new FlatWorld();
  const inv = new FakeInventory({ diamond_pickaxe: 1, cobblestone: 64 });
  const bot = new FakeBot(world, inv, { x: 0.5, y: FLOOR_Y + 1, z: 0.5 });
  const deps = bot.deps();
  const host: QuarryHost = {
    ...deps,
    dig: (p) => deps.dig(p),
    place: (p, opts) => deps.place(p, opts),
    breakRule: (p) => rule(world, p),
    slots: () => [...inv.items.entries()].filter(([, n]) => n > 0).map(([name, count]) => ({ name, count, networkId: 1, metadata: 0 })),
    throwawayMin: () => 0,
  };
  return { world, inv, bot, host };
}

describe('Track RF64 (5): the quarry\'s stairs start from the ground beside the box', () => {
  const G = FLOOR_Y; // the grass layer
  const feet: Vec3 = { x: 0, y: G + 1, z: 0 };
  // RC60: a 5x3x5 box whose top 2 layers were open air over the grass (here 5x5x5: 2 of air, the grass, 2 of dirt)
  const box = boxOf({ x: 2, y: G - 2, z: 1 }, { x: 6, y: G + 2, z: 5 });

  it('stairTop: the layer with ground beside the first tread\'s column; the top with no ground found or a column solid inside', () => {
    const w = new FlatWorld();
    const floor = (p: Vec3): boolean => (w.blockAt(p)?.boxes.length ?? 0) > 0;
    const open = (p: Vec3): boolean => [p, { ...p, y: p.y + 1 }].every((c) => w.blockAt(c)?.boxes.length === 0);
    const near = { x: 0.5, y: G + 1, z: 0.5 };
    expect(stairTop(box, near, floor, open)).toBe(G);
    expect(stairTop(box, near)).toBe(box.max.y); // no floor probe: as before
    const dug = boxOf({ x: 2, y: G - 3, z: 1 }, { x: 6, y: G, z: 5 }); // a box dug from the surface: its top
    expect(stairTop(dug, near, floor, open)).toBe(G);
    // a hill: the column solid inside the box over the ground beside: the top, as before
    for (let y = G + 1; y <= G + 2; y++) w.set({ x: 2, y, z: 1 }, 'stone');
    expect(stairTop(box, near, floor, open)).toBe(box.max.y);
  });

  it('the job digs the box out over its own treads and climbs back with nothing placed (before: `no way out below y ...: the tread ... is open (air)` after 1 layer, cobblestone pillared outside it)', async () => {
    const r = quarryRig();
    const floor = (p: Vec3): boolean => (r.world.blockAt(p)?.boxes.length ?? 0) > 0;
    const open = (p: Vec3): boolean => [p, { ...p, y: p.y + 1 }].every((c) => r.world.blockAt(c)?.boxes.length === 0);
    const spec = quarrySpec(box, feet, open, floor);
    // the site check and the stop agree: the box is taken, and the job digs it out
    expect(checkQuarrySite(box, feet, (p) => r.world.blockAt(p))).toBeUndefined();
    const job = new QuarryJob(spec, r.host);
    expect(await job.start()).toBe('done');
    expect(r.bot.places).toBe(0);
    expect(spec.top).toBe(G);
    expect(spec.exit).toEqual({ x: 1, y: G + 1, z: 1 });
    expect(spec.keep).toEqual([
      { x: 2, y: G - 1, z: 1 },
      { x: 3, y: G - 2, z: 1 },
    ]);
    expect(stairsBroken(spec, (p) => r.world.blockAt(p))).toBeUndefined();
    const solid: string[] = [];
    for (let x = box.min.x; x <= box.max.x; x++) for (let y = box.min.y; y <= box.max.y; y++) for (let z = box.min.z; z <= box.max.z; z++) if ((r.world.blockAt({ x, y, z })?.boxes.length ?? 0) > 0) solid.push(key({ x, y, z }));
    expect(solid.sort()).toEqual(spec.keep.map(key).sort());
    expect(job.stats.dug).toBe(75 - 2);
    expect(r.inv.count('cobblestone')).toBe(64);
    expect(Math.floor(r.bot.feet.y)).toBe(G + 1);
  });

  it('stairsBroken: an open first tread is refused by the start (the stop\'s words), a later one said as where it stops', () => {
    const w = new FlatWorld();
    const spec = quarrySpec(box, feet); // the old plan: treads from the top layer, in the air
    expect(stairsBroken(spec, (p) => w.blockAt(p))).toEqual({ why: `the tread at 2 ${G + 1} 1 is open (air)`, below: G + 2, first: true });
    const deep = quarrySpec(boxOf({ x: 2, y: G - 4, z: 1 }, { x: 6, y: G, z: 5 }), feet);
    w.set(deep.keep[2]!, 'air'); // a cave under the third tread
    expect(stairsBroken(deep, (p) => w.blockAt(p))).toEqual({ why: `the tread at ${deep.keep[2]!.x} ${G - 3} ${deep.keep[2]!.z} is open (air)`, below: G - 2, first: false });
    const s = src('chat/commands-quarry.ts');
    expect(s).toMatch(/if \(broken\?\.first\) return reply\(`quarry: no way out below y \$\{broken\.below\}: \$\{broken\.why\}/);
  });
});

// ---- lows ----------------------------------------------------------------------------------------------------------

describe('Track RF64 (lows)', () => {
  it('the cook\'s estimate counts the fuel\'s take and its own cooker set down and picked up (RC60: `about 60 s` for 81 s)', () => {
    expect(smeltEta(6, ['furnace'], false, SPLIT_SETUP_S + SMELT_FETCH_S)).toBe(smeltEta(6, ['furnace'], false, 25));
    const s = src('chat/commands-smelt.ts');
    expect(s).toMatch(/const fetchS = plannedFuel\(n\)\.size > 0 \? SMELT_FETCH_S : 0;/);
    expect(s).toMatch(/set down near home and picked up after, \$\{smeltEta\(n, \[smoker \? 'smoker' : FURNACE\], false, SPLIT_SETUP_S \+ fetchS\)\}/);
  });

  it('the fish stand search: the stands round a failed one are passed over, so the pond farther off is found; with none the nearest water is named (RC60: `no open water within 32` with a pond 30 off)', () => {
    // a 1-wide arm of water 2 deep under a roof (no cast gets in) beside the start, a pond 22 blocks east
    const Wt = { liquid: 'water' as const, floor: false, boxes: [], danger: false };
    const A = { liquid: undefined, floor: false, boxes: [], danger: false };
    const S = { liquid: undefined, floor: true, boxes: [[0, 0, 0, 1, 1, 1]], danger: false };
    const arm = (x: number, z: number): boolean => x === 3 && z >= -12 && z <= 12;
    const pond = (x: number, z: number): boolean => x >= 22 && x <= 28 && z >= -3 && z <= 3;
    const cells = ((x: number, y: number, z: number) => {
      if ((arm(x, z) || pond(x, z)) && y >= -2 && y <= -1) return Wt;
      if (arm(x, z) && y === 1) return S; // the roof
      if ((x === 2 || x === 4) && z >= -13 && z <= 13 && y === 0) return S; // its walls
      if ((x === 3 && (z === -13 || z === 13)) && y === 0) return S;
      return y < 0 ? S : A;
    }) as unknown as FishCells;
    const info: FishSearchInfo = { tried: 0 };
    const got = findFishSpots(cells, { x: 0.5, y: 0, z: 0.5 }, 32, 8, undefined, 1, info);
    expect(got).toHaveLength(1);
    expect(pond(got[0]!.water.x, got[0]!.water.z)).toBe(true);
    expect(STAND_FAIL_NEAR).toBe(2);
    // the arm alone: none, with the water it saw
    const none: FishSearchInfo = { tried: 0 };
    const armOnly = ((x: number, y: number, z: number) => (pond(x, z) ? (y < 0 ? S : A) : (cells as unknown as (x: number, y: number, z: number) => unknown)(x, y, z))) as unknown as FishCells;
    expect(findFishSpots(armOnly, { x: 0.5, y: 0, z: 0.5 }, 32, 8, undefined, 1, none)).toEqual([]);
    expect(none.water).toMatchObject({ x: 3, y: -1, z: 0 });
    expect(none.tried).toBeGreaterThan(0);
  });

  it('an undead horse\'s death is no animal\'s; the bow\'s no-line note only near and on foot at info', () => {
    expect([...UNDEAD_ANIMALS].sort()).toEqual(['skeleton_horse', 'zombie_horse']);
    expect(src('tasks/pve.ts')).toMatch(/if \(!e \|\| classify\(e\.type\) !== 'passive'\) return;\n\s+if \(UNDEAD_ANIMALS\.has\(bareType\(e\.type\)\)\) return;/);
    expect(NO_STAND_INFO_MAX).toBe(20);
    expect(src('tasks/bow-guard.ts')).toMatch(/if \(s\.why === 'out_of_reach' \|\| s\.dist > NO_STAND_INFO_MAX\) this\.log\.debug\(line\);/);
  });
});
