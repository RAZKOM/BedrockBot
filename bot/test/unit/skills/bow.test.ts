// Track BW1 (decision 0172, docs/dev/pve.md "The bow"): the arrow's flight as measured on BDS, the aim, the line of fire,
// the bystanders, the rule for when the bow is used, the shooter's draw and release, the bow kept as gear.
import { describe, expect, it } from 'vitest';
import type { EntityInfo, ItemStack, Vec3 } from '../../../src/world/types.ts';
import type { GridLike } from '../../../src/skills/combat/targeting.ts';
import type { TerrainClass } from '../../../src/skills/terrain/classify.ts';
import { aimAt, ARROW_MODEL, arrowPath, arrowsCarried, bandOf, bestBowSlot, bowGearSlots, bowScore, BowShooter, bowSpeed, bowTarget, bystander, flight, heightAt, meleeClose, type BowView } from '../../../src/skills/combat/bow.ts';
import { BowProcess, BOW_PRIORITY } from '../../../src/tasks/bow-guard.ts';
import { PRIORITY } from '../../../src/tasks/process/manager.ts';
import { SETTING_DEFS } from '../../../src/config/settings.ts';
import { PveController } from '../../../src/tasks/pve.ts';
import { Inventory } from '../../../src/world/inventory.ts';
import { FakeLoop, FakeMover, FakeSource, mob } from './pve-fakes.ts';

const ent = (id: number, type: string, pos: Vec3, username?: string): EntityInfo => ({
  runtimeId: BigInt(id),
  uniqueId: BigInt(id),
  type: `minecraft:${type}`,
  ...(username ? { username } : {}),
  pos,
  vel: { x: 0, y: 0, z: 0 },
  yaw: 0,
  pitch: 0,
  headYaw: 0,
  onGround: true,
  updatedAt: 0,
});

/** a flat world: solid under y 0, `walls` solid cells. */
function grid(walls: Vec3[] = []): GridLike {
  const solid = new Set(walls.map((w) => `${w.x},${w.y},${w.z}`));
  const cell = (s: boolean): TerrainClass => ({ boxes: s ? [[0, 0, 0, 1, 1, 1]] : [], top: s ? 1 : 0 }) as unknown as TerrainClass;
  return {
    stand: (_x, y) => (y === 0 ? 0 : NaN),
    cls: (x, y, z) => cell(y < 0 || solid.has(`${x},${y},${z}`)),
  };
}

const ME = { x: 0.5, y: 0, z: 0.5 };
const EYE = { x: 0.5, y: 1.62, z: 0.5 };
const SELF = 1n;

const view = (entities: EntityInfo[], o: Partial<BowView> = {}): BowView => ({
  me: ME,
  entities,
  self: SELF,
  threat: (e) => /zombie|skeleton|creeper|witch|phantom|spider/.test(e.type),
  unreachable: () => false,
  ignored: () => false,
  vel: () => ({ x: 0, y: 0, z: 0 }),
  grid: grid(),
  range: 32,
  ...o,
});

describe('the arrow as BDS flies it', () => {
  it('a draw of n ticks gives the measured speed; under 3 ticks no arrow', () => {
    // bow-probe draw (the server's own use count): 2 none, 3 0.32, 4 0.44, 7 0.82, 8 0.95, 10 1.24, 12 1.55, 14 1.86, 20 3.0, 40 2.97
    expect(bowSpeed(2)).toBe(0);
    for (const [t, v] of [
      [3, 0.32],
      [4, 0.44],
      [7, 0.82],
      [8, 0.95],
      [10, 1.24],
      [12, 1.55],
      [14, 1.86],
      [20, 3.0],
      [40, 2.97],
    ] as const)
      expect(Math.abs(bowSpeed(t) - v)).toBeLessThan(0.07);
  });

  it('the path of a full draw at pitch -30 matches the one watched on BDS', () => {
    // watched: 6 ticks after the spawn 15.095 on, 7.903 up (from the eye), the vertical speed 1.114
    const p = flight(ARROW_MODEL, EYE, 0, -30, 2.981, 6)[6]!;
    expect(Math.abs(p.z - EYE.z - 15.095)).toBeLessThan(0.1);
    expect(Math.abs(p.y - EYE.y - 7.903)).toBeLessThan(0.1);
    expect(Math.abs(p.x - EYE.x)).toBeLessThan(1e-6);
  });

  it('a level full draw comes down to the ground about 24.5 blocks out, as measured', () => {
    // pitch 0, eye 1.62 over flat ground: landed 24.5 to 25.9 out (20 ticks and more)
    let d = 20;
    while (heightAt(ARROW_MODEL, 0, 3, d)!.dy > -1.62) d += 0.1;
    expect(d).toBeGreaterThan(23.5);
    expect(d).toBeLessThan(26.5);
  });
});

describe('the aim', () => {
  it('a mob standing 6 to 30 off: the low arc meets its body', () => {
    for (const dz of [6, 10, 20, 30]) {
      const z = ent(5, 'zombie', { x: 0.5, y: 0, z: 0.5 + dz });
      const a = aimAt(ARROW_MODEL, EYE, { type: z.type, pos: z.pos, vel: { x: 0, y: 0, z: 0 } })!;
      expect(a).toBeDefined();
      const p = flight(ARROW_MODEL, EYE, a.yaw, a.pitch, 3, Math.ceil(a.ticks) + 1);
      const at = p.find((q, i) => i > 0 && q.z >= z.pos.z)!;
      expect(at.y).toBeGreaterThan(0.3);
      expect(at.y).toBeLessThan(1.7);
      if (dz >= 20) expect(a.pitch).toBeLessThan(0); // up: from 20 on the drop is more than the 0.6 the arrow starts over the body's middle
    }
  });

  it('a mob walking across: the aim leads it by the flight time', () => {
    const z = ent(5, 'zombie', { x: 0.5, y: 0, z: 20.5 });
    const still = aimAt(ARROW_MODEL, EYE, { type: z.type, pos: z.pos, vel: { x: 0, y: 0, z: 0 } })!;
    const moving = aimAt(ARROW_MODEL, EYE, { type: z.type, pos: z.pos, vel: { x: 0.2, y: 0, z: 0 } })!;
    // it walks to +x: the point is (ticks + 2) x 0.2 to its side
    expect(moving.point.x - z.pos.x).toBeCloseTo((moving.ticks + 2) * 0.2, 1);
    expect(moving.yaw).toBeLessThan(still.yaw); // yaw -90 is +x
  });

  it('beyond any arc: no aim', () => {
    expect(aimAt(ARROW_MODEL, EYE, { type: 'minecraft:zombie', pos: { x: 0.5, y: 0, z: 200 }, vel: { x: 0, y: 0, z: 0 } })).toBeUndefined();
  });
});

describe('the line of fire', () => {
  const aim20 = aimAt(ARROW_MODEL, EYE, { type: 'minecraft:skeleton', pos: { x: 0.5, y: 0, z: 20.5 }, vel: { x: 0, y: 0, z: 0 } })!;

  it('a wall between stops the arrow; open ground or a wall right behind the mob does not', () => {
    expect(arrowPath(ARROW_MODEL, EYE, aim20, 3, grid()).stop).toBeUndefined();
    expect(arrowPath(ARROW_MODEL, EYE, aim20, 3, grid([{ x: 0, y: 1, z: 10 }])).stop).toBeDefined();
    // the cell the mob stands against (its back to a wall)
    expect(arrowPath(ARROW_MODEL, EYE, aim20, 3, grid([{ x: 0, y: 1, z: 21 }])).stop).toBeUndefined();
  });

  it('a player, a villager or a cow near the line, or past the mob where a miss flies on: a bystander; a zombie is none', () => {
    const p = arrowPath(ARROW_MODEL, EYE, aim20, 3, grid());
    const pts = [...p.to, ...p.over];
    const threat = (e: EntityInfo) => /zombie|skeleton/.test(e.type);
    const o = { self: SELF, target: 9n, threat };
    expect(bystander(pts, [ent(2, 'player', { x: 2, y: 1.62, z: 10 }, 'Owner')], o)?.username).toBe('Owner'); // 1.5 off: within 2
    expect(bystander(pts, [ent(2, 'player', { x: 6, y: 1.62, z: 10 }, 'Owner')], o)).toBeUndefined();
    expect(bystander(pts, [ent(3, 'villager_v2', { x: 1.2, y: 0, z: 12 })], o)?.type).toBe('minecraft:villager_v2');
    expect(bystander(pts, [ent(4, 'cow', { x: 0.5, y: 0, z: 28 })], o)?.type).toBe('minecraft:cow'); // 7 past the skeleton
    expect(bystander(pts, [ent(5, 'zombie', { x: 0.8, y: 0, z: 10 })], o)).toBeUndefined();
    expect(bystander(pts, [ent(6, 'item', { x: 0.5, y: 0, z: 10 })], o)).toBeUndefined();
    expect(bystander(pts, [ent(7, 'wolf', { x: 0.5, y: 0, z: 15 })], o)?.type).toBe('minecraft:wolf'); // a pet: no threat
  });
});

describe('when the bow is used (bowTarget)', () => {
  const skel = ent(10, 'skeleton', { x: 0.5, y: 0, z: 15.5 });
  /** the skeleton where the sword cannot get at it (on a pillar, across water) */
  const OUT: Partial<BowView> = { unreachable: (e) => e.runtimeId === 10n };
  it('an archer 15 off out of the sword\'s reach is shot; one the sword reaches, or at 3, is the sword\'s', () => {
    expect(bowTarget(view([skel], OUT))?.why).toBe('archer');
    expect(bowTarget(view([skel]))).toBeUndefined();
    expect(bowTarget(view([ent(10, 'skeleton', { x: 0.5, y: 0, z: 3 })]))).toBeUndefined();
  });
  it('a melee mob within 6 the sword can get at: no bow (a hostile across water: the bow)', () => {
    const z = ent(11, 'zombie', { x: 3, y: 0, z: 0.5 });
    expect(bowTarget(view([skel, z]))).toBeUndefined();
    expect(meleeClose(view([skel, z]))?.runtimeId).toBe(11n);
    expect(bowTarget(view([skel, z], { unreachable: (e) => e.runtimeId === 11n }))?.why).toBe('out_of_reach'); // the near one first
  });
  it('a zombie 12 off on foot is the sword\'s; one the sword cannot get at is shot', () => {
    const z = ent(11, 'zombie', { x: 0.5, y: 0, z: 12.5 });
    expect(bowTarget(view([z]))).toBeUndefined();
    expect(bowTarget(view([z], { unreachable: () => true }))?.why).toBe('out_of_reach');
  });
  it('a creeper from 9 to 16 first, a flyer, a witch', () => {
    const c = ent(12, 'creeper', { x: 0.5, y: 0, z: 10.5 });
    expect(bowTarget(view([skel, c]))?.why).toBe('creeper');
    expect(bowTarget(view([ent(12, 'creeper', { x: 0.5, y: 0, z: 20.5 })]))).toBeUndefined();
    expect(bowTarget(view([ent(12, 'creeper', { x: 0.5, y: 0, z: 7.5 })]))).toBeUndefined(); // too close to finish a draw
    // (Track BW4: a phantom only while it dives at the bot from far enough for a draw, or near and hurt; a blaze as any flyer)
    expect(bowTarget(view([ent(13, 'phantom', { x: 0.5, y: 8, z: 14.5 })], { motion: () => ({ x: 0, y: -0.15, z: -0.26 }) }))?.why).toBe('flyer');
    expect(bowTarget(view([ent(13, 'phantom', { x: 0.5, y: 8, z: 8.5 })]))).toBeUndefined();
    expect(bowTarget(view([ent(16, 'blaze', { x: 0.5, y: 8, z: 8.5 })], { threat: () => true }))?.why).toBe('flyer');
    expect(bowTarget(view([ent(14, 'witch', { x: 0.5, y: 0, z: 9.5 })]))?.why).toBe('witch');
  });
  it('never with a player or a villager in the line, never through a wall, never a calm neutral mob', () => {
    expect(bowTarget(view([skel, ent(2, 'player', { x: 1, y: 1.62, z: 8 }, 'Owner')], OUT))).toBeUndefined();
    expect(bowTarget(view([skel, ent(3, 'villager_v2', { x: 0.5, y: 0, z: 7 })], OUT))).toBeUndefined();
    expect(bowTarget(view([skel], { grid: grid([{ x: 0, y: 1, z: 8 }, { x: 0, y: 2, z: 8 }]), ...OUT }))).toBeUndefined();
    expect(bowTarget(view([ent(15, 'enderman', { x: 0.5, y: 0, z: 12 })], { unreachable: () => true }))).toBeUndefined();
  });
  it('with a blade an archer the sword can get at is the sword\'s; out of reach or with no blade the bow\'s; a witch the bow\'s from 4', () => {
    const s7 = ent(10, 'skeleton', { x: 0.5, y: 0, z: 7.5 });
    const w7 = ent(14, 'witch', { x: 0.5, y: 0, z: 7.5 });
    expect(bowTarget(view([s7], { blade: true }))).toBeUndefined();
    expect(bowTarget(view([w7], { blade: true }))?.why).toBe('witch');
    expect(bowTarget(view([s7], { blade: true, unreachable: () => true }))?.why).toBe('archer');
    expect(bowTarget(view([s7], { blade: false }))?.why).toBe('archer');
    expect(bowTarget(view([ent(10, 'skeleton', { x: 0.5, y: 0, z: 15.5 })], { blade: true }))).toBeUndefined();
  });
  it('no blade, a bow and arrows, mobBow on: an archer is shot, not run from (bareArcher), down to 14 health with a shot, or to the low rule while shooting; never with another hostile near or no shot', () => {
    const src = new FakeSource();
    const loop = new FakeLoop();
    const ents = new Map<bigint, EntityInfo>();
    const inv = new Inventory(() => null, () => 1n);
    const pve = new PveController({ source: src, world: { entities: ents, inventory: inv, self: { runtimeId: 1n, health: 20 } }, loop, skills: Object.assign(new FakeMover(), { collect: () => Promise.resolve({ ok: true }) }), home: () => undefined, shelter: () => undefined, inactive: () => false, options: { guard: { on: true, radius: 16 } } });
    src.emit('start_game', { entity_id: -42n });
    src.emit('set_health', { health: 20 });
    pve.settings.set('mobReflex', false);
    const me = { x: 20.5, y: -60, z: 0.5 };
    loop.pos = me;
    ents.set(8n, mob(8n, 'minecraft:skeleton', { x: me.x, y: me.y, z: me.z + 9 }));
    inv.setItem(0, 27, { name: 'bow', networkId: 5, count: 1, metadata: 0 });
    inv.setItem(0, 28, { name: 'arrow', networkId: 6, count: 64, metadata: 0 });
    expect(pve.bareArcher(me)?.runtimeId).toBe(8n); // mobBow off: run as before
    pve.settings.set('mobBow', true);
    expect(pve.bareArcher(me)).toBeUndefined();
    expect(pve.fleeReason(me)).toBeUndefined();
    inv.setItem(0, 28, null);
    expect(pve.bareArcher(me)?.runtimeId).toBe(8n); // no arrows: run
    inv.setItem(0, 28, { name: 'arrow', networkId: 6, count: 64, metadata: 0 });
    src.emit('set_health', { health: 13 });
    expect(pve.bareArcher(me)?.runtimeId).toBe(8n); // under 14: run
    void pve.bow.shoot(8n);
    expect(pve.bareArcher(me)).toBeUndefined(); // the bow fight on: finish it
    src.emit('set_health', { health: 7 });
    expect(pve.fleeReason(me)?.why).toBe('low'); // under fleeHealth 8: the low rule runs
    pve.bow.cancel();
    src.emit('set_health', { health: 20 });
    expect(pve.bareArcher(me)).toBeUndefined();
    ents.set(9n, mob(9n, 'minecraft:skeleton', { x: me.x + 8, y: me.y, z: me.z }));
    expect(pve.bareArcher(me)?.runtimeId).toBe(9n); // two shooters with a line: run as before (from the nearer)
    ents.delete(9n);
    expect(pve.bareArcher(me)).toBeUndefined();
    ents.set(12n, mob(12n, 'minecraft:creeper', { x: me.x - 4, y: me.y, z: me.z }));
    expect(pve.bareArcher(me)?.runtimeId).toBe(8n); // a creeper within 6 (another hostile near): run as before
    ents.delete(12n);
    expect(pve.bareArcher(me)).toBeUndefined();
    ents.set(13n, mob(13n, 'minecraft:zombie', { x: me.x - 12, y: me.y, z: me.z }));
    expect(pve.bareArcher(me)?.runtimeId).toBe(8n); // a zombie 12 off: not a lone archer, run as before
    pve.dispose();
  });
  it('no sword or axe carried: a zombie is shot at any range, a creeper within 6 still is not', () => {
    const z = ent(11, 'zombie', { x: 3, y: 0, z: 0.5 });
    expect(bowTarget(view([z], { blade: false }))?.why).toBe('no_blade');
    expect(meleeClose(view([z], { blade: false }))).toBeUndefined();
    const c = ent(12, 'creeper', { x: 3, y: 0, z: 0.5 });
    expect(meleeClose(view([c], { blade: false }))?.runtimeId).toBe(12n);
    expect(bowTarget(view([c, ent(13, 'skeleton', { x: 0.5, y: 0, z: 15.5 })], { blade: false }))).toBeUndefined();
  });
  it('a mob the bow gave up on, or past the range, is left', () => {
    expect(bowTarget(view([skel], OUT))?.why).toBe('archer');
    expect(bowTarget(view([skel], { ignored: () => true, ...OUT }))).toBeUndefined();
    expect(bowTarget(view([skel], { range: 10, ...OUT }))).toBeUndefined();
  });
});

describe('the bow and the arrows', () => {
  const st = (name: string, o: Partial<ItemStack> = {}): ItemStack => ({ name, networkId: 1, count: 1, metadata: 0, ...o });
  it('Infinity, then Power, then uses left; a bow on its last use is none', () => {
    expect(bowScore(st('bow', { enchants: [{ id: 22, lvl: 1 }] }))).toBeGreaterThan(bowScore(st('bow', { enchants: [{ id: 19, lvl: 5 }] })));
    expect(bowScore(st('bow', { enchants: [{ id: 19, lvl: 1 }] }))).toBeGreaterThan(bowScore(st('bow')));
    expect(bowScore(st('bow', { damage: 384 }))).toBe(0);
    expect(bowScore(st('crossbow'))).toBe(0);
    // the bow first; a crossbow when no bow is carried
    expect(bestBowSlot([st('crossbow'), st('bow', { damage: 300 })])).toBe(1);
    expect(bestBowSlot([st('stick'), st('crossbow')])).toBe(1);
  });
  it('the gear kept: the best bow and every arrow stack', () => {
    const slots = [st('diamond_sword'), st('bow', { damage: 100 }), null, st('arrow', { count: 40 }), st('bow', { enchants: [{ id: 19, lvl: 2 }] }), st('arrow', { count: 3 })];
    expect(bestBowSlot(slots)).toBe(4);
    expect([...bowGearSlots(slots)].sort()).toEqual([3, 4, 5]);
    expect(arrowsCarried(slots)).toBe(43);
    expect(bowGearSlots([st('arrow', { count: 5 })]).size).toBe(0); // no bow: the arrows are not gear
  });
  it('range bands', () => {
    expect([3, 8, 15, 23.9, 30].map(bandOf)).toEqual(['0-8', '8-16', '8-16', '16-24', '24+']);
  });
  it('`mobBow` is a setting, off by default', () => {
    expect((SETTING_DEFS as Record<string, { default: unknown }>).mobBow?.default).toBe(false);
  });
});

/** a fake tick loop: `step()` runs the before-step hooks, like the input loop's tick. */
function fakeLoop() {
  const hooks = new Set<() => void>();
  const cmds: { yaw?: number; pitch?: number }[] = [];
  return {
    state: { pos: { ...ME } },
    command: {} as { yaw?: number; pitch?: number },
    setCommand(c: { yaw?: number; pitch?: number }) {
      this.command = { ...this.command, ...c };
      cmds.push(c);
    },
    onBeforeStep(fn: () => void) {
      hooks.add(fn);
      return () => hooks.delete(fn);
    },
    step(n = 1) {
      for (let i = 0; i < n; i++) for (const h of [...hooks]) h();
    },
    hooks,
    cmds,
  };
}

function shooterRig(entities: EntityInfo[], o: { grid?: GridLike; hurts?: () => number; dead?: () => boolean; weapon?: string } = {}) {
  const loop = fakeLoop();
  const sent: { name: string; p: Record<string, unknown> }[] = [];
  const slots: (ItemStack | null)[] = [{ name: o.weapon ?? 'bow', networkId: 2, count: 1, metadata: 0 }, { name: 'arrow', networkId: 3, count: 10, metadata: 0 }];
  let unequips = 0;
  const map = new Map(entities.map((e) => [e.runtimeId, e]));
  const s = new BowShooter({
    loop,
    queue: (name, p) => sent.push({ name, p }),
    inventory: { slots, selected: 0 },
    hotbar: { select: () => true, rawItem: () => undefined },
    equip: () => Promise.resolve(true),
    unequip: () => void unequips++,
    entities: () => map,
    mobs: { get: (id: bigint) => (id === 10n ? ({ hurts: o.hurts?.() ?? 0, dead: o.dead?.() ?? false } as never) : undefined) },
    grid: () => o.grid ?? grid(),
    threat: (e) => /skeleton|zombie/.test(e.type),
    self: () => SELF,
  });
  const kinds = () => sent.map((x) => ((x.p.transaction as { transaction_type?: string; transaction_data?: { action_type?: string } } | undefined)?.transaction_data?.action_type ?? '?'));
  return { s, loop, sent, kinds, unequips: () => unequips, map };
}

describe('the shooter', () => {
  const skel = ent(10, 'skeleton', { x: 0.5, y: 0, z: 15.5 });

  it('draws, holds the aim, lets go only after a full draw with last tick\'s aim on the mark', () => {
    const r = shooterRig([skel]);
    void r.s.shoot(10n);
    r.loop.step(1);
    expect(r.sent).toHaveLength(1); // the use
    r.loop.step(20);
    expect(r.sent).toHaveLength(1); // drawing: 21 ticks
    r.loop.step(1);
    expect(r.sent).toHaveLength(2); // the release
    expect(r.s.stats.shots).toBe(1);
    expect(r.s.stats.arrows).toBe(1);
    expect(r.loop.command.yaw).toBeCloseTo(0, 3); // at the skeleton, due south
  });

  it('a mob that jumps aside just before the release: no release until the aim sent holds', () => {
    const r = shooterRig([skel]);
    void r.s.shoot(10n);
    r.loop.step(21);
    skel.pos = { x: 6.5, y: 0, z: 15.5 }; // the aim moves by 20 degrees in one tick
    r.loop.step(1);
    expect(r.s.stats.shots).toBe(0);
    for (let i = 0; i < 10 && r.s.stats.shots === 0; i++) r.loop.step(1); // the motion it seemed to have settles
    expect(r.s.stats.shots).toBe(1);
    skel.pos = { x: 0.5, y: 0, z: 15.5 };
  });

  it('a mob flying across at 0.6 a tick: let go on the look for a release now (the old rule, last look within 0.25 of this one, never let go)', () => {
    const ph = ent(10, 'phantom', { x: -6, y: 8, z: 14.5 });
    const r = shooterRig([ph]);
    void r.s.shoot(10n);
    for (let i = 0; i < 30 && r.s.stats.shots === 0; i++) {
      r.loop.step(1);
      ph.pos = { ...ph.pos, x: ph.pos.x + 0.6 };
    }
    expect(r.s.stats.shots).toBe(1);
  });

  it('an aim that never holds (the target jumps about every tick): it ends after 2 s at full draw, nothing loosed', async () => {
    const jumpy = ent(10, 'skeleton', { x: 0.5, y: 0, z: 15.5 });
    const r = shooterRig([jumpy]);
    const done = r.s.shoot(10n);
    for (let i = 0; i < 90; i++) {
      jumpy.pos = { x: i % 2 ? 2 : -1, y: 0, z: 15.5 }; // 3 blocks a tick: the lead flips each tick, the range holds
      r.loop.step(1);
    }
    const res = await done;
    expect(res.end).toBe('no_line');
    expect(res.why).toBe('the aim does not hold');
    expect(r.s.stats.shots).toBe(0);
    expect(r.unequips()).toBe(1);
  });
  it('a player in the line: the draw is held, never loosed; after 2 s it ends with the bow put away', async () => {
    const r = shooterRig([skel, ent(2, 'player', { x: 0.5, y: 1.62, z: 8 }, 'Owner')]);
    const done = r.s.shoot(10n);
    r.loop.step(80);
    const res = await done;
    expect(res.end).toBe('no_line');
    expect(res.why).toContain('Owner');
    expect(r.s.stats.shots).toBe(0);
    expect(r.unequips()).toBe(1);
  });

  it('a hit is the mob\'s hurt within the flight; its death ends the episode', async () => {
    let hurts = 0;
    let dead = false;
    const r = shooterRig([skel], { hurts: () => hurts, dead: () => dead });
    const done = r.s.shoot(10n);
    r.loop.step(22);
    expect(r.s.stats.shots).toBe(1);
    r.loop.step(5);
    hurts = 1;
    r.loop.step(1);
    expect(r.s.stats.hits).toBe(1);
    dead = true;
    r.loop.step(1);
    const res = await done;
    expect(res.end).toBe('dead');
    expect(res).toMatchObject({ shots: 1, hits: 1 });
    expect(r.s.stats.byRange['8-16']).toEqual({ shots: 1, hits: 1 });
  });

  it('a crossbow: loaded by a use held 27 ticks and let go (the arrow taken then), fired by a click when the aim holds', () => {
    const r = shooterRig([skel], { weapon: 'crossbow' });
    void r.s.shoot(10n);
    r.loop.step(1);
    expect(r.kinds()).toEqual(['click_air']);
    r.loop.step(26);
    expect(r.kinds()).toEqual(['click_air']);
    r.loop.step(1);
    expect(r.kinds()).toEqual(['click_air', 'release']);
    expect(r.s.stats).toMatchObject({ shots: 0, arrows: 1 });
    r.loop.step(1);
    expect(r.kinds()).toEqual(['click_air', 'release', 'click_air']); // the shot
    expect(r.s.stats).toMatchObject({ shots: 1, arrows: 1 });
    r.loop.step(1);
    expect(r.kinds()).toHaveLength(4); // the next load
  });

  it('no arrows: it ends at once', async () => {
    const r = shooterRig([skel]);
    (r.s as unknown as { d: { inventory: { slots: (ItemStack | null)[] } } }).d.inventory.slots[1] = null;
    const done = r.s.shoot(10n);
    r.loop.step(1);
    expect((await done).end).toBe('no_arrows');
  });
});

describe('the bow process', () => {
  it('ranks just over guard, under the in-place defence and the flee; wants only with the setting on and a pick', () => {
    expect(BOW_PRIORITY).toBeGreaterThan(PRIORITY.guard);
    expect(BOW_PRIORITY).toBeLessThan(PRIORITY.defend);
    let on = false;
    const pick = { e: ent(10, 'skeleton', { x: 0.5, y: 0, z: 15.5 }), why: 'archer' as const, aim: { yaw: 0, pitch: -2, ticks: 5, point: { x: 0, y: 0, z: 0 }, dist: 15 }, dist: 15 };
    const p = new BowProcess({ enabled: () => on, pick: () => pick, stopWhy: () => undefined, shooter: {} as never, weapon: () => undefined, cancel: () => undefined, giveUp: () => undefined, arrows: () => 5 });
    expect(p.wants()).toBe(false);
    on = true;
    expect(p.wants()).toBe(true);
  });
});
