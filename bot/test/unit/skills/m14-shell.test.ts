// Track M14 (rc11 F5, W6, W1): the shell is only "walled in" when it is closed, its take-down counts what it picked up,
// and the mob harness can start a run at a low health and a low food.
//   - seal(): a wild plant in a cell (the placer says `occupied`) is dug and the cell placed; a cell whose planned face
//     stayed open gets a support found then (supportPath); a cell the server refused (a mob in it) is tried again a moment later;
//   - the floor: a surface shell with a wall cell still open after its builds ends the episode (the other floors act) and
//     says nothing; only the roof may stay open, and the line says so;
//   - the take-down's count waits for the drops still coming;
//   - `!test mobs ... keephealth keepfood health N food N`, and its lines after the operator check reach the player;
//   - with fleeFly on the elytra flee comes first; where it is not ready the shell is the floor.
import { describe, expect, it } from 'vitest';
import { seal, SEAL_RETRY_TICKS, sealCells, shellGaps, supportPath, wildPlant, type SealDeps } from '../../../src/skills/survival/seal.ts';
import { PveController } from '../../../src/tasks/pve.ts';
import { Harness, VITALS_CAUSES, type HarnessPorts } from '../../../src/skills/test/recovery.ts';
import { MobSeries, mobRunLine, parseMobsArgs, vitalsText, type MobSeriesPorts, type MobRecord } from '../../../src/skills/test/mobs.ts';
import { Inventory } from '../../../src/world/inventory.ts';
import type { EntityInfo, ItemStack, Vec3 } from '../../../src/world/types.ts';
import { afkChat } from '../chat/afk-chat.ts';
import { FlatGrid } from './combat-fakes.ts';
import { FakeLoop, FakeMover, FakeSource, mob } from './pve-fakes.ts';

const k = (x: number, y: number, z: number): string => `${x},${y},${z}`;
const stack = (name: string, count: number): ItemStack => ({ name, count, networkId: 1, metadata: 0, blockRuntimeId: 7 });
const DIRS = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
] as const;

/**
 * A world as the server keeps it: ground at y <= floor(x, z), placed blocks, wild plants (no box, not replaceable: a block
 * goes in only once the plant is dug), cells the server refuses (a mob stands in them). A place needs a face (a solid
 * neighbour).
 */
function world(floor: (x: number, z: number) => number, o: { plants?: string[]; refuse?: string[] } = {}) {
  const placed = new Set<string>();
  const plants = new Set(o.plants ?? []);
  const refuse = new Set(o.refuse ?? []);
  const solid = (x: number, y: number, z: number): boolean => y <= floor(x, z) || placed.has(k(x, y, z));
  const block = (x: number, y: number, z: number): string => (solid(x, y, z) ? 'minecraft:dirt' : plants.has(k(x, y, z)) ? 'minecraft:poppy' : 'minecraft:air');
  const digs: string[] = [];
  const settles: number[] = [];
  const order: string[] = [];
  const deps = (me: Vec3, blocks = 32): SealDeps => ({
    place: (p) => {
      if (solid(p.x, p.y, p.z) || plants.has(k(p.x, p.y, p.z))) return Promise.resolve({ ok: false, reason: 'occupied', block: block(p.x, p.y, p.z) });
      if (!DIRS.some(([dx, dy, dz]) => solid(p.x + dx, p.y + dy, p.z + dz))) return Promise.resolve({ ok: false, reason: 'no_face' });
      if (refuse.has(k(p.x, p.y, p.z))) return Promise.resolve({ ok: false, reason: 'rejected' });
      placed.add(k(p.x, p.y, p.z));
      order.push(k(p.x, p.y, p.z));
      return Promise.resolve({ ok: true });
    },
    dig: (p) => {
      digs.push(k(p.x, p.y, p.z));
      plants.delete(k(p.x, p.y, p.z));
      return Promise.resolve({ ok: true });
    },
    solid,
    position: () => me,
    threats: () => [],
    slots: () => [stack('cobblestone', blocks)],
    block,
    settle: (n) => {
      settles.push(n);
      return Promise.resolve();
    },
  });
  return { placed, plants, refuse, solid, deps, digs, settles, order };
}

const me: Vec3 = { x: 0.5, y: 77, z: 0.5 };

describe('Track M14 F5: seal() closes what it can', () => {
  it('flowers in two ring cells on flat ground: dug and walled (base: those two cells and the two over them open)', async () => {
    const w = world(() => 76, { plants: [k(1, 77, 0), k(0, 77, 1)] });
    const r = await seal(w.deps(me), () => false);
    expect(r.ok).toBe(true);
    expect(w.digs.sort()).toEqual([k(0, 77, 1), k(1, 77, 0)].sort());
    expect(shellGaps(me, w.solid)).toEqual({ walls: [], roof: false });
  });

  it('the Realm case: the ground one lower on two sides, plants in two ring cells and in the two supports under the step: closed (base: 9 cells open)', async () => {
    // feet at 77; west (x -1) and north (z -1) the ground is at 75; plants in the east and south ring cells and in the
    // two cells under the west and north ring cells (the supports), as on the Realm's grass
    const w = world((x, z) => (x < 0 || z < 0 ? 75 : 76), { plants: [k(1, 77, 0), k(0, 77, 1), k(-1, 76, 0), k(0, 76, -1)] });
    const r = await seal(w.deps(me), () => false);
    expect(r.ok).toBe(true);
    expect(shellGaps(me, w.solid).walls).toEqual([]);
    expect(w.digs).toHaveLength(4);
  });

  it('a ring cell the server refuses (a mob in it): tried again a moment later, and the head cell over it gets a support at the corner (base: no_face)', async () => {
    const w = world(() => 76, { refuse: [k(1, 77, 0)] });
    const r = await seal(w.deps(me), () => false);
    expect(r.ok).toBe(false);
    // only the refused cell stays open
    expect(r.openCells).toEqual([{ x: 1, y: 0, z: 0 }]);
    expect(r.openWhy).toEqual(['rejected']);
    expect(w.solid(1, 78, 0)).toBe(true);
    expect(w.settles.filter((n) => n === SEAL_RETRY_TICKS).length).toBeGreaterThanOrEqual(2);
    expect(shellGaps(me, w.solid).walls).toEqual([{ x: 1, y: 77, z: 0 }]);
  });

  it('supportPath: the shortest line from a faced cell to the cell, never the body or a refused cell; none over nothing', () => {
    const w = world(() => 76);
    const feet = { x: 0, y: 77, z: 0 };
    // the head cell east, its feet cell refused: the corner at the feet (on the ground), then the corner at the head
    const skip = (p: Vec3): boolean => p.x === 1 && p.y === 77 && p.z === 0;
    const path = supportPath({ x: 1, y: 78, z: 0 }, feet, w.solid, w.solid, skip)!;
    expect(path).toHaveLength(2);
    expect(path[0]!.y).toBe(77);
    expect(Math.abs(path[0]!.z)).toBe(1);
    expect(path[1]).toEqual({ x: 1, y: 78, z: path[0]!.z });
    const air = world(() => -100);
    expect(supportPath({ x: 1, y: 78, z: 0 }, feet, air.solid, air.solid)).toBeUndefined();
  });

  it('shellGaps: a wall cell holding a chest or a slab (a box half a cell high or more) is closed; air or a carpet is open', () => {
    const w = world(() => 76);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) for (const dy of [0, 1]) if (!(dx === 1 && dy === 0)) w.placed.add(k(dx, 77 + dy, dz));
    w.placed.add(k(0, 79, 0));
    expect(shellGaps(me, w.solid).walls).toEqual([{ x: 1, y: 77, z: 0 }]);
    expect(shellGaps(me, w.solid, (x, y, z) => x === 1 && y === 77 && z === 0).walls).toEqual([]); // a chest there
    expect(shellGaps(me, w.solid, () => false).roof).toBe(false);
  });

  it('wildPlant: flowers, leaf litter, bushes, saplings; never a torch, a crop or a rail', () => {
    for (const n of ['poppy', 'minecraft:dandelion', 'leaf_litter', 'bush', 'firefly_bush', 'short_dry_grass', 'oak_sapling', 'red_tulip', 'wildflowers', 'pink_petals']) expect(wildPlant(n)).toBe(true);
    for (const n of ['torch', 'wheat', 'rail', 'redstone_wire', 'air', 'dirt', undefined]) expect(wildPlant(n)).toBe(false);
  });

  it('flat ground with nothing in the way: the cells as before, nothing dug, no support added', async () => {
    const w = world(() => 76);
    const before = sealCells(me, w.solid);
    const r = await seal(w.deps(me), () => false);
    expect(r.ok).toBe(true);
    expect(w.digs).toEqual([]);
    expect(w.order).toHaveLength(before.length);
  });
});

// ---- the floor: walled in only when closed ----

const F = -60;
const pme: Vec3 = { x: 0.5, y: F, z: 0.5 };
type Ep = Record<string, unknown>;
interface Flee {
  ep: Ep | undefined;
  sealing: Promise<void> | undefined;
  sealStep(ep: Ep, t: number, now: number, me: Vec3): void;
  floorFor(me: Vec3, danger: boolean): string;
  token: number;
}

/** a controller at pme on flat ground (FlatGrid, floor -61) with cobblestone; `refuse`: cells the placer refuses; `pickupMs`: the drops come that late. */
function rig(o: { refuse?: (p: Vec3) => boolean; plants?: string[]; health?: number; food?: number; pickupMs?: number } = {}) {
  const src = new FakeSource();
  const loop = new FakeLoop();
  loop.pos = { ...pme };
  const ents = new Map<bigint, EntityInfo>();
  const inventory = new Inventory(() => null, () => 1n);
  let cobble = 32;
  inventory.setItem(0, 0, stack('cobblestone', cobble));
  inventory.setItem(0, 1, stack('iron_sword', 1));
  inventory.setItem(0, 2, stack('bread', 8));
  const grid = new FlatGrid();
  const plants = new Set(o.plants ?? []);
  const key = (p: Vec3): string => k(p.x, p.y, p.z);
  const mover = Object.assign(new FakeMover(), {
    collect: () => Promise.resolve({ ok: true }),
    place: (p: Vec3) => {
      // a cell whose plant is still there is refused as the server does (not replaceable)
      if (plants.has(key(p))) return Promise.resolve({ ok: false, reason: 'occupied' });
      if (o.refuse?.(p)) return Promise.resolve({ ok: false, reason: 'rejected' });
      grid.add(p.x, p.y, p.z);
      inventory.setItem(0, 0, stack('cobblestone', --cobble));
      return Promise.resolve({ ok: true });
    },
    dig: (p: Vec3) => {
      if (plants.delete(key(p))) return Promise.resolve({ ok: true });
      grid.solid.delete(key(p));
      const add = (): void => inventory.setItem(0, 0, stack('cobblestone', ++cobble));
      if (o.pickupMs) setTimeout(add, o.pickupMs);
      else add();
      return Promise.resolve({ ok: true });
    },
  });
  Object.assign(mover.nav, { grid });
  const self = { runtimeId: 1n, health: o.health ?? 20, food: o.food ?? 20 };
  const pve = new PveController({
    source: src,
    world: { entities: ents, inventory, self, blockAt: (p: Vec3) => (grid.solid.has(key(p)) ? { name: 'minecraft:cobblestone' } : grid.isSolid(p.x, p.y, p.z) ? { name: 'minecraft:dirt' } : plants.has(key(p)) ? { name: 'minecraft:poppy' } : { name: 'minecraft:air' }) },
    loop,
    skills: mover,
    home: () => undefined,
    shelter: () => undefined,
    night: { wantsShelter: () => false, inside: () => false, state: 'idle', status: () => ({ timeOfDay: 18_000 }) },
    inactive: () => false,
    options: { guard: { on: false, radius: 16 } },
  });
  src.emit('start_game', { entity_id: -42n });
  src.emit('set_health', { health: self.health });
  pve.settings.set('mobReflex', false);
  pve.settings.set('sealIn', true);
  const lines: string[] = [];
  pve.tell = (l) => lines.push(l);
  const f = pve.fleeProcess as unknown as Flee;
  return { pve, ents, grid, f, lines, inventory, self };
}

describe('Track M14 F5: the floor says it walled in only when the shell is closed', () => {
  it('a wall cell that never takes a block: after the builds the episode ends, nothing said (base: `sealed` and the walled-in line with the cell open)', async () => {
    const s = rig({ refuse: (p) => p.x === 1 && p.y === F && p.z === 0, health: 6 });
    s.ents.set(7n, mob(7n, 'minecraft:zombie', { x: 6.5, y: F, z: 0.5 }));
    const ep: Ep = { phase: 'seal', bites: 0, start: { ...pme }, startAt: performance.now() };
    s.f.ep = ep;
    s.f.sealStep(ep, s.f.token, performance.now(), pme);
    await s.f.sealing;
    expect(ep.phase).toBe('seal'); // built again once
    s.f.sealStep(ep, s.f.token, performance.now(), pme);
    await s.f.sealing;
    expect(s.f.ep).toBeUndefined();
    expect(s.lines).toEqual([]);
    s.pve.dispose();
  }, 20_000);

  it('only the roof would not go in: walled in, and the line says the roof is open (base: said as closed)', async () => {
    const s = rig({ refuse: (p) => p.x === 0 && p.y === F + 2 && p.z === 0, health: 6 });
    s.ents.set(7n, mob(7n, 'minecraft:zombie', { x: 6.5, y: F, z: 0.5 }));
    const ep: Ep = { phase: 'seal', bites: 0, start: { ...pme }, startAt: performance.now() };
    s.f.ep = ep;
    s.f.sealStep(ep, s.f.token, performance.now(), pme);
    await s.f.sealing;
    s.f.sealStep(ep, s.f.token, performance.now(), pme);
    await s.f.sealing;
    expect(ep.phase).toBe('sealed');
    expect(s.lines).toHaveLength(1);
    expect(s.lines[0]).toMatch(/^walled myself in at health 6 of 20 \(.*\), the roof open: I come out once they are gone$/);
    s.pve.dispose();
  }, 20_000);

  it('a flower in a ring cell: the floor digs it and closes the shell (base: the cell and the one over it open)', async () => {
    const s = rig({ plants: [k(1, F, 0)], health: 6 });
    s.ents.set(7n, mob(7n, 'minecraft:zombie', { x: 6.5, y: F, z: 0.5 }));
    const ep: Ep = { phase: 'seal', bites: 0, start: { ...pme }, startAt: performance.now() };
    s.f.ep = ep;
    s.f.sealStep(ep, s.f.token, performance.now(), pme);
    await s.f.sealing;
    expect(ep.phase).toBe('sealed');
    expect(s.grid.isSolid(1, F, 0)).toBe(true);
    expect(s.lines[0]).toMatch(/^walled myself in at health 6 of 20 .*: I come out once they are gone$/);
    s.pve.dispose();
  }, 20_000);
});

describe('Track M14 W6: the take-down counts the drops that come a moment after their dig', () => {
  it('drops picked up 0.3 s after each dig: `picked up 10 blocks` (base: the count read at once, nothing said)', async () => {
    const s = rig({ health: 6, pickupMs: 300 });
    s.ents.set(50n, mob(50n, 'minecraft:player', { x: 4.5, y: F + 1.62, z: 0.5 }, { username: 'Helper' }));
    const now = performance.now();
    const placed: Vec3[] = [];
    for (const dy of [0, 1]) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) placed.push({ x: dx, y: F + dy, z: dz });
    placed.push({ x: 1, y: F + 2, z: 0 }, { x: 0, y: F + 2, z: 0 });
    for (const p of placed) s.grid.add(p.x, p.y, p.z);
    const ep: Ep = { phase: 'sealed', sealedAt: now - 30_000, bites: 0, start: { ...pme }, startAt: now - 30_000, shell: { why: 'test', near: 'nothing near', healthIn: 6, placed, repairs: 0, said: true } };
    s.f.ep = ep;
    s.f.sealStep(ep, s.f.token, now, pme);
    s.f.sealStep(ep, s.f.token, now + 2001, pme);
    await s.f.sealing;
    expect(s.lines.at(-1)).toBe('out of my shell after 32 s: the mobs are gone and a player is here; health 6 -> 6 of 20; picked up 10 blocks');
    s.pve.dispose();
  }, 20_000);
});

describe('Track M14 W1: with fleeFly on the elytra flee comes first, the shell where it is not ready', () => {
  it('too hungry to outrun a zombie, no blade carried: fly when the flight is ready, the shell when it is not or was just tried', () => {
    const s = rig({ health: 6, food: 6 });
    s.inventory.setItem(0, 1, null);
    s.pve.settings.set('fleeFly', true);
    s.ents.set(8n, mob(8n, 'minecraft:zombie', { x: 4.5, y: F, z: 0.5 }));
    let ready = true;
    s.pve.fleeFlight = { ready: () => ready, go: () => new Promise(() => undefined), cancel: () => false, active: () => false };
    expect(s.f.floorFor(pme, true)).toBe('fly');
    ready = false;
    expect(s.f.floorFor(pme, true)).toBe('seal');
    ready = true;
    (s.f as unknown as { flyAt: number }).flyAt = performance.now(); // a flee just asked (refused: no takeoff)
    expect(s.f.floorFor(pme, true)).toBe('seal');
    s.pve.dispose();
  });
});

// ---- the harness: low health and hunger ----

describe('Track M14 W1: `!test mobs` keeps or sets the health and the food', () => {
  it('parses keephealth, keepfood, health N, food N (base: usage)', () => {
    expect(parseMobsArgs(['zombie4', '2', 'keephealth', 'keepfood'])).toMatchObject({ set: 'zombie4', runs: 2, keepHealth: true, keepFood: true });
    expect(parseMobsArgs(['zombie4', 'health', '6', 'food', '4', '90s'])).toMatchObject({ health: 6, food: 4, seconds: 90, runs: 1 });
    expect(parseMobsArgs(['zombie4', 'health', '5.5'])).toMatchObject({ health: 5.5 });
    expect(parseMobsArgs(['zombie4', 'health'])).toHaveProperty('error');
    expect(parseMobsArgs(['zombie4', 'health', '0'])).toHaveProperty('error');
    expect(parseMobsArgs(['zombie4', 'food', '21'])).toHaveProperty('error');
    expect(parseMobsArgs(['zombie4', 'keephealth', 'health', '6'])).toHaveProperty('error');
    expect(vitalsText({ health: 6, keepFood: true })).toBe(', from health 6 food kept');
    expect(vitalsText({})).toBe('');
  });

  /** a server for the harness: /effect saturation and instant_health fill, hunger drains saturation then food, /damage lands a share by cause. */
  function server(o: { land?: Record<string, number>; health?: number; food?: number; slots?: ItemStack[] } = {}) {
    const st = { health: o.health ?? 20, food: o.food ?? 20, sat: 5 };
    const sent: string[] = [];
    const ports: HarnessPorts = {
      run: (c) => {
        sent.push(c);
        let m = /^\/effect @s hunger 1 (\d+) true$/.exec(c);
        if (m) {
          let ex = (Number(m[1]) + 1) * 0.1; // a second of hunger: 0.005 x (level + 1) a tick
          while (ex >= 4) {
            ex -= 4;
            if (st.sat > 0) st.sat--;
            else st.food = Math.max(0, st.food - 1);
          }
        }
        m = /^\/damage @s (\d+) (\S+)$/.exec(c);
        if (m) {
          const share = o.land?.[m[2]!] ?? 1;
          st.health = Math.max(0.5, st.health - Number(m[1]) * share);
        }
        if (c.startsWith('/effect @s instant_health')) st.health = 20;
        if (c.startsWith('/effect @s saturation')) {
          st.food = 20;
          st.sat = 20;
        }
        return Promise.resolve({ ok: true, command: c, successCount: 1, params: [], ms: 1 } as never);
      },
      position: () => ({ x: 0, y: 0, z: 0 }),
      health: () => st.health,
      food: () => st.food,
      onGround: () => true,
      gliding: () => false,
      view: () => ({ slots: o.slots ?? [], worn: { head: null, chest: null, legs: null, feet: null, offhand: null } }),
      waitChunks: () => Promise.resolve(),
      sleep: () => Promise.resolve(),
      now: () => 0,
      log: { info: () => undefined, warn: () => undefined, debug: () => undefined, error: () => undefined },
    };
    return { st, sent, harness: new Harness(ports) };
  }

  it('the restore keeps what it is told to (base: instant_health and saturation every run)', async () => {
    const s = server({ health: 7, food: 6 });
    await s.harness.restore(undefined, [], 0, { keepHealth: true, keepFood: true });
    expect(s.sent.filter((c) => c.startsWith('/effect'))).toEqual([]);
    expect(s.st).toMatchObject({ health: 7, food: 6 });
    await s.harness.restore(undefined, [], 0, { keepHealth: true });
    expect(s.sent).toEqual(['/effect @s saturation 1 4 true']);
    expect(s.st.health).toBe(7);
  });

  it('setVitals: the food by hunger bursts, then the health by /damage; a cause the armour cuts gives way to the next', async () => {
    const s = server({ land: { override: 0.3 } }); // the armour takes 70 % of `override`, `void` lands in full
    const r = await s.harness.setVitals({ health: 6, food: 4 });
    expect(r.ok).toBe(true);
    expect(s.st.food).toBe(4);
    expect(s.st.health).toBeGreaterThanOrEqual(6);
    expect(s.st.health).toBeLessThan(7);
    const damages = s.sent.filter((c) => c.startsWith('/damage'));
    expect(damages[0]).toBe(`/damage @s 14 ${VITALS_CAUSES[0]}`);
    expect(damages.slice(1).every((c) => c.endsWith(' void'))).toBe(true);
    // the food first (hunger bursts before any /damage)
    expect(s.sent.findIndex((c) => c.startsWith('/effect @s hunger'))).toBeLessThan(s.sent.findIndex((c) => c.startsWith('/damage')));
  });

  it('setVitals: a food under 18 with bread carried is refused at once (the bot eats it back), nothing sent; 18 and up goes', async () => {
    const fed = server({ slots: [stack('bread', 8)] });
    const r = await fed.harness.setVitals({ health: 6, food: 4 });
    expect(r.ok).toBe(false);
    expect(r.why).toBe('it carries bread and eats under food 18: take its food out first, or ask food 18 or more');
    expect(fed.sent).toEqual([]);
    const high = server({ slots: [stack('bread', 8)] });
    expect((await high.harness.setVitals({ food: 18 })).ok).toBe(true);
  });

  it('a series with health 6 food 4: the restore, then the vitals, then the summons; the run line says where it started', async () => {
    const calls: string[] = [];
    let health = 20;
    let food = 20;
    const ents = new Map<bigint, EntityInfo>();
    const recs: MobRecord[] = [];
    const ports: MobSeriesPorts = {
      run: (cmd) => {
        calls.push(cmd.split(' ')[0]!);
        return Promise.resolve({ ok: true });
      },
      restore: (_s, opts) => {
        calls.push(`restore ${JSON.stringify(opts ?? {})}`);
        return Promise.resolve({ ok: true, steps: [], commands: 0 });
      },
      vitals: (t) => {
        calls.push(`vitals ${JSON.stringify(t)}`);
        health = t.health ?? health;
        food = t.food ?? food;
        return Promise.resolve({ ok: true, steps: [] });
      },
      position: () => ({ x: 0.5, y: -60, z: 0.5 }),
      home: () => undefined,
      health: () => health,
      food: () => food,
      deaths: () => 0,
      recovered: () => Promise.resolve(),
      entities: () => ents,
      dead: () => false,
      counters: () => ({ reflex: 0, taken: {}, floors: {} }),
      onDamage: () => () => undefined,
      say: () => undefined,
      write: (r) => recs.push(r as MobRecord),
      now: () => Date.now(),
      sleep: () => Promise.resolve(),
    };
    const spec = parseMobsArgs(['zombie', 'health', '6', 'food', '4', '10s']);
    if ('error' in spec) throw new Error(spec.error);
    let t = 0;
    const s = new MobSeries(spec, { ...ports, now: () => (t += 1000) }, 'm1ttest');
    await s.run();
    expect(calls.slice(0, 3)).toEqual(['restore {}', 'vitals {"health":6,"food":4}', '/summon']);
    const run = recs.find((r) => r.type === 'mobs')!;
    expect(run).toMatchObject({ startHealth: 6, startFood: 4 });
    expect(mobRunLine(run)).toMatch(/^test mobs zombie run 1\/1 from health 6 food 4: /);
    // keephealth keepfood: the restore is told, no vitals
    calls.length = 0;
    const keep = parseMobsArgs(['zombie', 'keephealth', 'keepfood', '10s']);
    if ('error' in keep) throw new Error(keep.error);
    await new MobSeries(keep, { ...ports, now: () => (t += 1000) }, 'm1ttest').run();
    expect(calls[0]).toBe('restore {"keepHealth":true,"keepFood":true}');
    expect(calls.some((c) => c.startsWith('vitals'))).toBe(false);
    // vitals not reached: the run is not run, and its line says why (base: `0 left after 0 s`, no reason)
    recs.length = 0;
    const said: string[] = [];
    const failing: MobSeriesPorts = { ...ports, say: (m) => said.push(m), vitals: () => Promise.resolve({ ok: false, steps: [], why: 'food 9 after 12 bursts' }), now: () => (t += 1000) };
    await new MobSeries(spec, failing, 'm1ttest').run();
    expect(said.find((m) => m.startsWith('test mobs zombie run 1/1'))).toBe('test mobs zombie run 1/1: not run (health / food: food 9 after 12 bursts)');
  });

  it('what the series says after the operator check reaches the player: `quiet`, not `verbose` (base: verbose, never in the game)', async () => {
    const { chat, settings } = afkChat();
    const lines: { text: string; level: string }[] = [];
    chat.onSaid((l) => lines.push({ text: l.text, level: l.level }));
    settings.set('testMode', 'on');
    chat.handle({ type: 'announcement', source: 'Server', message: '[Server] !test mobs zombie 1 10s', body: '!test mobs zombie 1 10s', xuid: '', truth: false });
    await new Promise((r) => setTimeout(r, 20));
    // not spawned: the operator check fails after the handler returned; its refusal is the answer
    const refusal = lines.find((l) => l.text.startsWith('test: the test harness needs cheats on'));
    expect(refusal).toBeDefined();
    expect(refusal!.level).toBe('quiet');
  });
});
