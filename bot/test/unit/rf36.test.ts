/* eslint-disable @typescript-eslint/require-await -- the fakes answer like the async skills they stand for */
// Track RF36: the faults of Realm check 36, on fakes. 1, after a death that lost the bot's things the way home and the
// re-kit come before every chore (the manager's hold lets the drops' pick-up through; the respawn's hooks end it; the
// ender chest judged from home); 2, the bot's own death drops swept from the spot; 3, the junk rule keeps the bot's own
// gear (the loot marks: only pickups from the ground that were not its own are mob loot) and what the vault's emergency box
// lacks; 4, the vault: a chest whose read has none to take is not opened, food from the bot's surplus over its keep,
// `rockets: only in boxes at home`, the Silk Touch wording and the away note's reason. None can pass on 71adbab9 (no
// after-death module, no loot marks, no `from`, no rekitPlan, no enchanted count, no silkResult).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RuntimeSettings } from '../../src/config/settings.ts';
import { ENDER_CHEST, EnderMemory, EnderOps, type EnderDeps } from '../../src/skills/home/ender.ts';
import { planUnload, type UnloadSlot } from '../../src/skills/home/unloader.ts';
import { DEFAULT_VAULT_KIT } from '../../src/skills/home/vault-kit.ts';
import { foodSurplus, nextVaultStep, noneToTake, readLedger, rekitPlan, rekitWhy, takeableIn, vaultDiff, type VaultAvail } from '../../src/skills/home/vault.ts';
import { junkOf, type JunkItem } from '../../src/skills/inventory/junk.ts';
import { gearKey, guardedNames, LootMarks, ownedGearSlots, setGearWants, setLootMarks } from '../../src/skills/inventory/owned.ts';
import { outcomeOf } from '../../src/events/jobs.ts';
import { AFTER_DEATH_HOLD_MS, AfterDeath, deathLost, deathSnapshot, DEATH_SWEEP_NEAR, type AfterDeathDeps } from '../../src/tasks/after-death.ts';
import { BaseProcess, PRIORITY, ProcessManager, type ProcessKind, type ProcessStatus } from '../../src/tasks/process/manager.ts';
import { makeSilkPickaxe, noSilkBookWords, silkPrecheck, silkResult, type SilkDeps } from '../../src/tasks/process/silk.ts';
import { RespawnController, type RespawnEvent } from '../../src/tasks/respawn.ts';
import type { ChestRecord } from '../../src/world/cache/chests.ts';
import type { BlockInfo, EntityInfo, ItemStack, Vec3 } from '../../src/world/types.ts';
import { connectAndSpawn, setup } from './connection-fakes.ts';

const item = (name: string, count = 1, o: Partial<ItemStack> = {}): ItemStack => ({ name, count, networkId: 1, metadata: 0, ...o });
const SHARP = [{ id: 9, lvl: 3 }];
const rec = (x: number, contents: Record<string, number>, o: Partial<ChestRecord> = {}): ChestRecord => ({ x, y: 0, z: 0, kind: 'chest', size: 27, free: 20, stacks: 3, contents, room: {}, boxes: { empty: 0, full: 0 }, double: false, readAt: 1, ...o });

/** A process that wants the body while `want` (the brake test's). */
class P extends BaseProcess {
  readonly name: string;
  readonly kind: ProcessKind;
  want = true;
  started = 0;
  private readonly prio: number;
  constructor(name: string, kind: ProcessKind, prio: number) {
    super();
    this.name = name;
    this.kind = kind;
    this.prio = prio;
    this.persistent = kind === 'auto';
  }
  get priority(): number {
    return this.prio;
  }
  override wants(): boolean {
    return !this.done && this.want;
  }
  protected run(): void {
    this.started++;
  }
  protected halt(): void {}
  status(): ProcessStatus {
    return { line: `${this.name} line` };
  }
}

// ---- 1: the hold -----------------------------------------------------------------------------------------------------

describe('1: the chores wait after a death that lost the bot\'s things', () => {
  it('a trip hold that lets `drops` through: the food chore and the bow kit wait, the walk home and the drops run (before: the food chore hunted at once)', () => {
    const pm = new ProcessManager();
    const food = pm.add(new P('food', 'auto', PRIORITY.chore));
    const kit = pm.add(new P('home-chore', 'auto', PRIORITY.chore));
    const drops = pm.add(new P('drops', 'auto', PRIORITY.chore + 2));
    drops.want = false;
    const release = pm.own('after my death: the way home, my drops and the re-kit first', ['drops']);
    pm.tick();
    expect(pm.active).toBeUndefined();
    const home = pm.add(new P('home', 'auto', PRIORITY.home));
    pm.tick();
    expect(pm.active).toBe(home);
    drops.want = true;
    pm.tick();
    expect(pm.active).toBe(drops); // the drops come before the walk home
    drops.want = false;
    pm.tick();
    expect(pm.active).toBe(home);
    // a second hold (a flight's) holds the drops too
    const fly = pm.own('a flight');
    drops.want = true;
    pm.tick();
    expect(pm.active).toBe(home);
    fly();
    drops.want = false;
    home.want = false;
    release();
    pm.tick();
    expect([food, kit]).toContain(pm.active);
  });

  it('the respawn controller tells afterHooks when its hooks are over, and also with no hook', async () => {
    vi.useFakeTimers();
    try {
      const EYE = (x: number, z: number) => ({ x, y: -58.38, z });
      const { conn, clients } = setup();
      const r = new RespawnController(conn, { respawnDelayMs: 10, position: () => ({ x: 3, y: -60, z: 4 }) });
      r.start();
      const client = await connectAndSpawn(conn, clients, 9n);
      const order: string[] = [];
      r.afterHooks(() => order.push('end'));
      const die = async (): Promise<void> => {
        client.receive('death_info', { cause: 'death.attack.generic', messages: ['UnitBot'] });
        client.receive('respawn', { position: EYE(0.5, 0.5), state: 0, runtime_entity_id: 0n });
        await vi.advanceTimersByTimeAsync(20);
        client.receive('respawn', { position: EYE(8.5, 8.5), state: 1, runtime_entity_id: 0n });
        await vi.advanceTimersByTimeAsync(60);
      };
      await die();
      expect(order).toEqual(['end']); // no hook: at once
      r.afterRespawn(async () => {
        order.push('home');
      });
      r.afterRespawn(async () => {
        order.push('re-kit');
      });
      await die();
      await vi.advanceTimersByTimeAsync(10);
      expect(order).toEqual(['end', 'home', 're-kit', 'end']);
    } finally {
      vi.useRealTimers();
    }
  });
});

// ---- the after-death coordinator on fakes --------------------------------------------------------------------------

interface World {
  slots: (ItemStack | null)[];
  entities: Map<bigint, EntityInfo>;
  pos: Vec3;
  dead: boolean;
  keep: boolean | undefined;
  emit: (e: RespawnEvent) => void;
  changed: () => void;
  ends: (() => void)[];
  collects: { radius: number; origin?: Vec3 | undefined }[];
  pm: ProcessManager;
  ad: AfterDeath;
  t: number;
}

const itemEntity = (id: bigint, it: ItemStack, pos: Vec3): EntityInfo => ({ runtimeId: id, uniqueId: id, type: 'minecraft:item', item: it, pos, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, headYaw: 0, onGround: true, updatedAt: 0 });

function world(o: { keep?: boolean | undefined; carried?: ItemStack[] } = {}): World {
  const listeners: ((e: RespawnEvent) => void)[] = [];
  const inv: (() => void)[] = [];
  const w = {
    slots: Array.from({ length: 40 }, (_, i) => o.carried?.[i] ?? null),
    entities: new Map<bigint, EntityInfo>(),
    pos: { x: 0.5, y: 64, z: 0.5 },
    dead: false,
    keep: 'keep' in o ? o.keep : false,
    ends: [] as (() => void)[],
    collects: [] as { radius: number; origin?: Vec3 | undefined }[],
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
    keepInventory: () => w.keep,
    entities: () => w.entities,
    position: () => w.pos,
    dimension: () => 0,
    collect: async (radius, _ticks, opts) => {
      w.collects.push({ radius, origin: opts?.origin });
      const gained: Record<string, number> = {};
      for (const [id, e] of w.entities) {
        if (!e.item || !opts?.origin || Math.hypot(e.pos.x - opts.origin.x, e.pos.y - opts.origin.y, e.pos.z - opts.origin.z) > radius || (opts.filter && !opts.filter(e.item))) continue;
        w.entities.delete(id);
        const to = w.slots.findIndex((s, i) => !s && i < 36);
        w.slots[to] = { ...e.item };
        gained[e.item.name] = (gained[e.item.name] ?? 0) + e.item.count;
      }
      return { ok: true, gained, pickedUp: Object.keys(gained).length, skipped: 0, ticks: 20, corrections: 0 };
    },
    cancel: () => undefined,
    now: () => w.t,
  };
  w.ad = new AfterDeath(d);
  return w;
}

const KIT = [item('netherite_pickaxe', 1, { enchants: [{ id: 15, lvl: 5 }] }), item('crossbow', 1, { damage: 160 }), item('firework_rocket', 64), item('cooked_beef', 32)];

function dieAndRespawn(w: World, at: Vec3, feet: Vec3): void {
  // the server's clear comes before the death event (the snapshot is the last inventory with anything in it)
  w.slots.fill(null);
  w.changed();
  w.emit({ kind: 'death', death: { n: 1, ts: '', cause: 'death.attack.generic', messages: [], at } });
  w.pos = feet;
  w.emit({ kind: 'respawn', feet, death: { n: 1, ts: '', cause: 'death.attack.generic', messages: [], at } });
}

describe('1 and 2: the after-death coordinator', () => {
  let timers = false;
  beforeEach(() => {
    vi.useFakeTimers();
    timers = true;
  });
  afterEach(() => {
    if (timers) vi.useRealTimers();
  });

  it('the snapshot is the inventory before the clear: not the fullest of the last 3 s, not the clear\'s last stack', () => {
    // bds-home: a /clear and a /give of a smaller kit 2 s before the death (the fullest was the kit of before), and the
    // clear's slot by slot updates partly before the death event (it found 1 stack of 5 left)
    const w = world({ carried: KIT });
    w.changed();
    w.slots.fill(null);
    w.changed();
    w.t += 1000;
    w.slots[0] = item('iron_sword', 1);
    w.changed();
    w.slots[1] = item('bread', 16);
    w.changed();
    w.t += 1000;
    w.slots[0] = null; // the clear begins before the death event
    w.changed();
    w.t += 10;
    dieAndRespawn(w, { x: 20, y: 64, z: 0 }, { x: 0.5, y: 64, z: 0.5 });
    expect(w.ad.carriedBefore().map((s) => s.name)).toEqual(['iron_sword', 'bread']);
    expect(w.ad.ownDrop(item('firework_rocket', 64))).toBe(false);
    expect(w.ad.ownDrop(item('iron_sword', 1))).toBe(true);
    // a long-held kit, cleared one slot at a time right at the death
    const t = 100_000;
    const kit = [item('iron_sword', 1), item('bread', 16), item('firework_rocket', 64)];
    expect(deathSnapshot([{ at: 0, slots: kit }, { at: t - 5, slots: kit.slice(1) }, { at: t - 2, slots: kit.slice(2) }, { at: t, slots: [] }], t)).toEqual(kit);
    expect(deathSnapshot([{ at: 0, slots: kit }], t)).toEqual(kit);
    expect(deathSnapshot([], t)).toEqual([]);
  });

  it('keepInventory off: the death\'s things remembered (taken before the clear), the chores held until the hooks end', () => {
    const w = world({ carried: KIT });
    w.changed();
    const food = w.pm.add(new P('food', 'auto', PRIORITY.chore));
    dieAndRespawn(w, { x: 20, y: 64, z: 0 }, { x: 0.5, y: 64, z: 0.5 });
    expect(w.ad.lostGear()).toBe(true);
    expect(w.ad.carriedBefore().map((s) => s.name)).toEqual(KIT.map((s) => s.name));
    expect(w.ad.holding).toBe(true);
    w.pm.tick();
    expect(w.pm.active).toBeUndefined(); // the hunt waits
    for (const e of w.ends) e(); // the trip home and the re-kit hook are over
    expect(w.ad.holding).toBe(false);
    w.pm.tick();
    expect(w.pm.active).toBe(food);
  });

  it('the hold ends by itself after AFTER_DEATH_HOLD_MS, and at a new death', () => {
    const w = world({ carried: KIT });
    w.changed();
    dieAndRespawn(w, { x: 20, y: 64, z: 0 }, { x: 0.5, y: 64, z: 0.5 });
    expect(w.ad.holding).toBe(true);
    vi.advanceTimersByTime(AFTER_DEATH_HOLD_MS + 10);
    expect(w.ad.holding).toBe(false);
    w.slots[0] = item('stone_sword');
    w.changed();
    dieAndRespawn(w, { x: 20, y: 64, z: 0 }, { x: 0.5, y: 64, z: 0.5 });
    expect(w.ad.holding).toBe(true);
    w.emit({ kind: 'death', death: { n: 3, ts: '', cause: 'x', messages: [], at: undefined } });
    expect(w.ad.holding).toBe(false);
  });

  it('keepInventory on (the Realm): nothing dropped, no hold; unknown: the respawned inventory decides', () => {
    expect(deathLost(true, KIT, [])).toBe(false);
    expect(deathLost(false, KIT, KIT)).toBe(true);
    expect(deathLost(undefined, KIT, KIT)).toBe(false);
    expect(deathLost(undefined, KIT, [])).toBe(true);
    expect(deathLost(false, [], [])).toBe(false);
    const w = world({ keep: true, carried: KIT });
    w.changed();
    w.emit({ kind: 'death', death: { n: 1, ts: '', cause: 'x', messages: [], at: { x: 1, y: 64, z: 1 } } });
    w.emit({ kind: 'respawn', feet: { x: 0, y: 64, z: 0 }, death: undefined });
    expect(w.ad.holding).toBe(false);
    expect(w.ad.lostGear()).toBe(false);
  });

  it('2: its own drops within 8 of the spot are swept while it is within DEATH_SWEEP_NEAR; a far one is left; a drop picked up is its own', async () => {
    const w = world({ carried: KIT });
    w.changed();
    const spot = { x: 100.5, y: 64, z: 0.5 };
    dieAndRespawn(w, spot, { x: 0.5, y: 64, z: 0.5 });
    // the rockets 5 off the spot, the pickaxe 3 off, a stranger's stone 12 off (not within 8)
    w.entities.set(1n, itemEntity(1n, KIT[2]!, { x: 105.5, y: 64, z: 0.5 }));
    w.entities.set(2n, itemEntity(2n, KIT[0]!, { x: 100.5, y: 64, z: 3.5 }));
    w.entities.set(3n, itemEntity(3n, item('crossbow', 1, { damage: 160 }), { x: 100.5, y: 64, z: 12.5 }));
    // a pickup of one of its own stacks is its own again (the loot marks ask); one more of the same is not
    expect(w.ad.ownDrop(item('crossbow', 1, { damage: 160 }))).toBe(true);
    expect(w.ad.ownDrop(item('crossbow', 1, { damage: 160 }))).toBe(false);
    expect(w.ad.ownDrop(item('crossbow', 1, { damage: 3 }))).toBe(false);
    w.pm.tick();
    expect(w.pm.active).toBeUndefined(); // 100 blocks off: it never walks back
    expect(w.ad.sweep.due()).toBe(false);
    // right after the respawn the body's model may still hold the death spot (bds-home: a sweep began 60 blocks off)
    w.pos = { ...spot };
    expect(w.ad.sweep.due()).toBe(false);
    w.pos = { x: 100.5 - DEATH_SWEEP_NEAR + 6, y: 64, z: 0.5 }; // 26 off the spot
    w.t += 3100;
    w.pm.tick();
    expect(w.pm.active?.name).toBe('drops'); // through the hold, before the walk home
    await vi.advanceTimersByTimeAsync(0);
    expect(w.collects).toEqual([{ radius: 8, origin: spot }]);
    expect(w.slots.filter((s) => s).map((s) => s!.name).sort()).toEqual(['firework_rocket', 'netherite_pickaxe']);
    expect(w.entities.has(3n)).toBe(true); // 12 off: left
    expect(w.ad.sweep.due()).toBe(false);
    await expect(w.ad.settle(() => false, 1000)).resolves.toBe(true);
    // Track RF39: the sweep left none within 8 of the spot: the death's list is over, a crossbow picked up now is loot
    expect(w.ad.ownDrop(item('crossbow', 1, { damage: 160 }))).toBe(false);
  });
});

// ---- 1: the ender chest judged from home ----------------------------------------------------------------------------

describe('1: the re-kit judges the ender chest from home and from the respawn point', () => {
  const AIR: BlockInfo = { name: 'air', stateId: 0, states: {}, hardness: 0, solid: false, boxes: [] };
  const ENDER: BlockInfo = { name: 'ender_chest', stateId: 2, states: {}, hardness: 22.5, solid: true, boxes: [] };
  const ender = (pos: Vec3): EnderOps => {
    const at = { x: 2, y: 64, z: 2 };
    const d: EnderDeps = {
      skills: {} as EnderDeps['skills'],
      inventory: { slots: Array.from({ length: 36 }, () => null) },
      blockAt: (p) => (p.x === at.x && p.y === at.y && p.z === at.z ? ENDER : AIR),
      find: (o, r) => (Math.hypot(at.x - o.x, at.y - o.y, at.z - o.z) <= r ? [at] : []),
      position: () => pos,
      dimension: () => 0,
      home: () => ({ x: 0, y: 64, z: 0 }),
      homeRadius: () => 16,
      memory: () => new EnderMemory(),
      spots: () => [],
    };
    return new EnderOps(d);
  };
  it('110 blocks off after a hunt: none near the body (the Realm\'s line), one from home', () => {
    const e = ender({ x: 110, y: 64, z: 0 });
    expect(e.why({ needSilk: true })).toBe('I carry no ender chest and know none near (!get ender_chest makes one)');
    expect(e.why({ needSilk: true, from: { x: 0.5, y: 64, z: 0.5 } })).toBeUndefined();
    expect(ender({ x: 1, y: 64, z: 1 }).why({ needSilk: true })).toBeUndefined();
    expect(ENDER.name).toBe(ENDER_CHEST);
  });
});

// ---- 1 and 2: the re-kit fills what is still missing ---------------------------------------------------------------

describe('2: the re-kit after the sweep fills only what is still missing', () => {
  const l = readLedger([{ name: 'undyed_shulker_box', count: 1, box: { contents: { iron_helmet: 1, golden_chestplate: 1, iron_leggings: 1, iron_boots: 1, iron_sword: 1, diamond_pickaxe: 1, stone_axe: 1, iron_shovel: 1, cooked_beef: 32, cobblestone: 64 }, used: 10 } }], new Map([[0, 'emergency']]), 1);
  const before = KIT.concat([item('netherite_helmet'), item('netherite_sword')]);
  it('bare: the whole box (as before); its pickaxe back but no helmet or sword: those two and the food', () => {
    expect(rekitPlan(DEFAULT_VAULT_KIT, l, [], [], before)).toEqual({});
    const p = rekitPlan(DEFAULT_VAULT_KIT, l, [], [item('netherite_pickaxe'), item('crossbow')], before);
    expect(p.parts).toEqual(['helmet', 'sword', 'food']);
    expect(p.only?.names.sort()).toEqual(['cooked_beef', 'iron_helmet', 'iron_sword']);
    // everything back: no re-kit; keepInventory (no `before`): as before
    expect(rekitPlan(DEFAULT_VAULT_KIT, l, [item('netherite_helmet')], [item('netherite_pickaxe'), item('netherite_sword'), item('cooked_beef', 9)], before).why).toBe('I still have my gear');
    expect(rekitPlan(DEFAULT_VAULT_KIT, l, [], [item('netherite_pickaxe')]).why).toBe('I still have my gear');
    expect(rekitWhy(DEFAULT_VAULT_KIT, l, [], [])).toBeUndefined();
    // its things all swept back and the box empty: no word of the empty box (RC36's case 1d with a vault)
    const empty = readLedger([{ name: 'undyed_shulker_box', count: 1, box: { contents: {}, used: 0 } }], new Map([[0, 'emergency']]), 1);
    expect(rekitPlan(DEFAULT_VAULT_KIT, empty, [], [item('netherite_pickaxe'), item('netherite_sword'), item('netherite_helmet'), item('cooked_beef', 9)], before).why).toBe('I still have my gear');
    expect(rekitPlan(DEFAULT_VAULT_KIT, empty, [], [], before).why).toBe('the emergency box is empty');
  });
});

// ---- 3: the junk rule keeps the bot's own gear ----------------------------------------------------------------------

describe('3: only mob loot is junk', () => {
  const inv = {};
  afterEach(() => {
    setLootMarks(inv, undefined);
    setGearWants(inv, undefined);
  });

  it('the loot marks: a mob\'s crossbow picked up is loot; the bot\'s own (carried, from the vault, its own throw or death drop) is not', () => {
    let t = 0;
    const slots: (ItemStack | null)[] = Array.from({ length: 40 }, () => null);
    slots[3] = item('crossbow', 1, { damage: 160 }); // its own, carried when the session began
    slots[4] = item('golden_chestplate'); // out of the vault's emergency box
    const m = new LootMarks({ slots: () => slots, now: () => t });
    setLootMarks(inv, m);
    expect([...ownedGearSlots(inv)].sort()).toEqual([3, 4]);
    // a pillager's crossbow: the take first, its slot a tick later
    m.picked(item('crossbow', 1, { damage: 300 }), false);
    t += 50;
    slots[10] = item('crossbow', 1, { damage: 300 });
    m.update();
    expect([...ownedGearSlots(inv)].sort()).toEqual([3, 4]);
    // the slot update before the take (it happens): still loot
    slots[11] = item('iron_sword', 1, { damage: 40 });
    m.update();
    t += 50;
    m.picked(item('iron_sword', 1, { damage: 40 }), false);
    expect(m.lootCount(item('iron_sword', 1, { damage: 40 }))).toBe(1);
    // its own throw back, and a stack of its death (ownDrop): its own
    m.ownDrop = (it) => it.name === 'iron_helmet';
    m.picked(item('iron_helmet'), false);
    slots[12] = item('iron_helmet');
    m.picked(item('stone_sword'), true);
    slots[13] = item('stone_sword');
    t += 50;
    m.update();
    expect([...ownedGearSlots(inv)].sort((a, b) => a - b)).toEqual([3, 4, 12, 13]);
    // the loot moved within the inventory stays loot; stored, it is gone (back from a chest: its own)
    slots[20] = slots[10];
    slots[10] = null;
    m.update();
    expect(ownedGearSlots(inv).has(20)).toBe(false);
    slots[20] = null;
    m.update();
    t += 5000;
    slots[21] = item('crossbow', 1, { damage: 300 });
    m.update();
    expect(ownedGearSlots(inv).has(21)).toBe(true);
    // an enchanted piece is never loot (never junk either)
    m.picked(item('iron_sword', 1, { enchants: SHARP }), false);
    expect(gearKey(item('iron_sword', 1, { enchants: SHARP }))).toBe('iron_sword|0|9:3');
  });

  it('the unload: its own crossbow and the emergency kit\'s pieces are stored, the mob\'s junk thrown (before: all thrown)', () => {
    const slots: UnloadSlot[] = [
      { slot: 0, name: 'netherite_sword', count: 1 },
      { slot: 3, name: 'crossbow', count: 1, damage: 160 },
      { slot: 4, name: 'golden_chestplate', count: 1 },
      { slot: 5, name: 'chainmail_helmet', count: 1 },
      { slot: 6, name: 'iron_sword', count: 1 },
      { slot: 10, name: 'crossbow', count: 1, damage: 300 },
      { slot: 11, name: 'rotten_flesh', count: 3 },
    ];
    const chest = { key: 'c', pos: { x: 0, y: 0, z: 0 }, kind: 'chest', free: 20, contents: { crossbow: 3, netherite_chestplate: 1, netherite_helmet: 1, diamond_sword: 2 }, room: {}, boxes: { empty: 0, full: 0 } };
    const before = planUnload(slots, [chest], { worn: ['netherite_helmet', 'netherite_chestplate'] }).junk.map((j) => j.name).sort();
    expect(before).toEqual(['chainmail_helmet', 'crossbow', 'crossbow', 'iron_sword', 'rotten_flesh']); // (one golden piece is kept for the Nether, RC16)
    const p = planUnload(slots, [chest], { worn: ['netherite_helmet', 'netherite_chestplate'], ownedGear: new Set([3, 4, 5, 6]) });
    expect(p.junk.map((j) => `${j.slot} ${j.name}`).sort()).toEqual(['10 crossbow', '11 rotten_flesh']);
    expect([...p.moves.map((m) => m.name), ...p.kept.map((k) => k.name)]).toEqual(expect.arrayContaining(['crossbow', 'golden_chestplate', 'chainmail_helmet', 'iron_sword'])); // stored or kept
  });

  it('the collect and the room chore: the kit\'s names the emergency box lacks are protected; an enchanted piece is never junk', () => {
    const items: JunkItem[] = [{ slot: 0, name: 'netherite_sword', count: 1 }, { slot: 5, name: 'iron_helmet', count: 1, damage: 20 }, { slot: 6, name: 'iron_boots', count: 1 }, { slot: 7, name: 'crossbow', count: 1, enchants: [{ id: 33, lvl: 1 }] }];
    const worn = ['netherite_helmet', 'netherite_boots'];
    expect(junkOf(items, { worn }).map((j) => j.name).sort()).toEqual(['iron_boots', 'iron_helmet']);
    setGearWants(inv, () => ['iron_helmet', 'diamond_helmet']);
    expect(guardedNames(inv)).toEqual(['iron_helmet', 'diamond_helmet']);
    expect(junkOf(items, { worn, protect: guardedNames(inv) }).map((j) => j.name)).toEqual(['iron_boots']);
    expect(junkOf(items, { worn, stored: { crossbow: 9 } }).map((j) => j.name)).not.toContain('crossbow');
  });
});

// ---- 4: the vault --------------------------------------------------------------------------------------------------

describe('4: the vault\'s fill', () => {
  it('a chest whose read has only enchanted pieces of the name is not opened for a plain need (7 of 18 withdraws took nothing)', () => {
    const owner = rec(1, { netherite_helmet: 2, diamond_helmet: 1, iron_helmet: 1 }, { enchanted: { netherite_helmet: 2, diamond_helmet: 1 } });
    expect(takeableIn(owner, 'netherite_helmet', true)).toBe(0);
    expect(takeableIn(owner, 'netherite_helmet', false)).toBe(2);
    expect(noneToTake(owner, 'netherite_helmet', true)).toBe(true);
    expect(noneToTake(owner, 'iron_helmet', true)).toBe(false);
    expect(noneToTake(owner, 'netherite_helmet', false)).toBe(false);
    expect(noneToTake(rec(1, { netherite_helmet: 2 }), 'netherite_helmet', true)).toBe(false); // an old read: opened as before
  });
  it('food from the bot\'s surplus over its keep, counted once over every food (32 cooked beef carried, keep 40)', () => {
    const carried = [{ name: 'cooked_beef', count: 32 }, { name: 'cooked_porkchop', count: 4 }, { name: 'rotten_flesh', count: 9 }];
    const keep = Math.max(new RuntimeSettings().get('foodStock'), new RuntimeSettings().get('foodMin'));
    expect(keep).toBe(40);
    expect(foodSurplus(carried, 'cooked_beef', keep)).toBe(31); // 288 points, 248 over the keep: 31 beef
    const planned = new Map([['cooked_beef', 30]]);
    expect(foodSurplus(carried, 'cooked_porkchop', keep, planned)).toBe(1); // 48 points left, the keep 40: one porkchop (8) leaves exactly 40
    expect(foodSurplus(carried, 'cooked_porkchop', keep, new Map([['cooked_beef', 31]]))).toBe(0);
    expect(foodSurplus([{ name: 'cooked_beef', count: 5 }], 'cooked_beef', keep)).toBe(0);
    expect(foodSurplus(carried, 'rotten_flesh', keep)).toBe(0);
  });
  it('`rockets: only in boxes at home` when the home holds them in boxes alone, `not at home` else', () => {
    const l = readLedger(Array.from({ length: 27 }, () => null), new Map(), 1);
    const d = vaultDiff(l, { ...DEFAULT_VAULT_KIT, emergency: false, elytras: 0, bulk: 0 });
    const none: VaultAvail = { have: () => 0, spareBox: true };
    expect(nextVaultStep(d, none).why).toBe('rockets: not at home');
    expect(nextVaultStep(d, { ...none, boxed: (n) => (n.includes('firework_rocket') ? 22_464 : 0) }).why).toBe('rockets: only in boxes at home');
  });
  it('the Silk Touch line says plainly that no book is at home, and the away note carries the reason', async () => {
    expect(noSilkBookWords({ books: 0, unread: 0, picks: 1, iron: 0 }, 80)).toBe('no Silk Touch book at home (the 80 enchanted books there have none; an enchanting table or a librarian makes one; I do neither)');
    expect(noSilkBookWords({ books: 0, unread: 3, picks: 1, iron: 0 }, 80)).toBe('no Silk Touch book came out of the chests at home (3 books not read yet)');
    const recs = [rec(1, { enchanted_book: 80, diamond_pickaxe: 1 })];
    const d: SilkDeps = {
      inventory: { slots: Array.from({ length: 36 }, () => null) },
      records: () => recs,
      level: () => 30,
      take: async () => {
        recs[0] = { ...recs[0]!, silk: {} }; // the take read the chest: none has Silk Touch
        return { why: 'the chests at home gave none (the 80 there do not fit)' };
      },
      anvil: () => ({ x: 5, y: 0, z: 5 }),
      walkTo: async () => ({ ok: true }),
      inReach: () => true,
      use: async () => ({ ok: false, slot: 0, reason: 'refused' as const }),
    };
    const r = await makeSilkPickaxe(d, () => false);
    expect(r.line).toBe('get silk_touch_pickaxe: no Silk Touch book at home (the 80 enchanted books there have none; an enchanting table or a librarian makes one; I do neither)');
    expect(silkPrecheck(d)?.line).toBe(r.line);
    expect(outcomeOf(r)).toMatchObject({ state: 'failed', why: 'failed' }); // before: the note's body
    const o = outcomeOf(silkResult(r));
    expect(o.state).toBe('failed');
    expect(o.state === 'failed' ? o.why : '').toMatch(/^no Silk Touch book at home \(the 80 enchanted books there have none/);
  });
});
