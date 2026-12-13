// Track BW4 (decision 0172 addendum, docs/dev/pve.md "The bow"): the bow's faults from Realm check 19, the first check
// with `mobBow` on live. Arrows spent on phantoms (64 to 9 in about 10 min of night, 33 shots and 5 kills); the bow taking
// the body between guard's kills and while a paused `!goto` waited, and `not shot: no bow to hold` when the hand was taken
// as the bow was pulled; the walk for a line that took a creeper out of the bow's band; a line said every 30 s at home.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EntityInfo, ItemStack, Vec3 } from '../../../src/world/types.ts';
import type { GridLike } from '../../../src/skills/combat/targeting.ts';
import type { TerrainClass } from '../../../src/skills/terrain/classify.ts';
import { ARROW_RESERVE, bowChoice, BowShooter, bowTarget, CREEPER_MIN, CREEPER_SHOOT, hitterFirst, lineStand, phantomDiving, phantomLeft, phantomShot, type BowView } from '../../../src/skills/combat/bow.ts';
import { BowProcess } from '../../../src/tasks/bow-guard.ts';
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
  threat: (e) => /zombie|skeleton|creeper|witch|spider|phantom/.test(e.type),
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
  readonly name = 'goto';
  protected run(): void {}
  protected halt(): void {}
  status() {
    return { line: 'goto' };
  }
}

class FakeChore extends BaseProcess {
  readonly kind = 'auto' as const;
  readonly priority = PRIORITY.chore;
  readonly name = 'mend';
  protected override persistent = true;
  protected run(): void {}
  protected halt(): void {}
  status() {
    return { line: 'mend' };
  }
}

describe('fault 1: arrows on phantoms (RC19: 18 episodes, 33 shots, 5 kills, the arrows 64 to 9 in about 10 minutes)', () => {
  /** a phantom `up` over the bot and `out` to its side, moving `m` blocks a tick */
  const phantom = (out: number, up: number, m = { x: 0, y: 0, z: 0 }, hp = 20) => {
    const e = ent(20, 'phantom', { x: 0.5, y: up, z: 0.5 + out }, { onGround: false });
    return { e, o: { motion: () => m, health: () => hp, arrows: 64 } as Partial<BowView> };
  };
  it('one circling or drifting off is not shot; one diving at the bot is (before: every phantom in reach of an arrow)', () => {
    // across the line to the bot (circling) 14 out and 8 up: not shot (before: shot, `a flying mob`)
    const circling = phantom(14, 8, { x: 0.4, y: 0, z: 0 });
    expect(bowTarget(view([circling.e], circling.o))).toBeUndefined();
    // climbing away after its strike
    const away = phantom(14, 8, { x: 0, y: 0.5, z: 0.3 });
    expect(bowTarget(view([away.e], away.o))).toBeUndefined();
    // coming down at the bot at 0.3 a tick: shot, said as a dive
    const toward = { x: 0, y: -0.15, z: -0.26 };
    const diving = phantom(16, 8, toward);
    const p = bowTarget(view([diving.e], diving.o));
    expect(p?.e.runtimeId).toBe(20n);
    expect(p?.phantom).toBe('dive');
  });
  it('a dive that comes into the sword\'s reach before the release is the sword\'s (BDS: the bow in the hand at the strike)', () => {
    // 8 out and 4 up at 0.4 a tick: at PHANTOM_STRIKE in about 11 ticks, the release in 22: not shot
    const quick = phantom(8, 4, { x: 0, y: -0.18, z: -0.36 });
    expect(phantomDiving({ me: { x: 0.5, y: 0, z: 0.5 }, ...quick.o }, quick.e)).toBe(true);
    expect(bowTarget(view([quick.e], quick.o))).toBeUndefined();
    expect(phantomLeft({ me: { x: 0.5, y: 0, z: 0.5 }, ...quick.o }, quick.e, 0)).toEqual({ end: 'cancelled', why: 'it dives into reach before the release' });
    // the same dive 18 out: shot (16 out it would be within reach in 31 ticks: not 1.5 times the 22 to the release); with
    // 14 ticks of the draw done it is still the bow's at 10 out, not with 4 done
    const far = phantom(18, 9, { x: 0, y: -0.18, z: -0.36 });
    expect(bowTarget(view([phantom(16, 8, { x: 0, y: -0.18, z: -0.36 }).e], far.o))).toBeUndefined();
    expect(bowTarget(view([far.e], far.o))?.phantom).toBe('dive');
    const mid = phantom(10, 5, { x: 0, y: -0.18, z: -0.36 });
    expect(phantomShot({ me: { x: 0.5, y: 0, z: 0.5 }, ...mid.o }, mid.e, 14)).toBe('dive');
    expect(phantomShot({ me: { x: 0.5, y: 0, z: 0.5 }, ...mid.o }, mid.e, 4)).toBeUndefined();
  });
  it('one near and hurt (a likely kill) is shot; one near at full health, hurt and far, within 5, or climbing away, is not', () => {
    const near = phantom(9, 5, { x: 0.1, y: 0, z: 0 }, 8);
    expect(bowTarget(view([near.e], near.o))?.phantom).toBe('kill');
    const full = phantom(9, 5, { x: 0.1, y: 0, z: 0 }, 20);
    expect(bowTarget(view([full.e], full.o))).toBeUndefined();
    const far = phantom(16, 6, { x: 0.1, y: 0, z: 0 }, 8);
    expect(bowTarget(view([far.e], far.o))).toBeUndefined();
    // within the sword's 5
    const close = phantom(3, 2, { x: 0.1, y: 0, z: 0 }, 8);
    expect(bowTarget(view([close.e], close.o))).toBeUndefined();
    // struck within 2 s (BDS: taken up 5.4 to 6.9 off just after the sword's strike, gone in 0.3 s with no release)
    const struck = phantom(5, 3, { x: 0, y: 0, z: 0 }, 11);
    expect(bowTarget(view([struck.e], struck.o))?.phantom).toBe('kill');
    expect(bowTarget(view([struck.e], { ...struck.o, hurtWithin: (_e, ms) => ms >= 2000 }))).toBeUndefined();
    // climbing away after the sword's strike
    const leaving = phantom(6, 4, { x: 0, y: 0.3, z: 0.2 }, 8);
    expect(bowTarget(view([leaving.e], leaving.o))).toBeUndefined();
    expect(phantomLeft({ me: { x: 0.5, y: 0, z: 0.5 }, ...leaving.o }, leaving.e, 0)).toEqual({ end: 'out_of_range', why: 'it flew off' });
  });
  it('the last ARROW_RESERVE arrows are kept for the ground: no phantom shot then (a bow of Infinity: any)', () => {
    const d = phantom(16, 8, { x: 0, y: -0.15, z: -0.26 });
    expect(bowTarget(view([d.e], { ...d.o, arrows: ARROW_RESERVE }))).toBeUndefined();
    expect(bowTarget(view([d.e], { ...d.o, arrows: ARROW_RESERVE + 1 }))?.e.runtimeId).toBe(20n);
    expect(bowTarget(view([d.e], { ...d.o, arrows: Infinity }))?.e.runtimeId).toBe(20n);
    // a skeleton out of reach is still shot down to the last arrow
    const skel = ent(12, 'skeleton', { x: 0.5, y: 0, z: 14.5 });
    expect(bowTarget(view([skel], { unreachable: () => true, arrows: 3 }))?.e.runtimeId).toBe(12n);
  });
  it('a diving phantom is a threat to the body: shot with a job waiting; one circling is not', () => {
    const d = phantom(16, 8, { x: 0, y: -0.15, z: -0.26 });
    expect(bowTarget(view([d.e], { ...d.o, job: true }))?.e.runtimeId).toBe(20n);
    const near = phantom(9, 5, { x: 0.1, y: 0, z: 0 }, 8);
    expect(bowTarget(view([near.e], near.o))?.phantom).toBe('kill');
    expect(bowTarget(view([near.e], { ...near.o, job: true }))).toBeUndefined();
  });
  it('no walk for a line on a phantom (RC19: `stepping to ... (4 blocks)` for a phantom 6.3 off)', () => {
    const g = world((x, y, z) => z === 3 && y >= 0 && y <= 4 && x >= -2 && x <= 2);
    const d = phantom(16, 3, { x: 0, y: -0.05, z: -0.3 });
    expect(bowTarget(view([d.e], d.o))?.phantom).toBe('dive'); // in the open: shot
    const c = bowChoice(view([d.e], { ...d.o, grid: g }));
    expect(c.pick).toBeUndefined();
    expect(c.blocked).toBeUndefined();
  });
  it('a phantom\'s shot ends at its first miss, and at once when it is no longer one to shoot', async () => {
    const p = ent(20, 'phantom', { x: 0.5, y: 5, z: 14.5 }, { onGround: false });
    const r = shooterRig([p]);
    let res: { end: string; shots: number; why?: string } | undefined;
    void r.s.shoot(20n, { missLimit: 1 }).then((x) => (res = x));
    for (let i = 0; i < 120 && !res; i++) {
      r.loop.step(1);
      await Promise.resolve();
    }
    expect(res?.end).toBe('misses');
    expect(res?.shots).toBe(1);
    const r2 = shooterRig([p]);
    let res2: { end: string; why?: string } | undefined;
    let asked = 0;
    void r2.s.shoot(20n, { left: () => (++asked >= 3 ? { end: 'out_of_range', why: 'it flew off' } : undefined) }).then((x) => (res2 = x));
    for (let i = 0; i < 12 && !res2; i++) {
      r2.loop.step(1);
      await Promise.resolve();
    }
    expect(res2?.end).toBe('out_of_range');
    expect(res2?.why).toBe('it flew off');
    expect(asked).toBe(7); // 5 ticks of it in a row
    // a dive into reach: the sword's at once, the draw's ticks asked
    const r3 = shooterRig([p]);
    let res3: { end: string; shots: number; why?: string } | undefined;
    const drawn: number[] = [];
    void r3.s.shoot(20n, { left: (d) => (drawn.push(d), drawn.length >= 8 ? { end: 'cancelled', why: 'it dives into reach before the release' } : undefined) }).then((x) => (res3 = x));
    for (let i = 0; i < 12 && !res3; i++) {
      r3.loop.step(1);
      await Promise.resolve();
    }
    expect(res3?.end).toBe('cancelled');
    expect(drawn.length).toBe(8);
    expect(drawn[7]).toBeGreaterThan(0); // the draw had begun
    expect(res3?.shots).toBe(0);
  });
  it('the controller: a flyer\'s motion noted each tick, a phantom\'s shot given one miss and its leave', () => {
    const r = pveRig({ grid: world() });
    r.pve.settings.set('mobBow', true);
    r.inv.setItem(0, 0, stack('netherite_sword'));
    r.inv.setItem(0, 1, stack('bow'));
    r.inv.setItem(0, 2, stack('arrow', 40));
    const p = mob(20n, 'minecraft:phantom', { x: r.me.x, y: r.me.y + 8, z: r.me.z + 16 }, { onGround: false });
    r.ents.set(20n, p);
    for (let i = 0; i < 6; i++) {
      p.pos = { x: p.pos.x, y: p.pos.y - 0.15, z: p.pos.z - 0.26 };
      r.loop.step(1);
    }
    const v = r.pve.bowView()!;
    const m = v.motion!(p)!;
    expect(m.y).toBeCloseTo(-0.15, 2);
    expect(m.z).toBeCloseTo(-0.26, 2);
    expect(v.arrows).toBe(40);
    const host = (r.pve as unknown as { bowProcess: { h: { options(pick: unknown): { missLimit?: number; left?: (drawn: number) => unknown } } } }).bowProcess.h;
    const o = host.options({ e: p, why: 'flyer', dist: 18, aim: {} });
    expect(o.missLimit).toBe(1);
    expect(o.left!(0)).toBeUndefined(); // still diving, far enough for a draw
    for (let i = 0; i < 6; i++) {
      p.pos = { x: p.pos.x, y: p.pos.y + 0.5, z: p.pos.z + 0.2 };
      r.loop.step(1);
    }
    expect(o.left!(0)).toEqual({ end: 'out_of_range', why: 'it flew off' });
    r.pve.dispose();
  });
  it('the start line names the dive', () => {
    const l = lines();
    const e = ent(20, 'phantom', { x: 0.5, y: 8, z: 16.5 }, { onGround: false });
    const p = new BowProcess({
      enabled: () => true,
      pick: () => ({ e, why: 'flyer', dist: 17.9, aim: {} as never, phantom: 'dive' }),
      stopWhy: () => undefined,
      shooter: { busy: false, cancel: () => undefined, shoot: () => new Promise(() => undefined) } as never,
      weapon: () => undefined,
      cancel: () => undefined,
      giveUp: () => undefined,
      arrows: () => 40,
      log: l.log,
    });
    expect(p.wants()).toBe(true);
    (p as unknown as { run(t: number): void }).run(0);
    expect(l.lines[0]).toBe('bow: phantom #20 17.9 off (a phantom diving at me), shooting (40 arrows)');
  });
  it('a dive into reach with an arrow in flight: the end line says the arrow (BDS: `1 shot, 0 hits` for an arrow that hit after the end)', async () => {
    const l = lines();
    const e = ent(20, 'phantom', { x: 0.5, y: 8, z: 16.5 }, { onGround: false });
    const p = new BowProcess({
      enabled: () => true,
      pick: () => ({ e, why: 'flyer', dist: 17.9, aim: {} as never, phantom: 'dive' }),
      stopWhy: () => undefined,
      shooter: { busy: false, cancel: () => undefined, shoot: () => Promise.resolve({ end: 'cancelled', shots: 1, hits: 0, flying: 1, why: 'it dives into reach before the release' }) } as never,
      weapon: () => undefined,
      cancel: () => undefined,
      giveUp: () => undefined,
      arrows: () => 40,
      log: l.log,
    });
    expect(p.wants()).toBe(true);
    (p as unknown as { run(t: number): void }).run(0);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(l.lines[1]).toBe('bow: phantom #20 left to the sword (it dives into reach before the release): 1 shot, 0 hits, 1 in flight');
  });
});

describe('fault 2: guard\'s next mob between its kills, a paused job, the hand taken (RC19: `bow started (was guard)` 3 times)', () => {
  const pillar = ent(10, 'zombie', { x: 0.5, y: 0, z: 12.5 });
  const skel = ent(12, 'skeleton', { x: 0.5, y: 0, z: 18.5 });
  const out = { unreachable: (e: EntityInfo) => e.runtimeId === 10n || e.runtimeId === 12n, meleeRange: 16 };
  it('guard\'s pick before its next fight holds the sword\'s turn: a mob that is no threat to the body waits', () => {
    const next = ent(11, 'zombie', { x: 9.5, y: 0, z: 0.5 });
    // no guard mob: as before, the zombie up the pillar and the skeleton out of reach are shot
    expect(bowTarget(view([next, pillar], out))?.e.runtimeId).toBe(10n);
    expect(bowTarget(view([next, skel], out))?.e.runtimeId).toBe(12n);
    // guard picked the zombie 9 off and has not started its fight (between two kills): neither (RC19: a skeleton 20.8 off
    // shot with the next zombie 9 off; a phantom 14.9 off shot and then `left to the sword (zombie close by)`)
    expect(bowTarget(view([next, pillar], { ...out, sword: { e: next, fighting: false } }))).toBeUndefined();
    expect(bowTarget(view([next, skel], { ...out, sword: { e: next, fighting: false } }))).toBeUndefined();
    // a threat to the body (the skeleton hit the bot) is shot while guard's mob is more than SWORD_HOLD off, as in a fight
    expect(bowTarget(view([next, skel], { ...out, sword: { e: next, fighting: false }, hitUs: (e) => e.runtimeId === 12n }))?.e.runtimeId).toBe(12n);
    const close = ent(11, 'zombie', { x: 7.5, y: 0, z: 0.5 });
    expect(bowTarget(view([close, skel], { ...out, sword: { e: close, fighting: false }, hitUs: (e) => e.runtimeId === 12n }))).toBeUndefined();
  });
  it('guard\'s pick that is a mob the bow is for still goes to the bow, and leaves the others as before', () => {
    // guard picked the skeleton out of reach: the bow takes it (BW3), and the zombie up the pillar is free as before
    expect(bowTarget(view([skel], { ...out, sword: { e: skel, fighting: false } }))?.e.runtimeId).toBe(12n);
    expect(bowTarget(view([pillar, skel], { ...out, sword: { e: skel, fighting: false } }))?.e.runtimeId).toBe(10n);
  });
  it('right after a fight, guard\'s next close mob is the sword\'s before guard has picked it (RC19: the bow 38 ms after a kill)', () => {
    const r = pveRig({ grid: world() });
    r.inv.setItem(0, 0, stack('netherite_sword'));
    const z = mob(10n, 'minecraft:zombie', { x: r.me.x + 9, y: r.me.y, z: r.me.z });
    r.ents.set(10n, z);
    expect(r.pve.guardNext()?.runtimeId).toBe(10n);
    const g = r.pve.guardProcess as unknown as { endedAt: number; sword: { e: EntityInfo; fighting: boolean } | undefined };
    expect(g.sword).toBeUndefined(); // no fight ended, no pick yet
    g.endedAt = performance.now();
    expect(g.sword?.e.runtimeId).toBe(10n);
    expect(g.sword?.fighting).toBe(false);
    // a flyer, or a mob guard leaves alone, is not guard's next
    r.pve.ignore.set(10n, performance.now() + 10_000);
    r.ents.set(11n, mob(11n, 'minecraft:phantom', { x: r.me.x, y: r.me.y + 5, z: r.me.z + 6 }, { onGround: false }));
    expect(r.pve.guardNext()).toBeUndefined();
    expect(g.sword).toBeUndefined();
    r.pve.dispose();
  });
  it('a command guard paused is still a job (RC19: a `!goto` paused by guard\'s fight, then the bow on a phantom 22.8 off)', () => {
    const r = pveRig({ grid: world() });
    r.inv.setItem(0, 0, stack('netherite_sword'));
    r.pve.processes.add(new FakeJob());
    r.loop.step(1);
    expect(r.pve.processes.active?.name).toBe('goto');
    expect(r.pve.bowView()!.job).toBe(true);
    // a zombie 6 off: guard takes the body, the walk waits
    r.ents.set(10n, mob(10n, 'minecraft:zombie', { x: r.me.x + 6, y: r.me.y, z: r.me.z }));
    r.loop.step(1);
    expect(r.pve.processes.active?.name).toBe('guard');
    expect(r.pve.bowView()!.job).toBe(true);
    // `!pause` holds the commands: no job waits for the body
    r.pve.processes.hold();
    expect(r.pve.bowView()!.job).toBe(false);
    r.pve.dispose();
  });
  it('a chore guard paused is still a job', () => {
    const r = pveRig({ grid: world() });
    r.inv.setItem(0, 0, stack('netherite_sword'));
    r.pve.processes.add(new FakeChore());
    r.loop.step(1);
    expect(r.pve.processes.active?.name).toBe('mend');
    expect(r.pve.bowView()!.job).toBe(true);
    r.ents.set(10n, mob(10n, 'minecraft:zombie', { x: r.me.x + 6, y: r.me.y, z: r.me.z }));
    r.loop.step(1);
    expect(r.pve.processes.active?.name).toBe('guard');
    expect(r.pve.bowView()!.job).toBe(true);
    r.pve.dispose();
  });
  it('the hand taken as the bow is pulled (RC19: `not shot: no bow to hold` right after a guard kill): pulled again, shot', async () => {
    const z = ent(12, 'skeleton', { x: 0.5, y: 0, z: 12.5 });
    let tries = 0;
    const r = shooterRig([z], { slots: [stack('carrot', 8), stack('bow'), stack('arrow', 30)], selected: 0 });
    r.equip = () => {
      tries++;
      // the first pull: the eater's bite took the hand back in the 2 ticks after the select
      if (tries > 1) r.inv.selected = 1;
      return Promise.resolve(tries > 1);
    };
    let res: { end: string; shots: number } | undefined;
    void r.s.shoot(12n).then((x) => (res = x));
    for (let i = 0; i < 60 && r.s.busy; i++) {
      r.loop.step(1);
      await Promise.resolve();
    }
    expect(tries).toBe(2);
    expect(r.s.stats.shots).toBeGreaterThan(0);
    r.s.cancel();
    await Promise.resolve();
    expect(res?.end).toBe('cancelled');
  });
  it('a draw cut by the hand taken (a bite, a strike) is drawn again while a bow is carried; with none it ends no_bow', async () => {
    const z = ent(12, 'skeleton', { x: 0.5, y: 0, z: 12.5 });
    const r = shooterRig([z], { slots: [stack('bow'), stack('carrot', 8), stack('arrow', 30)], selected: 0 });
    let res: { end: string } | undefined;
    void r.s.shoot(12n).then((x) => (res = x));
    r.loop.step(5);
    await Promise.resolve();
    expect(r.s.busy).toBe(true);
    // mid-draw the eater selects the carrot
    r.inv.selected = 1;
    r.equip = () => {
      r.inv.selected = 0;
      return Promise.resolve(true);
    };
    for (let i = 0; i < 60 && r.s.stats.shots === 0; i++) {
      r.loop.step(1);
      await Promise.resolve();
    }
    expect(res).toBeUndefined();
    expect(r.s.stats.shots).toBe(1);
    // the bow gone from the inventory (it broke): no_bow
    r.slots[0] = null;
    r.loop.step(25);
    await Promise.resolve();
    expect(res?.end).toBe('no_bow');
  });
  it('a failed pull is tried a few times, then the episode ends no_bow', async () => {
    const z = ent(12, 'skeleton', { x: 0.5, y: 0, z: 12.5 });
    let tries = 0;
    const r = shooterRig([z], { slots: [stack('carrot', 8), stack('bow'), stack('arrow', 30)], selected: 0 });
    r.equip = () => {
      tries++;
      return Promise.resolve(false);
    };
    let res: { end: string } | undefined;
    void r.s.shoot(12n).then((x) => (res = x));
    for (let i = 0; i < 40 && !res; i++) {
      r.loop.step(1);
      await Promise.resolve();
    }
    expect(res?.end).toBe('no_bow');
    expect(tries).toBe(3);
  });
});

describe('the gauntlet\'s flip: a creeper taken up and given up for a nearer hitter each tick', () => {
  it('a creeper in the band is not left for a nearer mob that hit the bot (both rules put the creeper first); another target is', () => {
    const creeper = ent(13, 'creeper', { x: 0.5, y: 0, z: 10 });
    const skel = ent(12, 'skeleton', { x: 6.5, y: 0, z: 0.5 });
    const zombie = ent(10, 'zombie', { x: 0.5, y: 0, z: 14 });
    const v = view([creeper, skel, zombie], { hitUs: (e) => e.runtimeId === 12n, unreachable: (e) => e.runtimeId === 10n });
    expect(bowTarget(v)?.e.runtimeId).toBe(13n); // the creeper first
    expect(hitterFirst(v, creeper)).toBeUndefined(); // before: the skeleton, and the shot ended each tick
    expect(hitterFirst(v, zombie)?.runtimeId).toBe(12n);
  });
});

describe('fault 3: the walk for a line keeps the mob in the bow\'s band (RC19: a creeper 15.4 off and 7 up left about 17 off)', () => {
  /** a 3 x 3 pillar `h` high, its near face `p` off; the creeper at its top's back edge (0.3 from the far face) */
  const rig = (h: number, p: number) => {
    const g = world((x, y, z) => x >= -1 && x <= 1 && z >= p && z <= p + 2 && y >= 0 && y < h);
    const c = ent(13, 'creeper', { x: 0.5, y: h, z: p + 2.7 });
    return { g, c, v: view([c], { grid: g, targetsUs: () => true }) };
  };
  const d3 = (a: Vec3, e: EntityInfo): number => Math.hypot(a.x - e.pos.x, a.y - e.pos.y, a.z - e.pos.z);
  it('a creeper with a line only from beyond 16: no walk out of the band (before: a place 20 off, never shot from there)', () => {
    const { c, v } = rig(6, 12);
    const c0 = bowChoice(v);
    expect(c0.pick).toBeUndefined();
    expect(c0.blocked?.e.runtimeId).toBe(13n);
    const at = lineStand(v, c, undefined, 'creeper');
    // any place found keeps the creeper in the band and has the shot from there
    if (at) {
      expect(d3(at, c)).toBeLessThanOrEqual(CREEPER_SHOOT);
      expect(d3(at, c)).toBeGreaterThanOrEqual(CREEPER_MIN);
      expect(bowTarget({ ...v, me: at })?.e.runtimeId).toBe(13n);
    }
    expect(at).toBeUndefined();
  });
  it('a creeper with a line from within the band: the place found keeps it there and the rule shoots it from there', () => {
    const { c, v } = rig(4, 12);
    const near = { ...v, me: { x: 0.5, y: 0, z: 3.5 } };
    expect(bowChoice(near).blocked?.e.runtimeId).toBe(13n);
    const at = lineStand(near, c, undefined, 'creeper')!;
    expect(at).toBeDefined();
    expect(d3(at, c)).toBeLessThanOrEqual(CREEPER_SHOOT);
    expect(bowTarget({ ...near, me: at })?.e.runtimeId).toBe(13n);
  });
  it('an archer: the place keeps it within guard\'s area of the bow (range), not only BOW_RANGE', () => {
    const g = world((x, y, z) => x >= -1 && x <= 1 && z >= 12 && z <= 14 && y >= 0 && y < 7);
    const s = ent(12, 'skeleton', { x: 0.5, y: 7, z: 14.7 });
    const v = view([s], { grid: g, unreachable: () => true, range: 18 });
    const at = lineStand(v, s, undefined, 'archer');
    if (at) expect(Math.hypot(at.x - s.pos.x, at.z - s.pos.z)).toBeLessThanOrEqual(18);
    expect(at === undefined || bowTarget({ ...v, me: at })?.e.runtimeId === 12n).toBe(true);
  });
});

describe('fault 4: a mob with no line is said once (RC19: `no clear line` every 30 s at home for a zombie 21 off)', () => {
  it('the line with no place a short walk off is said once a mob, again for another mob', () => {
    const l = lines();
    const z = ent(9, 'zombie', { x: 0.5, y: -12, z: 18.5 });
    const z2 = ent(10, 'zombie', { x: 0.5, y: -12, z: 14.5 });
    let now = 1000;
    let which = z;
    const p = new BowProcess({
      enabled: () => true,
      pick: () => undefined,
      stand: () => ({ e: which, why: 'out_of_reach', dist: 21.1 }),
      stopWhy: () => undefined,
      shooter: { busy: false, cancel: () => undefined } as never,
      weapon: () => undefined,
      cancel: () => undefined,
      giveUp: () => undefined,
      arrows: () => 64,
      now: () => now,
      log: l.log,
    });
    expect(p.wants()).toBe(false);
    for (let i = 0; i < 10; i++) {
      now += 31_000;
      expect(p.wants()).toBe(false);
    }
    expect(l.lines).toEqual(['bow: zombie #9 21.1 off (no way to it on foot): no clear line from here, nor from a place a short walk off']);
    which = z2;
    expect(p.wants()).toBe(false);
    expect(l.lines).toHaveLength(2);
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

function shooterRig(entities: EntityInfo[], o: { slots?: (ItemStack | null)[]; selected?: number } = {}) {
  const loop = fakeLoop();
  const slots: (ItemStack | null)[] = o.slots ?? [stack('bow'), stack('arrow', 30)];
  const inv = { slots, selected: o.selected ?? 0 };
  const map = new Map(entities.map((e) => [e.runtimeId, e]));
  const r = {
    loop,
    slots,
    inv,
    equip: (): Promise<boolean> => Promise.resolve(true),
    s: undefined as unknown as BowShooter,
  };
  r.s = new BowShooter({
    loop,
    queue: () => undefined,
    inventory: inv,
    hotbar: { select: () => true, rawItem: () => undefined },
    equip: () => r.equip(),
    unequip: () => undefined,
    entities: () => map,
    mobs: { get: (id: bigint) => (map.has(id) ? ({ hurts: 0, dead: false } as never) : undefined) },
    grid: () => world(),
    threat: (e) => /skeleton|zombie|phantom/.test(e.type),
    self: () => SELF,
  });
  return r;
}
