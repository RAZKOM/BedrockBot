// Track RF17: Realm check round 17's faults (not the bow's), each as a rule for any world:
//   - F1: one golden armour piece carried stays with the bot (the Nether trip wears it) though the home chests hold
//     golden armour (`!unload` threw the trip's golden helmet away twice, 6 golden helmets at home), and the trip takes
//     one out of the chests at home when it carries none
//   - F2: the instant preview's walks follow the job's: each walk with the walls of the parts sent before it up and no
//     other (RC17: preview `77 s of it walking`, the job one walk of 60.8 blocks in 13.2 s)
//   - F3: a typed `!mend` says in one log line what it chose and over which offers (it chose the Nether trip with no
//     reason anywhere)
//   - F4: the mend ledger counts each use once: what the pieces' own use wore off in the window is said beside what the
//     orbs mended (`pickaxe +358 uses` for a pickaxe that went 1691 -> 1917 while its digs wore 132 off)
//   - F5: a `!mend` smelt pays as it goes and takes all of its output (58 raw copper ran 581 s with nothing mended until
//     the end, and the end's take left 12 ingots in the furnace: the take stopped at the carried stack's room)
// (the new exports are read off the modules, so on the base source each case fails for its own rule, not an import)
import { describe, expect, it } from 'vitest';
import { Cooker } from '../../src/skills/food/cook.ts';
import { fuelValue } from '../../src/skills/food/finder.ts';
import { smeltableCounts, smeltedOf, smeltTicksOf } from '../../src/skills/food/smelt.ts';
import type { ProbeNav } from '../../src/skills/home/reach.ts';
import { gearKept } from '../../src/skills/home/unloader.ts';
import { chestJunk, junkOf } from '../../src/skills/inventory/junk.ts';
import { NavGrid } from '../../src/skills/nav/index.ts';
import { cutParts, stageOrder } from '../../src/skills/operator/instant.ts';
import * as op from '../../src/skills/operator/operator.ts';
import type { Box } from '../../src/skills/mine/quarry.ts';
import * as ledger from '../../src/tasks/mend-ledger.ts';
import * as trip from '../../src/tasks/nether-trip.ts';
import { MendJob, type MendJobDeps } from '../../src/tasks/process/mend.ts';
import { NetherTripProcess, type NetherTripDeps } from '../../src/tasks/process/nether-trip.ts';
import type { ContainerView, ItemStack, Vec3 } from '../../src/world/types.ts';
import { item, runProcess, tripWorld } from './nether-fakes.ts';
import { flatGen } from './skills/genworld.ts';

const boxOf = (x0: number, z0: number, x1: number, z1: number, y0 = -60, y1 = -10): Box => ({ min: { x: x0, y: y0, z: z0 }, max: { x: x1, y: y1, z: z1 } });

describe("F2: the preview's walks are the job's, with only what is built before each walk up", () => {
  // RC17's castle (the file at 2300 64 3033, 60 x 51 x 78, 20 parts) moved by whole chunks (-2304, -3024: the chunk
  // distances stay as they were) onto flat ground; each part's box as the run saved it (bbundo_42_1 .. _16), in the order
  // the job sent them; the bot at 2330.5 63 3026.5 (after a /tp) when it previewed and ran; the server's reach 4.12 chunks
  type Leg = op.WalkLeg;
  const wb = op.walkBlocks as unknown as (b: readonly Box[], w: Box, f: { x: number; z: number; y?: number }, leg: Leg | undefined, reach: number, legs?: string[]) => Promise<number>;
  const DX = 2304;
  const DZ = 3024;
  const F = -60;
  const at = (x0: number, z0: number, x1: number, z1: number): Box => boxOf(x0 - DX, z0 - DZ, x1 - DX, z1 - DZ);
  const whole = at(2300, 3033, 2359, 3110);
  const saved: Record<number, Box> = {
    4: at(2300, 3083, 2314, 3087),
    6: at(2323, 3096, 2329, 3110),
    7: at(2315, 3081, 2329, 3095),
    8: at(2320, 3065, 2329, 3080),
    9: at(2328, 3049, 2329, 3064),
    10: at(2323, 3033, 2329, 3048),
    11: at(2330, 3033, 2344, 3048),
    12: at(2330, 3049, 2344, 3064),
    13: at(2330, 3065, 2344, 3080),
    14: at(2330, 3081, 2344, 3095),
    15: at(2330, 3096, 2344, 3110),
    16: at(2345, 3096, 2359, 3109),
    17: at(2345, 3081, 2358, 3095),
    18: at(2345, 3065, 2359, 3080),
    19: at(2345, 3049, 2359, 3064),
    20: at(2345, 3034, 2359, 3048),
  };
  const order = stageOrder(cutParts(whole)).flatMap(([i, k]) => (k === 0 && saved[i + 1] ? [saved[i + 1]!] : []));
  const from = { x: 2330.5 - DX, y: F, z: 3026.5 - DZ };
  const reach = Math.sqrt(17);
  const nav = (): ProbeNav => ({ grid: new NavGrid(flatGen({ x: -48, y: -64, z: -32 }, { x: 160, y: 24, z: 144 })), planOptions: () => ({}) });

  it('the job sent part 4 from where it stood, walked once for part 6 (60.8 blocks, 13.2 s), and every other part was then in reach', () => {
    expect(order).toHaveLength(16);
    expect(op.boxInReach(order[0]!, from, reach)).toBe(true);
    expect(op.boxInReach(order[1]!, from, reach)).toBe(false);
    // from where the walk ended (2361.49 63 3071.65) every part after it is in reach
    const end = { x: 2361.49 - DX, z: 3071.65 - DZ };
    expect(order.slice(2).every((b) => op.boxInReach(b, end, reach))).toBe(true);
  });

  it('the preview: one walk across the site, within a quarter of the 13.2 s (before: round the whole build ring)', async () => {
    const legs: string[] = [];
    const blocks = await wb(order, whole, from, op.probeLeg(nav(), whole), reach, legs);
    expect(legs).toHaveLength(1);
    const s = blocks / op.WALK_BLOCKS_PER_S;
    expect(s).toBeGreaterThan(13.2 * 0.75);
    expect(s).toBeLessThan(13.2 * 1.25);
    // the walk the job's walk took: to the place east of the site by the middle
    expect(legs[0]).toMatch(/^to 57 47: /);
  });

  it('a walk is priced round the parts built before it, and round the whole build only when nothing says what is built', async () => {
    const leg: Leg = op.probeLeg(nav(), whole);
    const stands = op.nearStands(order[1]!, whole, from).map((c) => ({ x: c.x + 0.5, z: c.z + 0.5 }));
    const across = await leg(from, stands, false, [order[0]!]);
    // RF15's rule (the whole build's ring, the caller giving nothing): round the site, about 14 blocks more
    const ring = await leg(from, stands, false);
    // the east half built (x 2330 and on, up to z 3080): the walk keeps off it, to the place on the west side
    const built = await leg(from, stands, false, order.filter((b) => b.min.x >= 2330 - DX && b.max.z <= 3080 - DZ));
    expect(across).toBeDefined();
    expect(across!.to.x).toBeGreaterThan(55);
    expect(ring!.blocks).toBeGreaterThan(across!.blocks + 10);
    expect(built!.to.x).toBeLessThan(0);
  });
});

describe('F1: the golden piece the Nether trip wears stays carried, and the trip takes one from home when none is', () => {
  const tx = trip as unknown as { goldFetch?: (home: Readonly<Record<string, number>>, worn: readonly (ItemStack | null)[]) => string | undefined };
  const netherite = ['netherite_helmet', 'netherite_chestplate', 'netherite_leggings', 'netherite_boots'];
  const carried = [
    { slot: 4, name: 'golden_helmet', count: 1 },
    { slot: 7, name: 'carrot', count: 54 },
  ];

  it('!unload: the carried golden helmet is no junk though the home chests hold 6 (before: thrown away, twice on the Realm)', () => {
    expect(junkOf(carried, { worn: netherite, stored: { golden_helmet: 6, golden_chestplate: 3 } })).toEqual([]);
    // in a carried box too
    expect(junkOf(carried, { worn: netherite, boxed: { golden_boots: 1 } })).toEqual([]);
    // the unload's keep: kept, as before
    expect(gearKept(carried, netherite).has(4)).toBe(true);
    // one only: a second carried golden piece is spare (the least armour lost kept: the helmet)
    const two = [...carried, { slot: 8, name: 'golden_boots', count: 1 }];
    expect(junkOf(two, { worn: netherite, stored: { golden_helmet: 6 } }).map((p) => p.name)).toEqual(['golden_boots']);
    // a golden piece worn: the carried one is spare as before
    expect(junkOf(carried, { worn: ['golden_helmet', ...netherite.slice(1)], stored: { golden_helmet: 6 } }).map((p) => p.name)).toEqual(['golden_helmet']);
  });

  it('!unload junk in the chests: a chest keeps one golden piece only while none is carried and no other chest holds one (as before)', () => {
    const chest = [{ slot: 0, name: 'golden_helmet', count: 1 }, { slot: 1, name: 'golden_helmet', count: 1 }];
    // nothing carried, another chest holds golden armour: both spare (the one kept is elsewhere)
    expect(chestJunk(chest, [], { worn: netherite, stored: { golden_chestplate: 3 } }).map((p) => p.slot)).toEqual([0, 1]);
    // nothing anywhere else: one kept
    expect(chestJunk(chest, [], { worn: netherite }).map((p) => p.slot)).toEqual([1]);
    // one carried: both in the chest spare
    expect(chestJunk(chest, carried, { worn: netherite }).map((p) => p.slot)).toEqual([0, 1]);
  });

  it('goldFetch: the golden piece in the chests at home that costs the least armour where it goes on', () => {
    expect(tx.goldFetch).toBeTypeOf('function');
    const worn = netherite.map((n) => item(n));
    expect(tx.goldFetch!({ golden_helmet: 6, golden_chestplate: 3 }, worn)).toBe('golden_helmet');
    expect(tx.goldFetch!({ golden_chestplate: 3, golden_boots: 1 }, worn)).toBe('golden_boots');
    expect(tx.goldFetch!({ golden_sword: 1 }, worn)).toBeUndefined();
    expect(tx.goldFetch!({}, worn)).toBeUndefined();
  });

  it('the trip with no golden piece carried takes one out of the chests at home and wears it (before: refused)', async () => {
    const w = tripWorld({ gold: false });
    const fetched: string[] = [];
    const d = w.deps as NetherTripDeps & { goldHome?: () => Record<string, number>; fetchGold?: (name: string) => Promise<boolean> };
    d.goldHome = () => ({ golden_chestplate: 3, golden_helmet: 6 });
    d.fetchGold = (name) => {
      fetched.push(name);
      w.slots[6] = item(name);
      return Promise.resolve(true);
    };
    const r = await runProcess(new NetherTripProcess(d, { minutes: 3 }), w.tickFns);
    expect(r.refused).toBeUndefined();
    expect(r.ok).toBe(true);
    expect(fetched).toEqual(['golden_helmet']);
    expect(w.s.wears[0]).toBe('golden_helmet pinned');
    // none at home either: refused before anything moves, as before
    const v = tripWorld({ gold: false });
    const e = v.deps as NetherTripDeps & { goldHome?: () => Record<string, number>; fetchGold?: (name: string) => Promise<boolean> };
    e.goldHome = () => ({});
    e.fetchGold = () => Promise.resolve(false);
    const q = await runProcess(new NetherTripProcess(e, { minutes: 3 }), v.tickFns);
    expect(q.refused).toBe(true);
    expect(v.gotos).toHaveLength(0);
  });
});

/** A typed `!mend` job over fakes (rf9.test.ts's shape): raw copper at home mends 1.4 uses an item smelted. */
function mendDeps(o: { left?: number; nether?: boolean; home?: Record<string, number>; gain?: number }) {
  let left = o.left ?? 300;
  let now = 0;
  const carried = new Map<string, number>();
  const log: string[] = [];
  const ran: { cmd: string; items: number }[] = [];
  const d: MendJobDeps = {
    pieces: () => [{ name: 'netherite_pickaxe', where: 'carried', slot: 0, left, max: 2031, mending: true, aside: false, wornOut: false }],
    hand: { want: undefined, job: false },
    furnaces: () => [],
    collect: () => Promise.resolve(0),
    carried: () => carried,
    rawFood: () => 0,
    fuelItems: () => 64,
    home: () => new Map(Object.entries(o.home ?? {})),
    withdraw: (name, n) => {
      carried.set(name, (carried.get(name) ?? 0) + n);
      return Promise.resolve(n);
    },
    ore: () => undefined,
    run: (cmd, _name, _ms, aborted) => {
      const n = Number(cmd.split(' ')[2]);
      let items = 0;
      // each item smelted and taken: 1.4 uses (`gain`: more, other orbs mending too), the job's stop asked before each
      for (; items < n; items++) {
        if (aborted()) break;
        left = Math.min(2031, left + (o.gain ?? 1.4));
        now += 10_000;
      }
      carried.set('raw_copper', (carried.get('raw_copper') ?? 0) - items);
      carried.set('copper_ingot', (carried.get('copper_ingot') ?? 0) + items);
      ran.push({ cmd, items });
      return Promise.resolve(items < n ? 'smelt: interrupted' : `smelted ${items} copper_ingot`);
    },
    now: () => now,
    log: { info: (m: string) => log.push(m) },
    ...(o.nether
      ? {
          netherSource: () => ({ portal: { x: 100, y: 64, z: 0 }, walk: 60 }),
          nether: () => {
            left = 2031;
            return Promise.resolve({ n: 27, why: 'mended' });
          },
        }
      : {}),
  };
  return { d, log, ran, left: () => left };
}

describe('F3: a typed !mend says what it chose and over which offers, in one log line', () => {
  it('the Nether trip chosen over a smelt from home: the line names both, with the rates (before: no line)', async () => {
    const j = mendDeps({ left: 1917, nether: true, home: { raw_copper: 87 } });
    const r = await new MendJob(j.d, undefined, 15).run();
    expect(r.why).toBe('every Mending piece is mended');
    const lines = j.log.filter((l) => l.startsWith('mend: chose '));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^mend: chose a trip to the Nether for quartz \(the portal 60 blocks off\) for 57 points: the fastest offer, [\d.]+ points a minute; offers: smelting \d+ raw_copper from the chests at home \([\d.]+ points a minute\)$/);
  });

  it('a smelt from home chosen by a typed job: its order said', async () => {
    const j = mendDeps({ left: 2003, home: { raw_copper: 87 } });
    await new MendJob(j.d, undefined, 15).run();
    const lines = j.log.filter((l) => l.startsWith('mend: chose '));
    expect(lines[0]).toMatch(/^mend: chose smelting 20 raw_copper from the chests at home for 14 points: the first source at hand in the order of a typed !mend, [\d.]+ points a minute; no other offer$/);
  });
});

describe('F4: the mend ledger counts each use once', () => {
  const me = { x: 0, y: 64, z: 0 };
  it('a pickaxe mended 20 uses while its digs wore 14 off: `+6 uses (20 mended, 14 worn)`, its real change (before: `+20 uses`)', () => {
    const l = new ledger.MendLedger();
    let now = 1_000_000;
    let left = 1691;
    let orbs: { id: bigint; pos: Vec3 }[] = [];
    const tick = (): void => {
      now += 50;
      l.tick({ now, xp: 0, pieces: [{ name: 'netherite_pickaxe', left }], orbs, me, state: () => 'held' });
    };
    tick();
    const from = now;
    // ten ores: each dig wears 1 (and the netherrack before it 1 more for four of them), each ore's orb mends 2
    for (let i = 0; i < 10; i++) {
      left -= i < 4 ? 2 : 1;
      tick();
      const id = BigInt(i + 1);
      orbs = [{ id, pos: { x: 1, y: 64, z: 0 } }];
      tick();
      orbs = [];
      l.orbGone(id, { x: 0.5, y: 64.5, z: 0 }, me, now);
      left += 2;
      tick();
    }
    const s = l.summary(from) as ledger.LedgerSummary & { worn?: Map<string, number> };
    expect(left - 1691).toBe(6);
    expect(s.uses.get('pickaxe')).toBe(20);
    expect(s.worn?.get('pickaxe')).toBe(14);
    expect(ledger.ledgerLine(s)).toBe('pickaxe +6 uses (20 mended, 14 worn)');
  });
});

/** smelt.test.ts's fake furnace, cut down: one furnace, the bot's inventory window 0, the cooker's requests answered. */
function furnace(inv: (ItemStack | null)[]) {
  const fpos = { x: 3, y: -60, z: 0 };
  const windows = new Map<number, (ItemStack | null)[]>([[0, inv]]);
  const sent: string[] = [];
  const listeners = new Map<string, ((p: Record<string, unknown>) => void)[]>();
  const openFns = new Set<(c: { id: number; type: string; pos: Vec3 }) => void>();
  const closeFns = new Set<(id: number, s: boolean) => void>();
  const fslots: (ItemStack | null)[] = [null, null, null];
  let progress = 0;
  let fuelLeft = 0;
  let nextStack = 100;
  let tick = 0;
  const takes: number[] = [];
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
        windows.set(2, fslots);
        containers.open = { id: 2, type: 'furnace', pos: fpos };
        for (const f of [...openFns]) f(containers.open);
      } else if (name === 'item_stack_request') {
        const r = (p.requests as { request_id: number; actions: Record<string, unknown>[] }[])[0]!;
        const a = r.actions[0]! as { type_id: string; count: number; source: { slot_type: { container_id: string }; slot: number }; destination: { slot_type: { container_id: string }; slot: number } };
        const [sw, ss] = slotOf(a.source);
        const [dw, ds] = slotOf(a.destination);
        const src = windows.get(sw)![ss];
        const dst = windows.get(dw)![ds];
        if (!src || src.count < a.count) return respond(r.request_id, false);
        sent.push(`${a.type_id} ${a.count} ${a.source.slot_type.container_id} -> ${a.destination.slot_type.container_id}:${a.destination.slot}`);
        if (a.source.slot_type.container_id === 'furnace_output') takes.push(tick);
        windows.get(sw)![ss] = src.count === a.count ? null : { ...src, count: src.count - a.count };
        const prevDst = dst?.name === src.name ? Math.max(0, dst.count - a.count) : 0;
        windows.get(dw)![ds] = { ...src, count: prevDst + a.count, stackId: nextStack++ };
        respond(r.request_id, true);
      }
    },
  };
  const per = smeltTicksOf('furnace');
  const world = {
    blockAt: (p: Vec3) => (p.x === fpos.x && p.y === fpos.y && p.z === fpos.z ? { name: fuelLeft > 0 ? 'lit_furnace' : 'furnace', stateId: 0, states: {}, hardness: 3.5, solid: true, boxes: [] } : undefined),
    find: (_pred: unknown, o: { origin: Vec3; radius: number }) => (Math.hypot(fpos.x - o.origin.x, fpos.z - o.origin.z) <= o.radius ? [fpos] : []),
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
      const f = fslots;
      for (let i = 0; i < n; i++) {
        tick++;
        const input = f[0];
        if (!input) continue;
        if (fuelLeft <= 0 && f[1]) {
          fuelLeft = fuelValue(f[1].name) * per;
          f[1] = f[1].count > 1 ? { ...f[1], count: f[1].count - 1 } : null;
        }
        if (fuelLeft <= 0) continue;
        fuelLeft--;
        if (++progress >= per) {
          progress = 0;
          f[0] = input.count > 1 ? { ...input, count: input.count - 1 } : null;
          const out = f[2];
          f[2] = { name: smeltedOf(input.name)!, networkId: 2, metadata: 0, count: (out?.count ?? 0) + 1, stackId: out?.stackId ?? nextStack++ };
        }
      }
      return Promise.resolve();
    },
  };
  const cooker = new Cooker({ source, loop, world, containers, mover: { goto: () => Promise.resolve({ ok: true }) }, home: () => undefined } as unknown as ConstructorParameters<typeof Cooker>[0]);
  return { cooker, sent, takes, furnace: () => fslots };
}

describe('F5: a smelt pays as it goes and takes all its output', () => {
  const pad = (xs: (ItemStack | null)[]): (ItemStack | null)[] => [...xs, ...Array.from({ length: 36 - xs.length }, () => null)];
  const stack = (name: string, count: number, stackId: number): ItemStack => ({ name, networkId: 1, count, metadata: 0, stackId });

  it("RC17's 58 raw copper beside a carried stack of 18 ingots: all 58 taken (before: 46, 12 left in the furnace), and the output taken every minute (before: once, at the end)", async () => {
    const inv = pad([stack('copper_ingot', 18, 1), stack('raw_copper', 58, 2), stack('coal', 8, 3)]);
    const f = furnace(inv);
    const r = await f.cooker.cook({ inputs: (slots) => smeltableCounts(slots, ['copper_ingot']) }, () => false);
    expect(r).toMatchObject({ ok: true, reason: 'done', cooked: { copper_ingot: 58 } });
    expect(f.furnace()[2]).toBeNull();
    expect(inv.filter((s) => s?.name === 'copper_ingot').reduce((a, s) => a + s!.count, 0)).toBe(76);
    // 58 items, 11 600 ticks: a take every 1 200 ticks, the first after 1 200 at most
    expect(f.takes.length).toBeGreaterThanOrEqual(9);
    expect(f.takes[0]).toBeLessThanOrEqual(1300);
  });

  it('a mend step ends once the pieces have what the job wanted (before: the whole smelt waited out)', async () => {
    // 20 uses short: a smelt of 15 raw copper (ceil(10 / 0.7)); other orbs mend as well (2.8 uses an item in all), so
    // the pieces are mended after 8 items and the step ends there, not after 15
    const j = mendDeps({ left: 2011, home: { raw_copper: 87 }, gain: 2.8 });
    const r = await new MendJob(j.d, undefined, 15).run();
    expect(r.why).toBe('every Mending piece is mended');
    expect(j.ran).toHaveLength(1);
    expect(j.ran[0]!.cmd).toBe('smelt raw_copper 15');
    expect(j.ran[0]!.items).toBe(8);
    // a need larger than the step: the step runs whole
    const k = mendDeps({ left: 1931, home: { raw_copper: 87 } });
    await new MendJob(k.d, undefined, 15).run();
    expect(k.ran[0]!.items).toBe(Number(k.ran[0]!.cmd.split(' ')[2]));
  });
});
