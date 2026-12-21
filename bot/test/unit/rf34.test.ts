// Track RF34: fixes from Realm check 34.
//   1 (MED/HIGH) the way out of a pit rises to its rim: steps at the floor's level (a tunnel into a cave 6 off a shaft
//     1 x 1, 30 deep) are no way out; in a shaft 1 wide the pillar or the ladders first. Cells given up on for a walk
//     from inside a pit are tried again once out of it (the walks' blacklist round the build cleared). What a climb
//     left `dug at the end` is dug at a plain run's end, or the end line says it stays.
//   2 (MED) a pickup never drops into a place it has no walk out of (RC34: the pickup after a fight dropped 6.9 into a
//     clear's new pit), and a clear's pit once its stair is gone is marked out of every walk for the pickups.
//   3 (LOW) the ladder climb's speed and its exit onto the rim, the mending query's note, the stop line's grammar, a
//     drop beside an idle bot.
import { describe, expect, it } from 'vitest';
import { collectItems, type CollectDeps } from '../../src/skills/collect/collect.ts';
import type * as Wayback from '../../src/skills/collect/wayback.ts';
import { planBuild } from '../../src/skills/build/plan.ts';
import { BuildRunner, type RunnerDeps } from '../../src/skills/build/runner.ts';
import * as sim from '../../src/skills/build/sim.ts';
import { walkReach } from '../../src/skills/build/sim.ts';
import { key, type BuildSpec, type Cell } from '../../src/skills/build/types.ts';
import { NavBlacklist } from '../../src/skills/nav/blacklist.ts';
import type { NavGoal } from '../../src/skills/nav/goals.ts';
import type { EntityInfo, ItemStack, Vec3 } from '../../src/world/types.ts';
import { shapeOf } from './skills/build-b35-measure.ts';
import { pitIn } from './skills/build-b41-measure.ts';
import { FakeBot, FakeInventory, FLOOR_Y, FlatWorld } from './skills/build-fakes.ts';
import type { WalkDeps } from '../../src/skills/build/walkway.ts';
import * as owed from '../../src/tasks/process/nether-owed.ts';

// (by the module, so the file runs on the code before the change: the cases fail, not the import; the new module by a
// dynamic import in its cases)
const { pitWayOut } = sim;
const wayback = (): Promise<typeof Wayback> => import('../../src/skills/collect/wayback.ts');
const DEEP_BOX = { min: { x: -30, y: FLOOR_Y - 60, z: -30 }, max: { x: 40, y: FLOOR_Y + 20, z: 40 } };
const OPTS = { scaffold: true, safeEdge: 3, maxColumn: 6, shapeOf } as const;
const GROUND = FLOOR_Y + 1;
const DEEP = 30;
const FLOOR = FLOOR_Y - DEEP + 1; // the shaft's floor (feet)

/**
 * A shaft 1 x 1, 30 deep, at x 0 z 0, and a cave beside it at its floor's level 6 off (z -6 .. -10, x -2 .. 2, 3 high),
 * its far end a block higher (RC34's cave rose towards the ground).
 */
function shaftWithCave(): FlatWorld {
  const w = new FlatWorld();
  pitIn(w, 1, 1, DEEP);
  for (let x = -2; x <= 2; x++) for (let z = -10; z <= -6; z++) for (let y = FLOOR; y <= FLOOR + 2; y++) w.set({ x, y, z }, 'air');
  for (let x = -2; x <= 2; x++) for (const z of [-10, -9]) w.set({ x, y: FLOOR, z }, 'dirt');
  return w;
}

/** A wall of 4 on the ground 14 off the shaft. */
const WALL: BuildSpec = { kind: 'file', label: 'wall', places: [0, 1, 2, 3].map((x) => ({ pos: { x, y: GROUND, z: 14 }, name: 'stone_bricks' })) };

function runIn(w: FlatWorld, items: Record<string, number>, more: (bot: FakeBot) => Partial<RunnerDeps> = () => ({})) {
  const plan = planBuild(w, WALL, { start: { x: 1, y: GROUND, z: 17 }, ...OPTS });
  const walks = (from: Cell, to: Cell): boolean => walkReach(w, from, [to], DEEP_BOX) === true;
  const bot = new FakeBot(w, new FakeInventory({ stone_bricks: 4, ...items }), { x: 0.5, y: FLOOR, z: 0.5 }, { walks });
  const log: string[] = [];
  const at = (m: string): void => void log.push(m);
  const r = new BuildRunner(plan, { ...bot.deps(), log: { info: at, warn: at, debug: () => {}, error: at }, ...more(bot) });
  return { r, bot, log };
}

describe('Track RF34 (1): the way out of a pit rises to its rim', () => {
  it('pitWayOut: no tunnel at the floor level into a cave 6 off a shaft 30 deep (before: 10 digs into the cave)', () => {
    const w = shaftWithCave();
    const way = pitWayOut(w, { x: 0, y: FLOOR, z: 0 }, () => 1, [{ x: 0, y: GROUND, z: 14 }]);
    expect(way).toBeUndefined();
  });

  it('pitWayOut: a pit 3 deep still has its steps, each dig a level up, the last on the rim', () => {
    const w = new FlatWorld();
    pitIn(w, 3, 3, 3);
    const way = pitWayOut(w, { x: 1, y: FLOOR_Y - 2, z: 1 }, () => 1, [{ x: 1, y: GROUND, z: 10 }])!;
    expect(way).toBeDefined();
    expect(way.path.at(-1)!.y).toBe(GROUND);
    let prev = way.path[0]!;
    for (const st of way.steps) {
      if (st.digs.length) expect(st.to.y).toBeGreaterThan(prev.y);
      prev = st.to;
    }
  });

  it('the builder on the floor of the shaft with the cave, 64 dirt: out on a pillar, nothing of the cave side dug, the wall built', async () => {
    const t = runIn(shaftWithCave(), { dirt: 64 });
    expect(await t.r.run()).toEqual({ state: 'done' });
    // (ef366910: `in a pit ... digging 10 blocks to cut steps up its side`, a tunnel into the cave)
    expect(t.r.stats.pitOuts ?? 0).toBe(0);
    expect(t.r.stats.shaftPillars).toBe(1);
    expect(t.r.stats.placed).toBe(4);
    for (let z = -5; z <= -1; z++) for (const y of [FLOOR, FLOOR + 1]) expect(t.bot.world.name({ x: 0, y, z })).toBe('dirt');
    expect(t.log.join('\n')).not.toMatch(/cut steps up its side/);
  }, 60_000);
});

describe('Track RF34 (1): cells given up on in a pit are tried again once out', () => {
  it('two cells skipped for a blacklisted walk while in the shaft, the bot lifted out: both tried again and placed', async () => {
    const w = new FlatWorld();
    pitIn(w, 1, 1, DEEP);
    const bl = new NavBlacklist({ now: () => 0 });
    let lifted = false;
    let given = 0;
    const t = runIn(w, {}, (bot) => {
      const base = bot.deps();
      const at = (m: string): void => {
        t.log.push(m);
        // (the climb that got the body out on the Realm: here a lift once two cells are given up on)
        if (/ skipped| waits:/.test(m) && ++given >= 2 && !lifted) {
          lifted = true;
          bot.feet = { x: 1.5, y: GROUND, z: 0.5 };
        }
      };
      return {
        // the navigator's blacklist over the goals' members (3 failures each)
        goto: async (g: NavGoal, o) => {
          const all = g.type === 'any' ? g.goals : [g];
          const live = all.filter((m) => m.type !== 'block' || !bl.blocked(m.p));
          if (!live.length) return { ok: false, reason: 'blacklisted' };
          const r = await base.goto(g.type === 'any' ? { type: 'any', goals: live } : g, o);
          for (const m of live) {
            if (m.type !== 'block') continue;
            if (r.ok) bl.succeed(`b:${m.p.x},${m.p.y},${m.p.z}`);
            else bl.failBlock(m.p);
          }
          return r;
        },
        forgetWalks: (box) => void bl.forgetIn((p) => p.x >= box.min.x && p.x <= box.max.x && p.y >= box.min.y && p.y <= box.max.y && p.z >= box.min.z && p.z <= box.max.z),
        log: { info: at, warn: at, debug: () => {}, error: at },
      };
    });
    const end = await t.r.run();
    expect(lifted).toBe(true);
    // (ef366910: the cells given up on in the shaft stay skipped, the bot on the ground beside them)
    expect(end.state).toBe('done');
    expect(t.r.stats.placed).toBe(4);
    expect(t.r.stats.skipped).toEqual([]);
    expect(t.r.stats.pitRetries).toBeGreaterThanOrEqual(2);
    expect(t.log.join('\n')).toMatch(/out of the pit at .*tried again/);
  }, 60_000);

  it('NavBlacklist.forgetIn: the cells inside go, the others stay', () => {
    const bl = new NavBlacklist({ now: () => 0, failures: 1 });
    bl.failBlock({ x: 1, y: 2, z: 3 });
    bl.fail('place:5,2,3');
    bl.failBlock({ x: 40, y: 2, z: 3 });
    expect(bl.forgetIn((p) => p.x < 10)).toBe(2);
    expect(bl.blocked({ x: 1, y: 2, z: 3 })).toBe(false);
    expect(bl.has('place:5,2,3')).toBe(false);
    expect(bl.blocked({ x: 40, y: 2, z: 3 })).toBe(true);
  });
});

describe('Track RF34 (1): what a climb left is dug at a plain run\'s end, or said', () => {
  /** A plain run on flat ground whose first walk is a climb (climbFirst) that leaves `left` blocks of dirt. */
  async function climbRun(left: readonly Cell[], unreachable?: Set<string>) {
    const w = new FlatWorld();
    const plan = planBuild(w, WALL, { start: { x: 1, y: GROUND, z: 17 }, ...OPTS });
    const bot = new FakeBot(w, new FakeInventory({ stone_bricks: 4, dirt: 16 }), { x: 1.5, y: GROUND, z: 30.5 }, unreachable ? { unreachable } : {});
    const base = bot.deps();
    const log: string[] = [];
    const at = (m: string): void => void log.push(m);
    const r = new BuildRunner(plan, {
      ...base,
      goto: (g, o) => {
        if (o?.allowPlace) for (const c of left) if (w.name(c) === 'air') w.set(c, 'dirt');
        return base.goto(g, o);
      },
      log: { info: at, warn: at, debug: () => {}, error: at },
    });
    r.climbFirst();
    const end = await r.run();
    return { end, r, w, log };
  }

  it('3 blocks beside the start: dug at the end', async () => {
    const left = [0, 1, 2].map((dy) => ({ x: 3, y: GROUND + dy, z: 29 }));
    const t = await climbRun(left);
    expect(t.end.state).toBe('done');
    expect(t.log.join('\n')).toMatch(/3 scaffold blocks left on the way \(dug at the end\)/);
    // (ef366910: the 3 stay, nothing said)
    for (const c of left) expect(t.w.name(c)).toBe('air');
    expect(t.r.stats.climbLeft ?? 0).toBe(0);
  }, 60_000);

  it('blocks no walk gets to: they stay, counted for the end line and said', async () => {
    const left = [{ x: 3, y: GROUND, z: 29 }, { x: 3, y: GROUND + 1, z: 29 }];
    const shut = new Set<string>();
    for (let x = -3; x <= 9; x++) for (let y = GROUND - 2; y <= GROUND + 6; y++) for (let z = 23; z <= 35; z++) shut.add(key({ x, y, z }));
    const t = await climbRun(left, shut);
    for (const c of left) expect(t.w.name(c)).toBe('dirt');
    // (ef366910: nothing counted, nothing said)
    expect(t.r.stats.climbLeft).toBe(2);
    expect(t.log.join('\n')).toMatch(/2 scaffold blocks a climb left stay \(no walk gets to them; 3 -59 29, 3 -60 29\)/);
  }, 60_000);
});

// ---- 2: no pickup into a pit

const ITEM = (name: string): ItemStack => ({ name, networkId: 1, count: 1, metadata: 0 });

describe('Track RF34 (2): a pickup never drops into a place it has no walk out of', () => {
  /** A pit 10 x 10, 7 deep, at x 0..9 z 0..9 (the clear's), the bot on the ground at its rim. */
  function pit(): FlatWorld {
    const w = new FlatWorld();
    pitIn(w, 10, 10, 7);
    return w;
  }
  const rim = { x: 10.5, y: GROUND, z: 4.5 };
  const floorDrop = { x: 7.5, y: FLOOR_Y - 6 + 0.125, z: 4.5 };

  it('noWayBack: a drop on the floor of the pit 7 deep has no way back; on the ground beside it, and with a stair, it has', async () => {
    const { noWayBack } = await wayback();
    const w = pit();
    expect(noWayBack(w, rim, floorDrop)).toMatch(/a fall of 7 into a place no walk climbs out of/);
    expect(noWayBack(w, rim, { x: 13.5, y: GROUND + 0.125, z: 4.5 })).toBeUndefined();
    // a stair up one side: a way back
    for (let i = 0; i < 7; i++) w.set({ x: 9, y: FLOOR_Y - 6 + i, z: i + 1 }, 'stone');
    expect(noWayBack(w, rim, floorDrop)).toBeUndefined();
  });

  it('OffWalks: a marked pit is out of every walk from outside it, not from inside, and not after OFF_WALKS_MS', async () => {
    const { OffWalks, OFF_WALKS_MS } = await wayback();
    let t = 0;
    const off = new OffWalks(() => t);
    off.mark({ min: { x: 0, y: FLOOR_Y - 6, z: 0 }, max: { x: 9, y: FLOOR_Y, z: 9 } }, 'the pit of the clear');
    expect(off.why(rim, floorDrop)).toBe('the pit of the clear');
    expect(off.why({ x: 4.5, y: FLOOR_Y - 6, z: 4.5 }, floorDrop)).toBeUndefined();
    t = OFF_WALKS_MS;
    expect(off.why(rim, floorDrop)).toBeUndefined();
    expect(off.size).toBe(0);
  });

  it('collectItems: the drops on the pit floor are left where they lie, the one on the ground picked up', async () => {
    const { noWayBack } = await wayback().catch(() => ({ noWayBack: (): undefined => undefined }));
    const w = pit();
    const ents = new Map<bigint, EntityInfo>([
      [1n, { runtimeId: 1n, type: 'minecraft:item', pos: floorDrop, item: ITEM('cobblestone'), updatedAt: -1e9 } as EntityInfo],
      [2n, { runtimeId: 2n, type: 'minecraft:item', pos: { x: 12.5, y: GROUND + 0.125, z: 4.5 }, item: ITEM('rotten_flesh'), updatedAt: -1e9 } as EntityInfo],
    ]);
    let pos: Vec3 = { ...rim };
    let tick = 0n;
    const walked: Vec3[] = [];
    const slots: (ItemStack | null)[] = [];
    const deps: CollectDeps = {
      entities: () => ents,
      state: () => ({ pos, corrections: 0, tick }),
      goto: (g) => {
        const p = g.type === 'any' ? (g.goals[0] as { p: Vec3 }).p : (g as { p: Vec3 }).p;
        walked.push(p);
        pos = { x: p.x, y: p.y, z: p.z };
        for (const [id, e] of ents) if (Math.hypot(e.pos.x - pos.x, e.pos.z - pos.z) < 1 && Math.abs(e.pos.y - pos.y) < 1) {
          ents.delete(id);
          slots.push(e.item!);
        }
        return Promise.resolve({ ok: true });
      },
      waitTicks: (n) => {
        tick += BigInt(n);
        return Promise.resolve();
      },
      inventory: { slots, room: () => 64, count: () => 0 },
      cancelled: () => false,
      now: () => 0,
      wayBack: (from, to) => noWayBack(w, from, to),
    };
    const r = await collectItems(8, 200, deps);
    // (ef366910: the walk to the floor of the pit, `a fall of 6.9 blocks`)
    expect(walked.every((p) => p.y >= GROUND - 1)).toBe(true);
    expect(r.pickedUp).toBe(1);
    expect(ents.has(1n)).toBe(true);
    expect(r.skipped).toBe(1);
  });
});

// ---- 3 -------------------------------------------------------------------------------------------------------------

/**
 * A body on a shaft's ladders as BDS moves it: 0.2 a tick up a ladder while the jump is held; past the top rung with
 * the jump held it rises onto the rim's level and hops on (in the air while the jump is held); pushed forward over the
 * rim's level it goes 0.25 a tick; no push and no jump: it stands. `far`: the most it went past the rim cell's centre.
 */
function rimBody(bot: FakeBot, rim: Cell, dir: { x: number; z: number }): WalkDeps & { far: () => number } {
  let keys: { jump?: boolean; forward?: number; sneak?: boolean } = {};
  let far = 0;
  const cell = (): Cell => ({ x: Math.floor(bot.feet.x), y: Math.floor(bot.feet.y + 1e-3), z: Math.floor(bot.feet.z) });
  return {
    far: () => far,
    position: () => bot.feet,
    onGround: () => bot.ground,
    move: (c) => void (keys = { ...keys, ...c }),
    waitTicks: (n) => {
      for (let i = 0; i < n; i++) {
        const c = cell();
        if (bot.world.name(c) === 'ladder') {
          if (keys.jump) bot.feet = { ...bot.feet, y: bot.feet.y + 0.2 };
          bot.ground = false;
        } else if (bot.feet.y < rim.y) {
          if (keys.jump) bot.feet = { ...bot.feet, y: Math.min(rim.y, bot.feet.y + 0.2) };
        } else {
          if (keys.forward) bot.feet = { ...bot.feet, x: bot.feet.x + dir.x * 0.25, z: bot.feet.z + dir.z * 0.25 };
          bot.ground = !keys.jump;
        }
        far = Math.max(far, (bot.feet.x - (rim.x + 0.5)) * dir.x + (bot.feet.z - (rim.z + 0.5)) * dir.z);
      }
      return Promise.resolve();
    },
  };
}

describe('Track RF34 (3): the ladder climb ends on the rim, the lines', () => {
  it('off the top rung: no jump over the rim, no push past its cell (RC34: 7.5 blocks past in the air, 11 walked back)', async () => {
    const w = new FlatWorld();
    pitIn(w, 1, 1, DEEP);
    const sh = sim.shaftOut(w, { x: 0, y: FLOOR, z: 0 })!;
    const dir = { x: sh.rim.x - 0, z: sh.rim.z - 0 };
    let body: ReturnType<typeof rimBody> | undefined;
    const t = runIn(w, { ladder: 30 }, (bot) => {
      body = rimBody(bot, sh.rim, dir);
      return { walkMove: body };
    });
    const end = await t.r.run();
    expect(end.state).toBe('done');
    expect(t.r.stats.shaftLadders).toBe(1);
    // (ef366910: the jump and the push held until the body stood on the rim: it went on over it, 15 blocks)
    expect(body!.far()).toBeLessThan(0.5);
    expect(t.log.join('\n')).toMatch(/out of the shaft at 0 -90 0 on the rim/);
  }, 60_000);

  it('the line of what stays at home: one stays, it; several stay, them', () => {
    const e = { name: 'elytra' } as Parameters<typeof owed.owedWords>[0][number];
    // (ef366910: `3 elytra stays in the chests at home: I take it back first`)
    expect(owed.owedStays?.([e, e, e], true)).toBe('3 elytra stay in the chests at home: I take them back first');
    expect(owed.owedStays?.([e, e], false)).toBe('2 elytra stay in the chests at home (taken back when I am home)');
    expect(owed.owedStays?.([e], true)).toBe('the elytra stays in the chests at home: I take it back first');
  });
});
