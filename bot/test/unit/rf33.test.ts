// Track RF33: fixes from Realm check 33.
//   1 (HIGH) a shell opens only its own blocks: a cell it placed whose block is still the one it put there, with the body
//     still at the shell in its dimension; a teleport, a portal or a respawn leaves the shell behind (RC33: the shell
//     sealed in the Nether opened 14 s after a teleport home and dug the owner's barrel there). The same rule for every
//     "undo what I placed" path: the scaffold record, the builder's scaffold, the night and smelt shells, the pen step.
//   2 (MED) the parked return takes back exactly what was parked, one take per identity (RC33: 4 elytra carried for 3).
//   3 (LOW) the bow's refused stand, the lure's clear gate, the obsidian refusal's rule, the projectile guess, the portal
//     book's gone list kept across a restart and links checked.
//   4 `!put <item> [n] in x y z`: the owner's restore of one item into one container.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parsePutArgs } from '../../src/chat/commands-home.ts';
import { silentLogger, type Logger } from '../../src/log.ts';
import { MobTracker } from '../../src/skills/combat/hostiles.ts';
import { GATE_CLEAR } from '../../src/skills/food/gate.ts';
import { leavePen, LURE_MARGIN, stepOwn, STEP_NEAR, type PenCrossDeps } from '../../src/skills/food/cross.ts';
import type { Pen } from '../../src/skills/food/pen.ts';
import { putLine, putPick } from '../../src/skills/home/logistics.ts';
import { ScaffoldRecord } from '../../src/skills/place/scaffold.ts';
import { pourRefusal, ruleWords } from '../../src/skills/portal/lava.ts';
import { openSide, ownShellBlock, SHELL_STRAY, shellLeftBehind, type SealDeps } from '../../src/skills/survival/seal.ts';
import { blockInfoOf } from '../../src/skills/terrain/shapes.ts';
import { BowProcess, STAND_REFUSED_MS } from '../../src/tasks/bow-guard.ts';
import { NightShell } from '../../src/tasks/night-shell.ts';
import { loadPortalBookData, PortalBook, savePortalBook, type GonePortal, type PortalRecord } from '../../src/tasks/portal-book.ts';
import { fetchOwed, owedGroups, type OwedSupply } from '../../src/tasks/process/nether-owed.ts';
import { PveController } from '../../src/tasks/pve.ts';
import type { StackId } from '../../src/tasks/nether-trip.ts';
import { Inventory } from '../../src/world/inventory.ts';
import type { BlockInfo, EntityInfo, ItemStack, Vec3 } from '../../src/world/types.ts';
import { FlatGrid } from './skills/combat-fakes.ts';
import { FakeLoop, FakeMover, FakeSource, mob } from './skills/pve-fakes.ts';

const flush = (): Promise<void> => new Promise((r) => setImmediate(r));
const item = (name: string, count: number): ItemStack => ({ name, networkId: 1, count, metadata: 0 });
const key = (p: Vec3): string => `${p.x},${p.y},${p.z}`;
function logger(lines: string[]): Logger {
  const push = (m: string): void => void lines.push(m);
  return { info: push, warn: push, debug: () => undefined, error: push };
}

// ---- 1: the seal-in shell -------------------------------------------------------------------------------------------

const F = -60;
const ME: Vec3 = { x: 0.5, y: F, z: 0.5 };
type Ep = Record<string, unknown>;
interface Flee {
  ep: Ep | undefined;
  sealing: Promise<void> | undefined;
  sealStep(ep: Ep, t: number, now: number, me: Vec3): void;
  shellGuard(): void;
  token: number;
}

/** m13's rig with named blocks and a dimension: a controller at ME, 32 cobblestone, a placer and a digger on the grid. */
function shellRig() {
  const src = new FakeSource();
  const loop = new FakeLoop();
  loop.pos = { ...ME };
  const ents = new Map<bigint, EntityInfo>();
  const inventory = new Inventory(() => null, () => 1n);
  inventory.setItem(0, 0, item('cobblestone', 32));
  inventory.setItem(0, 1, item('iron_sword', 1));
  inventory.setItem(0, 2, item('bread', 8));
  const grid = new FlatGrid();
  const names = new Map<string, string>();
  const digs: Vec3[] = [];
  const mover = Object.assign(new FakeMover(), {
    collect: () => Promise.resolve({ ok: true }),
    place: (p: Vec3) => {
      grid.add(p.x, p.y, p.z);
      names.set(key(p), 'cobblestone');
      return Promise.resolve({ ok: true });
    },
    dig: (p: Vec3) => {
      digs.push(p);
      grid.solid.delete(key(p));
      names.delete(key(p));
      return Promise.resolve({ ok: true });
    },
  });
  Object.assign(mover.nav, { grid });
  const self = { runtimeId: 1n, health: 20, food: 20, dimension: 1 };
  const blockAt = (p: Vec3): { name: string } | undefined => {
    const n = names.get(key(p));
    if (n) return { name: `minecraft:${n}` };
    return grid.isSolid(p.x, p.y, p.z) ? { name: 'minecraft:netherrack' } : { name: 'minecraft:air' };
  };
  const pve = new PveController({
    source: src,
    world: { entities: ents, inventory, self, blockAt },
    loop,
    skills: mover,
    home: () => undefined,
    shelter: () => undefined,
    night: { wantsShelter: () => false, inside: () => false, state: 'idle', status: () => ({ timeOfDay: 18_000 }) },
    inactive: () => false,
    options: { guard: { on: false, radius: 16 } },
  });
  src.emit('start_game', { entity_id: -42n });
  src.emit('set_health', { health: 20 });
  pve.settings.set('mobReflex', false);
  pve.settings.set('sealIn', true);
  const lines: string[] = [];
  pve.tell = (l) => lines.push(l);
  const f = pve.fleeProcess as unknown as Flee;
  /** the shell as seal() leaves it (cobblestone round ME, a roof), its record named, in dimension `dim`. */
  const sealed = (now: number, ago: number): Ep => {
    const placed: (Vec3 & { name?: string })[] = [];
    for (const dy of [0, 1]) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) placed.push({ x: dx, y: F + dy, z: dz });
    placed.push({ x: 1, y: F + 2, z: 0 }, { x: 0, y: F + 2, z: 0 });
    for (const p of placed) {
      grid.add(p.x, p.y, p.z);
      names.set(key(p), 'cobblestone');
      p.name = 'cobblestone';
    }
    const ep: Ep = { phase: 'sealed', sealedAt: now - ago, bites: 0, start: { ...ME }, startAt: now - ago, shell: { why: 'shot at night with no sword', near: 'a witch 9 blocks off', healthIn: 6, placed, repairs: 0, feet: { x: 0, y: F, z: 0 }, dim: self.dimension, said: true } };
    f.ep = ep;
    return ep;
  };
  return { pve, loop, self, grid, names, digs, lines, f, sealed };
}

describe('RF33 1: the shell digs only its own blocks, and is left behind when the body leaves it', () => {
  it('RC33: sealed in the Nether, the body teleported home beside a barrel: the shell is left behind, nothing dug, one line', () => {
    const s = shellRig();
    const now = performance.now();
    s.sealed(now, 30_000);
    // the teleport home: the overworld, a barrel on every side of the body (the same cells' numbers)
    s.self.dimension = 0;
    for (const dy of [0, 1]) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) s.names.set(key({ x: dx, y: F + dy, z: dz }), 'barrel');
    s.f.shellGuard();
    expect(s.f.ep).toBeUndefined();
    expect(s.f.sealing).toBeUndefined();
    expect(s.digs).toEqual([]);
    expect(s.lines).toContain('left my shell behind (in another dimension now): its blocks stay there');
    s.pve.dispose();
  });

  it(`moved more than ${SHELL_STRAY} blocks off it in the same dimension (a /tp, a respawn): left behind; within it: kept`, () => {
    const s = shellRig();
    const now = performance.now();
    s.sealed(now, 30_000);
    s.loop.pos = { x: 3.5, y: F, z: 0.5 };
    s.f.shellGuard();
    expect(s.f.ep).toBeDefined();
    s.loop.pos = { x: 40.5, y: F + 4, z: 0.5 };
    s.f.shellGuard();
    expect(s.f.ep).toBeUndefined();
    expect(s.lines.at(-1)).toMatch(/^left my shell behind \(moved 40 blocks off it\)/);
    expect(s.digs).toEqual([]);
    s.pve.dispose();
  });

  it('opened at full health with nothing near: a side whose cells hold anything but the block it placed is never the one opened (base: the barrels dug)', async () => {
    const s = shellRig();
    const now = performance.now();
    const ep = s.sealed(now, 30_000);
    // three sides are now barrels (set by someone else since); only -z is still the shell's cobblestone
    for (const dy of [0, 1]) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1]] as const) s.names.set(key({ x: dx, y: F + dy, z: dz }), 'barrel');
    s.f.sealStep(ep, s.f.token, now, ME);
    s.f.sealStep(ep, s.f.token, now + 2001, ME);
    expect(s.f.sealing).toBeDefined();
    await s.f.sealing;
    await flush();
    const dug = s.digs.map(key);
    expect(dug.slice(0, 2).sort()).toEqual([`0,${F},-1`, `0,${F + 1},-1`].sort());
    for (const p of s.digs) expect(s.names.get(key(p))).toBeUndefined(); // every dig was a cobblestone of its own
    for (const dy of [0, 1]) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1]] as const) expect(s.names.get(key({ x: dx, y: F + dy, z: dz }))).toBe('barrel');
    s.pve.dispose();
  });

  it('the rules: ownShellBlock (its block, dirt grown over; no name: any shell block), shellLeftBehind, openSide with canOpen', () => {
    expect(ownShellBlock('cobblestone', 'minecraft:cobblestone')).toBe(true);
    expect(ownShellBlock('cobblestone', 'barrel')).toBe(false);
    expect(ownShellBlock('dirt', 'grass_block')).toBe(true);
    expect(ownShellBlock(undefined, 'netherrack')).toBe(true);
    expect(ownShellBlock(undefined, 'barrel')).toBe(false);
    expect(ownShellBlock('cobblestone', undefined)).toBe(false);
    const shell = { feet: { x: 0, y: 64, z: 0 }, dim: 1 };
    expect(shellLeftBehind(shell, { x: 0.5, y: 64, z: 0.5 }, 1)).toBeUndefined();
    expect(shellLeftBehind(shell, { x: 0.5, y: 64, z: 0.5 }, 0)).toBe('in another dimension now');
    expect(shellLeftBehind(shell, { x: 10.5, y: 64, z: 0.5 }, 1)).toBe('moved 10 blocks off it');
    expect(shellLeftBehind({}, { x: 99, y: 0, z: 0 }, 0)).toBeUndefined();
    const me = { x: 0.5, y: 64, z: 0.5 };
    const east = openSide(me, [{ x: -10, y: 64, z: 0 }]);
    expect(east.map((p) => p.x)).toEqual([1, 1]); // away from the threat
    expect(openSide(me, [{ x: -10, y: 64, z: 0 }], (p) => p.x !== 1).every((p) => p.x !== 1)).toBe(true);
    expect(openSide(me, [], () => false)).toEqual([]);
  });
});

describe('RF33 1: every other "undo what I placed" path', () => {
  it('ScaffoldRecord: a cell placed in one dimension is not seen in another (the dig hook, the cleanup)', () => {
    let dim = 1;
    const r = new ScaffoldRecord(() => dim);
    r.add({ x: 5, y: 64, z: 5 }, 'dirt');
    expect(r.has({ x: 5, y: 64, z: 5 })).toBe(true);
    dim = 0;
    expect(r.has({ x: 5, y: 64, z: 5 })).toBe(false);
    expect(r.get({ x: 5, y: 64, z: 5 })).toBeUndefined();
    expect(r.cells).toEqual([]);
    expect(r.size).toBe(0);
    dim = 1;
    expect(r.cells.map((c) => c.name)).toEqual(['dirt']);
  });

  it('the pen step: dug back only while its block stands and the body is by it', () => {
    const at = { x: 3, y: 0, z: 0 };
    expect(stepOwn('dirt', 'dirt', { x: 3.5, y: 1, z: 1.5 }, at)).toBe(true);
    expect(stepOwn('grass_block', 'dirt', { x: 3.5, y: 1, z: 1.5 }, at)).toBe(true);
    expect(stepOwn('barrel', 'dirt', { x: 3.5, y: 1, z: 1.5 }, at)).toBe(false);
    expect(stepOwn('dirt', 'dirt', { x: 3.5 + STEP_NEAR + 1, y: 1, z: 0.5 }, at)).toBe(false);
  });

  /** night-shell.test's fake with block names and a dimension. */
  function nightFake() {
    const solid = new Set<string>();
    const names = new Map<string, string>();
    const slots: (ItemStack | null)[] = [item('cobblestone', 16)];
    const dug: string[] = [];
    const k = (x: number, y: number, z: number): string => `${x},${y},${z}`;
    const deps: SealDeps = {
      place: (p) => {
        solid.add(k(p.x, p.y, p.z));
        names.set(k(p.x, p.y, p.z), 'cobblestone');
        slots[0]!.count--;
        return Promise.resolve({ ok: true });
      },
      dig: (p) => {
        solid.delete(k(p.x, p.y, p.z));
        dug.push(k(p.x, p.y, p.z));
        return Promise.resolve({ ok: true });
      },
      solid: (x, y, z) => y <= 63 || solid.has(k(x, y, z)),
      position: () => ({ x: 10.5, y: 64, z: 10.5 }),
      threats: () => [{ x: 20, y: 64, z: 10.5 }],
      slots: () => slots,
      block: (x, y, z) => names.get(k(x, y, z)) ?? (y <= 63 ? 'dirt' : 'air'),
      settle: () => Promise.resolve(),
    };
    return { deps, names, dug, k };
  }

  it('the night shell: one of another dimension is never opened; a side holding another block is not dug (base: dug)', async () => {
    let dim = 1;
    const a = nightFake();
    const s = new NightShell({ deps: () => a.deps, enabled: () => true, log: silentLogger, dimension: () => dim });
    s.onInside(() => true);
    await flush();
    await flush();
    expect(s.closed).toBe(true);
    dim = 0;
    await s.open();
    expect(a.dug).toEqual([]);
    const b = nightFake();
    const t = new NightShell({ deps: () => b.deps, enabled: () => true, log: silentLogger, dimension: () => 0 });
    t.onInside(() => true);
    await flush();
    await flush();
    // the west side (away from the mob) holds barrels now
    b.names.set(b.k(9, 64, 10), 'barrel');
    b.names.set(b.k(9, 65, 10), 'barrel');
    await t.open();
    expect(b.dug).not.toContain(b.k(9, 64, 10));
    expect(b.dug).not.toContain(b.k(9, 65, 10));
  });
});

// ---- 2: the parked return -------------------------------------------------------------------------------------------

describe('RF33 2: the parked return takes back exactly what was parked', () => {
  const real: StackId = { name: 'elytra', damage: 0, enchants: [{ id: 26, lvl: 1 }], repairCost: 31 };
  const spare: StackId = { name: 'elytra', damage: 0, repairCost: 7 };
  /** chests read in slot order, `accept` filtering as logistics' withdraw does; the carried stacks. */
  function supply(chest: StackId[]) {
    const carried: StackId[] = [];
    const s: OwedSupply = {
      loose: (name) => carried.filter((c) => c.name === name).length,
      ensure: (name, n, o) => {
        for (let i = 0; i < chest.length && carried.filter((c) => c.name === name).length < n; ) {
          const st = chest[i]!;
          if (st.name === name && o.pick.accept({ ...st, count: 1, networkId: 1, metadata: 0 })) {
            carried.push(st);
            chest.splice(i, 1);
          } else i++;
        }
        return Promise.resolve({ loose: carried.filter((c) => c.name === name).length });
      },
    };
    return { s, carried, chest };
  }

  it('RC33: 2 spares like the parked ones already in the chest, the Mending elytra and 2 spares parked: 3 back, the real one among them, 2 spares left', async () => {
    const x = supply([spare, spare, spare, spare, real]);
    const got = await fetchOwed(x.s, [real, spare, spare], () => false);
    expect(got).toBe(3);
    expect(x.carried).toHaveLength(3);
    expect(x.carried.filter((c) => c === real)).toHaveLength(1);
    expect(x.chest).toEqual([spare, spare]);
  });

  it('owedGroups: one group per identity with its count', () => {
    expect(owedGroups([real, spare, spare]).map((g) => g.n)).toEqual([1, 2]);
  });
});

// ---- 3: the LOW items ------------------------------------------------------------------------------------------------

describe('RF33 3: the bow does not pick a refused stand again', () => {
  it('a failed walk to a place with a line is refused for STAND_REFUSED_MS (RC33: the same rim cell every 10 s)', async () => {
    const zombie = mob(10n, 'minecraft:zombie', { x: 0.5, y: 8, z: 11.5 });
    const refused: [Vec3, number][] = [];
    let done: ((r: { ok: boolean; reason?: string }) => void) | undefined;
    const at = { x: 0.5, y: 0, z: -5.5 };
    const p = new BowProcess({
      enabled: () => true,
      pick: () => undefined,
      stand: () => ({ e: zombie, why: 'out_of_reach', dist: 11, at, from: { x: 0.5, y: 0, z: 0.5 } }),
      walk: () => new Promise((res) => (done = res)),
      standRefused: (to, ms) => void refused.push([to, ms]),
      stopWhy: () => undefined,
      shooter: { busy: false, cancel: () => undefined } as never,
      weapon: () => undefined,
      cancel: () => undefined,
      giveUp: () => undefined,
      arrows: () => 5,
      log: silentLogger,
    });
    expect(p.wants()).toBe(true);
    p.start();
    done!({ ok: false, reason: 'unreachable' });
    await flush();
    expect(refused).toEqual([[at, STAND_REFUSED_MS]]);
  });
});

describe('RF33 3: the lure holds until the gate is clear by a margin', () => {
  const PEN: Pen = { id: '1,0,1', y: 0, min: { x: 1, z: 1 }, max: { x: 5, z: 5 }, cells: 25, fences: 23 };
  const chicken = (z: number): EntityInfo => ({ runtimeId: 9n, uniqueId: 9n, type: 'minecraft:chicken', pos: { x: 3.5, y: 0, z }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, headYaw: 0, onGround: true, updatedAt: 0 });
  it(`RC33: the chicken drawn just past ${GATE_CLEAR} (2.2 from the gate) then on: the walk out starts once it is past ${GATE_CLEAR + LURE_MARGIN}, not at 2.2`, async () => {
    const blocks = new Map<string, BlockInfo>();
    for (let x = 0; x < 7; x++) for (let z = 0; z < 7; z++) if (x === 0 || x === 6 || z === 0 || z === 6) blocks.set(`${x},0,${z}`, blockInfoOf('oak_fence'));
    blocks.set('3,0,0', blockInfoOf('fence_gate', { open_bit: 0 }));
    const world = { blockAt: (p: Vec3): BlockInfo => blocks.get(`${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`) ?? (p.y < 0 ? blockInfoOf('grass_block') : blockInfoOf('air')) };
    let me: Vec3 = { x: 3.5, y: 0, z: 3.5 };
    let held: number | undefined;
    let ticks = 0;
    // the chicken rests on the gate; once the seeds are held it comes to 2.2 off at once and 4 off 20 ticks later
    const where = (): number => (held === undefined ? 0.8 : ticks - held < 20 ? 2.7 : 4.5);
    const exits: number[] = [];
    const lines: string[] = [];
    const slots: (ItemStack | null)[] = [item('wheat_seeds', 4), ...Array.from({ length: 35 }, () => null)];
    const d: PenCrossDeps = {
      world: world,
      mover: {
        goto: (goal) => {
          if (goal.type === 'near') exits.push(where());
          if (goal.type === 'block') me = { x: goal.p.x + 0.5, y: goal.p.y, z: goal.p.z + 0.5 };
          return Promise.resolve({ ok: true });
        },
      },
      position: () => me,
      entities: () => [chicken(where())],
      hold: () => {
        held = ticks;
        return Promise.resolve(true);
      },
      stow: () => undefined,
      log: logger(lines),
      step: {
        place: () => Promise.resolve({ ok: false, reason: 'no' }),
        dig: () => Promise.resolve({ ok: false, reason: 'no' }),
        loop: { state: { pos: me, onGround: true }, setCommand: () => undefined, release: () => undefined, waitTicks: (n: number) => ((ticks += n), flush()) },
        inventory: { slots, count: (n: string) => slots.reduce((a, s) => a + (s?.name === n ? s.count : 0), 0) } as never,
      },
      probe: () => Promise.resolve(true),
    };
    const out = await leavePen(d, PEN, () => false);
    expect(out.ok).toBe(true);
    expect(exits.length).toBeGreaterThan(0);
    expect(Math.hypot(0, exits.at(-1)! - 0.5)).toBeGreaterThan(GATE_CLEAR + LURE_MARGIN);
  });
});

describe('RF33 3: the obsidian refusal names the rule that decided', () => {
  it('RC33: shallow lava by the bot inside the base, deep lava 28 off: the base rule (protectRadius) is named, not the deep lava', () => {
    const lava = new Map<string, true>();
    lava.set('2,63,0', true); // one deep, stone under it, inside the base
    lava.set('30,63,0', true); // deep: lava under it
    lava.set('30,62,0', true);
    const read = (p: Vec3): BlockInfo => (lava.has(key(p)) ? blockInfoOf('lava', { liquid_depth: 0 }) : p.y <= 63 ? blockInfoOf('stone') : blockInfoOf('air'));
    const rule = (p: Vec3): string | undefined => (Math.hypot(p.x, p.z) <= 16 ? 'protected_area' : undefined);
    const why = pourRefusal(read, [{ x: 2, y: 63, z: 0 }, { x: 30, y: 63, z: 0 }], { x: 0.5, y: 64, z: 0.5 }, rule);
    expect(why).toContain(ruleWords('protected_area'));
    expect(why).not.toContain('more lava under it');
    // no rule refuses: the deep lava is said, as before
    expect(pourRefusal(read, [{ x: 30, y: 63, z: 0 }], { x: 0.5, y: 64, z: 0.5 }, rule)).toContain('more lava under it');
  });
});

describe('RF33 3: a projectile is guessed only on a mob that shoots one', () => {
  it('RC33: `projectile: probably magma_cube`: with the server saying projectile, a magma cube is never the guess; the skeleton is', () => {
    const map = new Map<bigint, EntityInfo>();
    const me = { x: 0.5, y: 64, z: 0.5 };
    map.set(5n, mob(5n, 'minecraft:magma_cube', { x: 2.5, y: 64, z: 0.5 }));
    const t = new MobTracker({ on: () => () => undefined }, { entities: () => map, selfRuntimeId: () => 0n, selfPos: () => me });
    expect(t.guessAttacker(3, 3)).toBeUndefined();
    expect(t.guessAttacker(3)?.type).toMatch(/magma_cube/); // no cause: as before
    map.set(6n, mob(6n, 'minecraft:skeleton', { x: 12.5, y: 64, z: 0.5 }));
    expect(t.guessAttacker(3, 3)?.type).toMatch(/skeleton/);
  });
});

describe('RF33 3: the portal book keeps its gone portals across a restart and checks links', () => {
  const air = (p: Vec3): { name: string } => ({ name: p.y < 64 ? 'stone' : 'air' });
  it('a portal dropped as gone stays gone after a reload: the far side reads `(gone)` (base: the link showed as live)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rf33-book-'));
    const file = join(dir, 'q.portals.json');
    try {
      let saved: { portals: readonly PortalRecord[]; gone: readonly GonePortal[] } | undefined;
      const save = (portals: readonly PortalRecord[], gone: readonly GonePortal[]): void => {
        saved = { portals, gone };
        savePortalBook(file, portals, gone);
      };
      const book = new PortalBook({ save, now: () => 1000 });
      book.trip({ dim: 0, x: 100, y: 64, z: 0 }, { dim: 1, x: 12, y: 70, z: 0 });
      expect(book.check(0, air).map((r) => r.x)).toEqual([100]);
      expect(saved?.gone.map((g) => g.x)).toEqual([100]);
      const kept = loadPortalBookData(file);
      expect(kept.gone).toEqual([{ dim: 0, x: 100, y: 64, z: 0, goneAt: 1000 }]);
      const again = new PortalBook({ portals: kept.portals, gone: kept.gone });
      expect(again.lines(1)).toEqual(['nether 12 70 0 -> overworld 100 64 0 (gone)']);
      expect(again.takeGone()).toEqual(['overworld 100 64 0']);
      expect(again.lines(1)).toEqual(['nether 12 70 0']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a link to a place that is no record (dropped before a restart with the old file) is checked too: gone, said once, the link dropped', () => {
    const book = new PortalBook({ portals: [{ dim: 1, x: 12, y: 70, z: 0, at: 0, usedAt: 1, link: { dim: 0, x: 100, y: 64, z: 0 } }] });
    expect(book.linkPlaces(0)).toEqual([{ dim: 0, x: 100, y: 64, z: 0 }]);
    book.check(0, air);
    expect(book.takeGone()).toEqual(['overworld 100 64 0']);
    expect(book.portals[0]!.link).toBeUndefined();
    expect(book.linkPlaces(0)).toEqual([]);
  });
});

// ---- 4: !put ---------------------------------------------------------------------------------------------------------

describe('RF33 4: `!put <item> [n] in x y z`', () => {
  it('the words: the count before or after, a plural, `slot`; errors', () => {
    const known = (n: string): boolean => ['bundle', 'elytra'].includes(n);
    expect(parsePutArgs(['bundle', 'in', '322', '64', '-56'], known)).toEqual({ at: { x: 322, y: 64, z: -56 }, item: 'bundle', n: 1 });
    expect(parsePutArgs(['2', 'elytras', 'in', '331', '60', '-49'], known)).toEqual({ at: { x: 331, y: 60, z: -49 }, item: 'elytra', n: 2 });
    expect(parsePutArgs(['slot', '12', 'in', '1', '2', '3'], known)).toEqual({ at: { x: 1, y: 2, z: 3 }, slot: 12 });
    expect(parsePutArgs(['bundle', '322', '64', '-56'], known)).toHaveProperty('error');
    expect(parsePutArgs(['slot', '40', 'in', '1', '2', '3'], known)).toHaveProperty('error');
  });

  it('the pick: the slots of that item up to n, never a kept slot (the elytra flown)', () => {
    const slots = [item('elytra', 1), item('bundle', 1), null, item('elytra', 1), item('elytra', 1)];
    expect(putPick(slots, 'bundle', 1)).toEqual([{ slot: 1, count: 1, name: 'bundle' }]);
    expect(putPick(slots, 'elytra', 1, new Set([0]))).toEqual([{ slot: 3, count: 1, name: 'elytra' }]);
    expect(putPick(slots, 'elytra', 5, new Set([0])).map((m) => m.slot)).toEqual([3, 4]);
    expect(putPick(slots, 'stone', 1)).toEqual([]);
  });

  it('the end line', () => {
    expect(putLine({ ok: true, at: { x: 322, y: 64, z: -56 }, block: 'minecraft:barrel', moved: { bundle: 1 }, left: 0 }, '1 bundle')).toBe('put: 1 bundle into the barrel at 322 64 -56');
    expect(putLine({ ok: false, reason: 'it is full', at: { x: 1, y: 2, z: 3 }, block: 'chest', moved: {}, left: 1 }, '1 elytra')).toBe('put: no 1 elytra went into the chest at 1 2 3: it is full');
  });
});
