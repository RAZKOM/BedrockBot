// Track SB2: SB1's blast furnace and smoker, only the bot's own kind of cooker. RC24: the only blast furnaces at home were
// the owner's automatic smelter (hoppers over, beside and under each, hopper carts, rails, a lever, a redstone block):
// `!smelt` walked 70 blocks into it, the hoppers took the 16 raw iron's ingots, the owner's lava bucket fuel burned and the
// run said `smelted nothing`; the mend priced raw-metal smelts at the blast furnace's rate on the strength of them.
//   - a cooker that is part of a machine is never found (a hopper over or under it or beside it pointing in, a hopper
//     minecart within 2, redstone touching it); furnaces and smokers alike (the base used plain furnaces before SB1)
//   - a cooker holding an input, fuel or output the bot did not put there is left alone (the lava bucket)
//   - a batch whose items leave the cooker by themselves says where the input went and leaves the cooker alone
//   - RC24 F2: the elytra at hand is the worn one, else Mending first, the most uses, the one flown last (not slot order)
//   - RC24 F3: the spare pass's `not here` is said under repairSpares, not autoRepair
// The new exports are read off the modules, so on the SB1 source each case fails for its own rule, not an import.
import { describe, expect, it } from 'vitest';
import { smeltLine } from '../../src/chat/commands-smelt.ts';
import * as cook from '../../src/skills/food/cook.ts';
import * as finder from '../../src/skills/food/finder.ts';
import { fuelValue } from '../../src/skills/food/finder.ts';
import { cookerTakes, smeltableCounts, smeltedOf, smeltTicksOf } from '../../src/skills/food/smelt.ts';
import * as kit from '../../src/skills/fly/kit.ts';
import { FlightKitOps, type KitOpsDeps } from '../../src/skills/fly/kitops.ts';
import * as reach from '../../src/skills/home/reach.ts';
import { elytraPieces, wearOf, type ElytraPiece, type ElytraState } from '../../src/skills/supply/elytra.ts';
import { ElytraJob, type ElytraDeps, type ElytraSource } from '../../src/tasks/process/elytra.ts';
import { ProcessManager } from '../../src/tasks/process/manager.ts';
import { RepairController, type RepairDeps } from '../../src/tasks/process/repair.ts';
import { silentLogger } from '../../src/log.ts';
import type { BlockInfo, ContainerView, ItemStack, Vec3 } from '../../src/world/types.ts';

type Kind = 'furnace' | 'smoker' | 'blast_furnace';
interface Spec {
  pos: Vec3;
  kind: Kind;
  input?: ItemStack;
  fuel?: ItemStack;
  output?: ItemStack;
  /** something out of sight takes its output as it comes (a hopper under it in a cell not loaded) */
  pulls?: boolean;
}
interface FakeCooker extends Spec {
  slots: (ItemStack | null)[];
  progress: number;
  fuelLeft: number;
  pulled: number;
}

const pad = (xs: (ItemStack | null)[]): (ItemStack | null)[] => [...xs, ...Array.from({ length: 36 - xs.length }, () => null)];
const stack = (name: string, count: number, stackId = 0): ItemStack => ({ name, networkId: 1, count, metadata: 0, stackId });
const same = (a: Vec3, b: Vec3): boolean => a.x === b.x && a.y === b.y && a.z === b.z;
const add = (p: Vec3, d: Partial<Vec3>): Vec3 => ({ x: p.x + (d.x ?? 0), y: p.y + (d.y ?? 0), z: p.z + (d.z ?? 0) });
const blockInfo = (name: string, states: Record<string, unknown> = {}): BlockInfo => ({ name, stateId: 0, states, hardness: 1, solid: true, boxes: [] });
/** a fuel's items as the server burns it: a lava bucket smelts 100 and leaves the bucket */
const fuelOf = (name: string): number => (name === 'lava_bucket' ? 100 : fuelValue(name));

/**
 * The home's cookers (sb1.test.ts's fake, with what stands around them): each smelts what it takes at its own rate, the
 * click opens the one looked at, the cooker's requests are answered and logged; `blocks` stand around them (hoppers,
 * redstone), `carts` are hopper minecarts; a cooker that `pulls` loses its output each tick (a hopper under it).
 */
function cookers(inv: (ItemStack | null)[], list: Spec[], o: { blocks?: [Vec3, string, Record<string, unknown>?][]; carts?: Vec3[] } = {}) {
  const all: FakeCooker[] = list.map((c) => ({ ...c, slots: [c.input ?? null, c.fuel ?? null, c.output ?? null], progress: 0, fuelLeft: 0, pulled: 0 }));
  const around = new Map((o.blocks ?? []).map(([p, name, st]) => [`${p.x},${p.y},${p.z}`, blockInfo(name, st)]));
  const entities = new Map((o.carts ?? []).map((p, i) => [BigInt(i + 1), { type: 'minecraft:hopper_minecart', pos: { x: p.x + 0.5, y: p.y + 0.35, z: p.z + 0.5 } }]));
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
        opened.push(`${c.kind} ${c.pos.x} ${c.pos.z}`);
        for (const f of [...openFns]) f(containers.open);
      } else if (name === 'item_stack_request') {
        const r = (p.requests as { request_id: number; actions: Record<string, unknown>[] }[])[0]!;
        const a = r.actions[0]! as { type_id: string; count: number; source: { slot_type: { container_id: string }; slot: number }; destination: { slot_type: { container_id: string }; slot: number } };
        const [sw, ss] = slotOf(a.source);
        const [dw, ds] = slotOf(a.destination);
        const src = windows.get(sw)?.[ss];
        const dst = windows.get(dw)?.[ds];
        if (!src || src.count < a.count) return respond(r.request_id, false);
        const open = all.find((x) => containers.open && same(x.pos, containers.open.pos))!;
        const id = a.destination.slot_type.container_id;
        if (dw === 2 && ds === 0 && (id !== cook.inputSlotType(open.kind) || !cookerTakes(open.kind, src.name))) return respond(r.request_id, false);
        sent.push(`${open.kind} ${open.pos.x} ${open.pos.z}: ${a.type_id} ${a.count} ${src.name} -> ${id}`);
        windows.get(sw)![ss] = src.count === a.count ? null : { ...src, count: src.count - a.count };
        const prevDst = dst?.name === src.name ? Math.max(0, dst.count - a.count) : 0;
        windows.get(dw)![ds] = { ...src, count: prevDst + a.count, stackId: nextStack++ };
        respond(r.request_id, true);
      }
    },
  };
  const block = (c: FakeCooker): BlockInfo => blockInfo(c.fuelLeft > 0 ? `lit_${c.kind}` : c.kind);
  const world = {
    blockAt: (p: Vec3) => {
      const c = all.find((x) => same(x.pos, p));
      return c ? block(c) : around.get(`${p.x},${p.y},${p.z}`);
    },
    entities,
    find(pred: (b: BlockInfo, p: Vec3) => boolean, q: { origin: Vec3; radius: number }) {
      return all.filter((c) => Math.hypot(c.pos.x - q.origin.x, c.pos.z - q.origin.z) <= q.radius && pred(block(c), c.pos)).map((c) => c.pos);
    },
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
          if (c.pulls && f[2]) {
            c.pulled += f[2].count;
            f[2] = null;
          }
          const input = f[0];
          const per = smeltTicksOf(c.kind);
          if (!input || !cookerTakes(c.kind, input.name)) continue;
          if (c.fuelLeft <= 0 && f[1] && fuelOf(f[1].name) > 0) {
            c.fuelLeft = fuelOf(f[1].name) * per;
            f[1] = f[1].name === 'lava_bucket' ? stack('bucket', 1, nextStack++) : f[1].count > 1 ? { ...f[1], count: f[1].count - 1 } : null;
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
  const mover = { goto: () => Promise.resolve({ ok: true }) };
  const cooker = new cook.Cooker({ source, loop, world, containers, mover, home: () => ({ x: 0, y: -60, z: 0 }) } as unknown as ConstructorParameters<typeof cook.Cooker>[0]);
  const carried = (name: string): number => inv.filter((s) => s?.name === name).reduce((a, s) => a + s!.count, 0);
  return { cooker, sent, opened, carried, all, world };
}

const ores = { inputs: (slots: readonly (ItemStack | null)[]) => smeltableCounts(slots, ['iron_ingot']) };
// the home's cookers: the blast furnace nearest the bot, the plain furnace farther (RC24: the owner's blast furnaces)
const BLAST = { x: 3, y: -60, z: 0 };
const FURNACE = { x: -6, y: -60, z: 4 };
const FAR_FURNACE = { x: 9, y: -60, z: 6 };
const SMOKER = { x: 2, y: -60, z: -3 };
const HOME: Spec[] = [
  { pos: BLAST, kind: 'blast_furnace' },
  { pos: FURNACE, kind: 'furnace' },
];
const hopper = (facing: number): Record<string, unknown> => ({ facing_direction: facing, toggle_bit: 0 });

describe('SB2: a cooker that is part of a machine is no cooker', () => {
  it('cookerMachine: a hopper over or under it, one beside pointing in, a hopper minecart within 2, redstone touching it', () => {
    expect(typeof finder.cookerMachine).toBe('function');
    const at = (blocks: [Vec3, string, Record<string, unknown>?][], carts: Vec3[] = []) => cookers(pad([]), [{ pos: BLAST, kind: 'blast_furnace' }], { blocks, carts }).world;
    const m = (blocks: [Vec3, string, Record<string, unknown>?][], carts: Vec3[] = []) => finder.cookerMachine(at(blocks, carts), BLAST);
    expect(m([])).toBeUndefined();
    expect(m([[add(BLAST, { y: 1 }), 'hopper', hopper(0)]])).toBe('a hopper over it');
    expect(m([[add(BLAST, { y: -1 }), 'hopper', hopper(0)]])).toBe('a hopper under it');
    // beside: west of it pointing east (5) into it; pointing west (4), north (2) or down (0): no
    expect(m([[add(BLAST, { x: -1 }), 'hopper', hopper(5)]])).toBe('a hopper beside it pointing into it');
    expect(m([[add(BLAST, { z: 1 }), 'hopper', hopper(2)]])).toBe('a hopper beside it pointing into it');
    for (const f of [4, 2, 3, 0]) expect(m([[add(BLAST, { x: -1 }), 'hopper', hopper(f)]])).toBeUndefined();
    expect(m([], [add(BLAST, { x: 2, y: 1 })])).toBe('a hopper minecart 2 blocks off');
    expect(m([], [add(BLAST, { x: 3 })])).toBeUndefined();
    for (const [name, words] of [
      ['redstone_wire', 'redstone dust'],
      ['unpowered_comparator', 'comparator'],
      ['powered_repeater', 'repeater'],
      ['lever', 'lever'],
      ['redstone_block', 'redstone block'],
    ] as const) {
      expect(m([[add(BLAST, { z: -1 }), name]])).toBe(`redstone touching it (${words})`);
      expect(m([[add(BLAST, { z: -2 }), name]])).toBeUndefined();
    }
  });

  it('RC24: a blast furnace a hopper empties (and one over it) is not used; the plain furnace smelts it all (before: the blast furnace, its ingots gone)', async () => {
    const inv = pad([stack('raw_iron', 16, 1), stack('coal', 2, 2)]);
    const h = cookers(inv, HOME.map((c) => (c.kind === 'blast_furnace' ? { ...c, pulls: true } : c)), { blocks: [[add(BLAST, { y: -1 }), 'hopper', hopper(0)], [add(BLAST, { y: 1 }), 'hopper', hopper(0)]] });
    expect(h.cooker.furnaces(16, false, 'raw_iron')).toEqual([FURNACE]);
    const r = await h.cooker.cook(ores, () => false);
    expect(r).toMatchObject({ ok: true, reason: 'done', cooked: { iron_ingot: 16 }, furnace: FURNACE });
    expect(h.opened).toEqual([`furnace ${FURNACE.x} ${FURNACE.z}`]);
    expect(h.all[0]!.pulled).toBe(0);
    expect(h.carried('iron_ingot')).toBe(16);
  });

  it('furnaces and smokers too (the base used a plain furnace before SB1): a furnace under a hopper, a smoker by a comparator; the mend\'s fast cookers see none', async () => {
    const inv = pad([stack('beef', 4, 1), stack('coal', 1, 2)]);
    const near = { x: 2, y: -60, z: 0 };
    const h = cookers(
      inv,
      [
        { pos: near, kind: 'furnace', pulls: true },
        { pos: SMOKER, kind: 'smoker' },
        { pos: FAR_FURNACE, kind: 'furnace' },
      ],
      { blocks: [[add(near, { y: -1 }), 'hopper', hopper(0)], [add(SMOKER, { x: 1 }), 'unpowered_comparator', { direction: 1 }]] },
    );
    expect(h.cooker.furnaces(16)).toEqual([FAR_FURNACE]);
    expect(h.cooker.furnaces(16, false, 'beef')).toEqual([FAR_FURNACE]);
    const r = await h.cooker.cook({}, () => false);
    expect(r).toMatchObject({ ok: true, cooked: { cooked_beef: 4 }, furnace: FAR_FURNACE });
    expect(h.opened).toEqual([`furnace ${FAR_FURNACE.x} ${FAR_FURNACE.z}`]);
  });

  it('a hopper minecart within 2 blocks: the plain furnace; a hopper beside pointing away: the blast furnace is used (guard)', async () => {
    const cart = cookers(pad([stack('raw_iron', 4, 1), stack('coal', 1, 2)]), HOME, { carts: [add(BLAST, { y: -1, z: 1 })] });
    expect(await cart.cooker.cook(ores, () => false)).toMatchObject({ ok: true, furnace: FURNACE });
    const away = cookers(pad([stack('raw_iron', 4, 1), stack('coal', 1, 2)]), HOME, { blocks: [[add(BLAST, { x: 1 }), 'hopper', hopper(5)]] });
    expect(await away.cooker.cook(ores, () => false)).toMatchObject({ ok: true, furnace: BLAST, cooked: { iron_ingot: 4 } });
  });
});

describe('SB2: a cooker holding what the bot did not put there is left alone', () => {
  it('RC24: the owner\'s lava bucket in the blast furnace\'s fuel slot: the plain furnace smelts, the lava stays (before: the iron went in and the lava burned)', async () => {
    const inv = pad([stack('raw_iron', 8, 1), stack('coal', 1, 2)]);
    const h = cookers(inv, [{ pos: BLAST, kind: 'blast_furnace', fuel: stack('lava_bucket', 1, 50) }, { pos: FURNACE, kind: 'furnace' }]);
    const r = await h.cooker.cook(ores, () => false);
    expect(r).toMatchObject({ ok: true, cooked: { iron_ingot: 8 }, furnace: FURNACE });
    expect(h.all[0]!.slots).toEqual([null, stack('lava_bucket', 1, 50), null]);
    expect(h.sent.filter((l) => l.startsWith('blast_furnace'))).toEqual([]);
  });

  it('the owner\'s raw iron in the input (a kind the run smelts): not topped up, not waited on (before: topped up and waited out)', async () => {
    const inv = pad([stack('raw_iron', 8, 1), stack('coal', 1, 2)]);
    const h = cookers(inv, [{ pos: BLAST, kind: 'blast_furnace', input: stack('raw_iron', 5, 50) }, { pos: FURNACE, kind: 'furnace' }]);
    const r = await h.cooker.cook(ores, () => false);
    expect(r).toMatchObject({ ok: true, cooked: { iron_ingot: 8 }, furnace: FURNACE });
    expect(h.all[0]!.slots[0]).toMatchObject({ name: 'raw_iron', count: 5 });
  });

  it('the owner\'s cooked beef in a furnace\'s output is not taken (before: taken first)', async () => {
    const inv = pad([stack('beef', 2, 1), stack('coal', 1, 2)]);
    const h = cookers(inv, [
      { pos: { x: 2, y: -60, z: 0 }, kind: 'furnace', output: stack('cooked_beef', 3, 50) },
      { pos: FAR_FURNACE, kind: 'furnace' },
    ]);
    const r = await h.cooker.cook({}, () => false);
    expect(r).toMatchObject({ ok: true, cooked: { cooked_beef: 2 }, furnace: FAR_FURNACE });
    expect(h.all[0]!.slots[2]).toMatchObject({ name: 'cooked_beef', count: 3 });
    expect(h.carried('cooked_beef')).toBe(2);
  });

  it('only cookers holding what is not the bot\'s: `furnace_busy`, said as such', async () => {
    const inv = pad([stack('raw_iron', 4, 1), stack('coal', 1, 2)]);
    const h = cookers(inv, [{ pos: BLAST, kind: 'blast_furnace', fuel: stack('lava_bucket', 1, 50) }]);
    const r = await h.cooker.cook(ores, () => false);
    expect(r).toMatchObject({ ok: false, reason: 'furnace_busy', cooked: {} });
    expect(h.carried('raw_iron')).toBe(4);
    expect(smeltLine({ ok: false, reason: 'furnace_busy', crafted: false, cook: r })).toBe('smelt: the furnaces there hold things that are not mine');
  });

  it('the bot\'s own: a run cut short leaves its input, fuel and output in; the next run tops it up and takes it all (guard)', async () => {
    const inv = pad([stack('raw_iron', 12, 1), stack('oak_planks', 12, 2)]);
    const h = cookers(inv, [{ pos: FURNACE, kind: 'furnace' }]);
    let n = 0;
    const first = await h.cooker.cook({ ...ores, limit: 8 }, () => ++n > 30);
    expect(first.reason).toBe('interrupted');
    expect(h.all[0]!.slots[0]).toMatchObject({ name: 'raw_iron' });
    expect(h.all[0]!.slots[1]).toMatchObject({ name: 'oak_planks' });
    expect(h.all[0]!.slots[2]).toMatchObject({ name: 'iron_ingot' });
    const r = await h.cooker.cook(ores, () => false);
    expect(r).toMatchObject({ ok: true, furnace: FURNACE });
    expect(h.carried('iron_ingot')).toBe(12);
  });
});

describe('SB2: the input that leaves the cooker by itself', () => {
  it('something out of sight takes the output: said where the input went, the rest smelted in the next cooker, that one left alone (before: `smelted nothing`)', async () => {
    const inv = pad([stack('raw_iron', 16, 1), stack('coal', 4, 2)]);
    const h = cookers(inv, [{ pos: BLAST, kind: 'blast_furnace', pulls: true }, { pos: FURNACE, kind: 'furnace' }]);
    const r = await h.cooker.cook(ores, () => false);
    expect(r).toMatchObject({ ok: true, reason: 'done', cooked: { iron_ingot: 15 }, furnace: FURNACE, drained: { at: BLAST, lost: { raw_iron: 1 } } });
    expect(h.all[0]!.pulled).toBe(1);
    expect(h.carried('iron_ingot')).toBe(15);
    expect(smeltLine({ ok: true, reason: 'done', crafted: false, cook: r })).toMatch(/; the input left the blast furnace at 3 -60 0: something pulls from it \(1 raw_iron gone\)$/);
    // left alone from then on: not found, not opened by the next run
    expect(h.cooker.drainedAt(BLAST)).toBe(true);
    expect(h.cooker.furnaces(16, false, 'raw_iron')).toEqual([FURNACE]);
    inv[5] = stack('raw_iron', 2, 9);
    await h.cooker.cook(ores, () => false);
    expect(h.opened.filter((o) => o.startsWith('blast_furnace'))).toHaveLength(1);
  });

  it('with no other cooker the run ends `drained`: the input left the furnace, the rest carried again', async () => {
    const inv = pad([stack('raw_iron', 16, 1), stack('coal', 2, 2)]);
    const h = cookers(inv, [{ pos: BLAST, kind: 'blast_furnace', pulls: true }]);
    const r = await h.cooker.cook(ores, () => false);
    expect(r).toMatchObject({ ok: false, reason: 'drained', cooked: {} });
    expect(h.carried('raw_iron')).toBe(15);
    expect(smeltLine({ ok: false, reason: 'drained', crafted: false, cook: r })).toBe('smelt: the input left the blast furnace at 3 -60 0: something pulls from it (1 raw_iron gone)');
  });
});

// ---- RC24 F2: which elytra is "the elytra" ---------------------------------------------------------------------------

const ely = (left: number, o: Partial<ItemStack> = {}): ItemStack => ({ name: 'elytra', networkId: 1, count: 1, metadata: 0, damage: 432 - left, ...o });
const MENDING = { enchants: [{ id: 26, lvl: 1 }] };

describe('SB2 (RC24 F2): the elytra at hand is the worn one, else Mending first, the most uses, the one flown last', () => {
  it('a worn plain spare given into an earlier slot does not become the one at hand (before: the first slot)', () => {
    expect(typeof kit.elytraAtHand).toBe('function');
    const slots = pad([]);
    slots[0] = ely(62);
    slots[5] = ely(432, MENDING);
    expect(elytraPieces({ slots }, []).current).toMatchObject({ source: 'kit', slot: 5, left: 432, mending: true });
    expect(elytraPieces({ slots }, []).spares).toMatchObject([{ source: 'loose', slot: 0, left: 62 }]);
    expect(kit.readKit({ slots }).elytraSlot).toBe(5);
  });

  it('Mending before more uses; the worn one whatever is carried', () => {
    const slots = pad([]);
    slots[1] = ely(432);
    slots[6] = ely(300, MENDING);
    expect(elytraPieces({ slots }, []).current).toMatchObject({ slot: 6, mending: true });
    expect(kit.readKit({ slots }).elytraSlot).toBe(6);
    const window = (id: number) => (id === 120 ? { slots: [null, ely(100), null, null] } : undefined);
    expect(elytraPieces({ slots, window }, []).current).toMatchObject({ source: 'back', left: 100 });
    expect(kit.readKit({ slots, window }).elytraWorn).toBe(true);
  });

  it('two alike in Mending and uses: the one flown last, as it came off the back (before: the first slot)', async () => {
    const slots = pad([]);
    slots[3] = ely(300, { enchants: [{ id: 17, lvl: 1 }] });
    const flown = ely(300);
    // the flight's chestplate back on: the elytra worn comes off, its mark kept
    const armour: (ItemStack | null)[] = [null, flown, null, null];
    slots[9] = { name: 'iron_chestplate', networkId: 2, count: 1, metadata: 0 };
    const memory: kit.FlightKitMemory = {};
    const ops = new FlightKitOps({
      inventory: { slots, window: (id: number) => (id === 120 ? { id, slots: armour } : undefined), freeSlots: () => [] },
      armour: {
        worn: () => armour,
        wear: (m: { slot: number; from: number }) => {
          const off = armour[m.slot]!;
          armour[m.slot] = slots[m.from]!;
          slots[m.from] = off;
          return Promise.resolve(true);
        },
      },
      memory: () => memory,
    } as unknown as KitOpsDeps);
    expect(await ops.wearChestplate()).toEqual({ ok: true });
    expect(slots[9]).toMatchObject({ name: 'elytra', damage: 132 });
    expect(memory.lastElytra).toBeDefined();
    expect(elytraPieces({ slots }, [], undefined, memory.lastElytra).current).toMatchObject({ source: 'kit', slot: 9 });
    expect(kit.readKit({ slots }, memory).elytraSlot).toBe(9);
    // with no memory: the first slot among the alike
    expect(kit.readKit({ slots }).elytraSlot).toBe(3);
  });

  it('the stock rule puts a spare on the back when the one at hand (not worn) does not cover the trip (before: a slot exchange, which no longer chooses it)', async () => {
    const calls: string[] = [];
    const piece = (source: ElytraPiece['source'], left: number, slot?: number, mending = false): ElytraPiece => ({ source, left, mending, ...(slot !== undefined ? { slot } : {}) });
    let worn: number | undefined;
    const source: ElytraSource = {
      state: (): ElytraState => (worn === undefined ? { current: piece('kit', 50, 2, true), spares: [piece('loose', 432, 11)], home: 0, homeInReach: false } : { current: piece('back', 432), spares: [piece('loose', 50, 2, true)], home: 0, homeInReach: false }),
      wear: (from) => {
        calls.push(`wear ${from}`);
        worn = from;
        return Promise.resolve({ ok: true });
      },
      swap: (a, b) => {
        calls.push(`swap ${a} ${b}`);
        return Promise.resolve({ ok: true });
      },
      fromBox: () => Promise.resolve({ got: 0, why: 'none' }),
      fromHome: () => Promise.resolve({ got: 0 }),
    };
    const values: Record<string, unknown> = { toolWearLimit: 10 };
    const d = { processes: new ProcessManager(), settings: { get: (k: string) => values[k] }, source, waitTicks: () => Promise.resolve(), log: silentLogger } as unknown as ElytraDeps;
    const r = await new ElytraJob({ distance: 400 }, { boxes: true, home: false }).run(d, () => false);
    expect(calls).toEqual(['wear 11']);
    expect(r).toMatchObject({ ok: true, after: 432 });
  });
});

// ---- RC24 F3: the spare pass's `not here` -----------------------------------------------------------------------------

describe('SB2 (RC24 F3): the spare pass\'s `not here` is said under repairSpares, not autoRepair', () => {
  const HOME_PT: Vec3 = { x: 343, y: 57, z: -53 };
  const CHEST: Vec3 = { x: 325, y: 57, z: -57 };
  const ANVIL: Vec3 = { x: 320, y: 64, z: -57 };
  const FAR: Vec3 = { x: 300.5, y: 64, z: -55.6 };
  const AWAY = 'not here: 43 blocks from home, out of the home area';
  const rig = (autoRepair: boolean, worn: number) => {
    const logs: string[] = [];
    let now = 1_000_000;
    const settings: Record<string, unknown> = { toolWearLimit: 10, mendAt: 10, autoRepair, repairSpares: true, autoMend: false, mendOnTheWay: false, autoFly: true, flyMin: 100, homeChestRadius: 16 };
    const slots: (ItemStack | null)[] = pad([]);
    const armour: (ItemStack | null)[] = [null, ely(worn), null, null];
    const window = (id: number) => (id === 120 ? { slots: armour } : undefined);
    const area = () => reach.homeArea(HOME_PT, FAR, 16, [CHEST, ANVIL]);
    const d = {
      processes: new ProcessManager(),
      settings: { get: ((k: string) => settings[k]) as never },
      inventory: { slots, window },
      elytra: (): ElytraState => elytraPieces({ slots, window }, [], { count: 1, inReach: false, known: [wearOf(ely(58))] }),
      level: () => 121,
      position: () => ({ ...FAR }),
      home: () => HOME_PT,
      homeArea: area,
      anvils: () => [],
      available: () => ({ loose: 0, boxes: 0, home: 260, homeInReach: false }),
      homeInReach: () => false,
      loaded: () => true,
      isDay: () => true,
      threat: () => undefined,
      cancel: () => undefined,
      idle: () => true,
      log: { ...silentLogger, info: (m: string) => logs.push(m) },
      now: () => now,
    } as unknown as RepairDeps;
    const c = new RepairController(d);
    const look = (): boolean => {
      now += 1000;
      return c.chore.wants();
    };
    return { c, look, logs };
  };

  it('only the spare due, 43 off: `repairSpares on (not here: ...)`, autoRepair says nothing of it (before: under autoRepair)', () => {
    const r = rig(false, 432);
    expect(r.look()).toBe(false);
    expect(r.look()).toBe(false);
    expect(r.c.chore.lastWhy).toBe('');
    expect((r.c.chore as unknown as { spareWhy?: string }).spareWhy).toBe(AWAY);
    const status = r.c.statusLine();
    expect(status).toContain(`repairSpares on (${AWAY})`);
    expect(status).not.toContain(`autoRepair off (${AWAY})`);
    expect(r.logs).toEqual([`repair chore: spares: ${AWAY}`]);
  });

  it('the elytra at hand due (autoRepair on, 60 uses): its `not here` stays under autoRepair', () => {
    const r = rig(true, 60);
    expect(r.look()).toBe(false);
    expect(r.c.chore.lastWhy).toBe(AWAY);
    expect(r.c.statusLine()).toContain(`autoRepair on (${AWAY})`);
    expect(r.logs).toEqual([`repair chore: ${AWAY}`]);
  });
});
