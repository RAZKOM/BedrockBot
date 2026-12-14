// Track RF18: Realm check round 18's faults (not the bow's), each as a rule for any world:
//   - F1: a portal is called mined out only from the portal's own area: an ore left for where the body happened to stand
//     is judged again from the portal first, and a portal's refusal ends after a while (RC18: `277 quartz ores within 24:
//     277 failed or left`, judged from a pocket 16 blocks off; the next trip dug 37 there; plain `!mend` refused the
//     portal until a restart with the text `(the last trip: 41 ores)`, the quartz that trip mined)
//   - F2: the instant preview's walks take the job's goal: the places beside a part from which the most of the parts
//     after it are in the server's reach (RC18: preview `about 290 blocks ... 68 s of it walking`, four walks; the job one
//     walk, 27.7 blocks cut short by a fight with every part then in reach, and 5.4 to step off part 20)
//   - F3: the mend job's end line pairs each piece with itself when two share a name (`netherite_pickaxe 1531 ->
//     2031/2031`: the other, full pickaxe read)
//   - F4: the Nether trip's line and the mend job's step line say one count (`+179 uses` and `+204 uses`)
//   - F5: a smelt cut short with items still in the furnace says what is left and keeps it as the bot's own furnace
//     output (5 copper ingots unaccounted: 29 waiting + 59 in, 83 taken, the connection lost)
// (the new exports are read off the modules, so on the base source each case fails for its own rule, not an import)
import { describe, expect, it } from 'vitest';
import { smeltLine } from '../../src/chat/commands-smelt.ts';
import { Cooker } from '../../src/skills/food/cook.ts';
import type { ProbeNav } from '../../src/skills/home/reach.ts';
import type { Box } from '../../src/skills/mine/quarry.ts';
import { NavGrid } from '../../src/skills/nav/index.ts';
import { cutParts, stageOrder } from '../../src/skills/operator/instant.ts';
import * as op from '../../src/skills/operator/operator.ts';
import { fuelValue } from '../../src/skills/food/finder.ts';
import { smeltableCounts, smeltedOf, smeltTicksOf } from '../../src/skills/food/smelt.ts';
import * as mendSkill from '../../src/skills/survival/mend.ts';
import type { MendPiece } from '../../src/skills/survival/mend.ts';
import * as trip from '../../src/tasks/nether-trip.ts';
import * as mendJob from '../../src/tasks/process/mend.ts';
import { MendJob, type MendJobDeps } from '../../src/tasks/process/mend.ts';
import { NetherTripProcess } from '../../src/tasks/process/nether-trip.ts';
import type { ContainerView, ItemStack, Vec3 } from '../../src/world/types.ts';
import { fakeTunnel, fill, info, item, k, runProcess, tripWorld } from './nether-fakes.ts';
import { flatGen } from './skills/genworld.ts';

// ---- F1 -----------------------------------------------------------------------------------------------------------------

/**
 * The trip's fake world on netherrack (x 6..24, y -66..-61, z 0..12) with a tunnel view: two open ores east of the portal
 * (the stay walks to them and ends 10 blocks off) and a buried one by the portal, west. From the east every tunnel to it
 * crosses ground the dig rules refuse (x 14..16) and every walk near it is unreachable (a pocket), from the portal it is
 * 3 blocks off.
 */
function awayTrip() {
  const w = tripWorld({ ores: [], oreUses: true });
  fill(w.fw, { x: 6, y: -66, z: 0 }, { x: 24, y: -61, z: 12 });
  const open: Vec3[] = [
    { x: 14, y: -60, z: 8 },
    { x: 20, y: -60, z: 10 },
  ];
  const buried = { x: 8, y: -62, z: 2 };
  for (const p of [...open, buried]) w.fw.blocks.set(k(p), info('quartz_ore', {}, true));
  const tw = fakeTunnel(w.fw);
  w.deps.tunnel = { ...tw, breakRule: (p) => (p.x >= 14 && p.x <= 16 && p.y < -60 ? 'protected' : tw.breakRule(p)) };
  w.deps.place = (p) => {
    w.fw.blocks.set(k(p), info('netherrack', {}, true));
    return Promise.resolve({ ok: true });
  };
  w.deps.throwaways = () => 32;
  const goto = w.deps.mover.goto.bind(w.deps.mover);
  const walks: string[] = [];
  let portalWalk = true;
  w.deps.mover.goto = (goal, o) => {
    const g = goal as { type: string; p?: Vec3; r?: number };
    if (w.fw.self.dimension === 1 && g.type === 'near' && g.p) {
      walks.push(`${g.p.x} ${g.p.y} ${g.p.z} r${g.r ?? 0} from x ${Math.floor(w.pos.x)}`);
      // a walk near the buried ore from the east: unreachable (the pocket the stay ended in)
      if (g.p.x === buried.x && g.p.z === buried.z && w.pos.x > 13) return Promise.resolve({ ok: false, reason: 'unreachable' });
      // the walk back to the portal's area (a test's choice: none)
      if (!portalWalk && g.p.x < 13) return Promise.resolve({ ok: false, reason: 'unreachable' });
      if (g.p.y < -60) return goto({ ...goal, p: { ...g.p, y: -60 } } as typeof goal, o);
    }
    return goto(goal, o);
  };
  const logs: string[] = [];
  const put = (m: string): void => void logs.push(m);
  w.deps.log = { debug: put, info: put, warn: put, error: put };
  return { ...w, open, buried, walks, logs, noPortalWalk: () => void (portalWalk = false) };
}

describe('F1: a portal is mined out only when the ores round it are gone or left from the portal\'s own area', () => {
  it('an ore left from 10 blocks off is judged again from the portal and mined (before: left, the portal called mined out)', async () => {
    const w = awayTrip();
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(w.logs.some((l) => /quartz at 8 -62 2 left .*from where I stood/.test(l))).toBe(true);
    expect(w.logs.some((l) => /1 ore left from where I stood \(20 -60 9, \d+ blocks from the portal\): back to the portal/.test(l))).toBe(true);
    expect(w.fw.blocks.get(k(w.buried))).toBeUndefined();
    expect(r.quartz).toBe(3);
    expect(r.minedOut).toBe(true);
    expect(r.why).toBe(`no more quartz within ${24} blocks of the portal`);
    expect(w.fw.self.dimension).toBe(0);
  });

  it('no way back to the portal\'s area: the ore stays left and the portal is not mined out (before: mined out)', async () => {
    const w = awayTrip();
    w.noPortalWalk();
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(w.fw.blocks.get(k(w.buried))?.name).toBe('quartz_ore');
    expect(r.quartz).toBe(2);
    expect(r.minedOut).toBe(false);
    expect(r.why).toBe('no more quartz I could reach from where I stood (1 ore left away from the portal)');
    expect(w.logs.some((l) => l.includes('no ore left: 1 quartz ore within 24: 1 left from away from the portal'))).toBe(true);
  });

  it('an ore left from the portal\'s own area still counts: mined out (as before)', async () => {
    const w = awayTrip();
    // the buried ore refused from anywhere (its cell): left from the portal's area
    const tw = w.deps.tunnel!;
    w.deps.tunnel = { ...tw, breakRule: (p) => (p.x <= 9 && p.y < -60 ? 'protected' : tw.breakRule(p)) };
    // only the buried ore: the stay never leaves the portal's area
    for (const p of w.open) w.fw.blocks.set(k(p), info('netherrack', {}, true));
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(r.quartz).toBe(0);
    expect(r.minedOut).toBe(true);
    expect(w.logs.some((l) => l.includes('back to the portal to judge'))).toBe(false);
  });

  it("sourceRefusal: the refusal says the quartz the last trip mined and ends after NETHER_MINED_OUT_MS (before: `(the last trip: 41 ores)` until a restart)", () => {
    const ok = { gold: true, pickaxe: true, health: 20, food: 20 };
    const last = (agoMs: number) => ({ ...ok, last: { agoMs, mended: false, quartz: 41, minedOut: true } });
    expect(trip.sourceRefusal(last(3 * 60_000))).toBe('the last trip, 3 minutes ago, found no more quartz near the portal (it mined 41 quartz); offered again in 27 minutes');
    expect(trip.NETHER_MINED_OUT_MS).toBe(30 * 60_000);
    // after the bound the portal is offered again (its price set by its trips: portalPrice)
    expect(trip.sourceRefusal(last(31 * 60_000))).toBeUndefined();
    // a mined-out trip within NETHER_AGAIN_MS still says the mined-out words
    expect(trip.sourceRefusal(last(60_000))).toMatch(/^the last trip, 1 minute ago, found no more quartz/);
  });
});

// ---- F3 and F4 ------------------------------------------------------------------------------------------------------------

/** RC18's pieces: the damaged pickaxe (slot 3), the full one (slot 1), the worn chestplate and boots. */
function rc18Pieces(o: { a: number; b?: number; chest: number; boots: number; ident?: boolean }): MendPiece[] {
  const p = (name: string, where: MendPiece['where'], slot: number, left: number, max: number, ident?: string): MendPiece => ({ name, where, slot, left, max, mending: true, aside: false, wornOut: false, ...(ident ? { ident } : {}) });
  return [
    p('netherite_chestplate', 'worn', 1, o.chest, 592),
    p('netherite_boots', 'worn', 3, o.boots, 481),
    p('netherite_pickaxe', 'carried', 1, o.b ?? 2031, 2031, o.ident ? '9:3,26:1|0|' : undefined),
    p('netherite_pickaxe', 'carried', 3, o.a, 2031, o.ident ? '15:5,26:1|0|' : undefined),
  ];
}

describe('F3: the end line pairs each mended piece with itself when two share a name', () => {
  it('gainLine: the pickaxe at 1531 mended to 1822 beside a full one (before: `1531 -> 2031/2031`, the full one read)', () => {
    const before = rc18Pieces({ a: 1531, chest: 569, boots: 479 });
    const queue = mendSkill.mendQueue(before);
    const after = rc18Pieces({ a: 1822, chest: 592, boots: 481 });
    const line = (mendJob.gainLine as (b: MendPiece[], a: MendPiece[], all?: MendPiece[]) => string)(queue, after, before);
    expect(line).toBe('netherite_pickaxe 1531 -> 1822/2031, netherite_chestplate 569 -> 592/592, netherite_boots 479 -> 481/481');
    // the hand moved the mended one into slot 0 and the full one into its slot: their enchantments tell them apart
    const id = rc18Pieces({ a: 1531, chest: 569, boots: 479, ident: true });
    const moved = rc18Pieces({ a: 1822, chest: 592, boots: 481, ident: true }).map((q) => (q.name !== 'netherite_pickaxe' ? q : { ...q, slot: q.slot === 3 ? 1 : 3 }));
    expect((mendJob.gainLine as (b: MendPiece[], a: MendPiece[], all?: MendPiece[]) => string)(mendSkill.mendQueue(id), moved, id)).toMatch(/^netherite_pickaxe 1531 -> 1822\/2031/);
  });

  it('gearPieces: a piece carries its enchantments, prior work and given name as its identity', () => {
    const inv = {
      slots: [item('netherite_pickaxe', 1, { damage: 500, enchants: [{ id: 26, lvl: 1 }, { id: 15, lvl: 5 }] }), item('netherite_pickaxe', 1, { enchants: [{ id: 26, lvl: 1 }, { id: 9, lvl: 3 }], repairCost: 3 })],
      selected: 5,
      window: () => undefined,
    };
    const ps = mendSkill.gearPieces(inv, 4, 0.25) as (MendPiece & { ident?: string })[];
    expect(ps.map((q) => q.ident)).toEqual(['15:5,26:1|0|', '9:3,26:1|3|']);
  });

  it('the mend job\'s end line after a Nether trip with two pickaxes: the damaged one\'s change (before: the full one read)', async () => {
    let state = { a: 1531, chest: 569, boots: 479 };
    let now = 0;
    const log: string[] = [];
    const d: MendJobDeps = {
      // (the full pickaxe first in the inventory, as on the Realm)
      pieces: () => rc18Pieces(state),
      hand: { want: undefined, job: false },
      furnaces: () => [],
      collect: () => Promise.resolve(0),
      carried: () => new Map(),
      rawFood: () => 0,
      fuelItems: () => 0,
      home: () => new Map(),
      withdraw: () => Promise.resolve(0),
      ore: () => undefined,
      run: () => Promise.resolve(undefined),
      now: () => now,
      log: { info: (m: string) => log.push(m) },
      netherSource: () => ({ portal: { x: 100, y: 64, z: 0 }, walk: 60 }),
      nether: () => {
        state = { a: 1710, chest: 592, boots: 481 };
        now += 5 * 60_000;
        return Promise.resolve({ n: 41, why: 'mend nether: +204 uses (netherite_pickaxe +179, netherite_chestplate +23, netherite_boots +2), 41 quartz', uses: 204, usesLine: '+204 uses (netherite_pickaxe +179, netherite_chestplate +23, netherite_boots +2)' });
      },
    };
    const r = await new MendJob(d, 'netherite_pickaxe', 6).run();
    expect(r.line).toMatch(/^mend: netherite_pickaxe 1531 -> 1710\/2031/);
    // F4: the step line says the trip's own count and words
    expect(log).toContain('mend: went to the Nether for quartz (41 mined): +204 uses (netherite_pickaxe +179, netherite_chestplate +23, netherite_boots +2)');
  });
});

describe('F4: the trip says every piece\'s uses, one count with the mend job', () => {
  it('a trip mending the elytra while the worn chestplate takes orbs too: `+N uses (elytra +a, netherite_chestplate +b)` and usesAll N (before: `elytra +a uses`)', async () => {
    const w = tripWorld();
    let chest = 500;
    const pieces = w.deps.pieces.bind(w.deps);
    w.deps.pieces = () => [...pieces(), { name: 'netherite_chestplate', where: 'worn', slot: 1, left: chest, max: 592, mending: true, aside: false, wornOut: false }];
    const dig = w.deps.dig.bind(w.deps);
    w.deps.dig = async (p) => {
      const r = await dig(p);
      chest = Math.min(592, chest + 3);
      return r;
    };
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(r.quartz).toBe(3);
    const rr = r as typeof r & { usesAll?: number; usesLine?: string };
    expect(rr.uses).toBe(21);
    expect(rr.usesAll).toBe(30);
    expect(rr.usesLine).toBe('+30 uses (elytra +21, netherite_chestplate +9)');
    expect(r.line).toMatch(/^mend nether: \+30 uses \(elytra \+21, netherite_chestplate \+9\), 3 quartz/);
  });
});

// ---- F5 -----------------------------------------------------------------------------------------------------------------

/** rf17.test.ts's fake furnace (one furnace, the bot's window 0, the requests answered), with a lost connection at `lostAt`. */
function furnace(inv: (ItemStack | null)[], fslots: (ItemStack | null)[], lostAt?: number) {
  const fpos = { x: 3, y: -60, z: 0 };
  const windows = new Map<number, (ItemStack | null)[]>([[0, inv]]);
  const listeners = new Map<string, ((p: Record<string, unknown>) => void)[]>();
  const openFns = new Set<(c: { id: number; type: string; pos: Vec3 }) => void>();
  const closeFns = new Set<(id: number, s: boolean) => void>();
  let progress = 0;
  let fuelLeft = 0;
  let nextStack = 100;
  let tick = 0;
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
        const a = r.actions[0]! as { count: number; source: { slot_type: { container_id: string }; slot: number }; destination: { slot_type: { container_id: string }; slot: number } };
        const [sw, ss] = slotOf(a.source);
        const [dw, ds] = slotOf(a.destination);
        const src = windows.get(sw)?.[ss];
        const dst = windows.get(dw)?.[ds];
        if (!src || src.count < a.count) return respond(r.request_id, false);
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
        // the connection lost: the world's windows go (the furnace's with them); the container model keeps its open one
        if (lostAt !== undefined && tick === lostAt) windows.delete(2);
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
  const logs: string[] = [];
  const put = (m: string): void => void logs.push(m);
  const cooker = new Cooker({ source, loop, world, containers, mover: { goto: () => Promise.resolve({ ok: true }) }, home: () => undefined, log: { debug: put, info: put, warn: put, error: put } } as unknown as ConstructorParameters<typeof Cooker>[0]);
  return { cooker, logs, furnace: () => fslots };
}

describe('F5: a smelt cut short says what is left in the furnace and keeps it', () => {
  const pad = (xs: (ItemStack | null)[]): (ItemStack | null)[] => [...xs, ...Array.from({ length: 36 - xs.length }, () => null)];
  const stack = (name: string, count: number, stackId: number): ItemStack => ({ name, networkId: 1, count, metadata: 0, stackId });

  it("RC18: 29 ingots waiting, 59 raw copper in, the connection lost 40 s before the end: `interrupted`, what was left said and returned (before: `done`, 5 unaccounted)", async () => {
    const inv = pad([stack('raw_copper', 59, 2), stack('coal', 8, 3)]);
    const per = smeltTicksOf('furnace');
    const f = furnace(inv, [null, null, stack('copper_ingot', 29, 9)], 59 * per - 4 * per);
    // (Track SB2: the 29 ingots are the bot's own output, its furnace gone back to: `at`)
    const r = await f.cooker.cook({ inputs: (slots) => smeltableCounts(slots, ['copper_ingot']), at: { x: 3, y: -60, z: 0 } }, () => false);
    const taken = inv.filter((s) => s?.name === 'copper_ingot').reduce((a, s) => a + s!.count, 0);
    expect(r.reason).toBe('interrupted');
    const left = (r as typeof r & { leftIn?: { input?: { name: string; count: number }; output?: { name: string; count: number } } }).leftIn;
    expect(left).toBeDefined();
    // every item accounted for: taken + left in the input + left in the output = 29 + 59
    expect(taken + (left!.input?.count ?? 0) + (left!.output?.count ?? 0)).toBe(88);
    // (the last look before the window went: the input about 4 items' time from its end)
    expect(left!.input?.name).toBe('raw_copper');
    expect(left!.input!.count).toBeGreaterThanOrEqual(4);
    expect(left!.input!.count).toBeLessThanOrEqual(6);
    expect(f.logs.some((l) => /^cook: left in the furnace at 3 -60 0 \(interrupted\): \d+ raw_copper not smelted(, \d+ copper_ingot not taken)?$/.test(l))).toBe(true);
  });

  it("the smelt's line says what is left in the furnace (before: `smelted 83 copper_ingot ... (585 s, fuel 8 coal)`)", () => {
    const cook = { ok: false, reason: 'interrupted' as const, cooked: { copper_ingot: 83 }, fuel: { coal: 8 }, furnace: { x: 341, y: 57, z: -54 }, block: 'furnace', ticks: 11_700, leftIn: { input: { name: 'raw_copper', count: 3 }, output: { name: 'copper_ingot', count: 2 } } };
    expect(smeltLine({ ok: false, reason: 'interrupted', crafted: false, cook })).toBe('smelt: interrupted (smelted 83 copper_ingot first) in the furnace at 341 57 -54; left in the furnace: 3 raw_copper, 2 copper_ingot (the next !mend takes it)');
  });

  it('a smelt run to its end leaves nothing and says nothing of it', async () => {
    const inv = pad([stack('raw_copper', 5, 2), stack('coal', 8, 3)]);
    const f = furnace(inv, [null, null, null]);
    const r = await f.cooker.cook({ inputs: (slots) => smeltableCounts(slots, ['copper_ingot']) }, () => false);
    expect(r).toMatchObject({ ok: true, reason: 'done', cooked: { copper_ingot: 5 } });
    expect((r as typeof r & { leftIn?: unknown }).leftIn).toBeUndefined();
    expect(f.logs.some((l) => l.includes('left in the furnace'))).toBe(false);
  });
});

// ---- F2 -----------------------------------------------------------------------------------------------------------------

describe("F2: the preview's walks go where the job's walk goes, within 2x of the real walks", () => {
  // RC17's and RC18's castle (the file at 2300 64 3033, 60 x 51 x 78, 20 parts) moved by whole chunks (-2304, -3024) as
  // in rf17.test.ts, each part's box as the runs saved it, in the order the job sent them; the bot at 2330.5 63 3026.5
  // (a /tp) for the preview and the run both times; the server's reach 4.12 chunks (sqrt 17)
  const DX = 2304;
  const DZ = 3024;
  const F = -60;
  const boxOf = (x0: number, z0: number, x1: number, z1: number): Box => ({ min: { x: x0 - DX, y: -60, z: z0 - DZ }, max: { x: x1 - DX, y: -10, z: z1 - DZ } });
  const whole = boxOf(2300, 3033, 2359, 3110);
  const saved: Record<number, Box> = {
    4: boxOf(2300, 3083, 2314, 3087),
    6: boxOf(2323, 3096, 2329, 3110),
    7: boxOf(2315, 3081, 2329, 3095),
    8: boxOf(2320, 3065, 2329, 3080),
    9: boxOf(2328, 3049, 2329, 3064),
    10: boxOf(2323, 3033, 2329, 3048),
    11: boxOf(2330, 3033, 2344, 3048),
    12: boxOf(2330, 3049, 2344, 3064),
    13: boxOf(2330, 3065, 2344, 3080),
    14: boxOf(2330, 3081, 2344, 3095),
    15: boxOf(2330, 3096, 2344, 3110),
    16: boxOf(2345, 3096, 2359, 3109),
    17: boxOf(2345, 3081, 2358, 3095),
    18: boxOf(2345, 3065, 2359, 3080),
    19: boxOf(2345, 3049, 2359, 3064),
    20: boxOf(2345, 3034, 2359, 3048),
  };
  const order = stageOrder(cutParts(whole)).flatMap(([i, kk]) => (kk === 0 && saved[i + 1] ? [saved[i + 1]!] : []));
  const from = { x: 2330.5 - DX, y: F, z: 3026.5 - DZ };
  const reach = Math.sqrt(17);
  /**
   * RC17: flat ground. RC18: a ridge on the way east (x 40..41, 3 high, z -10..33) whose length is set so the planned walk
   * east is the 60.8 blocks the job walked there from the same start on the Realm (RC17), while the west's 55 blocks
   * are the cheaper plan, as the Realm's preview found the west cheaper.
   */
  const nav = (ridge: boolean): ProbeNav => {
    const g = flatGen({ x: -48, y: -64, z: -32 }, { x: 160, y: 24, z: 144 });
    if (ridge) g.fill({ x: 40, y: -60, z: -10 }, { x: 41, y: -58, z: 33 }, 'stone');
    return { grid: new NavGrid(g), planOptions: () => ({}) };
  };
  const preview = async (ridge: boolean): Promise<{ blocks: number; legs: string[] }> => {
    const legs: string[] = [];
    const blocks = await op.walkBlocks(order, whole, from, op.probeLeg(nav(ridge), whole), reach, legs);
    return { blocks, legs };
  };

  it('walkGoals: of the places east and west of the site (54 and 55 blocks off) the east, from which every later part is in reach', () => {
    const goals = (op as unknown as { walkGoals: (b: Box, w: Box, f: { x: number; z: number }, l: Box[], r: number) => { x: number; z: number }[] }).walkGoals(order[1]!, whole, from, order.slice(2), reach);
    expect(goals.length).toBeGreaterThan(0);
    for (const g of goals) {
      expect(g.x).toBeGreaterThan(55);
      expect(order.slice(2).every((b) => op.boxInReach(b, { x: g.x + 0.5, z: g.z + 0.5 }, reach))).toBe(true);
    }
  });

  it('RC18: the preview makes the one walk east, within 2x of the 33.1 blocks walked (before: west, then 3 more walks)', async () => {
    const r = await preview(true);
    expect(r.legs).toHaveLength(1);
    expect(r.legs[0]).toMatch(/^to 5[79] 47: /);
    expect(r.blocks).toBeLessThanOrEqual(2 * 33.1);
    expect(r.blocks).toBeGreaterThanOrEqual(33.1 / 2);
  });

  it('RC17: the preview within 2x of the 60.8 blocks walked (as RF17 made it)', async () => {
    const r = await preview(false);
    expect(r.legs).toHaveLength(1);
    expect(r.blocks).toBeLessThanOrEqual(2 * 60.8);
    expect(r.blocks).toBeGreaterThanOrEqual(60.8 / 2);
  });
});
