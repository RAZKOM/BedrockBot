// Track RF22: the faults of Realm check 22, each as a rule for any world:
//   - F4: the body inside a full block gets out at once at the server's in-wall damage, before any process: a step into a
//     free cell beside it, else the block at the eyes dug (any tool, or the hand), then its feet (RC22: a `/tp` into a dirt
//     hillside, 0.7 every 0.5 s for 15 s, a death idle with a pickaxe in hand)
//   - F6: a spare plain bow is joined into the kept one only when the join pays: the kept one worn, or little lost past a
//     new bow's uses (RC22: the unload joined a 222 into a kept 300, 138 uses lost; join stock only beside a kept bow
//     never used)
//   - F7: a trip's end counts against its portal though the waypoint moved within the frame (RC22: the chore chose the
//     portal again 1 s after `no more quartz within 24 blocks of the portal`: the waypoint went from z 31 to z 32)
//   - F5: `!mend stop`'s reply says the walk home for the elytra; the trip's lines use `!stop`'s words for what is owed
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BOW_WORN_SHARE, ENCH_POWER } from '../../src/skills/combat/bow.ts';
import * as junk from '../../src/skills/inventory/junk.ts';
import { bowJoinPays, bowJoins, bowJoinWaste, junkOf, junkPickup, type JunkItem } from '../../src/skills/inventory/junk.ts';
import { NavGrid } from '../../src/skills/nav/index.ts';
import { BowKit, type BowKitDeps } from '../../src/skills/supply/bow.ts';
import { digOk, insideCells, stepOut } from '../../src/skills/survival/inwall.ts';
import { combinedDamage } from '../../src/skills/survival/tools.ts';
import { NETHER_AGAIN_MS, PortalMemory, samePortal, sourceRefusal, type TripEnd } from '../../src/tasks/nether-trip.ts';
import { FLIGHT_PRIORITY } from '../../src/tasks/process/fly.ts';
import { INWALL_HURT_MS, InWallProcess, type InWallDeps } from '../../src/tasks/process/inwall.ts';
import { BaseProcess, PRIORITY, ProcessManager } from '../../src/tasks/process/manager.ts';
import { NetherTripProcess } from '../../src/tasks/process/nether-trip.ts';
import { FireProcess } from '../../src/tasks/process/portal.ts';
import type { ItemStack, Vec3 } from '../../src/world/types.ts';
import { tripWorld } from './nether-fakes.ts';
import { flatGen, type GenWorld } from './skills/genworld.ts';

const src = (p: string): string => readFileSync(new URL(`../../src/${p}`, import.meta.url), 'utf8');

/** Ticks a manager until `done` or `rounds` rounds. */
async function spin(m: ProcessManager, done: () => boolean, ticks: (() => void)[] = [], rounds = 600): Promise<void> {
  for (let i = 0; i < rounds && !done(); i++) {
    m.tick();
    for (const f of ticks) f();
    await Promise.resolve();
    await new Promise((r) => setImmediate(r));
  }
}

// ---- F4 -------------------------------------------------------------------------------------------------------------

/** A hillside of `block` round the body's cells (x -3..3, feet -60 and head -59, and a layer over it), the body at 0.5 -60 0.5. */
function hill(block = 'dirt'): GenWorld {
  const w = flatGen();
  w.fill({ x: -3, y: -60, z: -3 }, { x: 3, y: -58, z: 3 }, block);
  return w;
}

/** The escape over `w`: a fake input loop (a walk of 0.2 a tick along the yaw), a dig that leaves air, the hurt feed. */
function escapeOn(w: GenWorld, o: { item?: string | null; onHurt?: boolean } = {}) {
  const grid = new NavGrid(w);
  const pos: Vec3 = { x: 0.5, y: -60, z: 0.5 };
  let cmd: { forward?: number; yaw?: number } = {};
  let t = 0;
  let health = 20;
  let hurt: ((server: string | undefined) => void) | undefined;
  const dug: string[] = [];
  const logs: string[] = [];
  const loop: InWallDeps['loop'] = {
    state: { pos, ready: true },
    setCommand: (c) => {
      cmd = { ...cmd, ...c };
    },
    release: () => {
      cmd = {};
    },
    waitTicks: async (n) => {
      for (let i = 0; i < n; i++) {
        t += 50;
        const f = cmd.forward ?? 0;
        const yaw = ((cmd.yaw ?? 0) * Math.PI) / 180;
        pos.x += -Math.sin(yaw) * 0.2 * f;
        pos.z += Math.cos(yaw) * 0.2 * f;
      }
      await Promise.resolve();
    },
  };
  const deps: InWallDeps = {
    loop,
    grid,
    dig: (p) => {
      const name = grid.cls(p.x, p.y, p.z)?.name ?? 'air';
      dug.push(`${name} ${p.x} ${p.y} ${p.z}`);
      w.set(p.x, p.y, p.z, 'air');
      grid.invalidate(p.x, p.y, p.z); // the world's block update
      return Promise.resolve({ ok: true, item: o.item === undefined ? 'netherite_pickaxe' : o.item });
    },
    ...(o.onHurt === false
      ? {}
      : {
          onHurt: (fn: (server: string | undefined) => void) => {
            hurt = fn;
            return () => undefined;
          },
        }),
    health: () => health,
    cancel: () => undefined,
    now: () => t,
    log: { debug: () => undefined, info: (m: string) => logs.push(m), warn: (m: string) => logs.push(m), error: () => undefined },
  };
  const p = new InWallProcess(deps);
  return {
    p,
    pos,
    grid,
    dug,
    logs,
    hurt: (server: string | undefined) => hurt?.(server),
    setHealth: (h: number) => (health = h),
    tick: (ms = 50) => (t += ms),
  };
}

/** A busy process under it (the guard's fight, the fire escape's rank): it holds the body until the escape comes. */
class Busy extends BaseProcess {
  readonly kind = 'auto' as const;
  readonly name = 'busy';
  paused = 0;
  private readonly prio: number;
  constructor(prio: number) {
    super();
    this.prio = prio;
    this.persistent = true;
  }
  get priority(): number {
    return this.prio;
  }
  override wants(): boolean {
    return true;
  }
  protected run(): void {}
  protected halt(): void {
    this.paused++;
  }
  status() {
    return { line: 'busy' };
  }
}

describe('F4: out of a block the body is inside', () => {
  it('insideCells: the eye\'s cell first, then the feet; the floor under the feet is none; stepOut finds the open side of a hill', () => {
    const w = hill();
    const g = new NavGrid(w);
    const me = { x: 0.5, y: -60, z: 0.5 };
    expect(insideCells(g, me).map((c) => `${c.name} ${c.y}${c.eye ? ' eye' : ''}`)).toEqual(['dirt -59 eye', 'dirt -60']);
    expect(insideCells(new NavGrid(flatGen()), me)).toEqual([]); // standing on the grass: no cell
    expect(stepOut(g, me)).toBeUndefined(); // the hill all round
    // the hill's face: the cells east of the body open at the feet and the head
    w.fill({ x: 1, y: -60, z: 0 }, { x: 3, y: -59, z: 0 }, 'air');
    expect(stepOut(new NavGrid(w), me)).toEqual({ x: 1, y: -60, z: 0 });
    // a drop of 2 under the open cell is a step; lava under it is none
    w.fill({ x: 1, y: -62, z: 0 }, { x: 1, y: -61, z: 0 }, 'air');
    expect(stepOut(new NavGrid(w), me)).toEqual({ x: 1, y: -60, z: 0 });
    w.set(1, -63, 0, 'lava');
    expect(stepOut(new NavGrid(w), me)).toBeUndefined();
    // digOk: lava beside the block is never opened; bedrock never dug
    const w2 = hill();
    w2.set(0, -59, 1, 'lava');
    const g2 = new NavGrid(w2);
    expect(digOk(g2, { x: 0, y: -59, z: 0, name: 'dirt' })).toBe(false);
    expect(digOk(g2, { x: 0, y: -60, z: 0, name: 'dirt' })).toBe(true);
    expect(digOk(g2, { x: 0, y: -60, z: 0, name: 'bedrock' })).toBe(false);
  });

  it('RC22\'s hill: the in-wall hurt pre-empts the process in control, digs the block at the eyes then the feet, one line (before: no process, a death)', async () => {
    const e = escapeOn(hill());
    const m = new ProcessManager();
    const fight = m.add(new Busy(PRIORITY.flee + 1)); // the fire escape's and the flight's rank
    m.add(e.p);
    m.tick();
    expect(m.active).toBe(fight);
    expect(e.p.wants()).toBe(false); // inside, but no hurt yet
    e.hurt('suffocation');
    expect(e.p.wants()).toBe(true);
    await spin(m, () => e.p.last !== undefined);
    expect(fight.paused).toBe(1);
    expect(e.dug).toEqual(['dirt 0 -59 0', 'dirt 0 -60 0']);
    expect(insideCells(e.grid, e.pos)).toEqual([]);
    expect(e.p.last?.end).toBe('out');
    expect(e.logs).toHaveLength(1);
    // (Track RF23: the line as soon as the eyes are free; the feet's dig after it goes to the debug log)
    expect(e.logs[0]).toMatch(/^in a wall: out of dirt at 0 -59 0 in [\d.]+ s \(dug the dirt at 0 -59 0 with the netherite_pickaxe; health 20\.0\)$/);
    // control goes back
    await spin(m, () => m.active === fight, [], 20);
    expect(m.active).toBe(fight);
  });

  it('bare-handed, sand: dug with the hand; the line says so', async () => {
    const e = escapeOn(hill('sand'), { item: null });
    const m = new ProcessManager();
    m.add(e.p);
    e.hurt('suffocation');
    await spin(m, () => e.p.last !== undefined);
    expect(e.dug[0]).toBe('sand 0 -59 0');
    expect(e.logs[0]).toMatch(/dug the sand at 0 -59 0 with the hand/);
  });

  it('a hill with a face beside the body: a step of a block out of it, nothing dug', async () => {
    const w = hill('stone');
    w.fill({ x: 1, y: -60, z: 0 }, { x: 3, y: -59, z: 0 }, 'air');
    const e = escapeOn(w);
    const m = new ProcessManager();
    m.add(e.p);
    e.hurt('suffocation');
    await spin(m, () => e.p.last !== undefined);
    expect(e.dug).toEqual([]);
    expect(e.pos.x).toBeGreaterThanOrEqual(1.29); // (the box past the wall's face at 1)
    expect(e.p.last?.end).toBe('out');
    expect(e.logs[0]).toMatch(/^in a wall: out of stone at 0 -59 0 in [\d.]+ s \(stepped out to 1 -60 0; health 20\.0\)$/);
  });

  it('only the in-wall damage with the body inside a block starts it; a hurt long ago, a fall, or a body out of the wall does not', () => {
    const e = escapeOn(hill());
    e.hurt('fall');
    expect(e.p.wants()).toBe(false);
    e.hurt('suffocation');
    e.tick(INWALL_HURT_MS + 100);
    expect(e.p.wants()).toBe(false);
    const out = escapeOn(flatGen());
    out.hurt('suffocation');
    expect(out.p.wants()).toBe(false);
    // no hurt causes wired: a health drop with the eyes inside a block
    const bare = escapeOn(hill(), { onHurt: false });
    expect(bare.p.wants()).toBe(false);
    bare.setHealth(19.3);
    expect(bare.p.wants()).toBe(true);
  });

  it('lava beside the block at the eyes: that block is never dug, the line says it is still inside', async () => {
    const w = hill();
    w.set(0, -59, 1, 'lava');
    const e = escapeOn(w);
    const m = new ProcessManager();
    m.add(e.p);
    e.hurt('suffocation');
    await spin(m, () => e.p.last !== undefined);
    expect(e.dug).toEqual(['dirt 0 -60 0']);
    expect(e.p.last?.end).toBe('none');
    expect(e.logs[0]).toMatch(/^in a wall: still inside dirt at 0 -59 0 after/);
  });

  it('it ranks above every other process and is wired with the server\'s hurt cause', () => {
    const e = escapeOn(hill());
    const fire = new FireProcess({ watch: {} as never, grid: {} as never, mover: {} as never, position: () => undefined });
    expect(e.p.priority).toBeGreaterThan(fire.priority);
    expect(e.p.priority).toBeGreaterThan(FLIGHT_PRIORITY);
    expect(e.p.priority).toBeGreaterThan(PRIORITY.flee);
    const s = src('chat/commands-portal.ts');
    expect(s).toMatch(/new InWallProcess\(\{/);
    expect(s).toMatch(/pve\.mobs\.onHit\(\(_g, _damage, _cause, _note, server\) => fn\(server\)\)/);
  });
});

// ---- F6 -------------------------------------------------------------------------------------------------------------

describe('F6: a spare plain bow joined only when the join pays', () => {
  const b = (slot: number, left: number): JunkItem => ({ slot, name: 'bow', count: 1, damage: 384 - left });

  it('the rule: the kept bow worn, or at most a tenth of a new bow lost past 384', () => {
    expect(junk.JOIN_WORN_SHARE).toBe(BOW_WORN_SHARE);
    expect(junk.BOW_JOIN_WASTE).toBe(0.1);
    expect(bowJoinWaste(384 - 300, 384 - 222)).toBe(157); // 300 + 222 + 19 - 384
    expect(bowJoinPays(384 - 300, 384 - 222)).toBe(false);
    expect(bowJoinPays(384 - 300, 384 - 60)).toBe(true); // 379: nothing lost
    expect(bowJoinPays(384 - 340, 384 - 60)).toBe(true); // 35 lost
    expect(bowJoinPays(384 - 383, 384 - 300)).toBe(false); // a single use lost: 318 lost
    expect(bowJoinPays(384 - 20, 384 - 384)).toBe(true); // worn: whatever is lost
  });

  it('RC22: a 222 spare beside a kept 300 is join stock, not joined (before: joined, 138 uses lost)', () => {
    const items = [b(0, 300), b(5, 222)];
    const keep = new Set([0]);
    expect(bowJoins(items, [5])).toEqual([]);
    expect(junkOf(items, { bowGear: true, keep, stored: { bow: 40 } }).map((p) => p.slot)).toEqual([]);
    // a small spare the join takes whole is still joined (and so leaves); a worn kept bow takes the good one
    expect(bowJoins([b(0, 300), b(5, 222), b(6, 60)], [5, 6])).toEqual([{ keep: 0, spare: 6 }]);
    expect(bowJoins([b(0, 20), b(5, 222)], [5])).toEqual([{ keep: 0, spare: 5 }]);
  });

  it('the pickup: a 222 bow on the ground beside a kept 300 with `mobBow` off is left (before: picked up for a join)', () => {
    const carried = [b(0, 300)];
    expect(junkPickup({ name: 'bow', count: 1, damage: 384 - 222 }, carried, {})).toBe(true);
    // a worn kept bow still takes it
    expect(junkPickup({ name: 'bow', count: 1, damage: 384 - 222 }, [b(0, 20)], {})).toBe(false);
  });

  it('the kit: a worn bow takes one good bow from home, not a second whose join loses 268 uses (before: joined both)', async () => {
    const bow = (damage = 0, ench: { id: number; lvl: number }[] = []): ItemStack => ({ name: 'bow', count: 1, networkId: 1, metadata: 0, damage, ...(ench.length ? { enchants: ench } : {}) });
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    slots[0] = bow(370); // 14 uses
    slots[1] = { name: 'arrow', count: 64, networkId: 2, metadata: 0 };
    const chest: ItemStack[] = [bow(84), bow(84), bow(0, [{ id: ENCH_POWER, lvl: 1 }])];
    const logs: string[] = [];
    const joins: number[] = [];
    const d: BowKitDeps = {
      slots: () => slots,
      home: () => ({ bows: chest.filter((s) => s.name === 'bow').length, arrows: 0 }),
      ensure: (name, n, o) => {
        const cands = chest.filter((s) => s.name === name && (o.pick.accept?.(s) ?? true)).sort((a, c) => (o.pick.rank?.(c) ?? 0) - (o.pick.rank?.(a) ?? 0));
        const c = cands[0];
        if (c && slots.filter((s) => s?.name === name).length < n) {
          slots[slots.findIndex((s) => s === null)] = c;
          chest.splice(chest.indexOf(c), 1);
        }
        return Promise.resolve({ loose: slots.filter((s) => s?.name === name).length });
      },
      join: (spares) => {
        const items = slots.flatMap((x, i) => (x ? [{ slot: i, name: x.name, count: x.count, damage: x.damage, enchants: x.enchants }] : []));
        const out: number[] = [];
        for (const p of bowJoins(items, spares)) {
          slots[p.keep] = { ...slots[p.keep]!, damage: combinedDamage('bow', slots[p.keep]!.damage ?? 0, slots[p.spare]!.damage ?? 0) };
          slots[p.spare] = null;
          joins.push(p.spare);
          out.push(p.spare);
        }
        return Promise.resolve(out);
      },
      park: () => Promise.resolve({ moved: [] }),
      log: { debug: () => undefined, info: (m: string) => logs.push(m), warn: () => undefined, error: () => undefined },
    };
    await new BowKit().pass(d, () => false);
    expect(joins).toHaveLength(1);
    expect(slots[0].damage).toBe(combinedDamage('bow', 370, 84)); // 333 uses
    expect(logs[0]).toBe('bow kit: joined 1 plain bow from home into the worn one (14 -> 333/384 uses)');
    // the second one taken stays carried, a spare the unload stores back as join stock
    expect(slots.filter((s) => s?.name === 'bow')).toHaveLength(2);
  });
});

// ---- F7 -------------------------------------------------------------------------------------------------------------

describe('F7: a trip\'s end counts against its portal though the waypoint moved within the frame', () => {
  const ok = { gold: true, pickaxe: true, health: 20, food: 20 };
  const end = (o: Partial<TripEnd> = {}): TripEnd => ({ why: 'no more quartz within 24 blocks of the portal', quartz: 15, minedOut: true, stayMs: 150_000, picked: 30, piece: 25, ...o });

  it('RC22: the end through 329 63 63 refuses the pick through 329 63 64 a second later (before: offered again, the same portal)', () => {
    const mem = new PortalMemory();
    mem.end({ x: 329, y: 63, z: 63 }, 0, end());
    const last = mem.last({ x: 329, y: 63, z: 64 }, 1000);
    expect(last).toEqual({ agoMs: 1000, mended: false, quartz: 15, minedOut: true });
    expect(sourceRefusal({ ...ok, last })).toBe('the last trip, 1 minute ago, found no more quartz near the portal (it mined 15 quartz); offered again in 30 minutes');
    // its history prices the next trip there too
    expect(mem.history({ x: 330, y: 64, z: 64 })).toEqual({ trips: 1, stayMs: 150_000, picked: 30, piece: 25 });
    // another portal 40 blocks off: none of it
    expect(mem.last({ x: 369, y: 63, z: 63 }, 1000)).toBeUndefined();
    expect(mem.history({ x: 369, y: 63, z: 63 })).toBeUndefined();
    expect(samePortal({ x: 0, y: 0, z: 0 }, { x: 8, y: -8, z: 8 })).toBe(true);
    expect(samePortal({ x: 0, y: 0, z: 0 }, { x: 9, y: 0, z: 0 })).toBe(false);
    // a refused trip (it never left) sets nothing
    const r = new PortalMemory();
    r.end({ x: 0, y: 0, z: 0 }, 0, end({ refused: true }));
    expect(r.last({ x: 0, y: 0, z: 0 }, 1)).toBeUndefined();
  });

  it('`no more quartz I could reach from where I stood`: no mined out, and the next pick waits NETHER_AGAIN_MS with its own words', () => {
    const mem = new PortalMemory();
    mem.end({ x: 10, y: 64, z: 5 }, 0, end({ why: 'no more quartz I could reach from where I stood (3 ores left away from the portal)', minedOut: false, unreached: true }));
    const last = mem.last({ x: 11, y: 64, z: 5 }, 60_000);
    expect(last).toMatchObject({ minedOut: false, unreached: true });
    expect(sourceRefusal({ ...ok, last })).toBe('the last trip, 1 minute ago, reached no more quartz from where it stood (it mined 15 quartz); offered again in 9 minutes');
    expect(sourceRefusal({ ...ok, last: mem.last({ x: 11, y: 64, z: 5 }, NETHER_AGAIN_MS + 1) })).toBeUndefined();
  });

  it('the wiring keeps the trips by place: no exact waypoint key', () => {
    const s = src('chat/commands-nether-trip.ts');
    expect(s).not.toMatch(/portalKey/);
    // (Track PF1: the memory is kept in its file across a restart, so its times are on the wall clock)
    expect(s).toMatch(/const memory = new PortalMemory\(\{/);
    expect(s).toMatch(/memory\.end\(at, Date\.now\(\), r\);/);
    expect(s).toMatch(/const last = memory\.last\(at, Date\.now\(\)\);/);
    expect(src('tasks/process/nether-trip.ts')).toMatch(/this\.unreached = true;\s*this\.stayWhy = `no more quartz I could reach from where I stood/);
  });
});

// ---- F5 -------------------------------------------------------------------------------------------------------------

describe('F5: the words of a stop with the elytra at home', () => {
  const HOME: Vec3 = { x: 5, y: -60, z: 1 };
  const portalWalk = (g: unknown): boolean => (g as { type?: string }).type === 'any';

  /** A trip on its walk to the portal, the elytra parked at home, the body 40 off home (the chests out of reach). */
  async function tripOut(note?: () => string | undefined) {
    const w = tripWorld({ spare: true });
    const ledger = { add: () => undefined, settle: () => 0 };
    w.deps.owed = ledger;
    w.deps.home = () => HOME;
    w.deps.homeIn = () => Math.hypot(w.pos.x - (HOME.x + 0.5), w.pos.z - (HOME.z + 0.5)) <= 24;
    if (note) w.deps.owedNote = note;
    const goto = w.deps.mover.goto.bind(w.deps.mover);
    w.deps.mover.goto = (g, o) => (portalWalk(g) ? new Promise(() => undefined) : goto(g, o));
    const m = new ProcessManager();
    const p = m.add(new NetherTripProcess(w.deps, { minutes: 3 }));
    await spin(m, () => p.phase === 'there' && w.s.parked.length > 0, w.tickFns, 4000);
    w.pos.x = HOME.x + 40.5;
    return { w, m, p };
  }

  it('`!mend stop` before the crossing out of reach: the reply says the walk home for the elytra (before: nothing of it)', async () => {
    const { p } = await tripOut();
    expect(p.homeWalkNote()).toBe('walking home for the elytra first (40 blocks)');
    const s = src('chat/commands-mend.ts');
    expect(s).toMatch(/const walk = how === 'before' \? trip\.homeWalkNote\(\) : undefined;/);
    expect(s).toMatch(/reply\(`mend: the trip to the Nether ends\$\{how === 'before' \? ' before the crossing' : ': coming back'\}\$\{walk \? `; \$\{walk\}` : ''\}\$\{held\}`\);/);
    // in reach of the chests: no walk to say
    const near = await tripOut();
    near.w.pos.x = HOME.x + 3.5;
    expect(near.p.homeWalkNote()).toBeUndefined();
  });

  it('`!stop`: the trip\'s line says the return chore\'s words, as the reply does (before: `taken back when I am home` beside `I take it back first`)', async () => {
    const NOTE = 'the elytra stays in the chests at home: I take it back first';
    const { m, p } = await tripOut(() => NOTE);
    m.stop(p, 'stopped');
    const r = await p.result;
    expect(r.line).toMatch(new RegExp(`; ended: stopped by the owner; ${NOTE}$`));
    expect(r.line).not.toMatch(/taken back when I am home/);
    expect(src('chat/commands-nether-trip.ts')).toMatch(/owedNote: \(\) => returner\.note\(\),/);
  });
});


