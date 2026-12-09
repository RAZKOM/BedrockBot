// Food v2 (docs/food.md) on fakes: the chorePen / autoBreed settings, pen detection
// (flood fill over fences, walls, gates), the pen rules of the target choice, herd marks (store,
// persistence, observation, the stale-mark rule), the breeder's packets and pairs, walks to remembered
// herds in the food job, and the breeding chore's trigger.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { describeSetting, parseSettingValue, RuntimeSettings, SETTING_DEFS, SettingError } from '../../../src/config/settings.ts';
import { breedRefusal, breedReply, foodReply } from '../../../src/chat/commands-food.ts';
import { BREED_PEN_NEAR, breedCheck, Breeder, breedable, breedItemCount, breedFoodOf, feedTransaction, samePenPair, type BreedResult } from '../../../src/skills/food/breed.ts';
import type { Cooker } from '../../../src/skills/food/cook.ts';
import { pickTarget } from '../../../src/skills/food/finder.ts';
import { cellKey, HerdMemory, markOffers } from '../../../src/skills/food/herds.ts';
import { Hunter } from '../../../src/skills/food/hunter.ts';
import { detectPen, inPenOrRim, PenDetector, penExit, penGates, penNear, type Pen } from '../../../src/skills/food/pen.ts';
import { blockInfoOf } from '../../../src/skills/terrain/shapes.ts';
import type { FightResult } from '../../../src/skills/combat/combat.ts';
import { BREED_PERIOD_MS, BreedProcess, FoodController, FoodJob, noPenLine, parseChorePen, type FoodDeps } from '../../../src/tasks/process/food.ts';
import { ProcessManager } from '../../../src/tasks/process/manager.ts';
import { HerdMarks, type HerdMark } from '../../../src/world/cache/herds.ts';
import type { BlockInfo, EntityInfo, ItemStack, Vec3 } from '../../../src/world/types.ts';
import { loadedView, SEEN_SETTLE_MS } from '../../../src/world/seen.ts';

const item = (name: string, count: number): ItemStack => ({ name, networkId: 1, count, metadata: 0 });

function ent(rid: number, type: string, x: number, z: number, y = 0): EntityInfo {
  return { runtimeId: BigInt(rid), uniqueId: BigInt(rid), type: `minecraft:${type}`, pos: { x, y, z }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, headYaw: 0, onGround: true, updatedAt: 0 };
}

/** A flat test world: grass at y -1, air above, unless set; columns outside `bound` are not loaded. */
class PenWorldFake {
  readonly blocks = new Map<string, BlockInfo>();
  readonly bound: number;
  constructor(bound = 64) {
    this.bound = bound;
  }
  set(x: number, y: number, z: number, name: string, states: Record<string, unknown> = {}): void {
    this.blocks.set(`${x},${y},${z}`, blockInfoOf(name, states));
  }
  blockAt(p: Vec3): BlockInfo | undefined {
    const x = Math.floor(p.x);
    const y = Math.floor(p.y);
    const z = Math.floor(p.z);
    if (Math.abs(x) > this.bound || Math.abs(z) > this.bound) return undefined;
    return this.blocks.get(`${x},${y},${z}`) ?? (y < 0 ? blockInfoOf('grass_block') : blockInfoOf('air'));
  }
  /** The truth `pen`: oak fence on the rim of x..x+w-1, z..z+d-1 at y 0, a gate in the middle of the north side. */
  pen(x0: number, z0: number, w: number, d: number, gate: { open?: boolean } | false = {}): Vec3 {
    for (let x = x0; x < x0 + w; x++) {
      for (let z = z0; z < z0 + d; z++) {
        if (x === x0 || x === x0 + w - 1 || z === z0 || z === z0 + d - 1) this.set(x, 0, z, 'oak_fence');
      }
    }
    const g = { x: x0 + Math.floor(w / 2), y: 0, z: z0 };
    if (gate) this.set(g.x, 0, g.z, 'fence_gate', { open_bit: gate.open ? 1 : 0 });
    return g;
  }
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('settings: autoBreed, chorePen', () => {
  it('autoBreed is off by default; chorePen takes x y z or none', () => {
    expect(SETTING_DEFS.autoBreed.default).toBe(false);
    expect(SETTING_DEFS.chorePen.default).toBe('none');
    expect(parseSettingValue('chorePen', '10 -60 3')).toBe('10 -60 3');
    expect(parseSettingValue('chorePen', ' 10.7, -60, 3 ')).toBe('10 -60 3');
    expect(parseSettingValue('chorePen', 'NONE')).toBe('none');
    expect(() => parseSettingValue('chorePen', '10 -60')).toThrow(SettingError);
    expect(() => parseSettingValue('chorePen', 'home')).toThrow(/x y z/);
    expect(describeSetting('chorePen', 'none')).toMatch(/^chorePen none \(x y z\|none, default none\): /);
    const s = new RuntimeSettings();
    s.set('chorePen', '1 2 3');
    expect(s.get('chorePen')).toBe('1 2 3');
    expect(parseChorePen(s.get('chorePen'))).toEqual({ x: 1, y: 2, z: 3 });
    expect(parseChorePen('none')).toBeUndefined();
  });
});

describe('pens', () => {
  it('a fenced 7 x 7 with a closed or open gate is a pen; the interior is 5 x 5', () => {
    const w = new PenWorldFake();
    const g = w.pen(0, 0, 7, 7);
    const pen = detectPen(w, { x: 3.5, y: 0, z: 3.5 })!;
    expect(pen).toMatchObject({ id: '1,0,1', y: 0, min: { x: 1, z: 1 }, max: { x: 5, z: 5 }, cells: 25 });
    expect(pen.fences).toBe(20);
    // the same pen from another cell
    expect(detectPen(w, { x: 1.2, y: 0, z: 5.9 })?.id).toBe(pen.id);
    // an open gate is still the pen's wall
    w.set(g.x, 0, g.z, 'fence_gate', { open_bit: 1 });
    expect(detectPen(w, { x: 3.5, y: 0, z: 3.5 })?.id).toBe(pen.id);
    expect(penGates(w, pen)).toEqual([{ p: g, open: true }]);
    // outside the pen: not penned
    expect(detectPen(w, { x: 10.5, y: 0, z: 3.5 })).toBeUndefined();
  });

  it('a gap, a one-high wall, walls without fences, or unloaded blocks: not a pen', () => {
    const w = new PenWorldFake();
    w.pen(0, 0, 7, 7);
    w.set(0, 0, 3, 'air'); // a gap in the west side
    expect(detectPen(w, { x: 3.5, y: 0, z: 3.5 })).toBeUndefined();
    w.set(0, 0, 3, 'stone'); // one high: a cow hops over it
    expect(detectPen(w, { x: 3.5, y: 0, z: 3.5 })).toBeUndefined();
    w.set(0, 1, 3, 'stone'); // two high: a wall
    expect(detectPen(w, { x: 3.5, y: 0, z: 3.5 })).toBeDefined();
    // a room of 2-high stone without any fence is not a pen
    const s = new PenWorldFake();
    for (let i = 0; i < 7; i++) {
      for (const [x, z] of [
        [i, 0],
        [i, 6],
        [0, i],
        [6, i],
      ] as const) {
        s.set(x, 0, z, 'stone');
        s.set(x, 1, z, 'stone');
      }
    }
    expect(detectPen(s, { x: 3.5, y: 0, z: 3.5 })).toBeUndefined();
    // a cobblestone wall counts like a fence
    s.set(3, 0, 0, 'cobblestone_wall');
    s.set(3, 1, 0, 'air');
    expect(detectPen(s, { x: 3.5, y: 0, z: 3.5 })?.fences).toBe(1);
    // the fill reaches an unloaded block: unknown, not a pen
    const u = new PenWorldFake(3);
    u.pen(0, 0, 7, 7);
    expect(detectPen(u, { x: 2.5, y: 0, z: 2.5 })).toBeUndefined();
  });

  it('larger than 12 blocks from the mob on an axis: not a pen; PenDetector memoizes the whole interior', () => {
    const w = new PenWorldFake();
    w.pen(0, 0, 30, 5);
    expect(detectPen(w, { x: 2.5, y: 0, z: 2.5 })).toBeUndefined();
    const v = new PenWorldFake();
    v.pen(0, 0, 7, 7);
    let t = 0;
    const det = new PenDetector(v, { now: () => t });
    expect(det.penAt({ x: 2.5, y: 0, z: 2.5 })?.cells).toBe(25);
    expect(det.penAt({ x: 4.5, y: 0, z: 5.5 })?.cells).toBe(25);
    expect(det.fills).toBe(1);
    t = 20_000; // after the 10 s memory: a new fill
    det.penAt({ x: 4.5, y: 0, z: 5.5 });
    expect(det.fills).toBe(2);
  });

  it('the way out goes through the nearest gate, 3 blocks past it', () => {
    const w = new PenWorldFake();
    const g = w.pen(0, 0, 7, 7);
    const pen = detectPen(w, { x: 3.5, y: 0, z: 3.5 })!;
    expect(penExit(pen, { x: 3.5, y: 0, z: 5.5 }, [g])).toEqual({ x: g.x + 0.5, y: 0, z: g.z - 3 + 0.5 });
    // without gates: past the nearest side
    expect(penExit(pen, { x: 5.5, y: 0, z: 3.5 })).toEqual({ x: 9.5, y: 0, z: 3.5 });
    expect(inPenOrRim(pen, { x: 3.5, y: 0, z: 0.5 })).toBe(true); // in the gate
    expect(inPenOrRim(pen, { x: 3.5, y: 0, z: -1.5 })).toBe(false);
  });

  it('the hunt: wild mobs by the leave rule, penned ones only where allowed and never below 2 adults', () => {
    const w = new PenWorldFake();
    w.pen(0, 0, 7, 7);
    const det = new PenDetector(w);
    const penOf = (e: EntityInfo): Pen | undefined => det.penAt(e.pos);
    const penned = [ent(1, 'cow', 2.5, 2.5), ent(2, 'cow', 3.5, 2.5), ent(3, 'cow', 4.5, 4.5)];
    const wild = [ent(10, 'cow', 20.5, 0.5), ent(11, 'cow', 21.5, 0.5)];
    const q = { center: { x: 0, y: 0, z: 0 }, leave: 1, me: { x: 3.5, y: 0, z: -3 }, isBaby: () => false, penOf };
    // the pen cows are nearer, but only the wild ones count for the leave rule and are taken
    expect(pickTarget([...penned, ...wild], q)?.entity.runtimeId).toBe(10n);
    expect(pickTarget([...penned, ...wild.slice(0, 1)], q)).toBeUndefined(); // 1 wild cow: kept (leave 1)
    // allowed pen: down to 2 adults
    const allowed = { ...q, penAllowed: () => true };
    expect(pickTarget([...penned, ...wild.slice(0, 1)], allowed)?.pen).toBeDefined();
    expect(pickTarget([...penned.slice(0, 2), ...wild.slice(0, 1)], allowed)).toBeUndefined();
    // without penOf (v1 behaviour): every mob is wild
    expect(pickTarget([...penned, ...wild.slice(0, 1)], { ...q, penOf: undefined })?.entity.runtimeId).toBeDefined();
  });
});

describe('herd marks', () => {
  const mark = (cx: number, cz: number, at: number, cows = 3): HerdMark => ({ cx, cz, x: cx * 16 + 8, y: -60, z: cz * 16 + 8, wild: { cow: { adults: cows, babies: 0 } }, penned: {}, at });

  it('stores one mark per cell, nearest first, drops the oldest beyond max', () => {
    const s = new HerdMarks({ max: 3 });
    s.set(mark(0, 0, 1));
    s.set(mark(5, 0, 2));
    s.set(mark(1, 0, 3));
    s.set(mark(0, 0, 4, 5)); // same cell: replaced
    expect(s.size).toBe(3);
    expect(s.get(0, 0)?.wild.cow?.adults).toBe(5);
    expect(s.near({ x: 0, y: -60, z: 0 }, 200).map((m) => m.cx)).toEqual([0, 1, 5]);
    expect(s.near({ x: 0, y: -60, z: 0 }, 30).map((m) => m.cx)).toEqual([0, 1]);
    s.set(mark(9, 9, 5)); // over max: the oldest (cell 5,0 at 2) goes
    expect(s.get(5, 0)).toBeUndefined();
    expect(s.clear(9, 9)).toBe(true);
    expect(s.clear(9, 9)).toBe(false);
  });

  it('persists to herds.json beside the regions (per dimension) and reads it back', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bot-herds-'));
    dirs.push(dir);
    let dim = 0;
    const a = new HerdMarks({ dir, dimension: () => dim });
    a.set(mark(2, 3, 10));
    dim = -1;
    a.set(mark(7, 7, 11));
    await a.flush();
    expect((JSON.parse(readFileSync(join(dir, 'herds.json'), 'utf8')) as { marks: unknown[] }).marks).toHaveLength(1);
    expect((JSON.parse(readFileSync(join(dir, 'dim-1', 'herds.json'), 'utf8')) as { marks: unknown[] }).marks).toHaveLength(1);
    dim = 0;
    const b = new HerdMarks({ dir, dimension: () => dim });
    expect(b.get(2, 3)?.wild.cow?.adults).toBe(3);
    expect(b.get(7, 7)).toBeUndefined();
    b.clear(2, 3);
    b.flushSync();
    expect(new HerdMarks({ dir }).size).toBe(0);
    // read-only stores never write
    const r = new HerdMarks({ dir, readOnly: true });
    r.set(mark(1, 1, 1));
    r.flushSync();
    expect(new HerdMarks({ dir }).size).toBe(0);
  });

  it('observes the tracker per 16-block cell (wild and penned), drops a mark the bot finds empty', () => {
    const w = new PenWorldFake(400);
    w.pen(0, 0, 7, 7);
    const det = new PenDetector(w);
    const entities = new Map<bigint, EntityInfo>();
    for (const e of [ent(1, 'cow', 2.5, 2.5), ent(2, 'cow', 3.5, 3.5), ent(3, 'pig', 100.5, 4), ent(4, 'pig', 101.5, 5), ent(5, 'zombie', 50, 50)]) entities.set(e.runtimeId, e);
    let me: Vec3 = { x: 0, y: 0, z: -10 };
    let now = 0;
    const babies = new Set([4n]);
    const h = new HerdMemory({ entities: () => entities, isBaby: (r) => babies.has(r), position: () => me, penOf: (e) => det.penAt(e.pos), clock: () => 1000, now: () => now });
    expect(h.observe()).toBe(2);
    expect(h.store.get(0, 0)).toMatchObject({ penned: { cow: { adults: 2, babies: 0 } }, wild: {}, at: 1000 });
    expect(h.store.get(6, 0)).toMatchObject({ wild: { pig: { adults: 1, babies: 1 } }, x: 101, z: 4.5 });
    // the pigs go out of sight, the bot walks there: kept while the tracker may lag, dropped after 2.5 s
    entities.delete(3n);
    entities.delete(4n);
    me = { x: 100, y: 0, z: 10 };
    h.observe();
    expect(h.store.get(6, 0)).toBeDefined();
    now = 3000;
    h.observe();
    expect(h.store.get(6, 0)).toBeUndefined();
    expect(h.stats.cleared).toBe(1);
  });

  it('next(): the nearest mark that offers something; stale marks near the bot are not followed', () => {
    const entities = new Map<bigint, EntityInfo>();
    const h = new HerdMemory({ entities: () => entities, isBaby: () => false, position: () => undefined });
    h.store.set({ ...mark(0, 0, 1, 2) }); // 2 cows: nothing with leave 2
    h.store.set({ ...mark(8, 0, 1, 4) }); // 128 blocks away, 4 cows
    h.store.set({ ...mark(0, 3, 1, 0), penned: { cow: { adults: 5, babies: 0 } } }); // a pen 56 blocks away
    const from = { x: 8, y: -60, z: 8 };
    expect(h.next(from, { leave: 2 })?.cx).toBe(8);
    expect(h.next(from, { leave: 2, penAllowed: () => true })?.cz).toBe(3);
    expect(h.next(from, { leave: 1 })?.cx).toBe(8); // the empty cell under the bot is stale: skipped
    entities.set(1n, ent(1, 'cow', 8, 8, -60));
    expect(h.next(from, { leave: 1 })?.cx).toBe(0);
    expect(h.next(from, { leave: 2, skip: new Set([cellKey(8, 0)]) })).toBeUndefined();
    expect(h.next(from, { leave: 2 }, 100)).toBeUndefined();
    expect(markOffers(mark(1, 1, 1, 5), { leave: 2, kinds: ['pig'] })).toEqual([]);
  });
});

// ---- breeding -----------------------------------------------------------------------------------------

function breedRig(opts: { wheat?: number; food?: [string, number][]; cows?: EntityInfo[]; refuse?: boolean; refuseIds?: bigint[]; babyIds?: bigint[]; penOf?: (e: EntityInfo) => Pen | undefined } = {}) {
  const entities = new Map<bigint, EntityInfo>();
  for (const e of opts.cows ?? [ent(1, 'cow', 3, 0), ent(2, 'cow', 4, 1), ent(3, 'cow', 10, 0)]) entities.set(e.runtimeId, e);
  const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
  slots[0] = item('iron_sword', 1);
  if (opts.wheat) slots[14] = item('wheat', opts.wheat);
  for (const [i, [name, n]] of (opts.food ?? []).entries()) slots[2 + i] = item(name, n);
  const inv = { slots, selected: 0 };
  const pos = { x: 0, y: 0, z: 0 };
  const sent: { name: string; params: Record<string, unknown> }[] = [];
  const love = new Set<bigint>();
  const babies = new Set<bigint>(opts.babyIds ?? []);
  const born: bigint[] = [];
  const log: string[] = [];
  const breeder = new Breeder({
    entities: () => entities,
    mover: {
      goto: (g) => {
        if (g.type === 'near') {
          pos.x = g.p.x - 1;
          pos.z = g.p.z;
        }
        log.push(`goto ${g.type}`);
        return Promise.resolve({ ok: true });
      },
    },
    loop: { state: { pos }, setCommand: () => undefined, waitTicks: () => Promise.resolve() },
    inventory: inv,
    hotbar: {
      select: (s) => {
        inv.selected = s;
        log.push(`select ${s}`);
        return true;
      },
      rawItem: (s) => (slots[s] ? { network_id: 7, count: slots[s].count, metadata: 0, has_stack_id: false, block_runtime_id: 0 } : undefined),
    },
    puller: {
      pull: () => {
        // main inventory -> hotbar slot 1, selected
        slots[1] = slots[14]!;
        slots[14] = null;
        inv.selected = 1;
        log.push('pull');
        return Promise.resolve({ ok: true });
      },
    },
    source: {
      queue: (name, params) => {
        sent.push({ name, params });
        if (name !== 'inventory_transaction' || opts.refuse) return;
        const td = (params.transaction as { transaction_data: { entity_runtime_id: bigint; hotbar_slot: number } }).transaction_data;
        if (opts.refuseIds?.includes(td.entity_runtime_id)) return;
        const s = slots[td.hotbar_slot]!;
        slots[td.hotbar_slot] = s.count > 1 ? item(s.name, s.count - 1) : null;
        love.add(td.entity_runtime_id);
        if (love.size % 2 === 0) {
          const baby = ent(100 + love.size, 'cow', 3.5, 0.5);
          entities.set(baby.runtimeId, baby);
          babies.add(baby.runtimeId);
          born.push(baby.runtimeId);
        }
      },
    },
    isBaby: (r) => babies.has(r),
    isInLove: (r) => love.has(r),
    babiesSince: () => [...born],
    ...(opts.penOf ? { penOf: opts.penOf } : {}),
  });
  return { breeder, entities, slots, inv, sent, love, log };
}

describe('breeding', () => {
  it('knows what each kind eats and counts the items carried', () => {
    expect(breedFoodOf('minecraft:cow')).toEqual(['wheat']);
    expect(breedFoodOf('pig')).toContain('carrot');
    expect(breedFoodOf('chicken')).toContain('wheat_seeds');
    expect(breedFoodOf('rabbit')).toContain('dandelion');
    expect(breedFoodOf('zombie')).toEqual([]);
    expect(breedItemCount([item('wheat', 3), item('minecraft:wheat', 2), item('carrot', 9)], 'sheep')).toBe(5);
  });

  it('the feed packet: item_use_on_entity, action interact, with the held item', () => {
    const p = feedTransaction({ target: 7n, hotbarSlot: 2, held: { network_id: 5, count: 3, metadata: 0, has_stack_id: false, block_runtime_id: 0 }, eye: { x: 1, y: 2, z: 3 }, click: { x: 0, y: 0.8, z: 0 } }) as {
      transaction: { transaction_type: string; transaction_data: Record<string, unknown> };
    };
    expect(p.transaction.transaction_type).toBe('item_use_on_entity');
    expect(p.transaction.transaction_data).toMatchObject({ entity_runtime_id: 7n, action_type: 'interact', hotbar_slot: 2, hand: 'main_hand', player_pos: { x: 1, y: 2, z: 3 }, click_pos: { x: 0, y: 0.8, z: 0 } });
    expect((p.transaction.transaction_data.held_item as { network_id: number }).network_id).toBe(5);
  });

  it('feeds the nearest pair with the food pulled into the hand, then counts the baby', async () => {
    const r = breedRig({ wheat: 4 });
    const res = await r.breeder.breed({ kind: 'cow', pairs: 1, center: { x: 0, y: 0, z: 0 }, radius: 16 }, () => false);
    expect(res).toMatchObject({ ok: true, reason: 'done', kind: 'cow', fed: 2, pairs: 1, babies: 1, refused: 0 });
    const tx = r.sent.filter((s) => s.name === 'inventory_transaction').map((s) => (s.params.transaction as { transaction_data: { entity_runtime_id: bigint } }).transaction_data.entity_runtime_id);
    expect(tx).toEqual([1n, 2n]);
    expect(r.sent.filter((s) => s.name === 'interact').every((s) => s.params.action_id === 'mouse_over_entity')).toBe(true);
    expect(r.log).toContain('pull');
    expect(r.slots[1]).toMatchObject({ name: 'wheat', count: 2 });
    // the parents are spared for 5 minutes, and not fed again
    expect(r.breeder.fedRecently(1n)).toBe(true);
    expect(r.breeder.candidates({ kind: 'cow', center: { x: 0, y: 0, z: 0 }, radius: 16 }).get('cow')?.map((e) => e.runtimeId)).toEqual([3n]);
  });

  it('no food, no pair, refused', async () => {
    expect((await breedRig({ wheat: 1 }).breeder.breed({ kind: 'cow', pairs: 1, center: { x: 0, y: 0, z: 0 }, radius: 16 }, () => false)).reason).toBe('no_food');
    expect((await breedRig({ wheat: 4, cows: [ent(1, 'cow', 3, 0)] }).breeder.breed({ kind: 'cow', pairs: 1, center: { x: 0, y: 0, z: 0 }, radius: 16 }, () => false)).reason).toBe('no_pair');
    expect((await breedRig({ wheat: 4 }).breeder.breed({ pairs: 1, center: { x: 0, y: 0, z: 0 }, radius: 16 }, () => false)).kind).toBe('cow');
    const ref = await breedRig({ wheat: 4, refuse: true }).breeder.breed({ kind: 'cow', pairs: 1, center: { x: 0, y: 0, z: 0 }, radius: 16 }, () => false);
    expect(ref).toMatchObject({ ok: false, reason: 'refused', fed: 0 });
    // babies and mobs in love are not breedable
    const list = breedable([ent(1, 'cow', 0, 0), ent(2, 'cow', 1, 0), ent(3, 'cow', 2, 0), ent(4, 'zombie', 0, 0)], { center: { x: 0, y: 0, z: 0 }, radius: 8, isBaby: (r) => r === 1n, isInLove: (r) => r === 2n });
    expect(list.get('cow')?.map((e) => e.runtimeId)).toEqual([3n]);
  });

  it('a pair is two animals in the same pen (or both outside any): never split by a fence', () => {
    const dist = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.z - b.z);
    // nearest first: 1 in pen A, 2 just over the fence in pen B, 3 in pen A further away, 4 and 5 wild
    const list = [ent(1, 'cow', 1, 0), ent(2, 'cow', 2, 0), ent(3, 'cow', 6, 0), ent(4, 'cow', 20, 0), ent(5, 'cow', 21, 0)];
    const pen = (e: EntityInfo) => ({ 1: 'A', 2: 'B', 3: 'A' } as Record<string, string>)[String(e.runtimeId)];
    expect(samePenPair(list, pen, dist)?.map((e) => e.runtimeId)).toEqual([1n, 3n]);
    // 2 is alone in its pen: the next pair is the two wild ones
    expect(samePenPair([list[1]!, list[3]!, list[4]!], pen, dist)?.map((e) => e.runtimeId)).toEqual([4n, 5n]);
    expect(samePenPair([list[0]!, list[1]!], pen, dist)).toBeUndefined();
  });

  it('the pen at a given point: the feet block, the ground block under it (what the debug screen shows), or one above', () => {
    const found: Pen = { id: 'p', y: -60, min: { x: 0, z: 0 }, max: { x: 4, z: 4 }, cells: 25, fences: 20 };
    const penAt = (f: Vec3) => (f.y === -60 ? found : undefined);
    expect(penNear(penAt, { x: 2, y: -60, z: 2 })).toBe(found);
    expect(penNear(penAt, { x: 2, y: -61, z: 2 })).toBe(found); // the ground block
    expect(penNear(penAt, { x: 2, y: -59, z: 2 })).toBe(found);
    expect(penNear(penAt, { x: 2, y: -63, z: 2 })).toBeUndefined();
  });

  it('a pair short: the end line says how many were ready and why the others were not, and the food used', async () => {
    const C = { x: 0, y: 0, z: 0 };
    const four = () => [ent(1, 'cow', 3, 0), ent(2, 'cow', 4, 1), ent(3, 'cow', 5, 0), ent(4, 'cow', 6, 1)];
    // the benchmark's pen with one calf among the four: one pair only, and the line says so
    const calf = breedRig({ wheat: 16, cows: four(), babyIds: [4n] });
    const r1 = await calf.breeder.breed({ kind: 'cow', pairs: 2, center: C, radius: 16 }, () => false);
    expect(r1).toMatchObject({ reason: 'done', pairs: 1, fed: 2, used: { wheat: 2 }, why: 'only 3 cows were ready within 16 blocks (not ready: 1 baby)' });
    expect(breedReply(r1, 2)).toBe('breed: fed 1/2 cow pairs, 1 baby so far, 2 wheat used; only 3 cows were ready within 16 blocks (not ready: 1 baby)');
    // a parent fed in the last 5 minutes does not count either (one more !breed after the first)
    const r1b = await calf.breeder.breed({ kind: 'cow', pairs: 1, center: C, radius: 16 }, () => false);
    expect(r1b.reason).toBe('no_pair');
    // all four ready, one does not take the food: that is the reason, not the count
    const ref = breedRig({ wheat: 16, cows: four(), refuseIds: [3n] });
    const r2 = await ref.breeder.breed({ kind: 'cow', pairs: 2, center: C, radius: 16 }, () => false);
    expect(r2).toMatchObject({ pairs: 1, refused: 1, used: { wheat: 3 }, why: '1 cow did not take the food' });
    // the food runs out after the first pair
    const out = await breedRig({ wheat: 3, cows: four() }).breeder.breed({ kind: 'cow', pairs: 2, center: C, radius: 16 }, () => false);
    expect(out).toMatchObject({ pairs: 1, used: { wheat: 2 }, why: 'out of wheat (2 a pair)' });
    // the other two stand on the other side of a fence
    const penA: Pen = { id: 'A', y: 0, min: { x: 2, z: -1 }, max: { x: 5, z: 2 }, cells: 16, fences: 20 };
    const split = breedRig({ wheat: 16, cows: [...four().slice(0, 3), ent(4, 'cow', 9, 0)], penOf: (e) => (e.pos.x < 6 ? penA : undefined) });
    const r3 = await split.breeder.breed({ kind: 'cow', pairs: 2, center: C, radius: 16 }, () => false);
    expect(r3).toMatchObject({ pairs: 1, why: 'the other ready cows stand on the other side of a fence' });
    // a full job says no reason; its line still counts the food
    const full = await breedRig({ wheat: 16, cows: four() }).breeder.breed({ kind: 'cow', pairs: 2, center: C, radius: 16 }, () => false);
    expect(full).toMatchObject({ pairs: 2, used: { wheat: 4 } });
    expect(full.why).toBeUndefined();
    expect(breedReply(full, 2)).toMatch(/^breed: fed 2\/2 cow pairs, \d babies so far, 4 wheat used$/);
  });

  it('every kind: the pen and its own food in the line (the chore breeds a pen; sheep stay sheep)', async () => {
    const C = { x: 0, y: 0, z: 0 };
    const pen: Pen = { id: 'P', y: 0, min: { x: 2, z: -1 }, max: { x: 8, z: 2 }, cells: 28, fences: 26 };
    const sheep = breedRig({ wheat: 16, cows: [ent(1, 'sheep', 3, 0), ent(2, 'sheep', 4, 1), ent(3, 'sheep', 5, 0)], penOf: () => pen });
    const rs = await sheep.breeder.breed({ kind: 'sheep', pairs: 2, center: C, radius: 16, pen }, () => false);
    expect(rs).toMatchObject({ pairs: 1, used: { wheat: 2 }, why: 'only 3 sheep were ready in the pen' });
    // pigs: carrots first, then potatoes; each item counted
    const pigs = breedRig({ food: [['carrot', 1], ['potato', 4]], cows: [ent(1, 'pig', 3, 0), ent(2, 'pig', 4, 1), ent(3, 'pig', 5, 0), ent(4, 'pig', 6, 1, 0)], babyIds: [3n, 4n] });
    const rp = await pigs.breeder.breed({ kind: 'pig', pairs: 2, center: C, radius: 16 }, () => false);
    expect(rp).toMatchObject({ pairs: 1, used: { carrot: 1, potato: 1 }, why: 'only 2 pigs were ready within 16 blocks (not ready: 2 babies)' });
    expect(breedReply(rp, 2)).toBe('breed: fed 1/2 pig pairs, 1 baby so far, 1 carrot, 1 potato used; only 2 pigs were ready within 16 blocks (not ready: 2 babies)');
    // chickens: seeds
    const hens = await breedRig({ food: [['wheat_seeds', 8]], cows: [ent(1, 'chicken', 3, 0), ent(2, 'chicken', 4, 1)] }).breeder.breed({ kind: 'chicken', pairs: 1, center: C, radius: 16 }, () => false);
    expect(hens).toMatchObject({ pairs: 1, used: { wheat_seeds: 2 } });
  });

  it('replies', () => {
    expect(breedReply({ ok: true, reason: 'done', kind: 'cow', fed: 2, pairs: 1, babies: 1, refused: 0, ms: 3000 }, 1)).toBe('breed: fed 1/1 cow pair, 1 baby so far');
    expect(breedReply({ ok: true, reason: 'done', kind: 'cow', fed: 2, pairs: 1, babies: 1, refused: 0, ms: 3000, used: { wheat: 2 } }, 1)).toBe('breed: fed 1/1 cow pair, 1 baby so far, 2 wheat used');
    expect(breedReply({ ok: true, reason: 'done', kind: 'cow', fed: 3, pairs: 1, babies: 1, refused: 1, ms: 3000, used: { wheat: 3 }, why: '1 cow did not take the food' }, 2)).toBe(
      'breed: fed 1/2 cow pairs, 1 baby so far, 3 wheat used; 1 cow did not take the food',
    );
    // the other lines keep their words
    expect(breedReply({ ok: false, reason: 'interrupted', kind: 'cow', fed: 2, pairs: 1, babies: 0, refused: 0, ms: 0, used: { wheat: 2 } }, 2)).toBe('breed: stopped after 1/2 pairs');
    expect(breedReply({ ok: false, reason: 'no_food', kind: 'pig', fed: 0, pairs: 0, babies: 0, refused: 0, ms: 0 }, 2)).toBe('breed: no carrot / potato / beetroot for the pigs (2 per pair): hand me 4, or !bring carrot 4 from the chests at home');
    expect(breedReply({ ok: false, reason: 'no_pair', kind: undefined, fed: 0, pairs: 0, babies: 0, refused: 0, ms: 0 }, 2)).toMatch(/^breed: no two adults of a kind ready within 16 blocks/);
  });

  it('Track RF6 (W12): `!breed` checks before it starts: round the bot, else in the known pen when near; a refusal says what to do', () => {
    // the live case: at home, the cows in the chore's pen about 25 blocks off (before: `breeding 2 cow pairs`, then at once
    // `no two cows ready within 16 blocks` and a failed-job note)
    const pen: Pen = { id: '20,0,-3', y: 0, min: { x: 20, z: -3 }, max: { x: 26, z: 3 }, cells: 49, fences: 32 };
    const inPen = (e: EntityInfo): Pen | undefined => (e.pos.x >= 20 && e.pos.x <= 27 && Math.abs(e.pos.z) <= 4 ? pen : undefined);
    const penned = [ent(1, 'cow', 22, 0), ent(2, 'cow', 24, 1)];
    const home = { x: 0, y: 0, z: 0 };
    const r = breedRig({ wheat: 4, cows: penned, penOf: inPen });
    expect(r.breeder.chooseKind({ kind: 'cow', center: home, radius: 16 }).reason).toBe('no_pair'); // (what the job saw before)
    const c = breedCheck(r.breeder, { kind: 'cow', me: home, radius: 16, pen });
    expect(c).toMatchObject({ ok: true, atPen: true, area: { kind: 'cow', center: { x: 23.5, y: 0, z: 0.5 }, pen } });
    // no pen known, or the pen farther than BREED_PEN_NEAR: refused, nothing started; the reply says where it looked
    const none = breedCheck(r.breeder, { kind: 'cow', me: home, radius: 16 });
    expect(none).toEqual({ ok: false, reason: 'no_pair', kind: 'cow', penLooked: undefined });
    expect(breedCheck(r.breeder, { kind: 'cow', me: { x: -BREED_PEN_NEAR - 10, y: 0, z: 0 }, radius: 16, pen }).ok).toBe(false);
    const empty = breedCheck(breedRig({ wheat: 4, cows: [ent(1, 'cow', 22, 0)], penOf: inPen }).breeder, { kind: 'cow', me: home, radius: 16, pen });
    expect(empty).toMatchObject({ ok: false, reason: 'no_pair', penLooked: pen });
    if (!empty.ok) expect(breedRefusal(empty, 2)).toBe('breed: no two cows ready within 16 blocks of me or in the pen at 23 0 0 (babies, and parents fed in the last 5 minutes, do not count): call me to them and try again');
    // cows near, no wheat: the food line says what the player can do
    const hungry = breedCheck(breedRig({ wheat: 1 }).breeder, { kind: 'cow', me: home, radius: 16, pen });
    expect(hungry).toMatchObject({ ok: false, reason: 'no_food', kind: 'cow' });
    if (!hungry.ok) expect(breedRefusal(hungry, 2)).toBe('breed: no wheat for the cows (2 per pair): hand me 4, or !bring wheat 4 from the chests at home');
    expect(breedRefusal({ ok: false, reason: 'no_pair', kind: 'sheep', penLooked: undefined }, 1)).toMatch(/^breed: no two sheep ready within 16 blocks of me \(/);
    // any kind: the cows round the bot first
    expect(breedCheck(breedRig({ wheat: 4 }).breeder, { me: home, radius: 16, pen })).toMatchObject({ ok: true, atPen: false, area: { kind: 'cow', center: home } });
    // the command: the check before the first line, the job given the pen's area
    const src = readFileSync(new URL('../../../src/chat/commands-food.ts', import.meta.url), 'utf8');
    const at = (re: RegExp): number => src.search(re);
    expect(at(/const check = breedCheck\(breeder, /)).toBeGreaterThan(0);
    expect(at(/const check = breedCheck\(breeder, /)).toBeLessThan(at(/const p = food\.breed\(kind, n, check\.area\)/));
    expect(at(/const p = food\.breed\(kind, n, check\.area\)/)).toBeLessThan(at(/reply\(`breeding \$\{n\}/));
  });

  it('Track RF6 (W12): the job looks where the check found the pairs (the pen\'s middle and the pen)', () => {
    const pen: Pen = { id: '20,0,-3', y: 0, min: { x: 20, z: -3 }, max: { x: 26, z: 3 }, cells: 49, fences: 32 };
    const r = jobRig({ wheat: 8 });
    const ctl = new FoodController(r.deps);
    const p = ctl.breed('cow', 2, { kind: 'cow', center: { x: 23.5, y: 0, z: 0.5 }, radius: 16, pen })!;
    expect(p.opts).toMatchObject({ kind: 'cow', pairs: 2, center: { x: 23.5, y: 0, z: 0.5 }, radius: 16, pen });
    r.pm.stop(p);
    expect(ctl.breed('cow', 1)!.opts).toMatchObject({ radius: 16 });
    expect(ctl.breed('cow', 1)!.opts.pen).toBeUndefined();
  });

  it('a `!breed` paused and resumed: its parts merged, the food used is the sum of both parts', async () => {
    const parts: ((r: BreedResult) => void)[] = [];
    const asked: number[] = [];
    const breeder = {
      current: undefined,
      breed: (o: { pairs: number }) => {
        asked.push(o.pairs);
        return new Promise<BreedResult>((res) => parts.push(res));
      },
    };
    const deps = { breeder, cancel: () => {} } as unknown as FoodDeps;
    const p = new BreedProcess(deps, { kind: 'cow', pairs: 2, center: { x: 0, y: 64, z: 0 }, radius: 16 });
    p.start();
    p.pause();
    // the first part ends after the pause: one pair fed, kept for the resume
    parts[0]!({ ok: false, reason: 'interrupted', kind: 'cow', fed: 2, pairs: 1, babies: 1, refused: 0, ms: 2000, used: { wheat: 2 } });
    await flush();
    p.resume();
    expect(asked).toEqual([2, 1]);
    parts[1]!({ ok: true, reason: 'done', kind: 'cow', fed: 2, pairs: 1, babies: 1, refused: 0, ms: 3000, used: { wheat: 2 } });
    const r = await p.result;
    expect(r).toMatchObject({ ok: true, fed: 4, pairs: 2, babies: 1, ms: 5000, used: { wheat: 4 } });
    expect(breedReply(r, 2)).toBe('breed: fed 2/2 cow pairs, 1 baby so far, 4 wheat used');
  });
});

// ---- the food job's walks to remembered herds, the breeding chore ---------------------------------------

function jobRig(opts: { herdAt?: Vec3; cows?: number; autoBreed?: boolean; chorePen?: string; wheat?: number; penned?: number } = {}) {
  const settings = new RuntimeSettings();
  settings.set('foodLeave', 2); // the herd tests check the keep rule (the default is 0)
  settings.set('autoFood', false); // the food chore would hunt the chorePen pen first
  if (opts.autoBreed) settings.set('autoBreed', true);
  if (opts.chorePen) settings.set('chorePen', opts.chorePen);
  const pm = new ProcessManager();
  let now = 0;
  const pos = { x: 0, y: -60, z: 0 };
  const entities = new Map<bigint, EntityInfo>();
  const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
  if (opts.wheat) slots[3] = item('wheat', opts.wheat);
  const walks: Vec3[] = [];
  let pending = 0;
  const hunter = new Hunter({
    entities: () => entities,
    position: () => pos,
    isBaby: () => false,
    inventory: { slots },
    mover: {
      goto: (g) => {
        if (g.type === 'near') {
          walks.push({ ...g.p });
          pos.x = g.p.x;
          pos.z = g.p.z;
          // arriving at the remembered herd: the tracker shows the cows
          if (opts.herdAt && Math.hypot(g.p.x - opts.herdAt.x, g.p.z - opts.herdAt.z) < 1) {
            for (let i = 0; i < (opts.cows ?? 4); i++) entities.set(BigInt(50 + i), ent(50 + i, 'cow', opts.herdAt.x + i, opts.herdAt.z, -60));
          }
        }
        return Promise.resolve({ ok: true });
      },
      collect: () => {
        slots[0] = item('beef', (slots[0]?.count ?? 0) + pending);
        pending = 0;
        return Promise.resolve({ ok: true });
      },
    },
    combat: {
      fight: (rid) => {
        entities.delete(rid);
        pending = 2;
        return Promise.resolve({ ok: true, reason: 'killed', runtimeId: rid, type: 'minecraft:cow', ticks: 20, attacks: 2, landed: 2, damageTaken: 0, weapon: 'iron_sword' } as FightResult);
      },
    },
  });
  const herds = new HerdMemory({ entities: () => entities, isBaby: () => false, position: () => pos });
  const fakeCooker = { canCook: () => false, cook: () => Promise.resolve({ ok: false, reason: 'no_furnace', cooked: {}, fuel: {}, ticks: 0 }), phase: 'idle' } as unknown as Cooker;
  const breeder = new Breeder({
    entities: () => entities,
    mover: { goto: () => Promise.resolve({ ok: true }) },
    loop: { state: { pos }, setCommand: () => undefined, waitTicks: () => Promise.resolve() },
    inventory: { slots, selected: 0 },
    hotbar: { select: () => true, rawItem: () => undefined },
    source: { queue: () => undefined },
    isBaby: () => false,
  });
  const deps: FoodDeps = {
    processes: pm,
    settings,
    hunter,
    cooker: fakeCooker,
    position: () => pos,
    view: loadedView(() => pos),
    inventory: { slots },
    isDay: () => true,
    cancel: () => undefined,
    now: () => now,
    herds,
    waitTicks: () => Promise.resolve(),
    breeder,
    entities: () => entities,
  };
  return { pm, deps, herds, entities, walks, pos, settings, advance: (ms: number) => (now += ms) };
}

const flush = async (n = 10) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

describe('food job: remembered herds', () => {
  it('nothing within 48 blocks: walks to the nearest remembered herd and hunts there', async () => {
    const herdAt = { x: 120.5, y: -60, z: 0.5 };
    const r = jobRig({ herdAt, cows: 4 });
    r.herds.store.set({ cx: 7, cz: 0, x: herdAt.x, y: -60, z: herdAt.z, wild: { cow: { adults: 4, babies: 0 } }, penned: {}, at: 1 });
    const job = new FoodJob(4, { hunt: true, cook: false });
    expect(await job.run(r.deps, () => false)).toBe(true);
    const res = job.result();
    expect(res).toMatchObject({ ok: true, gained: 4, killed: 2 });
    expect(res.trips).toHaveLength(1);
    expect(res.trips![0]).toMatch(/^121 1: 121 blocks, reached/);
    expect(r.walks[0]).toEqual({ x: herdAt.x, y: -60, z: herdAt.z });
    expect(r.entities.size).toBe(2); // foodLeave 2
    expect(foodReply(res, 4, 2)).toBe('food: 4/4 items from 2 cow (1 walk to remembered herds)');
  });

  it('no mark worth the walk (beyond 200 blocks, or at most foodLeave adults): no trip', async () => {
    const r = jobRig();
    r.herds.store.set({ cx: 20, cz: 0, x: 320, y: -60, z: 0, wild: { cow: { adults: 9, babies: 0 } }, penned: {}, at: 1 });
    r.herds.store.set({ cx: 3, cz: 0, x: 50, y: -60, z: 0, wild: { cow: { adults: 2, babies: 0 } }, penned: {}, at: 1 });
    const job = new FoodJob(4, { hunt: true, cook: false });
    await job.run(r.deps, () => false);
    expect(job.result()).toMatchObject({ reason: 'none_left', gained: 0, trips: [] });
    expect(r.walks).toHaveLength(0);
  });

  it('a pause during the walk: the resume walks on to the same mark', async () => {
    const herdAt = { x: 100.5, y: -60, z: 0.5 };
    const r = jobRig({ herdAt, cows: 3 });
    r.herds.store.set({ cx: 6, cz: 0, x: herdAt.x, y: -60, z: herdAt.z, wild: { cow: { adults: 3, babies: 0 } }, penned: {}, at: 1 });
    const job = new FoodJob(2, { hunt: true, cook: false });
    let stop = true;
    expect(await job.run(r.deps, () => stop && r.walks.length > 0)).toBe(false);
    expect(job.trip?.cx).toBe(6);
    stop = false;
    expect(await job.run(r.deps, () => false)).toBe(true);
    expect(job.result()).toMatchObject({ gained: 2, killed: 1 });
    expect(job.result().trips).toHaveLength(1);
  });
});

describe('breeding chore', () => {
  it('never looks while autoBreed is off; with it on and a chorePen it starts, then waits 10 minutes', async () => {
    const off = jobRig({ chorePen: '120 -60 0', wheat: 8 });
    const offCtl = new FoodController(off.deps);
    for (let i = 0; i < 5; i++) {
      off.advance(2000);
      off.pm.tick();
    }
    expect(offCtl.breedChore!.stats.checks).toBe(0);
    expect(off.pm.active).toBeUndefined();

    const r = jobRig({ autoBreed: true, chorePen: '120 -60 0', wheat: 8 });
    // the pen is out of view: its herd mark tells what is there
    r.herds.store.set({ cx: 7, cz: 0, x: 121, y: -60, z: 1, wild: {}, penned: { cow: { adults: 4, babies: 0 } }, at: 1 });
    const ctl = new FoodController(r.deps);
    r.advance(2000);
    r.pm.tick();
    expect(ctl.breedChore!.stats.started).toBe(1);
    expect(r.pm.active?.name).toBe('breed');
    expect(r.pm.active?.kind).toBe('auto');
    expect(r.pm.active?.priority).toBe(30);
    await flush();
    r.pm.tick();
    // walked to the pen; no fenced pen found there in this fake: nothing fed (it used to breed whatever stood
    // near the point, wild animals included), done, next look in 10 minutes
    expect(r.walks[0]).toMatchObject({ x: 120, z: 0 });
    expect(ctl.breedChore!.running).toBe(false);
    expect(ctl.breedChore!.lastWhy).toBe(noPenLine('120 -60 0'));
    expect(ctl.breedChore!.last).toMatchObject({ fed: 0, reason: 'no_pair' });
    expect(ctl.breedChore!.nextTry).toBe(2000 + BREED_PERIOD_MS);
  });

  it('skips: no chorePen, a full pen, no food, too far', () => {
    const none = jobRig({ autoBreed: true, wheat: 8 });
    const c0 = new FoodController(none.deps);
    none.advance(2000);
    none.pm.tick();
    expect(c0.breedChore!.stats.checks).toBe(0);
    const full = jobRig({ autoBreed: true, chorePen: '120 -60 0', wheat: 8 });
    full.herds.store.set({ cx: 7, cz: 0, x: 121, y: -60, z: 1, wild: {}, penned: { cow: { adults: 8, babies: 0 } }, at: 1 });
    const c1 = new FoodController(full.deps);
    full.advance(2000);
    full.pm.tick();
    expect(c1.breedChore!.lastWhy).toBe('cow 8 adults (8 wanted)');
    const nofood = jobRig({ autoBreed: true, chorePen: '120 -60 0' });
    nofood.herds.store.set({ cx: 7, cz: 0, x: 121, y: -60, z: 1, wild: {}, penned: { cow: { adults: 3, babies: 0 } }, at: 1 });
    const c2 = new FoodController(nofood.deps);
    nofood.advance(2000);
    nofood.pm.tick();
    expect(c2.breedChore!.lastWhy).toBe('no wheat for the cows');
    const far = jobRig({ autoBreed: true, chorePen: '500 -60 0', wheat: 8 });
    const c3 = new FoodController(far.deps);
    far.advance(2000);
    far.pm.tick();
    expect(c3.breedChore!.lastWhy).toBe('the pen is 500 blocks away (more than 200)');
  });

  /** A fenced pen of 9 x 9 round (20, 0) for the breeding chore, and its cows. */
  const PEN: Pen = { id: '16,-60,-4', y: -60, min: { x: 16, z: -4 }, max: { x: 24, z: 4 }, cells: 81, fences: 40 };
  const inPen = (e: EntityInfo): boolean => e.pos.x >= 16 && e.pos.x <= 25 && e.pos.z >= -4 && e.pos.z <= 5;
  function penRig(o: { chorePen: string; cows?: number }) {
    const r = jobRig({ autoBreed: true, chorePen: o.chorePen, wheat: 8 });
    r.deps.chorePen = () => PEN;
    r.deps.penOf = (e) => (inPen(e) ? PEN : undefined);
    const said: string[] = [];
    r.deps.say = (l) => said.push(l);
    const ctl = new FoodController(r.deps);
    const tick = (n = 1): void => {
      for (let i = 0; i < n; i++) {
        r.advance(1000);
        r.pm.tick();
      }
    };
    return { ...r, ctl, chore: ctl.breedChore!, tick, said };
  }

  it('an empty pen in view: "no animals in the pen" only once it has been seen; then 10 minutes', () => {
    const r = penRig({ chorePen: '20 -60 0' });
    r.tick();
    expect(r.chore.lastWhy).toMatch(/^looking at the pen \(in view for /);
    expect(r.chore.nextTry).toBe(-Infinity);
    expect(r.chore.stats.skipped).toBe(0);
    r.tick(SEEN_SETTLE_MS / 1000);
    expect(r.chore.lastWhy).toBe('no animals in the pen');
    expect(r.chore.stats.skipped).toBe(1);
    expect(r.said).toEqual(['breed: no animals in the pen at 20 -60 0; I look again in 10 min (lead two of a kind into it)']);
    expect(r.chore.nextTry).toBeGreaterThan(BREED_PERIOD_MS);
  });

  it('cows that come into view while it looks are counted, not "no animals in the pen"', () => {
    const r = penRig({ chorePen: '20 -60 0' });
    r.tick();
    for (let i = 0; i < 3; i++) r.entities.set(BigInt(80 + i), ent(80 + i, 'cow', 19 + i, 1, -60));
    r.tick(SEEN_SETTLE_MS / 1000);
    // the fake breeder has no pen of its own, so none is breedable: the verdict is about the cows it saw
    expect(r.chore.lastWhy).toBe('cow 0 breedable');
  });

  it('a pen out of view with no herd remembered there: it walks there to look instead of waiting 10 minutes', async () => {
    const r = penRig({ chorePen: '120 -60 0' });
    r.tick();
    expect(r.chore.stats.skipped).toBe(0);
    expect(r.chore.stats.started).toBe(1);
    expect(r.pm.active?.name).toBe('breed');
    await flush();
    r.pm.tick();
    expect(r.walks[0]).toMatchObject({ x: 120, z: 0 });
    // at the pen the fake's clock stands still, so the pen is never seen: the pass says so and looks again soon
    expect(r.chore.running).toBe(false);
    expect(r.chore.lastWhy).toMatch(/^the pen is not seen yet/);
    expect(r.chore.nextTry).toBeLessThan(BREED_PERIOD_MS);
  });
});
