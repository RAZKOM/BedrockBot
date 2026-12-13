// Track NQ2: the quartz trip digs to buried quartz (docs/dev/nether.md "Digging to quartz", decision 0041 addendum "Track
// NQ2"), and the five faults of Realm check 16 (RC16). The dig rules (netherDigRule, stepRule, lavaOpened), the drop the
// stay's walks may take (dropAllowance, stayCosts), the price of a trip from its portal's past trips (portalPrice), the
// trip on the fake world with a tunnel view (a buried ore dug to, an opening onto lava closed, the climb back up by a
// pillar), and RC16: the ground round the portal waited for, the very elytra parked fetched back, a golden piece never
// junk, `!mend nether pickaxe`, the uses of the piece only.
import { describe, expect, it, vi } from 'vitest';
import { Chat } from '../../src/chat/chat.ts';
import { Metrics } from '../../src/connection/metrics.ts';
import { RuntimeSettings, SETTINGS_VALUE_KEY } from '../../src/config/settings.ts';
import { silentLogger } from '../../src/log.ts';
import { gearKept, planUnload } from '../../src/skills/home/unloader.ts';
import { goldKept, mobGearJunk } from '../../src/skills/inventory/junk.ts';
import { mendQueue, pieceIs, turnPiece, type MendPiece } from '../../src/skills/survival/mend.ts';
import type { CommonTaskOptions, TaskContext } from '../../src/tasks/base.ts';
import { createMobility, type Mobility } from '../../src/tasks/mobility.ts';
import { WorldClock } from '../../src/tasks/night.ts';
import {
  addTrip,
  DROP_MAX,
  dropAllowance,
  FALL_OPEN,
  fallsInto,
  fallUnder,
  frontFloors,
  ghastCheck,
  groundMissing,
  lavaOpened,
  netherDigRule,
  netherOffer,
  netherPpm,
  portalPrice,
  sameStack,
  stackId,
  stayCosts,
  stepRule,
  Trail,
  XP_NETHER,
  type DigWorld,
} from '../../src/tasks/nether-trip.ts';
import { NETHER_TRIP, NetherTripProcess, ORE_TRIES, usesGained } from '../../src/tasks/process/nether-trip.ts';
import { afkTask, type WalkingTask } from '../../src/tasks/registry.ts';
import { RespawnController } from '../../src/tasks/respawn.ts';
import type { Vec3 } from '../../src/world/types.ts';
import { flush, setup as connSetup, TARGET } from './connection-fakes.ts';
import { fakeTunnel, fill, info, item, k, runProcess, tripWorld } from './nether-fakes.ts';

/** A dig world from a map of named cells; `air` elsewhere, `unloaded` cells undefined. */
function digWorld(cells: Record<string, string>, unloaded: string[] = []): DigWorld {
  return {
    blockAt: (p) => {
      const key = `${p.x},${p.y},${p.z}`;
      if (unloaded.includes(key)) return undefined;
      const n = cells[key] ?? 'air';
      return { name: n, boxes: /air|lava|water|fire/.test(n) ? [] : [[0, 0, 0, 1, 1, 1]] };
    },
  };
}

// ---- rule 1: the dig rules ---------------------------------------------------------------------------------------------

describe('rule 1: no dig beside a liquid or under a block that falls; no step into a cell with an open fall below', () => {
  const c = { x: 0, y: 0, z: 0 };

  it('netherDigRule: each of the six faces looked at; gravel and soul sand above; a face not loaded', () => {
    expect(netherDigRule(digWorld({ '0,0,0': 'netherrack', '0,-1,0': 'netherrack' }), c)).toBeUndefined();
    for (const f of ['1,0,0', '-1,0,0', '0,1,0', '0,-1,0', '0,0,1', '0,0,-1']) {
      expect(netherDigRule(digWorld({ '0,0,0': 'netherrack', [f]: 'lava' }), c)).toBe(`lava beside it at ${f.replaceAll(',', ' ')}`);
      expect(netherDigRule(digWorld({ '0,0,0': 'netherrack', [f]: 'flowing_lava' }), c)).toBe(`lava beside it at ${f.replaceAll(',', ' ')}`);
    }
    expect(netherDigRule(digWorld({ '0,0,0': 'netherrack', '0,-1,0': 'water' }), c)).toMatch(/^water beside it/);
    expect(netherDigRule(digWorld({ '0,0,0': 'flowing_lava' }), c)).toBe('flowing_lava at 0 0 0');
    expect(netherDigRule(digWorld({ '0,0,0': 'quartz_ore', '0,1,0': 'gravel' }), c)).toBe('gravel above it at 0 1 0');
    expect(netherDigRule(digWorld({ '0,0,0': 'quartz_ore', '0,1,0': 'soul_sand' }), c)).toBe('soul_sand above it at 0 1 0');
    // gravel beside it does not fall into the gap
    expect(netherDigRule(digWorld({ '0,0,0': 'quartz_ore', '1,0,0': 'gravel', '0,-1,0': 'netherrack' }), c)).toBeUndefined();
    expect(netherDigRule(digWorld({ '0,0,0': 'netherrack' }, ['0,0,1']), c)).toBe('not loaded beside it at 0 0 1');
    expect(netherDigRule(digWorld({}, ['0,0,0']), c)).toBe('not loaded at 0 0 0');
    expect(fallsInto('red_sand') && fallsInto('soul_sand') && fallsInto('white_concrete_powder') && !fallsInto('soul_soil') && !fallsInto('netherrack')).toBe(true);
  });

  it('stepRule: the feet and the head open and dry, a solid floor that is no hazard', () => {
    const feet = { x: 0, y: 0, z: 0 };
    expect(stepRule(digWorld({ '0,-1,0': 'netherrack' }), feet)).toBeUndefined();
    expect(stepRule(digWorld({}), feet)).toBe('an open fall below 0 0 0');
    expect(stepRule(digWorld({ '0,-1,0': 'lava' }), feet)).toBe('an open fall below 0 0 0');
    expect(stepRule(digWorld({ '0,-1,0': 'magma' }), feet)).toBe('magma under 0 0 0');
    expect(stepRule(digWorld({ '0,-1,0': 'netherrack', '0,1,0': 'netherrack' }), feet)).toBe('netherrack still at 0 1 0');
    expect(stepRule(digWorld({ '0,-1,0': 'netherrack', '0,0,0': 'flowing_lava' }), feet)).toBe('flowing_lava at 0 0 0');
    expect(stepRule(digWorld({ '0,-1,0': 'netherrack', '0,1,0': 'fire' }), feet)).toBe('fire at 0 1 0');
    expect(stepRule(digWorld({}, ['0,-1,0']), feet)).toBe('the floor not loaded at 0 -1 0');
  });

  it('fallUnder: no dig that leaves an open fall where a body could be over it or step into it (before: dug)', () => {
    // the final stays: a quartz in the floor beside the stand, an open fall of 44 under it onto lava
    const pit: Record<string, string> = { '0,0,0': 'quartz_ore', '-1,0,0': 'netherrack', '0,-44,0': 'lava' };
    expect(fallUnder(digWorld(pit), c)).toBe('an open fall under it at 0 0 0');
    expect(netherDigRule(digWorld(pit), c)).toBe('an open fall under it at 0 0 0');
    // lava or fire at the bottom of a short one; a floor FALL_OPEN under it is no fall
    expect(fallUnder(digWorld({ ...pit, '0,-2,0': 'lava' }), c)).toBe('lava under it at 0 -2 0');
    expect(fallUnder(digWorld({ ...pit, '0,-1,0': 'fire' }), c)).toBe('fire under it at 0 -1 0');
    expect(fallUnder(digWorld({ ...pit, [`0,${-FALL_OPEN - 1},0`]: 'netherrack' }), c)).toBeUndefined();
    expect(fallUnder(digWorld({ ...pit, '0,-1,0': 'netherrack' }), c)).toBeUndefined();
    expect(fallUnder(digWorld(pit, ['0,-2,0']), c)).toBe('the ground under it not loaded at 0 -2 0');
    // a wall cell at the feet beside a stand (the cell over it a block): a walk steps into it
    expect(fallUnder(digWorld({ ...pit, '0,1,0': 'netherrack', '-1,0,0': 'air', '-1,-1,0': 'netherrack' }), c)).toBe('an open fall under it at 0 0 0');
    // a ceiling block, or a cliff face with nothing to stand by it: dug as before
    expect(fallUnder(digWorld({ '0,0,0': 'quartz_ore', '0,1,0': 'netherrack', '-1,0,0': 'netherrack', '0,0,1': 'netherrack' }), c)).toBeUndefined();
    expect(fallUnder(digWorld({ '0,0,0': 'quartz_ore', '0,1,0': 'netherrack', '0,0,-1': 'netherrack', '0,1,-1': 'netherrack' }), c)).toBeUndefined();
  });

  it('lavaOpened: a liquid in the opening or beside it after the dig', () => {
    expect(lavaOpened(digWorld({ '0,0,1': 'netherrack' }), c)).toBeUndefined();
    expect(lavaOpened(digWorld({ '0,0,0': 'flowing_lava' }), c)).toEqual(c);
    expect(lavaOpened(digWorld({ '0,1,0': 'lava' }), c)).toEqual({ x: 0, y: 1, z: 0 });
  });
});

// ---- rule 2: the drop the stay's walks may take ------------------------------------------------------------------------

describe('rule 2: a drop deeper than a step while the blocks carried pillar back up', () => {
  it('dropAllowance: the blocks over the depth and the spare, at most 3; 1 without them', () => {
    expect(dropAllowance({ throwaways: 32, depth: 0 })).toBe(DROP_MAX);
    expect(dropAllowance({ throwaways: 6, depth: 0 })).toBe(2);
    expect(dropAllowance({ throwaways: 5, depth: 0 })).toBe(1);
    expect(dropAllowance({ throwaways: 0, depth: 0 })).toBe(1);
    expect(dropAllowance({ throwaways: 32, depth: 26 })).toBe(2);
    expect(dropAllowance({ throwaways: 32, depth: 40 })).toBe(1);
    // above the portal's level: no pillar is needed for the height already climbed
    expect(dropAllowance({ throwaways: 7, depth: -5 })).toBe(3);
  });

  it('stayCosts takes the allowance (before: always 1); the End or a caller lower still wins', () => {
    expect(stayCosts(undefined, true, 3)).toEqual({ maxDrop: 3 });
    expect(stayCosts({ maxDrop: 1 }, true, 3)).toEqual({ maxDrop: 1 });
    expect(stayCosts({ maxDrop: 3 }, true, 2)).toEqual({ maxDrop: 2 });
    expect(stayCosts({ maxDrop: 3 }, true)).toEqual({ maxDrop: 1 });
    expect(stayCosts({ maxDrop: 3 }, true, 9)).toEqual({ maxDrop: 3 });
    expect(stayCosts({ maxDrop: 3 }, false, 1)).toEqual({ maxDrop: 3 });
  });

  it('the trip says its allowance in the Nether by the blocks it carries, 1 in the overworld', async () => {
    const w = tripWorld(); // (the ores: the stay takes ticks)
    let blocks = 32;
    w.deps.throwaways = () => blocks;
    const p = new NetherTripProcess(w.deps, { minutes: 3 });
    const seen = new Set<number>();
    expect(p.dropAllowance()).toBe(1);
    w.tickFns.push(() => void (w.fw.self.dimension === 1 && ['arrive', 'stay', 'back'].includes(p.phase) && seen.add(p.dropAllowance())));
    await runProcess(p, w.tickFns);
    expect([...seen]).toEqual([3]);
    blocks = 5;
    expect(p.dropAllowance()).toBe(1);
  });
});

// ---- rule 4: the price from each portal's past trips --------------------------------------------------------------------

describe('rule 4: a trip priced by its portal\'s past trips', () => {
  it('portalPrice: a new portal the default; trips that brought nothing lower it fast, good ones raise it', () => {
    expect(portalPrice(undefined)).toEqual({ pickedPpm: XP_NETHER.pickedPpm, share: XP_NETHER.share, tripPoints: XP_NETHER.tripPoints });
    const empty = addTrip(addTrip(undefined, { stayMs: 180_000, picked: 0, piece: 0 }), { stayMs: 180_000, picked: 0, piece: 0 });
    expect(empty).toEqual({ trips: 2, stayMs: 360_000, picked: 0, piece: 0 });
    const low = portalPrice(empty);
    expect(low.tripPoints).toBeCloseTo(XP_NETHER.tripPoints / 3, 6);
    expect(low.pickedPpm).toBeLessThan(XP_NETHER.pickedPpm / 2);
    expect(low.share).toBeCloseTo(XP_NETHER.share, 6);
    const good = portalPrice(addTrip(undefined, { stayMs: 120_000, picked: 300, piece: 150 }));
    expect(good.tripPoints).toBeCloseTo((XP_NETHER.tripPoints + 300) / 2, 6);
    expect(good.pickedPpm).toBeGreaterThan(XP_NETHER.pickedPpm);
    expect(good.share).toBeLessThan(XP_NETHER.share);
    // a piece's points never over the points picked up
    expect(addTrip(undefined, { stayMs: 1, picked: 10, piece: 30 }).piece).toBe(10);
  });

  it('netherOffer: the portal\'s history sets the rate and the most a trip pays (before: the default for every portal)', () => {
    const nether = { portal: { x: 100, y: 64, z: 0 }, walk: 100 };
    const fresh = netherOffer(nether, 200);
    expect(fresh.ppm).toBeCloseTo(netherPpm(), 6);
    const history = addTrip(addTrip(undefined, { stayMs: 180_000, picked: 0, piece: 0 }), { stayMs: 180_000, picked: 2, piece: 1 });
    const o = netherOffer({ ...nether, history }, 200);
    expect(o.ppm).toBeLessThan(fresh.ppm / 2);
    expect(o.cap).toBeLessThan(fresh.cap / 2);
    expect(o.what).toMatch(/34 points a trip there\)$/);
    expect(o.step).toMatchObject({ kind: 'nether', minutes: 3 });
  });
});

// ---- the trip on the fake world with a tunnel view -------------------------------------------------------------------

/** The trip's fake world on netherrack (x 6..24, y -66..-61, z 0..12) with a tunnel view, one buried ore, 32 blocks carried. */
function digTrip(ore: Vec3 = { x: 16, y: -63, z: 8 }) {
  const w = tripWorld({ ores: [], oreUses: true });
  fill(w.fw, { x: 6, y: -66, z: 0 }, { x: 24, y: -61, z: 12 });
  w.fw.blocks.set(k(ore), info('quartz_ore', {}, true));
  const placed: Vec3[] = [];
  let blocks = 32;
  w.deps.tunnel = fakeTunnel(w.fw);
  w.deps.place = (p) => {
    placed.push({ ...p });
    w.fw.blocks.set(k(p), info('netherrack', {}, true));
    blocks--;
    return Promise.resolve({ ok: true });
  };
  w.deps.throwaways = () => blocks;
  // a walk near a place in the Nether ends on the ground over it (the fake walk teleports to the goal's cell)
  const goto = w.deps.mover.goto.bind(w.deps.mover);
  w.deps.mover.goto = (goal, o) => {
    const g = goal as { type: string; p?: Vec3 };
    if (w.fw.self.dimension === 1 && g.type === 'near' && g.p && g.p.y < -60) return goto({ ...goal, p: { ...g.p, y: -60 } } as typeof goal, o);
    return goto(goal, o);
  };
  return { ...w, ore, placed, blocks: () => blocks, setBlocks: (n: number) => void (blocks = n) };
}

describe('rule 1: a buried ore dug to (the miner\'s tunnel, every cell under the dig rules)', () => {
  it('a buried ore is dug to and mined (before: left, 0 quartz), each step into a dug cell on a floor', async () => {
    const w = digTrip();
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(r.quartz).toBe(1);
    expect(r.buried).toBe(1);
    expect(r.dug).toBeGreaterThan(0);
    expect(r.dug).toBeLessThanOrEqual(24);
    expect(w.fw.blocks.get(k(w.ore))).toBeUndefined();
    expect(r.uses).toBe(7);
    expect(r.line).toMatch(/1 quartz \(1 dug to\)/);
    expect(r.minedOut).toBe(true);
    expect(w.fw.self.dimension).toBe(0);
    // every step into the tunnel was a walk that digs nothing
    const steps = w.gotos.map((g, i) => ({ g: g as { type: string; p?: Vec3 }, o: w.opts[i] as { allowBreak?: boolean } | undefined })).filter((x) => x.g.type === 'block' && (x.g.p?.y ?? 0) < -60);
    expect(steps.length).toBeGreaterThan(0);
    for (const s of steps) expect(s.o?.allowBreak).toBe(false);
    // the floor in front of the portal (its way back in) is never dug
    for (const d of w.s.dug) expect(d.y === -61 && d.x >= 9 && d.x <= 12 && (d.z === 4 || d.z === 6)).toBe(false);
  });

  it('no tunnel from where the body stands and no stand within 3 of the ore: a walk within 6, then the tunnel (before: left with the ores by it)', async () => {
    const w = digTrip();
    // a ditch across the ground between the portal and the ore: no staircase crosses it
    for (const x of [13, 14]) for (let y = -66; y <= -61; y++) for (let z = 0; z <= 12; z++) w.fw.blocks.delete(`${x},${y},${z}`);
    const goto = w.deps.mover.goto.bind(w.deps.mover);
    const radii: number[] = [];
    w.deps.mover.goto = (goal, o) => {
      const g = goal as { type: string; r?: number };
      if (w.fw.self.dimension === 1 && g.type === 'near') {
        radii.push(g.r ?? 0);
        if ((g.r ?? 0) < 6) return Promise.resolve({ ok: false, reason: 'unreachable' });
      }
      return goto(goal, o);
    };
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(radii.slice(0, 2)).toEqual([3, 6]);
    expect(r.quartz).toBe(1);
    expect(r.buried).toBe(1);
    expect(w.fw.blocks.get(k(w.ore))).toBeUndefined();
  });

  it('the stay\'s end stops a dig to an ore under way: no walk nearer, no tunnel (before: the walk within 6, then dug on down)', async () => {
    const w = digTrip();
    for (const x of [13, 14]) for (let y = -66; y <= -61; y++) for (let z = 0; z <= 12; z++) w.fw.blocks.delete(`${x},${y},${z}`);
    const goto = w.deps.mover.goto.bind(w.deps.mover);
    const radii: number[] = [];
    w.deps.mover.goto = (goal, o) => {
      const g = goal as { type: string; r?: number };
      if (w.fw.self.dimension === 1 && g.type === 'near' && (g.r === 3 || g.r === 6)) {
        radii.push(g.r);
        if (g.r === 3) {
          // a ghast aims while the walk near the ore is under way: the stay ends, the walk comes back cancelled
          w.entities.set(5n, { runtimeId: 5n, type: 'minecraft:ghast', pos: { x: 30, y: -40, z: 8 } });
          w.s.aims.add(5n);
          return new Promise((r) => setTimeout(() => r({ ok: false, reason: 'interrupted' }), 20));
        }
      }
      return goto(goal, o);
    };
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(r.why).toMatch(/^a ghast \d+ blocks off aims at me$/);
    expect(radii).toEqual([3]);
    expect(r.dug).toBe(0);
    expect(r.quartz).toBe(0);
    expect(r.back).toBe('through the portal');
    expect(w.fw.self.dimension).toBe(0);
  });

  it('a tunnel that ends at another quartz the rules refuse is no way in: the ore is left once (before: picked again and again)', async () => {
    const w = digTrip();
    // the buried ore walled in by quartz with gravel on each: every tunnel to it ends at one of them
    for (const [x, y, z] of [[15, -63, 8], [17, -63, 8], [16, -63, 7], [16, -63, 9], [16, -62, 8]] as const) {
      w.fw.blocks.set(k({ x, y, z }), info('quartz_ore', {}, true));
      w.fw.blocks.set(k({ x, y: y + 1, z }), info('gravel', {}, true));
    }
    const logs: string[] = [];
    const put = (m: string): void => void logs.push(m);
    w.deps.log = { debug: put, info: put, warn: put, error: put };
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(r.buried).toBeLessThanOrEqual(ORE_TRIES);
    expect(w.fw.blocks.get(k(w.ore))?.name).toBe('quartz_ore');
    expect(logs.some((l) => /quartz at 16 -63 8 left .*another quartz in the way at/.test(l))).toBe(true);
    expect(r.minedOut).toBe(true);
    expect(w.fw.self.dimension).toBe(0);
  });

  it('the portal\'s frame and the floor in front of it are never dug: an ore under the step in front is left', async () => {
    const w = digTrip({ x: 10, y: -62, z: 6 });
    w.fw.blocks.set('9,-60,5', info('obsidian', {}, true));
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    for (const d of w.s.dug) expect(d.y === -61 && d.x >= 9 && d.x <= 12 && (d.z === 4 || d.z === 6)).toBe(false);
    expect(w.fw.blocks.get('9,-60,5')?.name).toBe('obsidian');
    expect(r.ok).toBe(true);
  });

  it('an ore with lava beside it or gravel or soul sand above it is never dug, nor a tunnel cell beside lava', async () => {
    for (const [cell, name] of [
      ['17,-63,8', 'lava'],
      ['16,-62,8', 'gravel'],
      ['16,-62,8', 'soul_sand'],
    ] as const) {
      const w = digTrip();
      w.fw.blocks.set(cell, info(name, {}, name !== 'lava'));
      const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
      expect(r.quartz).toBe(0);
      expect(w.fw.blocks.get(k(w.ore))?.name).toBe('quartz_ore');
      expect(w.s.dug.some((d) => d.x === 16 && d.y === -63 && d.z === 8)).toBe(false);
    }
    // a lava pocket on the tunnel's way: no cell beside it is dug
    const w = digTrip();
    const lava = { x: 13, y: -61, z: 7 };
    w.fw.blocks.set(k(lava), info('lava'));
    await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    for (const d of w.s.dug) expect(Math.abs(d.x - lava.x) + Math.abs(d.y - lava.y) + Math.abs(d.z - lava.z)).toBeGreaterThan(1);
  });

  it('a quartz in the floor over an open shaft is left, one over a floor 2 down is dug (before: both dug, the shaft open beside the stand)', async () => {
    const shaft = { x: 16, y: -61, z: 8 };
    const w = digTrip(shaft);
    for (let y = -62; y >= -66; y--) w.fw.blocks.delete(`16,${y},8`);
    w.fw.blocks.set('16,-70,8', info('lava'));
    const near = { x: 18, y: -61, z: 8 };
    w.fw.blocks.set(k(near), info('quartz_ore', {}, true));
    for (const y of [-62, -63]) w.fw.blocks.delete(`18,${y},8`);
    const logs: string[] = [];
    const put = (m: string): void => void logs.push(m);
    w.deps.log = { debug: put, info: put, warn: put, error: put };
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(w.fw.blocks.get(k(shaft))?.name).toBe('quartz_ore');
    expect(w.s.dug.some((d) => d.x === 16 && d.z === 8 && d.y >= -61)).toBe(false);
    expect(w.fw.blocks.get(k(near))).toBeUndefined();
    expect(r.quartz).toBe(1);
    expect(logs.find((l) => l.includes('no ore left'))).toMatch(/an open fall under it/);
  });

  it('without the tunnel view the buried ore is left (NQ1\'s trip)', async () => {
    const w = digTrip();
    w.deps.tunnel = undefined;
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(r.quartz).toBe(0);
    expect(w.s.digs).toBe(0);
  });
});

describe('rule 3: a dig that opens onto lava is closed at once and the body steps back', () => {
  it('the opening gets a block, the ore by it is left, the stay goes on (before: no close, the tunnel walked on)', async () => {
    const w = digTrip();
    let opened: Vec3 | undefined;
    w.s.onDig = () => {
      const c = w.s.dug.at(-1)!;
      if (opened || w.fw.blocks.get(k(c))) return;
      // lava behind the dug block (a cell the rules could not see: it flowed in once the block was gone)
      opened = c;
      w.fw.blocks.set(k(c), info('flowing_lava'));
    };
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(opened).toBeDefined();
    expect(r.lava).toEqual({ opened: 1, closed: 1 });
    expect(w.placed).toEqual([opened]);
    expect(w.fw.blocks.get(k(opened!))?.name).toBe('netherrack');
    expect(r.quartz).toBe(0);
    expect(w.fw.blocks.get(k(w.ore))?.name).toBe('quartz_ore');
    expect(w.fw.self.dimension).toBe(0);
  });

  it('an opening it cannot close ends the stay', async () => {
    const w = digTrip({ x: 16, y: -63, z: 8 });
    w.fw.blocks.set('20,-62,2', info('quartz_ore', {}, true));
    let first = true;
    w.s.onDig = () => {
      if (!first) return;
      first = false;
      w.fw.blocks.set(k(w.s.dug.at(-1)!), info('flowing_lava'));
    };
    w.deps.place = () => Promise.resolve({ ok: false, reason: 'no_block' });
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(r.lava).toEqual({ opened: 1, closed: 0 });
    expect(r.why).toMatch(/^a dig opened onto lava at -?\d+ -?\d+ -?\d+ and it could not be closed$/);
    expect(r.quartz).toBe(0);
  });
});

describe('rule 2: the way back climbs to the portal\'s level first (a pillar of the blocks carried)', () => {
  it('no walk up from the tunnel: a pillar, said in the end line (before: the portal\'s walk only)', async () => {
    const w = digTrip();
    const goto = w.deps.mover.goto.bind(w.deps.mover);
    let pillars = 0;
    w.deps.mover.goto = (goal, o) => {
      const g = goal as { type: string; p?: Vec3 };
      if (w.fw.self.dimension === 1 && g.type === 'block' && g.p?.y === -60 && w.pos.y < -60) {
        if (!o?.allowPlace) return Promise.resolve({ ok: false, reason: 'no path' });
        pillars++;
        w.setBlocks(w.blocks() - (-60 - Math.floor(w.pos.y)));
      }
      return goto(goal, o);
    };
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(r.quartz).toBe(1);
    expect(pillars).toBe(1);
    expect(r.climb).toMatch(/^climbed by a pillar of \d+ blocks?$/);
    expect(r.back).toMatch(/^climbed by a pillar of \d+ blocks?, then through the portal$/);
    expect(w.fw.self.dimension).toBe(0);
  });
});

describe('rule 2: the trail back cuts its loops', () => {
  it('Trail.back: from a point on to before the oldest point on its level within 3 (before: every hop out and back again)', () => {
    const t = new Trail();
    const walk = (pts: [number, number][]) => pts.forEach(([x, z]) => t.add({ x: x + 0.5, y: 64, z: z + 0.5 }));
    // out along x to 12, back to 6, then along z to 6
    walk([[0, 0], [3, 0], [6, 0], [9, 0], [12, 0], [9, 0], [6, 0], [6, 3], [6, 6]]);
    expect(t.points.length).toBe(9);
    expect(t.back({ x: 6.5, y: 64, z: 9.5 }).map((p) => [p.x, p.z])).toEqual([[6, 6], [6, 3], [6, 0], [3, 0], [0, 0]]);
    // a loop down a level and back up is cut too; a point 3 under an older one is another level: kept
    const u = new Trail();
    [[0, 64], [3, 64], [3, 61], [6, 61], [3, 64]].forEach(([x, y]) => u.add({ x: x! + 0.5, y: y!, z: 0.5 }));
    expect(u.back({ x: 9.5, y: 64, z: 0.5 }).map((p) => [p.x, p.y])).toEqual([[3, 64], [0, 64]]);
    const v = new Trail();
    [[0, 64], [3, 64], [3, 61], [0, 61]].forEach(([x, y]) => v.add({ x: x! + 0.5, y: y!, z: 0.5 }));
    expect(v.back({ x: -4.5, y: 61, z: 0.5 }).map((p) => [p.x, p.y])).toEqual([[0, 61], [3, 61], [3, 64], [0, 64]]);
  });
});

describe('rule 2: an arrival portal with no cell to step in from gets a block in front of it', () => {
  const base = { x: 10, y: -60, z: 5 };

  it('frontFloors: the floor under each open front cell, nearest first; none where the front, its head or the floor is a block', () => {
    const blocks = new Map<string, { name: string; states?: Record<string, unknown> }>();
    for (const x of [10, 11]) for (const y of [-60, -59, -58]) blocks.set(`${x},${y},5`, { name: 'portal', states: { portal_axis: 'x' } });
    const at = (p: Vec3) => blocks.get(k(p)) ?? { name: 'air' };
    expect(frontFloors(at, base)).toEqual([
      { x: 10, y: -61, z: 4 },
      { x: 10, y: -61, z: 6 },
      { x: 11, y: -61, z: 4 },
      { x: 11, y: -61, z: 6 },
    ]);
    blocks.set('10,-61,4', { name: 'basalt' }); // a floor there already
    blocks.set('11,-60,4', { name: 'basalt' }); // a block in front
    blocks.set('10,-59,6', { name: 'basalt' }); // no head room
    expect(frontFloors(at, base)).toEqual([{ x: 11, y: -61, z: 6 }]);
  });

  it('the trip puts a block there, stays and goes back through the portal (before: back at once and held in it, `stuck`)', async () => {
    // in the Nether nothing in front of or behind the portal or its frame is a stand (the drop to a floor 2 down)
    const fronts = ['10,-60,4', '11,-60,4', '10,-60,6', '11,-60,6', '9,-60,4', '12,-60,4', '9,-60,6', '12,-60,6'];
    let dim = (): number => 0;
    const noStand = new (class extends Set<string> {
      override has(key: string): boolean {
        return dim() === 1 && super.has(key);
      }
    })(fronts);
    const w = tripWorld({ noStand });
    dim = () => w.fw.self.dimension;
    const placed: Vec3[] = [];
    w.deps.place = (p) => {
      placed.push({ ...p });
      w.fw.blocks.set(k(p), info('cobblestone', {}, true));
      noStand.delete(`${p.x},${p.y + 1},${p.z}`);
      return Promise.resolve({ ok: true });
    };
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(placed).toEqual([{ x: 10, y: -61, z: 4 }]);
    expect(r.front).toBe(true);
    expect(r.quartz).toBe(3);
    expect(r.inNether).not.toBe(true);
    expect(r.back).toBe('through the portal');
    expect(w.fw.self.dimension).toBe(0);
  });
});

// ---- RC16 ----------------------------------------------------------------------------------------------------------------

describe('a blaze aiming at the bot ends the stay as a ghast does', () => {
  it('ghastCheck: a blaze aiming within 48, or its fireball within 12 (before: neither, the stay went on under its volleys)', () => {
    const me = { x: 0, y: 64, z: 0 };
    const blaze = { runtimeId: 7n, type: 'minecraft:blaze', pos: { x: 10, y: 66, z: 0 } };
    expect(ghastCheck(me, [blaze], () => true)).toBe('a blaze 10 blocks off aims at me');
    expect(ghastCheck(me, [blaze], () => false)).toBeUndefined();
    expect(ghastCheck(me, [{ ...blaze, pos: { x: 60, y: 64, z: 0 } }], () => true)).toBeUndefined();
    expect(ghastCheck(me, [{ runtimeId: 8n, type: 'minecraft:small_fireball', pos: { x: 5, y: 65, z: 0 } }], () => false)).toBe("a blaze's fireball 5 blocks off");
  });

  it('the trip goes back through the portal when a blaze aims at it (before: mined on until its health fell under 14)', async () => {
    const w = tripWorld({ ores: [{ x: 14, y: -60, z: 8 }, { x: 15, y: -60, z: 8 }, { x: 16, y: -60, z: 8 }, { x: 17, y: -60, z: 8 }] });
    w.s.onDig = () => {
      w.entities.set(9n, { runtimeId: 9n, type: 'minecraft:blaze', pos: { x: 20, y: -57, z: 8 } });
      w.s.aims.add(9n);
    };
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(r.why).toMatch(/^a blaze \d+ blocks off aims at me$/);
    expect(r.quartz).toBeLessThanOrEqual(2);
    expect(r.back).toBe('through the portal');
    expect(w.fw.self.dimension).toBe(0);
  });
});

describe('RC16 fault 1: the ground round the portal loaded before the first search; never mined out over ground not loaded', () => {
  /** The columns round the portal arrive `ms` after the arrival (Infinity: never); their ores not seen before. */
  function lateWorld(ms: number) {
    const w = tripWorld();
    let arrived: number | undefined;
    w.fw.listeners.add((e) => {
      if (e.to === 1) arrived = w.now();
    });
    const loaded = (): boolean => w.fw.self.dimension !== 1 || (arrived !== undefined && w.now() - arrived >= ms);
    const find = w.world.find;
    w.deps.world = { ...w.world, isLoaded: () => loaded(), find: (pred, q) => (loaded() ? find(pred, q) : []) };
    return w;
  }

  it('the columns 3 s late: waited for, the ores mined (before: `no more quartz` at once, the portal called mined out)', async () => {
    const w = lateWorld(3000);
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(r.quartz).toBe(3);
  });

  it('never loaded: not mined out, and the line says the ground never loaded', async () => {
    const w = lateWorld(Infinity);
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(r.quartz).toBe(0);
    expect(r.minedOut).toBe(false);
    expect(r.why).toMatch(/^no quartz found within 24 blocks of the portal \(\d+ of \d+ chunks round it never loaded\)$/);
  });

  it('groundMissing: the columns within the radius, those not loaded', () => {
    const all = groundMissing(() => true, { x: 8, y: 0, z: 8 }, 24);
    expect(all.missing).toBe(0);
    expect(all.of).toBeGreaterThanOrEqual(9);
    expect(groundMissing((cx, cz) => cx === 0 && cz === 0, { x: 8, y: 0, z: 8 }, 24).missing).toBe(all.of - 1);
  });
});

describe('RC16 fault 2: the very elytra parked is fetched back, every one of them', () => {
  const mending = item('elytra', 1, { damage: 0, enchants: [{ id: 26, lvl: 1 }] });
  const spare = item('elytra', 1, { damage: 374 });

  it('sameStack: the Mending one at 432 is the one parked, the spare at 58 is not', () => {
    const id = stackId(mending);
    expect(sameStack(mending, id)).toBe(true);
    expect(sameStack(spare, id)).toBe(false);
    expect(sameStack(item('elytra', 1, { damage: 0 }), id)).toBe(false);
    expect(sameStack(item('elytra', 1, { damage: 0, enchants: [{ id: 26, lvl: 1 }], customName: 'Wings' }), id)).toBe(false);
  });

  it('the trip asks for the items parked by what they are (before: `elytra`, any one); two parked: two asked for', async () => {
    const w = tripWorld({ spare: true });
    w.slots[12] = mending;
    w.slots[13] = spare;
    let asked: unknown;
    w.deps.fetch = (items) => {
      asked = items;
      return Promise.resolve(items.length);
    };
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(r.ok).toBe(true);
    expect(w.s.parked).toEqual([12, 13]);
    expect(asked).toEqual([stackId(mending), stackId(spare)]);
  });
});

describe('RC16 fault 3: one golden armour piece is never junk', () => {
  const worn = ['netherite_helmet', 'netherite_chestplate', 'netherite_leggings', 'netherite_boots'];

  it('the golden helmet carried with netherite worn is kept (before: thrown as spare)', () => {
    expect(mobGearJunk([{ slot: 5, name: 'golden_helmet', count: 1 }], { worn })).toEqual(new Set());
  });

  it('of two the one the trip would wear is kept; one worn: the carried ones are spare as before (Track RF17: not for one at home)', () => {
    expect(mobGearJunk([{ slot: 5, name: 'golden_boots', count: 1 }, { slot: 6, name: 'golden_helmet', count: 1 }], { worn })).toEqual(new Set([5]));
    expect(mobGearJunk([{ slot: 5, name: 'golden_helmet', count: 1 }], { worn: [...worn.slice(1), 'golden_helmet'] })).toEqual(new Set([5]));
    // (Track RF17, F1: golden armour at home or in a box no longer makes the carried one spare: the trip wears a carried one)
    expect(mobGearJunk([{ slot: 5, name: 'golden_helmet', count: 1 }], { worn, stored: { golden_boots: 1 } })).toEqual(new Set());
    expect(goldKept([{ slot: 7, name: 'golden_helmet', count: 1, damage: 50 }, { slot: 8, name: 'golden_helmet', count: 1 }], worn.map((name) => ({ name })))).toBe(8);
    // iron mob armour still junk
    expect(mobGearJunk([{ slot: 5, name: 'iron_helmet', count: 1 }], { worn })).toEqual(new Set([5]));
  });

  it('`!unload` keeps it carried (before: thrown away, or stored at home where the trip does not look)', () => {
    const slots = [{ slot: 0, name: 'netherite_pickaxe', count: 1 }, { slot: 5, name: 'golden_helmet', count: 1 }, { slot: 6, name: 'golden_boots', count: 1 }];
    expect(gearKept(slots, worn).has(5)).toBe(true);
    expect(gearKept(slots, worn).has(6)).toBe(false);
    const p = planUnload(slots, [{ key: 'c', pos: { x: 0, y: 0, z: 0 }, kind: 'chest', free: 27, contents: {}, room: {}, boxes: { empty: 0, full: 0 } }], { worn });
    expect(p.junk.map((x) => x.name)).toEqual(['golden_boots']);
    expect(p.moves.map((x) => x.name)).not.toContain('golden_helmet');
    expect(p.kept.map((x) => x.name)).toContain('golden_helmet');
  });
});

describe('RC16 fault 4: `!mend nether pickaxe` names the netherite pickaxe; a refusal said alone', () => {
  const pick: MendPiece = { name: 'netherite_pickaxe', where: 'carried', slot: 3, left: 1500, max: 2031, mending: true, aside: false, wornOut: false };

  it('pieceIs, mendQueue and turnPiece take the kind as well as the full name (before: the full name only)', () => {
    expect(pieceIs('netherite_pickaxe', 'pickaxe')).toBe(true);
    expect(pieceIs('netherite_pickaxe', 'axe')).toBe(false);
    expect(pieceIs('elytra', 'elytra')).toBe(true);
    expect(mendQueue([pick], 'pickaxe')).toEqual([pick]);
    expect(mendQueue([pick], 'netherite_pickaxe')).toEqual([pick]);
    expect(mendQueue([pick], 'sword')).toEqual([]);
    expect(turnPiece([pick], 'pickaxe')).toBe(pick);
  });

  it('the trip for `pickaxe` goes for the netherite pickaxe (before: refused, no pickaxe with Mending)', async () => {
    const w = tripWorld();
    const base = w.deps.pieces.bind(w.deps);
    let left = 1500;
    w.deps.pieces = () => [...base(), { ...pick, left }];
    const dig = w.deps.dig.bind(w.deps);
    w.deps.dig = (p) => dig(p).then((r) => ((left += 7), r));
    const r = await runProcess(new NetherTripProcess(w.deps, { want: 'pickaxe', minutes: 3 }), w.tickFns);
    expect(r.refused).toBeUndefined();
    // (Track RF18, F4: every piece's uses, the piece first; `uses` stays the piece's own)
    expect(r.line).toMatch(/^mend nether: \+42 uses \(netherite_pickaxe \+21, elytra \+21\)/);
    expect(r.uses).toBe(21);
  });
});

describe('RC16 fault 5: the end line counts the piece\'s own uses, never below 0', () => {
  it('a Mending elytra parked and not taken back is no loss of the trip (before: elytra +-411 uses)', async () => {
    const w = tripWorld({ spare: true });
    w.slots[12] = item('elytra', 1, { damage: 0, enchants: [{ id: 26, lvl: 1 }] });
    w.deps.fetch = () => Promise.resolve(0);
    const base = w.deps.pieces.bind(w.deps);
    w.deps.pieces = () => [...base(), ...(w.slots[12] ? [{ name: 'elytra', where: 'carried' as const, slot: 12, left: 432, max: 432, mending: true, aside: false, wornOut: false }] : [])];
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(r.uses).toBe(21);
    expect(r.line).toMatch(/^mend nether: elytra \+21 uses/);
    expect(r.picked).toBeCloseTo(21 / 2, 6);
    expect(r.piece).toBeCloseTo(21 / 2, 6);
  });

  it('usesGained: by name, a name gone or lower counts 0', () => {
    const g = usesGained(new Map([['elytra', 532], ['netherite_pickaxe', 2000]]), new Map([['elytra', 121], ['netherite_pickaxe', 2014], ['diamond_axe', 10]]));
    expect(Object.fromEntries(g)).toEqual({ elytra: 0, netherite_pickaxe: 14, diamond_axe: 0 });
  });
});

// ---- the command: a refusal alone ------------------------------------------------------------------------------------------

async function afkBot() {
  vi.useFakeTimers();
  const { conn, clients } = connSetup();
  const chat = new Chat(conn, { log: silentLogger, maxReplies: 100 });
  let m: Mobility | undefined;
  const COMMON: CommonTaskOptions = { nudgeIntervalS: 240, heartbeat: false, home: { x: 5, y: -60, z: 5 }, shelter: undefined, walk: true, respawnDelayMs: 2000 };
  const settings = new RuntimeSettings();
  const ctx: TaskContext = {
    name: 'afk',
    conn,
    metrics: new Metrics(),
    chat,
    log: silentLogger,
    version: '1.26.60',
    options: COMMON,
    values: { 'no-config': true, [SETTINGS_VALUE_KEY]: settings },
    taskConfig: {},
    logger: () => silentLogger,
    respawn: () => new RespawnController(conn),
    mobility: () => (m ??= createMobility(conn, { version: '1.26.60' })),
    clock: () => new WorldClock(conn),
  };
  const task = afkTask.create(ctx) as WalkingTask;
  const p = conn.connect(TARGET);
  await flush();
  const client = clients[0]!;
  client.spawn(7n);
  await p;
  const said: string[] = [];
  const origSay = chat.say.bind(chat);
  chat.say = (msg: string) => {
    said.push(msg);
    return origSay(msg);
  };
  const command = (text: string) => chat.handle({ type: 'announcement', source: 'Server', message: `[Server] ${text}`, body: text, xuid: '', truth: false });
  return { conn, client, chat, task, said, command, settings };
}

describe('RC16 fault 4: `!mend nether` refused says why alone, and starts no job', () => {
  it('nothing with Mending: the refusal only (before: "to the Nether for quartz" first, then a failed job)', async () => {
    const b = await afkBot();
    try {
      b.settings.set('mendNether', true);
      b.command('!mend nether pickaxe');
      expect(b.said.some((s) => s.includes('to the Nether for quartz'))).toBe(false);
      expect(b.said.at(-1)).toBe('mend nether: no pickaxe with Mending carried or worn');
      expect(b.task.processes!.find(NETHER_TRIP)).toHaveLength(0);
    } finally {
      b.task.stop();
      b.conn.disconnect();
      vi.useRealTimers();
    }
  });
});
