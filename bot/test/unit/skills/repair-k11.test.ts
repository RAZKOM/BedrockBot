// Track K11 (decision 0121 addendum 3, docs/flight.md "Renewals are kept for when they are needed"): an anvil renewal's
// lasting cost. The live case: `!repair elytra` at home on a Mending elytra at 235/432 renewed it with 2 membranes for 17
// levels and the prior-work penalty went 15 -> 31: one renewal left, while experience would have mended it for nothing
// that lasts. Covered: the upkeep renews an elytra only when a trip before the next decision needs it and says a last
// renewal it keeps (skills/items/upkeep.ts decideElytra, keepLine); `!repair` on a Mending piece above half is refused
// with what mends it unless `anyway` (tasks/process/repair.ts mendFirstWhy); a piece with no renewal left is said before
// anything moves (spentWhy); the last renewal's refusal says how to spend it; the status lines say the renewals left.
import { describe, expect, it } from 'vitest';
import { parseRepairArgs } from '../../../src/chat/commands-repair.ts';
import { durabilityOf } from '../../../src/health/panel/inventory.ts';
import { mendFirst, pieceOf, renewalsLeft, renewalsWord, type AnvilPiece } from '../../../src/skills/items/anvil.ts';
import { decideElytra, keepLine, UPKEEP, type ElytraUpkeepInput } from '../../../src/skills/items/upkeep.ts';
import { kitLine, readKit } from '../../../src/skills/fly/kit.ts';
import { elytraPieces, pieceLine, type ElytraState } from '../../../src/skills/supply/elytra.ts';
import { gearPieces, mendStatusLine } from '../../../src/skills/survival/mend.ts';
import { ProcessManager } from '../../../src/tasks/process/manager.ts';
import { mendHint, RepairController, RepairJob, repairLines, type RepairDeps, type UpkeepUse } from '../../../src/tasks/process/repair.ts';
import type { ItemStack, Vec3 } from '../../../src/world/types.ts';

const M = { id: 26, lvl: 1 };
const U3 = { id: 17, lvl: 3 };
type Slots = (ItemStack | null)[];
const item = (name: string, o: Partial<ItemStack> = {}): ItemStack => ({ name, networkId: 1, count: 1, metadata: 0, ...o });
/** The live elytra: Mending and Unbreaking III, `left` uses, prior-work tag `rc`. */
const elyItem = (left: number, rc = 0, o: Partial<ItemStack> = {}): ItemStack => item('elytra', { damage: 432 - left, enchants: [M, U3], ...(rc > 0 ? { repairCost: rc } : {}), ...o });
const ely = (left: number, repairCost = 0): AnvilPiece => ({ name: 'elytra', left, max: 432, repairCost, enchants: [M, U3] });
const empty = (): Slots => Array.from({ length: 36 }, () => null);
const HOME = { x: 0, y: 64, z: 0 };

/** A bot `at` a point, home at HOME (in reach within 24 blocks), anvils at `anvils`, `home` membranes in the chests at home (the K10 harness). */
function world(o: { slots: Slots; worn?: ItemStack | null; at: Vec3; anvils?: Vec3[]; home?: number; level?: number; settings?: Record<string, unknown> }) {
  const slots = o.slots;
  const armour: (ItemStack | null)[] = [null, o.worn ?? null, null, null];
  const calls: string[] = [];
  const clock = { now: 1_000_000 };
  const pos = { ...o.at };
  let home = o.home ?? 0;
  let level = o.level ?? 30;
  // (decision 0121 addendum 6: with autoMend or mendOnTheWay on a Mending elytra is mended, never renewed unasked; these
  // cases are about the renewal itself: nothing mends it here, test/unit/el1.test.ts has the cases with a source on)
  const settings: Record<string, unknown> = { toolWearLimit: 10, mendAt: 10, autoRepair: false, autoMend: false, autoFly: true, flyMin: 100, ...o.settings };
  const reach = (): boolean => Math.hypot(pos.x - HOME.x, pos.z - HOME.z) <= 24;
  const count = (names: readonly string[]): number => slots.reduce((a, s) => a + (s && names.includes(s.name) ? s.count : 0), 0);
  const elytraState = (): ElytraState => elytraPieces({ slots, window: (id) => (id === 120 ? { slots: armour } : undefined) }, [], { count: 0, inReach: false });
  const d: RepairDeps = {
    processes: new ProcessManager(),
    settings: { get: ((k: string) => settings[k]) as never },
    inventory: { slots, window: (id) => (id === 120 ? { slots: armour } : undefined) },
    elytra: elytraState,
    level: () => level,
    position: () => ({ ...pos }),
    home: () => HOME,
    anvils: (origin, radius) => (o.anvils ?? []).filter((a) => Math.hypot(a.x + 0.5 - origin.x, a.y + 0.5 - origin.y, a.z + 0.5 - origin.z) <= radius),
    available: (names) => ({ loose: count(names), boxes: 0, home, homeInReach: home > 0 && reach() }),
    homeInReach: reach,
    loaded: () => true,
    fetch: (names, n, f) => {
      calls.push(`fetch ${n}`);
      const got = f.home && reach() ? Math.min(n, home) : 0;
      home -= got;
      const free = slots.findIndex((s, i) => i >= 9 && !s);
      if (got > 0) slots[free] = item(names[0]!, { count: got });
      return Promise.resolve({ loose: count(names) });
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
      use: (_at, u, predict) => {
        calls.push(`use input ${u.input} material ${u.material?.slot}x${u.material?.count}`);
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
    travel: (to) => {
      calls.push(`travel ${to.x} ${to.y} ${to.z}`);
      Object.assign(pos, { x: to.x + 0.5, y: to.y, z: to.z + 0.5 });
      return Promise.resolve({ ok: true });
    },
    isDay: () => true,
    threat: () => undefined,
    cancel: () => calls.push('cancel'),
    idle: () => false,
    now: () => clock.now,
  };
  return { d, calls, slots, armour, settings };
}
const ANVIL = { x: 2, y: 64, z: 1 };
const atHome = { x: 0.5, y: 64, z: 0.5 };
const membranes = (n: number): Slots => {
  const s = empty();
  s[3] = item('phantom_membrane', { count: n });
  return s;
};

describe('the renewals left and the Mending rule (anvil.ts)', () => {
  it('renewalsWord: short, only for a piece renewed before; mendFirst: Mending and more than half its uses', () => {
    expect(renewalsWord(0)).toBe('');
    expect(renewalsWord(undefined)).toBe('');
    expect(renewalsWord(1)).toBe('5 renewals left');
    expect(renewalsWord(15)).toBe('2 renewals left');
    expect(renewalsWord(31)).toBe('1 renewal left');
    expect(renewalsWord(63)).toBe('no renewal left');
    expect(mendFirst(ely(235, 15))).toBe(true);
    expect(mendFirst(ely(216))).toBe(false); // (half: not above it)
    expect(mendFirst(ely(100))).toBe(false);
    expect(mendFirst({ ...ely(300), enchants: [U3] })).toBe(false); // no Mending: renewed as before
  });
});

describe('`!repair` on a Mending piece above half (the live case)', () => {
  it('the elytra at 235/432 (penalty 15) is not renewed: what mends it and how to renew it anyway; nothing moved (before: 15 -> 31 for 17 levels)', async () => {
    const w = world({ slots: membranes(4), worn: elyItem(235, 15), at: atHome, anvils: [ANVIL] });
    const c = new RepairController(w.d);
    const ask = parseRepairArgs(['elytra']);
    if (ask === 'status' || 'error' in ask) throw new Error('parse');
    const r = await c.fromAnywhere(ask);
    expect(r).toMatchObject({ ok: false, reason: 'refused' });
    expect(w.calls).toEqual([]);
    expect(w.armour[1]).toMatchObject({ damage: 197, repairCost: 15 });
    const lines = repairLines(r);
    expect(lines[0]).toBe("repair: the elytra has Mending and 235/432 uses: mend it rather than renew it (a renewal now costs 17 levels and leaves 1; each one raises the next one's cost for good)");
    expect(lines.join(' | ')).toContain('!mend elytra 25 mends it (99 experience points, about 24 min at a furnace)');
    expect(lines.join(' | ')).toMatch(/!repair elytra anyway renews it now$/);
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(256);
  });

  it('`!repair elytra anyway` renews it (and `last` implies anyway)', async () => {
    const w = world({ slots: membranes(4), worn: elyItem(235, 15), at: atHome, anvils: [ANVIL] });
    const ask = parseRepairArgs(['elytra', 'anyway']);
    expect(ask).toEqual({ item: 'elytra', anyway: true });
    if (ask === 'status' || 'error' in ask) throw new Error('parse');
    const r = await new RepairController(w.d).fromAnywhere(ask);
    expect(r).toMatchObject({ ok: true, reason: 'done' });
    expect(w.armour[1]).toMatchObject({ damage: 0, repairCost: 31 });
    expect(repairLines(r)[0]).toMatch(/^repair: elytra 235 -> 432\/432 with 2 phantom membranes for 17 levels/);
    expect(parseRepairArgs(['last'])).toEqual({ item: 'elytra', last: true });
  });

  it('its one renewal left (penalty 31): kept for when it is worn, `!repair elytra last` spends it', async () => {
    const w = world({ slots: membranes(4), worn: elyItem(300, 31), at: atHome, anvils: [ANVIL] });
    const r = await new RepairJob({ item: 'elytra', trip: true }).run(w.d, () => false);
    expect(r.why).toBe('the elytra has Mending and 300/432 uses: mend it rather than renew it (its 1 renewal left is kept for when it is worn)');
    expect(r.notes).toEqual(['!mend elytra 20 mends it (66 experience points, about 16 min at a furnace)', '!repair elytra last spends it now']);
    expect(w.calls).toEqual([]);
  });

  it('a Mending one at or under half, and one without Mending, are renewed as before', async () => {
    const low = world({ slots: membranes(4), worn: elyItem(150, 0), at: atHome, anvils: [ANVIL] });
    expect(await new RepairJob({ item: 'elytra', trip: true }).run(low.d, () => false)).toMatchObject({ ok: true });
    const plain = world({ slots: membranes(4), worn: elyItem(300, 0, { enchants: [U3] }), at: atHome, anvils: [ANVIL] });
    expect(await new RepairJob({ item: 'elytra', trip: true }).run(plain.d, () => false)).toMatchObject({ ok: true });
  });

  it('a Mending tool above half too (`!repair diamond_pickaxe`): the same rule, its own words', async () => {
    const s = empty();
    s[0] = item('diamond_pickaxe', { damage: 500, enchants: [M], repairCost: 3 });
    s[4] = item('diamond', { count: 4 });
    const w = world({ slots: s, at: atHome, anvils: [ANVIL] });
    const r = await new RepairJob({ item: 'diamond_pickaxe', trip: true }).run(w.d, () => false);
    expect(r.why).toMatch(/^the diamond pickaxe has Mending and 1061\/1561 uses: mend it rather than renew it \(a renewal now costs \d+ levels and leaves 3;/);
    expect(r.notes?.[0]).toBe('!mend diamond_pickaxe 60 mends it (250 experience points, about 60 min at a furnace)');
    expect(r.notes?.[1]).toBe('!repair diamond_pickaxe anyway renews it now');
  });
});

describe('no renewal left, and the last one (the refusals say what to do)', () => {
  it('penalty 63: said before anything moves, not as too expensive after a trip home (before: the trip home first)', async () => {
    const w = world({ slots: empty(), worn: elyItem(60, 63), at: { x: -20, y: 64, z: 196 }, anvils: [{ x: -2, y: 64, z: -3 }], home: 4 });
    const r = await new RepairJob({ item: 'elytra', trip: true }).run(w.d, () => false);
    expect(r).toMatchObject({ ok: false, reason: 'refused' });
    expect(r.travel).toBeUndefined();
    expect(repairLines(r)).toEqual(['repair: the elytra cannot be renewed any more: its prior-work penalty is 63, so any renewal would cost 64 levels or more and the anvil refuses 40 or more; !mend elytra 45 mends it (186 experience points, about 44 min at a furnace)']);
    // without Mending: what to do instead
    const p = world({ slots: membranes(4), worn: elyItem(60, 63, { enchants: [U3] }), at: atHome, anvils: [ANVIL] });
    expect(repairLines(await new RepairJob({ item: 'elytra' }).run(p.d, () => false))[0]).toMatch(/cannot be renewed any more: .*; use another elytra$/);
  });

  it('the last renewal (penalty 31, worn): refused with `!repair elytra last` and what mends it', async () => {
    const w = world({ slots: membranes(4), worn: elyItem(60, 31), at: atHome, anvils: [ANVIL], level: 40 });
    const r = await new RepairJob({ item: 'elytra', trip: true }).run(w.d, () => false);
    expect(r.why).toMatch(/^this would be its last renewal: it costs 35 levels/);
    expect(r.notes).toEqual(['!repair elytra last spends it', '!mend elytra 45 mends it (186 experience points, about 44 min at a furnace)']);
    const paid = await new RepairJob({ item: 'elytra', trip: true, last: true }).run(w.d, () => false);
    expect(paid).toMatchObject({ ok: true });
    expect(w.armour[1]).toMatchObject({ repairCost: 63 });
  });

  it('the takeoff hint names the command that would do it (before: `!repair` that then refused the last renewal)', () => {
    const w = world({ slots: membranes(4), worn: elyItem(60, 31), at: atHome, anvils: [ANVIL], level: 40 });
    expect(new RepairController(w.d).tripHint({ distance: 2000 })).toBe('; !repair last renews it at an anvil (4 phantom membranes, 35 levels: 432/432, its last renewal)');
    const ok = world({ slots: membranes(4), worn: elyItem(60, 0), at: atHome, anvils: [ANVIL] });
    expect(new RepairController(ok.d).tripHint({ distance: 2000 })).toBe('; !repair renews it at an anvil (4 phantom membranes, 4 levels: 432/432)');
  });

  it('the mend hint: the minutes `!mend` is asked for when its 15-minute default is short', () => {
    expect(mendHint({ name: 'elytra', left: 400, max: 432 })).toBe('!mend elytra mends it (16 experience points, about 4 min at a furnace)');
    expect(mendHint({ name: 'elytra', left: 0, max: 432 })).toBe('!mend elytra 55 mends it (216 experience points, about 51 min at a furnace)');
  });
});

/** A build's fetch round at home: trips of 240 blocks, an anvil 3 blocks off, 30 levels, membranes in a home chest. */
const round = (o: Partial<ElytraUpkeepInput> = {}): ElytraUpkeepInput => ({ piece: ely(51), spares: [], trips: 30, blocks: 240, toolWearLimit: 10, anvil: { distance: 3 }, levels: 30, membranes: { loose: 0, boxes: 0, home: 4 }, mendPpm: 0, ...o });

describe('the upkeep spends a renewal only when a trip needs it (decideElytra)', () => {
  it('the live elytra at 235/432 (penalty 15), 30 trips left: not renewed now, it covers the next two (before: renewed, 15 -> 31)', () => {
    const d = decideElytra(round({ piece: ely(235, 15) }));
    expect(d.best.kind).toBe('without');
    expect(d.options.find((o) => o.kind === 'renew')?.refused).toBe('the elytra covers the next 2 trips: renewed when a trip needs it');
    expect(d.ask).toBeUndefined();
    expect(d.keep).toBeUndefined();
    // worn down to where the next two are not covered: renewed then, gaining all its uses
    const later = decideElytra(round({ piece: ely(60, 15) }));
    expect(later.best.kind).toBe('renew');
    expect(later.best.op).toMatchObject({ units: 4, result: { left: 432, repairCost: 31 } });
    // no anvil: nothing asked while it covers them
    expect(decideElytra(round({ piece: ely(235, 15), anvil: undefined })).ask).toBeUndefined();
  });

  it('the last renewal is kept and said once (keepLine) when spending it would save the job UPKEEP.askS or more', () => {
    const d = decideElytra(round({ piece: ely(51, 31), levels: 50 }));
    expect(d.best.kind).toBe('without');
    expect(d.keep?.save).toBeGreaterThanOrEqual(UPKEEP.askS);
    const line = keepLine(d.keep!, { job: 'this build' });
    expect(line).toMatch(/^the elytra has 1 renewal left \(prior-work penalty 31\) and I keep it: spent now it would save about \d+ min on this build; !repair elytra last spends it, or !mend elytra mends it$/);
    expect(line.length).toBeLessThanOrEqual(256);
    // a short job, or no anvil: nothing said
    expect(decideElytra(round({ piece: ely(51, 31), levels: 50, trips: 3 })).keep).toBeUndefined();
    expect(decideElytra(round({ piece: ely(51, 31), levels: 50, anvil: undefined })).keep).toBeUndefined();
    expect(decideElytra(round()).keep).toBeUndefined(); // (renewed: nothing kept)
  });

  it('the build hook says it (asks: once a job); the upkeep renews a Mending elytra above half no more (decision 0121 addendum 6)', async () => {
    const trips: UpkeepUse = { job: 'this build', trips: { count: 30, blocks: 240 } };
    // (decision 0121 addendum 6: a Mending elytra goes to the anvil only worn, 44 or under, with nothing to mend it)
    const kept = world({ slots: membranes(4), worn: elyItem(44, 31), at: atHome, anvils: [ANVIL], level: 50, settings: { autoRepair: true } });
    const r = await new RepairController(kept.d).upkeep(trips, () => false);
    expect(r.lines).toEqual([]);
    expect(r.asks).toHaveLength(1);
    expect(r.asks[0]).toMatch(/^the elytra has 1 renewal left \(prior-work penalty 31\) and I keep it/);
    expect(kept.armour[1]).toMatchObject({ repairCost: 31 });
    // trips so long that an elytra above half does not cover the next two: renewed from Track K11 to EL1, no longer
    const far: UpkeepUse = { job: 'this build', trips: { count: 6, blocks: 6000 } };
    const w = world({ slots: membranes(4), worn: elyItem(220, 0), at: atHome, anvils: [ANVIL], settings: { autoRepair: true } });
    expect(mendFirst(ely(220))).toBe(true);
    const f = await new RepairController(w.d).upkeep(far, () => false);
    expect(f.lines).toEqual([]);
    expect(f.logs[0]).toMatch(/renewed at an anvil only once it is worn \(44 or under\)/);
  });
});

describe('the renewals left in the status lines', () => {
  it('`!elytra status` / `!status` (pieceLine), `!fly status` (kitLine), `!mend status`, the panel', () => {
    const tw = 10;
    expect(pieceLine({ left: 235, mending: true, unbreaking: 3, repairCost: 31 }, tw)).toMatch(/^235\/432 \(Unbreaking III, covers about \d+ blocks, 1 renewal left\)$/);
    expect(pieceLine({ left: 235, mending: true, unbreaking: 3 }, tw)).not.toMatch(/renewal/);
    const armour: (ItemStack | null)[] = [null, elyItem(235, 31), null, null];
    const inv = { slots: empty(), selected: 0, window: (id: number) => (id === 120 ? { slots: armour } : undefined) };
    expect(elytraPieces(inv, []).current).toMatchObject({ source: 'back', left: 235, repairCost: 31 });
    const k = readKit(inv);
    expect(k.elytraRepairCost).toBe(31);
    expect(kitLine(k, { renewals: true })).toMatch(/^elytra 235\/432 \(on, 1 renewal left\), /);
    expect(kitLine(k)).toMatch(/^elytra 235\/432 \(on\), /); // (the flight lines stay as they were)
    expect(mendStatusLine(gearPieces(inv, tw, 10))).toBe('mend: Mending on elytra 235/432 (worn) (1 renewal left)');
    expect(durabilityOf({ name: 'elytra', damage: 197, repairCost: 31 })).toEqual({ left: 235, max: 432, pct: 54, renewals: 1 });
    expect(durabilityOf({ name: 'elytra', damage: 197 })).toEqual({ left: 235, max: 432, pct: 54 });
    expect(renewalsLeft(pieceOf(elyItem(235, 15))!.repairCost)).toBe(2);
  });
});

describe('Track RF6 (F4, W4): `!repair status` follows the renewal rules and says no penalty number', () => {
  const status = (worn: ItemStack): string => new RepairController(world({ slots: empty(), worn, at: atHome, anvils: [ANVIL], home: 240, level: 118 }).d).statusLine();
  it('the live elytra (Mending, 427/432, 1 renewal left): the renewal is not offered: what mends it and how to spend the last one', () => {
    const line = status(elyItem(427, 31));
    expect(line).not.toMatch(/penalty/);
    expect(line).not.toMatch(/full with/);
    expect(line).toMatch(/^repair: elytra 427\/432 \((Mending, Unbreaking III|Unbreaking III, Mending)\) on my back, 1 renewal left before too expensive/);
    expect(line).toMatch(/Mending mends it \(!mend elytra\); its 1 renewal left is kept for when it is worn \(!repair elytra last spends it: 1 phantom membrane for 32 levels\)/);
  });
  it('a Mending one above half with renewals to spare: what mends it, `anyway` renews; a worn one or one without Mending: the renewal as before', () => {
    expect(status(elyItem(300, 3))).toMatch(/Mending mends it \(!mend elytra\); !repair elytra anyway renews it \(\d+ phantom membranes for \d+ levels\)/);
    expect(status(elyItem(100, 3))).toMatch(/full with \d+ phantom membranes for \d+ levels/);
    expect(status(elyItem(100, 3))).not.toMatch(/Mending mends it|penalty/);
    expect(status(item('elytra', { damage: 332 }))).toMatch(/^repair: elytra 100\/432 on my back, \d+ renewals left before too expensive(; | \| repair: )full with \d+ phantom membranes for \d+ levels/);
  });
});
