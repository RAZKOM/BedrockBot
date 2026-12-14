// Track EL1 (decision 0121 addendum 6, docs/flight.md "A worn spare renewed"): a worn elytra renewed before it breaks.
// Three faults: `!elytra status` called the bot's own elytra, parked at 432/432 in a chest by a trip, a worn spare (the chest
// memory kept counts only: `worn spares: 2 at home (out of reach)`); the chore and the upkeep took the owner's Mending
// elytra to the anvil while Mending kept it up (it reached penalty 31, one renewal left); and a worn spare elytra without
// Mending (one at 58/432 in a chest) was never renewed. Covered: the chest memory keeps each loose elytra's wear (logistics
// read, the file), the park note's elytra is said apart (nether-owed.ts owed()), the status line says known, unknown and
// parked; a Mending elytra goes to an anvil only as a last resort (repair.ts mendingLastResort: no Mending source on, worn
// to its limit, never its last renewal) in the chore, the upkeep and a typed `!repair` without `anyway`; the spare pass
// (`repairSpares`, off by default): membranes at an anvil, else two plain spares joined in the crafting grid, what it took
// out of the chests put back, its line with what it cost; no anvil: said once, nothing done.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parseRepairArgs } from '../../src/chat/commands-repair.ts';
import { SETTING_GROUPS } from '../../src/chat/help.ts';
import { SETTING_DEFS } from '../../src/config/settings.ts';
import { silentLogger } from '../../src/log.ts';
import { elytraWornLimit } from '../../src/skills/fly/kit.ts';
import { decideElytra, type ElytraUpkeepInput } from '../../src/skills/items/upkeep.ts';
import { elytraLine, elytraPieces, elytraWearOf, homeSplit, wearOf, wornSpares, type ElytraState } from '../../src/skills/supply/elytra.ts';
import { MobTracker } from '../../src/skills/combat/hostiles.ts';
import { combinedDamage } from '../../src/skills/survival/tools.ts';
import { choreThreat, nearHostile, type HoldThreatDeps } from '../../src/tasks/mend-threat.ts';
import { ProcessManager } from '../../src/tasks/process/manager.ts';
import { OwedLedger, ParkedReturn } from '../../src/tasks/process/nether-owed.ts';
import { mendingLastResort, planSpare, RepairController, repairLines, renewOffer, SpareJob, type RepairDeps, type UpkeepUse } from '../../src/tasks/process/repair.ts';
import { ChestMemory, type ChestRecord } from '../../src/world/cache/chests.ts';
import type { EntityInfo, ItemStack } from '../../src/world/types.ts';
import { fakeHome } from './skills/home-fakes.ts';
import { FakeSource, mob } from './skills/pve-fakes.ts';

const M = { id: 26, lvl: 1 };
const U3 = { id: 17, lvl: 3 };
const TW = 10;
type Slots = (ItemStack | null)[];
const item = (name: string, o: Partial<ItemStack> = {}): ItemStack => ({ name, networkId: 1, count: 1, metadata: 0, ...o });
const ely = (left: number, o: Partial<ItemStack> = {}): ItemStack => item('elytra', { damage: 432 - left, ...o });
/** The owner's elytra: Mending and Unbreaking III. */
const real = (left: number, rc = 0): ItemStack => ely(left, { enchants: [M, U3], ...(rc ? { repairCost: rc } : {}) });
const empty = (): Slots => Array.from({ length: 36 }, () => null);
const HOME = { x: 0, y: 64, z: 0 };
const ANVIL = { x: 2, y: 64, z: 1 };
const never = (): boolean => false;
const NO_SPARE = 'no spare (carried, in the boxes or at home in reach)';

/** A bot at home with its chests in reach: elytras and membranes in them, an anvil by home (unless `anvil: false`). */
function world(o: { slots?: Slots; worn?: ItemStack | null; homeEly?: ItemStack[]; membranes?: number; parked?: ItemStack[]; anvil?: boolean; level?: number; settings?: Record<string, unknown>; busy?: boolean; inReach?: () => boolean; threat?: RepairDeps['threat'] }) {
  const slots = o.slots ?? empty();
  const armour: (ItemStack | null)[] = [null, o.worn ?? null, null, null];
  const homeEly = [...(o.homeEly ?? [])];
  let homeMem = o.membranes ?? 0;
  const calls: string[] = [];
  const said: string[] = [];
  const logs: string[] = [];
  const clock = { now: 1_000_000 };
  const pos = { x: 0.5, y: 64, z: 0.5 };
  let level = o.level ?? 30;
  const settings: Record<string, unknown> = { toolWearLimit: TW, mendAt: 10, autoRepair: false, repairSpares: true, autoMend: false, mendOnTheWay: false, autoFly: true, flyMin: 100, ...o.settings };
  const window = (id: number) => (id === 120 ? { slots: armour } : undefined);
  const count = (names: readonly string[]): number => slots.reduce((a, s) => a + (s && names.includes(s.name) ? s.count : 0), 0);
  const free = (): number => slots.findIndex((s, i) => i >= 9 && !s);
  const reach = o.inReach ?? (() => true);
  const elytraState = (): ElytraState => elytraPieces({ slots, window }, [], { count: homeEly.length + (o.parked?.length ?? 0), inReach: reach(), known: [...homeEly, ...(o.parked ?? [])].map(wearOf), parked: (o.parked ?? []).map(wearOf) });
  const d: RepairDeps = {
    processes: new ProcessManager(),
    settings: { get: ((k: string) => settings[k]) as never },
    inventory: { slots, window },
    elytra: elytraState,
    level: () => level,
    position: () => ({ ...pos }),
    home: () => HOME,
    anvils: (origin, radius) => (o.anvil === false ? [] : [ANVIL]).filter((a) => Math.hypot(a.x + 0.5 - origin.x, a.y + 0.5 - origin.y, a.z + 0.5 - origin.z) <= radius),
    available: (names) => ({ loose: count(names), boxes: 0, home: names.includes('phantom_membrane') ? homeMem : 0, homeInReach: reach() }),
    homeInReach: () => reach(),
    loaded: () => true,
    fetch: (names, n) => {
      calls.push(`fetch ${n} ${names[0]}`);
      const got = Math.min(n, homeMem);
      homeMem -= got;
      if (got > 0) slots[free()] = item(names[0]!, { count: got });
      return Promise.resolve({ loose: count(names) });
    },
    spareFromHome: (accept) => {
      const i = homeEly.findIndex((s) => accept(s));
      calls.push(`take elytra ${i >= 0 ? 432 - (homeEly[i]!.damage ?? 0) : 'none'}`);
      if (i < 0) return Promise.resolve({ got: 0, why: 'the chests at home gave none' });
      slots[free()] = homeEly.splice(i, 1)[0]!;
      return Promise.resolve({ got: 1 });
    },
    gridJoin: (a, b) => {
      const A = slots[a]!;
      const B = slots[b]!;
      calls.push(`grid ${a} ${b}`);
      slots[a] = ely(432 - combinedDamage('elytra', A.damage ?? 0, B.damage ?? 0));
      slots[b] = null;
      return Promise.resolve({ ok: true });
    },
    park: (list) => {
      calls.push(`park ${list.join(',')}`);
      const parked: Record<string, number> = {};
      for (const i of list) {
        const s = slots[i];
        if (!s) continue;
        if (s.name === 'elytra') homeEly.push(s);
        parked[s.name] = (parked[s.name] ?? 0) + s.count;
        slots[i] = null;
      }
      return Promise.resolve({ parked });
    },
    walkTo: (p) => {
      calls.push('walk');
      Object.assign(pos, { x: p.x + 1.5, y: p.y, z: p.z + 0.5 });
      return Promise.resolve({ ok: true as const });
    },
    inReach: (p) => Math.hypot(p.x + 0.5 - pos.x, p.z + 0.5 - pos.z) <= 3,
    anvil: {
      takeOff: (to) => {
        calls.push(`takeOff ${to}`);
        slots[to] = armour[1]!;
        armour[1] = null;
        return Promise.resolve(true);
      },
      use: (_at, u, predict) => {
        calls.push(`anvil ${u.input} with ${u.material?.count}`);
        const t = slots[u.input]!;
        const before = level;
        const m = slots[u.material!.slot]!;
        slots[u.material!.slot] = m.count > u.material!.count ? { ...m, count: m.count - u.material!.count } : null;
        slots[u.input] = predict(t);
        level -= (t.repairCost ?? 0) + u.material!.count;
        return Promise.resolve({ ok: true, slot: u.input, levelsBefore: before, levelsAfter: level, item: slots[u.input] });
      },
    },
    wear: (from) => {
      calls.push(`wear ${from}`);
      armour[1] = slots[from]!;
      slots[from] = null;
      return Promise.resolve({ ok: true });
    },
    travel: () => Promise.resolve({ ok: true }),
    isDay: () => true,
    threat: o.threat ?? (() => undefined),
    cancel: () => calls.push('cancel'),
    idle: () => !o.busy, // (busy: the chore never starts; the upkeep's own cases)
    say: (l) => said.push(l),
    log: { ...silentLogger, info: (m: string) => logs.push(m) },
    now: () => clock.now,
  };
  return { d, calls, said, logs, slots, armour, homeEly, settings, clock, level: () => level, homeMem: () => homeMem };
}

describe('`!elytra status`: a parked or fresh elytra is no worn spare (RC21)', () => {
  const realWear = { left: 432, mending: true as const, unbreaking: 3, enchants: 2, repairCost: 31 }; // (wearOf(real(432, 31)))
  it('the live case: the real elytra parked by a trip at 432/432 and a spare at 58, both at home out of reach (before: `worn spares: 2 at home (out of reach)`)', () => {
    const s: ElytraState = { spares: [], home: 2, homeInReach: false, homeKnown: [realWear, { left: 58 }], parked: [realWear] };
    expect(elytraLine(s, TW)).toBe(`no elytra; ${NO_SPARE}; 58 at home (out of reach); left at home by a trip: 432/432 (taken back when I am home)`);
    // in reach: the 58 is a spare, the parked one still the bot's own
    expect(elytraLine({ ...s, homeInReach: true }, TW)).toBe('no elytra; spares: 58 at home; left at home by a trip: 432/432 (taken back when I am home)');
  });

  it('wear unknown is said as such (a chest read before the wear was kept), a worn one by its uses', () => {
    expect(elytraLine({ spares: [], home: 2, homeInReach: false }, TW)).toBe(`no elytra; ${NO_SPARE}; 2 at home (wear unknown, out of reach)`);
    expect(elytraLine({ spares: [], home: 1, homeInReach: true }, TW)).toBe('no elytra; spares: 1 at home (wear unknown)');
    expect(elytraLine({ spares: [], home: 2, homeInReach: true, homeKnown: [{ left: 20 }] }, TW)).toBe('no elytra; spares: 20 at home, 1 at home (wear unknown)');
    expect(elytraLine({ spares: [], home: 1, homeInReach: true, homeKnown: [{ left: 20 }] }, TW)).toBe(`no elytra; ${NO_SPARE}; worn spares: 20 at home`);
    // the parked one not in the read (read before the wear was kept): the rest is unknown
    expect(homeSplit({ home: 2, parked: [realWear] })).toEqual({ parked: [realWear], known: [], unknown: 1 });
  });

  it('elytraPieces passes the home wear and the park note through', () => {
    const s = elytraPieces({ slots: empty(), window: () => undefined }, [], { count: 2, inReach: false, known: [realWear, { left: 58 }], parked: [realWear] });
    expect(s.homeKnown).toEqual([realWear, { left: 58 }]);
    expect(s.parked).toEqual([realWear]);
  });
});

describe('the chest memory keeps each loose elytra\'s wear', () => {
  it('elytraWearOf: uses, Mending, Unbreaking, the enchantments, the prior-work tag', () => {
    expect(elytraWearOf([ely(58), null, real(432, 31), item('dirt', { count: 64 })])).toEqual([{ left: 58 }, { left: 432, mending: true, unbreaking: 3, enchants: 2, repairCost: 31 }]);
  });

  it('a read of a chest at home records it; a take reads it again', async () => {
    const h = fakeHome({ containers: { '3,0,0': { kind: 'chest', items: [ely(58), real(432, 31)] } }, inv: [] });
    await h.logistics.scan(never);
    expect(h.logistics.records()[0]!.elytra).toEqual([{ left: 58 }, { left: 432, mending: true, unbreaking: 3, enchants: 2, repairCost: 31 }]);
  });

  it('the file keeps it (a broken entry dropped)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'el1-'));
    try {
      const m = new ChestMemory({ dir });
      const r: ChestRecord = { x: 1, y: 64, z: 2, kind: 'chest', size: 27, free: 25, stacks: 2, contents: { elytra: 2 }, room: {}, boxes: { empty: 0, full: 0 }, double: false, readAt: 5, elytra: [{ left: 58 }, { left: 432, mending: true, unbreaking: 3, enchants: 2, repairCost: 31 }] };
      m.set(r);
      m.flushSync();
      expect(new ChestMemory({ dir }).get({ x: 1, y: 64, z: 2 })!.elytra).toEqual(r.elytra);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the park note says what a trip left at home (ParkedReturn.owed)', () => {
    const ledger = new OwedLedger();
    ledger.add([real(432, 31)]);
    const p = new ParkedReturn({ ledger, processes: { userProcesses: () => [] }, overworld: () => true, homeIn: () => true, have: () => [], fetch: () => Promise.resolve(0), cancel: () => undefined });
    expect(p.owed().map(wearOf)).toEqual([wearOf(real(432, 31))]);
  });
});

describe('the Mending elytra goes to an anvil only as a last resort', () => {
  const limit = elytraWornLimit(TW, { elytraMending: true });

  it('the rule: never with a Mending source on, never while it flies; worn with nothing to mend it, renewed', () => {
    const p = { left: 60, max: 432, enchants: [M, U3] };
    const get = (s: Record<string, unknown>) => ({ get: ((k: string) => s[k]) as never });
    expect(mendingLastResort(p, get({ autoMend: true }), TW)).toBe('the elytra has Mending and autoMend keeps it up: it goes to no anvil (each renewal raises its prior-work penalty for good)');
    expect(mendingLastResort(p, get({ mendOnTheWay: true }), TW)).toMatch(/^the elytra has Mending and mendOnTheWay keeps it up/);
    expect(mendingLastResort(p, get({}), TW)).toBe(`the elytra has Mending and 60/432 uses: renewed at an anvil only once it is worn (${limit} or under) with nothing to mend it`);
    expect(mendingLastResort({ ...p, left: limit }, get({}), TW)).toBeUndefined();
    expect(mendingLastResort({ ...p, enchants: [U3] }, get({ autoMend: true }), TW)).toBeUndefined(); // no Mending: as before
  });

  it('the chore: a Mending elytra at 60 with autoMend on is left (before: renewed, the anvil being quicker)', () => {
    const w = world({ slots: (() => { const s = empty(); s[3] = item('phantom_membrane', { count: 8 }); return s; })(), worn: real(60), settings: { autoRepair: true, repairSpares: false, autoMend: true } });
    const c = new RepairController(w.d);
    expect(c.chore.reason()).toMatch(/^the elytra has Mending and autoMend keeps it up/);
    expect(c.chore.wants()).toBe(false);
    expect(w.calls).toEqual([]);
  });

  it('the chore: worn to its limit with nothing to mend it, renewed, the penalty said; never its last renewal', async () => {
    const mem = (): Slots => { const s = empty(); s[3] = item('phantom_membrane', { count: 8 }); return s; };
    const w = world({ slots: mem(), worn: real(limit - 4, 3), settings: { autoRepair: true, repairSpares: false } });
    const c = new RepairController(w.d);
    expect(c.chore.reason()).toBeUndefined();
    w.d.processes.tick();
    await vi.waitFor(() => expect(c.chore.last).toBeDefined());
    expect(c.chore.last).toMatchObject({ ok: true });
    expect(w.armour[1]).toMatchObject({ damage: 0, repairCost: 7 });
    expect(w.logs.find((l) => l.includes('renewing it with phantom membranes'))).toMatch(/Mending, worn and nothing mends it: a last resort; prior-work penalty 3, 4 renewals left before it/);
    // the live elytra's penalty 31: its one renewal left is kept
    const last = world({ slots: mem(), worn: real(limit - 4, 31), level: 50, settings: { autoRepair: true, repairSpares: false } });
    expect(new RepairController(last.d).chore.reason()).toMatch(/^this would be its last renewal/);
  });

  it('the upkeep: a trip that needs it no longer takes it to the anvil while autoMend keeps it up; worn and nothing to mend it, renewed', async () => {
    const far: UpkeepUse = { job: 'this build', trips: { count: 6, blocks: 6000 } };
    const mem = (): Slots => { const s = empty(); s[3] = item('phantom_membrane', { count: 4 }); return s; };
    const w = world({ slots: mem(), worn: real(220), busy: true, settings: { autoRepair: true, autoMend: true } });
    const r = await new RepairController(w.d).upkeep(far, () => false);
    expect(r.lines).toEqual([]);
    expect(r.asks).toEqual([]);
    expect(r.logs.join(' ')).toMatch(/autoMend keeps it up/);
    expect(w.armour[1]).toMatchObject({ damage: 212 });
    const worn = world({ slots: mem(), worn: real(limit - 4), busy: true, settings: { autoRepair: true } });
    const r2 = await new RepairController(worn.d).upkeep(far, () => false);
    expect(r2.lines[0]).toMatch(/^upkeep: renewed the elytra with 4 phantom membranes/);
  });

  it('decideElytra with noRenew: no renewal, no anvil asked for, no last renewal kept', () => {
    // (K11's kept last renewal: the elytra at 51 with penalty 31, 30 trips left, an anvil 3 off)
    const base: ElytraUpkeepInput = { piece: { name: 'elytra', left: 51, max: 432, repairCost: 31, enchants: [M, U3] }, spares: [], trips: 30, blocks: 240, toolWearLimit: TW, anvil: { distance: 3 }, levels: 50, membranes: { loose: 0, boxes: 0, home: 4 }, mendPpm: 0 };
    expect(decideElytra(base).keep).toBeDefined();
    const d = decideElytra({ ...base, noRenew: 'kept up' });
    expect(d.best.kind).not.toBe('renew');
    expect(d.options.find((x) => x.kind === 'renew')?.refused).toBe('kept up');
    expect(d.keep).toBeUndefined();
    // no anvil: the anvil is asked for only when it would be used
    const fresh = { ...base, anvil: undefined, piece: { ...base.piece, repairCost: 0 } };
    expect(decideElytra(fresh).ask).toBeDefined();
    expect(decideElytra({ ...fresh, noRenew: 'kept up' }).ask).toBeUndefined();
  });

  it('a typed `!repair` on a Mending elytra under half kept up by autoMend: refused with what mends it; `anyway` renews it', async () => {
    const mem = (): Slots => { const s = empty(); s[3] = item('phantom_membrane', { count: 4 }); return s; };
    const w = world({ slots: mem(), worn: real(100), settings: { autoMend: true } });
    const ask = parseRepairArgs(['elytra']);
    if (ask === 'status' || 'error' in ask) throw new Error('parse');
    const r = await new RepairController(w.d).fromAnywhere(ask);
    expect(r).toMatchObject({ ok: false, reason: 'refused' });
    expect(repairLines(r)[0]).toMatch(/^repair: the elytra has Mending and 100\/432 uses, and autoMend keeps it up: mend it rather than renew it/);
    expect(w.calls).toEqual([]);
    const anyway = parseRepairArgs(['elytra', 'anyway']);
    if (anyway === 'status' || 'error' in anyway) throw new Error('parse');
    expect(await new RepairController(w.d).fromAnywhere(anyway)).toMatchObject({ ok: true });
    // nothing keeps it up: renewed as before (under half)
    const off = world({ slots: mem(), worn: real(100) });
    expect(await new RepairController(off.d).fromAnywhere(ask)).toMatchObject({ ok: true });
    // the status offer says the same
    expect(renewOffer({ name: 'elytra', left: 100, max: 432, repairCost: 0, enchants: [M, U3] }, 'autoMend')).toMatch(/^Mending mends it \(!mend elytra\); !repair elytra anyway renews it/);
  });
});

describe('the spare pass (repairSpares)', () => {
  it('the setting: off by default, in the flight group; off, the chore leaves the spares alone', () => {
    expect(SETTING_DEFS.repairSpares.default).toBe(false);
    expect(SETTING_GROUPS.find(([g]) => g === 'flight')![1]).toContain('repairSpares');
    const w = world({ homeEly: [ely(58)], membranes: 8, settings: { repairSpares: false } });
    expect(new RepairController(w.d).chore.wants()).toBe(false);
  });

  it('a worn spare at home renewed with membranes at the anvil by home and put back, its line with the cost (before: never)', async () => {
    const w = world({ worn: real(432), homeEly: [ely(58)], membranes: 8 });
    expect(planSpare(w.d).plan).toMatchObject({ kind: 'membranes', spare: { left: 58, where: 'home' }, op: { units: 4, cost: 4 } });
    const c = new RepairController(w.d);
    w.d.processes.tick();
    await vi.waitFor(() => expect(c.chore.lastSpare).toBeDefined());
    expect(c.chore.lastSpare).toMatchObject({ ok: true });
    expect(w.calls).toEqual(['take elytra 58', 'fetch 4 phantom_membrane', 'anvil 9 with 4', 'park 9']);
    expect(w.said).toEqual(['renewed a spare elytra: 58 -> 432/432 with 4 phantom membranes for 4 levels (5 renewals left); back in the chests at home']);
    expect(w.homeEly).toEqual([expect.objectContaining({ name: 'elytra', damage: 0, repairCost: 1 })]);
    expect(w.level()).toBe(26);
    expect(w.armour[1]).toMatchObject({ damage: 0, enchants: [M, U3] }); // the real one untouched
  });

  it('never a Mending spare, a parked one, or one whose wear is not known', () => {
    expect(planSpare(world({ homeEly: [real(58)], membranes: 8 }).d)).toEqual({ why: 'no worn spare elytra' });
    expect(planSpare(world({ parked: [ely(58)], membranes: 8 }).d)).toEqual({ why: 'no worn spare elytra' });
    const unknown: ElytraState = { spares: [], home: 1, homeInReach: true };
    expect(wornSpares(unknown, TW)).toEqual([]);
  });

  it('two plain worn spares and no membranes: joined in the crafting grid, no levels (58 + 40 -> 119, measured on BDS)', async () => {
    const s = empty();
    s[10] = ely(58);
    s[11] = ely(40);
    const w = world({ slots: s, worn: real(432) });
    const p = planSpare(w.d);
    expect(p.plan).toMatchObject({ kind: 'grid', a: { left: 40 }, b: { left: 58 }, left: 119 });
    const r = await new SpareJob(p.plan!, new Set()).run(w.d, never);
    expect(r).toMatchObject({ ok: true, line: 'joined two worn spare elytras (40 and 58/432) in the crafting grid: one at 119/432, no levels' });
    expect(w.calls).toEqual(['grid 11 10']);
    // both at home: taken, joined, the one put back
    const h = world({ worn: real(432), homeEly: [ely(58), ely(40)] });
    const r2 = await new SpareJob(planSpare(h.d).plan!, new Set()).run(h.d, never);
    expect(r2.line).toBe('joined two worn spare elytras (40 and 58/432) in the crafting grid: one at 119/432, no levels; back in the chests at home');
    expect(h.calls).toEqual(['take elytra 40', 'take elytra 58', 'grid 9 10', 'park 9']);
    expect(h.homeEly).toEqual([expect.objectContaining({ damage: 432 - 119 })]);
  });

  it('an enchanted spare is never joined in the grid (it keeps no enchantment)', () => {
    const s = empty();
    s[10] = ely(58, { enchants: [U3] });
    s[11] = ely(40);
    expect(planSpare(world({ slots: s, worn: real(432) }).d)).toEqual({ why: 'no phantom membranes (carried, boxed or at home)' });
  });

  it('no anvil: the line said once, nothing moved', () => {
    const w = world({ worn: real(432), homeEly: [ely(58)], membranes: 8, anvil: false });
    const c = new RepairController(w.d);
    expect(c.chore.wants()).toBe(false);
    expect(w.said).toEqual(['an anvil within 24 blocks of home would let me renew the spare elytra (58/432: 4 phantom membranes, 4 levels)']);
    expect(c.chore.lastWhy).toMatch(/^spares: no anvil within 24 blocks/);
    w.clock.now += 11 * 60_000;
    expect(c.chore.wants()).toBe(false);
    expect(w.said).toHaveLength(1);
    expect(w.calls).toEqual([]);
  });

  it('a pass cut after the take puts the spare back on its next turn', async () => {
    const w = world({ worn: real(432), homeEly: [ely(58)], membranes: 8 });
    const home = new Set<number>();
    let cut = false;
    const job = new SpareJob(planSpare(w.d).plan!, home);
    const d = { ...w.d, spareFromHome: async (a: (st: ItemStack) => boolean, c: () => boolean) => {
      const r = await w.d.spareFromHome!(a, c);
      cut = true;
      return r;
    } };
    expect(await job.run(d, () => cut)).toMatchObject({ reason: 'interrupted' });
    expect([...home]).toEqual([9]);
    const back = await new SpareJob({ kind: 'return', slots: [...home] }, home).run(w.d, never);
    expect(back).toMatchObject({ ok: true, line: 'put 1 spare elytra back in the chests at home' });
    expect(w.homeEly).toHaveLength(1);
    expect(home.size).toBe(0);
  });
});

// Track RP1 (Realm check 22): the repair chore's faults. F1: drowned penned in water under the home floor (3 to 6 blocks
// below, no way out) held the chore off for good and cut a pass 4 to 5 blocks short of the chest: the chore now counts a
// hostile as the mend chore does (tasks/mend-threat.ts choreThreat: a way to the bot, or a shooter with a line). F2: a
// planned pass outlived `repairSpares off` and `!stop`. F3: a pass refused out of reach waited 10 minutes and said `no worn
// spare elytra`. F5: `!repair elytra` on a full Mending elytra offered to mend 0 points. F8: `!elytra status` in the Nether
// left out the spares at home (the chest memory is per dimension).
describe('Track RP1: the repair chore (RC22)', () => {
  const src = (p: string): string => readFileSync(new URL(`../../src/${p}`, import.meta.url), 'utf8');
  /** A pass started and held at the take out of the chest (the walk there), until `free` is called. */
  const held = (o: Parameters<typeof world>[0] = {}) => {
    const w = world({ worn: real(432), homeEly: [ely(58)], membranes: 8, ...o });
    let free: (r: { got: number }) => void = () => undefined;
    const base = { ...w.d };
    w.d.spareFromHome = (accept, cancelled) => {
      w.calls.push('take asked');
      return new Promise((res) => {
        free = (r) => (r.got > 0 ? void base.spareFromHome!(accept, cancelled).then(res) : res(r));
      });
    };
    const c = new RepairController(w.d);
    return { w, c, free: (r: { got: number }) => free(r) };
  };

  it('F1: the chore is wired to the mend chore\'s rule (a way to the bot, or a shooter with a line), no longer to any hostile within 16', () => {
    const s = src('chat/commands-repair.ts');
    expect(s).toMatch(/threat: choreThreatOf\(threatDeps, \(\) => mobility\.loop\.state\.pos, REPAIR_THREAT\)/);
    expect(s).not.toMatch(/classify\(e\.type\) !== 'hostile'/);
    // the Realm's home: three drowned in water under the floor 3 to 6 blocks below, the floor between (no line), no way out
    const floor = { boxes: [{}], top: 1, leaves: false };
    const grid = { stand: () => undefined, cls: (_x: number, y: number) => (y === 63 ? (floor as never) : undefined) };
    const me = { x: 0.5, y: 64, z: 0.5 };
    const ents = [mob(31n, 'minecraft:drowned', { x: 0.5, y: 60, z: 2.5 }), mob(32n, 'minecraft:drowned', { x: 2.5, y: 59, z: 3.5 }), mob(33n, 'minecraft:drowned', { x: -2.5, y: 61, z: 1.5 })];
    const map = new Map(ents.map((e) => [e.runtimeId, e]));
    const mobs = new MobTracker(new FakeSource(), { entities: () => map, selfRuntimeId: () => 0n, selfPos: () => me });
    const none = { lookup: () => ({ ok: false as const, reason: 'no path' }), peek: () => undefined };
    const d: HoldThreatDeps = { entities: () => map, mobs, grid: () => grid, path: () => none };
    expect(nearHostile(d, me, 16)).toMatch(/^a drowned/); // (the old rule)
    expect(choreThreat(d, me, 16)).toBeUndefined();
    // a husk 9 off on open ground with a way holds it off
    const husk = mob(34n, 'minecraft:husk', { x: 0.5, y: 64, z: -8.5 });
    map.set(husk.runtimeId, husk);
    const way: HoldThreatDeps = { ...d, path: () => ({ lookup: (e: EntityInfo) => (e.runtimeId === 34n ? { ok: true as const, blocks: 9 } : { ok: false as const, reason: 'no path' }), peek: () => undefined }) };
    expect(choreThreat(way, me, 16)?.why).toMatch(/^a husk 9 blocks off with a way to me/);
  });

  it('F1: a hostile whose way is not known yet holds the start back, not a pass under way; one with a way stops both (before: any one cut the pass)', async () => {
    let t: ReturnType<RepairDeps['threat']> = { why: 'a husk 9 blocks off with a way to me (9 path blocks)', pending: false };
    const { w, c } = held({ threat: () => t });
    expect(c.chore.running).toBe(false);
    // (Track RF24: said under repairSpares, the work due being a worn spare's)
    expect(c.chore.spareWhy).toBe('not now: a husk 9 blocks off with a way to me (9 path blocks)');
    t = { why: 'a drowned 12 blocks off, its way to me not known yet', pending: true };
    w.clock.now += 1000;
    w.d.processes.tick();
    expect(c.chore.running).toBe(false);
    t = undefined;
    w.clock.now += 1000;
    w.d.processes.tick();
    await vi.waitFor(() => expect(w.calls).toContain('take asked'));
    expect(c.chore.running).toBe(true);
    // under way: a probe still running goes on (the drowned under the floor, probed again as the bot walks) ...
    t = { why: 'a drowned 12 blocks off, its way to me not known yet', pending: true };
    expect(c.chore.wants()).toBe(true);
    // ... a hostile with a way (or a plain line) stops it
    t = { why: 'a husk 9 blocks off with a way to me (9 path blocks)', pending: false };
    expect(c.chore.wants()).toBe(false);
    t = 'a zombie 3 blocks off';
    expect(c.chore.wants()).toBe(false);
  });

  it('F2: `repairSpares off` drops the pass under way (before: it went on)', async () => {
    const { w, c } = held();
    await vi.waitFor(() => expect(w.calls).toContain('take asked'));
    expect(c.chore.running).toBe(true);
    w.settings.repairSpares = false;
    w.clock.now += 1000;
    w.d.processes.tick();
    expect(c.chore.running).toBe(false);
    expect(w.calls).toContain('cancel');
    w.clock.now += 60_000;
    w.d.processes.tick();
    expect(c.chore.running).toBe(false);
  });

  it('F2: `!stop` drops the planned pass; the next look plans afresh with every check (before: it ran after the quiet, 41 blocks from home)', async () => {
    const { w, c, free } = held();
    await vi.waitFor(() => expect(w.calls).toContain('take asked'));
    w.d.processes.quiet();
    free({ got: 0 }); // (the take answers after the stop: cut)
    await Promise.resolve();
    w.d.processes.unhold(); // (the quiet over: `!resume`, or 5 minutes)
    expect(c.chore.wants()).toBe(false);
    expect(c.chore.running).toBe(false);
  });

  it('F3: a spare at home out of reach is said so, and looked at again soon (before: `no worn spare elytra` and 10 minutes)', async () => {
    let reach = true;
    let t: ReturnType<RepairDeps['threat']> = undefined;
    const { w, c, free } = held({ inReach: () => reach, threat: () => t });
    await vi.waitFor(() => expect(w.calls).toContain('take asked'));
    // cut by a hostile with a way on the walk to the chest, then far from the chests when the pass is planned again
    t = 'a zombie 3 blocks off';
    w.clock.now += 1000;
    w.d.processes.tick();
    free({ got: 0 });
    await vi.waitFor(() => expect(w.calls).toContain('cancel'));
    expect(c.chore.running).toBe(true); // (planned still: taken up again on its next turn)
    reach = false;
    t = undefined;
    expect(planSpare(w.d)).toMatchObject({ why: 'the worn spare elytra at home (58/432) is out of reach' });
    w.clock.now += 1000;
    w.d.processes.tick();
    await vi.waitFor(() => expect(c.chore.lastSpare).toBeDefined());
    expect(c.chore.lastWhy).toBe('spares: the worn spare elytra at home (58/432) is out of reach');
    expect(c.chore.nextTry - w.clock.now).toBeLessThanOrEqual(1000);
    expect(c.statusLine()).toMatch(/autoRepair off(, next look in 1 s)? \(spares: the worn spare elytra at home \(58\/432\) is out of reach\)(; | \| )repairSpares on: worn spares 58\/432 at home \(out of reach\)/);
    // back in reach: the look plans it at once, the old reason gone
    w.clock.now += 500;
    w.d.processes.tick(); // (the chore lets the body go between looks)
    reach = true;
    w.clock.now += 500;
    w.d.processes.tick();
    await vi.waitFor(() => expect(w.calls.filter((x) => x === 'take asked')).toHaveLength(2));
    expect(c.chore.lastWhy).toBe('');
  });

  it('F5: `!repair elytra` on a full Mending elytra says it needs nothing, and what keeps it up (before: mend 0 points, or spend the last renewal)', async () => {
    const ask = parseRepairArgs(['elytra']);
    if (ask === 'status' || 'error' in ask) throw new Error('parse');
    const on = world({ worn: real(432, 31), settings: { autoMend: true } });
    expect(repairLines(await new RepairController(on.d).fromAnywhere(ask))).toEqual(['repair: the elytra has Mending and 432/432 uses: it needs nothing (autoMend keeps it up)']);
    const off = world({ worn: real(432) });
    expect(repairLines(await new RepairController(off.d).fromAnywhere(ask))).toEqual(['repair: the elytra has Mending and 432/432 uses: it needs nothing']);
    expect(on.calls).toEqual([]);
    // short of full, as before
    const worn = world({ worn: real(300, 31), settings: { autoMend: true } });
    expect(repairLines(await new RepairController(worn.d).fromAnywhere(ask))[0]).toMatch(/^repair: the elytra has Mending and 300\/432 uses: mend it rather than renew it/);
  });

  it('F8: the overworld home\'s chests are read from the Nether (before: the memory of the dimension the bot is in)', async () => {
    let dim = 0;
    const memory = new ChestMemory({ dimension: () => dim });
    const h = fakeHome({ containers: { '3,0,0': { kind: 'chest', items: [ely(58)] } }, inv: [], memory });
    await h.logistics.scan(never);
    dim = 1;
    expect(h.logistics.records()).toEqual([]);
    const recs = h.logistics.homeRecords(1);
    expect(recs.map((r) => r.elytra)).toEqual([[{ left: 58 }]]);
    expect(h.logistics.homeRecords(0)).toEqual([]); // (in the overworld: the records as before, here the Nether's memory)
    dim = 0;
    expect(h.logistics.homeRecords(0)).toEqual(h.logistics.records());
    // `!elytra status` reads them: `58 at home (out of reach)` from the Nether
    expect(src('chat/commands-elytra.ts')).toMatch(/logistics\?\.homeRecords\(dim\)/);
    expect(elytraLine({ spares: [], home: 1, homeInReach: false, homeKnown: [{ left: 58 }] }, TW)).toBe(`no elytra; ${NO_SPARE}; 58 at home (out of reach)`);
  });
});
