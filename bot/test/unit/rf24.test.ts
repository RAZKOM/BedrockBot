// Track RF24: the low faults of Realm checks 24 and 25, each as a rule for any world:
//   - F1 (RC25 F4): the health held at 19.2 for 13 minutes with food 20 and natural regeneration on. The reading is not
//     stale (on BDS the bot's reading was the server's to three places at every second): the server heals whole points
//     and only while a whole point fits under 20, so after an armoured hit it stops up to a point short of 20. A wait for
//     a full bar never ended (the archers' shell, the flee's recovery mark at fleeHealth 14 or more); such marks are now
//     met at 19 (eat.ts regenMark).
//   - F2 (RC24 F4, RC25 F1): the repair chore's `not now: <a hostile>` only with work due, under the setting whose work
//     it is (RC25: `autoRepair on (not now: a drowned 6 blocks off, its way to me not known yet)` at home, all renewed).
//   - F3 (RC25 F2): by night the repair chore says `not now: night` where work is due (before: `wants` returned on
//     `!isDay()` before any reason, so a worn spare due at night said nothing).
//   - F4 (RC25 F3): a repair pass started with a drowned penned 5 blocks off was cut a tick later and started again
//     0.11 s after (the first withdraw `interrupted` after 1 tick). Not the `/give`: the guard's prune dropped the
//     drowned's path verdict as it went stale (5 s), so while its next probe ran the home chores' rule had no verdict for
//     it, and an unprobed walker within PENDING_NEAR cuts a pass. The last verdict is now kept for the rule (KEEP_MS).
// The imports are the base source's names (namespace imports where a name is new), so each case runs, and fails, on the
// base source on its own.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { silentLogger } from '../../src/log.ts';
import { MobTracker } from '../../src/skills/combat/hostiles.ts';
import * as pathReach from '../../src/skills/combat/pathReach.ts';
import * as eat from '../../src/skills/survival/eat.ts';
import type { PathResult } from '../../src/skills/nav/astar.ts';
import { elytraPieces, wearOf, type ElytraState } from '../../src/skills/supply/elytra.ts';
import { choreThreat, type HoldThreatDeps } from '../../src/tasks/mend-threat.ts';
import { ProcessManager } from '../../src/tasks/process/manager.ts';
import { REPAIR_THREAT, RepairController, type RepairDeps } from '../../src/tasks/process/repair.ts';
import type { EntityInfo, ItemStack, Vec3 } from '../../src/world/types.ts';
import { HOLD_HEALTH } from '../../src/tasks/work-archers.ts';
import { FakeSource, mob } from './skills/pve-fakes.ts';

const src = (p: string): string => readFileSync(new URL(`../../src/${p}`, import.meta.url), 'utf8');

// ---- the Realm's home (RC25) ------------------------------------------------------------------------------------------

const HOME: Vec3 = { x: 343, y: 57, z: -53 };
const ANVIL: Vec3 = { x: 320, y: 64, z: -57 };
/** Where the bot stands at home (RC25 `!pos`). */
const AT: Vec3 = { x: 343.57, y: 57.75, z: -52.56 };
/** A drowned penned in the water under the home floor, 5 blocks off (no way to the bot). */
const DROWNED = 81912n;
const DROWNED_AT: Vec3 = { x: 343.5, y: 53, z: -50.5 };
const DROWNED_WHY = 'a drowned 5 blocks off, its way to me not known yet';

const item = (name: string, o: Partial<ItemStack> = {}): ItemStack => ({ name, networkId: 1, count: 1, metadata: 0, ...o });
const ely = (left: number, o: Partial<ItemStack> = {}): ItemStack => item('elytra', { damage: 432 - left, ...o });
/** The owner's elytra: Mending and Unbreaking III. */
const real = (left: number): ItemStack => ely(left, { enchants: [{ id: 26, lvl: 1 }, { id: 17, lvl: 3 }] });
const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

type Threat = ReturnType<RepairDeps['threat']>;

/**
 * The repair chore at home: the real elytra on the back (Mending, `left`), `spare`: a worn plain spare (62/432) carried
 * in slot 6 (RC25's `/give`), or none; 248 membranes at home, the anvil by home, `repairSpares` and `autoRepair` on,
 * autoMend on (it keeps the real elytra up) unless `hand` (autoMend off: the worn real elytra is the chore's work).
 */
function rig(o: { spare?: boolean; left?: number; hand?: boolean; threat?: () => Threat; day?: () => boolean; processes?: ProcessManager } = {}) {
  let now = 1_000_000;
  const logs: string[] = [];
  const settings: Record<string, unknown> = { toolWearLimit: 10, mendAt: 10, autoRepair: true, repairSpares: true, autoMend: !o.hand, mendOnTheWay: false, autoFly: true, flyMin: 100, homeChestRadius: 16 };
  const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
  if (o.spare) slots[6] = ely(62);
  const armour: (ItemStack | null)[] = [null, real(o.left ?? 432), null, null];
  const window = (id: number) => (id === 120 ? { slots: armour } : undefined);
  let cancels = 0;
  const d = {
    processes: o.processes ?? new ProcessManager(),
    settings: { get: ((k: string) => settings[k]) as never },
    inventory: { slots, window },
    elytra: (): ElytraState => elytraPieces({ slots, window }, [], { count: 1, inReach: true, known: [wearOf(ely(432))] }),
    level: () => 105,
    position: () => ({ ...AT }),
    home: () => HOME,
    homeArea: () => ({ inside: true }),
    anvils: (origin: Vec3, r: number) => [ANVIL].filter((a) => Math.hypot(a.x + 0.5 - origin.x, a.y + 0.5 - origin.y, a.z + 0.5 - origin.z) <= r),
    available: (names: readonly string[]) => ({ loose: 0, boxes: 0, home: names.includes('phantom_membrane') ? 248 : 0, homeInReach: true }),
    homeInReach: () => true,
    loaded: () => true,
    // (a walk under way: nothing answers until it is cancelled)
    fetch: never,
    travel: never,
    walkTo: never,
    spareFromHome: never,
    inReach: () => false,
    anvil: { takeOff: never, use: never },
    wear: never,
    isDay: o.day ?? (() => true),
    threat: o.threat ?? (() => undefined),
    cancel: () => {
      cancels++;
    },
    idle: () => true,
    log: { ...silentLogger, info: (m: string) => logs.push(m) },
    now: () => now,
  } as unknown as RepairDeps;
  const c = new RepairController(d);
  return {
    c,
    slots,
    settings,
    logs,
    cancels: () => cancels,
    /** The chore's look as it takes it (its check interval passed). */
    look: (): boolean => {
      now += 60_000;
      return c.chore.wants();
    },
    later: (ms: number): void => {
      now += ms;
    },
    status: () => c.statusLines().join(' | '),
  };
}

const drowned = (): Threat => ({ why: DROWNED_WHY, pending: false });

// ---- F1 -------------------------------------------------------------------------------------------------------------

describe('F1: a health mark natural regeneration reaches (RC25: 19.2 for 13 minutes, food 20)', () => {
  it('BDS heals whole points only while one fits under 20: a mark over 19 is met at 19', () => {
    expect(eat.MAX_HEALTH).toBe(20);
    expect(eat.regenMark(20)).toBe(19);
    expect(eat.regenMark(26)).toBe(19); // (fleeHealth 20 + FLEE_RECOVER)
    expect(eat.regenMark(14)).toBe(14);
    // the levels the server held (bds-home, food 20, saturation 5): each meets a full mark
    for (const h of [19.25, 19.568, 19.136, 19.244]) expect(h).toBeGreaterThanOrEqual(eat.regenMark(20));
  });

  it("the archers' shell waits for that full bar (before: 20, never met after an armoured hit); the flee's recovery marks take it", () => {
    expect(HOLD_HEALTH).toBe(19);
    const pve = src('tasks/pve.ts');
    expect(pve).not.toMatch(/Math\.min\(20, (this|c)\.fleeHealth \+ FLEE_RECOVER\)/);
    expect(pve.match(/regenMark\((this|c)\.fleeHealth \+ FLEE_RECOVER\)/g)).toHaveLength(5);
  });
});

// ---- F2 -------------------------------------------------------------------------------------------------------------

describe('F2: a hostile\'s `not now` only with work due, under its setting (RC24 F4, RC25 F1)', () => {
  it('RC25: nothing due (the elytra full, no worn spare): the drowned is said nowhere (before: `autoRepair on (not now: a drowned ...)`)', () => {
    const r = rig({ threat: drowned });
    expect(r.look()).toBe(false);
    expect(r.c.chore.lastWhy).toBe('');
    expect(r.c.chore.spareWhy).toBe('');
    expect(r.status()).not.toContain('not now');
    expect(r.status()).toContain('autoRepair on; repairSpares on');
  });

  it('a `not now` set while work was due goes when the work is done (the drowned still there)', () => {
    const r = rig({ spare: true, threat: drowned });
    expect(r.look()).toBe(false);
    expect(r.c.chore.spareWhy).toBe(`not now: ${DROWNED_WHY}`);
    // the spare renewed by hand meanwhile: nothing due, nothing said
    r.slots[6] = ely(432);
    expect(r.look()).toBe(false);
    expect(r.c.chore.spareWhy).toBe('');
    expect(r.c.chore.lastWhy).toBe('');
  });

  it('a worn spare due: said under repairSpares (before: under autoRepair, whose elytra is full)', () => {
    const r = rig({ spare: true, threat: drowned });
    expect(r.look()).toBe(false);
    expect(r.c.chore.spareWhy).toBe(`not now: ${DROWNED_WHY}`);
    expect(r.c.chore.lastWhy).toBe('');
    expect(r.status()).toContain(`repairSpares on (not now: ${DROWNED_WHY}): worn spares 62/432 carried`);
    expect(r.status()).not.toContain(`autoRepair on (not now`);
  });

  it('guard: the elytra at hand due (worn, nothing mends it): said under autoRepair; the threat gone, the pass starts', () => {
    let t: () => Threat = drowned;
    const r = rig({ hand: true, left: 30, threat: () => t() });
    expect(r.look()).toBe(false);
    expect(r.c.chore.lastWhy).toBe(`not now: ${DROWNED_WHY}`);
    expect(r.c.chore.spareWhy).toBe('');
    // a probe still running keeps the last reason, saying nothing new
    t = () => ({ why: DROWNED_WHY, pending: true });
    expect(r.look()).toBe(false);
    expect(r.c.chore.lastWhy).toBe(`not now: ${DROWNED_WHY}`);
    t = () => undefined;
    expect(r.look()).toBe(true);
  });
});

// ---- F3 -------------------------------------------------------------------------------------------------------------

describe('F3: by night the repair chore says so where work is due (RC25: a worn spare due at night, silent)', () => {
  it('a worn spare due at night: `repairSpares on (not now: night)`; by day it starts', () => {
    let day = false;
    const r = rig({ spare: true, day: () => day });
    expect(r.look()).toBe(false);
    expect(r.c.chore.spareWhy).toBe('not now: night');
    expect(r.status()).toContain('repairSpares on (not now: night): worn spares 62/432 carried');
    day = true;
    expect(r.look()).toBe(true);
    expect(r.logs.at(-1)).toMatch(/^repair chore: a worn spare elytra \(62\/432, carried\): renewing it with 4 phantom membranes/);
  });

  it('the elytra at hand due at night: under autoRepair; nothing due at night: nothing said', () => {
    const hand = rig({ hand: true, left: 30, day: () => false });
    expect(hand.look()).toBe(false);
    expect(hand.c.chore.lastWhy).toBe('not now: night');
    expect(hand.status()).toContain('autoRepair on (not now: night)');
    const idle = rig({ day: () => false });
    expect(idle.look()).toBe(false);
    expect(idle.c.chore.lastWhy).toBe('');
    expect(idle.c.chore.spareWhy).toBe('');
    expect(idle.status()).not.toContain('not now');
  });
});

// ---- F4 -------------------------------------------------------------------------------------------------------------

/** The guard's path probes with a hand-driven probe (`answer` ends the one running) on a hand-driven clock. */
function probes() {
  let clock = 100_000;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  let running: ((r: PathResult | undefined) => void) | undefined;
  let asked = 0;
  const pr = new pathReach.PathReach({
    nav: () => ({}) as never,
    probe: () => {
      asked++;
      return new Promise<PathResult | undefined>((res) => {
        running = res;
      });
    },
  });
  const entities = new Map<bigint, EntityInfo>([[DROWNED, mob(DROWNED, 'minecraft:drowned', DROWNED_AT)]]);
  const mobs = new MobTracker(new FakeSource(), { entities: () => entities, selfRuntimeId: () => 0n, selfPos: () => AT });
  // (the floor between: no line of sight)
  const grid = { stand: () => undefined, cls: () => ({ boxes: [{}], top: 1, leaves: false }) as never };
  const deps: HoldThreatDeps = { entities: () => entities, mobs, world: { entities }, grid: () => grid, path: () => pr };
  return {
    pr,
    threat: () => choreThreat(deps, AT, REPAIR_THREAT),
    /** The running probe ends: no path (a pen), or no verdict (`unstandable`: the start not standable). */
    answer: async (v: 'none' | 'unstandable'): Promise<void> => {
      const res = running;
      running = undefined;
      res?.(v === 'none' ? ({ status: 'none', path: [], cost: 0, expanded: 40, ms: 2 } as unknown as PathResult) : undefined);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    },
    probing: () => running !== undefined,
    asked: () => asked,
    advance: (ms: number): void => {
      clock += ms;
    },
  };
}

describe('F4: a pass is not cut by the drowned\'s verdict going stale (RC25: `repair started` twice within 0.11 s)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('the rule keeps the last verdict while the next probe runs, after the guard\'s prune (before: `its way to me not known yet`, a cut)', async () => {
    const p = probes();
    // never probed: within PENDING_NEAR it cuts a pass (the rule, unchanged)
    expect(p.threat()).toMatchObject({ why: DROWNED_WHY, pending: false });
    await p.answer('none');
    expect(p.threat()).toBeUndefined();
    // the verdict goes stale; the guard prunes at every tick (tasks/pve.ts GuardProcess.wants)
    p.advance(pathReach.CACHE_MS + 50);
    p.pr.prune();
    expect(p.threat()).toBeUndefined();
    expect(p.probing()).toBe(true); // (its next probe runs)
    expect(p.asked()).toBe(2);
    p.advance(50);
    p.pr.prune();
    expect(p.threat()).toBeUndefined();
    await p.answer('none');
    expect(p.threat()).toBeUndefined();
  });

  it('an attempt with no standable start keeps the last verdict (before: none, a cut); a verdict older than KEEP_MS is gone', async () => {
    const p = probes();
    p.threat();
    await p.answer('none');
    p.advance(pathReach.CACHE_MS + 50);
    expect(p.threat()).toBeUndefined();
    await p.answer('unstandable');
    expect(p.pr.peek(DROWNED)).toEqual({ ok: false, reason: 'no path' });
    expect(p.threat()).toBeUndefined();
    // no verdict made for KEEP_MS: the drowned is unprobed again (the rule's first sight)
    expect(pathReach.KEEP_MS).toBe(30_000);
    for (let t = 0; t < pathReach.KEEP_MS; t += pathReach.RETRY_MS + 10) {
      p.advance(pathReach.RETRY_MS + 10);
      p.pr.prune();
      p.threat();
      await p.answer('unstandable');
    }
    expect(p.pr.peek(DROWNED)).toBeUndefined();
    expect(p.threat()).toMatchObject({ why: DROWNED_WHY, pending: false });
  });

  it('RC25: the spare pass under way keeps the body over the drowned\'s re-probe: one start, no cancel (before: cut after a tick, started again)', async () => {
    const p = probes();
    p.threat();
    await p.answer('none');
    const lines: string[] = [];
    const m = new ProcessManager({
      log: {
        ...silentLogger,
        info: (s: string) => {
          lines.push(s);
        },
      },
    });
    const r = rig({ spare: true, threat: () => p.threat(), processes: m });
    r.later(60_000);
    m.tick();
    expect(m.active?.name).toBe('repair');
    expect(lines.filter((l) => l.startsWith('process: repair started'))).toHaveLength(1);
    // ticks on; the drowned's verdict goes stale and is pruned as the next probe starts
    for (let i = 0; i < 4; i++) {
      p.advance(pathReach.CACHE_MS / 2 + 10);
      p.pr.prune();
      m.tick();
    }
    expect(p.asked()).toBeGreaterThanOrEqual(2);
    expect(m.active?.name).toBe('repair');
    expect(r.cancels()).toBe(0);
    await p.answer('none');
    m.tick();
    expect(lines.filter((l) => l.startsWith('process: repair started'))).toHaveLength(1);
    expect(r.cancels()).toBe(0);
  });
});
