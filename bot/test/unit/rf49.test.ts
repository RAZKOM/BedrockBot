// Track RF49 (Realm check 45 leftovers): a bite during a box step, the model's landing on trampled farmland, a food
// fight out of reach, and an empty box taken for a tidy step that never came (the sprint after a bite: e2e probes only).
import { describe, expect, it } from 'vitest';
import { approachAbove, CombatController } from '../../src/skills/combat/combat.ts';
import { MobTracker } from '../../src/skills/combat/hostiles.ts';
import { isShulkerBox } from '../../src/skills/container/chest.ts';
import { Hunter } from '../../src/skills/food/hunter.ts';
import { standingLine, unloadLine } from '../../src/skills/home/logistics.ts';
import { EMBED_LIFT, embedRise, moveBody } from '../../src/skills/input/physics.ts';
import type { BlockQuery } from '../../src/skills/input/types.ts';
import type { GotoOptions } from '../../src/skills/types.ts';
import { boxHeldText } from '../../src/skills/supply/boxes.ts';
import { autoEatBlocked } from '../../src/skills/survival/index.ts';
import type { EntityInfo, ItemStack, Vec3 } from '../../src/world/types.ts';
import { fakeHome, item } from './skills/home-fakes.ts';
import { FakeLoop, FakeMover, FakeSource, mob } from './skills/pve-fakes.ts';

const never = () => false;
const box = () => item('undyed_shulker_box', 1);
const flush = () => new Promise<void>((r) => setImmediate(r));

// ---- 1: a bite during a box step --------------------------------------------------------------------------------

/** a bite as the box steps see it: `busy` while biting; `waitTicks` lets ticks pass (the bite ends after `lasts`). */
function fakeBite(lasts = 10) {
  const b = { biting: false, left: 0, holds: 0, maxHolds: 0, waited: 0 };
  return {
    b,
    start(): void {
      b.biting = true;
      b.left = lasts;
    },
    bite: {
      busy: () => b.biting,
      hold: () => {
        b.holds++;
        b.maxHolds = Math.max(b.maxHolds, b.holds);
        let done = false;
        return () => {
          if (done) return;
          done = true;
          b.holds--;
        };
      },
      waitTicks: (n: number): Promise<void> => {
        b.waited += n;
        if (b.biting && (b.left -= n) <= 0) b.biting = false;
        return Promise.resolve();
      },
    },
  };
}

function tidyHome(bite?: ReturnType<typeof fakeBite>['bite'], lines?: string[]) {
  const log = { debug: () => undefined, info: (m: string) => lines?.push(m), warn: (m: string) => lines?.push(m), error: (m: string) => lines?.push(m) };
  const h = fakeHome({
    containers: {
      '3,0,0': { kind: 'chest', items: Array.from({ length: 27 }, () => item('carrot', 64)) },
      '-3,0,0': { kind: 'chest', items: [box(), box(), box()] }, // the chest of spares
    },
    inv: [item('iron_pickaxe', 1)],
    ...(bite ? { bite } : {}),
    log,
  });
  h.settings.set('throwawayMin', '0');
  return h;
}
const onGround = (h: ReturnType<typeof tidyHome>) => [...h.boxes.keys()].filter((k) => k !== '3,0,0' && k !== '-3,0,0');

describe('RF49 1: a box step holds the eater off, digs again once a bite ends, and names a box left standing', () => {
  it('a bite that cut the dig (the Realm: `timeout after 12 ticks`): the dig again after it, the box boxed and picked up (before: left standing, `tidy: nothing boxed`)', async () => {
    const f = fakeBite(12);
    const lines: string[] = [];
    const h = tidyHome(f.bite, lines);
    let digs = 0;
    h.fail.digResult = () => {
      digs++;
      if (digs > 1) return undefined;
      f.start(); // an urgent bite starts with the dig and cuts it
      return { ok: false, reason: 'timeout after 12 ticks' };
    };
    await h.logistics.scan(never);
    const r = await h.logistics.tidy(never);
    console.log(`RF49 1 retry: ${lines.filter((l) => l.includes('dig of the box') || l.startsWith('tidy:')).join(' | ')}`);
    expect(r.boxed).toEqual([expect.objectContaining({ item: 'carrot', stacks: 27 })]);
    expect(digs).toBe(2);
    expect(onGround(h)).toEqual([]);
    expect(lines.some((l) => /the dig of the box at -?\d+ -?\d+ -?\d+ ended timeout after 12 ticks \(a bite under way: waited \d+ ticks for it\); digging it again/.test(l))).toBe(true);
  });

  it('the eater is held off for the whole step (place, fill, dig, pickup) and the step waits for a bite under way first', async () => {
    const f = fakeBite(20);
    const h = tidyHome(f.bite);
    const holdsAt: number[] = [];
    h.fail.onPlaced = () => holdsAt.push(f.b.holds);
    h.fail.onDig = () => holdsAt.push(f.b.holds);
    await h.logistics.scan(never);
    f.start(); // a bite under way when the step begins
    const r = await h.logistics.tidy(never);
    expect(r.boxed).toHaveLength(1);
    expect(holdsAt.length).toBe(2);
    expect(Math.min(...holdsAt)).toBeGreaterThan(0);
    expect(f.b.waited).toBeGreaterThanOrEqual(20);
    expect(f.b.holds).toBe(0); // all released
  });

  it('a dig that fails again: the box left standing is said with what it holds (before: `tidy: nothing boxed`, 1 728 carrots in the open unsaid)', async () => {
    const f = fakeBite(5);
    const lines: string[] = [];
    const h = tidyHome(f.bite, lines);
    h.fail.digResult = () => ({ ok: false, reason: 'timeout after 12 ticks' });
    await h.logistics.scan(never);
    const r = await h.logistics.tidy(never);
    const tidy = lines.find((l) => l.startsWith('tidy:'));
    console.log(`RF49 1 standing: ${tidy}`);
    expect(onGround(h)).toHaveLength(1);
    expect(r.standing).toEqual([expect.objectContaining({ holds: '27 stacks of carrot' })]);
    expect(tidy).toMatch(/^tidy: a box of 27 stacks of carrot left standing at -?\d+ -?\d+ -?\d+ \(.*\); I pick it up when I am near it again/);
    expect(standingLine(r)).toContain('a box of 27 stacks of carrot left standing');
    expect(unloadLine(r)).toContain('a box of 27 stacks of carrot left standing');
  });

  it('the kit: a held eater blocks a bite that is not urgent; an urgent one still goes in', () => {
    const base = { fighting: false, health: 20, busy: false, walking: false, urgent: false };
    expect(autoEatBlocked({ ...base })).toBe(false);
    expect(autoEatBlocked({ ...base, held: true })).toBe(true);
    expect(autoEatBlocked({ ...base, held: true, urgent: true })).toBe(false);
  });

  it('boxHeldText: stacks, loose counts, more kinds', () => {
    expect(boxHeldText({ carrot: 1728 })).toBe('27 stacks of carrot');
    expect(boxHeldText({ carrot: 64 })).toBe('1 stack of carrot');
    expect(boxHeldText({ iron_ingot: 12, coal: 192 })).toBe('3 stacks of coal and 12 iron_ingot');
    expect(boxHeldText({ a: 3, b: 2, c: 1, d: 1 })).toMatch(/^3 a and 2 b, 2 kinds more$/);
    expect(boxHeldText({})).toBeUndefined();
  });
});

// ---- 3: trampled farmland under the feet ------------------------------------------------------------------------

describe('RF49 3: a block top that rose 1/16 into the feet lifts the body (farmland trampled to dirt)', () => {
  // farmland (15/16) at y 72 turned to dirt (a full block) under a body standing on the farmland's top
  const world = (top: number): BlockQuery => ({
    solidAt: (_x, y) => y <= 72,
    boxesAt: (_x, y) => (y === 72 ? [[0, 0, 0, 1, top, 1]] : y < 72 ? [[0, 0, 0, 1, 1, 1]] : []),
  });

  it('the body on the farmland when it turns to dirt: on the dirt top the next tick (before: fell 4 ticks into it, 0.7685 under the server)', () => {
    const r = moveBody(world(1), { x: 0.5, y: 72.9375, z: 0.5 }, { x: 0, y: -0.0784, z: 0 }, true)!;
    console.log(`RF49 3: dy ${r.dy.toFixed(4)}, onGround ${r.onGround}`);
    expect(72.9375 + r.dy).toBeCloseTo(73, 4);
    expect(r.onGround).toBe(true);
  });

  it('standing on the farmland as it is, or on a full block: no lift; a deeper overlap is no lift either', () => {
    const a = moveBody(world(0.9375), { x: 0.5, y: 72.9375, z: 0.5 }, { x: 0, y: -0.0784, z: 0 }, true)!;
    expect(72.9375 + a.dy).toBeCloseTo(72.9375, 6);
    expect(embedRise([[0, 72, 0, 1, 73, 1]], [0.2, 73, 0.2, 0.8, 74.8, 0.8])).toBe(0);
    expect(embedRise([[0, 72, 0, 1, 73, 1]], [0.2, 72.5, 0.2, 0.8, 74.3, 0.8])).toBe(0);
    expect(embedRise([[0, 72, 0, 1, 73, 1]], [0.2, 72.9375, 0.2, 0.8, 74.7375, 0.8])).toBeCloseTo(0.0625, 6);
    expect(EMBED_LIFT).toBeGreaterThan(0.0625);
  });

  it('no lift into a ceiling', () => {
    expect(embedRise([[0, 72, 0, 1, 73, 1], [0, 74.75, 0, 1, 75, 1]], [0.2, 72.9375, 0.2, 0.8, 74.7375, 0.8])).toBe(0);
  });
});

// ---- 4: a food fight out of reach -------------------------------------------------------------------------------

function fightSetup(entities: Map<bigint, EntityInfo>) {
  const src = new FakeSource();
  const loop = new FakeLoop();
  const mover = new FakeMover();
  const sword: ItemStack = { name: 'iron_sword', networkId: 309, count: 1, metadata: 0, stackId: 9 };
  const inv = { slots: Array.from({ length: 36 }, (_, i) => (i === 0 ? sword : null)), selected: 0 };
  const mobs = new MobTracker(src, { entities: () => entities, selfRuntimeId: () => 1n, selfPos: () => loop.state.pos });
  src.emit('start_game', { entity_id: -42n });
  src.emit('set_health', { health: 20 });
  const combat = new CombatController({
    loop,
    mover,
    entities: () => entities,
    mobs,
    inventory: inv,
    hotbar: {
      select: (s) => {
        inv.selected = s;
        return true;
      },
      rawItem: () => undefined,
    },
    source: src,
    selfRuntimeId: () => 1n,
  });
  const attacks = () => src.sent.filter((p) => p.name === 'inventory_transaction');
  return { loop, mover, combat, attacks };
}

describe('RF49 4: the fight reaches the target from the eyes or gives it up; the hunt walks take no hurting fall', () => {
  it('approachAbove: a pig 1 over, a zombie 2', () => {
    expect(approachAbove('minecraft:pig', 3)).toBe(1);
    expect(approachAbove('minecraft:chicken', 3)).toBe(1);
    expect(approachAbove('minecraft:zombie', 3)).toBe(2);
  });

  it("a pig in a pocket 2 below the ledge: the approach's goal ends no more than 1 over its feet (before: the ledge met the goal, the pig 3.1 from the eyes)", async () => {
    // the bot on the ledge at -60, the pig 2 below and 2 off: the feet within the goal's 2.5
    const ents = new Map<bigint, EntityInfo>([[7n, mob(7n, 'minecraft:pig', { x: 0.5, y: -62, z: 2.5 })]]);
    const s = fightSetup(ents);
    s.loop.pos = { x: 0.5, y: -60, z: 0.5 };
    void s.combat.fight(7n);
    for (let i = 0; i < 30; i++) {
      s.loop.step();
      await flush();
    }
    const g = s.mover.gotos.at(-1)?.goal as { type: string; p: Vec3; r: number; above?: number } | undefined;
    expect(g).toMatchObject({ type: 'near', r: 2.5, above: 1 });
    expect(g!.p.y).toBe(-62);
    s.combat.cancel?.();
  });

  it('out of reach by less than 0.3 with no strike: unreachable after the stall time (before: the fight went on, 0 attacks in 60 s)', async () => {
    const ents = new Map<bigint, EntityInfo>([[7n, mob(7n, 'minecraft:pig', { x: 0.5, y: -62, z: 2.5 })]]);
    const s = fightSetup(ents);
    s.loop.pos = { x: 0.5, y: -60, z: 0.5 };
    let res: { reason?: string } | undefined;
    void s.combat.fight(7n, { stallTicks: 60 }).then((r) => {
      res = r;
    });
    for (let i = 0; i < 200 && !res; i++) {
      // the walk ends `ok` where it stands (the ledge), as on the Realm
      if (s.mover.nav.busy) s.mover.finish({ ok: true });
      s.loop.step();
      await flush();
    }
    expect(s.attacks()).toHaveLength(0);
    expect(res?.reason).toBe('unreachable');
  });

  it("the hunt's walk: no hurting fall first, the fall rules only when that finds no way", async () => {
    const gotos: (GotoOptions | undefined)[] = [];
    const mk = (first: 'ok' | 'unreachable') =>
      new Hunter({
        entities: () => new Map(),
        position: () => ({ x: 0, y: 64, z: 0 }),
        isBaby: () => false,
        inventory: { slots: [] },
        mover: {
          goto: (_g, o) => {
            gotos.push(o);
            return Promise.resolve(gotos.length === 1 && first === 'unreachable' ? { ok: false, reason: 'unreachable' } : { ok: true });
          },
          collect: () => Promise.resolve({ ok: true }),
        },
        combat: { fight: () => Promise.reject(new Error('no fight')) },
      });
    await mk('ok').walkTo({ x: 100, y: 64, z: 0 }, 6, 400);
    expect(gotos).toHaveLength(1);
    expect(gotos[0]).toMatchObject({ hurtFalls: false });
    gotos.length = 0;
    const r = await mk('unreachable').walkTo({ x: 100, y: 64, z: 0 }, 6, 400);
    expect(r.ok).toBe(true);
    expect(gotos).toHaveLength(2);
    expect(gotos[0]).toMatchObject({ hurtFalls: false });
    expect(gotos[1]?.hurtFalls).toBeUndefined();
  });
});

// ---- 5: an unused box kept --------------------------------------------------------------------------------------

function spareHome(o: { carried?: number } = {}) {
  const lines: string[] = [];
  const log = { debug: () => undefined, info: (m: string) => lines.push(m), warn: (m: string) => lines.push(m), error: (m: string) => lines.push(m) };
  const h = fakeHome({
    containers: {
      '-3,0,0': { kind: 'chest', items: [box(), box(), box()] }, // the chest of spares, by home
      '40,0,0': { kind: 'chest', items: Array.from({ length: 26 }, () => item('sand')) }, // the far chest of sand
    },
    inv: [item('iron_pickaxe', 1), item('sand'), ...Array.from({ length: o.carried ?? 0 }, () => box())],
    log,
  });
  h.settings.set('throwawayMin', '0');
  h.settings.set('homeChestRadius', '48');
  return { h, lines };
}
const boxesIn = (h: ReturnType<typeof spareHome>['h'], key: string) => h.boxes.get(key)!.slots.filter((x) => x && isShulkerBox(x.name)).length;
const boxesCarried = (h: ReturnType<typeof spareHome>['h']) => h.inv.filter((x) => x && isShulkerBox(x.name)).length;

describe('RF49 5: a box taken for a tidy step that never came goes back; its reason is that of the moment', () => {
  it('the items gone by the time the chest of spares is open: no box taken, the reason said (before: taken, `its deposit leaves 27 full stacks`, carried on)', async () => {
    const { h, lines } = spareHome();
    await h.logistics.scan(never);
    h.setPos({ x: 0.5, y: 0, z: 0.5 });
    h.fail.onOpen = (k) => {
      if (k === '-3,0,0') h.inv.forEach((x, i) => (x?.name === 'sand' ? (h.inv[i] = null) : undefined)); // a /clear on the way
    };
    await h.logistics.unload(never);
    const line = lines.find((l) => l.includes('before the walk to 40 0 0'));
    console.log(`RF49 5 recheck: ${line}`);
    expect(line).toMatch(/^unload: no box taken before the walk to 40 0 0: the deposit no longer leaves 27 full stacks of sand to box there/);
    expect(boxesCarried(h)).toBe(0);
    expect(boxesIn(h, '-3,0,0')).toBe(3);
  });

  it('the box taken and the step not come (the items left on the walk): owed back, counted for the spares job, which puts it back (before: kept as the stash box)', async () => {
    const { h, lines } = spareHome();
    await h.logistics.scan(never);
    h.setPos({ x: 0.5, y: 0, z: 0.5 });
    h.fail.onGoto = (k) => {
      if (k === '40,0,0') h.inv.forEach((x, i) => (x?.name === 'sand' ? (h.inv[i] = null) : undefined)); // gone on the walk out
    };
    await h.logistics.unload(never);
    h.fail.onGoto = undefined;
    expect(boxesCarried(h)).toBe(1);
    expect(lines.some((l) => l.includes('taken for a tidy step that did not come goes back to the chest of spares'))).toBe(true);
    expect(h.logistics.load().spares).toBe(1);
    const r = await h.logistics.returnSpares(never);
    console.log(`RF49 5 owed: ${unloadLine(r)}`);
    expect(boxesCarried(h)).toBe(0);
    expect(boxesIn(h, '-3,0,0')).toBe(3);
    expect(h.logistics.load().spares).toBe(0);
  });

  it("a box carried before stays the stash step's: only the owed one goes back", async () => {
    const { h } = spareHome({ carried: 1 });
    await h.logistics.scan(never);
    h.setPos({ x: 0.5, y: 0, z: 0.5 });
    h.fail.onGoto = (k) => {
      if (k === '40,0,0') h.inv.forEach((x, i) => (x?.name === 'sand' ? (h.inv[i] = null) : undefined));
    };
    await h.logistics.unload(never);
    h.fail.onGoto = undefined;
    const carried = boxesCarried(h);
    const inChest = boxesIn(h, '-3,0,0');
    if (carried === 2) {
      // the unload took one and could not give it back on its own
      expect(h.logistics.load().spares).toBe(1);
      await h.logistics.returnSpares(never);
    }
    expect(boxesCarried(h)).toBe(1);
    expect(boxesIn(h, '-3,0,0')).toBe(carried === 2 ? 3 : inChest);
    expect(h.logistics.load().spares).toBe(0);
  });
});
