// Track B28 (decision 0169, docs/build.md "Walkways"): the build's own blocks at height as stands and steps, the edge
// held by the sneak, the way down by the build's own ways, the plan's choice by time against a column; and the water
// bucket kept as the build's gear (decision 0169 addendum).
import { appendFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Structure } from '../../../src/skills/build/formats/mcstructure.ts';
import { planBuild, type Plan, type PlanOptions, type Step } from '../../../src/skills/build/plan.ts';
import { BuildRunner, type RunnerDeps } from '../../../src/skills/build/runner.ts';
import { BuildJob, type JobDeps } from '../../../src/skills/build/job.ts';
import { holdEdge, stepDown, walkPath, walkwayFlood, walkwayKind, walkwayPath, WALKWAY_S, type WalkDeps } from '../../../src/skills/build/walkway.ts';
import { BUILD_GEAR, bucketGear } from '../../../src/skills/build/materials.ts';
import { airKey, FACE_GAP, LAND_NEAR, waterDrop, type DropDeps } from '../../../src/skills/build/descent.ts';
import { stepBody } from '../../../src/skills/input/physics.ts';
import { silentLogger } from '../../../src/log.ts';
import type { BodyState, MoveCommand } from '../../../src/skills/input/types.ts';
import { kindsOf, withGear } from '../../../src/chat/commands-build.ts';
import { parkKinds, type Bill, type FetchNow } from '../../../src/skills/build/bill.ts';
import { SETTING_DEFS } from '../../../src/config/settings.ts';
import type { BuildSpec, Cell } from '../../../src/skills/build/types.ts';
import { key } from '../../../src/skills/build/types.ts';
import type { Vec3 } from '../../../src/world/types.ts';
import { FakeBot, FakeInventory, FLOOR_Y, FlatWorld } from './build-fakes.ts';
import { measureJob, measureLine, rng, valleySpec } from './build-measure.ts';

const F = FLOOR_Y + 1;
const print = (line: string): void => {
  console.log(`[B28] ${line}`);
  if (process.env.B28_PRINT) appendFileSync(process.env.B28_PRINT, `${line}\n`);
};

/**
 * A body on the flat world for the walkway's moves: the keys held each tick, the sneak's edge rule (no move that leaves
 * the box without a block under it, as measured on BDS), a fall when nothing is under the box. Every command recorded,
 * with the position at the time.
 */
class FakeBody implements WalkDeps {
  readonly keys = { forward: 0, yaw: 0, sneak: false, sprint: false, jump: false };
  readonly moves: { c: Record<string, unknown>; at: Vec3; ground: boolean }[] = [];
  vy = 0;
  ticks = 0;
  readonly w: FlatWorld;
  readonly bot: FakeBot;
  constructor(w: FlatWorld, bot: FakeBot) {
    this.w = w;
    this.bot = bot;
  }
  position(): Vec3 {
    return this.bot.feet;
  }
  onGround(): boolean {
    return this.bot.ground;
  }
  move(c: Record<string, unknown>): void {
    this.moves.push({ c: { ...c }, at: { ...this.bot.feet }, ground: this.bot.ground });
    Object.assign(this.keys, c);
  }
  private solid(x: number, y: number, z: number): boolean {
    return (this.w.blockAt({ x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) })?.boxes.length ?? 0) > 0;
  }
  /** a block under the body's box (0.6 wide) with the feet at y */
  supported(x: number, z: number, y: number): boolean {
    for (const dx of [-0.29, 0.29]) for (const dz of [-0.29, 0.29]) if (this.solid(x + dx, y - 0.01, z + dz)) return true;
    return false;
  }
  private free(x: number, z: number, y: number): boolean {
    for (const dx of [-0.29, 0.29]) for (const dz of [-0.29, 0.29]) for (const dy of [0.01, 1, 1.79]) if (this.solid(x + dx, y + dy, z + dz)) return false;
    return true;
  }
  waitTicks(n: number): Promise<void> {
    for (let i = 0; i < n; i++) this.tick();
    return Promise.resolve();
  }
  private tick(): void {
    this.ticks++;
    const k = this.keys;
    const p = this.bot.feet;
    const speed = k.forward * (k.sneak && this.bot.ground ? 0.065 : 0.2);
    const yaw = (k.yaw * Math.PI) / 180;
    let dx = -Math.sin(yaw) * speed;
    let dz = Math.cos(yaw) * speed;
    if (this.bot.ground && k.sneak) {
      if (!this.supported(p.x + dx, p.z, p.y)) dx = 0;
      if (!this.supported(p.x + dx, p.z + dz, p.y)) dz = 0;
    }
    if (!this.free(p.x + dx, p.z, p.y)) dx = 0;
    if (!this.free(p.x + dx, p.z + dz, p.y)) dz = 0;
    let y = p.y;
    if (!this.bot.ground) {
      this.vy = (this.vy - 0.08) * 0.98;
      const ny = y + this.vy;
      const floor = Math.floor(y - 1e-6);
      if (ny <= floor + 1e-6 && this.supported(p.x + dx, p.z + dz, floor)) {
        y = floor;
        this.bot.ground = true;
        this.vy = 0;
      } else y = ny;
    }
    this.bot.feet = { x: p.x + dx, y, z: p.z + dz };
    if (this.bot.ground && !this.supported(this.bot.feet.x, this.bot.feet.z, y)) {
      this.bot.ground = false;
      this.vy = 0;
    }
  }
}

/** A 1-wide strip of stone at height `h` over the flat world along +z, cells z0..z1 (its top: feet at F + h + 1). */
function strip(w: FlatWorld, h: number, z0: number, z1: number, x = 0): Cell[] {
  const out: Cell[] = [];
  for (let z = z0; z <= z1; z++) {
    const c = { x, y: F + h, z };
    w.set(c, 'stone');
    out.push(c);
  }
  return out;
}

describe('Track B28: the plan prices a walkway against a column', () => {
  // the bot up on a strip 9 over the ground (its own cells, placed): the cell to place beside the strip's far end
  const scene = (len: number, o: Partial<PlanOptions> = {}): Plan => {
    const w = new FlatWorld();
    const cells = strip(w, 8, 0, len);
    const t = { x: 1, y: F + 8, z: len };
    const spec: BuildSpec = { kind: 'file', label: 'strip', places: [...cells.map((pos) => ({ pos, name: 'stone' })), { pos: t, name: 'white_wool' }] };
    // (the area as a job's section has it: the ground the bot came up from in it)
    const area = { min: { x: -8, y: F - 1, z: -8 }, max: { x: 8, y: F + 20, z: len + 8 } };
    return planBuild(w, spec, { start: { x: 0, y: F + 9, z: 0 }, scaffold: true, maxColumn: 16, safeEdge: 3, area, ...o });
  };
  const placeOf = (p: Plan): Extract<Step, { op: 'place' }> | undefined => p.steps.find((s): s is Extract<Step, { op: 'place' }> => s.op === 'place' && s.name === 'white_wool');

  it('a cell along the strip: reached by a walk along it (walkway), not by a column', () => {
    const p = scene(9, { walkways: { water: true } });
    const s = placeOf(p);
    expect(s?.walkway).toBe(true);
    expect(s?.stand?.y).toBe(F + 9);
    expect(p.steps.some((x) => x.op === 'pillar')).toBe(false);
    expect(p.walkways).toBe(true);
  });

  it('the same cell 40 blocks along: a column is quicker (WALKWAY_S), so a column', () => {
    const p = scene(40, { walkways: { water: true } });
    expect(placeOf(p)?.walkway).toBeUndefined();
    expect(p.steps.some((x) => x.op === 'pillar')).toBe(true);
    // (the walk: 38 blocks or more sneaking against a column of about 6)
    expect(38 * WALKWAY_S.sneakBlock).toBeGreaterThan(WALKWAY_S.waterDrop + WALKWAY_S.walkStart + 8 * (WALKWAY_S.pillarUp + WALKWAY_S.digDown));
  });

  it('no bucket: no walkway beside a drop a fall off costs health (the plan without walkways)', () => {
    const p = scene(9, { walkways: { water: false } });
    expect(placeOf(p)?.walkway).toBeUndefined();
    const plain = scene(9);
    expect(JSON.stringify(p.steps)).toBe(JSON.stringify(plain.steps));
    expect(p.skipped).toEqual(plain.skipped);
    const w = new FlatWorld();
    strip(w, 8, 0, 4);
    const rule = { floor: () => true, safeEdge: 3, water: false };
    expect(walkwayKind(w, { x: 0, y: F + 9, z: 2 }, rule)).toBeUndefined();
    expect(walkwayKind(w, { x: 0, y: F + 9, z: 2 }, { ...rule, water: true })).toBe('walkway');
    // beside a deep drop only on a full cube (the floor the edge rule was measured on): a path block's top 1/16 lower
    const path = { blockAt: (c: Cell) => (c.x === 0 && c.y === F + 8 && c.z === 2 ? { name: 'grass_path', boxes: [[0, 0, 0, 1, 0.9375, 1]] } : w.blockAt(c)) };
    expect(walkwayKind(path, { x: 0, y: F + 9, z: 2 }, { ...rule, water: true })).toBeUndefined();
  });

  it('the setting off: today\'s plan exactly (no walkway step, no stay, the same steps)', () => {
    const off = scene(9);
    const unset = scene(9, { walkways: undefined });
    expect(JSON.stringify(unset.steps)).toBe(JSON.stringify(off.steps));
    expect(off.steps.some((s) => (s.op === 'place' ? s.walkway === true : s.op === 'descend' && s.stay === true))).toBe(false);
    expect(off.walkways).toBeUndefined();
    expect(SETTING_DEFS.buildWalkways.default).toBe(false);
  });

  it('a walk along the build: steps down of 1 and 2, never up beside a deep drop, never onto a cell off the build beside one', () => {
    const w = new FlatWorld();
    // 0..3 at 8, 4 at 7, 5 at 5 (down 2), 6 at 6 (up 1 beside the deep drop: no jump there)
    strip(w, 8, 0, 3);
    w.set({ x: 0, y: F + 7, z: 4 }, 'stone');
    w.set({ x: 0, y: F + 5, z: 5 }, 'stone');
    w.set({ x: 0, y: F + 6, z: 6 }, 'stone');
    const fl = walkwayFlood(w, { x: 0, y: F + 9, z: 0 }, { floor: () => true, safeEdge: 3, water: true });
    expect(fl.get(key({ x: 0, y: F + 8, z: 4 }))?.dy).toBe(-1);
    expect(fl.get(key({ x: 0, y: F + 6, z: 5 }))?.dy).toBe(-2);
    expect(fl.has(key({ x: 0, y: F + 7, z: 6 }))).toBe(false);
    expect(walkwayPath(fl, { x: 0, y: F + 6, z: 5 })?.length).toBe(6);
    // the cost: 3 level steps (sneaking, centred) and two steps down
    expect(fl.get(key({ x: 0, y: F + 6, z: 5 }))!.s).toBeCloseTo(3 * WALKWAY_S.sneakBlock + 2 * WALKWAY_S.stepDown, 5);
  });

  // the e2e's scene (build-height `walkway`): a strip of stone 22 up with the bot on it, a strip of wool beside it to place
  const twoStrips = (len: number, wool: (z: number) => boolean, stone: (z: number) => boolean = () => true): Plan => {
    const w = new FlatWorld();
    const places: BuildSpec['places'] = [];
    for (let z = 0; z < len; z++) {
      if (stone(z)) {
        w.set({ x: 0, y: F + 22, z }, 'stone');
        places.push({ pos: { x: 0, y: F + 22, z }, name: 'stone' });
      }
      if (wool(z)) places.push({ pos: { x: 1, y: F + 22, z }, name: 'white_wool' });
    }
    return planBuild(w, { kind: 'file', label: 'walkstrip', places }, { start: { x: 0, y: F + 23, z: 0 }, scaffold: true, maxColumn: 30, safeEdge: 3, walkways: { water: true } });
  };

  it('up on a walkway the nearest cell first: a strip of 24 placed from the strip beside it, none skipped, no way off (before: 24 skipped)', () => {
    const p = twoStrips(24, () => true);
    const places = p.steps.filter((s): s is Extract<Step, { op: 'place' }> => s.op === 'place');
    expect(p.skipped).toEqual([]);
    expect(places.length).toBe(24);
    expect(places.every((s) => s.walkway === true && s.stand?.y === F + 23 && s.stand.x === 0)).toBe(true);
    expect(p.steps.some((s) => s.op === 'pillar')).toBe(false);
  });

  it('a plan that comes off a walkway finds its columns from where it landed (before: every cell skipped `out of reach`)', () => {
    // the strip the bot stands on (z 0..3) and another strip 16 on (z 20..23) with the wool beside it: no walk along the
    // build gets there, so the plan comes off by water and climbs columns from the ground
    const p = twoStrips(24, (z) => z >= 20, (z) => z <= 3 || z >= 20);
    expect(p.skipped).toEqual([]);
    expect(p.steps.some((s) => s.op === 'pillar')).toBe(true);
    expect(p.steps.filter((s) => s.op === 'place').length).toBe(4);
  });
});

describe('Track B28: the edge held on a walkway', () => {
  it('holdEdge: the sneak key down and no other key', () => {
    const got: Record<string, unknown>[] = [];
    holdEdge({ move: (c) => got.push(c) });
    expect(got).toEqual([{ forward: 0, strafe: 0, sneak: true, sprint: false, jump: false }]);
  });

  it('a step down a 1-wide strip: whole keys, no sprint, no jump; the sneak let go only at the edge, held again on landing', async () => {
    const w = new FlatWorld();
    strip(w, 8, 0, 3);
    w.set({ x: 0, y: F + 6, z: 4 }, 'stone'); // a step down of 2
    const bot = new FakeBot(w, new FakeInventory({}), { x: 0.5, y: F + 9, z: 3.5 });
    const body = new FakeBody(w, bot);
    const r = await stepDown(body, { x: 0, y: F + 9, z: 3 }, { x: 0, y: F + 7, z: 4 });
    expect(r.ok).toBe(true);
    expect(Math.floor(bot.feet.z)).toBe(4);
    expect(bot.feet.y).toBe(F + 7);
    for (const m of body.moves) {
      if (m.c.forward !== undefined) expect([-1, 0, 1]).toContain(m.c.forward);
      expect(m.c.sprint ?? false).toBe(false);
      expect(m.c.jump ?? false).toBe(false);
    }
    const release = body.moves.find((m) => m.c.sneak === false)!;
    expect(release.at.z).toBeGreaterThan(4.2); // stopped by the edge rule over the edge (the box still on the block)
    expect(release.ground).toBe(true);
    expect(body.moves.at(-1)!.c.sneak).toBe(true);
    // on landing the sneak comes back at once (no move with it let go once on the ground again)
    const landed = body.moves.findIndex((m, i) => i > body.moves.indexOf(release) && m.ground);
    expect(body.moves.slice(landed).every((m) => m.c.sneak !== false)).toBe(true);
  });

  it('a level walk along the strip sneaking: never off its sides, the sneak held at the end', async () => {
    const w = new FlatWorld();
    strip(w, 8, 0, 6);
    const bot = new FakeBot(w, new FakeInventory({}), { x: 0.5, y: F + 9, z: 0.5 });
    const body = new FakeBody(w, bot);
    const path = [0, 1, 2, 3, 4, 5].map((z) => ({ x: 0, y: F + 9, z }));
    const r = await walkPath(body, path);
    expect(r.ok).toBe(true);
    expect(Math.floor(bot.feet.z)).toBe(5);
    expect(bot.feet.y).toBe(F + 9);
    expect(body.moves.every((m) => !m.c.forward || m.c.sneak === true)).toBe(true);
    expect(body.moves.at(-1)!.c.sneak).toBe(true);
  });
});

/** A runner on the strip scene: the walkway mover on the fake body, the water drop a teleport onto its landing. */
function stripRun(o: { water?: boolean; len?: number } = {}) {
  const w = new FlatWorld();
  const len = o.len ?? 9;
  const cells = strip(w, 8, 0, len);
  const t = { x: 1, y: F + 8, z: len };
  const spec: BuildSpec = { kind: 'file', label: 'strip', places: [...cells.map((pos) => ({ pos, name: 'stone' })), { pos: t, name: 'white_wool' }] };
  const bot = new FakeBot(w, new FakeInventory({ white_wool: 4, netherrack: 64, water_bucket: 1 }), { x: 0.5, y: F + 9, z: 0.5 });
  const body = new FakeBody(w, bot);
  const plan = planBuild(w, spec, { start: { x: 0, y: F + 9, z: 0 }, scaffold: true, maxColumn: 16, safeEdge: 3, walkways: { water: true } });
  const drops: Cell[] = [];
  const perchedAtClick: boolean[] = [];
  // the clutch wanted (on, the feet's height) as the runner asks for it, and when each click and drop came
  const clutch: { on: boolean; y: number }[] = [];
  const events: string[] = [];
  let wanted = false;
  const base = bot.deps();
  const deps: RunnerDeps = {
    ...base,
    place: (p, po) => {
      perchedAtClick.push(runner.perched());
      events.push(`place ${wanted ? 'wanted' : 'not wanted'}`);
      return base.place(p, po);
    },
    walkMove: body,
    onBuild: (c) => spec.places.some((b) => key(b.pos) === key(c)),
    waterDrop: (land) => {
      drops.push(land);
      events.push('drop');
      bot.feet = { x: land.x + 0.5, y: land.y, z: land.z + 0.5 };
      return Promise.resolve({ ok: true, hpLost: 0, ticks: 30 });
    },
    canWaterDrop: () => (o.water === false ? 'no water bucket' : undefined),
    clutchWanted: (on) => {
      wanted = on;
      clutch.push({ on, y: bot.feet.y });
    },
  };
  const runner = new BuildRunner(plan, deps);
  return { w, bot, body, plan, runner, drops, perchedAtClick, t, clutch, events, wanted: () => wanted };
}

describe('Track B28: the runner on a walkway', () => {
  it('walks the strip sneaking, places from it as on a column (perched), and comes down by water at the end', async () => {
    const s = stripRun();
    expect(s.plan.steps.some((x) => x.op === 'place' && x.walkway)).toBe(true);
    const end = await s.runner.run();
    expect(end).toEqual({ state: 'done' });
    expect(s.w.name(s.t)).toBe('white_wool');
    expect(s.runner.stats.walkways).toBeGreaterThanOrEqual(1);
    expect(s.perchedAtClick).toEqual([true]); // combat does not step there, the flee comes down first
    // the sneak held again after the click (the place skill may let it go)
    const after = s.body.moves.filter((m) => m.c.sneak !== undefined).at(-1);
    expect(after?.c.sneak).toBe(true);
    // the section ends on the ground: the water drop off the strip
    expect(s.drops.length).toBe(1);
    expect(s.runner.stats.walkwayOffs).toBe(1);
    expect(s.bot.feet.y).toBe(F);
    expect(s.runner.perched()).toBe(false);
  });

  it('the clutch is wanted for any fall while on the walkway (a knock off it), and by the guard\'s own rule again once down (before: never asked)', async () => {
    const s = stripRun();
    const end = await s.runner.run();
    expect(end).toEqual({ state: 'done' });
    // asked on up on the strip before the walk and the click, off again once down
    expect(s.clutch.find((c) => c.on)?.y).toBe(F + 9);
    expect(s.events[0]).toBe('place wanted');
    expect(s.clutch.at(-1)?.on).toBe(false);
    expect(s.wanted()).toBe(false);
  });

  it('a walk of the navigator never starts on a walkway: off it by water first', async () => {
    const s = stripRun();
    const seen: string[] = [];
    const d = (s.runner as unknown as { d: RunnerDeps }).d;
    const goto: RunnerDeps['goto'] = (g, go) => d.goto(g, go);
    (s.runner as unknown as { d: RunnerDeps }).d = {
      ...d,
      goto: (g, go) => {
        seen.push(`goto from y ${s.bot.feet.y - F}`);
        return goto(g, go);
      },
    };
    // (the wrapped deps' goto is the one that comes off first: called through the runner's own `d`)
    await goto({ type: 'block', p: { x: 5, y: F, z: -5 } });
    expect(s.drops.length).toBe(1);
    expect(seen).toEqual([]);
  });

  it('with no water drop possible now the walkway is not walked (the cell waits for the plain search)', async () => {
    const s = stripRun({ water: false });
    const end = await s.runner.run();
    expect(end.state).toBe('done');
    expect(s.runner.stats.walkways ?? 0).toBe(0);
  });
});

describe('Track B28: the job plans with walkways only when the setting is on', () => {
  const run = async (on: boolean) => {
    const w = new FlatWorld();
    const bot = new FakeBot(w, new FakeInventory({ stone: 4 }), { x: 0.5, y: F, z: 0.5 });
    const seen: (PlanOptions['walkways'] | 'none')[] = [];
    const floors: boolean[] = [];
    const spec: BuildSpec = { kind: 'file', label: 'f', places: [{ pos: { x: 2, y: F, z: 0 }, name: 'stone' }] };
    const deps: JobDeps = {
      world: w,
      position: () => bot.feet,
      plan: (sp: BuildSpec, o: PlanOptions) => {
        seen.push('walkways' in o ? o.walkways : 'none');
        return Promise.resolve(planBuild(w, sp, o));
      },
      runner: (plan, hooks) => (floors.push(hooks.onBuild?.({ x: 2, y: F, z: 0 }) ?? false), new BuildRunner(plan, { ...bot.deps(), ...hooks })),
      options: { scaffold: true, maxColumn: 6 },
      have: (it) => bot.inv.count(it),
      canFetch: () => true,
      walkways: () => on,
      waterReady: () => true,
    };
    expect(await new BuildJob(spec, { x: 0, y: F, z: 0 }, deps, { max: 4096 }).run()).toEqual({ state: 'done' });
    return { seen, floors };
  };
  it('off: no walkways option at all; on: with the bucket; the runner gets the build as its walkway floor', async () => {
    expect((await run(false)).seen.every((s) => s === 'none')).toBe(true);
    const on = await run(true);
    expect(on.seen.length).toBeGreaterThan(0);
    expect(on.seen.every((s) => s !== 'none' && s?.water === true)).toBe(true);
    expect(on.floors.every((f) => f)).toBe(true);
  });

  it('a job started on a walkway cell goes on from it with walkways on and the bucket; off, it comes down first (as before)', async () => {
    const calls = async (on: boolean, water = true): Promise<string[]> => {
      const w = new FlatWorld();
      const cells = strip(w, 8, 0, 4); // (placed already: the bot stands on the build's own strip, 8 up)
      const bot = new FakeBot(w, new FakeInventory({ white_wool: 1 }), { x: 0.5, y: F + 9, z: 2.5 });
      const spec: BuildSpec = { kind: 'file', label: 'f', places: [...cells.map((pos) => ({ pos, name: 'stone' })), { pos: { x: 1, y: F + 8, z: 2 }, name: 'white_wool' }] };
      const seen: string[] = [];
      const deps: JobDeps = {
        world: w,
        position: () => bot.feet,
        plan: () => {
          seen.push('plan');
          return Promise.reject(new Error('(the test ends here)'));
        },
        runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
        options: { scaffold: true, maxColumn: 6 },
        have: (it) => bot.inv.count(it),
        canFetch: () => true,
        walkways: () => on,
        waterReady: () => water,
        comeDown: () => {
          seen.push('down');
          return Promise.resolve({ way: 'none' });
        },
      };
      await new BuildJob(spec, { x: 0, y: F + 9, z: 2 }, deps, { max: 4096 }).run().catch(() => undefined);
      return seen;
    };
    expect((await calls(true)).slice(0, 1)).toEqual(['plan']);
    expect((await calls(false)).slice(0, 1)).toEqual(['down']);
    expect((await calls(true, false)).slice(0, 1)).toEqual(['down']); // (no bucket: no walkway)
  });
});

describe('Track B28 (decision 0169 addendum): the water bucket is the build\'s gear', () => {
  it('a build that exists keeps the water bucket and an empty one (the unload never stores them, a round never parks them)', () => {
    expect(BUILD_GEAR).toEqual(['water_bucket', 'bucket']);
    expect(kindsOf({ white_wool: 10, cobblestone: 4 }).loose).toEqual([]); // (the materials' own kinds, as before: a build refused after its plan keeps no gear)
    const k = withGear(kindsOf({ white_wool: 10, cobblestone: 4 }));
    expect(k.loose).toEqual(['water_bucket', 'bucket']);
    expect(withGear({ boxes: [], items: [], loose: [] }).loose).toEqual([]); // (no build: no gear)
    // the park: a carried water bucket is no park kind once it is carried-only (the build's looseOnly)
    const bill = { items: [], bring: [], unbox: [], get: [], crafts: [], smelts: [], fuel: [], furnace: false, cannot: [] } as unknown as Bill;
    const now = { slots: [{ name: 'water_bucket', count: 1 }, { name: 'dirt', count: 5 }], park: true, carryOnly: new Set(k.loose) } as unknown as FetchNow;
    expect(parkKinds(bill, now)).toEqual(['dirt']);
  });

  it('a round with none carried takes a full one from home, else an empty one to fill; nothing when home has neither (no stop)', () => {
    const of = (carried: Record<string, number>, home: Record<string, number>, wants = true) => [...bucketGear({ wants, carried: (i) => carried[i] ?? 0, home: (i) => home[i] ?? 0 })];
    expect(of({}, { water_bucket: 2 })).toEqual([['water_bucket', 1]]);
    expect(of({}, { bucket: 3 })).toEqual([['bucket', 1]]);
    expect(of({ bucket: 1 }, { bucket: 3 })).toEqual([]); // the carried empty one is filled (the runner)
    expect(of({ water_bucket: 1 }, { water_bucket: 2 })).toEqual([]);
    expect(of({}, {})).toEqual([]);
    expect(of({}, { water_bucket: 2 }, false)).toEqual([]);
  });

  it('a run with columns and only an empty bucket fills it at the world\'s water first; not with a water bucket carried', async () => {
    const go = async (inv: Record<string, number>) => {
      const w = new FlatWorld();
      const bot = new FakeBot(w, new FakeInventory({ white_wool: 2, netherrack: 64, ...inv }), { x: 0.5, y: F, z: 0.5 });
      const spec: BuildSpec = { kind: 'file', label: 'high', places: [{ pos: { x: 2, y: F + 8, z: 0 }, name: 'white_wool' }] };
      // (the cell has nothing to click: one support from the column top)
      const plan = planBuild(w, spec, { start: { x: 0, y: F, z: 0 }, scaffold: true, maxColumn: 16, safeEdge: 3 });
      expect(plan.steps.some((s) => s.op === 'pillar' && s.height > 3)).toBe(true);
      let fills = 0;
      const r = new BuildRunner(plan, {
        ...bot.deps(),
        fetchWater: () => {
          fills++;
          bot.inv.items.set('bucket', 0);
          bot.inv.items.set('water_bucket', 1);
          return Promise.resolve(true as const);
        },
      });
      await r.run();
      return fills;
    };
    expect(await go({ bucket: 1 })).toBe(1);
    expect(await go({ water_bucket: 1 })).toBe(0);
    expect(await go({})).toBe(0);
  });
});

describe('Track B28 (decision 0169 addendum 2): a water drop beside its own column', () => {
  /** The movement model: a column `h` high at x c (the top's feet at F + h), the landing at c + 1, a strip `wall` high at c + 2. */
  async function columnDrop(c: number, h: number, wall: number) {
    const solid = (x: number, y: number, z: number): boolean => y < F || (x === c && z === 0 && y < F + h) || (x === c + 2 && z === 0 && y < F + wall);
    let b: BodyState = { pos: { x: c + 0.5, y: F + h, z: 0.5 }, vel: { x: 0, y: 0, z: 0 }, onGround: true, collidedHorizontally: false, collidedVertically: true, jumpTicks: 0, sprinting: false, sneaking: false };
    let cmd: MoveCommand = { forward: 0, strafe: 0, yaw: 0, pitch: 0, jump: false, sneak: false, sprint: false };
    let gap = Infinity;
    const keys: number[] = [];
    const d: DropDeps = {
      position: () => b.pos,
      onGround: () => b.onGround,
      inWater: () => false,
      waitTicks: (n) => {
        for (let i = 0; i < n; i++) {
          b = stepBody(b, cmd, { solidAt: solid }).state;
          // the box's side against the column's face, while the body is beside the column
          if (b.pos.y < F + h - 0.01) gap = Math.min(gap, b.pos.x - 0.3 - (c + 1));
        }
        return Promise.resolve();
      },
      move: (m) => {
        if (m.forward !== undefined) keys.push(m.forward);
        cmd = { ...cmd, ...m };
      },
      bucketReady: () => Promise.resolve(true),
      want: () => undefined,
      clutching: () => false,
      health: () => 20,
    };
    const r = await waterDrop(d, { x: c + 1, y: F, z: 0 });
    return { r, gap, keys, end: b.pos };
  }

  it.each([
    [0, 15],
    [0, 40],
    [9600, 15],
    [9600, 40],
  ])('x %i, a drop of %i: the box never within FACE_GAP of the column, down in the landing cell (B27: it drifted onto the face)', async (c, h) => {
    const t = await columnDrop(c, h, 4);
    expect(t.r.ok).toBe(true);
    expect(t.end.y).toBe(F);
    expect(t.r.off).toBeLessThanOrEqual(0.2);
    expect(t.gap).toBeGreaterThanOrEqual(FACE_GAP - 0.03);
    expect(t.keys.every((k) => k === 1 || k === 0 || k === -1)).toBe(true);
  });

  it('airKey: forward when the rest point nears the face, back past the middle, none within the band', () => {
    expect(airKey(0.81, 0.115, 1)).toBe(-1); // stepping off fast: it would land a cell past
    expect(airKey(0.85, -0.01, 1)).toBe(1); // drifting back onto the face
    expect(airKey(1.0, 0, 1)).toBe(0);
    expect(airKey(1.2, 0, 1)).toBe(-1);
    expect(airKey(0.9, 0, 1)).toBe(1);
  });

  /**
   * The Realm trace: the prediction stands on the column's face 7 over the landing (the box 0.0002 inside its cells);
   * the server has the body falling (a correction at 5.5 over the landing, not standing). A scripted body: falls 1 a tick,
   * the false stand for `ghost` ticks, then the correction's place and on down.
   */
  async function realmTrace(ghost: number) {
    const land = { x: 1, y: F, z: 0 };
    let p = { x: 0.5, y: F + 15, z: 0.5 };
    let ground = true;
    let tick = 0;
    let fwd = 0;
    let stood = 0;
    let fix: { y: number; onGround: boolean; count: number } | undefined;
    const wants: [boolean, number | undefined][] = [];
    const keys: number[] = [];
    const lines: string[] = [];
    const d: DropDeps = {
      position: () => p,
      onGround: () => ground,
      inWater: () => false,
      waitTicks: () => {
        tick++;
        if (ground && p.y > F + 14 && fwd > 0 && tick > 3) {
          ground = false;
          p = { ...p, x: 1.4 };
        } else if (!ground) {
          p = { ...p, y: Math.max(F, p.y - 1) };
          if (p.y <= F + 7 && stood === 0) {
            ground = true; // the prediction: on the face
            stood = 1;
            fix = { y: F + 5.5, onGround: false, count: 72 };
          } else if (p.y === F) ground = true;
        } else if (stood > 0 && stood < 99) {
          if (++stood > ghost) {
            // the next correction: the server's place, falling
            p = { ...p, y: F + 5.5 };
            ground = false;
            stood = 99;
            fix = { y: F + 5.5, onGround: false, count: 73 };
          }
        }
        return Promise.resolve();
      },
      move: (m) => {
        if (m.forward !== undefined) {
          fwd = m.forward;
          keys.push(m.forward);
        }
      },
      bucketReady: () => Promise.resolve(true),
      want: (on, from) => void wants.push([on, from]),
      fix: () => fix,
      clutching: () => false,
      health: () => 20,
      log: { ...silentLogger, info: (m: string) => void lines.push(m) },
    };
    const r = await waterDrop(d, land);
    return { r, p, wants, keys, lines };
  }

  it('the prediction stands 7 over the landing: the drop goes on to the landing, the clutch wanted all the way (before: ended there, `landed elsewhere`)', async () => {
    const t = await realmTrace(6);
    expect(t.r.ok).toBe(true);
    expect(t.p.y).toBe(F);
    expect(t.wants).toEqual([
      [true, F + 15],
      [false, undefined],
    ]);
    expect(t.lines.some((l) => /standing at .* 7\.0 over the landing, the server's last falling at/.test(l))).toBe(true);
    expect(t.keys.every((k) => k === 1 || k === 0 || k === -1)).toBe(true);
  });

  it('a stand over the landing the server never denies: landed elsewhere after HIGH_GROUND_TICKS, as before', async () => {
    const t = await realmTrace(1000);
    expect(t.r.ok).toBe(false);
    expect(t.r.why).toBe('landed elsewhere');
    expect(t.p.y).toBeGreaterThan(F + LAND_NEAR);
  });
});

const KINDS = ['white_wool', 'stone', 'oak_planks', 'light_blue_terracotta'];

/** The e2e build-mapart-tall art: 128 strips of `rows`, every even strip descending, every odd one climbing (file heights). */
export function tallStrips(rows: number, seed: number, width = 128): Structure {
  const r = rng(seed);
  const blocks: Structure['blocks'] = [];
  let maxY = 0;
  for (let x = 0; x < width; x++) {
    const ys = [0];
    for (let z = 1; z < rows; z++) ys.push(ys[z - 1]! + (x % 2 === 0 ? -1 : 1));
    const lo = Math.min(...ys);
    for (let z = 0; z < rows; z++) {
      const y = ys[z]! - lo;
      maxY = Math.max(maxY, y);
      blocks.push({ pos: { x, y, z }, name: KINDS[Math.floor(r() * KINDS.length)]! });
    }
  }
  return { name: 'tall', size: { x: width, y: maxY + 1, z: rows }, blocks };
}

describe('Track B28: the offline measure of the tall e2e art, walkways off and on', () => {
  it('the tall e2e art (128 x 15)', () => {
    const spec = valleySpec(tallStrips(15, 7));
    const off = measureJob(spec, { x: 0, y: F, z: -72 }, { keep: { water: true } });
    const on = measureJob(spec, { x: 0, y: F, z: -72 }, { keep: { water: true }, walkways: { water: true } });
    print(measureLine('tall e2e art, walkways off', off));
    print(measureLine('tall e2e art, walkways on', on));
    expect(on.placed).toBe(off.placed);
  }, 600_000);
});
