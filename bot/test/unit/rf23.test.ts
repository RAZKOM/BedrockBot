// Track RF23: the faults of Realm check 23, each as a rule for any world:
//   - F1: one home area for every home chore: the home point's reach and the known home containers' and the anvil by
//     home's (skills/home/reach.ts homeArea, tasks/home-area.ts). RC23: the unload ended by a chest 16.6 off home and the
//     repair chore (16 across of the home point) stood idle there 4 minutes with a worn spare due, saying nothing.
//   - F2: a refused `!repair` starts no process (RC23: it cut the home chest scan and left `job repair failed` as an away
//     note for a plain refusal).
//   - F3: the in-wall line as soon as the eyes are free, naming the block they were in last (RC23: `out of dirt` when sand
//     fell in and was dug last, about 2 s after the hurt stopped); the mend chore's `not now` and `!mend status` say a
//     portal passed over as refused.
// The imports are the base source's names (namespace imports where a name is new), so each case runs, and fails, on the
// base source on its own.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseRepairArgs } from '../../src/chat/commands-repair.ts';
import { RuntimeSettings } from '../../src/config/settings.ts';
import { silentLogger } from '../../src/log.ts';
import { bucketCounts, BUCKET, MILK, type MilkStockInput } from '../../src/skills/food/milk.ts';
import { rocketCounts, type RocketStockInput, type Stock } from '../../src/skills/fly/rockets.ts';
import { HomeLogistics, type HomeDeps } from '../../src/skills/home/logistics.ts';
import { unreadRecord } from '../../src/skills/home/memory.ts';
import * as reach from '../../src/skills/home/reach.ts';
import { NavGrid } from '../../src/skills/nav/index.ts';
import { elytraPieces, wearOf, type ElytraPiece, type ElytraState } from '../../src/skills/supply/elytra.ts';
import type { MendPiece } from '../../src/skills/survival/mend.ts';
import { StandingGoals } from '../../src/tasks/goals.ts';
import * as nether from '../../src/tasks/nether-trip.ts';
import { ElytraController, type ElytraDeps } from '../../src/tasks/process/elytra.ts';
import { InWallProcess, type InWallDeps } from '../../src/tasks/process/inwall.ts';
import { ProcessManager } from '../../src/tasks/process/manager.ts';
import { MendChore, planMendSource, type MendChoreDeps, type MendJob, type MendSourceState } from '../../src/tasks/process/mend.ts';
import { MilkController, type MilkDeps } from '../../src/tasks/process/milk.ts';
import { RepairController, repairLines, type RepairDeps } from '../../src/tasks/process/repair.ts';
import { RocketsController, type RocketDeps } from '../../src/tasks/process/rockets.ts';
import { HomeChore, type HomeRunner } from '../../src/tasks/process/unload.ts';
import { ChestMemory } from '../../src/world/cache/chests.ts';
import { loadedView } from '../../src/world/seen.ts';
import type { ItemStack, Vec3 } from '../../src/world/types.ts';
import { flatGen, type GenWorld } from './skills/genworld.ts';
import { mob } from './skills/pve-fakes.ts';

const src = (p: string): string => readFileSync(new URL(`../../src/${p}`, import.meta.url), 'utf8');

// ---- the Realm's home (RC23) ------------------------------------------------------------------------------------------

const HOME: Vec3 = { x: 343, y: 57, z: -53 };
/** The chest the unload ended at, and the anvil by home. */
const CHEST: Vec3 = { x: 325, y: 57, z: -57 };
const ANVIL: Vec3 = { x: 320, y: 64, z: -57 };
/** Where the unload left the bot: 16.6 off home (RC23: idle there 4 minutes). */
const IDLE: Vec3 = { x: 326.54, y: 57, z: -55.51 };
/** Out of the home area: 43 off. */
const FAR: Vec3 = { x: 300.5, y: 64, z: -55.6 };
const AWAY = 'not here: 43 blocks from home, out of the home area';
/** The area as the home logistics give it on the Realm (the chest and the anvil known). */
const realmArea = (at: Vec3) => reach.homeArea(HOME, at, 16, [CHEST, ANVIL]);

const item = (name: string, o: Partial<ItemStack> = {}): ItemStack => ({ name, networkId: 1, count: 1, metadata: 0, ...o });
const ely = (left: number, o: Partial<ItemStack> = {}): ItemStack => item('elytra', { damage: 432 - left, ...o });
/** The owner's elytra: Mending and Unbreaking III. */
const real = (left: number): ItemStack => ely(left, { enchants: [{ id: 26, lvl: 1 }, { id: 17, lvl: 3 }] });
const no = (): never => {
  throw new Error('not in this test');
};

/** Each chore's look as its chore takes it (its own check interval passed between looks). */
interface Rig {
  look(): boolean;
  why(): string;
  status(): string;
  logs: string[];
}

/** The repair chore on the Realm's home: the real elytra worn (Mending, autoMend on), the spare 58/432 at home, 260 membranes, `repairSpares` on. */
function repairRig(at: Vec3, o: { wired?: boolean } = {}) {
  const pos = { ...at };
  const logs: string[] = [];
  let now = 1_000_000;
  const settings: Record<string, unknown> = { toolWearLimit: 10, mendAt: 10, autoRepair: false, repairSpares: true, autoMend: true, mendOnTheWay: false, autoFly: true, flyMin: 100, homeChestRadius: 16 };
  const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
  const armour: (ItemStack | null)[] = [null, real(432), null, null];
  const window = (id: number) => (id === 120 ? { slots: armour } : undefined);
  const spare = ely(58);
  const inReach = (): boolean => realmArea(pos).inside;
  const processes = new ProcessManager();
  const added: string[] = [];
  const add = processes.add.bind(processes);
  processes.add = (p) => {
    added.push(p.name);
    return add(p);
  };
  const d = {
    processes,
    settings: { get: ((k: string) => settings[k]) as never },
    inventory: { slots, window },
    elytra: (): ElytraState => elytraPieces({ slots, window }, [], { count: 1, inReach: inReach(), known: [wearOf(spare)] }),
    level: () => 121,
    position: () => ({ ...pos }),
    home: () => HOME,
    ...(o.wired === false ? {} : { homeArea: () => realmArea(pos) }),
    anvils: (origin: Vec3, r: number) => [ANVIL].filter((a) => Math.hypot(a.x + 0.5 - origin.x, a.y + 0.5 - origin.y, a.z + 0.5 - origin.z) <= r),
    available: (names: readonly string[]) => ({ loose: 0, boxes: 0, home: names.includes('phantom_membrane') ? 260 : 0, homeInReach: inReach() }),
    homeInReach: inReach,
    loaded: () => true,
    fetch: no,
    walkTo: no,
    inReach: () => false,
    anvil: { takeOff: no, use: no },
    wear: no,
    isDay: () => true,
    threat: () => undefined,
    cancel: () => undefined,
    idle: () => true,
    log: { ...silentLogger, info: (m: string) => logs.push(m) },
    now: () => now,
  } as unknown as RepairDeps;
  const c = new RepairController(d);
  const rig: Rig = {
    look: () => {
      now += 1000;
      return c.chore.wants();
    },
    why: () => c.chore.lastWhy,
    status: () => c.statusLine(),
    logs,
  };
  return { c, d, rig, added, armour, settings };
}

const piece = (source: ElytraPiece['source'], left: number, slot?: number, o: Partial<ElytraPiece> = {}): ElytraPiece => ({ source, left, mending: false, ...(slot !== undefined ? { slot } : {}), ...o });

/** The elytra swap chore: the elytra on the back at 120 and a 432 spare in a carried box (a swap due). */
function elytraRig(at: Vec3): Rig {
  let now = 5000;
  const logs: string[] = [];
  const values: Record<string, unknown> = { toolWearLimit: 10, elytraSpare: true, autoElytra: true, autoFly: true, flyMin: 200, homeChestRadius: 16 };
  const d: ElytraDeps = {
    processes: new ProcessManager(),
    settings: { get: ((k: string) => values[k]) as never },
    source: { state: () => ({ current: piece('back', 120), spares: [piece('box', 432, 20, { inBox: 0 })], home: 0, homeInReach: false }), wear: no, swap: no, fromBox: no, fromHome: no },
    position: () => at,
    home: () => HOME,
    ...{ homeArea: () => realmArea(at) },
    isDay: () => true,
    threat: () => undefined,
    cancel: () => undefined,
    waitTicks: () => Promise.resolve(),
    now: () => now,
    log: { ...silentLogger, info: (m: string) => logs.push(m) },
  };
  const c = new ElytraController(d);
  return {
    look: () => {
      now += 1000;
      return c.chore.wants();
    },
    why: () => c.chore.lastWhy,
    status: () => c.statusLine(),
    logs,
  };
}

/** The rockets chore: 4 rockets carried of 64, paper and gunpowder at home. */
function rocketsRig(at: Vec3, carried = 4) {
  let now = 5000;
  const logs: string[] = [];
  const none: Stock = { loose: 0, boxed: 0, home: 0 };
  const values: Record<string, unknown> = { fireworksKeep: 64, autoRockets: true, autoFly: true, fireworksMin: 16, flyMin: 200, homeChestRadius: 16 };
  const input = (keep: number): RocketStockInput => ({ keep, rockets: rocketCounts(carried, 0, 0), homeRockets: 0, paper: { ...none, home: 30 }, gunpowder: { ...none, home: 30 }, cane: none, atHome: true, table: false, recipe: true });
  const processes = new ProcessManager();
  const d: RocketDeps = {
    processes,
    settings: { get: ((k: string) => values[k]) as never },
    source: { input, counts: () => rocketCounts(carried, 0, 0), fromBoxes: no, fromHome: no, craft: no, stow: no },
    position: () => at,
    home: () => HOME,
    ...{ homeArea: () => realmArea(at) },
    isDay: () => true,
    threat: () => undefined,
    canFly: () => true,
    estimate: (dist) => Math.ceil(dist / 300),
    cancel: () => undefined,
    now: () => now,
    log: { ...silentLogger, info: (m: string) => logs.push(m) },
  };
  const c = new RocketsController(d);
  const rig: Rig = {
    look: () => {
      now += 1000;
      return c.chore.wants();
    },
    why: () => c.chore.lastWhy,
    status: () => c.statusLine(),
    logs,
  };
  return { rig, processes };
}

/** The milk chore: 1 milk bucket of 2, a cow near home. */
function milkRig(at: Vec3): Rig {
  let now = 5000;
  const logs: string[] = [];
  const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
  slots[0] = item(MILK);
  slots[30] = item(BUCKET);
  const base: MilkStockInput = { keep: 2, milk: 0, empty: 0, boxedMilk: 0, boxedEmpty: 0, homeMilk: 0, homeEmpty: 0, atHome: false, iron: 0, craft: true, table: false };
  const settings = new RuntimeSettings();
  settings.set('autoMilk', true);
  const cow = mob(1n, 'minecraft:cow', { x: HOME.x + 5.5, y: HOME.y, z: HOME.z + 0.5 });
  const d: MilkDeps = {
    processes: new ProcessManager(),
    settings,
    milker: { targets: () => [cow], milk: no },
    source: { input: (keep) => ({ ...base, keep, ...bucketCounts(slots) }), fromBoxes: no, fromHome: no, craft: no },
    position: () => at,
    view: loadedView(() => at),
    home: () => HOME,
    ...{ homeArea: () => realmArea(at) },
    inventory: { slots },
    isDay: () => true,
    threat: () => undefined,
    cancel: () => undefined,
    now: () => now,
    log: { ...silentLogger, info: (m: string) => logs.push(m) },
  };
  const c = new MilkController(d);
  return {
    look: () => {
      now += 1000;
      return c.chore.wants();
    },
    why: () => c.chore.lastWhy,
    status: () => c.statusLine(),
    logs,
  };
}

/** The mend chore: a netherite chestplate at 210/592 with Mending (under its share), a source at hand. */
function mendRig(at: Vec3): Rig {
  let now = 10_000;
  const logs: string[] = [];
  const job = { phase: 'starting', aborted: undefined, chore: {}, noSource: () => undefined, planLine: () => undefined, backIn: () => undefined, run: () => new Promise(() => undefined) };
  const low: MendPiece = { name: 'netherite_chestplate', where: 'worn', slot: 1, left: 210, max: 592, mending: true, aside: false, wornOut: false };
  const d = {
    processes: { userProcesses: () => [] },
    settings: { get: () => true },
    isDay: () => true,
    home: () => HOME,
    homeArea: () => realmArea(at),
    position: () => at,
    threat: () => undefined,
    pieces: () => [low],
    busy: () => false,
    job: () => job as unknown as MendJob,
    cancel: () => undefined,
    now: () => now,
    log: { info: (m: string) => logs.push(m), warn: (m: string) => logs.push(m) },
  } as MendChoreDeps;
  const c = new MendChore(d);
  return {
    look: () => {
      now += 1000;
      return c.wants();
    },
    why: () => c.lastWhy,
    status: () => c.line(),
    logs,
  };
}

// ---- F1 -------------------------------------------------------------------------------------------------------------

describe('F1: one home area for every home chore (RC23: the repair chore idle 16.6 off home for 4 minutes, saying nothing)', () => {
  it('the rule: the home point\'s reach, and the known chests\' and the anvil\'s; out of it, the chore\'s words', () => {
    expect(typeof reach.homeArea).toBe('function');
    // where the unload left the bot: in (before: 16.6 > 16, out for the repair, elytra, rockets and milk chores)
    expect(reach.homeArea(HOME, IDLE, 16)).toMatchObject({ inside: true });
    // 43 off: out, said in the chore's words; the chest and the anvil are too far to count
    expect(realmArea(FAR)).toMatchObject({ inside: false, away: '43 blocks from home, out of the home area', why: 'I am 43 blocks from home (they count within 24)' });
    // past the home point's reach by the anvil by home (26 off): in, by the anvil's reach alone
    const byAnvil = { x: 317.5, y: 64, z: -57.5 };
    expect(reach.homeArea(HOME, byAnvil, 16).inside).toBe(false);
    expect(reach.homeArea(HOME, byAnvil, 16, [ANVIL]).inside).toBe(true);
    // a small chest radius: the home point reaches 12, the chest by which the bot stands still counts
    expect(reach.homeArea(HOME, IDLE, 4).inside).toBe(false);
    expect(reach.homeArea(HOME, IDLE, 4, [CHEST]).inside).toBe(true);
    // under home past 16: out, said as depth
    expect(reach.homeArea(HOME, { x: 343.5, y: 30, z: -52.5 }, 16)).toMatchObject({ inside: false, away: '27 blocks below home, out of the home area' });
    expect(reach.homeArea(undefined, IDLE, 16)).toMatchObject({ inside: false, why: 'no home set' });
  });

  it('the home logistics read it with the known containers and the anvil by home; `inReach` is the same rule', () => {
    const memory = new ChestMemory();
    // a chest 11 above home (a storey up) and the bot on the floor over it, 20 above home: past the home point's 16 up
    memory.set(unreadRecord({ x: 335, y: 68, z: -53 }, 'chest'));
    let pos: Vec3 = { x: 335.5, y: 77, z: -52.5 };
    const spot: { anvil?: Vec3 } = {};
    const settings = new RuntimeSettings();
    const d = {
      skills: {} as HomeDeps['skills'],
      inventory: { slots: [] },
      world: { find: () => [], blockAt: () => undefined },
      position: () => pos,
      home: () => HOME,
      memory: () => memory,
      settings,
      anvil: () => spot.anvil,
    } as unknown as HomeDeps;
    const l = new HomeLogistics(d);
    expect(l.area()).toMatchObject({ inside: true });
    expect(l.inReach()).toEqual({ inReach: true });
    // by the anvil 26 off: in once the anvil by home is known
    pos = { x: 317.5, y: 64, z: -57.5 };
    expect(l.area().inside).toBe(false);
    expect(l.inReach().inReach).toBe(false);
    spot.anvil = ANVIL;
    expect(l.area().inside).toBe(true);
    expect(l.inReach()).toEqual({ inReach: true });
    pos = FAR;
    expect(l.area()).toMatchObject({ inside: false, away: '43 blocks from home, out of the home area' });
    // wired so: the anvil by home (looked up at most every 10 s), the home chore's jobs and every chore on the area
    const home = src('chat/commands-home.ts');
    expect(home).toMatch(/anvil: homeAnvilNow,/);
    expect(home).toMatch(/atHome: \(\) => logistics\.area\(\)\.inside,/);
    expect(home).not.toMatch(/chestsInReach/);
    for (const f of ['chat/commands-repair.ts', 'chat/commands-elytra.ts', 'chat/commands-rockets.ts', 'chat/commands-milk.ts', 'chat/commands-mend.ts']) expect(src(f), f).toMatch(/homeArea: (homeAreaOf\(task\)|area),/);
  });

  it('RC23: the repair chore starts the spare pass where the unload left the bot; 43 off with the spare due it says `not here` once (before: silent, 16 across)', () => {
    const r = repairRig(IDLE);
    expect(r.rig.look()).toBe(true);
    expect(r.rig.logs.at(-1)).toMatch(/^repair chore: a worn spare elytra \(58\/432, in the chests at home\): renewing it with 4 phantom membranes/);
    // not wired: the home point's reach from homeChestRadius (16 + 8) counts it too
    expect(repairRig(IDLE, { wired: false }).rig.look()).toBe(true);
    // out of the area: not started, why said in the status and once in the log
    const far = repairRig(FAR);
    expect(far.rig.look()).toBe(false);
    expect(far.rig.look()).toBe(false);
    // (Track SB2, RC24 F3: the spare's `not here` is said under repairSpares, not autoRepair)
    expect(far.rig.why()).toBe('');
    expect(far.c.chore.spareWhy).toBe(AWAY);
    expect(far.rig.logs).toEqual([`repair chore: spares: ${AWAY}`]);
    expect(far.rig.status()).toContain(`repairSpares on (${AWAY})`);
    // nothing due (spares off, the worn elytra kept up by autoMend): nothing said
    const idle = repairRig(FAR);
    idle.settings.repairSpares = false;
    idle.settings.autoRepair = true;
    expect(idle.rig.look()).toBe(false);
    expect(idle.rig.why()).toBe('');
  });

  const CHORES: { name: string; rig: (at: Vec3) => Rig; line: string }[] = [
    { name: 'the elytra swap chore', rig: elytraRig, line: 'elytra chore' },
    { name: 'the rockets chore', rig: (at) => rocketsRig(at).rig, line: 'rockets chore' },
    { name: 'the milk chore', rig: milkRig, line: 'milk chore' },
    { name: 'the mend chore', rig: mendRig, line: 'mend chore' },
  ];
  for (const ch of CHORES) {
    it(`${ch.name}: starts where the unload left the bot, 16.6 off; 43 off with its work due: \`not here\` in its status and once in the log (before: silent, or its own area)`, () => {
      expect(ch.rig(IDLE).look()).toBe(true);
      const far = ch.rig(FAR);
      expect(far.look()).toBe(false);
      expect(far.look()).toBe(false);
      expect(far.why()).toBe(AWAY);
      expect(far.status()).toContain(AWAY);
      expect(far.logs.filter((l) => l.includes('not here'))).toEqual([`${ch.line}: ${AWAY}`]);
    });
  }

  it('a chore with nothing due out of the area says nothing; `!goals` shows a chore\'s `not here`', () => {
    const full = rocketsRig(FAR, 64);
    expect(full.rig.look()).toBe(false);
    expect(full.rig.why()).toBe('');
    const short = rocketsRig(FAR);
    expect(short.rig.look()).toBe(false);
    const goals = new StandingGoals({ task: {}, settings: (k) => k === 'autoRockets', processes: short.processes });
    expect(goals.parts().find((p) => p.startsWith('rockets '))).toContain(AWAY);
  });

  it('the home chore: every job starts in the home area; out of it with an unload due its status says why (before: 8 of home, silent)', () => {
    let t = 0;
    const runner: HomeRunner = { unload: () => new Promise(() => undefined), scan: () => new Promise(() => undefined), cancel: () => undefined };
    const mk = (stacks: number) =>
      new HomeChore({
        runner,
        atHome: () => false,
        away: () => '43 blocks from home, out of the home area',
        homeSeen: () => ({ seen: true }),
        idle: () => true,
        autoUnload: () => true,
        load: () => ({ stacks, fullBoxes: 0 }),
        known: () => 3,
        now: () => t,
      });
    const c = mk(20);
    c.sessionScan = false;
    t += 2000;
    expect(c.wants()).toBe(false);
    expect(c.status().line).toBe(`home chore: idle (${AWAY})`);
    const none = mk(0);
    none.sessionScan = false;
    expect(none.wants()).toBe(false);
    expect(none.status().line).toBe('home chore: idle');
  });
});

// ---- F2 -------------------------------------------------------------------------------------------------------------

describe('F2: a refused `!repair` starts no process (RC23: a `repair` process cut the chest scan, `job repair failed`)', () => {
  it('the full Mending elytra: refused with its words, no process added', async () => {
    const ask = parseRepairArgs(['elytra']);
    if (ask === 'status' || 'error' in ask) throw new Error('parse');
    const r = repairRig({ x: HOME.x + 0.5, y: HOME.y, z: HOME.z + 0.5 });
    r.added.length = 0;
    expect(repairLines(await r.c.fromAnywhere(ask))).toEqual(['repair: the elytra has Mending and 432/432 uses: it needs nothing (autoMend keeps it up)']);
    expect(r.added).toEqual([]);
    // short of full: mended rather than renewed, also before any process
    r.armour[1] = real(300);
    expect(repairLines(await r.c.fromAnywhere(ask))[0]).toMatch(/^repair: the elytra has Mending and 300\/432 uses: mend it rather than renew it/);
    expect(r.added).toEqual([]);
    // the command asks the refusal before anything starts
    const s = src('chat/commands-repair.ts');
    expect(s.indexOf('const no = controller.refusal(ask);')).toBeGreaterThan(0);
    expect(s.indexOf('const no = controller.refusal(ask);')).toBeLessThan(s.indexOf('void controller.fromAnywhere('));
  });
});

// ---- F3 -------------------------------------------------------------------------------------------------------------

/** The escape over `w` (a fake loop, a dig that leaves air); `onDig` runs after a dig, `later` events at their tick. */
function escapeOn(w: GenWorld, onDig?: (p: Vec3, at: (ticks: number, fn: () => void) => void) => void) {
  const grid = new NavGrid(w);
  const pos: Vec3 = { x: 0.5, y: -60, z: 0.5 };
  let tick = 0;
  let hurt: ((server: string | undefined) => void) | undefined;
  const events: { at: number; fn: () => void }[] = [];
  const dug: string[] = [];
  const logs: { line: string; dug: number }[] = [];
  const set = (p: Vec3, name: string): void => {
    w.set(p.x, p.y, p.z, name);
    grid.invalidate(p.x, p.y, p.z);
  };
  const loop: InWallDeps['loop'] = {
    state: { pos, ready: true },
    setCommand: () => undefined,
    release: () => undefined,
    waitTicks: async (n) => {
      for (let i = 0; i < n; i++) {
        tick++;
        for (const e of events.filter((x) => x.at === tick)) e.fn();
      }
      await Promise.resolve();
    },
  };
  const p = new InWallProcess({
    loop,
    grid,
    dig: (q) => {
      dug.push(`${grid.cls(q.x, q.y, q.z)?.name ?? 'air'} ${q.x} ${q.y} ${q.z}`);
      set(q, 'air');
      onDig?.(q, (ticks, fn) => events.push({ at: tick + ticks, fn }));
      return Promise.resolve({ ok: true, item: null });
    },
    onHurt: (fn) => {
      hurt = fn;
      return () => undefined;
    },
    health: () => 19.3,
    cancel: () => undefined,
    now: () => tick * 50,
    log: { debug: () => undefined, info: () => undefined, warn: (m: string) => logs.push({ line: m, dug: dug.length }), error: () => undefined },
  });
  return { p, dug, logs, set, hurt: () => hurt?.('suffocation') };
}

async function spin(m: ProcessManager, done: () => boolean): Promise<void> {
  for (let i = 0; i < 600 && !done(); i++) {
    m.tick();
    await Promise.resolve();
    await new Promise((r) => setImmediate(r));
  }
}

describe('F3: the words of the in-wall line and of the mend chore', () => {
  it('a dirt hill: the line as soon as the eyes are free, before the feet are dug (before: after both, about 2 s on the Realm)', async () => {
    const w = flatGen();
    w.fill({ x: -3, y: -60, z: -3 }, { x: 3, y: -58, z: 3 }, 'dirt');
    const e = escapeOn(w);
    const m = new ProcessManager();
    m.add(e.p);
    e.hurt();
    await spin(m, () => e.p.last !== undefined);
    expect(e.dug).toEqual(['dirt 0 -59 0', 'dirt 0 -60 0']);
    expect(e.logs).toHaveLength(1);
    expect(e.logs[0]!.dug).toBe(1); // (said with the eyes' block dug, the feet's not yet)
    expect(e.logs[0]!.line).toMatch(/^in a wall: out of dirt at 0 -59 0 in [\d.]+ s \(dug the dirt at 0 -59 0 with the hand; health 19\.3\)$/);
    expect(e.p.last?.end).toBe('out');
  });

  it('RC23: sand over a dirt hill falls into the eyes\' cell: the line names the sand dug last, once the eyes stay free (before: `out of dirt`)', async () => {
    const w = flatGen();
    w.fill({ x: -3, y: -60, z: -3 }, { x: 3, y: -59, z: 3 }, 'dirt');
    w.fill({ x: -3, y: -58, z: -3 }, { x: 3, y: -58, z: 3 }, 'sand');
    // the sand over the eyes' cell falls into it 4 ticks after the dirt there is dug (the feet's dirt still under it)
    const e = escapeOn(w, (q, at) => {
      if (q.y === -59 && w.blockAt(0, -58, 0)?.name === 'sand') {
        e.set({ x: 0, y: -58, z: 0 }, 'air');
        at(4, () => e.set({ x: 0, y: -59, z: 0 }, 'sand'));
      }
    });
    const m = new ProcessManager();
    m.add(e.p);
    e.hurt();
    await spin(m, () => e.p.last !== undefined);
    expect(e.dug).toEqual(['dirt 0 -59 0', 'sand 0 -59 0', 'dirt 0 -60 0']);
    expect(e.logs).toHaveLength(1);
    expect(e.logs[0]!.line).toMatch(/^in a wall: out of sand at 0 -59 0 in [\d.]+ s \(dug the dirt at 0 -59 0 with the hand, dug the sand at 0 -59 0 with the hand; health 19\.3\)$/);
    expect(e.p.last?.end).toBe('out');
  });

  it('the mend chore\'s `not now` and `!mend status` say the portal passed over as refused, in a few words (before: only what paid the most)', () => {
    expect(typeof nether.sourceRefusalShort).toBe('function');
    const ok = { gold: true, pickaxe: true, health: 20, food: 20 };
    // RC22's end `no more quartz within 24 blocks of the portal` 6 minutes ago: refused 24 minutes more
    const mined = { ...ok, last: { agoMs: 6 * 60_000, mended: false, quartz: 12, minedOut: true } };
    expect(nether.sourceRefusalShort(mined)).toBe('mined out, offered again in 24 min');
    expect(nether.sourceRefusalShort({ ...ok, last: { agoMs: 3 * 60_000, mended: false, quartz: 15, minedOut: false, unreached: true } })).toBe('no quartz in reach last trip, offered again in 7 min');
    expect(nether.sourceRefusalShort({ ...ok, gold: false })).toBe('no golden armour piece');
    expect(nether.sourceRefusalShort(ok)).toBeUndefined();
    // the chore's planner with the night's fights the best and the portal refused (RC23 after the mined-out trip)
    const s: MendSourceState = { points: 40, furnaces: [], carried: new Map(), rawFood: 0, fuelItems: 0, home: new Map(), tried: new Set(), nightInS: 180, nether: { portal: { x: 329, y: 63, z: 63 }, walk: 60, refused: nether.sourceRefusal(mined), ...{ refusedShort: nether.sourceRefusalShort(mined) } } };
    const r = planMendSource(s, { trips: true, critical: false });
    expect(r).toMatchObject({ kind: 'none' });
    expect((r as { why: string }).why).toMatch(/^the night's fights at home \(night in 3 min\) pay the most now \([\d.]+ points a minute\); the portal: mined out, offered again in 24 min$/);
    // wired: the source gives its short words with the refusal
    expect(src('chat/commands-nether-trip.ts')).toMatch(/\.\.\.\(refusedShort \? \{ refusedShort \} : \{\}\)/);
  });
});
