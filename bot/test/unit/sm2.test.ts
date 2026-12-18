// Track SM2: a smelt of more than 8 items split across up to 4 cookers of the bot's own. The owner's `!smelt` runs took a
// median of 160 s and a p90 of 583 s with one furnace at 10 s an item; now the input goes into up to 4 furnaces, blast
// furnaces (ores) or smokers (food) the bot crafts and sets down near home (never by the owner's containers, machines or
// cookers, never in a build), each with the fuel for its share, collected as each is ready and picked up at the end.
// (the new modules are imported inside each case, so on the base source each case fails for its own rule, not the file)
import { describe, expect, it } from 'vitest';
import * as cook from '../../src/skills/food/cook.ts';
import { fuelValue } from '../../src/skills/food/finder.ts';
import { PlacedBlocks } from '../../src/skills/items/placed.ts';
import { cookerTakes, smeltedOf, smeltTicksOf } from '../../src/skills/food/smelt.ts';
import { parseSmeltArgs, smeltLine } from '../../src/chat/commands-smelt.ts';
import { SmeltJob, type SmeltDeps, type SmeltJobResult } from '../../src/tasks/process/smelt.ts';
import type { BlockInfo, ContainerView, ItemStack, Vec3 } from '../../src/world/types.ts';
import { blockInfoOf } from '../../src/skills/terrain/shapes.ts';
import type { SmelterDeps } from '../../src/skills/food/smelter.ts';

type Kind = 'furnace' | 'smoker' | 'blast_furnace';
interface FakeCooker {
  pos: Vec3;
  kind: Kind;
  slots: (ItemStack | null)[];
  progress: number;
  fuelLeft: number;
}

const split = () => import('../../src/skills/food/split.ts');
const smelterMod = () => import('../../src/skills/food/smelter.ts');

const pad = (xs: (ItemStack | null)[]): (ItemStack | null)[] => [...xs, ...Array.from({ length: 36 - xs.length }, () => null)];
const stack = (name: string, count: number, stackId: number): ItemStack => ({ name, networkId: 1, count, metadata: 0, stackId });
const same = (a: Vec3, b: Vec3): boolean => a.x === b.x && a.y === b.y && a.z === b.z;
const GROUND = -61;
const FULL: BlockInfo['boxes'] = [[0, 0, 0, 1, 1, 1]] as unknown as BlockInfo['boxes'];
/** a block as the world reads it (its state id: the navigator's grid, which the cookers' spot walks over since Track RF37, classifies by it). */
const block = (name: string, solid = true): BlockInfo => {
  try {
    return blockInfoOf(solid ? name : 'air');
  } catch {
    return { name, stateId: -1, states: {}, hardness: 1, solid, boxes: solid ? FULL : [] };
  }
};

/**
 * Flat ground (grass at y -61, air over it) with cookers (sb1.test.ts's fake furnaces: each smelts what it takes at its
 * own rate, side by side, as the clock runs) and other blocks; the click opens the cooker looked at. The clock counts
 * every tick waited (`now`, ms).
 */
function home(inv: (ItemStack | null)[], list: { pos: Vec3; kind: Kind }[] = [], blocks: { p: Vec3; name: string }[] = []) {
  const all: FakeCooker[] = list.map((c) => ({ pos: c.pos, kind: c.kind, slots: [null, null, null], progress: 0, fuelLeft: 0 }));
  const others = [...blocks];
  const windows = new Map<number, (ItemStack | null)[]>([[0, inv]]);
  const opened: string[] = [];
  const listeners = new Map<string, ((p: Record<string, unknown>) => void)[]>();
  const openFns = new Set<(c: { id: number; type: string; pos: Vec3 }) => void>();
  const closeFns = new Set<(id: number, s: boolean) => void>();
  let nextStack = 100;
  let ticks = 0;
  /** the clicks on a cooker (from 1) the server answers with no window (`deaf`). */
  const deaf = new Set<number>();
  let clicks = 0;
  const containers = {
    open: undefined as { id: number; type: string; pos: Vec3 } | undefined,
    onOpen: (fn: (c: { id: number; type: string; pos: Vec3 }) => void) => (openFns.add(fn), () => openFns.delete(fn)),
    onClose: (fn: (id: number, s: boolean) => void) => (closeFns.add(fn), () => closeFns.delete(fn)),
    close: (id: number) => {
      containers.open = undefined;
      windows.delete(id);
      for (const f of [...closeFns]) f(id, false);
    },
  };
  const slotOf = (si: { slot_type: { container_id: string }; slot: number }): [number, number] => (['hotbar', 'inventory'].includes(si.slot_type.container_id) ? [0, si.slot] : [2, si.slot]);
  const respond = (id: number, ok: boolean) => {
    for (const fn of listeners.get('item_stack_response') ?? []) fn({ responses: [{ status: ok ? 'ok' : 'error', request_id: id, containers: [] }] });
  };
  const source = {
    on: (n: string, fn: (p: Record<string, unknown>) => void) => {
      listeners.set(n, [...(listeners.get(n) ?? []), fn]);
      return () => undefined;
    },
    queue: (name: string, p: Record<string, unknown>) => {
      if (name === 'inventory_transaction') {
        const at = (p.transaction as { transaction_data: { block_position: Vec3 } }).transaction_data.block_position;
        const c = all.find((x) => same(x.pos, at));
        if (!c) return;
        if (deaf.has(++clicks)) return;
        windows.set(2, c.slots);
        containers.open = { id: 2, type: c.kind, pos: c.pos };
        opened.push(`${c.kind} ${c.pos.x} ${c.pos.z}`);
        for (const f of [...openFns]) f(containers.open);
      } else if (name === 'item_stack_request') {
        const r = (p.requests as { request_id: number; actions: Record<string, unknown>[] }[])[0]!;
        const a = r.actions[0]! as { count: number; source: { slot_type: { container_id: string }; slot: number }; destination: { slot_type: { container_id: string }; slot: number } };
        const [sw, ss] = slotOf(a.source);
        const [dw, ds] = slotOf(a.destination);
        const src = windows.get(sw)?.[ss];
        const dst = windows.get(dw)?.[ds];
        if (!src || src.count < a.count) return respond(r.request_id, false);
        const open = all.find((x) => containers.open && same(x.pos, containers.open.pos))!;
        if (dw === 2 && ds === 0 && (a.destination.slot_type.container_id !== cook.inputSlotType(open.kind) || !cookerTakes(open.kind, src.name))) return respond(r.request_id, false);
        windows.get(sw)![ss] = src.count === a.count ? null : { ...src, count: src.count - a.count };
        const prevDst = dst?.name === src.name ? Math.max(0, dst.count - a.count) : 0;
        windows.get(dw)![ds] = { ...src, count: prevDst + a.count, stackId: nextStack++ };
        respond(r.request_id, true);
      }
    },
  };
  const cookerBlock = (c: FakeCooker): BlockInfo => block(c.fuelLeft > 0 ? `lit_${c.kind}` : c.kind);
  const blockAt = (p: Vec3): BlockInfo | undefined => {
    const c = all.find((x) => same(x.pos, p));
    if (c) return cookerBlock(c);
    const o = others.find((x) => same(x.p, p));
    if (o) return block(o.name, o.name !== 'air');
    return p.y === GROUND ? block('grass_block') : p.y < GROUND ? block('dirt') : block('air', false);
  };
  const world = {
    blockAt,
    find: (pred: (b: BlockInfo, p: Vec3) => boolean, o: { origin: Vec3; radius: number }) => all.filter((c) => Math.hypot(c.pos.x - o.origin.x, c.pos.z - o.origin.z) <= o.radius && pred(cookerBlock(c), c.pos)).map((c) => c.pos),
    chunks: { runtimeIdAt: () => 42 },
    inventory: {
      get slots() {
        return windows.get(0)!;
      },
      selected: 0,
      window: (id: number): ContainerView | undefined => (windows.has(id) ? { id, slots: windows.get(id)! } : undefined),
      setItem: (w: number, slot: number, it: ItemStack | null) => {
        const s = windows.get(w);
        if (s) s[slot] = it;
      },
    },
  };
  const loop = {
    state: { pos: { x: 0.5, y: -60, z: 0.5 }, ready: true },
    setCommand: () => undefined,
    waitTicks: (n: number) => {
      for (let i = 0; i < n; i++) {
        ticks++;
        for (const c of all) {
          const f = c.slots;
          const input = f[0];
          const per = smeltTicksOf(c.kind);
          if (!input || !cookerTakes(c.kind, input.name)) {
            if (c.fuelLeft > 0) c.fuelLeft--;
            continue;
          }
          if (c.fuelLeft <= 0 && f[1]) {
            c.fuelLeft = fuelValue(f[1].name) * per;
            f[1] = f[1].count > 1 ? { ...f[1], count: f[1].count - 1 } : null;
          }
          if (c.fuelLeft <= 0) continue;
          c.fuelLeft--;
          if (++c.progress >= per) {
            c.progress = 0;
            f[0] = input.count > 1 ? { ...input, count: input.count - 1 } : null;
            const out = f[2];
            f[2] = { name: smeltedOf(input.name)!, networkId: 2, metadata: 0, count: (out?.count ?? 0) + 1, stackId: out?.stackId ?? nextStack++ };
          }
        }
      }
      return Promise.resolve();
    },
  };
  const walks: Vec3[] = [];
  /** Track RF37: walks to these cells fail `unreachable` (a cooker the run cannot get to). */
  const noWalk = new Set<string>();
  const mover = {
    goto: (g: { p: Vec3 }) => {
      walks.push(g.p);
      if (noWalk.has(`${g.p.x},${g.p.y},${g.p.z}`)) return Promise.resolve({ ok: false, reason: 'unreachable' });
      return Promise.resolve({ ok: true });
    },
  };
  const cooker = new cook.Cooker({ source, loop, world, containers, mover, home: () => ({ x: 0, y: -60, z: 0 }) } as unknown as ConstructorParameters<typeof cook.Cooker>[0]);
  const carried = (name: string): number => inv.filter((s) => s?.name === name).reduce((a, s) => a + s!.count, 0);
  /** an item into the inventory (the first stack of it with room, else the first empty slot). */
  const give = (name: string, n: number): void => {
    const i = inv.findIndex((s) => s?.name === name);
    if (i >= 0) inv[i] = { ...inv[i]!, count: inv[i]!.count + n };
    else inv[inv.indexOf(null)] = stack(name, n, nextStack++);
  };
  const takeOne = (name: string): boolean => {
    const i = inv.findIndex((s) => s?.name === name && s.count > 0);
    if (i < 0) return false;
    inv[i] = inv[i]!.count > 1 ? { ...inv[i]!, count: inv[i]!.count - 1 } : null;
    return true;
  };
  return { cooker, opened, walks, noWalk, carried, all, others, blockAt, loop, give, takeOne, deaf, slots: () => inv, now: () => ticks * 50 };
}

type Home = ReturnType<typeof home>;

/** The Smelter over the fake home: crafting gives the item, placing sets a cooker down, digging gives it back. */
async function smelterOf(h: Home, o: { cookers?: number; keep?: boolean; home?: Vec3 | null; canHave?: (item: string, n: number) => boolean; placed?: PlacedBlocks; drop?: boolean; extra?: Partial<SmelterDeps> } = {}) {
  const { Smelter } = await smelterMod();
  const placed = o.placed ?? new PlacedBlocks(() => 0);
  const made: string[] = [];
  const dug: Vec3[] = [];
  const s = new Smelter({
    blockAt: (p) => h.blockAt(p),
    slots: () => h.slots(),
    me: () => h.loop.state.pos,
    home: () => (o.home === null ? undefined : (o.home ?? { x: 0, y: -60, z: 0 })),
    placed,
    unusable: () => undefined,
    canHave: o.canHave ?? ((item) => item === 'furnace'),
    make: (item, n) => {
      made.push(`${n} ${item}`);
      h.give(item, n - h.carried(item));
      return Promise.resolve(true);
    },
    goto: () => Promise.resolve({ ok: true }),
    place: (p, opt) => {
      const item = String(opt?.item);
      if (!h.takeOne(item)) return Promise.resolve({ ok: false, reason: 'no_item' });
      h.all.push({ pos: { ...p }, kind: item as Kind, slots: [null, null, null], progress: 0, fuelLeft: 0 });
      return Promise.resolve({ ok: true });
    },
    dig: (p) => {
      const i = h.all.findIndex((c) => same(c.pos, p));
      if (i < 0) return Promise.resolve({ ok: false, reason: 'nothing' });
      const [c] = h.all.splice(i, 1);
      dug.push(p);
      if (!o.drop) h.give(c!.kind, 1);
      return Promise.resolve({ ok: true });
    },
    collect: () => Promise.resolve({ ok: true }),
    waitTicks: (n) => h.loop.waitTicks(n),
    buildBox: () => undefined,
    cookers: () => o.cookers ?? 4,
    keep: () => o.keep ?? false,
    ...o.extra,
  });
  return { s, placed, made, dug };
}

const ironIn = (slots: readonly (ItemStack | null)[]) => {
  const m = new Map<string, number>();
  for (const s of slots) if (s?.name === 'raw_iron') m.set('raw_iron', (m.get('raw_iron') ?? 0) + s.count);
  return m;
};
const foodIn = (slots: readonly (ItemStack | null)[]) => {
  const m = new Map<string, number>();
  for (const s of slots) if (s?.name === 'beef') m.set('beef', (m.get('beef') ?? 0) + s.count);
  return m;
};

/** a smelt job over the fake home with the Smelter (`!smelt` of n). */
async function job(h: Home, inputs: (s: readonly (ItemStack | null)[]) => Map<string, number>, n: number, o: Parameters<typeof smelterOf>[1] = {}) {
  const sm = await smelterOf(h, o);
  const furnacePlaced: number[] = [];
  const d: SmeltDeps = {
    cooker: h.cooker,
    placeFurnace: () => {
      furnacePlaced.push(1);
      return Promise.resolve({ ok: true, pos: { x: 3, y: -60, z: 0 }, walked: false, already: true });
    },
    furnacesCarried: () => h.carried('furnace'),
    slots: () => h.slots(),
    cancel: () => undefined,
    smelter: sm.s,
    now: h.now,
  };
  const j = new SmeltJob({ kind: 'smelt', inputs, limit: n, split: true });
  const t0 = h.now();
  await j.run(d, () => false);
  return { r: j.result(), ms: h.now() - t0, furnacePlaced, ...sm };
}

describe('SM2: the split', () => {
  it('one furnace for 8 or fewer, one cooker per 8 items above, at most the setting (before: always one)', async () => {
    const { splitCount } = await split();
    expect(splitCount(8, 4)).toBe(1);
    expect(splitCount(9, 4)).toBe(2);
    expect(splitCount(20, 4)).toBe(3);
    expect(splitCount(64, 4)).toBe(4);
    expect(splitCount(64, 2)).toBe(2);
    expect(splitCount(2304, 9)).toBe(4);
  });
  it('the cooker kind takes every input: ores a blast furnace, food a smoker, the rest a furnace', async () => {
    const { splitKind } = await split();
    expect(splitKind(['raw_iron'])).toBe('blast_furnace');
    expect(splitKind(['raw_gold', 'iron_ore'])).toBe('blast_furnace');
    expect(splitKind(['beef', 'chicken'])).toBe('smoker');
    expect(splitKind(['sand'])).toBe('furnace');
    expect(splitKind(['raw_iron', 'sand'])).toBe('furnace');
  });
  it('the shares: even, weighted by speed (a blast furnace twice a furnace), in whole coals when the fuel is short', async () => {
    const { sharesOf, alignedShares, chooseShares, assignInputs, shareWords } = await split();
    expect(sharesOf(64, [1, 1, 1, 1])).toEqual([16, 16, 16, 16]);
    expect(sharesOf(9, [1, 1])).toEqual([5, 4]);
    expect(sharesOf(64, [2, 1, 1, 1])).toEqual([25, 13, 13, 13]);
    expect(alignedShares(40, [1, 1, 1, 1])).toEqual([16, 8, 8, 8]);
    // 40 items: 4 shares of 10 take 2 coal each (8); 5 coal are enough only in whole coals
    expect(chooseShares(40, [1, 1, 1, 1], pad([stack('coal', 8, 1)]))).toEqual({ shares: [10, 10, 10, 10], m: 4 });
    expect(chooseShares(40, [1, 1, 1, 1], pad([stack('coal', 5, 1)]))).toEqual({ shares: [16, 8, 8, 8], m: 4 });
    // 3 coal smelt 24 items: no split fits
    expect(chooseShares(40, [1, 1, 1, 1], pad([stack('coal', 3, 1)]))).toEqual({ shares: [40], m: 1 });
    // planks (1.5 items each): 16 items in 2 shares take 6 planks each
    expect(chooseShares(16, [1, 1], pad([stack('oak_planks', 11, 1)])).m).toBe(1);
    expect(chooseShares(16, [1, 1], pad([stack('oak_planks', 12, 1)]))).toEqual({ shares: [8, 8], m: 2 });
    // the inputs dealt in their order, a stack at most a portion
    expect(assignInputs([['raw_iron', 40], ['raw_gold', 24]], [16, 16, 16, 16])).toEqual([[{ name: 'raw_iron', count: 16 }], [{ name: 'raw_iron', count: 16 }], [{ name: 'raw_iron', count: 8 }, { name: 'raw_gold', count: 8 }], [{ name: 'raw_gold', count: 16 }]]);
    expect(assignInputs([['raw_iron', 300]], [150, 150])).toEqual([[{ name: 'raw_iron', count: 64 }, { name: 'raw_iron', count: 64 }, { name: 'raw_iron', count: 22 }], [{ name: 'raw_iron', count: 64 }, { name: 'raw_iron', count: 64 }, { name: 'raw_iron', count: 22 }]]);
    expect(shareWords([16, 16, 16, 16])).toBe('16 each');
    expect(shareWords([26, 13, 13, 12])).toBe('26, 13, 13, 12');
  });
});

describe('SM2: where the cookers stand', () => {
  const read = (blocks: { p: Vec3; name: string }[]) => (p: Vec3): BlockInfo => {
    const o = blocks.find((x) => same(x.p, p));
    if (o) return block(o.name, o.name !== 'air');
    return p.y === GROUND ? block('grass_block') : p.y < GROUND ? block('dirt') : block('air', false);
  };
  const cheb = (a: Vec3, b: Vec3): number => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.z - b.z));
  it('4 cells round a stand by home, never one of the four beside the feet (the bot is never walled in)', async () => {
    const { smelterSpot } = await split();
    const s = smelterSpot(read([]), { x: 0, y: -60, z: 0 }, 4)!;
    expect(s.stand).toEqual({ x: 0, y: -60, z: 0 });
    expect(s.cells).toHaveLength(4);
    for (const c of s.cells) expect(Math.abs(c.p.x - s.stand.x) + Math.abs(c.p.z - s.stand.z)).toBeGreaterThan(1);
  });
  it('never within 2 of the owner\'s furnace, chest, hopper or redstone (before: no such rule, the furnace went beside the feet)', async () => {
    const { smelterSpot } = await split();
    const owner = [
      { p: { x: 3, y: -60, z: 0 }, name: 'furnace' },
      { p: { x: 3, y: -60, z: 1 }, name: 'chest' },
      { p: { x: -3, y: -60, z: 0 }, name: 'hopper' },
      { p: { x: 0, y: -60, z: -3 }, name: 'redstone_wire' },
    ];
    const s = smelterSpot(read(owner), { x: 0, y: -60, z: 0 }, 4)!;
    expect(s.cells).toHaveLength(4);
    for (const c of s.cells) for (const o of owner) expect(cheb(c.p, o.p)).toBeGreaterThan(2);
  });
  it('the bot\'s own cookers near a cell are no owner\'s; a build\'s box and a built roof are kept clear of', async () => {
    const { smelterSpot, smelterCellOk } = await split();
    const mine = { x: 2, y: -60, z: 2 };
    const blocks = [{ p: mine, name: 'furnace' }];
    expect(smelterCellOk(read(blocks), { x: 1, y: -60, z: 1 })).toBe(false);
    expect(smelterCellOk(read(blocks), { x: 1, y: -60, z: 1 }, { own: (p) => same(p, mine) })).toBe(true);
    const box = { min: { x: -5, y: -60, z: -5 }, max: { x: 5, y: -55, z: 5 } };
    const s = smelterSpot(read([]), { x: 0, y: -60, z: 0 }, 4, { box })!;
    for (const c of s.cells) expect(c.p.x < -7 || c.p.x > 7 || c.p.z < -7 || c.p.z > 7).toBe(true);
    // a planks roof 3 over the cells by home: inside a building
    const roof = [];
    for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) roof.push({ p: { x, y: -57, z }, name: 'oak_planks' });
    const r = smelterSpot(read(roof), { x: 0, y: -60, z: 0 }, 4)!;
    for (const c of r.cells) expect(Math.max(Math.abs(c.p.x), Math.abs(c.p.z))).toBeGreaterThan(4);
  });
});

describe('SM2: which cookers a split uses', () => {
  it('a furnace the bot did not set down is never one of a split\'s; its own remembered ones are (before: no split)', async () => {
    const inv = pad([stack('raw_iron', 32, 1), stack('coal', 4, 2), stack('stone_pickaxe', 1, 3)]);
    const owners = { x: 3, y: -60, z: 0 };
    const own = { x: 0, y: -60, z: 6 };
    const h = home(inv, [
      { pos: owners, kind: 'furnace' },
      { pos: own, kind: 'furnace' },
    ]);
    const { s, placed } = await smelterOf(h, { canHave: () => false });
    placed.record('furnace', own);
    const p = s.plan(ironIn(inv), 32);
    // no materials for new ones: the one own furnace alone is no split
    expect(p).toBeUndefined();
    const q = (await smelterOf(h, { canHave: (i, n) => i === 'furnace' && n <= 3, placed })).s.plan(ironIn(inv), 32)!;
    expect(q.own.map((c) => c.p)).toEqual([own]);
    expect(q.make).toEqual({ kind: 'furnace', n: 3 });
    expect(q.kinds).toEqual(['furnace', 'furnace', 'furnace', 'furnace']);
    expect(q.shares).toEqual([8, 8, 8, 8]);
  });
  it('new ones only with a pickaxe to pick them up (or smelterKeep); 8 items or smeltCookers 1: one furnace', async () => {
    const bare = pad([stack('raw_iron', 32, 1), stack('coal', 4, 2)]);
    const h = home(bare);
    expect((await smelterOf(h)).s.plan(ironIn(bare), 32)).toBeUndefined();
    expect((await smelterOf(h, { keep: true })).s.plan(ironIn(bare), 32)?.make).toEqual({ kind: 'furnace', n: 4 });
    const inv = pad([stack('raw_iron', 32, 1), stack('coal', 4, 2), stack('iron_pickaxe', 1, 3)]);
    const g = home(inv);
    expect((await smelterOf(g)).s.plan(ironIn(inv), 8)).toBeUndefined();
    expect((await smelterOf(g, { cookers: 1 })).s.plan(ironIn(inv), 32)).toBeUndefined();
    expect((await smelterOf(g, { cookers: 2 })).s.plan(ironIn(inv), 32)?.shares).toEqual([16, 16]);
  });
  it('blast furnaces for ores and smokers for food when the materials make all of them, else furnaces', async () => {
    const inv = pad([stack('raw_iron', 64, 1), stack('coal', 8, 2), stack('stone_pickaxe', 1, 3)]);
    const h = home(inv);
    const blast = (await smelterOf(h, { canHave: () => true })).s.plan(ironIn(inv), 64)!;
    expect(blast.make).toEqual({ kind: 'blast_furnace', n: 4 });
    const { planWords } = await smelterMod();
    expect(planWords(blast)).toBe('4 of my own blast furnaces (16 each)');
    const some = (await smelterOf(h, { canHave: (i, n) => i === 'furnace' || n <= 2 })).s.plan(ironIn(inv), 64)!;
    expect(some.make).toEqual({ kind: 'furnace', n: 4 });
    const food = pad([stack('beef', 32, 1), stack('coal', 4, 2), stack('stone_pickaxe', 1, 3)]);
    const f = (await smelterOf(home(food), { canHave: () => true })).s.plan(foodIn(food), 32)!;
    expect(planWords(f)).toBe('4 of my own smokers (8 each)');
  });
});

describe('SM2: the run', () => {
  it('!smelt of 64 raw iron in 4 furnaces of its own: 16 each, 8 coal, about a quarter of one furnace\'s time, all picked up', async () => {
    const inv = pad([stack('raw_iron', 64, 1), stack('coal', 8, 2), stack('stone_pickaxe', 1, 3), stack('furnace', 4, 4)]);
    const h = home(inv);
    const { r, ms, dug, furnacePlaced } = await job(h, ironIn, 64);
    expect(r).toMatchObject({ ok: true, reason: 'done', cook: { cooked: { iron_ingot: 64 }, fuel: { coal: 8 } } });
    expect(r.split).toMatchObject({ label: '4 of my own furnaces', cookers: 4, pickUp: { picked: 4, kept: 0, left: [] } });
    expect(furnacePlaced).toEqual([]); // no furnace set down first
    expect(h.carried('iron_ingot')).toBe(64);
    expect(h.carried('raw_iron')).toBe(0);
    expect(h.carried('coal')).toBe(0);
    expect(h.carried('furnace')).toBe(4);
    expect(dug).toHaveLength(4);
    expect(h.all).toHaveLength(0);
    // one furnace: 64 x 200 ticks = 640 s; the split: 16 x 200 = 160 s and the fills and takes
    expect(ms).toBeGreaterThanOrEqual(160_000);
    expect(ms).toBeLessThan(200_000);
    expect(smeltLine(r)).toMatch(/^smelted 64 iron_ingot in 4 of my own furnaces \(\d+ s, fuel 8 coal\); picked up 4$/);
  });
  it('a collect\'s click that opens nothing is sent again: every share taken (BDS: the second collect, a cooker going out)', async () => {
    const inv = pad([stack('raw_iron', 64, 1), stack('coal', 8, 2), stack('stone_pickaxe', 1, 3), stack('furnace', 4, 4)]);
    const h = home(inv);
    h.deaf.add(6); // 4 fills, the first collect, then the second collect's click: no window
    const { r } = await job(h, ironIn, 64);
    expect(r).toMatchObject({ ok: true, reason: 'done', cook: { cooked: { iron_ingot: 64 } } });
    expect(r.split).toMatchObject({ cookers: 4, pickUp: { picked: 4, kept: 0, left: [] } });
    expect(h.carried('iron_ingot')).toBe(64);
    expect(h.all).toHaveLength(0);
  });
  it('!smelt beef 32 in 4 smokers of its own: 8 each at 100 ticks an item', async () => {
    const inv = pad([stack('beef', 32, 1), stack('coal', 4, 2), stack('stone_pickaxe', 1, 3), stack('smoker', 4, 4)]);
    const h = home(inv);
    const { r, ms } = await job(h, foodIn, 32, { canHave: () => true });
    expect(r).toMatchObject({ ok: true, cook: { cooked: { cooked_beef: 32 }, fuel: { coal: 4 } } });
    expect(r.split?.label).toBe('4 of my own smokers');
    expect(ms).toBeLessThan(60_000);
    expect(h.carried('smoker')).toBe(4);
  });
  it('the cookers are crafted when not carried, and the fuel left in a cooker is taken back before it is picked up', async () => {
    // 20 items in 3 furnaces: 7, 7, 6; one coal each smelts 8, so none is left in a slot; planks: 5 each, 2 left in each
    const inv = pad([stack('raw_iron', 20, 1), stack('oak_planks', 15, 2), stack('stone_pickaxe', 1, 3)]);
    const h = home(inv);
    const { r, made } = await job(h, ironIn, 20);
    expect(made).toEqual(['3 furnace']);
    expect(r).toMatchObject({ ok: true, cook: { cooked: { iron_ingot: 20 } } });
    expect(h.carried('furnace')).toBe(3);
    // each share took ceil(7 / 1.5) = 5 planks (6 / 1.5 = 4): what was not burned came back
    expect(h.carried('oak_planks') + Object.values(r.cook!.fuel).reduce((a, b) => a + b, 0)).toBe(15);
  });
  it('a share over a stack goes in again after the collect (300 raw iron, 2 cookers)', async () => {
    const inv = pad([stack('raw_iron', 64, 1), stack('raw_iron', 64, 2), stack('raw_iron', 64, 3), stack('raw_iron', 64, 4), stack('raw_iron', 44, 5), stack('coal', 64, 6), stack('stone_pickaxe', 1, 7), stack('furnace', 2, 8)]);
    const h = home(inv);
    const { r } = await job(h, ironIn, 300, { cookers: 2 });
    expect(r).toMatchObject({ ok: true, cook: { cooked: { iron_ingot: 300 } } });
    expect(r.split?.cookers).toBe(2);
  });
  it('a cooker that holds something at the end is left standing; smelterKeep keeps them all', async () => {
    const { Smelter } = await smelterMod();
    expect(typeof Smelter).toBe('function');
    const inv = pad([stack('raw_iron', 16, 1), stack('coal', 2, 2), stack('stone_pickaxe', 1, 3), stack('furnace', 2, 4)]);
    const h = home(inv);
    const { s } = await smelterOf(h);
    const list = [
      { p: { x: 1, y: -60, z: 1 }, block: 'furnace' },
      { p: { x: -1, y: -60, z: 1 }, block: 'furnace' },
    ];
    for (const c of list) h.all.push({ pos: c.p, kind: 'furnace', slots: [null, null, null], progress: 0, fuelLeft: 0 });
    const res = await s.pickUp(list, [{ p: list[0]!.p, what: '3 raw_iron' }], () => false);
    expect(res).toEqual({ picked: 1, kept: 0, left: ['the furnace at 1 -60 1 holds 3 raw_iron'] });
    const k = await (await smelterOf(h, { keep: true })).s.pickUp(list, [], () => false);
    expect(k).toEqual({ picked: 0, kept: 1, left: [] });
  });
  it('the one-furnace smelt for 8 items, as before (a guard)', async () => {
    const inv = pad([stack('raw_iron', 8, 1), stack('coal', 1, 2), stack('stone_pickaxe', 1, 3)]);
    const h = home(inv, [{ pos: { x: 3, y: -60, z: 0 }, kind: 'furnace' }]);
    const d: SmeltDeps = {
      cooker: h.cooker,
      placeFurnace: () => Promise.resolve({ ok: true, pos: { x: 3, y: -60, z: 0 }, walked: false, already: true }),
      furnacesCarried: () => 0,
      slots: () => inv,
      cancel: () => undefined,
    };
    const j = new SmeltJob({ kind: 'smelt', inputs: ironIn, limit: 8 });
    await j.run(d, () => false);
    const r: SmeltJobResult = j.result();
    expect(r).toMatchObject({ ok: true, cook: { cooked: { iron_ingot: 8 }, furnace: { x: 3, y: -60, z: 0 } } });
    expect((r as { split?: unknown }).split).toBeUndefined();
  });
});

describe('SM2: !smelt takes raw food', () => {
  it('`!smelt beef 32` smelts the beef (before: `food: !cook`)', () => {
    expect(parseSmeltArgs(['beef', '32'])).toEqual({ names: ['beef'], label: 'cooked_beef', n: 32 });
    expect(parseSmeltArgs(['iron', '64'])).toMatchObject({ label: 'iron_ingot', n: 64 });
  });
});

// Track RF37 (Realm check 36): the split smelt with what the bot normally carries (16 cobblestone: before, no split and no
// reason, one crafted furnace left standing 1 block from the ender chest), the reason for one furnace, that furnace picked
// up again, the input an unload stored before the smelt ran, and the end line's count of the cookers that smelted.
describe('RF37: the split from the home chests, the reason for one furnace, the one furnace picked up, the count', () => {
  const cheb = (a: Vec3, b: Vec3): number => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.z - b.z));
  /** at home with 19 801 cobblestone in the chests: furnaces crafted from 8 each (the night shell's 16 kept). */
  const homeStock = (h: Home, fetched: string[], stock = 19_801): Partial<SmelterDeps> => ({
    homeStock: () => new Map(stock ? [['cobblestone', stock]] : []),
    canHaveWith: (item, n, extra) => (item === 'furnace' && (extra.get('cobblestone') ?? 0) >= 8 * n ? new Map([['cobblestone', 8 * n]]) : undefined),
    fetch: (item, n) => {
      fetched.push(`${n} ${item}`);
      h.give(item, n);
      return Promise.resolve(true);
    },
  });

  it('!smelt raw_iron 64 with 16 cobblestone carried: 4 furnaces from 32 cobblestone of the home chests (before: one furnace, no reason)', async () => {
    const inv = pad([stack('raw_iron', 64, 1), stack('coal', 8, 2), stack('stone_pickaxe', 1, 3), stack('cobblestone', 16, 4)]);
    const h = home(inv);
    const fetched: string[] = [];
    const sm = await smelterOf(h, { canHave: () => false, extra: homeStock(h, fetched) });
    const w = sm.s.planWhy(ironIn(inv), 64);
    expect(w.why).toBeUndefined();
    expect(w.plan?.make).toEqual({ kind: 'furnace', n: 4, fetch: [{ item: 'cobblestone', n: 32 }] });
    const { r } = await job(h, ironIn, 64, { canHave: () => false, extra: homeStock(h, fetched) });
    expect(r).toMatchObject({ ok: true, cook: { cooked: { iron_ingot: 64 } } });
    expect(r.split).toMatchObject({ label: '4 of my own furnaces', cookers: 4, pickUp: { picked: 4 } });
    expect(fetched).toContain('32 cobblestone');
  });

  it('one furnace says why in a few words: no home, none at home, no pickaxe, smeltCookers 1, the fuel', async () => {
    const inv = pad([stack('raw_iron', 64, 1), stack('coal', 8, 2), stack('stone_pickaxe', 1, 3), stack('cobblestone', 16, 4)]);
    const h = home(inv);
    const why = async (o: Parameters<typeof smelterOf>[1], slots = inv) => (await smelterOf(slots === inv ? h : home(slots), o)).s.planWhy(ironIn(slots), 64).why;
    expect(await why({ canHave: () => false, home: null })).toBe("too little cobblestone for 4 furnaces (8 each, the night shell's 16 kept; no home to take more from)");
    expect(await why({ canHave: () => false, extra: homeStock(h, [], 0) })).toBe("too little cobblestone for 4 furnaces (8 each, the night shell's 16 kept; none in the chests at home)");
    expect(await why({ canHave: () => false, extra: homeStock(h, [], 4) })).toBe("too little cobblestone for 4 furnaces (8 each, the night shell's 16 kept; not enough in the chests at home)");
    expect((await smelterOf(h, { canHave: () => false, extra: homeStock(h, [], 20) })).s.planWhy(ironIn(inv), 64).plan?.make).toEqual({ kind: 'furnace', n: 2, fetch: [{ item: 'cobblestone', n: 16 }] }); // 20 at home: 2 furnaces
    const bare = pad([stack('raw_iron', 64, 1), stack('coal', 8, 2)]);
    expect(await why({}, bare)).toBe('no pickaxe to pick my own furnaces up again');
    expect(await why({ cookers: 1 })).toBe('smeltCookers is 1');
    const oneCoal = pad([stack('raw_iron', 64, 1), stack('coal', 1, 2), stack('stone_pickaxe', 1, 3)]);
    expect(await why({}, oneCoal)).toBe('the fuel I carry covers one furnace only');
    expect((await smelterOf(h)).s.planWhy(ironIn(inv), 8)).toEqual({}); // 8 items: one furnace, nothing to say
  });

  it('a one-furnace smelt sets its own furnace down 3 or more off the ender chest and picks it up after (before: left standing beside it)', async () => {
    const ender = { x: 2, y: -60, z: 2 };
    const inv = pad([stack('raw_iron', 8, 1), stack('coal', 1, 2), stack('stone_pickaxe', 1, 3), stack('furnace', 1, 4)]);
    const h = home(inv, [], [{ p: ender, name: 'ender_chest' }]);
    const sm = await smelterOf(h);
    const placedOld: number[] = [];
    const d: SmeltDeps = {
      cooker: h.cooker,
      placeFurnace: () => {
        placedOld.push(1);
        return Promise.resolve({ ok: false, reason: 'no_spot' });
      },
      furnacesCarried: () => h.carried('furnace'),
      slots: () => h.slots(),
      cancel: () => undefined,
      smelter: sm.s,
      furnaceThere: () => undefined,
      now: h.now,
    };
    const j = new SmeltJob({ kind: 'smelt', inputs: ironIn, limit: 8, split: true });
    await j.run(d, () => false);
    const r = j.result();
    expect(r).toMatchObject({ ok: true, cook: { cooked: { iron_ingot: 8 } }, pickUp: { picked: 1, kept: 0, left: [] } });
    expect(placedOld).toEqual([]);
    const at = r.cook!.furnace!;
    expect(cheb(at, ender)).toBeGreaterThan(2);
    expect(sm.dug).toEqual([at]);
    expect(h.all).toHaveLength(0);
    expect(h.carried('furnace')).toBe(1);
    expect(smeltLine(r)).toMatch(/^smelted 8 iron_ingot .*; furnace placed at -?\d+ -60 -?\d+ and picked up again$/);
  });

  it('the input left before the smelt ran (an unload stored it): says so (before: `smelted nothing ... (0 s)`)', async () => {
    const inv = pad([stack('coal', 1, 2), stack('stone_pickaxe', 1, 3)]);
    const h = home(inv, [{ pos: { x: 3, y: -60, z: 0 }, kind: 'furnace' }]);
    const d: SmeltDeps = {
      cooker: h.cooker,
      placeFurnace: () => Promise.resolve({ ok: true, pos: { x: 3, y: -60, z: 0 }, walked: false, already: true }),
      furnacesCarried: () => 0,
      slots: () => h.slots(),
      cancel: () => undefined,
    };
    const j = new SmeltJob({ kind: 'smelt', inputs: ironIn, limit: 8, have: new Map([['raw_iron', 8]]) });
    await j.run(d, () => false);
    expect(smeltLine(j.result())).toMatch(/^smelt: nothing to smelt: I no longer carry the 8 raw_iron I had when asked/);
  });

  it('the end line counts the cookers that smelted: one out of the run (unreachable) is said apart (before: 4 furnaces)', async () => {
    const inv = pad([stack('raw_iron', 64, 1), stack('coal', 8, 2), stack('stone_pickaxe', 1, 3), stack('furnace', 4, 4)]);
    const h = home(inv);
    // the second cooker set down is out of reach on foot
    let n = 0;
    const origPush = h.all.push.bind(h.all);
    h.all.push = (...cs: FakeCooker[]) => {
      for (const c of cs) if (++n === 2) h.noWalk.add(`${c.pos.x},${c.pos.y},${c.pos.z}`);
      return origPush(...cs);
    };
    const { r } = await job(h, ironIn, 64);
    expect(r).toMatchObject({ ok: true, cook: { cooked: { iron_ingot: 64 } } });
    expect(r.split).toMatchObject({ label: '3 of my own furnaces', cookers: 3 });
    expect(r.split?.out).toHaveLength(1);
    expect(r.split?.out?.[0]).toMatch(/^the furnace at -?\d+ -60 -?\d+ \(/);
    expect(smeltLine(r)).toMatch(/^smelted 64 iron_ingot in 3 of my own furnaces .*; out of the run: the furnace at/);
  });
});
