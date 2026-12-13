// The trip's fake world (Track NQ1, moved out of nq1.test.ts by Track NQ2 so nq2.test.ts shares it): a portal in both
// dimensions, the trip's deps over it, and a process run to its end.
import { vi } from 'vitest';
import { armourSlotOf } from '../../src/skills/survival/armour.ts';
import type { MendPiece } from '../../src/skills/survival/mend.ts';
import { ProcessManager, type BaseProcess } from '../../src/tasks/process/manager.ts';
import type { TunnelWorld } from '../../src/skills/mine/tunnel.ts';
import type { NetherTripDeps } from '../../src/tasks/process/nether-trip.ts';
import type { PortalDeps } from '../../src/tasks/process/portal.ts';
import type { DimensionChange } from '../../src/world/dimension.ts';
import type { BlockInfo, ItemStack, Vec3 } from '../../src/world/types.ts';

export const item = (name: string, count = 1, o: Partial<ItemStack> = {}): ItemStack => ({ name, networkId: 1, count, metadata: 0, ...o });
export const info = (name: string, states: Record<string, unknown> = {}, solid = false): BlockInfo => ({ name, stateId: 1, states, hardness: 0, solid, boxes: solid ? [[0, 0, 0, 1, 1, 1]] : [] });
export const k = (p: Vec3): string => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;

export interface PortalFake {
  self: { dimension: number; pos: Vec3 };
  blocks: Map<string, BlockInfo>;
  listeners: Set<(e: DimensionChange) => void>;
}

/**
 * A portal (axis x) at x 10..11, y -60..-58, z 5 in both dimensions; the server moves the bot after 80 ticks in it, and
 * again only after it left the portal. `noStand`: feet cells nobody stands in. `walk`: the fake walk's answer.
 */
/**
 * A portal 2 wide at x 10..11, z 5, y -60..-58, as BDS treats it (the stays): a body travels after 80 ticks with its feet in
 * a portal cell, an entry counts only after its box (0.6 wide) touched no portal cell for 10 ticks (`outTicks` at the
 * start: 0 for a body that just arrived or left), and the time is refreshed while it touches one.
 */
export function portalWorld(o: { noStand?: Set<string>; walk?: (goal: unknown) => boolean; outTicks?: number } = {}) {
  const fw: PortalFake = { self: { dimension: 0, pos: { x: 10.5, y: -60, z: 1.5 } }, blocks: new Map(), listeners: new Set() };
  for (const x of [10, 11]) for (const y of [-60, -59, -58]) fw.blocks.set(`${x},${y},5`, info('portal', { portal_axis: 'x' }));
  let t = 0;
  let inside = 0;
  let out = o.outTicks ?? 100;
  let armed = out >= 10;
  const pos = fw.self.pos;
  const touches = (): boolean => {
    for (const dx of [-0.299, 0.299]) for (const dz of [-0.299, 0.299]) if (fw.blocks.get(k({ x: pos.x + dx, y: pos.y, z: pos.z + dz }))?.name === 'portal') return true;
    return false;
  };
  const cmds: { forward?: number; sneak?: boolean; at: Vec3 }[] = [];
  const entities = new Map<bigint, { runtimeId: bigint; type: string; pos: Vec3 }>();
  const world = {
    self: fw.self,
    entities,
    blockAt: (p: Vec3) => fw.blocks.get(k(p)) ?? info('air'),
    find: (pred: (b: BlockInfo, p: Vec3) => boolean, q: { origin: Vec3; radius: number; max: number }) => {
      const out: Vec3[] = [];
      for (const [key, b] of fw.blocks) {
        const [x, y, z] = key.split(',').map(Number) as [number, number, number];
        if (Math.hypot(x - q.origin.x, y - q.origin.y, z - q.origin.z) <= q.radius && pred(b, { x, y, z })) out.push({ x, y, z });
      }
      return out;
    },
    dimensions: { onChange: (fn: (e: DimensionChange) => void) => (fw.listeners.add(fn), () => fw.listeners.delete(fn)), changing: false },
    waitForChunks: () => Promise.resolve(),
  };
  let cmd: { forward?: number; yaw?: number; sneak?: boolean } = {};
  const loop: PortalDeps['loop'] = {
    state: { pos, ready: true },
    setCommand: (c) => {
      cmd = { ...cmd, ...c };
      cmds.push({ forward: cmd.forward, sneak: cmd.sneak, at: { ...pos } });
    },
    release: () => {
      cmd = { forward: 0, yaw: cmd.yaw };
    },
    waitTicks: (n) => {
      for (let i = 0; i < n; i++) {
        t += 50;
        if (cmd.forward) {
          const yaw = ((cmd.yaw ?? 0) * Math.PI) / 180;
          pos.x += -Math.sin(yaw) * 0.2 * cmd.forward;
          pos.z += Math.cos(yaw) * 0.2 * cmd.forward;
        }
        if (touches()) {
          if (out > 0) {
            armed = out >= 10;
            out = 0;
          }
          if (armed && fw.blocks.get(k(pos))?.name === 'portal' && ++inside >= 80) {
            const from = fw.self.dimension;
            fw.self.dimension = from === 0 ? 1 : 0;
            inside = 0;
            armed = false;
            for (const fn of fw.listeners) fn({ phase: 'arrived', from, to: fw.self.dimension, position: { ...pos }, loadingScreenId: 1, ms: 500 });
          }
        } else {
          out++;
          inside = 0;
        }
      }
      return Promise.resolve();
    },
  };
  const gotos: unknown[] = [];
  const opts: unknown[] = [];
  const mover: PortalDeps['mover'] = {
    goto: (goal, o2) => {
      gotos.push(goal);
      opts.push(o2);
      if (o.walk && !o.walk(goal)) return Promise.resolve({ ok: false, reason: 'no path' });
      const g = goal as { type: string; p?: Vec3; goals?: { p: Vec3 }[] };
      const p = g.p ?? g.goals?.[0]?.p;
      if (p) {
        pos.x = p.x + 0.5;
        pos.y = p.y;
        pos.z = p.z + (g.type === 'getToBlock' ? -0.5 : 0.5);
      }
      return Promise.resolve({ ok: true });
    },
    cancel: () => undefined,
    nav: { busy: false },
  };
  const wps = new Map<string, { x: number; y: number | null; z: number }>();
  const deps: PortalDeps = {
    world,
    loop,
    mover,
    grid: {
      stand: (x, y, z) => (fw.blocks.get(`${x},${y},${z}`)?.name === 'portal' || o.noStand?.has(`${x},${y},${z}`) || fw.blocks.get(`${x},${y - 1},${z}`)?.name === 'magma' ? Number.NaN : y),
      perch: (x, y, z) => (fw.blocks.get(`${x},${y - 1},${z}`)?.name === 'magma' ? y : Number.NaN),
    },
    waypoints: { get: (n) => wps.get(n), set: (n, p) => void wps.set(n, { ...p }) },
    position: () => pos,
    now: () => t,
  };
  return { fw, deps, wps, gotos, opts, pos, world, entities, cmds, now: () => t };
}

export async function runProcess<T>(p: BaseProcess & { result: Promise<T> }, ticks: (() => void)[] = [], m = new ProcessManager()): Promise<T> {
  m.add(p);
  for (let i = 0; i < 4000 && !p.done; i++) {
    m.tick();
    for (const f of ticks) f();
    await Promise.resolve();
    await new Promise((r) => setImmediate(r));
  }
  return p.result;
}

/** The trip's deps over portalWorld: an elytra with Mending in slot 9 at 100 of 432, quartz in the Nether by the portal. */
export function tripWorld(o: { ores?: Vec3[]; gold?: boolean; noStand?: Set<string>; walk?: (goal: unknown) => boolean; elytraWorn?: boolean; spare?: boolean; oreUses?: boolean } = {}) {
  const pw = portalWorld({ noStand: o.noStand, walk: o.walk });
  const ores = o.ores ?? [{ x: 14, y: -60, z: 8 }, { x: 8, y: -59, z: 9 }, { x: 16, y: -60, z: 3 }];
  for (const p of ores) pw.fw.blocks.set(k(p), info('quartz_ore', {}, true));
  // each ore on a block (Track NQ2: no ore over an open fall is dug, and this world has no ground)
  for (const p of ores) if (!pw.fw.blocks.has(k({ x: p.x, y: p.y - 1, z: p.z }))) pw.fw.blocks.set(k({ x: p.x, y: p.y - 1, z: p.z }), info('netherrack', {}, true));
  pw.wps.set('portal', { x: 10, y: -60, z: 5 });
  const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
  slots[0] = item('diamond_pickaxe');
  slots[9] = item('elytra', 1, { damage: 332 });
  if (o.spare) slots[12] = item('elytra');
  if (o.gold !== false) slots[5] = item('golden_helmet');
  const worn: (ItemStack | null)[] = [item('netherite_helmet'), item(o.elytraWorn ? 'elytra' : 'netherite_chestplate'), item('netherite_leggings'), item('netherite_boots')];
  let uses = 100;
  const s = {
    health: 20,
    food: 20,
    burning: false,
    resistant: false,
    flees: 0,
    escapes: 0,
    aims: new Set<bigint>(),
    wears: [] as string[],
    parked: [] as number[],
    fetched: 0,
    drinks: 0,
    digs: 0,
    dug: [] as Vec3[],
    potion: false,
    onDig: undefined as (() => void) | undefined,
  };
  const tickFns: (() => void)[] = [];
  const hand = { want: undefined as string | undefined, job: false, stage: vi.fn(() => Promise.resolve()), unstage: vi.fn(() => Promise.resolve()), afterOre: vi.fn(() => Promise.resolve()) };
  const deps: NetherTripDeps = {
    portal: pw.deps,
    world: pw.world,
    mover: pw.deps.mover,
    onTick: (fn) => {
      tickFns.push(fn);
      return () => void tickFns.splice(tickFns.indexOf(fn), 1);
    },
    health: () => s.health,
    food: () => s.food,
    burning: () => s.burning,
    fireResistant: () => s.resistant,
    flees: () => s.flees,
    fireEscapes: () => s.escapes,
    targetsUs: (rid) => s.aims.has(rid),
    pieces: (): MendPiece[] => [{ name: 'elytra', where: 'carried', slot: 9, left: uses, max: 432, mending: true, aside: false, wornOut: false }],
    hand,
    slots: () => slots,
    worn: () => worn,
    wear: (from, pin) => {
      const it = slots[from]!;
      const slot = armourSlotOf(it.name)!;
      s.wears.push(`${it.name}${pin ? ' pinned' : ''}`);
      slots[from] = worn[slot] ?? null;
      worn[slot] = it;
      return Promise.resolve(true);
    },
    dig: (p) =>
      new Promise((r) =>
        setImmediate(() => {
          const was = pw.fw.blocks.get(k(p))?.name;
          pw.fw.blocks.delete(k(p));
          if (!o.oreUses || was === 'quartz_ore') uses = Math.min(432, uses + 7);
          s.digs++;
          s.dug.push({ ...p });
          s.onDig?.();
          r({ ok: true });
        }),
      ),
    collect: () => Promise.resolve(),
    cancel: () => undefined,
    carriesFireResistance: () => s.potion,
    drinkFireResistance: () => {
      s.drinks++;
      s.resistant = true;
      return Promise.resolve(true);
    },
    park: (ps) => {
      s.parked.push(...ps);
      for (const i of ps) slots[i] = null;
      return Promise.resolve(ps.length);
    },
    fetch: () => {
      s.fetched++;
      return Promise.resolve(true);
    },
    now: pw.now,
  };
  return { ...pw, deps, s, slots, worn, hand, tickFns, uses: () => uses };
}

/**
 * Track NQ2: the tunnel planner's view over the fake world (skills/mine/wire.ts minerTunnelWorld's shape): a cell with a
 * box is solid, one without and no liquid is open; the break rules say `air` for an open cell, else may (the trip's own
 * dig rules come on top of them).
 */
export function fakeTunnel(fw: PortalFake): TunnelWorld {
  const at = (p: Vec3): BlockInfo => fw.blocks.get(k(p)) ?? info('air');
  const wet = (n: string): boolean => /lava|water/.test(n);
  return {
    breakRule: (p) => (at(p).boxes.length === 0 && !wet(at(p).name) ? 'air' : undefined),
    cell: (p) => {
      const b = at(p);
      const liquid = wet(b.name);
      return { open: b.boxes.length === 0 && !liquid, solid: b.boxes.length > 0 && !liquid, liquid, gravity: /gravel|sand/.test(b.name), dripstone: false };
    },
    blockAt: (p) => at(p),
  };
}

/** Fill the box between `a` and `b` of the fake world with `name` (solid), the portal's cells left. */
export function fill(fw: PortalFake, a: Vec3, b: Vec3, name = 'netherrack'): void {
  for (let x = Math.min(a.x, b.x); x <= Math.max(a.x, b.x); x++)
    for (let y = Math.min(a.y, b.y); y <= Math.max(a.y, b.y); y++)
      for (let z = Math.min(a.z, b.z); z <= Math.max(a.z, b.z); z++) if (fw.blocks.get(`${x},${y},${z}`)?.name !== 'portal') fw.blocks.set(`${x},${y},${z}`, info(name, {}, true));
}
