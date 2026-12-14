// Track BK1 (decision 0172 addendum, docs/dev/pve.md "The bow"): with `mobBow` on, the bot takes the
// bow's kit out of the home chests by itself: a bow when none is carried (the bow choice's ranking: Infinity, then
// Power, then the uses left), the arrows up to 64; a worn plain bow is mended by RF11's grid join with plain bows from
// home (junk.ts bowJoins, the most uses first, while it is worn), a worn enchanted one swapped for a better one or kept;
// one log line; what the chests gave none of is not asked of them again until their count changes. skills/supply/bow.ts.
import { describe, expect, it } from 'vitest';
import { ENCH_INFINITY, ENCH_POWER } from '../../src/skills/combat/bow.ts';
import { bowJoins } from '../../src/skills/inventory/junk.ts';
import { ARROW_LOW, BowKit, bowKitNeed, bowPick, bowWorn, JOIN_TAKES, type BowKitDeps } from '../../src/skills/supply/bow.ts';
import { combinedDamage } from '../../src/skills/survival/tools.ts';
import type { ItemStack } from '../../src/world/types.ts';

const bow = (damage = 0, ench: { id: number; lvl: number }[] = []): ItemStack => ({ name: 'bow', count: 1, networkId: 1, metadata: 0, damage, ...(ench.length ? { enchants: ench } : {}) });
const arrows = (n: number, metadata = 0): ItemStack => ({ name: 'arrow', count: n, networkId: 2, metadata });
const INF = [{ id: ENCH_INFINITY, lvl: 1 }];
const POW2 = [{ id: ENCH_POWER, lvl: 2 }];

/** The bot's slots and the home chests' stacks; ensure and park move between them as the Supply's home route does. */
function world(carried: (ItemStack | null)[], chest: ItemStack[]) {
  const slots: (ItemStack | null)[] = Array.from({ length: 36 }, (_, i) => carried[i] ?? null);
  const logs: string[] = [];
  const calls: string[] = [];
  const parked: ItemStack[] = [];
  const count = (n: string): number => slots.reduce((a, s) => a + (s?.name === n ? s.count : 0), 0);
  const d: BowKitDeps = {
    slots: () => slots,
    home: () => ({ bows: chest.filter((s) => s.name === 'bow').length, arrows: chest.reduce((a, s) => a + (s.name === 'arrow' ? s.count : 0), 0) }),
    ensure: (name, n, o) => {
      calls.push(`ensure ${name} ${n}`);
      const pick = o.pick;
      const cands = chest.filter((s) => s.name === name && (pick.accept?.(s) ?? true)).sort((a, b) => (pick.rank?.(b) ?? 0) - (pick.rank?.(a) ?? 0));
      for (const c of cands) {
        const need = n - count(name);
        if (need <= 0) break;
        const take = Math.min(need, c.count);
        const free = slots.findIndex((s) => s === null);
        slots[free] = { ...c, count: take };
        c.count -= take;
        if (c.count === 0) chest.splice(chest.indexOf(c), 1);
      }
      return Promise.resolve({ loose: count(name), ...(count(name) < n ? { reason: 'the chests at home gave none (the 2 there do not fit)' } : {}) });
    },
    // RF11's join as commands-home's joinBows runs it: bowJoins over the inventory, each pair combined in the grid
    join: (spares) => {
      calls.push(`join ${spares.join(',')}`);
      const items = slots.flatMap((x, i) => (x ? [{ slot: i, name: x.name, count: x.count, damage: x.damage, enchants: x.enchants }] : []));
      const out: number[] = [];
      for (const p of bowJoins(items, spares)) {
        slots[p.keep] = { ...slots[p.keep]!, damage: combinedDamage('bow', slots[p.keep]!.damage ?? 0, slots[p.spare]!.damage ?? 0) };
        slots[p.spare] = null;
        out.push(p.spare);
      }
      return Promise.resolve(out);
    },
    park: (_c, ss) => {
      calls.push(`park ${ss.join(',')}`);
      for (const i of ss) {
        parked.push(slots[i]!);
        slots[i] = null;
      }
      return Promise.resolve({ moved: [{ name: 'bow', count: 1, to: 'chest 1 2 3' }] });
    },
    log: { debug: () => undefined, info: (m: string) => logs.push(m), warn: () => undefined, error: () => undefined },
  };
  return { d, slots, chest, logs, calls, parked };
}

describe('Track BK1: the bow kit from home', () => {
  it('no bow carried (the unload stored it): the best bow at home by the bow choice\'s ranking, and the arrows up to 64, one log line', async () => {
    // before: nothing took one (the coordinator gave it a bow by /give); the chests held 51 bows
    const chest = [bow(10), bow(0, POW2), bow(300, INF), bow(0), arrows(64), arrows(64)];
    for (let i = 0; i < 47; i++) chest.push(bow(i));
    const w = world([null, arrows(5)], chest);
    const k = new BowKit();
    expect(k.need(w.slots, w.d.home())).toEqual({ bow: 'none', arrows: 59, beat: 0 });
    const r = await k.pass(w.d, () => false);
    expect(r?.took).toBe(true);
    // Infinity first, though used (84 uses left, not worn), before Power II and the fresh plain ones
    const got = w.slots.filter((s) => s?.name === 'bow');
    expect(got).toHaveLength(1);
    expect(got[0]!.enchants).toEqual(INF);
    expect(w.slots.reduce((a, s) => a + (s?.name === 'arrow' ? s.count : 0), 0)).toBe(64);
    expect(w.logs).toEqual(['bow kit: took a bow (Infinity, 84/384 uses); took 59 arrows, 64 carried']);
    expect(k.need(w.slots, w.d.home())).toBeUndefined();
  });

  it('no Infinity at home: Power, then the uses left', async () => {
    const w = world([], [bow(200), bow(0), bow(100, POW2), bow(0, [{ id: ENCH_POWER, lvl: 1 }])]);
    await new BowKit().pass(w.d, () => false);
    expect(w.slots.find((s) => s?.name === 'bow')!.enchants).toEqual(POW2);
    const w2 = world([], [bow(200), bow(3), bow(100)]);
    await new BowKit().pass(w2.d, () => false);
    expect(w2.slots.find((s) => s?.name === 'bow')!.damage).toBe(3);
  });

  it('a plain bow worn below 10 % is mended: a plain bow from home joined into it in the grid (not a swap)', async () => {
    expect(bowWorn(bow(384 - 38))).toBe(true); // 38 of 384 left
    expect(bowWorn(bow(384 - 39))).toBe(false);
    const w = world([bow(360), arrows(64)], [bow(0)]);
    const k = new BowKit();
    expect(k.need(w.slots, w.d.home())).toMatchObject({ bow: 'worn', worn: 0, arrows: 0 });
    const r = await k.pass(w.d, () => false);
    expect(r?.took).toBe(true);
    expect(w.calls).toEqual(['ensure bow 2', 'join 2']);
    expect(w.slots.filter((s) => s?.name === 'bow')).toEqual([expect.objectContaining({ damage: 0 })]);
    expect(w.slots[0]).toMatchObject({ name: 'bow', damage: 0 }); // the carried one, mended in its slot
    expect(w.logs).toEqual(['bow kit: joined 1 plain bow from home into the worn one (24 -> 384/384 uses)']);
    // a worn Infinity bow at home is never joined (the join strips it): the fresh plain one is
    const w3 = world([bow(360), arrows(64)], [bow(370, INF), bow(0)]);
    await new BowKit().pass(w3.d, () => false);
    expect(w3.slots.filter((s) => s?.name === 'bow').map((s) => s!.damage)).toEqual([0]);
    expect(w3.chest.map((s) => s.enchants ?? null)).toEqual([INF]);
    // a bow with 39 uses or more is not worn: no pass
    expect(bowKitNeed([bow(300), arrows(64)], { bows: 51, arrows: 0 })).toBeUndefined();
  });

  it('worn plain bows at home join the most uses first while it is worn, at most JOIN_TAKES takes', async () => {
    const w = world([bow(370), arrows(64)], [bow(300), bow(250), bow(350), bow(340)]);
    await new BowKit().pass(w.d, () => false);
    let d = 370;
    for (const x of [250, 300, 340]) d = combinedDamage('bow', d, x);
    expect(JOIN_TAKES).toBe(3);
    expect(w.calls.filter((c) => c.startsWith('join'))).toHaveLength(3);
    expect(w.slots.filter((s) => s?.name === 'bow').map((s) => s!.damage)).toEqual([d]);
    expect(w.chest.map((s) => s.damage)).toEqual([350]);
    expect(w.logs[0]).toBe(`bow kit: joined 3 plain bows from home into the worn one (14 -> ${384 - d}/384 uses)`);
  });

  it('no bow carried and only worn plain ones at home: the best taken, then the others joined into it', async () => {
    const w = world([], [bow(370), bow(360)]);
    await new BowKit().pass(w.d, () => false);
    const d = combinedDamage('bow', 360, 370);
    expect(w.slots.filter((s) => s?.name === 'bow').map((s) => s!.damage)).toEqual([d]);
    expect(w.logs[0]).toBe(`bow kit: took a bow (24/384 uses); joined 1 plain bow from home into it (24 -> ${384 - d}/384 uses)`);
  });

  it('a worn plain bow with no plain bow at home: swapped for a better one (the worn one is junk now)', async () => {
    const w = world([bow(360), arrows(64)], [bow(0, INF)]);
    await new BowKit().pass(w.d, () => false);
    expect(w.slots.filter((s) => s?.name === 'bow').map((s) => s!.enchants ?? null)).toEqual([null, INF]);
    expect(w.logs[0]).toBe('bow kit: took a bow (Infinity, 384/384 uses); the worn one (24/384 uses) is junk now');
  });

  it('a worn plain bow still worn after a join is not swapped for a better one at home (the join is its mend)', async () => {
    const w = world([bow(370), arrows(64)], [bow(380), bow(0, INF)]);
    await new BowKit().pass(w.d, () => false);
    const d = combinedDamage('bow', 370, 380);
    expect(bowWorn(bow(d))).toBe(true);
    expect(w.slots.filter((s) => s?.name === 'bow').map((s) => [s!.damage, s!.enchants ?? null])).toEqual([[d, null]]);
    expect(w.chest.map((s) => s.enchants ?? null)).toEqual([INF]);
    expect(w.logs[0]).toBe(`bow kit: joined 1 plain bow from home into the worn one (14 -> ${384 - d}/384 uses)`);
  });

  it('a worn enchanted bow is never joined: swapped for a better one from home and parked in a chest', async () => {
    const w2 = world([bow(370, INF), arrows(64)], [bow(0), bow(0, INF)]);
    await new BowKit().pass(w2.d, () => false);
    expect(w2.calls.some((c) => c.startsWith('join'))).toBe(false);
    expect(w2.slots.filter((s) => s?.name === 'bow')).toEqual([expect.objectContaining({ damage: 0, enchants: INF })]);
    expect(w2.parked).toEqual([expect.objectContaining({ damage: 370, enchants: INF })]);
    expect(w2.logs[0]).toBe('bow kit: took a bow (Infinity, 384/384 uses); the worn one (Infinity, 14/384 uses) into chest 1 2 3');
  });

  it('a worn Infinity bow and only worn plain bows at home: kept (an anvil may join it), not joined, and not asked again until the count at home changes', async () => {
    // (Track BK2: a plain bow that is not worn at home is taken over it: bk2.test.ts)
    const w = world([bow(370, INF), arrows(64)], [bow(370), bow(375)]);
    const k = new BowKit();
    const r = await k.pass(w.d, () => false);
    expect(r?.took).toBe(false);
    expect(w.calls.some((c) => c.startsWith('join'))).toBe(false);
    expect(w.slots.filter((s) => s?.name === 'bow')).toHaveLength(1);
    expect(w.logs[0]).toMatch(/^bow kit: no bow taken \(/);
    expect(k.need(w.slots, w.d.home())).toBeUndefined();
    expect(bowPick(1501.5, true).accept(bow(370))).toBe(false);
    w.chest.push(bow(0, INF)); // one more there
    expect(k.need(w.slots, w.d.home())).toMatchObject({ bow: 'worn' });
  });

  it('arrows alone: only under ARROW_LOW, and none with no bow carried or to take', () => {
    expect(bowKitNeed([bow(0), arrows(ARROW_LOW)], { bows: 3, arrows: 500 })).toBeUndefined(); // a fight's few shots: no trip
    expect(bowKitNeed([bow(0), arrows(ARROW_LOW - 1)], { bows: 3, arrows: 500 })).toEqual({ arrows: 64 - ARROW_LOW + 1, beat: 0 });
    expect(bowKitNeed([arrows(3)], { bows: 0, arrows: 500 })).toBeUndefined(); // no bow: arrows are junk
    expect(bowKitNeed([bow(0)], { bows: 0, arrows: 10 })).toEqual({ arrows: 10, beat: 0 });
    expect(bowKitNeed([], { bows: 0, arrows: 0 })).toBeUndefined();
  });
});
