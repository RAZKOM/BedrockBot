// Track RF42 (Realm check 40): the kit keeps its Silk Touch pickaxe, a stored one is seen and taken back, `!get` takes
// from home first, and the home chores' threat rule no longer waits forever on path probes.
// 1. The idle unload stored the Silk Touch diamond pickaxe (the netherite pickaxe outranked it), leaving the bot with its
//    carried ender chest and nothing to pick it up with: one Silk Touch pickaxe now always stays (unloader.ts silkKept).
// 2. `!vault status` said `Silk Touch pickaxe: none` with one in a chest at home and `!get silk_touch_pickaxe` planned a
//    new one from a book: the stock counts it, the line names it, the job takes it back first (silk.ts
//    fetchSilkPickaxe), and the home chore takes it back by itself while an ender chest is carried (unload.ts `silk`).
// 3. `!get diamond_pickaxe 1` and `!get iron_leggings 1` gathered and mined with plain leggings at home: one item is
//    taken from the chests at home first (commands-get.ts runHome), gear plain only, the enchanted ones said.
// 4. The vault chore never ran by itself: the guard's probes ran one per ask for the first mob in the asker's order, so
//    the third mob and beyond were never probed and `its way to me not known yet` held the chore for good, its status
//    keeping an old reason (a drowned killed long before). The probes now run as a queue (pathReach.ts), a mob no probe
//    answers in WAIT_MAX_MS is timed out, and a probe still running names the mob waited for (mend-threat.ts).
// 5. The vault's `leggings, boots not at home` with only enchanted ones there: `only enchanted at home`.
// The imports are the base source's names, namespace imports where a name is new, so each case runs, and fails, on the
// base source.
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as getMod from '../../src/chat/commands-get.ts';
import { GetController, type GetStock } from '../../src/chat/commands-get.ts';
import type { ChatLine } from '../../src/chat/text.ts';
import { RuntimeSettings } from '../../src/config/settings.ts';
import { MobTracker } from '../../src/skills/combat/hostiles.ts';
import * as pathReach from '../../src/skills/combat/pathReach.ts';
import * as unloader from '../../src/skills/home/unloader.ts';
import { gearKept, planUnload, type PlanChest } from '../../src/skills/home/unloader.ts';
import { DEFAULT_VAULT_KIT } from '../../src/skills/home/vault-kit.ts';
import { nextVaultStep, readLedger, vaultDiff, type VaultAvail } from '../../src/skills/home/vault.ts';
import type { PathResult } from '../../src/skills/nav/astar.ts';
import * as rule from '../../src/tasks/mend-threat.ts';
import { ProcessManager, type Process } from '../../src/tasks/process/manager.ts';
import * as silk from '../../src/tasks/process/silk.ts';
import { HomeChore, type HomeRunner } from '../../src/tasks/process/unload.ts';
import * as unload from '../../src/tasks/process/unload.ts';
import { VAULT_LOOK_MS, VAULT_THREAT, VaultChore, type VaultWork } from '../../src/tasks/process/vault.ts';
import type { ChestRecord } from '../../src/world/cache/chests.ts';
import type { EntityInfo, ItemStack, Vec3 } from '../../src/world/types.ts';
import { FakeSource, mob } from './skills/pve-fakes.ts';

const SILK = { id: 16, lvl: 1 };
const UNBREAKING = { id: 17, lvl: 3 };
const MENDING = { id: 26, lvl: 1 };
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const stack = (name: string, count: number, o: Partial<ItemStack> = {}): ItemStack => ({ name, count, networkId: 1, metadata: 0, ...o });
const rec = (x: number, contents: Record<string, number>, o: Partial<ChestRecord> = {}): ChestRecord => ({ x, y: 0, z: 0, kind: 'chest', size: 27, free: 20, stacks: 3, contents, room: {}, boxes: { empty: 0, full: 0 }, double: false, readAt: 1, ...o });
const CHEST: PlanChest = { key: 'c', pos: { x: 0, y: 0, z: 0 }, kind: 'chest', free: 27, contents: {}, room: {}, boxes: { empty: 0, full: 0 } };

// ---- 1 ------------------------------------------------------------------------------------------------------------

describe('1: the Silk Touch pickaxe is kit (RC40: the idle unload stored it into 327 60 -49)', () => {
  // the Realm's inventory at the unload: a netherite pickaxe, the Silk Touch diamond one (1561 uses), the ender chest
  const realm = [
    { slot: 0, name: 'netherite_pickaxe', count: 1, damage: 40, enchants: [UNBREAKING] },
    { slot: 4, name: 'diamond_pickaxe', count: 1, enchants: [SILK, UNBREAKING] },
    { slot: 9, name: 'ender_chest', count: 1 },
    { slot: 10, name: 'cobblestone', count: 64 },
  ];

  it('the unload keeps it beside a better pickaxe (before: planned as the worse pickaxe and stored)', () => {
    expect(gearKept(realm).has(4)).toBe(true);
    const p = planUnload(realm, [CHEST]);
    expect(p.moves.map((m) => m.name)).not.toContain('diamond_pickaxe');
    expect(p.moves.map((m) => m.name)).toContain('cobblestone');
    // a plain worse pickaxe still goes (the rule is the Silk Touch one only)
    const plain = [realm[0]!, { slot: 4, name: 'diamond_pickaxe', count: 1 }];
    expect(planUnload(plain, [CHEST]).moves.map((m) => m.name)).toEqual(['diamond_pickaxe']);
  });

  it('of two Silk Touch pickaxes one stays: the most uses left', () => {
    const two = [
      { slot: 0, name: 'netherite_pickaxe', count: 1 },
      { slot: 3, name: 'iron_pickaxe', count: 1, enchants: [SILK] },
      { slot: 5, name: 'diamond_pickaxe', count: 1, damage: 1500, enchants: [SILK] },
      { slot: 6, name: 'diamond_pickaxe', count: 1, damage: 100, enchants: [SILK] },
    ];
    expect(unloader.silkKept?.(two)).toBe(6);
    const moved = planUnload(two, [CHEST]).moves.map((m) => m.slot).sort();
    expect(moved).toEqual([3, 5]);
  });

  it('the other kit tools as the unload finds them (no change): the best hoe, every pair of shears, the best rod; bows only as the bow kit keeps them', () => {
    const tools = [
      { slot: 1, name: 'diamond_hoe', count: 1 },
      { slot: 2, name: 'iron_hoe', count: 1 },
      { slot: 3, name: 'shears', count: 1 },
      { slot: 4, name: 'shears', count: 1, damage: 100 },
      { slot: 5, name: 'fishing_rod', count: 1, enchants: [{ id: 24, lvl: 3 }] },
      { slot: 6, name: 'fishing_rod', count: 1 },
      { slot: 7, name: 'bow', count: 1 },
    ];
    const kept = gearKept(tools);
    expect([...kept].sort()).toEqual([1, 3, 4, 5]);
    expect([...gearKept(tools, [], new Set([7]))].sort()).toEqual([1, 3, 4, 5, 7]); // (mobBow: bowGearSlots)
  });
});

// ---- 2 ------------------------------------------------------------------------------------------------------------

describe('2: a Silk Touch pickaxe stored at home is seen and taken back (RC40: `Silk Touch pickaxe: none`, a new one planned)', () => {
  // the Realm's chest 327 60 -49 after the unload: 2 diamond pickaxes, the Silk Touch one among them
  const home = [rec(327, { diamond_pickaxe: 2, cobblestone: 64 }, { silk: { diamond_pickaxe: 1 }, enchanted: { diamond_pickaxe: 2 } }), rec(341, { enchanted_book: 27 }, { silk: {} })];

  it('the stock counts it apart from the plain base pickaxes; `!vault status` names it', () => {
    const st = silk.silkStock(home);
    expect(st.stored).toBe(1);
    expect(st.picks).toBe(1); // (the Silk Touch one is no base for a book)
    expect(silk.silkLine(false, st)).toBe('Silk Touch pickaxe: none carried; 1 in the chests at home (!get silk_touch_pickaxe takes it)');
    expect(silk.silkLine(true, st)).toBe('Silk Touch pickaxe: carried; 1 more in the chests at home'); // Track RF53: the stored one too
    // an unreachable chest's is not counted
    expect(silk.silkStock([rec(1, { diamond_pickaxe: 1 }, { silk: { diamond_pickaxe: 1 }, unreachable: { at: 1, why: 'x' } as never })]).stored).toBe(0);
  });

  it('fetchSilkPickaxe takes it from the chest the memory names, never a plain one, the cheapest kind first', async () => {
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    const asked: { name: string; chests: number[] }[] = [];
    const chestItems: Record<number, ItemStack[]> = {
      327: [stack('diamond_pickaxe', 1, { enchants: [UNBREAKING] }), stack('diamond_pickaxe', 1, { enchants: [SILK, MENDING] }), stack('diamond_pickaxe', 1, { enchants: [SILK] })],
      360: [stack('netherite_pickaxe', 1, { enchants: [SILK, MENDING] })],
    };
    const records = [...home, rec(360, { netherite_pickaxe: 1 }, { silk: { netherite_pickaxe: 1 } })];
    const take: silk.SilkDeps['take'] = (name, pick) => {
      const chests = records.filter((r) => !(pick.skip?.(r) ?? false) && (pick.chest?.(r) ?? 1) > 0).map((r) => r.x);
      asked.push({ name, chests });
      const items = chests.flatMap((x) => chestItems[x] ?? []).filter((st) => st.name === name && pick.accept(st));
      const best = [...items].sort((a, b) => (pick.rank?.(b) ?? 0) - (pick.rank?.(a) ?? 0))[0];
      if (!best) return Promise.resolve({ why: 'none fits' });
      slots[2] = best;
      return Promise.resolve({ slot: 2 });
    };
    const r = await silk.fetchSilkPickaxe?.({ inventory: { slots }, records: () => records, take }, () => false);
    expect(r).toMatchObject({ ok: true, slot: 2 });
    expect(r?.line).toBe('get silk_touch_pickaxe: took the diamond pickaxe with Silk Touch out of the chests at home (slot 2); it picks my ender chest up again');
    expect(asked).toEqual([{ name: 'diamond_pickaxe', chests: [327] }]); // (the diamond first: the owner's netherite one is the last kind)
    expect(slots[2]?.enchants).toEqual([SILK]); // (the one with no Mending: the owner's Mending piece stays)
    // carried already: nothing taken
    expect(await silk.fetchSilkPickaxe?.({ inventory: { slots }, records: () => records, take }, () => false)).toMatchObject({ ok: true, line: 'get silk_touch_pickaxe: I carry one already (slot 2)' });
    expect(asked).toHaveLength(1);
    // none stored: undefined (the make goes on)
    expect(await silk.fetchSilkPickaxe?.({ inventory: { slots: [] }, records: () => [rec(1, { diamond_pickaxe: 3 }, { silk: {} })], take }, () => false)).toBeUndefined();
  });

  it('the home chore takes it back by itself while due (an ender chest carried, none carried, one stored); a fetch with none waits SILK_BACKOFF_MS', async () => {
    let due = true;
    let took = true;
    const calls: string[] = [];
    let release: (() => void) | undefined;
    const runner: HomeRunner = {
      unload: () => Promise.reject(new Error('no unload here')),
      scan: () => Promise.reject(new Error('no scan here')),
      silk: () => {
        calls.push('silk');
        return new Promise((r) => (release = () => r({ took, line: took ? 'get silk_touch_pickaxe: took the diamond pickaxe with Silk Touch out of the chests at home (slot 2)' : 'none came' })));
      },
      cancel: () => undefined,
    };
    let t = 0;
    const c = new HomeChore({ runner, atHome: () => true, homeSeen: () => ({ seen: true }), idle: () => true, autoUnload: () => true, load: () => ({ stacks: 0, fullBoxes: 0 }), known: () => 3, silkDue: () => due, now: () => t });
    c.sessionScan = false;
    const pm = new ProcessManager();
    pm.add(c);
    t += 2000;
    pm.tick();
    expect(calls).toEqual(['silk']);
    expect(c.status().line).toBe('home chore: taking my Silk Touch pickaxe from the chests');
    due = false;
    release?.();
    await flush();
    expect(c.stats.silks).toBe(1);
    t += 2000;
    pm.tick();
    expect(calls).toEqual(['silk']);
    // a fetch that took none: not again within the back-off
    due = true;
    took = false;
    t += 2000;
    pm.tick();
    release?.();
    await flush();
    expect(calls).toEqual(['silk', 'silk']);
    t += 2000;
    pm.tick();
    expect(calls).toEqual(['silk', 'silk']);
    t += unload.SILK_BACKOFF_MS ?? 0;
    pm.tick();
    expect(calls).toEqual(['silk', 'silk', 'silk']);
  });
});

// ---- 3 ------------------------------------------------------------------------------------------------------------

const LINE: ChatLine = { type: 'whisper', source: 'Server', message: '!get', body: '!get', xuid: '', truth: false };

function getRig(have: (item: string) => ReturnType<GetStock['have']>, got: (item: string, n: number) => { got: number; why?: string }) {
  const dispatched: string[] = [];
  const takes: string[] = [];
  const obtained: string[] = [];
  const replies: string[] = [];
  const c = new GetController({ dispatch: (_l, command) => dispatched.push(command), processes: { userProcesses: () => [], find: () => [], stop: () => true } });
  let finish: (() => void) | undefined;
  c.stock = {
    have,
    take: (item, n) => {
      takes.push(`${item} ${n}`);
      const p = { name: 'get', kind: 'user', priority: 40, done: false } as unknown as Process;
      return { process: p, done: new Promise((r) => (finish = () => r(got(item, n)))) };
    },
  };
  c.obtain = { run: (_l, name, n) => (obtained.push(`${name} ${n ?? ''}`.trim()), true), stop: () => undefined, status: () => undefined };
  const run = (args: string): void => c.run(LINE, args.split(' '), (m) => replies.push(m));
  return { run, replies, takes, obtained, dispatched, finish: async () => (finish?.(), await flush()) };
}

describe('3: `!get <item>` takes from the chests at home first (RC40: a birch felled and a dig for iron, the leggings in a chest)', () => {
  it('`!get iron_leggings 1` with plain leggings at home takes them; nothing made', async () => {
    const h = getRig((i) => ({ loose: 0, boxes: 0, home: i === 'iron_leggings' ? 1 : 0, enchanted: 0 }), () => ({ got: 1 }));
    h.run('iron_leggings 1');
    expect(h.takes).toEqual(['iron_leggings 1']);
    expect(h.obtained).toEqual([]);
    expect(h.replies).toEqual(['getting 1 iron_leggings: from the chests at home (1 there)']);
    await h.finish();
    expect(h.replies.at(-1)).toBe('get iron_leggings: took 1 iron_leggings');
    expect(h.obtained).toEqual([]);
  });

  it('`!get diamond_pickaxe 1` with only enchanted ones at home says so and makes a plain one', () => {
    const h = getRig(() => ({ loose: 0, boxes: 0, home: 0, enchanted: 2 }), () => ({ got: 0 }));
    h.run('diamond_pickaxe 1');
    expect(h.takes).toEqual([]);
    expect(h.replies).toEqual(['get diamond_pickaxe: the 2 at home are enchanted (!bring diamond_pickaxe takes one); I get a plain one']);
    expect(h.obtained).toEqual(['diamond_pickaxe 1']);
  });

  it('a gathered or mined kind: from home, the rest by the old route with the count left; `!get iron` takes raw iron', async () => {
    const h = getRig((i) => ({ loose: 0, boxes: 0, home: i === 'raw_iron' ? 3 : 0 }), (_i, n) => ({ got: n }));
    h.run('iron 8');
    expect(h.takes).toEqual(['raw_iron 3']);
    expect(h.replies[0]).toBe('getting 8 raw_iron: from the chests at home (3 there); 5 more mined after');
    expect(h.dispatched).toEqual([]);
    await h.finish();
    expect(h.replies).toContain('get raw_iron: took 3 raw_iron; 5 more to get');
    expect(h.dispatched).toHaveLength(1);
    expect(h.dispatched[0]).toMatch(/^mine .* 5$/);
    // logs: 16 by default, all from home
    const logs = getRig((i) => ({ loose: 0, boxes: 0, home: i === 'oak_log' ? 100 : 0 }), (_i, n) => ({ got: n }));
    logs.run('oak_log');
    expect(logs.takes).toEqual(['oak_log 16']);
    expect(logs.dispatched).toEqual([]);
  });

  it('a short take: the rest goes to the maker once, with no second home step', async () => {
    const h = getRig(() => ({ loose: 0, boxes: 0, home: 1 }), () => ({ got: 0, why: 'the chests at home gave none (fewer there than remembered)' }));
    h.run('iron_leggings 1');
    await h.finish();
    expect(h.replies).toContain('get iron_leggings: took no iron_leggings (the chests at home gave none (fewer there than remembered)); 1 more to get');
    expect(h.takes).toEqual(['iron_leggings 1']);
    expect(h.obtained).toEqual(['iron_leggings 1']);
  });

  it('not taken: a word for several kinds, a farm round, none at home, enough carried or worn', () => {
    const any = () => ({ loose: 0, boxes: 0, home: 50 });
    expect(getMod.stockItemOf?.('wood', undefined)).toBeUndefined();
    expect(getMod.stockItemOf?.('food', undefined)).toBeUndefined();
    expect(getMod.stockItemOf?.('wheat', undefined)).toBeUndefined();
    expect(getMod.stockItemOf?.('wheat', 32)).toMatchObject({ item: 'wheat', made: 'farmed' });
    expect(getMod.stockItemOf?.('white_bed', undefined)).toMatchObject({ item: 'bed', made: 'made' });
    expect(getMod.stockItemOf?.('iron_ingot', 8)).toMatchObject({ item: 'iron_ingot', made: 'made' }); // (smelted, never raw iron)
    expect(getMod.stockItemOf?.('iron', 8)).toMatchObject({ item: 'raw_iron', made: 'mined' });
    const wood = getRig(any, () => ({ got: 0 }));
    wood.run('wood');
    expect(wood.takes).toEqual([]);
    expect(wood.dispatched[0]).toMatch(/^gather /);
    const none = getRig(() => ({ loose: 0, boxes: 0, home: 0 }), () => ({ got: 0 }));
    none.run('iron_leggings 1');
    expect(none.obtained).toEqual(['iron_leggings 1']);
    expect(none.replies).toEqual([]);
    const worn = getRig(() => ({ loose: 0, boxes: 0, home: 3, worn: 1 }), () => ({ got: 0 }));
    worn.run('iron_leggings');
    expect(worn.takes).toEqual([]); // (one worn: `already carried` is the obtain job's)
    expect(worn.obtained).toEqual(['iron_leggings']);
  });

  it('homeGearCounts: plain pieces apart from enchanted ones, read reachable chests only', () => {
    const recs = [rec(328, { diamond_leggings: 5, iron_leggings: 1 }, { enchanted: { diamond_leggings: 5 } }), rec(330, { iron_leggings: 2 }, { enchanted: { iron_leggings: 1 } }), rec(331, { iron_leggings: 9 }, { readAt: 0 })];
    expect(getMod.homeGearCounts?.(recs, 'diamond_leggings')).toEqual({ plain: 0, enchanted: 5, worn: [] });
    expect(getMod.homeGearCounts?.(recs, 'iron_leggings')).toEqual({ plain: 2, enchanted: 1, worn: [] }); // (Track RF59: `worn`, none without a wear rule)
  });
});

// ---- 4 ------------------------------------------------------------------------------------------------------------

const ME: Vec3 = { x: 0.5, y: 64, z: 0.5 };
const NO_PATH = { status: 'none', path: [], cost: 0, expanded: 40, ms: 2 } as unknown as PathResult;
const FLOOR = { stand: () => undefined, cls: () => ({ boxes: [{}], top: 1, leaves: false }) as never };
const OPEN = { stand: () => undefined, cls: () => undefined };

/**
 * The vault chore at home over a cave: hostiles at `at` (drowned, or zombies), the guard's probes on a hand clock (each
 * answers at once: `none`, or no verdict for a start no probe can take), the floor between (no line) or open ground.
 */
function caveHome(at: Vec3[], o: { answer?: () => PathResult | undefined; type?: string; grid?: typeof FLOOR | typeof OPEN } = {}) {
  let clock = 100_000;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  const entities = new Map<bigint, EntityInfo>(at.map((p, i) => [BigInt(100 + i), mob(BigInt(100 + i), o.type ?? 'minecraft:drowned', p)]));
  let probes = 0;
  const pr = new pathReach.PathReach({
    nav: () => ({}) as never,
    gone: (rid) => !entities.has(rid),
    probe: () => {
      probes++;
      return Promise.resolve(o.answer ? o.answer() : NO_PATH);
    },
  });
  const mobs = new MobTracker(new FakeSource(), { entities: () => entities, selfRuntimeId: () => 0n, selfPos: () => ME });
  const grid = o.grid ?? FLOOR;
  const deps: rule.HoldThreatDeps = { entities: () => entities, mobs, world: { entities }, grid: () => grid, path: () => pr };
  const settings = new RuntimeSettings();
  settings.set('autoVault', true);
  const due = vaultDiff(readLedger([], new Map(), 0), DEFAULT_VAULT_KIT); // (never read: the first open is due)
  const work: VaultWork = { diff: () => due, avail: () => ({ have: () => 1, spareBox: true }), enderWhy: () => undefined, read: () => Promise.resolve({ ok: true }), fill: () => Promise.reject(new Error('no fill')) };
  const lines: string[] = [];
  const chore = new VaultChore({ settings, processes: { userProcesses: () => [] }, work, home: () => ({ x: 0, y: 64, z: 0 }), position: () => ME, isDay: () => true, threat: () => rule.choreThreat(deps, ME, VAULT_THREAT), cancel: () => undefined, now: () => clock, log: { info: (m: string) => lines.push(m) } as never });
  /** One look of the chore (VAULT_LOOK_MS after the last), then the probes it set off run. */
  const look = async (): Promise<boolean> => {
    clock += VAULT_LOOK_MS;
    const w = chore.wants();
    await flush();
    return w;
  };
  return { chore, look, lines, entities, pr, probes: () => probes, advance: (ms: number) => (clock += ms) };
}

describe('4: the vault chore runs by itself over mobs in a cave under home (RC40: 13 + 16 min held, no attempt)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  // seven drowned in water 14 to 20 blocks below and beside the bot, none with a way to it
  const CAVE: Vec3[] = [14, 15, 16, 17, 18, 19, 20].map((d, i) => ({ x: 0.5 + (i % 2 ? 3 : -3), y: 64 - Math.sqrt(d * d - 9), z: 0.5 }));

  it('every mob asked about is probed (a queue): the chore starts at its second look; the first names the mob it waits for (before: the third and beyond never probed, held for good, an old reason kept)', async () => {
    const h = caveHome(CAVE);
    h.chore.lastWhy = 'emergency: leggings, boots not at home'; // (the vault's own reason from before the boots came)
    expect(await h.look()).toBe(false);
    expect(h.chore.lastWhy).toBe('not now: a drowned 14 blocks off, its way to me not known yet');
    expect(h.lines).toEqual(['vault chore: not now: a drowned 14 blocks off, its way to me not known yet']);
    expect(h.probes()).toBe(7); // (one ask set off all seven, in turn)
    let started = -1;
    for (let i = 0; i < 30 && started < 0; i++) if (await h.look()) started = i;
    expect(started).toBe(0);
    expect(h.chore.lastWhy).toBe('');
  });

  it('a killed mob\'s reason goes with it (before: `not now: a drowned 6 blocks off` named a dead one for 16 min)', async () => {
    const h = caveHome([{ x: 6.5, y: 64, z: 0.5 }, ...CAVE.slice(0, 3)], { grid: FLOOR });
    // the near drowned: its probe gives no verdict yet (the slot is the guard's), within PENDING_NEAR it holds the start
    expect(await h.look()).toBe(false);
    expect(h.chore.lastWhy).toBe('not now: a drowned 6 blocks off, its way to me not known yet');
    h.entities.delete(100n); // killed
    let started = -1;
    for (let i = 0; i < 30 && started < 0; i++) if (await h.look()) started = i;
    expect(started).toBe(0);
    expect(h.pr.queued).toBeLessThanOrEqual(3);
  });

  it('a mob no probe answers (the start not standable) is timed out after WAIT_MAX_MS: let be far off or out of sight; near and in sight it still counts (before: held for good)', async () => {
    expect(rule.WAIT_MAX_MS).toBe(15_000);
    // a drowned 5 below the floor (within PENDING_NEAR) and one 15 off, no probe ever gives a verdict
    const h = caveHome([{ x: 0.5, y: 59, z: 0.5 }, { x: 15.5, y: 64, z: 0.5 }], { answer: () => undefined });
    const seen: boolean[] = [];
    for (let i = 0; i < 6; i++) seen.push(await h.look());
    expect(seen.slice(0, 2)).toEqual([false, false]);
    expect(seen.at(-1)).toBe(true);
    // a zombie 6 off on open ground (a line to the bot; out of strike reach) still holds it, saying why
    const z = caveHome([{ x: 6.5, y: 64, z: 0.5 }], { answer: () => undefined, type: 'minecraft:zombie', grid: OPEN });
    for (let i = 0; i < 6; i++) expect(await z.look()).toBe(false);
    expect(z.chore.lastWhy).toBe('not now: a zombie 6 blocks off, its way to me not known (no probe answered in 15 s)');
  });

  it('the queue: a mob gone or not asked for WANT_MS leaves it; `waiting` counts from the first ask with no verdict', async () => {
    let clock = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    let answer: ((r: PathResult | undefined) => void) | undefined;
    const gone = new Set<bigint>();
    const pr = new pathReach.PathReach({ nav: () => ({}) as never, gone: (rid) => gone.has(rid), probe: () => new Promise((r) => (answer = r)) });
    const a = mob(1n, 'minecraft:zombie', { x: 10, y: 64, z: 0 });
    const b = mob(2n, 'minecraft:zombie', { x: 12, y: 64, z: 0 });
    const c = mob(3n, 'minecraft:zombie', { x: 14, y: 64, z: 0 });
    for (const e of [a, b, c]) expect(pr.lookup(e, ME)).toBe('pending');
    expect(pr.queued).toBe(3);
    clock += 4000;
    expect(pr.waiting?.(3n)).toBe(4000);
    gone.add(2n);
    answer?.(NO_PATH);
    await flush();
    // a answered; b gone (dropped, not probed); c probed next
    expect(pr.peek(1n)).toEqual({ ok: false, reason: 'no path' });
    expect(pr.queued).toBe(2);
    answer?.(NO_PATH);
    await flush();
    expect(pr.peek(3n)).toEqual({ ok: false, reason: 'no path' });
    expect(pr.waiting?.(3n)).toBe(0);
    clock += (pathReach.WANT_MS ?? 0) + 1;
    pr.prune();
    expect(pr.queued).toBe(0);
  });

  it('choreStart: a probe still running holds the start naming its mob (said like a threat when new; before: the last reason kept)', () => {
    const { choreStart, NOT_NOW } = rule;
    expect(choreStart({ why: 'a drowned 15 blocks off, its way to me not known yet', pending: true }, 'emergency: boots not at home')).toEqual({ start: false, why: `${NOT_NOW}a drowned 15 blocks off, its way to me not known yet`, said: `${NOT_NOW}a drowned 15 blocks off, its way to me not known yet` });
    expect(choreStart({ why: 'a drowned 15 blocks off, its way to me not known yet', pending: true }, `${NOT_NOW}a drowned 6 blocks off`)).toEqual({ start: false, why: `${NOT_NOW}a drowned 15 blocks off, its way to me not known yet` });
  });

  it('nothing due: a hostile\'s `not now` gives way to the vault\'s own reason', async () => {
    const h = caveHome([]);
    h.chore.lastWhy = 'not now: a drowned 6 blocks off, its way to me not known yet';
    const full = vaultDiff(readLedger([], new Map(), 1), { ...DEFAULT_VAULT_KIT, emergency: false, rockets: 0, elytras: 0, bulk: 0 });
    (h.chore as unknown as { d: { work: VaultWork } }).d.work.diff = () => full;
    expect(await h.look()).toBe(false);
    expect(h.chore.lastWhy).toBe('the vault holds the whole kit');
  });
});

// ---- 5 ------------------------------------------------------------------------------------------------------------

describe('5: the vault says `only enchanted at home` (RC40: `leggings, boots not at home` with 5 and 6 enchanted there)', () => {
  it('a plain need with only enchanted pieces at home', () => {
    // the emergency box there with all but the leggings and boots (the Realm's, after `!put iron_boots`)
    const box = { name: 'undyed_shulker_box', count: 1, box: { contents: { netherite_helmet: 1, netherite_chestplate: 1, iron_sword: 1, iron_pickaxe: 1, iron_axe: 1, iron_shovel: 1, bread: 32, cobblestone: 64, water_bucket: 1, torch: 32 }, used: 10 } };
    const d = vaultDiff(readLedger([box], new Map(), 1), { ...DEFAULT_VAULT_KIT, rockets: 0, elytras: 0, bulk: 0 });
    const a: VaultAvail = { have: () => 0, spareBox: true, enchanted: (names) => (names.includes('diamond_leggings') ? 5 : names.includes('diamond_boots') ? 6 : 0) };
    expect(nextVaultStep(d, a).why).toBe('emergency: leggings, boots only enchanted at home (the box takes plain ones)');
    // none at all: `not at home` as before
    expect(nextVaultStep(d, { have: () => 0, spareBox: true }).why).toBe('emergency: leggings, boots not at home');
  });
});
