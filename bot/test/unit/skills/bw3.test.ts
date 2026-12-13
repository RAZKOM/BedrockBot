// Track BW3 (decision 0172 addendum, docs/dev/pve.md "The bow"): the bow's faults from Realm check 18, the check before the
// bow goes on live. The bow and guard's sword swapping the body at night (a far zombie the map had no way to, a spider on
// a wall that flipped between them); a job's walk cut for a far creeper; the dodge that took a sword in a main slot for no
// blade; the dodge before the bow's first look; three misses past a pillar's top edge; the words (the arrows kept with the
// bow, a bystander in the line said, a villager by its plain name).
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EntityInfo, ItemStack, Vec3 } from '../../../src/world/types.ts';
import type { GridLike } from '../../../src/skills/combat/targeting.ts';
import type { TerrainClass } from '../../../src/skills/terrain/classify.ts';
import { aimAt, ARROW_MODEL, arrowPath, bowChoice, BowShooter, bowTarget, lineStand, thingName, type BowView } from '../../../src/skills/combat/bow.ts';
import { BowProcess } from '../../../src/tasks/bow-guard.ts';
import { planUnload, type PlanChest, type UnloadSlot } from '../../../src/skills/home/unloader.ts';
import { BaseProcess, PRIORITY } from '../../../src/tasks/process/manager.ts';
import { PveController } from '../../../src/tasks/pve.ts';
import { Inventory } from '../../../src/world/inventory.ts';
import type { Logger } from '../../../src/log.ts';
import { FakeLoop, FakeMover, FakeSource, mob } from './pve-fakes.ts';

afterEach(() => {
  vi.restoreAllMocks();
});

const ent = (id: number, type: string, pos: Vec3, o: Partial<EntityInfo> = {}): EntityInfo => ({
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
  ...o,
});

const cell = (name: string, solid: boolean): TerrainClass =>
  ({ name, boxes: solid ? [[0, 0, 0, 1, 1, 1]] : [], top: solid ? 1 : 0, floor: solid, floorShape: solid, liquidHeight: 0 }) as unknown as TerrainClass;

/** flat ground at y 0 (solid under it) and the `solid` cells. */
function world(solidAt: (x: number, y: number, z: number) => boolean = () => false): GridLike {
  const solid = (x: number, y: number, z: number): boolean => y < 0 || solidAt(x, y, z);
  return {
    stand: (x, y, z) => (solid(x, y - 1, z) && !solid(x, y, z) && !solid(x, y + 1, z) ? y : NaN),
    cls: (x, y, z) => cell(solid(x, y, z) ? 'stone' : 'air', solid(x, y, z)),
  };
}

const ME = { x: 0.5, y: 0, z: 0.5 };
const SELF = 1n;

const view = (entities: EntityInfo[], o: Partial<BowView> = {}): BowView => ({
  me: ME,
  entities,
  self: SELF,
  threat: (e) => /zombie|skeleton|creeper|witch|spider/.test(e.type),
  unreachable: () => false,
  ignored: () => false,
  vel: () => ({ x: 0, y: 0, z: 0 }),
  grid: world(),
  range: 32,
  blade: true,
  ...o,
});

const lines = (): { log: Logger; lines: string[] } => {
  const out: string[] = [];
  const at = (msg: string): void => void out.push(msg);
  return { log: { debug: at, info: at, warn: at, error: at }, lines: out };
};

const stack = (name: string, count = 1, o: Partial<ItemStack> = {}): ItemStack => ({ name, networkId: 1, count, metadata: 0, ...o });

function pveRig(o: { guard?: boolean; grid?: GridLike } = {}) {
  const src = new FakeSource();
  const loop = new FakeLoop();
  const ents = new Map<bigint, EntityInfo>();
  const inv = new Inventory(() => null, () => 1n);
  const mover = Object.assign(new FakeMover(), { collect: () => Promise.resolve({ ok: true }) });
  if (o.grid) Object.assign(mover.nav, { grid: o.grid });
  const pve = new PveController({ source: src, world: { entities: ents, inventory: inv, self: { runtimeId: 1n, health: 20 } }, loop, skills: mover, home: () => undefined, shelter: () => undefined, inactive: () => false, options: { guard: { on: o.guard ?? true, radius: 16 } } });
  src.emit('start_game', { entity_id: -42n });
  src.emit('set_health', { health: 20 });
  pve.settings.set('mobReflex', false);
  const me = { x: 20.5, y: o.grid ? 0 : -60, z: 0.5 };
  loop.pos = me;
  return { src, loop, ents, inv, pve, me };
}

class FakeJob extends BaseProcess {
  readonly kind = 'user' as const;
  readonly priority = PRIORITY.user;
  readonly name = 'build';
  protected run(): void {}
  protected halt(): void {}
  status() {
    return { line: 'build' };
  }
}

describe('fault 1: the bow and guard\'s sword (RC18: 5 guard fights cut at night, a spider flipped 4 times)', () => {
  const pillar = { unreachable: () => true };
  it('a melee mob the sword cannot get at is shot only within guard\'s radius (RC18: zombies 22 to 25 off, `no way to it on foot`)', () => {
    expect(bowTarget(view([ent(10, 'zombie', { x: 0.5, y: 0, z: 22.5 })], { ...pillar, meleeRange: 16 }))).toBeUndefined();
    expect(bowTarget(view([ent(10, 'zombie', { x: 0.5, y: 0, z: 12.5 })], { ...pillar, meleeRange: 16 }))?.e.runtimeId).toBe(10n);
    // nor walked for (the blocked mob of bowChoice is one the rule allows)
    expect(bowChoice(view([ent(10, 'zombie', { x: 0.5, y: 0, z: 22.5 })], { ...pillar, meleeRange: 16, grid: world((_x, y, z) => z === 10 && y <= 3) })).blocked).toBeUndefined();
  });
  it('while guard fights a mob the bow takes neither it (the spider on a wall 4.4 off) nor another that is no threat to the body', () => {
    const spider = ent(10, 'spider', { x: 0.5, y: 0, z: 4.9 });
    expect(bowTarget(view([spider], pillar))?.e.runtimeId).toBe(10n); // no guard fight: as before
    expect(bowTarget(view([spider], { ...pillar, sword: { e: spider, fighting: true } }))).toBeUndefined();
    // guard fights a zombie 5 off: a skeleton up a cliff 12 off waits, even when it hit the bot
    const zombie = ent(11, 'zombie', { x: 5.5, y: 0, z: 0.5 });
    const skel = ent(12, 'skeleton', { x: 0.5, y: 0, z: 12.5 });
    const skelOut = { unreachable: (e: EntityInfo) => e.runtimeId === 12n };
    expect(bowTarget(view([skel], skelOut))?.e.runtimeId).toBe(12n);
    expect(bowTarget(view([skel], { ...skelOut, sword: { e: zombie, fighting: true } }))).toBeUndefined();
    expect(bowTarget(view([skel], { ...skelOut, sword: { e: zombie, fighting: true }, hitUs: (e) => e.runtimeId === 12n }))).toBeUndefined();
    // guard's zombie 12 off (a chase): the skeleton that hit the bot is shot; one that did not is not
    const far = ent(11, 'zombie', { x: 12.5, y: 0, z: 0.5 });
    expect(bowTarget(view([skel], { ...skelOut, sword: { e: far, fighting: true }, hitUs: (e) => e.runtimeId === 12n }))?.e.runtimeId).toBe(12n);
    expect(bowTarget(view([skel], { ...skelOut, sword: { e: far, fighting: true } }))).toBeUndefined();
    // a creeper in the band that comes on is a threat to the body too
    const creeper = ent(13, 'creeper', { x: 0.5, y: 0, z: 12.5 });
    expect(bowTarget(view([creeper], { sword: { e: far, fighting: true } }))).toBeUndefined();
    expect(bowTarget(view([creeper], { sword: { e: far, fighting: true }, targetsUs: () => true }))?.e.runtimeId).toBe(13n);
  });
  it('guard\'s pick before its fight: an archer out of reach goes to the bow; a melee mob guard means to fight stays the sword\'s', () => {
    const skel = ent(12, 'skeleton', { x: 0.5, y: 0, z: 12.5 });
    expect(bowTarget(view([skel], { ...pillar, sword: { e: skel, fighting: false } }))?.e.runtimeId).toBe(12n);
    const zombie = ent(10, 'zombie', { x: 0.5, y: 0, z: 10.5 });
    expect(bowTarget(view([zombie], pillar))?.e.runtimeId).toBe(10n);
    expect(bowTarget(view([zombie], { ...pillar, sword: { e: zombie, fighting: false } }))).toBeUndefined();
  });
  it('a mob shot that came close is the sword\'s for 30 s: one hand-over, no flip back (RC18: `left to the sword (spider close by)` 4 times in 1.5 s)', () => {
    const r = pveRig({ grid: world() });
    r.pve.settings.set('mobBow', true);
    r.inv.setItem(0, 0, stack('netherite_sword'));
    r.inv.setItem(0, 1, stack('bow'));
    r.inv.setItem(0, 2, stack('arrow', 64));
    const z = mob(10n, 'minecraft:zombie', { x: r.me.x, y: r.me.y, z: r.me.z + 3 });
    r.ents.set(10n, z);
    const host = (r.pve as unknown as { bowProcess: { h: { stopWhy(t?: EntityInfo): string | undefined } } }).bowProcess.h;
    expect(host.stopWhy(z)).toBe('zombie close by');
    expect(r.pve.bowView()!.ignored(z)).toBe(true);
    // another mob that comes close ends a shot at a farther one, which is not left
    const far = mob(11n, 'minecraft:zombie', { x: r.me.x, y: r.me.y, z: r.me.z + 14 });
    r.ents.set(11n, far);
    expect(host.stopWhy(far)).toBe('zombie close by');
    expect(r.pve.bowView()!.ignored(far)).toBe(false);
    const t = performance.now();
    vi.spyOn(performance, 'now').mockReturnValue(t + 31_000);
    expect(r.pve.bowView()!.ignored(z)).toBe(false);
    r.pve.dispose();
  });
  it('the view carries guard\'s mob: its pick this round, then its fight', () => {
    const r = pveRig({ grid: world() });
    r.inv.setItem(0, 0, stack('netherite_sword'));
    const z = mob(10n, 'minecraft:zombie', { x: r.me.x, y: r.me.y, z: r.me.z + 10 });
    r.ents.set(10n, z);
    expect(r.pve.bowView()!.sword).toBeUndefined();
    r.loop.step(1);
    expect(r.pve.bowView()!.sword?.e.runtimeId).toBe(10n);
    r.pve.dispose();
  });
});

describe('fault 2: a job\'s walk is cut only for a threat to the body (RC18: the instant build\'s walk cut for a creeper 22 off)', () => {
  it('with a job, a far creeper or an archer that has not hit the bot is not shot; a creeper in the band coming on, or a mob that hit the bot, is', () => {
    const creeper = ent(13, 'creeper', { x: 0.5, y: 0, z: 12.5 });
    expect(bowTarget(view([creeper]))?.e.runtimeId).toBe(13n); // no job: as before
    expect(bowTarget(view([creeper], { job: true }))).toBeUndefined();
    expect(bowTarget(view([creeper], { job: true, targetsUs: () => true }))?.e.runtimeId).toBe(13n);
    const far = ent(14, 'creeper', { x: 0.5, y: 0, z: 22.5 });
    expect(bowTarget(view([far], { job: true, targetsUs: () => true, unreachable: () => true, meleeRange: 16 }))).toBeUndefined();
    const skel = ent(12, 'skeleton', { x: 0.5, y: 0, z: 15.5 });
    const out = { unreachable: () => true };
    expect(bowTarget(view([skel], { ...out, job: true }))).toBeUndefined();
    expect(bowTarget(view([skel], { ...out, job: true, hitUs: () => true }))?.e.runtimeId).toBe(12n);
  });
  it('the controller\'s view: a command holding the body, or waiting while the bow holds it, is a job', () => {
    const r = pveRig({ grid: world() });
    expect(r.pve.bowView()!.job).toBe(false);
    r.pve.processes.add(new FakeJob());
    r.loop.step(1);
    expect(r.pve.processes.active?.name).toBe('build');
    expect(r.pve.bowView()!.job).toBe(true);
    r.pve.dispose();
  });
});

describe('fault 3: the dodge counts a blade anywhere carried (RC18: a sword in a main slot, dodged as bare)', () => {
  it('a sword in a main slot and none in the hotbar: no dodge from a lone skeleton', () => {
    const r = pveRig();
    r.pve.settings.set('mobDodge', true);
    r.pve.rules.bareArcher = false;
    r.ents.set(8n, mob(8n, 'minecraft:skeleton', { x: r.me.x, y: r.me.y, z: r.me.z + 12 }));
    expect(r.pve.fleeReason(r.me)?.cause).toBe('dodge'); // nothing carried: the dodge
    r.inv.setItem(0, 20, stack('iron_sword'));
    expect(r.pve.dodgeShooters(r.me)).toEqual([]);
    expect(r.pve.fleeReason(r.me)).toBeUndefined();
    r.pve.dispose();
  });
});

describe('fault 4: the bow\'s first look before the dodge (RC18: the dodge 85 ms after a skeleton came, before the bow looked)', () => {
  it('a lone skeleton just met with no shot yet: no dodge for BOW_FIRST_LOOK_MS, then the dodge; a second one: at once', () => {
    const r = pveRig({ guard: false });
    r.pve.settings.set('mobDodge', true);
    r.pve.settings.set('mobBow', true);
    r.pve.rules.bareArcher = false;
    r.inv.setItem(0, 27, stack('bow'));
    r.inv.setItem(0, 28, stack('arrow', 64));
    // guard off and the skeleton not on the bot yet: no threat to the bow's rule, no shot
    r.ents.set(8n, mob(8n, 'minecraft:skeleton', { x: r.me.x, y: r.me.y, z: r.me.z + 15 }));
    expect(r.pve.bowView() && bowTarget(r.pve.bowView()!)).toBeUndefined();
    const t = performance.now();
    const now = vi.spyOn(performance, 'now').mockReturnValue(t);
    expect(r.pve.fleeReason(r.me)).toBeUndefined();
    now.mockReturnValue(t + 300);
    expect(r.pve.fleeReason(r.me)).toBeUndefined();
    now.mockReturnValue(t + 700);
    expect(r.pve.fleeReason(r.me)?.cause).toBe('dodge');
    // gone a while and met again: a new first look
    now.mockReturnValue(t + 20_000);
    expect(r.pve.fleeReason(r.me)).toBeUndefined();
    // two archers: no first look, the dodge at once
    r.ents.set(9n, mob(9n, 'minecraft:skeleton', { x: r.me.x + 9, y: r.me.y, z: r.me.z }));
    now.mockReturnValue(t + 20_050);
    expect(r.pve.fleeReason(r.me)?.cause).toBe('dodge');
    r.pve.dispose();
  });
});

describe('fault 5: the arrow past a block\'s edge (RC18: 3 misses in a row at a zombie on a pillar\'s top 13.2 off)', () => {
  /** bow-probe `edge`: a 3 x 3 pillar 5 high, its near face 9 off; the zombie on its top k behind the face */
  const pillar = (x: number, y: number, z: number): boolean => x >= -1 && x <= 1 && z >= 9 && z <= 11 && y >= 0 && y <= 4;
  const g = world(pillar);
  const on = (k: number): EntityInfo => ent(10, 'zombie', { x: 0.5, y: 5, z: 9 + k });
  it('a path 0.05 over the edge (missed 3 of 3 on BDS) is no line; 0.3 over it (hit 3 of 3) is one', () => {
    const near = view([on(1.5)], { grid: g, unreachable: () => true });
    expect(bowTarget(near)?.e.runtimeId).toBe(10n);
    const edge = view([on(2.5)], { grid: g, unreachable: () => true });
    const eye = { x: ME.x, y: ME.y + 1.62, z: ME.z };
    const aim = aimAt(ARROW_MODEL, eye, { type: 'minecraft:zombie', pos: on(2.5).pos, vel: { x: 0, y: 0, z: 0 } }, 1, 2, g)!;
    expect(arrowPath(ARROW_MODEL, eye, aim, ARROW_MODEL.speed, g, 16, 0).stop).toBeUndefined(); // the block alone: passes
    expect(arrowPath(ARROW_MODEL, eye, aim, ARROW_MODEL.speed, g).stop).toBeDefined();
    const c = bowChoice(edge);
    expect(c.pick).toBeUndefined();
    expect(c.blocked?.e.runtimeId).toBe(10n);
    // a place with a clear line is found a short walk off
    const at = lineStand(edge, on(2.5));
    expect(at).toBeDefined();
    expect(bowTarget({ ...edge, me: at! })?.e.runtimeId).toBe(10n);
  });
  it('a zombie at a pillar\'s back edge with a line only from beyond guard\'s radius: no walk for it (bds-pve: 10 blocks walked, then not shot)', () => {
    const tall = world((x, y, z) => x >= -1 && x <= 1 && z >= 9 && z <= 11 && y >= 0 && y <= 7);
    const back = ent(10, 'zombie', { x: 0.5, y: 8, z: 11.6 });
    const free = view([back], { grid: tall, unreachable: () => true });
    expect(bowChoice(free).blocked?.e.runtimeId).toBe(10n);
    // with no radius given the nearest line is 10 blocks back, 21 off: where the rule no longer shoots a melee mob
    const far = lineStand(free, back, undefined, 'out_of_reach')!;
    expect(Math.hypot(far.x - back.pos.x, far.z - back.pos.z)).toBeGreaterThan(16);
    const guarded = view([back], { grid: tall, unreachable: () => true, meleeRange: 16 });
    expect(bowTarget({ ...guarded, me: far })).toBeUndefined();
    expect(lineStand(guarded, back, undefined, 'out_of_reach')).toBeUndefined();
    // at the top's middle there is a place 4 back, 14 off: still found
    const mid = ent(10, 'zombie', { x: 0.5, y: 8, z: 10.5 });
    const at = lineStand(view([mid], { grid: tall, unreachable: () => true, meleeRange: 16 }), mid, undefined, 'out_of_reach')!;
    expect(Math.hypot(at.x - mid.pos.x, at.z - mid.pos.z)).toBeLessThanOrEqual(16);
  });
  it('a bot at a wall or under a low roof still shoots past it (the first block of the path is not asked)', () => {
    const roof = world((_x, y, z) => y === 2 && z >= 0 && z <= 1);
    const z = ent(10, 'zombie', { x: 0.5, y: 0, z: 10.5 });
    expect(bowTarget(view([z], { grid: roof, unreachable: () => true }))?.e.runtimeId).toBe(10n);
  });
});

describe('fault 6: the words', () => {
  it('!unload keeps the bow\'s arrows and says them with the bow (RC18: `kept ... 1 bow` and no arrows)', () => {
    const slots: UnloadSlot[] = [
      { slot: 0, name: 'netherite_sword', count: 1 },
      { slot: 5, name: 'bow', count: 1 },
      { slot: 6, name: 'arrow', count: 53 },
      { slot: 7, name: 'cobblestone', count: 30 },
    ];
    const chest: PlanChest = { key: '1,2,3', pos: { x: 1, y: 2, z: 3 }, kind: 'chest', free: 20, room: {}, contents: { arrow: 1064, cobblestone: 64 }, boxes: { empty: 0, full: 0 } };
    const p = planUnload(slots, [chest], { reserve: 0, keepGear: new Set([5, 6]) });
    expect(p.moves.some((m) => m.name === 'arrow')).toBe(false);
    expect(p.kept).toContainEqual({ name: 'arrow', count: 53, why: 'kept' });
    expect(p.kept.some((k) => k.name === 'bow')).toBe(true);
    // the setting off (no kept slots): 1064 at home, the carried arrows are thrown as before
    expect(planUnload(slots, [chest], { reserve: 0 }).junk.some((j) => j.name === 'arrow')).toBe(true);
  });
  it('things in the line in plain words: a villager, an armour stand, a minecart, a player by name', () => {
    expect(thingName({ type: 'minecraft:villager_v2' })).toBe('a villager');
    expect(thingName({ type: 'minecraft:armor_stand' })).toBe('an armour stand');
    expect(thingName({ type: 'minecraft:minecart' })).toBe('a minecart');
    expect(thingName({ type: 'minecraft:iron_golem' })).toBe('an iron golem');
    expect(thingName({ type: 'minecraft:player', username: 'Steve' })).toBe('Steve');
  });
  it('a stand in the line: the mob not shot is said once in 30 s (RC18 said nothing)', () => {
    const l = lines();
    const skel = ent(12, 'skeleton', { x: 0.5, y: 0, z: 12.5 });
    const stand = ent(20, 'armor_stand', { x: 0.5, y: 0, z: 6.5 });
    let now = 1000;
    const p = new BowProcess({
      enabled: () => true,
      pick: () => undefined,
      stand: () => undefined,
      inLine: () => ({ e: skel, why: 'archer', dist: 12, who: stand }),
      stopWhy: () => undefined,
      shooter: { busy: false, cancel: () => undefined } as never,
      weapon: () => undefined,
      cancel: () => undefined,
      giveUp: () => undefined,
      arrows: () => 5,
      now: () => now,
      log: l.log,
    });
    expect(p.wants()).toBe(false);
    expect(p.wants()).toBe(false);
    expect(l.lines).toEqual(['bow: skeleton #12 12.0 off (an archer out of reach): not shot, an armour stand in the line']);
    now += 31_000;
    expect(p.wants()).toBe(false);
    expect(l.lines).toHaveLength(2);
  });
  it('bowChoice names the mob a bystander holds back; the shooter\'s end says `a villager in the line`', async () => {
    const skel = ent(12, 'skeleton', { x: 0.5, y: 0, z: 12.5 });
    const villager = ent(20, 'villager_v2', { x: 0.5, y: 0, z: 6.5 });
    const c = bowChoice(view([skel, villager], { unreachable: () => true }));
    expect(c.pick).toBeUndefined();
    expect(c.inLine?.e.runtimeId).toBe(12n);
    expect(c.inLine?.who.runtimeId).toBe(20n);
    const r = shooterRig([skel, villager]);
    let res: { end: string; why?: string } | undefined;
    void r.s.shoot(12n).then((x) => (res = x));
    r.loop.step(80);
    await Promise.resolve();
    expect(res?.end).toBe('no_line');
    expect(res?.why).toBe('a villager in the line');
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

function shooterRig(entities: EntityInfo[]) {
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
    mobs: { get: (id: bigint) => (id === 12n ? ({ hurts: 0, dead: false } as never) : undefined) },
    grid: () => world(),
    threat: (e) => /skeleton|zombie/.test(e.type),
    self: () => SELF,
  });
  return { s, loop };
}
