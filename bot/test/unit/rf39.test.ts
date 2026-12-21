/* eslint-disable @typescript-eslint/require-await -- the fakes answer like the async skills they stand for */
// Track RF39: the small faults of Realm check 37, on fakes. 1, the death's list of own drops: every pickup crosses its
// stack off (an enchanted crossbow too), the sweep's gains no pickup event crossed off are crossed off at its end, and a
// sweep that leaves none ends the list, so a mob's crossbow picked up later is loot; 2, drops far from the bot are said
// once, with where and how long (`!goto death` leads there); 3, the smelt: the walk home after a smelt away from home,
// no zero counts in the unload's kept list, OWNER_CLEAR on every axis. All but the `!goto death` check fail on 1dc9585e
// (no crossing off of gear the junk rule does not judge, no crossOff, no list end, no drops line, no smeltWalksHome,
// `0 cobblestone` kept, a barrel 2 up let through).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Chat, parseOwners } from '../../src/chat/chat.ts';
import { registerHardeningCommands } from '../../src/chat/commands.ts';
import { registerNavChat } from '../../src/chat/commands-nav.ts';
// (the new functions through their modules, so each case fails by itself on 1dc9585e)
import * as smeltCmd from '../../src/chat/commands-smelt.ts';
import type { TextPacket } from '../../src/connection/types.ts';
import { silentLogger } from '../../src/log.ts';
import { ownerClear, OWNER_CLEAR, smelterCellOk } from '../../src/skills/food/split.ts';
import { unloadLine, type UnloadReport } from '../../src/skills/home/logistics.ts';
import { planUnload, type UnloadSlot } from '../../src/skills/home/unloader.ts';
import { LootMarks } from '../../src/skills/inventory/owned.ts';
import type { NavGoal } from '../../src/skills/nav/goals.ts';
import * as afterDeath from '../../src/tasks/after-death.ts';
import { AfterDeath, DEATH_SWEEP_NEAR, type AfterDeathDeps } from '../../src/tasks/after-death.ts';
import { ProcessManager } from '../../src/tasks/process/manager.ts';
import { JOB_HOME_AT } from '../../src/tasks/pve.ts';
import type { RespawnEvent } from '../../src/tasks/respawn.ts';
import { attachAutoWaypoints } from '../../src/waypoints/auto.ts';
import { WaypointStore } from '../../src/waypoints/store.ts';
import type { BlockInfo, EntityInfo, ItemStack, Vec3 } from '../../src/world/types.ts';
import { connectAndSpawn, setup, type FakeClient } from './connection-fakes.ts';

const item = (name: string, count = 1, o: Partial<ItemStack> = {}): ItemStack => ({ name, count, networkId: 1, metadata: 0, ...o });
const UNBREAKING = [{ id: 17, lvl: 3 }];

// ---- the after-death coordinator on fakes (as rf36.test.ts), with the loot marks the pickups reach -------------------

interface World {
  slots: (ItemStack | null)[];
  entities: Map<bigint, EntityInfo>;
  pos: Vec3;
  dim: number;
  dead: boolean;
  emit: (e: RespawnEvent) => void;
  changed: () => void;
  ends: (() => void)[];
  /** entities the fake collect cannot reach (left lying) */
  stuck: Set<bigint>;
  /** a pickup event reaches the loot marks (false: the take came with no item, the Realm's silent sweep pickups) */
  events: boolean;
  said: string[];
  pm: ProcessManager;
  ad: AfterDeath;
  marks: LootMarks;
  t: number;
}

const itemEntity = (id: bigint, it: ItemStack, pos: Vec3): EntityInfo => ({ runtimeId: id, uniqueId: id, type: 'minecraft:item', item: it, pos, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, headYaw: 0, onGround: true, updatedAt: 0 });

function world(carried: ItemStack[]): World {
  const listeners: ((e: RespawnEvent) => void)[] = [];
  const inv: (() => void)[] = [];
  const w = {
    slots: Array.from({ length: 40 }, (_, i) => carried[i] ?? null),
    entities: new Map<bigint, EntityInfo>(),
    pos: { x: 0.5, y: 64, z: 0.5 },
    dim: 0,
    dead: false,
    ends: [] as (() => void)[],
    stuck: new Set<bigint>(),
    events: true,
    said: [] as string[],
    pm: new ProcessManager(),
    t: 1_000_000,
  } as unknown as World;
  w.emit = (e) => {
    if (e.kind === 'death') w.dead = true;
    if (e.kind === 'respawn') w.dead = false;
    for (const l of listeners) l(e);
  };
  w.changed = () => {
    for (const f of inv) f();
  };
  const d: AfterDeathDeps = {
    respawn: {
      onEvent: (fn) => {
        listeners.push(fn);
        return () => undefined;
      },
      afterHooks: (fn) => void w.ends.push(fn),
      get dead() {
        return w.dead;
      },
    },
    processes: w.pm,
    allSlots: () => w.slots,
    onInventory: (fn) => {
      inv.push(fn);
      return () => undefined;
    },
    keepInventory: () => false,
    entities: () => w.entities,
    position: () => w.pos,
    dimension: () => w.dim,
    collect: async (radius, _ticks, opts) => {
      const gained: Record<string, number> = {};
      for (const [id, e] of w.entities) {
        if (w.stuck.has(id) || !e.item || !opts?.origin || Math.hypot(e.pos.x - opts.origin.x, e.pos.y - opts.origin.y, e.pos.z - opts.origin.z) > radius || (opts.filter && !opts.filter(e.item))) continue;
        w.entities.delete(id);
        if (w.events) w.marks.picked(e.item, false); // the take event comes first
        const to = w.slots.findIndex((s, i) => !s && i < 36);
        w.slots[to] = { ...e.item };
        w.marks.update();
        gained[e.item.name] = (gained[e.item.name] ?? 0) + e.item.count;
      }
      return { ok: true, gained, pickedUp: Object.keys(gained).length, skipped: 0, ticks: 20, corrections: 0 };
    },
    cancel: () => undefined,
    say: (line) => void w.said.push(line),
    now: () => w.t,
  };
  w.marks = new LootMarks({ slots: () => w.slots, now: () => w.t });
  w.ad = new AfterDeath(d);
  w.marks.ownDrop = (it) => w.ad.ownDrop(it);
  return w;
}

function dieAndRespawn(w: World, at: Vec3, feet: Vec3): void {
  w.slots.fill(null);
  w.changed();
  w.marks.update();
  w.emit({ kind: 'death', death: { n: 2, ts: '', cause: 'death.attack.generic', messages: [], at } });
  w.pos = feet;
  w.emit({ kind: 'respawn', feet, death: { n: 2, ts: '', cause: 'death.attack.generic', messages: [], at } });
}

/** Let the sweep run its rounds while the bot stands at the spot. */
async function sweep(w: World): Promise<void> {
  for (let i = 0; i < 4; i++) {
    w.t += 3100;
    w.pm.tick();
    await vi.advanceTimersByTimeAsync(0);
  }
}

/** A plain crossbow off an armour stand at the bot's feet, picked up: loot or not. */
function mobCrossbow(w: World): number {
  const foreign = item('crossbow', 1, { damage: 200 });
  w.t += 174_000; // 2.9 min later
  w.marks.picked(foreign, false);
  const to = w.slots.findIndex((s, i) => !s && i < 36);
  w.slots[to] = foreign;
  w.marks.update();
  return w.marks.lootCount(foreign);
}

describe('1: the death\'s list of own drops', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const SPOT = { x: 332.5, y: 57, z: -53.5 };
  const KIT = [item('crossbow', 1, { damage: 213, enchants: UNBREAKING }), item('iron_sword', 1, { damage: 70 }), item('netherite_pickaxe', 1, { enchants: [{ id: 15, lvl: 5 }] }), item('firework_rocket', 64)];

  const lay = (w: World): void => {
    KIT.forEach((s, i) => w.entities.set(BigInt(i + 1), itemEntity(BigInt(i + 1), { ...s }, { x: SPOT.x + i, y: 57, z: SPOT.z })));
  };

  it('the Realm\'s case: its own (enchanted) crossbow swept, then a mob\'s plain crossbow picked up: that one is loot (before: `crossbow of mine`)', async () => {
    const w = world(KIT.map((s) => ({ ...s })));
    w.changed();
    dieAndRespawn(w, SPOT, { ...SPOT });
    lay(w);
    await sweep(w);
    expect(w.slots.filter((s) => s).map((s) => s!.name).sort()).toEqual(['crossbow', 'firework_rocket', 'iron_sword', 'netherite_pickaxe']);
    expect(w.ad.current()?.ended).toBe(true); // the sweep left none: the list is over
    expect(mobCrossbow(w)).toBe(1);
  });

  it('every pickup crosses its stack off by identity then name, gear the junk rule never judges too; one more of the same is no longer its own', () => {
    const w = world(KIT.map((s) => ({ ...s })));
    w.changed();
    dieAndRespawn(w, SPOT, { x: 0.5, y: 64, z: 0.5 });
    // the enchanted crossbow, picked up in passing on a walk (no sweep): crossed off though it is never loot
    w.marks.picked(item('crossbow', 1, { damage: 213, enchants: UNBREAKING }), false);
    expect(w.ad.current()?.left.get('crossbow|213|17:3')).toBe(0);
    expect(w.ad.ownDrop(item('crossbow', 1, { damage: 200 }))).toBe(false);
    // rockets by count: 40 then 24 then none
    expect(w.ad.ownDrop(item('firework_rocket', 40))).toBe(true);
    expect(w.ad.ownDrop(item('firework_rocket', 24))).toBe(true);
    expect(w.ad.ownDrop(item('firework_rocket', 1))).toBe(false);
    // the sword's wear read differently off the ground: by name
    expect(w.ad.ownDrop(item('iron_sword', 1, { damage: 0 }))).toBe(true);
    expect(w.ad.ownDrop(item('iron_sword', 1, { damage: 70 }))).toBe(false);
  });

  it('a sweep whose pickups came with no item event: its gains are crossed off at its end; stacks still lying keep the list open', async () => {
    const w = world(KIT.map((s) => ({ ...s })));
    w.changed();
    dieAndRespawn(w, SPOT, { ...SPOT });
    lay(w);
    w.stuck.add(4n); // the rockets cannot be reached
    w.events = false;
    await sweep(w);
    const dd = w.ad.current()!;
    expect(dd.ended).toBeUndefined();
    expect(dd.left.get('crossbow|213|17:3')).toBe(0);
    expect(dd.left.get('iron_sword|70|')).toBe(0);
    expect(dd.left.get('firework_rocket|0|')).toBe(64);
    w.events = true;
    expect(mobCrossbow(w)).toBe(1); // before: matched the crossbow still on the list by name
    // the rockets are still its own when they are picked up
    expect(w.ad.ownDrop(item('firework_rocket', 64))).toBe(true);
  });
});

// ---- 2: where far drops lie ------------------------------------------------------------------------------------------

describe('2: drops far from the bot are said once', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const KIT = [item('iron_sword', 1), item('cooked_beef', 32)];
  const FAR = { x: 426.5, y: 77, z: -73.5 };
  const RESPAWN = { x: 319.5, y: 67, z: -52.5 };

  it('the Realm\'s case 1: died 108 off the respawn, home and re-kit over 18 s later: the line once, with the time left', () => {
    const w = world(KIT.map((s) => ({ ...s })));
    w.changed();
    dieAndRespawn(w, FAR, RESPAWN);
    w.t += 18_000;
    w.pos = { x: 343.5, y: 57, z: -52.5 }; // home
    for (const e of w.ends) e();
    expect(w.said).toEqual(['my things lie at 426 77 -74 (88 off) for about 5 min more: !goto death fetches them']);
    for (const e of w.ends) e(); // a later respawn's hooks: not again
    expect(w.said.length).toBe(1);
  });

  it('near the spot (the sweep\'s), all picked up, or another dimension: no line or the dimension\'s words', async () => {
    // near: the sweep picks them up, nothing said
    const w = world(KIT.map((s) => ({ ...s })));
    w.changed();
    dieAndRespawn(w, FAR, { x: FAR.x + DEATH_SWEEP_NEAR - 4, y: 77, z: FAR.z });
    for (const e of w.ends) e();
    expect(w.said).toEqual([]);
    // died in the Nether, home in the overworld
    const n = world(KIT.map((s) => ({ ...s })));
    n.changed();
    n.dim = 1;
    n.slots.fill(null);
    n.changed();
    n.emit({ kind: 'death', death: { n: 1, ts: '', cause: 'death.attack.mob', messages: [], at: { x: 10.5, y: 40, z: 10.5 } } });
    n.dim = 0;
    n.emit({ kind: 'respawn', feet: RESPAWN, death: undefined });
    for (const e of n.ends) e();
    expect(n.said).toEqual(['my things lie at 10 40 10 in the Nether, for 5 min once I am near']);
    // the void: nothing to say
    const v = world(KIT.map((s) => ({ ...s })));
    v.changed();
    v.slots.fill(null);
    v.changed();
    v.emit({ kind: 'death', death: { n: 1, ts: '', cause: 'death.attack.outOfWorld', messages: [], at: FAR } });
    v.emit({ kind: 'respawn', feet: RESPAWN, death: undefined });
    for (const e of v.ends) e();
    expect(v.said).toEqual([]);
  });

  it('dropsWhereLine: the clock ran (near) or starts when someone comes near; gone after 5 min', () => {
    expect(afterDeath.dropsWhereLine({ spot: FAR, off: 108.2, sinceMs: 62_000, near: true, goto: true })).toBe('my things lie at 426 77 -74 (108 off) for about 4 min more: !goto death fetches them');
    expect(afterDeath.dropsWhereLine({ spot: FAR, off: 400, sinceMs: 62_000, near: false, goto: true })).toBe('my things lie at 426 77 -74 (400 off), for 5 min once I am near: !goto death fetches them');
    expect(afterDeath.dropsWhereLine({ spot: FAR, off: 108, sinceMs: 300_001, near: true, goto: true })).toBeUndefined();
    expect(afterDeath.dropsWhereLine({ spot: FAR, off: 108, sinceMs: 290_000, near: true, goto: true })).toContain('for about 1 min more');
  });
});

describe('2: `!goto death` walks to the death waypoint', () => {
  let client: FakeClient;
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('the death sets the waypoint; !goto death walks to its block', async () => {
    const { conn, clients } = setup({ username: 'Bot' });
    const chat = new Chat(conn, { owners: parseOwners([]), log: silentLogger, maxReplies: 100 });
    const store = new WaypointStore();
    const walks: NavGoal[] = [];
    let onEvent: ((e: { kind: string; death?: { at?: Vec3 } }) => void) | undefined;
    attachAutoWaypoints({ store, conn: { on: () => () => undefined }, respawn: { onEvent: (fn) => ((onEvent = fn), () => (onEvent = undefined)) } });
    registerNavChat(chat, {
      store,
      position: () => ({ x: 343.5, y: 57, z: -52.5 }),
      walk: (goal: NavGoal) => {
        walks.push(goal);
        return Promise.resolve({ ok: true });
      },
    });
    registerHardeningCommands(chat, { health: () => ({ health: 20, deaths: 0, dead: false }), goto: () => Promise.resolve({ ok: false, reason: 'old goto' }), position: () => undefined });
    chat.start();
    client = await connectAndSpawn(conn, clients);
    onEvent!({ kind: 'death', death: { at: { x: 426.5, y: 77, z: -73.5 } } });
    client.sent = [];
    const msg: TextPacket = { needs_translation: false, category: 'authored', type: 'announcement', source_name: 'Server', message: '[Server] !goto death', xuid: '' };
    client.receive('text', msg);
    await vi.advanceTimersByTimeAsync(60);
    expect(client.sentOf('text').map((p) => String(p.message))[0]).toBe('walking to death (426 77 -74)');
    expect(walks).toEqual([{ type: 'block', p: { x: 426, y: 77, z: -74 } }]);
  });
});

// ---- 3: the smelt ---------------------------------------------------------------------------------------------------

describe('3: the smelt\'s end, the unload line, OWNER_CLEAR', () => {
  const HOME = { x: 343, y: 57, z: -53 };

  it('a smelt from home that ended at its stand 30 off walks home at once; not when stopped, not from far, not when home', () => {
    const from = { x: 323.6, y: 57, z: -49.5 };
    const stand = { x: 314.5, y: 64, z: -58.6 };
    expect(smeltCmd.smeltWalksHome({ from, end: stand, home: HOME, reason: 'done' })).toBe(true);
    expect(smeltCmd.smeltWalksHome({ from, end: stand, home: HOME, reason: 'interrupted' })).toBe(false);
    expect(smeltCmd.smeltWalksHome({ from: { x: 560, y: 64, z: -53 }, end: stand, home: HOME, reason: 'done' })).toBe(false);
    expect(smeltCmd.smeltWalksHome({ from, end: { x: HOME.x + JOB_HOME_AT - 1, y: 57, z: -53 }, home: HOME, reason: 'done' })).toBe(false);
    expect(smeltCmd.smeltWalksHome({ from, end: stand, home: undefined, reason: 'done' })).toBe(false);
  });

  it('an unload whose cobblestone a !smelt claimed while the reserve held it all: no `0 cobblestone` kept', () => {
    const slots: UnloadSlot[] = [
      { slot: 0, name: 'cobblestone', count: 16 },
      { slot: 1, name: 'raw_iron', count: 8 },
    ];
    const chest = { key: 'c', pos: { x: 0, y: 0, z: 0 }, kind: 'chest', free: 20, contents: {}, room: {}, boxes: { empty: 0, full: 0 } };
    const plan = planUnload(slots, [chest], { reserve: 16, hold: new Set(['cobblestone', 'raw_iron']) });
    expect(plan.kept.every((k) => k.count > 0)).toBe(true);
    expect(plan.kept.filter((k) => k.name === 'cobblestone')).toEqual([{ name: 'cobblestone', count: 16, why: 'reserve' }]);
    const rep: UnloadReport = { ok: false, reason: 'interrupted', moved: [], kept: [{ name: 'cobblestone', count: 16, why: 'reserve' }, { name: 'cobblestone', count: 0, why: 'kept' }], left: [], boxes: 0, emptied: 0, chests: 0, requests: 0, shared: 0, ms: 0 };
    expect(unloadLine(rep)).not.toMatch(/\b0 cobblestone/);
    expect(unloadLine(rep)).toContain('kept 16 cobblestone');
  });

  it('OWNER_CLEAR is Chebyshev: a barrel 2 off in x and y and 1 in z keeps the cooker off (the Realm\'s 315 64 -59 and 317 66 -58)', () => {
    const AIR: BlockInfo = { name: 'air', stateId: 0, states: {}, hardness: 0, solid: false, boxes: [] };
    const BARREL: BlockInfo = { name: 'barrel', stateId: 1, states: {}, hardness: 2.5, solid: true, boxes: [] };
    const at = (b: Vec3) => (p: Vec3): BlockInfo => (p.x === b.x && p.y === b.y && p.z === b.z ? BARREL : AIR);
    const cell = { x: 315, y: 64, z: -59 };
    expect(OWNER_CLEAR).toBe(2);
    expect(smelterCellOk(at({ x: 317, y: 66, z: -58 }), cell)).toBe(false);
    expect(ownerClear(at({ x: 317, y: 66, z: -58 }), cell)).toBe(false);
    expect(smelterCellOk(at({ x: 315, y: 62, z: -59 }), cell)).toBe(false); // 2 under
    expect(smelterCellOk(at({ x: 315, y: 67, z: -59 }), cell)).toBe(true); // 3 up: clear
    expect(smelterCellOk(at({ x: 318, y: 64, z: -59 }), cell)).toBe(true); // 3 across: clear
  });
});
