// Track K10 (decision 0121 addendum 2, docs/flight.md "Renewing an elytra at an anvil" and "Upkeep by time"): the repair
// from wherever the bot is (tasks/process/repair.ts RepairController.fromAnywhere, findAnvil), a remembered spare at home
// that is not there or does not fit (skills/supply/elytra.ts HomeElytraMiss, skills/supply/supply.ts), the short case said
// plainly, the upkeep held to its price, the anvils in the world cache's marks.
import { describe, expect, it } from 'vitest';
import { pieceOf } from '../../../src/skills/items/anvil.ts';
import { UPKEEP } from '../../../src/skills/items/upkeep.ts';
import { HomeElytraMiss, homeNoneWhy } from '../../../src/skills/supply/elytra.ts';
import { BoxOps } from '../../../src/skills/supply/boxes.ts';
import { Supply } from '../../../src/skills/supply/supply.ts';
import type { ElytraState } from '../../../src/skills/supply/elytra.ts';
import { ProcessManager } from '../../../src/tasks/process/manager.ts';
import { ANVIL_NEAR, findAnvil, noAnvilWhy, overLine, RepairController, RepairJob, repairLines, type RepairDeps, type UpkeepUse } from '../../../src/tasks/process/repair.ts';
import { isInteresting } from '../../../src/world/cache/classes.ts';
import type { ItemStack, Vec3 } from '../../../src/world/types.ts';
import { fakeHome, item as homeItem, nbt } from './home-fakes.ts';

const M = { id: 26, lvl: 1 };
const U3 = { id: 17, lvl: 3 };
type Slots = (ItemStack | null)[];
const item = (name: string, o: Partial<ItemStack> = {}): ItemStack => ({ name, networkId: 1, count: 1, metadata: 0, ...o });
const elyItem = (left: number, o: Partial<ItemStack> = {}): ItemStack => item('elytra', { damage: 432 - left, enchants: [M, U3], ...o });
const empty = (): Slots => Array.from({ length: 36 }, () => null);
const HOME = { x: 0, y: 64, z: 0 };

/**
 * A bot `at` a point, home at HOME (the chests at home in reach within 24 blocks of it), anvils at `anvils` (found within
 * a radius of the origin asked), phantom membranes `boxed` in the chests at home (the storage index counts boxed ones),
 * the trip home moving the bot there.
 */
function world(o: { slots: Slots; worn?: ItemStack | null; at: Vec3; anvils?: Vec3[]; home?: number; homeElytra?: number; level?: number; settings?: Record<string, unknown>; loaded?: boolean; travelOk?: boolean }) {
  const slots = o.slots;
  const armour: (ItemStack | null)[] = [null, o.worn ?? null, null, null];
  const calls: string[] = [];
  const said: string[] = [];
  const clock = { now: 1_000_000 };
  const pos = { ...o.at };
  let home = o.home ?? 0;
  let homeElytra = o.homeElytra ?? 0;
  let level = o.level ?? 30;
  // (decision 0121 addendum 6: with autoMend or mendOnTheWay on a Mending elytra is mended, never renewed unasked; these
  // cases are about the renewal itself: nothing mends it here, test/unit/el1.test.ts has the cases with a source on)
  const settings: Record<string, unknown> = { toolWearLimit: 10, mendAt: 10, autoRepair: false, autoMend: false, autoFly: true, flyMin: 100, ...o.settings };
  const reach = (): boolean => Math.hypot(pos.x - HOME.x, pos.z - HOME.z) <= 24;
  const count = (names: readonly string[]): number => slots.reduce((a, s) => a + (s && names.includes(s.name) ? s.count : 0), 0);
  const elytraState = (): ElytraState => {
    const back = armour[1];
    const left = (s: ItemStack): number => 432 - (s.damage ?? 0);
    const mend = (s: ItemStack): boolean => (s.enchants ?? []).some((e) => e.id === 26);
    const carried = slots.map((s, i) => ({ s, i })).filter((x) => x.s?.name === 'elytra');
    const current = back ? { source: 'back' as const, left: left(back), mending: mend(back), unbreaking: 3 } : carried[0] ? { source: 'kit' as const, slot: carried[0].i, left: left(carried[0].s!), mending: mend(carried[0].s!), unbreaking: 3 } : undefined;
    const spares = carried.slice(back ? 0 : 1).map((x) => ({ source: 'loose' as const, slot: x.i, left: left(x.s!), mending: mend(x.s!) }));
    return { ...(current ? { current } : {}), spares, home: homeElytra, homeInReach: homeElytra > 0 && reach() };
  };
  const d: RepairDeps = {
    processes: new ProcessManager(),
    settings: { get: ((k: string) => settings[k]) as never },
    inventory: { slots, window: (id) => (id === 120 ? { slots: armour } : undefined) },
    elytra: elytraState,
    level: () => level,
    position: () => ({ ...pos }),
    home: () => HOME,
    anvils: (origin, radius) => (o.anvils ?? []).filter((a) => Math.hypot(a.x + 0.5 - origin.x, a.y + 0.5 - origin.y, a.z + 0.5 - origin.z) <= radius).sort((a, b) => Math.hypot(a.x - origin.x, a.z - origin.z) - Math.hypot(b.x - origin.x, b.z - origin.z)),
    available: (names) => ({ loose: count(names), boxes: 0, home, homeInReach: home > 0 && reach() }),
    homeInReach: reach,
    loaded: (p, r) => o.loaded ?? Math.hypot(p.x - pos.x, p.z - pos.z) + r < 160,
    fetch: (names, n, f) => {
      calls.push(`fetch ${n} ${names.join(',')}${f.home && reach() ? ' (home)' : ''}`);
      const got = f.home && reach() ? Math.min(n, home) : 0;
      home -= got;
      const free = slots.findIndex((s, i) => i >= 9 && !s);
      if (got > 0) slots[free] = item(names[0]!, { count: got });
      return Promise.resolve({ loose: count(names), ...(got > 0 ? {} : { why: 'not at home' }) });
    },
    elytraFromHome: () => {
      calls.push('elytra from home');
      homeElytra = 0; // the chest read: none there (the memory corrected by the read)
      return Promise.resolve({ got: 0, why: 'the chests at home gave none (fewer there than remembered)' });
    },
    walkTo: (p) => {
      calls.push(`walk ${p.x} ${p.y} ${p.z}`);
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
      use: (at, u, predict) => {
        calls.push(`use ${at.x} ${at.y} ${at.z} input ${u.input} material ${u.material?.slot}x${u.material?.count}`);
        const t = slots[u.input]!;
        const before = level;
        const m = slots[u.material!.slot]!;
        slots[u.material!.slot] = m.count > u.material!.count ? { ...m, count: m.count - u.material!.count } : null;
        slots[u.input] = predict(t);
        level -= pieceOf(t) ? 4 : 0;
        return Promise.resolve({ ok: true, slot: u.input, levelsBefore: before, levelsAfter: level, item: slots[u.input] });
      },
    },
    wear: (from) => {
      calls.push(`wear ${from}`);
      armour[1] = slots[from]!;
      slots[from] = null;
      return Promise.resolve({ ok: true });
    },
    travel: (to) => {
      calls.push(`travel ${to.x} ${to.y} ${to.z}`);
      clock.now += 52_000;
      if (o.travelOk === false) return Promise.resolve({ ok: false, why: 'no path' });
      Object.assign(pos, { x: to.x + 0.5, y: to.y, z: to.z + 0.5 });
      return Promise.resolve({ ok: true });
    },
    isDay: () => true,
    threat: () => undefined,
    cancel: () => calls.push('cancel'),
    idle: () => false,
    say: (l) => said.push(l),
    now: () => clock.now,
  };
  return { d, calls, said, slots, armour, settings, clock, pos };
}

describe('`!repair` from away (Track K10, point 1): the membranes in a box in a home barrel', () => {
  // the live case: 197 blocks from home, the elytra at 54 uses (Mending, Unbreaking III), 4 membranes boxed at home, an anvil 4 blocks from home
  const anvil = { x: -2, y: 64, z: -3 };
  const away = { x: -20, y: 64, z: 196 };

  it('the job ends asking for the trip home first, nothing moved (before: `no phantom membrane ... in reach`)', async () => {
    const w = world({ slots: empty(), worn: elyItem(54), at: away, anvils: [anvil], home: 4 });
    const r = await new RepairJob({ item: 'elytra', trip: true }).run(w.d, () => false);
    expect(r).toMatchObject({ ok: false, reason: 'travel', travel: { to: HOME, why: '4 phantom membranes in the chests at home and the anvil at -2 64 -3 by home' } });
    expect(Math.round(r.travel!.blocks)).toBe(197);
    expect(w.calls).toEqual([]);
    // the chore and the upkeep never travel: a job without `trip` counts the chests at home in reach only
    const stay = await new RepairJob({ item: 'elytra' }).run(w.d, () => false);
    expect(stay).toMatchObject({ ok: false, reason: 'refused' });
    expect(stay.why).toMatch(/^no phantom membranes and no second elytra/);
  });

  it('fromAnywhere: the trip said with its price, made, then fetched at home and renewed at the anvil by home', async () => {
    const w = world({ slots: empty(), worn: elyItem(54), at: away, anvils: [anvil], home: 4 });
    const c = new RepairController(w.d);
    const lines: string[] = [];
    const r = await c.fromAnywhere({ item: 'elytra' }, (l) => lines.push(l));
    expect(lines).toEqual(['repair: going home first (197 blocks, about 52 s walked: the elytra does not cover it) for 4 phantom membranes in the chests at home and the anvil at -2 64 -3 by home']);
    expect(w.calls).toEqual(['travel 0 64 0', 'fetch 4 phantom_membrane (home)', 'walk -2 64 -3', 'takeOff 10', 'use -2 64 -3 input 10 material 9x4', 'wear 10']);
    expect(r).toMatchObject({ ok: true, reason: 'done', trips: ['went home first (197 blocks in 52 s)'] });
    expect(w.armour[1]).toMatchObject({ name: 'elytra', damage: 0 });
    expect(repairLines(r).join(' | ')).toContain('went home first (197 blocks in 52 s)');
    expect(c.traveling).toBe(false);
  });

  it('a trip that fails is said, and nothing else is done; a second trip is never asked for', async () => {
    const w = world({ slots: empty(), worn: elyItem(54), at: away, anvils: [anvil], home: 4, travelOk: false });
    const r = await new RepairController(w.d).fromAnywhere({ item: 'elytra' });
    expect(r).toMatchObject({ ok: false, reason: 'failed', why: 'could not get home for the repair: no path' });
    expect(w.calls).toEqual(['travel 0 64 0']);
  });

  it('the trip priced flown when the elytra at hand covers it', () => {
    const w = world({ slots: empty(), worn: elyItem(400), at: away, anvils: [anvil], home: 4, settings: { flyMin: 200 } });
    expect(new RepairController(w.d).tripPrice(197)).toBe(`about ${Math.round(197 / UPKEEP.walkBps)} s walked`); // (within flyMin 200: walked anyway)
    w.settings.flyMin = 100;
    expect(new RepairController(w.d).tripPrice(197)).toMatch(/^about \d+ s flown$/);
    w.settings.autoFly = false;
    expect(new RepairController(w.d).tripPrice(197)).toBe(`about ${Math.round(197 / UPKEEP.walkBps)} s walked`);
  });

  it('the takeoff hint agrees with `!repair` from away: the membranes at home count', () => {
    const w = world({ slots: empty(), worn: elyItem(54), at: away, anvils: [anvil], home: 4 });
    expect(new RepairController(w.d).tripHint({ distance: 198 })).toBe('; !repair renews it at an anvil (4 phantom membranes, 4 levels: 432/432)');
  });
});

describe('the anvil by home (Track K10, point 2)', () => {
  const anvil = { x: -2, y: 64, z: -3 };

  it('39 blocks from the anvil beside home with the membranes carried: walked to it (before: `no anvil within 24 blocks`)', async () => {
    const slots = empty();
    slots[3] = item('phantom_membrane', { count: 4 });
    const w = world({ slots, worn: elyItem(54), at: { x: 36.5, y: 64, z: -1.5 }, anvils: [anvil] });
    expect(findAnvil(w.d)).toMatchObject({ at: anvil, where: 'home' });
    const r = await new RepairController(w.d).fromAnywhere({ item: 'elytra' });
    expect(r).toMatchObject({ ok: true, reason: 'done' });
    expect(w.calls[0]).toBe('walk -2 64 -3');
    expect(w.calls).not.toContain('travel 0 64 0');
  });

  it('far from home with the membranes carried: the trip home for the anvil there', async () => {
    const slots = empty();
    slots[3] = item('phantom_membrane', { count: 4 });
    const w = world({ slots, worn: elyItem(54), at: { x: 0.5, y: 64, z: 150 }, anvils: [anvil] });
    const r = await new RepairJob({ item: 'elytra', trip: true }).run(w.d, () => false);
    expect(r).toMatchObject({ reason: 'travel', travel: { why: 'the anvil at -2 64 -3 by home' } });
  });

  it('the order: the one here, else by home, else one seen or remembered within 48; the means at home: by home first', () => {
    const here = { x: 100, y: 64, z: 5 };
    const w = world({ slots: empty(), at: { x: 100.5, y: 64, z: 0.5 }, anvils: [anvil, here] });
    expect(findAnvil(w.d)).toMatchObject({ at: here, where: 'here' });
    expect(findAnvil(w.d, { homeFirst: true })).toMatchObject({ at: anvil, where: 'home' });
    const seen = { x: 140, y: 64, z: 0 };
    const w2 = world({ slots: empty(), at: { x: 100.5, y: 64, z: 0.5 }, anvils: [seen] });
    expect(findAnvil(w2.d)).toMatchObject({ at: seen, where: 'seen' });
    expect(findAnvil(w2.d, { seen: false })).toBeUndefined();
    expect(noAnvilWhy(true)).toBe(`no anvil within ${ANVIL_NEAR} blocks of me or of home, nor one I remember within 48 blocks (I never place one)`);
  });

  it('none known and home out of sight: the trip home looks there (the membranes there too)', async () => {
    const w = world({ slots: empty(), worn: elyItem(54), at: { x: 0.5, y: 64, z: 400 }, home: 4, loaded: false });
    const r = await new RepairJob({ item: 'elytra', trip: true }).run(w.d, () => false);
    expect(r).toMatchObject({ reason: 'travel', travel: { why: '4 phantom membranes in the chests at home, and an anvil looked for by home (home is out of sight)' } });
  });

  it('the anvils are remembered by the world cache (the marks of columns not loaded)', () => {
    for (const n of ['anvil', 'chipped_anvil', 'damaged_anvil']) expect(isInteresting(n)).toBe(true);
  });

  it('the chore counts the anvil by home and prices the walk to it', () => {
    const slots = empty();
    slots[3] = item('phantom_membrane', { count: 4 });
    // (an elytra without Mending at 20 uses: under ELYTRA_LOW_USES over its worn limit)
    const w = world({ slots, worn: elyItem(20, { enchants: [U3] }), at: { x: 10.5, y: 64, z: 0.5 }, anvils: [{ x: -20, y: 64, z: 0 }], settings: { autoRepair: true } });
    expect(new RepairController(w.d).chore.reason()).toBeUndefined(); // (before: `no anvil within 24 blocks`)
  });
});

describe('a remembered spare at home that is not there (Track K10, point 3)', () => {
  it('the combine: said truthfully, the next way chosen and said plainly (get more phantom membranes)', async () => {
    const w = world({ slots: empty(), worn: elyItem(54), at: { x: 2.5, y: 64, z: 0.5 }, anvils: [{ x: -2, y: 64, z: -3 }], homeElytra: 1 });
    const r = await new RepairJob({ item: 'elytra' }).run(w.d, () => false);
    expect(w.calls).toEqual(['elytra from home']);
    expect(r.why).toBe('no phantom membranes and no second elytra to combine with (carried, boxed or in the chests at home): get more phantom membranes, or give me a second elytra; the elytra I remembered at home was not there');
    expect(repairLines(r)).toHaveLength(1);
    expect(repairLines(r)[0]!.length).toBeLessThanOrEqual(256);
    // the memory corrected: the next !repair does not look there again
    await new RepairJob({ item: 'elytra' }).run(w.d, () => false);
    expect(w.calls).toEqual(['elytra from home']);
  });

  it('the stock rule: a count at home a pass took none of is not counted again until it changes; said once', () => {
    const m = new HomeElytraMiss();
    expect(m.count(1)).toBe(1);
    m.note(1, homeNoneWhy([{ left: 54 }], 'the chests at home gave none'));
    expect(m.why).toBe('the 1 there: 54/432, none better than the one at hand for it');
    expect(m.count(1)).toBe(0);
    expect(m.count(1)).toBe(0);
    expect(m.count(2)).toBe(2); // an elytra stored: counted again
    m.note(0, 'the chests at home gave none (fewer there than remembered)'); // the read corrected the memory itself
    expect(m.count(0)).toBe(0);
    expect(m.why).toBeUndefined();
    expect(homeNoneWhy([], undefined)).toBe('the chests at home gave none');
  });

  it('the supply says why the chests gave none as it is: fewer there, or there but none fits (before: always `fewer there than remembered`)', async () => {
    const h = fakeHome({ containers: { '3,0,0': { kind: 'chest', items: [homeItem('elytra', 1)] } }, inv: [] });
    await h.logistics.scan(() => false);
    const ops = new BoxOps({ skills: h.logistics.skillsForBoxes(), inventory: h.inventory, blockAt: h.blockAt, position: h.position, keepName: () => 'bot_loot', selectHotbar: h.select, label: 'supply' });
    const s = new Supply({ ops, inventory: h.inventory, keepName: () => 'bot_loot', records: () => h.logistics.records(), withdraw: (c, req) => h.logistics.withdraw(c, req) });
    const r = await s.ensure('elytra', 1, { home: true, boxes: false, pick: { accept: () => false } });
    expect(r).toMatchObject({ ok: false, fromHome: 0 });
    expect(r.reason).toBe('the chests at home gave none (the 1 there does not fit)');
    expect(s.available('elytra').home).toBe(1); // (still there: the memory is right)
    h.boxes.get('3,0,0')!.slots[0] = null;
    const r2 = await s.ensure('elytra', 1, { home: true, boxes: false });
    expect(r2.reason).toBe('the chests at home gave none (fewer there than remembered)');
  });
});

describe('a box at home holding no more than the want (Track K10, point 1 on a test server)', () => {
  it('the box comes along whole and its membranes are made loose (before: 0 loose, `fewer there than remembered`)', async () => {
    const h = fakeHome({ containers: { '3,0,0': { kind: 'barrel', items: [homeItem('undyed_shulker_box', 1)], raws: [nbt([{ name: 'phantom_membrane', count: 4 }])] } }, inv: [] });
    await h.logistics.scan(() => false);
    const ops = new BoxOps({ skills: h.logistics.skillsForBoxes(), inventory: h.inventory, blockAt: h.blockAt, position: h.position, keepName: () => 'bot_loot', selectHotbar: h.select, label: 'supply' });
    const s = new Supply({ ops, inventory: h.inventory, keepName: () => 'bot_loot', records: () => h.logistics.records(), withdraw: (c, req) => h.logistics.withdraw(c, req) });
    expect(s.available('phantom_membrane').home).toBe(4);
    const r = await s.ensure('phantom_membrane', 4, { home: true });
    expect(r).toMatchObject({ ok: true, loose: 4, fromHome: 4, fromBoxes: 0 });
    expect(r.reason).toBeUndefined();
  });
});

describe('the short case said plainly (Track K10)', () => {
  it('fewer membranes than a full renewal: renewed with those, and what would fill it said', async () => {
    const slots = empty();
    slots[3] = item('phantom_membrane', { count: 2 });
    const w = world({ slots, worn: elyItem(54), at: { x: 2.5, y: 64, z: 0.5 }, anvils: [{ x: 2, y: 64, z: 1 }] });
    const r = await new RepairJob({ item: 'elytra' }).run(w.d, () => false);
    expect(r).toMatchObject({ ok: true, op: { units: 2 } });
    expect(repairLines(r).join(' | ')).toMatch(/2 more phantom membranes would fill it: get more phantom membranes/);
  });

  it('`!repair membranes` with none: get more phantom membranes', async () => {
    const w = world({ slots: empty(), worn: elyItem(54), at: { x: 2.5, y: 64, z: 0.5 }, anvils: [{ x: 2, y: 64, z: 1 }] });
    expect((await new RepairJob({ item: 'elytra', mode: 'membranes' }).run(w.d, () => false)).why).toBe('no phantom membranes carried, boxed or in the chests at home: get more phantom membranes');
  });
});

describe('the upkeep never holds a build longer than it priced (Track K10)', () => {
  const trips: UpkeepUse = { job: 'this build', trips: { count: 20, blocks: 216 } };

  it('a walk to the anvil that runs past twice its price and UPKEEP.overrunS: given up, said, the build goes on', async () => {
    const slots = empty();
    slots[3] = item('phantom_membrane', { count: 4 });
    // (decision 0121 addendum 6: the upkeep renews a Mending elytra only worn, 44 or under, with nothing to mend it)
    const w = world({ slots, worn: elyItem(44), at: { x: 0.5, y: 64, z: 0.5 }, anvils: [{ x: 6, y: 64, z: 0 }], settings: { autoRepair: true } });
    w.d.walkTo = (p) => {
      w.calls.push(`walk ${p.x} ${p.y} ${p.z}`);
      w.clock.now += 120_000; // a walk that wandered for two minutes
      return Promise.resolve({ ok: true as const });
    };
    const r = await new RepairController(w.d).upkeep(trips, () => false);
    expect(w.calls).toEqual(['walk 6 64 0', 'cancel']);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatch(/^upkeep: the elytra renewal was given up after 120 s \(its stop was priced at \d+ s; walking to the anvil at 6 64 0\): this build goes on without it$/);
    expect(w.armour[1]?.damage).toBe(388); // not renewed, still worn
  });

  it('a stop within its price is done as before', async () => {
    const slots = empty();
    slots[3] = item('phantom_membrane', { count: 4 });
    const w = world({ slots, worn: elyItem(44), at: { x: 0.5, y: 64, z: 0.5 }, anvils: [{ x: 6, y: 64, z: 0 }], settings: { autoRepair: true } });
    const r = await new RepairController(w.d).upkeep(trips, () => false);
    expect(r.lines[0]).toMatch(/^upkeep: renewed the elytra with 4 phantom membranes/);
    expect(overLine('the elytra renewal', { s: 75, stopS: 21, phase: 'at the anvil' }, 'this build')).toBe('upkeep: the elytra renewal was given up after 75 s (its stop was priced at 21 s; at the anvil): this build goes on without it');
  });

  it('the chore never starts while a build (a user process) holds the bot', () => {
    const slots = empty();
    slots[3] = item('phantom_membrane', { count: 4 });
    const w = world({ slots, worn: elyItem(20, { enchants: [U3] }), at: { x: 0.5, y: 64, z: 0.5 }, anvils: [{ x: 2, y: 64, z: 0 }], settings: { autoRepair: true } });
    w.d.idle = () => true;
    expect(new RepairController(w.d).chore.reason()).toBeUndefined(); // (it would renew)
    (w.d.processes as unknown as { userProcesses: () => unknown[] }).userProcesses = () => [{ name: 'build' }];
    const c2 = new RepairController(w.d);
    expect(c2.chore.wants()).toBe(false);
    expect(c2.chore.running).toBe(false);
  });
});
