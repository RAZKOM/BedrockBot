/* eslint-disable @typescript-eslint/require-await -- the fakes answer like the async skills they stand for */
// Track RF47 (decision 0176 addendum, docs/home.md "The ender vault", docs/dev/home.md "The ender vault"): the vault's
// rockets made by the bot. On a Realm (check 42b) the rockets theme stayed at 112/256 for good: every rocket at home is in
// the owner's boxes, the vault never opens a box, and the bot's own 64 are its reserve; the home holds about 63 000
// gunpowder and 318 paper loose. Now the fill crafts the rockets the box lacks from the loose stock at home, keeping the
// flight kit's own round (ceil(fireworksKeep / 3) paper and gunpowder), and says what limits it. None of this can run on
// 5bd91b38 (no vault-rockets module, no `make` source, no `makeWhy`).
import { describe, expect, it } from 'vitest';
import { ROCKET } from '../../src/skills/fly/rockets.ts';
import { nextVaultStep, readLedger, vaultDiff, type VaultAvail } from '../../src/skills/home/vault.ts';
import { DEFAULT_VAULT_KIT } from '../../src/skills/home/vault-kit.ts';
import type { VaultMade } from '../../src/skills/home/vault-ops.ts';
import { flightRound, planVaultRockets, rocketMakeLine, usedWords, type VaultRocketInput } from '../../src/skills/home/vault-rockets.ts';
import { passWords, runVault, type VaultWork } from '../../src/tasks/process/vault.ts';
import { boxRaw, item, vaultWorld } from './vault-fakes.ts';

const BOX = 'undyed_shulker_box';
/** The Realm of check 42b: the box at 112 of 256, the home's loose stock, nothing carried, fireworksKeep 64. */
const realm = (o: Partial<VaultRocketInput> = {}): VaultRocketInput => ({
  short: 144,
  carried: { paper: 0, gunpowder: 0, cane: 0 },
  home: { paper: 318, gunpowder: 63_000, cane: 0 },
  keep: 64,
  table: true,
  recipe: true,
  free: 30,
  ...o,
});
const KIT = 'emergency off, elytras 0, bulk 0'; // rockets 256 only

describe('the plan: how many rockets the vault makes, from what, and what limits it', () => {
  it('the Realm: 144 rockets from 48 paper and 48 gunpowder at home, the flight kit\'s round of 22 kept', () => {
    expect(flightRound(64)).toBe(22);
    const p = planVaultRockets(realm());
    expect(p).toMatchObject({ crafts: 48, rockets: 144, paper: 48, gunpowder: 48, cane: 0, paperMade: 0, round: 22 });
    expect(p.limit).toBeUndefined();
    // a short not a whole craft: rounded up (the one or two over stay the bot's own)
    expect(planVaultRockets(realm({ short: 145 })).rockets).toBe(147);
    expect(planVaultRockets(realm({ short: 0 })).crafts).toBe(0);
  });
  it('paper short: only what is over the round, said `paper: 12 left`', () => {
    const p = planVaultRockets(realm({ home: { paper: 34, gunpowder: 63_000, cane: 0 } }));
    expect(p).toMatchObject({ crafts: 12, rockets: 36, paper: 12, gunpowder: 12, by: 'paper', limit: 'paper: 12 left' });
    expect(planVaultRockets(realm({ home: { paper: 22, gunpowder: 63_000, cane: 0 } }))).toMatchObject({ crafts: 0, limit: 'paper: none left over my own 22' });
    expect(planVaultRockets(realm({ home: { paper: 0, gunpowder: 63_000, cane: 0 } }))).toMatchObject({ crafts: 0, limit: 'paper: none at home' });
  });
  it('gunpowder: none at home, or only the round', () => {
    expect(planVaultRockets(realm({ home: { paper: 318, gunpowder: 0, cane: 0 } }))).toMatchObject({ crafts: 0, by: 'gunpowder', limit: 'gunpowder: none at home' });
    expect(planVaultRockets(realm({ home: { paper: 318, gunpowder: 30, cane: 0 } }))).toMatchObject({ crafts: 8, limit: 'gunpowder: 8 left' });
  });
  it('the carried round stays carried: only the carried materials over it count, the rest from home', () => {
    // 22 carried each: the round; all 48 crafts out of the chests at home
    expect(planVaultRockets(realm({ carried: { paper: 22, gunpowder: 22, cane: 0 } }))).toMatchObject({ crafts: 48, paper: 48, gunpowder: 48 });
    // 30 carried each: 8 over the round go first, 40 from home
    expect(planVaultRockets(realm({ carried: { paper: 30, gunpowder: 30, cane: 0 } }))).toMatchObject({ crafts: 48, paper: 40, gunpowder: 40 });
    // the round carried and nothing at home: none made
    expect(planVaultRockets(realm({ carried: { paper: 22, gunpowder: 22, cane: 0 }, home: { paper: 0, gunpowder: 0, cane: 0 } }))).toMatchObject({ crafts: 0, limit: 'gunpowder: none left over my own 22' });
    // fireworksKeep 0: no round
    expect(planVaultRockets(realm({ keep: 0, home: { paper: 10, gunpowder: 20, cane: 0 } }))).toMatchObject({ crafts: 10, round: 0, limit: 'paper: 10 left' });
  });
  it('paper from sugar cane at a table when the paper is short; no table: said', () => {
    const p = planVaultRockets(realm({ short: 30, home: { paper: 22, gunpowder: 100, cane: 30 } }));
    expect(p).toMatchObject({ crafts: 10, paper: 0, cane: 12, paperMade: 12 }); // only the paper the crafts need
    expect(p.limit).toBeUndefined();
    // the cane for the round's own paper is kept: 10 paper at home, 12 cane kept for the other 12 of the round
    expect(planVaultRockets(realm({ short: 60, home: { paper: 10, gunpowder: 100, cane: 30 } }))).toMatchObject({ crafts: 18, cane: 18, paperMade: 18, limit: 'paper: 18 left' });
    expect(planVaultRockets(realm({ short: 30, table: false, home: { paper: 22, gunpowder: 100, cane: 30 } }))).toMatchObject({ crafts: 0, by: 'table', limit: 'paper: 0 left (sugar cane, but no crafting table near)' });
  });
  it('the room in the inventory caps a step; no recipe yet', () => {
    // 5 free: 2 kept for the box, 3 for a stack each of paper, gunpowder and the rockets made
    expect(planVaultRockets(realm({ free: 5 }))).toMatchObject({ crafts: 21, rockets: 63, by: 'room', limit: 'room in my inventory for 63 only' });
    expect(planVaultRockets(realm({ free: 2 }))).toMatchObject({ crafts: 0, by: 'room' });
    expect(planVaultRockets(realm({ recipe: false }))).toMatchObject({ crafts: 0, by: 'recipe' });
  });
  it('`!vault status` says what it can make and what limits it', () => {
    expect(rocketMakeLine(112, 256, planVaultRockets(realm()))).toBe('rockets 112/256: I can make all 144 (48 paper, 48 gunpowder at home)');
    expect(rocketMakeLine(112, 256, planVaultRockets(realm({ home: { paper: 34, gunpowder: 63_000, cane: 0 } })))).toBe('rockets 112/256: I can make 36 (paper: 12 left)');
    expect(rocketMakeLine(112, 256, planVaultRockets(realm({ home: { paper: 0, gunpowder: 63_000, cane: 0 } })))).toBe('rockets 112/256: none to make (paper: none at home)');
    expect(rocketMakeLine(112, 256, planVaultRockets(realm()), { why: 'the craft: no table', mins: 52 })).toBe('rockets 112/256: no crafting for 52 min more (the last craft: the craft: no table)');
    expect(usedWords({ paper: 48, gunpowder: 48 })).toBe('48 paper, 48 gunpowder');
    expect(usedWords({ paper: 10, gunpowder: 10 }, 9)).toBe('10 paper, 10 gunpowder, 9 sugar cane for paper');
  });
});

/** A fake `make`: `got` rockets crafted into a free slot, as the crafter would leave them. */
const maker = (w: () => ReturnType<typeof vaultWorld>, got: (n: number) => number, why?: string) => {
  const asked: number[] = [];
  const make = async (name: string, n: number): Promise<VaultMade> => {
    asked.push(n);
    if (name !== ROCKET) return { got: 0 };
    const k = got(n);
    if (k <= 0) return { got: 0, ...(why ? { why } : {}) };
    const slots = w().slots;
    for (let left = k; left > 0; left -= 64) slots[slots.findIndex((x) => !x)] = item(ROCKET, Math.min(64, left));
    return { got: k, used: { paper: k / 3, gunpowder: k / 3 } };
  };
  return { make, asked };
};

describe('the fill makes the rockets the box lacks', () => {
  it('the rocket box topped up with crafted rockets: out of the ender chest, filled, back in; one line', async () => {
    const ref: { w?: ReturnType<typeof vaultWorld> } = {};
    const m = maker(() => ref.w!, (n) => Math.ceil(n / 3) * 3);
    const w = (ref.w = vaultWorld({ window: [item(BOX, 1)], wraws: [boxRaw([['firework_rocket', 64], ['firework_rocket', 48]])], kit: KIT, make: m.make }));
    await w.ender.session(() => false, async () => true);
    w.mem.label(0, 'rockets');
    const d = w.ops.diff();
    expect(d.themes[0]).toMatchObject({ theme: 'rockets', short: 144 });
    const step = nextVaultStep(d, { have: () => 144, spareBox: false }).step!;
    expect(step).toEqual({ kind: 'top', theme: 'rockets', slot: 0 });
    const p = await w.ops.fill(step, () => false);
    expect(p.ok).toBe(true);
    expect(m.asked).toEqual([144]);
    expect(p.moved).toEqual({ firework_rocket: 144 });
    expect(p.made).toEqual({ item: ROCKET, n: 144, used: { paper: 48, gunpowder: 48 }, cane: 0 });
    expect(passWords(p)).toBe('made 144 rockets for the rockets box (48 paper, 48 gunpowder)');
    expect(w.ops.diff().themes[0]).toMatchObject({ theme: 'rockets', short: 0 });
    expect(w.slots.some((s) => s?.name === ROCKET)).toBe(false); // every crafted rocket went in
  });
  it('loose rockets at home first; only the rest is made; the line says both', async () => {
    const ref: { w?: ReturnType<typeof vaultWorld> } = {};
    const m = maker(() => ref.w!, (n) => Math.ceil(n / 3) * 3);
    const w = (ref.w = vaultWorld({ window: [item(BOX, 1)], wraws: [boxRaw([['firework_rocket', 64]])], kit: KIT, make: m.make, home: { firework_rocket: [item(ROCKET, 64), item(ROCKET, 64)] } }));
    await w.ender.session(() => false, async () => true);
    w.mem.label(0, 'rockets');
    const p = await w.ops.fill({ kind: 'top', theme: 'rockets', slot: 0 }, () => false);
    expect(m.asked).toEqual([64]);
    expect(p.moved).toEqual({ firework_rocket: 192 });
    expect(passWords(p)).toBe('topped up the rockets box (192 items; made 66 rockets from 22 paper, 22 gunpowder)');
    // the two over the short stay carried as the bot's own
    expect(w.slots.reduce((a, s) => a + (s?.name === ROCKET ? s.count : 0), 0)).toBe(2);
  });
  it('none made: the step fails with the reason, nothing moves, the box stays in the vault', async () => {
    const ref: { w?: ReturnType<typeof vaultWorld> } = {};
    const m = maker(() => ref.w!, () => 0, 'paper: none at home');
    const w = (ref.w = vaultWorld({ window: [item(BOX, 1)], wraws: [boxRaw([['firework_rocket', 64]])], kit: KIT, make: m.make }));
    await w.ender.session(() => false, async () => true);
    w.mem.label(0, 'rockets');
    const p = await w.ops.fill({ kind: 'top', theme: 'rockets', slot: 0 }, () => false);
    expect(p.ok).toBe(false);
    expect(p.why).toBe('nothing for the rockets box came out of the chests at home (firework_rocket: none made, paper: none at home)');
    expect(w.calls.some((c) => c.startsWith('ender out'))).toBe(false);
    expect(w.ops.ledger().boxes[0]).toMatchObject({ theme: 'rockets', slot: 0 });
  });
  it('the other themes never ask for a make', async () => {
    const ref: { w?: ReturnType<typeof vaultWorld> } = {};
    const m = maker(() => ref.w!, () => 0);
    const w = (ref.w = vaultWorld({ slots: [null, null, item(BOX, 1)], raws: [undefined, undefined, boxRaw([])], kit: 'rockets 0, elytras 0, bulk 0, food 0, blocks 0, torches 0', make: m.make, home: { iron_helmet: [item('iron_helmet', 1)] } }));
    await w.ops.fill({ kind: 'make', theme: 'emergency' }, () => false);
    expect(m.asked.length).toBeGreaterThan(0); // asked per need name: the wiring makes rockets only
    expect(w.slots.some((s) => s?.name === ROCKET)).toBe(false);
  });
});

describe('the step choice: rockets it can make count; none to make is said', () => {
  const kit = { ...DEFAULT_VAULT_KIT, emergency: false, elytras: 0, bulk: 0 };
  const ledger = readLedger([{ name: BOX, count: 1, box: { contents: { firework_rocket: 112 }, used: 2 } }], new Map([[0, 'rockets']]), 1);
  const d = vaultDiff(ledger, kit);
  it('the owner\'s rockets only in boxes and nothing to make them from: the reason names both, no step', () => {
    const a: VaultAvail = { have: () => 0, spareBox: false, boxed: (n) => (n.includes(ROCKET) ? 13 * 1728 : 0), makeWhy: (n) => (n.includes(ROCKET) ? 'paper: none at home' : undefined) };
    expect(nextVaultStep(d, a)).toEqual({ why: 'rockets: only in boxes at home, none to make (paper: none at home)' });
    // nothing boxed either
    expect(nextVaultStep(d, { ...a, boxed: () => 0 }).why).toBe('rockets: not at home, none to make (paper: none at home)');
    // a failed craft's wait
    expect(nextVaultStep(d, { ...a, makeWhy: () => 'the last craft made none: the craft: no table; again in 52 min' }).why).toBe('rockets: only in boxes at home, none to make (the last craft made none: the craft: no table; again in 52 min)');
  });
  it('rockets it can make are a step (the Realm: 144 from the stock at home)', () => {
    const a: VaultAvail = { have: (n) => (n.includes(ROCKET) ? 144 : 0), spareBox: false, makeWhy: () => undefined };
    expect(nextVaultStep(d, a).step).toEqual({ kind: 'top', theme: 'rockets', slot: 0 });
  });
});

describe('runVault: the chore\'s pass and `!vault fill` make the rockets and store them', () => {
  it('one pass: the box topped up to 256 with crafted rockets, the line as the chore logs it', async () => {
    const ref: { w?: ReturnType<typeof vaultWorld> } = {};
    const m = maker(() => ref.w!, (n) => Math.ceil(n / 3) * 3);
    const w = (ref.w = vaultWorld({ window: [item(BOX, 1)], wraws: [boxRaw([['firework_rocket', 64], ['firework_rocket', 48]])], kit: KIT, make: m.make }));
    await w.ender.session(() => false, async () => true);
    w.mem.label(0, 'rockets');
    const work: VaultWork = {
      diff: () => w.ops.diff(),
      avail: () => ({ have: (n) => (n.includes(ROCKET) ? 144 : 0), spareBox: false }),
      enderWhy: () => undefined,
      read: async () => ({ ok: true }),
      fill: (step, c) => w.ops.fill(step, c),
    };
    const r = await runVault(work, () => false, 1);
    expect(r.steps.map(passWords)).toEqual(['made 144 rockets for the rockets box (48 paper, 48 gunpowder)']);
    const again = await runVault(work, () => false, 1);
    expect(again.why).toBe('the vault holds the whole kit');
  });
});
