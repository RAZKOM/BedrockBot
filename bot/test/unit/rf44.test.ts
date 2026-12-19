// Track RF44 (Realm check 41): leftovers of the farm run and `!get` from home.
//   1. bites the server never started: 8 of 11 eat clicks of a farm run `not started by the server`, 2 of 4 bites given
//      up. Each click came about 0.7 s after a harvest of 20 to 67 crops whose carrots streamed into the held stack (the
//      server ignores a click whose held count is not its own), and the farm planted from that stack between the
//      clicks. The bite now clicks with a full stack of the food when the hotbar has one, waits for the held stack to
//      settle (and for a fresh drop of it in pickup reach), and the farm's hand waits for a bite under way.
//   2. the farm's done line was 326 characters in the game chat; the run's end kept 96 carrots against a reserve of 64
//      (whole stacks), and the idle unload walked 81 blocks to the field's chest for the 32; the tidy walked 77 blocks
//      to the chest of spares and gave up `no free hotbar slot to place a shulker box from`.
//   3. a dirt cell inside the field (farmland on all four sides) was never tilled or named.
//   4. `!get` that crafts took its ingredients from no chest; the start line counted ingots inside boxes as `there`.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { homeLooseCounts, homeThere } from '../../src/chat/commands-get.ts';
import { wireSize } from '../../src/chat/style.ts';
import { planChain } from '../../src/skills/craft/chain.ts';
import { isShulkerBox } from '../../src/skills/container/chest.ts';
import { RecipeIndex, type CraftingDataPacket } from '../../src/skills/craft/recipes.ts';
import { FarmTask, holeAt, surplusMoves, FARM_SHORT_BYTES } from '../../src/skills/farm/farmer.ts';
import { planUnload, type PlanChest } from '../../src/skills/home/unloader.ts';
import { homeIngredients } from '../../src/skills/items/obtain.ts';
import { EatController, SETTLE_QUIET, steadySlot, type EatLoop } from '../../src/skills/survival/eat.ts';
import type { ChestRecord } from '../../src/world/cache/chests.ts';
import type { BlockInfo, ItemStack, Vec3 } from '../../src/world/types.ts';
import { farmSim } from './skills/farm-sim.ts';
import { fakeHome } from './skills/home-fakes.ts';
import { flatGen, type GenWorld } from './skills/genworld.ts';

const stack = (name: string, count: number): ItemStack => ({ name, count, networkId: name.length, metadata: 0 });

// ---- 1 ------------------------------------------------------------------------------------------------------------

/**
 * An eater on a fake loop with a tick: a click is answered `using` 2 ticks later and eaten 32 ticks after that (the
 * count of the clicked slot one less, the food 3 up). `script(tick, at)` runs each tick (pickups into a slot: `at.bump`).
 */
function eater(slots: (ItemStack | null)[], selected: number, o: { script?: (tick: number, at: { bump: (slot: number) => void }) => void; pickupNear?: (name: string) => boolean } = {}) {
  let tick = 0;
  let clickAt = -1;
  const clicks: { tick: number; slot: number; count: number }[] = [];
  const listeners: ((window: number, slot: number | undefined) => void)[] = [];
  const self = { food: 14, health: 20 };
  const inv = { slots, selected, rawItem: () => undefined, onChange: (fn: (w: number, s: number | undefined) => void) => (listeners.push(fn), () => undefined) };
  const state: { v: EatLoop['itemUseState'] } = { v: 'idle' };
  const bump = (slot: number): void => {
    slots[slot] = { ...slots[slot]!, count: slots[slot]!.count + 1 };
    for (const fn of listeners) fn(0, slot);
  };
  const loop = {
    state: {
      pos: { x: 0, y: 0, z: 0 },
      ready: true,
      get tick() {
        return BigInt(tick);
      },
    },
    waitTicks: (n: number) => {
      for (let i = 0; i < n; i++) {
        tick++;
        o.script?.(tick, { bump });
        if (clickAt >= 0 && tick - clickAt === 2) state.v = 'using';
        if (clickAt >= 0 && tick - clickAt === 34) {
          slots[inv.selected] = { ...slots[inv.selected]!, count: slots[inv.selected]!.count - 1 };
          self.food += 3;
          state.v = 'ended';
          clickAt = -1;
        }
      }
      return Promise.resolve();
    },
    setItemUse: (on: boolean) => {
      if (!on) return;
      clickAt = tick;
      clicks.push({ tick, slot: inv.selected, count: slots[inv.selected]?.count ?? 0 });
      state.v = 'pending';
    },
    get itemUseState() {
      return state.v;
    },
  };
  const e = new EatController({
    loop,
    inventory: inv,
    self,
    hotbar: {
      select: (s) => {
        inv.selected = s;
        return true;
      },
      rawItem: () => undefined,
    },
    source: { queue: () => undefined },
    ...(o.pickupNear ? { pickupNear: o.pickupNear } : {}),
    maxStack: () => 64,
  });
  return { e, clicks, self, inv, bump };
}

describe('RF44 1: the bite clicks with a stack no pickup changes, after the held stack has settled', () => {
  it('steadySlot: a full hotbar stack of the food over a partial one; the selected one first; none full: the chosen one', () => {
    const slots = [stack('iron_hoe', 1), stack('carrot', 20), stack('carrot', 64), null, stack('carrot', 64)];
    expect(steadySlot(slots, 1, 1, () => 64)).toBe(2);
    expect(steadySlot(slots, 1, 4, () => 64)).toBe(4);
    expect(steadySlot(slots, 2, 1, () => 64)).toBe(2);
    expect(steadySlot([null, stack('carrot', 20), stack('carrot', 30)], 1, 1, () => 64)).toBe(1);
    // (another metadata is another food; a stack in the main inventory needs a request)
    expect(steadySlot([null, stack('carrot', 20), { ...stack('carrot', 64), metadata: 1 }], 1, 1, () => 64)).toBe(1);
  });

  it('a full stack beside the partial one the harvest fills: the bite clicks with the full one (before: the partial one)', async () => {
    const slots: (ItemStack | null)[] = [stack('iron_hoe', 1), stack('carrot', 20), stack('carrot', 64), ...new Array<null>(33).fill(null)];
    const { e, clicks } = eater(slots, 1, { script: (t, at) => t % 3 === 0 && t < 30 && at.bump(1) });
    const r = await e.eat({ force: true });
    expect(r.ok).toBe(true);
    expect(clicks.map((c) => c.slot)).toEqual([2]);
  });

  it(`pickups into the held stack: the click waits until it has stayed unchanged ${SETTLE_QUIET} ticks (before: at once, mid-stream)`, async () => {
    const slots: (ItemStack | null)[] = [stack('iron_hoe', 1), stack('carrot', 20), ...new Array<null>(34).fill(null)];
    // a pickup every 2 ticks until tick 12
    const { e, clicks, bump } = eater(slots, 1, { script: (t, at) => t % 2 === 0 && t <= 12 && at.bump(1) });
    bump(1); // (the harvest's pickups already landing when the bite starts)
    const r = await e.eat({ force: true });
    expect(r.ok).toBe(true);
    expect(clicks).toHaveLength(1);
    expect(clicks[0]!.tick).toBeGreaterThanOrEqual(12 + SETTLE_QUIET);
    expect(r.settled).toBeGreaterThan(0);
  });

  it('a fresh drop of the food in pickup reach holds the click; a full stack does not wait for it', async () => {
    let near = true;
    const slots: (ItemStack | null)[] = [stack('iron_hoe', 1), stack('carrot', 20), ...new Array<null>(34).fill(null)];
    const a = eater(slots, 1, {
      script: (t) => {
        if (t === 9) near = false;
      },
      pickupNear: () => near,
    });
    expect((await a.e.eat({ force: true })).ok).toBe(true);
    expect(a.clicks[0]!.tick).toBeGreaterThanOrEqual(9);
    const full: (ItemStack | null)[] = [stack('iron_hoe', 1), stack('carrot', 64), ...new Array<null>(34).fill(null)];
    const b = eater(full, 1, { pickupNear: () => true });
    expect((await b.e.eat({ force: true })).ok).toBe(true);
    expect(b.clicks[0]!.tick).toBe(0);
  });
});

// ---- the farm ------------------------------------------------------------------------------------------------------

const SOIL = -61;

/** A flat field of `wide` x `rows` ripe carrots on farmland at SOIL (x 0.., z 0..). */
function field(wide: number, rows: number): GenWorld {
  const w = flatGen();
  w.fill({ x: 0, y: SOIL, z: 0 }, { x: wide - 1, y: SOIL, z: rows - 1 }, 'farmland', { moisturized_amount: 7 });
  for (let z = 0; z < rows; z++) for (let x = 0; x < wide; x++) w.put(x, SOIL + 1, z, 'carrots', { growth: 7 });
  return w;
}

describe('RF44 1: the farm\'s hand waits for a bite under way', () => {
  it('no dig, plant or till while a bite runs; the waits counted (before: plantings between a bite\'s clicks)', async () => {
    const w = field(8, 8);
    const chest = { x: 2, y: SOIL + 1, z: -4 };
    w.put(chest.x, chest.y, chest.z, 'chest');
    const s = farmSim(w, { x: 2.5, y: -60, z: -1.5 }, true, false, chest);
    // a bite of 20 ticks every 50
    const eating = (): boolean => s.deps.tick!() % 50 < 20;
    s.deps.eating = eating;
    let during = 0;
    let acts = 0;
    const dig = s.deps.skills.dig.bind(s.deps.skills);
    s.deps.skills.dig = (p, o) => {
      acts++;
      if (eating()) during++;
      return dig(p, o);
    };
    const place = s.deps.skills.place.bind(s.deps.skills);
    s.deps.skills.place = (p, o) => {
      acts++;
      if (eating()) during++;
      return place(p, o);
    };
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { x: 4.5, y: -60, z: 4.5 }, radius: 6, follow: true, route: true, maxRounds: 50, say: (m) => s.said.push(m) });
    expect(end).toBe('done');
    expect(acts).toBeGreaterThan(0);
    expect(during).toBe(0);
    expect(f.stats.biteTicks).toBeGreaterThan(0);
  });
});

describe('RF44 2: the end line in chat, the end stash to the item', () => {
  it('surplusMoves: 62 + 34 carrots against a reserve of 64: 32 out of the smaller stack (before: both stacks kept)', () => {
    const slots: (ItemStack | null)[] = new Array<ItemStack | null>(36).fill(null);
    slots[3] = stack('carrot', 62);
    slots[5] = stack('carrot', 34);
    expect(surplusMoves(slots, new Map(), new Map([['carrot', 64]]))).toEqual([{ slot: 5, name: 'carrot', count: 32 }]);
    // a want over the reserve counts; none over: nothing
    expect(surplusMoves(slots, new Map([['carrot', 90]]), new Map([['carrot', 64]]))).toEqual([{ slot: 5, name: 'carrot', count: 6 }]);
    expect(surplusMoves(slots, new Map([['carrot', 96]]), new Map([['carrot', 64]]))).toEqual([]);
    // three stacks: the smallest first, the next in part
    slots[7] = stack('carrot', 10);
    expect(surplusMoves(slots, new Map(), new Map([['carrot', 64]]))).toEqual([
      { slot: 7, name: 'carrot', count: 10 },
      { slot: 5, name: 'carrot', count: 32 },
    ]);
    // no keep rules: the largest stack stays (the stack rule)
    expect(surplusMoves(slots, new Map())).toEqual([
      { slot: 7, name: 'carrot', count: 10 },
      { slot: 5, name: 'carrot', count: 34 },
    ]);
  });

  it(`endShort: the whole line when it fits, else the outcome's head and the counts within ${FARM_SHORT_BYTES} bytes`, async () => {
    const w = field(6, 6);
    const chest = { x: 2, y: SOIL + 1, z: -4 };
    w.put(chest.x, chest.y, chest.z, 'chest');
    const s = farmSim(w, { x: 2.5, y: -60, z: -1.5 }, true, false, chest);
    const f = new FarmTask(s.deps);
    expect(await f.start({ center: { x: 3.5, y: -60, z: 3.5 }, radius: 5, follow: true, route: true, maxRounds: 50, say: (m) => s.said.push(m) })).toBe('done');
    const line = f.endLine();
    expect(wireSize(line)).toBeLessThanOrEqual(FARM_SHORT_BYTES);
    expect(f.endShort()).toBe(line);
    // the Realm's: a terraced field's line of 326 characters
    f.endLine = () => `${line}; ${'1 step down onto farmland on a terrace, 2 trampled and tilled again, 3 ripened during the run; '.repeat(3)}`;
    const short = f.endShort();
    expect(wireSize(short)).toBeLessThanOrEqual(FARM_SHORT_BYTES);
    expect(short).toMatch(/^farm: done: 36 farmland, none empty; 36 harvested, 36 planted$/);
  });
});

describe('RF44 2: the idle unload takes a near chest for a stack or less; the tidy needs a hotbar slot it can free', () => {
  const chest = (key: string, x: number, contents: Record<string, number>, free: number): PlanChest => ({ key, pos: { x, y: 0, z: 0 }, kind: 'chest', free, contents, room: {}, boxes: { empty: 0, full: 0 } });
  const far = chest('far', 80, { redstone: 44 * 64 }, 2);
  const near = chest('near', 6, {}, 27);

  it('32 redstone: the empty chest 6 off over a chest 80 off holding 44 stacks of it (before: the far one, the most held; on the Realm 32 carrots, 81 blocks)', () => {
    const p = planUnload([{ slot: 3, name: 'redstone', count: 32 }], [far, near], { origin: { x: 0, y: 0, z: 0 } });
    expect(p.moves.map((m) => m.to)).toEqual(['near']);
  });

  it('more than a stack, no origin, or only a near chest of other things: the rules alone (the far one)', () => {
    const o = { origin: { x: 0, y: 0, z: 0 } };
    expect(new Set(planUnload([3, 4, 5].map((slot) => ({ slot, name: 'redstone', count: 40 })), [far, near], o).moves.map((m) => m.to))).toEqual(new Set(['far']));
    expect(planUnload([{ slot: 3, name: 'redstone', count: 32 }], [far, near]).moves.map((m) => m.to)).toEqual(['far']);
    expect(planUnload([{ slot: 3, name: 'redstone', count: 32 }], [far, chest('stone', 6, { cobblestone: 640 }, 17)], o).moves.map((m) => m.to)).toEqual(['far']);
  });

  const item = (name: string, count = 64): ItemStack => ({ name, count, networkId: 1, metadata: 0 });
  const box = (): ItemStack => item('undyed_shulker_box', 1);
  const never = (): boolean => false;
  const KIT = ['iron_pickaxe', 'iron_axe', 'iron_shovel', 'iron_sword', 'iron_hoe', 'shears', 'fishing_rod', 'flint_and_steel', 'bow'];
  const home = (inv: (ItemStack | null)[], kept: number) =>
    fakeHome({
      containers: {
        '3,0,0': { kind: 'chest', items: Array.from({ length: 27 }, () => item('cobblestone')) },
        '-3,0,0': { kind: 'chest', items: [box(), box(), box()] },
      },
      inv,
      gearKeep: () => new Set([...Array(kept).keys()]),
    });

  it('the tidy with every hotbar slot holding kept kit: a kit stack goes to the main inventory, the box is made (before: `no free hotbar slot`)', async () => {
    const h = home(KIT.map((n) => item(n, 1)), 9);
    h.settings.set('throwawayMin', '0');
    await h.logistics.scan(never);
    const r = await h.logistics.tidy(never);
    expect(r.boxed).toHaveLength(1);
    for (const n of KIT) expect(h.inv.some((x) => x?.name === n)).toBe(true);
    expect(h.inv.some((x) => x?.name === 'cobblestone')).toBe(false);
  });

  it('the tidy with no slot it can free (one main slot free, the rest kept): refused before the walk to the spares (before: walked there, then `no free hotbar slot`)', async () => {
    const inv = [...KIT.map((n) => item(n, 1)), ...Array.from({ length: 26 }, (_, i) => item(`torch_${i}`, 1))];
    const h = home(inv, 36);
    h.settings.set('throwawayMin', '0');
    await h.logistics.scan(never);
    const walks0 = h.calls.filter((c) => c === 'goto -3,0,0').length;
    const r = await h.logistics.tidy(never);
    expect(r.boxed).toEqual([]);
    expect(h.calls.filter((c) => c === 'goto -3,0,0').length).toBe(walks0);
    expect(h.boxes.get('-3,0,0')!.slots.filter((x) => x && isShulkerBox(x.name))).toHaveLength(3);
  });
});

describe('RF44 3: a dirt cell inside the field is tilled, planted and counted; without a hoe, named', () => {
  it('holeAt: dirt or grass with air over it and farmland on all four sides', () => {
    const blocks = new Map<string, string>();
    const at = (p: Vec3): BlockInfo | undefined => {
      const n = blocks.get(`${p.x},${p.y},${p.z}`) ?? 'air';
      return { name: n } as BlockInfo;
    };
    for (const [x, z] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const)
      blocks.set(`${x},0,${z}`, 'farmland');
    blocks.set('0,0,0', 'dirt');
    expect(holeAt(at, { x: 0, y: 0, z: 0 })).toBe(true);
    blocks.set('0,0,0', 'grass_block');
    expect(holeAt(at, { x: 0, y: 0, z: 0 })).toBe(true);
    blocks.set('0,1,0', 'stone');
    expect(holeAt(at, { x: 0, y: 0, z: 0 })).toBe(false);
    blocks.delete('0,1,0');
    blocks.set('0,0,1', 'water');
    expect(holeAt(at, { x: 0, y: 0, z: 0 })).toBe(false);
    blocks.set('0,0,1', 'farmland');
    blocks.set('0,0,0', 'stone');
    expect(holeAt(at, { x: 0, y: 0, z: 0 })).toBe(false);
  });

  function holed(): GenWorld {
    const w = field(7, 7);
    w.set(3, SOIL, 3, 'dirt');
    w.set(3, SOIL + 1, 3, 'air');
    const chest = { x: 2, y: SOIL + 1, z: -4 };
    w.put(chest.x, chest.y, chest.z, 'chest');
    return w;
  }

  it('with a hoe: tilled, planted, said and counted apart (before: left as dirt, nothing said)', async () => {
    const w = holed();
    const s = farmSim(w, { x: 2.5, y: -60, z: -1.5 }, true, false, { x: 2, y: SOIL + 1, z: -4 });
    const f = new FarmTask(s.deps);
    expect(await f.start({ center: { x: 3.5, y: -60, z: 3.5 }, radius: 5, follow: true, route: true, maxRounds: 50, say: (m) => s.said.push(m) })).toBe('done');
    expect(w.blockAt(3, SOIL, 3)?.name).toBe('farmland');
    expect(w.blockAt(3, SOIL + 1, 3)?.name).toBe('carrots');
    expect(f.stats.holes).toBe(1);
    expect(s.log.some((l) => l.includes('farm: 3 -61 3 is dirt inside the field (farmland on all four sides): I till and plant it'))).toBe(true);
    expect(f.endLine()).toMatch(/1 dirt cell inside the field tilled and planted/);
  });

  it('with no hoe: the end line names it (before: `none empty`)', async () => {
    const w = holed();
    const s = farmSim(w, { x: 2.5, y: -60, z: -1.5 }, false, false, { x: 2, y: SOIL + 1, z: -4 });
    const f = new FarmTask(s.deps);
    await f.start({ center: { x: 3.5, y: -60, z: 3.5 }, radius: 5, follow: true, route: true, maxRounds: 50, say: (m) => s.said.push(m) });
    expect(w.blockAt(3, SOIL, 3)?.name).toBe('dirt');
    expect(f.endLine()).toMatch(/1 dirt cell inside the field left \(3 -61 3\)/);
    expect(f.endLine()).not.toMatch(/none empty/);
  });
});

// ---- 4 ------------------------------------------------------------------------------------------------------------

describe('RF44 4: `!get` from home: the ingredients of a craft, the boxed stock apart', () => {
  it('homeThere: the loose stock there, the boxed named apart (before: `(5434 there)` with 5 192 in boxes)', () => {
    expect(homeThere(5434, 5192)).toBe('242 there, 5 192 more in boxes');
    expect(homeThere(100, 0)).toBe('100 there');
    expect(homeThere(64, 64)).toBe('64 there in boxes');
  });

  const rec = (x: number, contents: Record<string, number>, o: Partial<ChestRecord> = {}): ChestRecord => ({ x, y: 0, z: 0, kind: 'chest', size: 27, free: 20, stacks: 3, contents, room: {}, boxes: { empty: 0, full: 0 }, double: false, readAt: 1, ...o });

  it('homeLooseCounts: loose items over the chests, no boxes, no kind a build keeps, plain gear only', () => {
    const records = [rec(1, { oak_planks: 10, undyed_shulker_box: 2, iron_pickaxe: 2, cobblestone: 64 }, { enchanted: { iron_pickaxe: 1 } }), rec(5, { oak_planks: 6 }), rec(9, { diamond: 9 }, { readAt: 0 })];
    const got = homeLooseCounts(records, (i) => i === 'cobblestone', (i) => i.endsWith('_pickaxe'));
    expect(Object.fromEntries(got)).toEqual({ oak_planks: 16, iron_pickaxe: 1 });
  });

  const fixture = JSON.parse(readFileSync(new URL('./fixtures/crafting-data-iron-1.26.60.json', import.meta.url), 'utf8')) as CraftingDataPacket & { items: Record<string, string> };
  const index = (): RecipeIndex => {
    const i = new RecipeIndex((id) => fixture.items[String(id)]);
    i.handle(fixture);
    return i;
  };
  const slots = (items: [string, number][]): (ItemStack | null)[] => {
    const out: (ItemStack | null)[] = new Array<ItemStack | null>(36).fill(null);
    items.forEach(([n, c], i) => (out[i] = stack(n, c)));
    return out;
  };

  it('planChain extra: stock counted as carried (before: missing)', () => {
    const idx = index();
    expect(planChain(idx, [{ item: 'stick', n: 4 }], slots([])).missing.length).toBeGreaterThan(0);
    const p = planChain(idx, [{ item: 'stick', n: 4 }], slots([]), { extra: new Map([['oak_planks', 2]]) });
    expect(p.missing).toEqual([]);
    expect(p.steps.map((s) => s.item)).toContain('stick');
  });

  it('homeIngredients: sticks from planks at home; an iron pickaxe takes the ingots and the planks it lacks; nothing the carried stock covers', () => {
    const idx = index();
    expect(Object.fromEntries(homeIngredients(idx, [{ item: 'stick', n: 8 }], slots([]), new Map([['oak_planks', 10]])))).toEqual({ oak_planks: 4 });
    const pick = homeIngredients(idx, [{ item: 'iron_pickaxe', n: 1 }], slots([['crafting_table', 1]]), new Map([['iron_ingot', 10], ['oak_planks', 5]]));
    expect(Object.fromEntries(pick)).toEqual({ iron_ingot: 3, oak_planks: 2 });
    expect(Object.fromEntries(homeIngredients(idx, [{ item: 'iron_pickaxe', n: 1 }], slots([['crafting_table', 1], ['stick', 2]]), new Map([['iron_ingot', 10], ['oak_planks', 5]])))).toEqual({ iron_ingot: 3 });
    expect(homeIngredients(idx, [{ item: 'iron_pickaxe', n: 1 }], slots([['crafting_table', 1], ['stick', 2], ['iron_ingot', 3]]), new Map([['iron_ingot', 10]])).size).toBe(0);
    // the target itself is the stock step's, never an ingredient
    expect(homeIngredients(idx, [{ item: 'stick', n: 8 }], slots([]), new Map([['stick', 64]])).size).toBe(0);
  });
});
