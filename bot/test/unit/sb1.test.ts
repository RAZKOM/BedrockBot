// Track SB1: the blast furnace and the smoker where the cooker looks. A blast furnace smelts raw metal and ore, a smoker
// cooks food, in half a furnace's time for the same experience an item; the cooker used neither for what it takes (the
// blast furnace was never opened, the nearest food cooker was taken), and the mend priced every smelt at a furnace's rate.
// (the new exports are read off the modules, so on the base source each case fails for its own rule, not an import)
import { describe, expect, it } from 'vitest';
import * as cook from '../../src/skills/food/cook.ts';
import { fuelValue, isCooker } from '../../src/skills/food/finder.ts';
import { cookerTakes, smeltableCounts, smeltedOf, smeltTicksOf } from '../../src/skills/food/smelt.ts';
import * as mend from '../../src/tasks/process/mend.ts';
import type { MendJobDeps, MendSourceState } from '../../src/tasks/process/mend.ts';
import type { BlockInfo, ContainerView, ItemStack, Vec3 } from '../../src/world/types.ts';

type Kind = 'furnace' | 'smoker' | 'blast_furnace';
interface FakeCooker {
  pos: Vec3;
  kind: Kind;
  slots: (ItemStack | null)[];
  progress: number;
  fuelLeft: number;
}

const pad = (xs: (ItemStack | null)[]): (ItemStack | null)[] => [...xs, ...Array.from({ length: 36 - xs.length }, () => null)];
const stack = (name: string, count: number, stackId: number): ItemStack => ({ name, networkId: 1, count, metadata: 0, stackId });
const same = (a: Vec3, b: Vec3): boolean => a.x === b.x && a.y === b.y && a.z === b.z;

/**
 * Cookers by home (rf17.test.ts's fake furnace, for several kinds): each smelts what it takes at its own rate (a furnace
 * 200 ticks an item, a smoker and a blast furnace 100; a fuel smelts as many items in each), the click opens the one
 * looked at, the cooker's requests are answered and logged with their container ids.
 */
function cookers(inv: (ItemStack | null)[], list: { pos: Vec3; kind: Kind; input?: ItemStack }[]) {
  const all: FakeCooker[] = list.map((c) => ({ pos: c.pos, kind: c.kind, slots: [c.input ?? null, null, null], progress: 0, fuelLeft: 0 }));
  const windows = new Map<number, (ItemStack | null)[]>([[0, inv]]);
  const sent: string[] = [];
  const opened: string[] = [];
  const listeners = new Map<string, ((p: Record<string, unknown>) => void)[]>();
  const openFns = new Set<(c: { id: number; type: string; pos: Vec3 }) => void>();
  const closeFns = new Set<(id: number, s: boolean) => void>();
  let nextStack = 100;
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
        windows.set(2, c.slots);
        containers.open = { id: 2, type: c.kind, pos: c.pos };
        opened.push(c.kind);
        for (const f of [...openFns]) f(containers.open);
      } else if (name === 'item_stack_request') {
        const r = (p.requests as { request_id: number; actions: Record<string, unknown>[] }[])[0]!;
        const a = r.actions[0]! as { type_id: string; count: number; source: { slot_type: { container_id: string }; slot: number }; destination: { slot_type: { container_id: string }; slot: number } };
        const [sw, ss] = slotOf(a.source);
        const [dw, ds] = slotOf(a.destination);
        const src = windows.get(sw)?.[ss];
        const dst = windows.get(dw)?.[ds];
        if (!src || src.count < a.count) return respond(r.request_id, false);
        // the server's rule: an input slot takes only what its cooker smelts, through its own container id
        const open = all.find((x) => containers.open && same(x.pos, containers.open.pos))!;
        const id = a.destination.slot_type.container_id;
        if (dw === 2 && ds === 0 && (id !== cook.inputSlotType(open.kind) || !cookerTakes(open.kind, src.name))) return respond(r.request_id, false);
        sent.push(`${open.kind}: ${a.type_id} ${a.count} ${src.name} -> ${id}`);
        windows.get(sw)![ss] = src.count === a.count ? null : { ...src, count: src.count - a.count };
        // (the cooker predicted the destination before sending: its count holds this move already)
        const prevDst = dst?.name === src.name ? Math.max(0, dst.count - a.count) : 0;
        windows.get(dw)![ds] = { ...src, count: prevDst + a.count, stackId: nextStack++ };
        respond(r.request_id, true);
      }
    },
  };
  const block = (c: FakeCooker): BlockInfo => ({ name: c.fuelLeft > 0 ? `lit_${c.kind}` : c.kind, stateId: 0, states: {}, hardness: 3.5, solid: true, boxes: [] });
  const world = {
    blockAt: (p: Vec3) => {
      const c = all.find((x) => same(x.pos, p));
      return c ? block(c) : undefined;
    },
    find: (pred: (b: BlockInfo, p: Vec3) => boolean, o: { origin: Vec3; radius: number }) => all.filter((c) => Math.hypot(c.pos.x - o.origin.x, c.pos.z - o.origin.z) <= o.radius && pred(block(c), c.pos)).map((c) => c.pos),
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
      for (let i = 0; i < n; i++)
        for (const c of all) {
          const f = c.slots;
          const input = f[0];
          const per = smeltTicksOf(c.kind);
          if (!input || !cookerTakes(c.kind, input.name)) continue;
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
      return Promise.resolve();
    },
  };
  const walks: Vec3[] = [];
  const mover = {
    goto: (g: { p: Vec3 }) => {
      walks.push(g.p);
      return Promise.resolve({ ok: true });
    },
  };
  const cooker = new cook.Cooker({ source, loop, world, containers, mover, home: () => ({ x: 0, y: -60, z: 0 }) } as unknown as ConstructorParameters<typeof cook.Cooker>[0]);
  const carried = (name: string): number => inv.filter((s) => s?.name === name).reduce((a, s) => a + s!.count, 0);
  return { cooker, sent, opened, walks, carried, all };
}

// the home's cookers: the furnace nearest the bot, the blast furnace and the smoker a few blocks farther
const FURNACE = { x: 2, y: -60, z: 0 };
const BLAST = { x: 5, y: -60, z: 3 };
const SMOKER = { x: -4, y: -60, z: 2 };
const HOME = [
  { pos: FURNACE, kind: 'furnace' as const },
  { pos: BLAST, kind: 'blast_furnace' as const },
  { pos: SMOKER, kind: 'smoker' as const },
];

describe('SB1: the blast furnace is a cooker of its own input slot', () => {
  it('the blast furnace is opened by the cooker, its input through `blast_furnace_ingredient` (before: not a cooker, `furnace_ingredient`)', () => {
    expect(isCooker({ name: 'blast_furnace' })).toBe(true);
    expect(isCooker({ name: 'lit_blast_furnace' })).toBe(true);
    expect(cook.inputSlotType('blast_furnace')).toBe('blast_furnace_ingredient');
    expect(cook.inputSlotType('lit_blast_furnace')).toBe('blast_furnace_ingredient');
    expect(cook.inputSlotType('smoker')).toBe('smoker_ingredient');
    expect(cook.inputSlotType('furnace')).toBe('furnace_ingredient');
  });
  it('cookerOrder: the fastest for the input first, nearest among those; the job\'s own furnace before those no faster', () => {
    expect(typeof cook.cookerOrder).toBe('function');
    const a = { x: 1, y: 0, z: 0 };
    const b = { x: 9, y: 0, z: 0 };
    const c = { x: 4, y: 0, z: 0 };
    expect(cook.cookerOrder([{ p: a, ticks: 200, dist: 1 }, { p: b, ticks: 100, dist: 9 }, { p: c, ticks: 200, dist: 4 }])).toEqual([b, a, c]);
    expect(cook.cookerOrder([{ p: a, ticks: 200, dist: 1 }, { p: b, ticks: 100, dist: 9 }], { p: c, ticks: 200 })).toEqual([b, c, a]);
    expect(cook.cookerOrder([{ p: a, ticks: 200, dist: 1 }, { p: b, ticks: 100, dist: 9 }], { p: b, ticks: 100 })).toEqual([b, a]);
  });
});

describe('SB1: the cooker uses what stands at home for what it takes', () => {
  it('!smelt of 32 raw iron: the blast furnace, 3 200 ticks of smelting (before: the nearer furnace, 6 400)', async () => {
    const inv = pad([stack('raw_iron', 32, 1), stack('coal', 8, 2)]);
    const h = cookers(inv, HOME);
    const r = await h.cooker.cook({ inputs: (slots) => smeltableCounts(slots, ['iron_ingot']) }, () => false);
    expect(r).toMatchObject({ ok: true, reason: 'done', cooked: { iron_ingot: 32 }, furnace: BLAST });
    expect(r.block?.replace(/^lit_/, '')).toBe('blast_furnace');
    expect(h.opened).toEqual(['blast_furnace']);
    expect(h.sent.some((l) => l === 'blast_furnace: place 32 raw_iron -> blast_furnace_ingredient')).toBe(true);
    // fuel for 32 items: 4 coal, as in a furnace
    expect(r.fuel).toEqual({ coal: 4 });
    expect(r.ticks).toBeGreaterThanOrEqual(3200);
    expect(r.ticks).toBeLessThan(3600);
    expect(h.carried('iron_ingot')).toBe(32);
  });
  it('the job\'s own furnace (prefer) does not take the ores from the blast furnace standing by (before: the furnace)', async () => {
    const inv = pad([stack('raw_iron', 8, 1), stack('coal', 1, 2)]);
    const h = cookers(inv, HOME);
    const r = await h.cooker.cook({ inputs: (slots) => smeltableCounts(slots, ['iron_ingot']), prefer: FURNACE }, () => false);
    expect(r).toMatchObject({ ok: true, cooked: { iron_ingot: 8 }, furnace: BLAST });
  });
  it('a cook of 16 beef: the smoker, 1 600 ticks (before: the nearer furnace, 3 200)', async () => {
    const inv = pad([stack('beef', 16, 1), stack('coal', 2, 2)]);
    const h = cookers(inv, HOME);
    const r = await h.cooker.cook({}, () => false);
    expect(r).toMatchObject({ ok: true, reason: 'done', cooked: { cooked_beef: 16 }, furnace: SMOKER });
    expect(h.opened).toEqual(['smoker']);
    expect(r.ticks).toBeGreaterThanOrEqual(1600);
    expect(r.ticks).toBeLessThan(2000);
  });
  it('raw iron and sand: the iron in the blast furnace, the sand then in the furnace (before: both in the furnace)', async () => {
    // the sand first in the inventory: the run still starts with what the fastest cooker takes
    const inv = pad([stack('sand', 8, 1), stack('raw_iron', 8, 2), stack('coal', 2, 3)]);
    const h = cookers(inv, HOME);
    const r = await h.cooker.cook({ inputs: (slots) => smeltableCounts(slots) }, () => false);
    expect(r).toMatchObject({ ok: true, reason: 'done', cooked: { iron_ingot: 8, glass: 8 } });
    expect(h.opened).toEqual(['blast_furnace', 'furnace']);
    expect(h.sent.filter((l) => l.includes('_ingredient'))).toEqual(['blast_furnace: place 8 raw_iron -> blast_furnace_ingredient', 'furnace: place 8 sand -> furnace_ingredient']);
    // 800 ticks in the blast furnace, 1 600 in the furnace (before: 3 200 in the furnace)
    expect(r.ticks).toBeLessThan(2900);
  });
  it('a limit counts across both cookers: 10 of 8 raw iron and 8 sand smelts the 8 iron and 2 sand', async () => {
    const inv = pad([stack('raw_iron', 8, 1), stack('sand', 8, 2), stack('coal', 2, 3)]);
    const h = cookers(inv, HOME);
    const r = await h.cooker.cook({ inputs: (slots) => smeltableCounts(slots), limit: 10 }, () => false);
    expect(r).toMatchObject({ ok: true, cooked: { iron_ingot: 8, glass: 2 }, put: 10 });
  });
  it('no blast furnace or smoker: the furnace for everything, as before', async () => {
    const inv = pad([stack('raw_iron', 4, 1), stack('beef', 2, 2), stack('coal', 2, 3)]);
    const h = cookers(inv, [{ pos: FURNACE, kind: 'furnace' }]);
    const r = await h.cooker.cook({ inputs: (slots) => smeltableCounts(slots, ['iron_ingot']) }, () => false);
    expect(r).toMatchObject({ ok: true, cooked: { iron_ingot: 4 }, furnace: FURNACE });
    const f = await h.cooker.cook({}, () => false);
    expect(f).toMatchObject({ ok: true, cooked: { cooked_beef: 2 }, furnace: FURNACE });
  });
  it('a food cook never opens the blast furnace (it cooks no food), with none other: no furnace', async () => {
    const inv = pad([stack('beef', 2, 1), stack('coal', 1, 2)]);
    const h = cookers(inv, [{ pos: BLAST, kind: 'blast_furnace' }]);
    const r = await h.cooker.cook({}, () => false);
    expect(r).toMatchObject({ ok: false, reason: 'no_furnace' });
    expect(h.opened).toEqual([]);
    expect(h.cooker.furnaces(16)).toEqual([]);
  });
  it('a cooker holding something else goes on to the next that takes the input (before: the run ended `furnace_busy`)', async () => {
    const inv = pad([stack('beef', 4, 1), stack('coal', 1, 2)]);
    // the nearer furnace holds the owner's sand (no food: not this run's input): the farther one cooks the beef
    const h = cookers(inv, [
      { pos: FURNACE, kind: 'furnace', input: stack('sand', 4, 50) },
      { pos: { x: 7, y: -60, z: 0 }, kind: 'furnace' },
    ]);
    const r = await h.cooker.cook({}, () => false);
    expect(r).toMatchObject({ ok: true, reason: 'done', cooked: { cooked_beef: 4 }, furnace: { x: 7, y: -60, z: 0 } });
    expect(h.all[0]!.slots[0]).toMatchObject({ name: 'sand', count: 4 });
  });
});

describe('SB1: the mend prices a blast furnace or smoker smelt at its real rate', () => {
  const base = (o: Partial<MendSourceState> = {}): MendSourceState => ({ points: 200, furnaces: [], carried: new Map([['raw_iron', 32]]), rawFood: 16, fuelItems: 64, home: new Map(), tried: new Set(), ...o });
  const ppm = (s: MendSourceState, kind: string): number => mend.mendOffers(s).find((x) => x.kind === kind)!.ppm;
  it('raw iron: 8.4 points a minute with a blast furnace at home (before: a furnace\'s 4.2); food 4.2 with a smoker (before: 2.1)', () => {
    expect(ppm(base(), 'smelt')).toBeCloseTo(4.2, 5);
    expect(ppm(base(), 'cook')).toBeCloseTo(2.1, 5);
    expect(ppm(base({ fast: { ores: true, food: false } }), 'smelt')).toBeCloseTo(8.4, 5);
    expect(ppm(base({ fast: { ores: true, food: false } }), 'cook')).toBeCloseTo(2.1, 5);
    expect(ppm(base({ fast: { ores: false, food: true } }), 'cook')).toBeCloseTo(4.2, 5);
    // a blast furnace takes no cobblestone: its smelt stays at a furnace's rate
    expect(ppm(base({ carried: new Map([['cobblestone', 200]]), throwawayMin: 0, fast: { ores: true, food: true } }), 'smelt')).toBeCloseTo(SMELT_XP_COBBLE * 6, 5);
  });
  it('smeltFit: a blast furnace smelts twice as many in the time left (before: 4 in a minute)', () => {
    expect(typeof mend.mendItemMs).toBe('function');
    expect(mend.smeltFit(16, 60_000, mend.mendItemMs({ ores: true, food: false }, 'raw_iron'))).toBe(9);
    expect(mend.smeltFit(16, 60_000, mend.mendItemMs({ ores: true, food: false }, 'cobblestone'))).toBe(4);
    expect(mend.smeltFit(16, 60_000, mend.mendItemMs(undefined, 'raw_iron'))).toBe(4);
  });
  it('a typed `!mend elytra 1` with a blast furnace at home puts 9 raw iron in, not 4', async () => {
    let now = 0;
    const cmds: string[] = [];
    const d: MendJobDeps = {
      pieces: () => [{ name: 'elytra', where: 'carried', slot: 5, left: 119, max: 432, mending: true, aside: false, wornOut: false }],
      hand: { want: undefined, job: false },
      furnaces: () => [],
      collect: () => Promise.resolve(0),
      carried: () => new Map([['raw_iron', 16]]),
      rawFood: () => 0,
      fuelItems: () => 16,
      home: () => new Map(),
      withdraw: () => Promise.resolve(0),
      ore: () => undefined,
      fastCookers: () => ({ ores: true, food: false }),
      run: (cmd) => {
        cmds.push(cmd);
        now += 60_000;
        return Promise.resolve('smelted');
      },
      now: () => now,
    };
    await new mend.MendJob(d, 'elytra', 1).run();
    expect(cmds).toEqual(['smelt raw_iron 9']);
  });
});

const SMELT_XP_COBBLE = mend.SMELT_XP.cobblestone!;
