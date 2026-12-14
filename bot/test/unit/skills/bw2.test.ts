// Track BW2 (decision 0172 addendum, docs/dev/pve.md "The bow"): the bow's faults from Realm check 17. The arrows carried
// under `mobBow` kept whatever home holds; the bow before the dodge on a lone archer, and the flight's start line naming
// its cause; arrows through water, misses in a row, a mob that hits the bot first; things in the line (an armour stand, a
// cart, a painting, an item frame); a place a short walk off with a line on a mob on a pillar's top.
import { describe, expect, it } from 'vitest';
import type { EntityInfo, ItemStack, Vec3 } from '../../../src/world/types.ts';
import type { GridLike } from '../../../src/skills/combat/targeting.ts';
import type { TerrainClass } from '../../../src/skills/terrain/classify.ts';
import { aimAt, ARROW_MODEL, arrowPath, bowChoice, BowShooter, bowTarget, bystander, flight, hitterFirst, lineStand, type ArrowModel, type BowView } from '../../../src/skills/combat/bow.ts';
import { BowProcess } from '../../../src/tasks/bow-guard.ts';
import { junkOf, junkPickup } from '../../../src/skills/inventory/junk.ts';
import { PveController } from '../../../src/tasks/pve.ts';
import { Inventory } from '../../../src/world/inventory.ts';
import type { Logger } from '../../../src/log.ts';
import { FakeLoop, FakeMover, FakeSource, mob } from './pve-fakes.ts';

const ent = (id: number, type: string, pos: Vec3): EntityInfo => ({
  runtimeId: BigInt(id),
  uniqueId: BigInt(id),
  type: `minecraft:${type}`,
  pos,
  vel: { x: 0, y: 0, z: 0 },
  yaw: 0,
  pitch: 0,
  headYaw: 0,
  onGround: true,
  updatedAt: 0,
});

const cell = (name: string, solid: boolean, water = false): TerrainClass =>
  ({ name, boxes: solid ? [[0, 0, 0, 1, 1, 1]] : [], top: solid ? 1 : 0, floor: solid, floorShape: solid, liquidHeight: water ? 8 / 9 : 0, ...(water ? { liquid: 'water' } : {}) }) as unknown as TerrainClass;

/** flat ground at y 0 (solid under it); `water` cells (feet cells under y 0 too), `solid` cells, `named` cells with no box. */
function world(o: { water?: (x: number, y: number, z: number) => boolean; solid?: (x: number, y: number, z: number) => boolean; named?: Map<string, string> } = {}): GridLike {
  const w = o.water ?? (() => false);
  const s = o.solid ?? (() => false);
  const solid = (x: number, y: number, z: number): boolean => (y < 0 && !w(x, y, z)) || s(x, y, z);
  return {
    stand: (x, y, z) => (solid(x, y - 1, z) && !solid(x, y, z) && !solid(x, y + 1, z) && !w(x, y, z) ? y : NaN),
    cls: (x, y, z) => {
      const n = o.named?.get(`${x},${y},${z}`);
      if (n) return cell(n, false);
      if (w(x, y, z)) return cell('water', false, true);
      return cell(solid(x, y, z) ? 'stone' : 'air', solid(x, y, z));
    },
  };
}

const ME = { x: 0.5, y: 0, z: 0.5 };
const EYE = { x: 0.5, y: 1.62, z: 0.5 };
const SELF = 1n;

const view = (entities: EntityInfo[], o: Partial<BowView> = {}): BowView => ({
  me: ME,
  entities,
  self: SELF,
  threat: (e) => /zombie|skeleton|creeper|witch|drowned/.test(e.type),
  unreachable: () => false,
  ignored: () => false,
  vel: () => ({ x: 0, y: 0, z: 0 }),
  grid: world(),
  range: 32,
  ...o,
});

const lines = (): { log: Logger; lines: string[] } => {
  const out: string[] = [];
  const at = (msg: string): void => void out.push(msg);
  return { log: { debug: at, info: at, warn: at, error: at }, lines: out };
};

const stack = (name: string, count = 1, o: Partial<ItemStack> = {}): ItemStack => ({ name, networkId: 1, count, metadata: 0, ...o });

function pveRig(o: { health?: number; log?: Logger; grid?: GridLike } = {}) {
  const src = new FakeSource();
  const loop = new FakeLoop();
  const ents = new Map<bigint, EntityInfo>();
  const inv = new Inventory(() => null, () => 1n);
  const mover = Object.assign(new FakeMover(), { collect: () => Promise.resolve({ ok: true }) });
  if (o.grid) Object.assign(mover.nav, { grid: o.grid }); // the map the dodge walks on (flat ground at y 0)
  const pve = new PveController({ source: src, world: { entities: ents, inventory: inv, self: { runtimeId: 1n, health: o.health ?? 20 } }, loop, skills: mover, home: () => undefined, shelter: () => undefined, inactive: () => false, options: { guard: { on: true, radius: 16 } }, ...(o.log ? { log: o.log } : {}) });
  src.emit('start_game', { entity_id: -42n });
  src.emit('set_health', { health: o.health ?? 20 });
  pve.settings.set('mobReflex', false);
  const me = { x: 20.5, y: o.grid ? 0 : -60, z: 0.5 };
  loop.pos = me;
  return { src, loop, ents, inv, pve, me };
}

describe('fault 1: the arrows carried under mobBow are the bow\'s, whatever home holds', () => {
  const items = [
    { slot: 0, name: 'bow', count: 1 },
    { slot: 5, name: 'arrow', count: 57 },
  ];
  it('the junk rule throws none of the kept arrows with 1064 at home (RC17: `picked up junk with the drops (57 arrow)`)', () => {
    expect(junkOf(items, { stored: { arrow: 1064 } }).some((p) => p.name === 'arrow')).toBe(true); // mobBow off: as before
    expect(junkOf(items, { stored: { arrow: 1064 }, keep: new Set([0, 5]), bowGear: true }).filter((p) => p.name === 'arrow')).toEqual([]);
    // Track BK2: none of 100 carried is junk either (the unload stores what the bow's gear does not keep; before: 36 surplus)
    const many = [{ slot: 0, name: 'bow', count: 1 }, { slot: 5, name: 'arrow', count: 64 }, { slot: 6, name: 'arrow', count: 36 }];
    expect(junkOf(many, { stored: { arrow: 1064 }, bowGear: true }).filter((p) => p.name === 'arrow').reduce((a, p) => a + p.count, 0)).toBe(0);
  });
  it('a pickup tops the bow\'s arrows up to 64 (before: 1064 at home made any arrow on the ground junk)', () => {
    expect(junkPickup({ name: 'arrow', count: 10 }, items, { stored: { arrow: 1064 } })).toBe(true); // off: left
    expect(junkPickup({ name: 'arrow', count: 10 }, items, { stored: { arrow: 1064 }, bowGear: true })).toBe(false);
    expect(junkPickup({ name: 'arrow', count: 10 }, [{ slot: 0, name: 'bow', count: 1 }, { slot: 5, name: 'arrow', count: 64 }], { stored: { arrow: 1064 }, bowGear: true })).toBe(true);
  });
  it('the controller\'s pickup and throw: the bow and its arrows kept while mobBow is on', () => {
    const r = pveRig();
    r.inv.setItem(0, 0, stack('bow'));
    r.inv.setItem(0, 5, stack('arrow', 57));
    r.pve.junkHave = () => ({ stored: { arrow: 1064, bow: 3 } });
    const arrow = stack('arrow', 6);
    expect(r.pve.pickupFilter().filter(arrow)).toBe(false); // mobBow off: home holds plenty
    r.pve.settings.set('mobBow', true);
    expect(r.pve.pickupFilter().filter(arrow)).toBe(true);
    r.pve.dispose();
  });
});

describe('fault 2: the bow before the dodge on a lone archer, and the flight\'s start line', () => {
  it('mobDodge on, no blade, a bow and arrows: a lone skeleton 15 off at full health is shot, not dodged (RC17: 36 to 41 s of dodge)', () => {
    const r = pveRig();
    r.pve.settings.set('mobDodge', true);
    r.pve.rules.bareArcher = false; // (the dodge's own branch: on the Realm the bow had taken bareArcher's already)
    r.ents.set(8n, mob(8n, 'minecraft:skeleton', { x: r.me.x, y: r.me.y, z: r.me.z + 15 }));
    r.inv.setItem(0, 27, stack('bow'));
    r.inv.setItem(0, 28, stack('arrow', 64));
    expect(r.pve.fleeReason(r.me)?.cause).toBe('dodge'); // mobBow off: the dodge as before
    r.pve.settings.set('mobBow', true);
    expect(r.pve.fleeReason(r.me)).toBeUndefined();
    r.ents.set(9n, mob(9n, 'minecraft:skeleton', { x: r.me.x + 9, y: r.me.y, z: r.me.z }));
    expect(r.pve.fleeReason(r.me)?.cause).toBe('dodge'); // two archers: the dodge as before
    r.pve.dispose();
  });
  it('the dodge started at full health is said as a dodge, not `recovering (health 20.0 < 14)`; it ends when the bow has a shot', () => {
    const l = lines();
    const r = pveRig({ log: l.log, grid: world() });
    r.pve.settings.set('mobDodge', true);
    r.pve.rules.bareArcher = false;
    r.ents.set(8n, mob(8n, 'minecraft:skeleton', { x: r.me.x, y: r.me.y, z: r.me.z + 15 }));
    r.inv.setItem(0, 27, stack('bow'));
    r.inv.setItem(0, 28, stack('arrow', 64));
    r.loop.step(12);
    const start = l.lines.find((s) => /^flee: .*running away/.test(s));
    expect(start).toBeDefined();
    expect(start).not.toContain('recovering');
    expect(start).toContain('dodging');
    expect(l.lines.some((s) => s.startsWith('flee: dodge ('))).toBe(true);
    r.pve.settings.set('mobBow', true);
    r.loop.step(12);
    expect(l.lines.some((s) => s.startsWith('flee: dodge over: the bow has a shot'))).toBe(true);
    r.pve.dispose();
  });
  it('a dodge under way goes on while another hostile is within 24 (bds-gaunt skeleton-4: one of 4 within 16 for a moment ended it, the next tick started it again)', () => {
    const l = lines();
    const r = pveRig({ log: l.log, grid: world() });
    r.pve.settings.set('mobDodge', true);
    r.pve.rules.bareArcher = false;
    r.ents.set(8n, mob(8n, 'minecraft:skeleton', { x: r.me.x, y: r.me.y, z: r.me.z + 10 }));
    r.ents.set(9n, mob(9n, 'minecraft:skeleton', { x: r.me.x, y: r.me.y, z: r.me.z - 20 }));
    r.inv.setItem(0, 27, stack('bow'));
    r.inv.setItem(0, 28, stack('arrow', 64));
    r.loop.step(12);
    expect(l.lines.some((s) => s.startsWith('flee: dodge ('))).toBe(true);
    r.pve.settings.set('mobBow', true);
    r.loop.step(12);
    expect(l.lines.some((s) => s.startsWith('flee: dodge over: the bow has a shot'))).toBe(false);
    r.ents.delete(9n);
    r.loop.step(12);
    expect(l.lines.some((s) => s.startsWith('flee: dodge over: the bow has a shot'))).toBe(true);
    r.pve.dispose();
  });
});

describe('fault 3: water, misses, a mob that hits the bot', () => {
  /** a pool 3 deep from z 3 on (y -3 to -1), its surface just under the ground's top */
  const pool = (x: number, y: number, z: number): boolean => z >= 3 && z <= 40 && y >= -3 && y <= -1 && Math.abs(x) <= 4;
  it('the arrow in water keeps 0.6 of its speed a tick: a level shot goes 7 blocks in 6 ticks, not 18', () => {
    const wet = world({ water: (_x, y) => y >= -3 && y <= -1 });
    const a = flight(ARROW_MODEL, { x: 0.5, y: -1.5, z: 0.5 }, 0, 0, 3, 6, wet);
    const b = flight(ARROW_MODEL, { x: 0.5, y: -1.5, z: 0.5 }, 0, 0, 3, 6);
    expect(b[6]!.z).toBeGreaterThan(17);
    expect(a[6]!.z).toBeLessThan(8);
  });
  it('a drowned deep in water 15 off: no shot (RC17: 9 hits in 119 shots); one 5 off near the surface: shot', () => {
    const g = world({ water: pool });
    const deep = ent(10, 'drowned', { x: 0.5, y: -3, z: 15.5 });
    const air: ArrowModel = { speed: ARROW_MODEL.speed, gravity: ARROW_MODEL.gravity, drag: ARROW_MODEL.drag, spawnDy: ARROW_MODEL.spawnDy };
    expect(bowTarget(view([deep], { blade: false, grid: g, model: air }))?.e.runtimeId).toBe(10n); // the water not modelled: shot, as before
    expect(bowTarget(view([deep], { blade: false, grid: g }))).toBeUndefined();
    const aim = aimAt(ARROW_MODEL, EYE, { type: deep.type, pos: deep.pos, vel: { x: 0, y: 0, z: 0 } }, 1, 2, g);
    expect(aim === undefined || (aim.wet ?? 0) > 5 || (aim.arrive ?? 0) < 1.2).toBe(true);
    // (Track BW3: 5 off, not 4: from 4 off the path passes 0.05 from the pool's edge, a stop under ARROW_CLEAR)
    const near = ent(11, 'drowned', { x: 0.5, y: -2, z: 5.5 });
    expect(bowTarget(view([near], { blade: false, grid: g }))?.e.runtimeId).toBe(11n);
  });
  it('the shooter draws on a drowned deep in water and never lets go: it ends with the water named', async () => {
    const g = world({ water: pool });
    const r = shooterRig([ent(10, 'drowned', { x: 0.5, y: -3, z: 15.5 })], { grid: g });
    let res: { end: string; why?: string } | undefined;
    void r.s.shoot(10n).then((x) => (res = x));
    r.loop.step(80);
    await Promise.resolve();
    expect(r.s.stats.shots).toBe(0);
    expect(res?.end).toBe('no_line');
    expect(res?.why).toBe('the water slows the arrow');
  });
  it('three misses in a row end the shot (`misses`), and the process leaves the mob 30 s', async () => {
    const r = shooterRig([ent(10, 'skeleton', { x: 0.5, y: 0, z: 15.5 })]);
    let res: { end: string } | undefined;
    void r.s.shoot(10n).then((x) => (res = x));
    r.loop.step(140);
    await Promise.resolve();
    expect(res?.end).toBe('misses');
    expect(r.s.stats.misses).toBe(3);
    // the process: a `misses` end gives the mob up for BOW_MISS_GIVE_UP_MS
    const gave: [bigint, number][] = [];
    let fin: ((x: { end: string; shots: number; hits: number }) => void) | undefined;
    const pick = { e: ent(10, 'skeleton', { x: 0.5, y: 0, z: 15.5 }), why: 'archer' as const, aim: { yaw: 0, pitch: -2, ticks: 5, point: { x: 0, y: 0, z: 0 }, dist: 15 }, dist: 15 };
    const shooter = { busy: false, shoot: () => new Promise((res2) => (fin = res2)), cancel: () => undefined };
    const p = new BowProcess({ enabled: () => true, pick: () => pick, stopWhy: () => undefined, shooter: shooter as never, weapon: () => undefined, cancel: () => undefined, giveUp: (id, ms) => gave.push([id, ms]), arrows: () => 5 });
    expect(p.wants()).toBe(true);
    p.start();
    fin!({ end: 'misses', shots: 3, hits: 0 });
    await Promise.resolve();
    expect(gave).toEqual([[10n, 30_000]]);
  });
  it('a mob that hit the bot comes first; nothing farther off is shot while it has no shot (the sword\'s turn)', () => {
    const zombie = ent(10, 'zombie', { x: 0.5, y: 0, z: 20.5 });
    const skel = ent(11, 'skeleton', { x: 12.5, y: 0, z: 0.5 });
    const o = { blade: true, unreachable: (e: EntityInfo) => e.runtimeId === 10n };
    expect(bowTarget(view([zombie, skel], o))?.e.runtimeId).toBe(10n); // nobody hit the bot: the zombie up the pillar
    const hit = { ...o, hitUs: (e: EntityInfo) => e.runtimeId === 11n };
    expect(bowTarget(view([zombie, skel], hit))).toBeUndefined(); // the skeleton hit it: the sword's, the zombie waits
    expect(hitterFirst(view([zombie, skel], hit), zombie)?.runtimeId).toBe(11n);
    expect(hitterFirst(view([zombie, skel], hit), skel)).toBeUndefined();
    // no blade: the archer that hit it before a nearer zombie the sword cannot reach
    const near = ent(12, 'zombie', { x: 0.5, y: 0, z: 9.5 });
    const far = ent(13, 'skeleton', { x: 18.5, y: 0, z: 0.5 });
    expect(bowTarget(view([near, far], { blade: false }))?.e.runtimeId).toBe(12n);
    expect(bowTarget(view([near, far], { blade: false, hitUs: (e) => e.runtimeId === 13n }))?.e.runtimeId).toBe(13n);
  });
  it('the shot is stopped for a mob nearer than its target that hit the bot (the process asks with the target)', () => {
    const asked: (EntityInfo | undefined)[] = [];
    const stops: (() => string | undefined)[] = [];
    const pick = { e: ent(10, 'zombie', { x: 0.5, y: 0, z: 20.5 }), why: 'out_of_reach' as const, aim: { yaw: 0, pitch: -2, ticks: 5, point: { x: 0, y: 0, z: 0 }, dist: 20 }, dist: 20 };
    const shooter = { busy: false, shoot: (_id: bigint, o: { stop: () => string | undefined }) => (stops.push(o.stop), new Promise(() => undefined)), cancel: () => undefined };
    const p = new BowProcess({ enabled: () => true, pick: () => pick, stopWhy: (t?: EntityInfo) => (asked.push(t), undefined), shooter: shooter as never, weapon: () => undefined, cancel: () => undefined, giveUp: () => undefined, arrows: () => 5 });
    expect(p.wants()).toBe(true);
    p.start();
    stops[0]!();
    expect(asked[0]?.runtimeId).toBe(10n);
  });
});

describe('fault 4: anything an arrow would hit is in the line', () => {
  const line = Array.from({ length: 15 }, (_, i) => ({ x: 0.5, y: 1.5, z: 0.5 + i }));
  const o = { self: SELF, target: 10n, threat: (e: EntityInfo) => e.type.includes('skeleton') };
  it('an armour stand, a minecart, a boat, a painting by the line: in the line (RC17: an armour stand broken by the second arrow)', () => {
    for (const t of ['armor_stand', 'minecart', 'chest_minecart', 'oak_boat', 'boat', 'ender_crystal']) expect(bystander(line, [ent(20, t, { x: 0.5, y: 1, z: 7.5 })], o)?.runtimeId, t).toBe(20n);
    // a painting's position is its middle: on the wall beside the line
    expect(bystander(line, [ent(21, 'painting', { x: 1.6, y: 2, z: 7.5 })], o)?.runtimeId).toBe(21n);
  });
  it('items, orbs and arrows are none; a stand off to the side is none', () => {
    for (const t of ['item', 'xp_orb', 'arrow']) expect(bystander(line, [ent(20, t, { x: 0.5, y: 1, z: 7.5 })], o), t).toBeUndefined();
    expect(bystander(line, [ent(20, 'armor_stand', { x: 4.5, y: 0, z: 7.5 })], o)).toBeUndefined();
  });
  it('an item frame\'s cell stops the arrow (frames have no collision box in the map)', () => {
    const named = new Map([['0,1,7', 'frame']]);
    const g = world({ named });
    const aim = aimAt(ARROW_MODEL, EYE, { type: 'minecraft:skeleton', pos: { x: 0.5, y: 0, z: 15.5 }, vel: { x: 0, y: 0, z: 0 } })!;
    expect(arrowPath(ARROW_MODEL, EYE, aim, ARROW_MODEL.speed, world()).stop).toBeUndefined();
    expect(arrowPath(ARROW_MODEL, EYE, aim, ARROW_MODEL.speed, g).stop).toBeDefined();
  });
});

describe('fault 5: a mob on a pillar\'s top out of the line: a place a short walk off with one', () => {
  /** a 3 x 3 pillar 8 high, its near edge 8.5 off (RC17's) */
  const pillar = (x: number, y: number, z: number): boolean => x >= -1 && x <= 1 && z >= 9 && z <= 11 && y >= 0 && y <= 7;
  const g = world({ solid: pillar });
  const zombie = ent(10, 'zombie', { x: 0.5, y: 8, z: 11.5 });
  const v = view([zombie], { grid: g, blade: true, unreachable: () => true });
  it('knocked back from the edge: no shot from here; the nearest place with a line is a few blocks back, and from there it is shot', () => {
    const c = bowChoice(v);
    expect(c.pick).toBeUndefined();
    expect(c.blocked?.e.runtimeId).toBe(10n);
    const at = lineStand(v, zombie)!;
    expect(at).toBeDefined();
    expect(Math.hypot(at.x - ME.x, at.z - ME.z)).toBeLessThanOrEqual(12);
    expect(at.z).toBeLessThan(ME.z); // back, not nearer the pillar
    expect(bowTarget({ ...v, me: at })?.e.runtimeId).toBe(10n);
    // only the guard's area: none within 3 of the bot
    expect(lineStand(v, zombie, (p) => Math.hypot(p.x - ME.x, p.z - ME.z) <= 3)).toBeUndefined();
  });
  it('the process walks there, at most twice a mob, then leaves it 10 s with why; with no place it says so and waits', async () => {
    const l = lines();
    const walks: Vec3[] = [];
    const gave: [bigint, number][] = [];
    let done: ((r: { ok: boolean }) => void) | undefined;
    let at: Vec3 | undefined = { x: 0.5, y: 0, z: -5.5 };
    const p = new BowProcess({
      enabled: () => true,
      pick: () => undefined,
      stand: () => ({ e: zombie, why: 'out_of_reach', dist: 11, at, from: ME }),
      walk: (to) => (walks.push(to), new Promise((res) => (done = res))),
      stopWhy: () => undefined,
      shooter: { busy: false, cancel: () => undefined } as never,
      weapon: () => undefined,
      cancel: () => undefined,
      giveUp: (id, ms) => gave.push([id, ms]),
      arrows: () => 5,
      log: l.log,
    });
    for (let i = 0; i < 2; i++) {
      expect(p.wants()).toBe(true);
      p.start();
      expect(walks).toHaveLength(i + 1);
      done!({ ok: true });
      await Promise.resolve();
    }
    expect(l.lines.filter((s) => s.includes('no clear line from here; stepping to 0 0 -6 (6 blocks) for one'))).toHaveLength(2);
    expect(p.wants()).toBe(false);
    expect(gave).toEqual([[10n, 10_000]]);
    expect(l.lines.at(-1)).toMatch(/still no clear line after 2 walks; left alone 10 s/);
    at = undefined;
    expect(p.wants()).toBe(false);
    expect(p.wants()).toBe(false);
    expect(l.lines.filter((s) => s.includes('nor from a place a short walk off'))).toHaveLength(1);
    expect(gave).toHaveLength(1);
  });
});

/** a fake tick loop: `step()` runs the before-step hooks, like the input loop's tick. */
function fakeLoop() {
  const hooks = new Set<() => void>();
  return {
    state: { pos: { ...ME } },
    command: {} as { yaw?: number; pitch?: number },
    setCommand(c: { yaw?: number; pitch?: number }) {
      this.command = { ...this.command, ...c };
    },
    onBeforeStep(fn: () => void) {
      hooks.add(fn);
      return () => hooks.delete(fn);
    },
    step(n = 1) {
      for (let i = 0; i < n; i++) for (const h of [...hooks]) h();
    },
  };
}

function shooterRig(entities: EntityInfo[], o: { grid?: GridLike } = {}) {
  const loop = fakeLoop();
  const slots: (ItemStack | null)[] = [stack('bow'), stack('arrow', 30)];
  const map = new Map(entities.map((e) => [e.runtimeId, e]));
  const s = new BowShooter({
    loop,
    queue: () => undefined,
    inventory: { slots, selected: 0 },
    hotbar: { select: () => true, rawItem: () => undefined },
    equip: () => Promise.resolve(true),
    unequip: () => undefined,
    entities: () => map,
    mobs: { get: (id: bigint) => (id === 10n ? ({ hurts: 0, dead: false } as never) : undefined) },
    grid: () => o.grid ?? world(),
    threat: (e) => /skeleton|zombie|drowned/.test(e.type),
    self: () => SELF,
  });
  return { s, loop };
}
