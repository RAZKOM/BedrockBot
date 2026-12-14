// Track K9 (decision 0121 addendum "Upkeep by time", docs/flight.md "Upkeep by time"): the upkeep decision
// (skills/items/upkeep.ts) prices going without, an anvil renewal or combine and mending in seconds over the use the running
// job still expects, and acts on the cheapest; the repair controller does it at a job's natural point
// (tasks/process/repair.ts RepairController.upkeep), the renewal chore renews a Mending elytra when the anvil is quicker
// than experience, and a build asks at its start and at each fetch round at home (chat/build-upkeep.ts, called from chat/commands-build.ts).
import { describe, expect, it } from 'vitest';
import { boxDistance, BuildUpkeep, digsOf, UPKEEP_HOME, type UpkeepHost } from '../../../src/chat/build-upkeep.ts';
import { BUILD_ALERT } from '../../../src/chat/commands-build.ts';
import type { TagLike } from '../../../src/chat/levels.ts';
import { silentLogger } from '../../../src/log.ts';
import { BuildJob } from '../../../src/skills/build/job.ts';
import type { BuildSpec } from '../../../src/skills/build/types.ts';
import { pieceOf, type AnvilPiece } from '../../../src/skills/items/anvil.ts';
import { askLine, decideDigs, decideElytra, decidePark, decisionLog, digSeconds, doneLine, flySeconds, keepsAll, mendOrRenew, parkLine, piecesWords, renewSeries, rocketHold, rocketsKeep, tripsWith, tripWear, UPKEEP, walkSeconds, type DigUpkeepInput, type ElytraUpkeepInput, type ParkItem, type ToolHand } from '../../../src/skills/items/upkeep.ts';
import { estimateRockets } from '../../../src/skills/fly/plan.ts';
import { looseRocketKeep, planUnload, type PlanChest, type UnloadSlot } from '../../../src/skills/home/unloader.ts';
import type { ElytraState } from '../../../src/skills/supply/elytra.ts';
import { ProcessManager } from '../../../src/tasks/process/manager.ts';
import { MendChore, type MendChoreDeps, type MendJob } from '../../../src/tasks/process/mend.ts';
import { RepairController, type RepairDeps, type UpkeepDone, type UpkeepUse } from '../../../src/tasks/process/repair.ts';
import type { ItemStack, Vec3 } from '../../../src/world/types.ts';

const M = { id: 26, lvl: 1 };
const U3 = { id: 17, lvl: 3 };
const E5 = { id: 15, lvl: 5 };
const ST = { id: 16, lvl: 1 };
const FO = { id: 18, lvl: 3 };
/** The live elytra: Mending and Unbreaking III. */
const ely = (left: number, repairCost = 0): AnvilPiece => ({ name: 'elytra', left, max: 432, repairCost, enchants: [M, U3] });
/** A build's fetch round at home: trips of 216 blocks (the live map art's), an anvil 3 blocks off, 30 levels, membranes in a home chest. */
const round = (o: Partial<ElytraUpkeepInput> = {}): ElytraUpkeepInput => ({ piece: ely(51), spares: [], trips: 20, blocks: 216, toolWearLimit: 10, anvil: { distance: 3 }, levels: 30, membranes: { loose: 0, boxes: 0, home: 8 }, mendPpm: 0, ...o });
const np = (slot: number, left: number, repairCost = 0): ToolHand => ({ slot, name: 'netherite_pickaxe', left, max: 2031, repairCost, enchants: [M, U3, E5] });
const stone = (slot: number, left = 131): ToolHand => ({ slot, name: 'stone_pickaxe', left, max: 131, repairCost: 0, enchants: [] });
const digs = (o: Partial<DigUpkeepInput> = {}): DigUpkeepInput => ({ block: 'cobblestone', digs: 2000, tools: [np(0, 184), np(1, 198), stone(2)], toolWearLimit: 10, mendAt: 10, fallback: 'stone_pickaxe', anvil: { distance: 3 }, levels: 30, material: () => undefined, mendPpm: 0, ...o });

describe('the time model (UPKEEP): the measured values', () => {
  it('a trip walked and flown as measured live; a dig at the break table', () => {
    // live (a map art, home about 216 blocks off): walked 215 to 221 blocks in 41 to 72 s (mean 56 s); flown 272 blocks in 26 to 27 s
    expect(walkSeconds(216)).toBeCloseTo(56.8, 1);
    expect(flySeconds(272)).toBe(26);
    expect(flySeconds(400)).toBe(31); // bds-fly: 400 blocks in 24 to 34 s
    // the digger applies no Efficiency: stone 15 ticks, netherite 7 for cobblestone; the hand 200
    expect(digSeconds('cobblestone', 'stone_pickaxe')).toBe(0.75);
    expect(digSeconds('cobblestone', 'netherite_pickaxe')).toBe(0.35);
    expect(digSeconds('cobblestone', null)).toBe(10);
    // an elytra renewed: a Mending Unbreaking III one flies 32 trips of 216 blocks down to its mending reserve (44); live,
    // a renewed one was worn again after about 30 trips of 210 to 270 blocks (12 to 13 uses a trip; the model 12)
    expect(tripWear(216, 3)).toBe(12);
    expect(tripWear(240, 3)).toBe(12);
    expect(tripsWith([{ left: 432, mending: true, unbreaking: 3 }], 60, 216, 10)).toMatchObject({ flown: 32, walked: 28 });
    expect(tripsWith([{ left: 51, mending: true, unbreaking: 3 }], 5, 216, 10)).toMatchObject({ flown: 0, walked: 5 });
  });
});

describe('the elytra (decideElytra)', () => {
  it('a Mending elytra at 51, membranes at home, an anvil, 20 trips: renew (every trip walked before, flown after)', () => {
    const d = decideElytra(round());
    expect(d.best.kind).toBe('renew');
    expect(d.best.op).toMatchObject({ units: 4, cost: 4, result: { left: 432, repairCost: 1 } });
    expect(d.best.fetch).toBe('home');
    expect(d.without.what).toBe('20 trips walked');
    expect(Math.round(d.without.seconds)).toBe(1137); // 20 x 56.8 s
    // the visit (6 blocks walked, the operation 4 s), the fetch 9 s, the renewal's price 300 / 5 left, 20 flights of 24 s
    expect(Math.round(d.best.seconds)).toBe(555);
    expect(Math.round(d.save)).toBe(582);
    expect(doneLine('elytra', d, { trips: 20, job: 'this build' })).toBe('upkeep: renewed the elytra with 4 phantom membranes (4 levels): the 20 trips left on this build fly in about 10 min less than walking');
    expect(doneLine('elytra', d, { trips: 20, job: 'this build', paid: 5 })).toContain('with 4 phantom membranes (5 levels):');
  });

  it('a long build renews more than once: the penalty rises each time (5, 7, 11, 19 levels), never the last; membranes and levels counted', () => {
    // 60 trips: the renewal now covers 32, a second at the round after (4 membranes, 5 levels: penalty 1) the rest
    const two = decideElytra(round({ trips: 60, membranes: { loose: 0, boxes: 0, home: 20 } }));
    expect(two.best.kind).toBe('renew');
    expect(two.best.later).toEqual({ renewals: 1, units: 4, levels: [5], walked: 0 });
    expect(doneLine('elytra', two, { trips: 60, job: 'this build' })).toMatch(/^upkeep: renewed the elytra with 4 phantom membranes \(4 levels\): the 60 trips left on this build fly in about \d+ min less than walking; 1 more renewal expected \(4 membranes; 5 levels\)$/);
    expect(decisionLog(two)).toContain('renew 4 phantom membranes (4 levels) (1 more renewal expected (4 membranes; 5 levels))');
    // the membranes for one only: the trips after it walk, and that is priced (the renewal still pays)
    const one = decideElytra(round({ trips: 60, membranes: { loose: 0, boxes: 0, home: 4 } }));
    expect(one.best.later).toEqual({ renewals: 0, units: 0, levels: [], walked: 28, short: 'no phantom membranes left' });
    expect(doneLine('elytra', one, { trips: 60, job: 'this build' })).toMatch(/; then 28 trips walked \(no phantom membranes left: get more\)$/);
    expect(one.best.seconds).toBeGreaterThan(two.best.seconds);
    // the levels: 6 pay the first (4), not the second (5)
    expect(decideElytra(round({ trips: 60, levels: 6, membranes: { loose: 0, boxes: 0, home: 20 } })).best.later).toMatchObject({ renewals: 0, short: 'not enough levels', walked: 28 });
    // 150 trips, membranes and levels enough: 4 more, each dearer; 200: the 6th would be the last (35 levels, then 67): kept
    const many = decideElytra(round({ trips: 150, levels: 100, membranes: { loose: 0, boxes: 0, home: 64 } }));
    expect(many.best.later).toEqual({ renewals: 4, units: 16, levels: [5, 7, 11, 19], walked: 0 });
    const last = decideElytra(round({ trips: 200, levels: 100, membranes: { loose: 0, boxes: 0, home: 64 } }));
    expect(last.best.later).toEqual({ renewals: 4, units: 16, levels: [5, 7, 11, 19], walked: 40, short: 'the last renewal kept' });
    // an elytra two renewals from too expensive (penalty 7: this one 11, the next 19 and the one after it the last)
    const late = decideElytra(round({ piece: ely(51, 7), trips: 200, levels: 100, membranes: { loose: 0, boxes: 0, home: 64 } }));
    expect(late.best.op?.cost).toBe(11);
    expect(late.best.later).toMatchObject({ renewals: 1, levels: [19], short: 'the last renewal kept' });
    // the renewals after the first are priced: the walk to the anvil, the membranes from home, the renewal by those left
    const series = renewSeries(round({ trips: 60, membranes: { loose: 0, boxes: 0, home: 20 } }), two.best.op!, 3);
    expect(series).toMatchObject({ flown: 60, walked: 0 });
    expect(series.seconds).toBeCloseTo(60 * flySeconds(216) + (6 / UPKEEP.walkBps + UPKEEP.anvilOpS) + UPKEEP.fetchHomeS + UPKEEP.renewalS / 4, 5);
  });

  it('1 trip left (or 3): walk; 4 trips: the renewal pays for itself', () => {
    expect(decideElytra(round({ trips: 1 })).best.kind).toBe('without');
    expect(decideElytra(round({ trips: 3 })).best.kind).toBe('without');
    const four = decideElytra(round({ trips: 4 }));
    expect(four.best.kind).toBe('renew');
    expect(four.save).toBeGreaterThanOrEqual(UPKEEP.minSaveS);
  });

  it('no anvil: walk, and the line that says what an anvil near home would save', () => {
    const d = decideElytra(round({ anvil: undefined }));
    expect(d.best.kind).toBe('without');
    expect(d.options.find((o) => o.kind === 'renew')?.refused).toMatch(/no anvil/);
    expect(d.ask?.save).toBeGreaterThan(UPKEEP.askS);
    expect(askLine('elytra', d.ask!, { radius: 24, job: 'this build' })).toBe('an anvil within 24 blocks of home would let me renew the elytra (4 phantom membranes, 4 levels) and save about 10 min on this build');
    // a short job: no line (the saving is under UPKEEP.askS)
    expect(decideElytra(round({ anvil: undefined, trips: 4 })).ask).toBeUndefined();
  });

  it('a piece on its last renewal: never, whatever the trips; too few levels: never', () => {
    const last = decideElytra(round({ piece: ely(51, 31), levels: 50 }));
    expect(last.best.kind).toBe('without');
    expect(last.options.find((o) => o.kind === 'renew')?.refused).toMatch(/last renewal/);
    expect(decideElytra(round({ piece: ely(51, 31), levels: 50, anvil: undefined })).ask).toBeUndefined();
    const poor = decideElytra(round({ levels: 3 }));
    expect(poor.best.kind).toBe('without');
    expect(poor.options.find((o) => o.kind === 'renew')?.refused).toMatch(/not enough levels/);
    // the renewal's price grows as the renewals left run out: 60 s with 5 left after it, 300 s with 1
    const one = decideElytra(round({ piece: ely(51, 15) })).options.find((o) => o.kind === 'renew')!;
    const first = decideElytra(round()).options.find((o) => o.kind === 'renew')!;
    expect(Math.round(one.seconds - first.seconds)).toBe(240);
  });

  it('mending: never at a site with no source; at a furnace, slower than the anvil', () => {
    expect(decideElytra(round()).options.find((o) => o.kind === 'mend')?.refused).toMatch(/no source of experience/);
    const furnace = decideElytra(round({ mendPpm: UPKEEP.mendFurnacePpm }));
    expect(furnace.best.kind).toBe('renew');
    expect(furnace.options.find((o) => o.kind === 'mend')!.seconds).toBeGreaterThan(furnace.best.seconds);
  });

  it('a spare that covers the trips: nothing to renew (the stock rule takes it)', () => {
    expect(decideElytra(round({ spares: [{ left: 432, mending: true, unbreaking: 3 }] })).best.kind).toBe('without');
  });
});

describe('the scaffold tool (decideDigs)', () => {
  it('two set-aside Mending netherite pickaxes and a stone one, 2000 scaffold blocks, an anvil and 30 levels: combine them', () => {
    const d = decideDigs(digs());
    expect(d.best.kind).toBe('combine');
    expect(d.best.op).toMatchObject({ cost: 2, result: { left: 625 } });
    expect(d.best.what).toBe('two netherite pickaxes set aside (184 + 198 -> 625/2031, 2 levels)');
    expect(d.without.what).toBe('the digs with stone pickaxe');
    // stone: 131 digs at 0.75 s, the rest with stone pickaxes made as it goes (0.75 s and 8.5 s a 121 digs)
    expect(Math.round(d.without.seconds)).toBe(1632);
    // netherite: (625 - 204) x 4 = 1 684 digs at 0.35 s, the rest with stone
    expect(Math.round(d.best.seconds)).toBe(906);
    expect(doneLine('digs', d, { digs: 2000, block: 'cobblestone', job: 'this build' })).toBe('upkeep: combined two netherite pickaxes set aside (184 + 198 -> 625/2031, 2 levels): the 2000 cobblestone left to dig on this build go in about 12 min less than the digs with stone pickaxe');
  });

  it('100 scaffold blocks: not (the stone pickaxe is quicker than the trip to the anvil and the renewal)', () => {
    const d = decideDigs(digs({ digs: 100 }));
    expect(d.best.kind).toBe('without');
    expect(d.options.find((o) => o.kind === 'combine')!.seconds).toBeGreaterThan(d.without.seconds);
  });

  it('too few levels for the combine, netherite ingots at home: the one that needs the fewest renewed with them', () => {
    expect(decideDigs(digs({ levels: 1 })).best.kind).toBe('without');
    const d = decideDigs(digs({ levels: 5, material: (n) => (n === 'netherite_pickaxe' ? { name: 'netherite_ingot', means: { loose: 0, boxes: 0, home: 4 } } : undefined) }));
    expect(d.best.kind).toBe('renew');
    expect(d.best.slot).toBe(1);
    expect(d.best.op).toMatchObject({ units: 1, cost: 1, result: { left: 705 } }); // only the units the digs need
  });

  it('a piece on its last renewal: never; a combine that would lose an enchantment: never', () => {
    const last = decideDigs(digs({ tools: [np(0, 184, 31), stone(2)], levels: 40, material: () => ({ name: 'netherite_ingot', means: { loose: 1, boxes: 0, home: 0 } }) }));
    expect(last.best.kind).toBe('without');
    expect(last.options.find((o) => o.kind === 'renew')?.refused).toMatch(/last renewal/);
    const silk: ToolHand = { ...np(0, 184), enchants: [M, ST] };
    const fortune: ToolHand = { ...np(1, 198), enchants: [M, FO] };
    expect(keepsAll(silk.enchants, fortune.enchants, [M, ST, FO])).toBe(false);
    expect(decideDigs(digs({ tools: [silk, fortune, stone(2)] })).options.some((o) => o.kind === 'combine')).toBe(false);
  });

  it('a usable piece is never spent: no combine with one, and with one usable netherite pickaxe nothing to do', () => {
    const d = decideDigs(digs({ tools: [np(0, 1500), np(1, 198), stone(2)] }));
    expect(d.options.some((o) => o.kind === 'combine')).toBe(false);
    expect(d.best.kind).toBe('without');
    expect(d.without.what).toBe('the digs with netherite pickaxe, stone pickaxe');
  });

  it('no anvil: the line with the combine it would let', () => {
    const d = decideDigs(digs({ anvil: undefined }));
    expect(d.best.kind).toBe('without');
    expect(askLine('digs', d.ask!, { radius: 24, job: 'this build' })).toBe('an anvil within 24 blocks of home would let me combine two netherite pickaxes set aside (184 + 198 -> 625/2031, 2 levels) and save about 12 min on this build');
  });
});

describe('carry or park (decidePark): a slot carried for nothing is a slot the rounds could fill', () => {
  // the live finding: six set-aside Mending netherite pickaxes carried at a map art (no experience there), 1 free slot
  const six: ParkItem[] = [0, 1, 2, 3, 4, 5].map((slot) => ({ slot, name: 'netherite_pickaxe', count: 1, why: 'mending' }));
  const rocketStacks: ParkItem[] = [10, 11, 12].map((slot) => ({ slot, name: 'firework_rocket', count: 64, why: 'rockets' }));
  it('a long build, nothing that mends them there: all parked at once (one chest visit), the rounds they save', () => {
    const d = decidePark({ items: six, need: 2000, carried: 128, roundS: 2 * walkSeconds(216), mendPpm: 0 });
    expect(d.park.map((p) => p.slot)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(d.rounds).toBeCloseTo(2000 / 128 - 2000 / (128 + 6 * 64)); // 11.7 fewer rounds of two trips each
    expect(d.save).toBeCloseTo(d.rounds * 2 * walkSeconds(216) - UPKEEP.parkS);
    expect(parkLine(d.park.map((p) => p.name), undefined, d)).toBe(`upkeep: put 6 netherite pickaxes set aside for mending (nothing mends them here; the mend chore takes them back) into the home chests: 6 more slots, about 11.7 fewer fetch rounds, about ${Math.round(d.save / 60)} min less`);
  });
  it('carried: where the job mends them (the surplus rockets still go), with no round left, or when the slots save less than the park and MIN_SAVE_S', () => {
    expect(decidePark({ items: six, need: 2000, carried: 128, roundS: 112, mendPpm: 0.375 })).toMatchObject({ park: [], why: 'mended where the job runs' });
    expect(decidePark({ items: [...six, ...rocketStacks], need: 2000, carried: 128, roundS: 112, mendPpm: 0.375 }).park.map((x) => x.slot)).toEqual([10, 11, 12]);
    expect(decidePark({ items: six, need: 0, carried: 128, roundS: 112, mendPpm: 0 }).park).toEqual([]);
    const small = decidePark({ items: [six[0]!], need: 50, carried: 128, roundS: 112, mendPpm: 0 });
    expect(small.park).toEqual([]);
    expect(small.save).toBeLessThan(UPKEEP.minSaveS);
    expect(decidePark({ items: [], need: 2000, carried: 128, roundS: 112, mendPpm: 0 }).why).toBe('nothing carried for nothing');
  });
  it('rockets with no fireworks box: fireworksKeep or what the trips burn and one flight wants at hand, the hotbar kept first; fireworksKeep 0 keeps all', () => {
    const one = estimateRockets(216, Math.min(60, 216 / 10 + 12));
    expect(rocketsKeep(64, 7, 216, 60)).toBe(Math.max(64, 7 * one + 2 * one));
    expect(rocketsKeep(64, 40, 216, 60)).toBe(40 * one + 2 * one);
    expect(rocketsKeep(64, 0, 216, 60)).toBe(64);
    expect(rocketsKeep(0, 7, 216, 60)).toBe(Infinity);
    // 480 loose in 8 stacks, the hotbar's slot 0 among them: keep 64 = slot 0 whole, the other 7 stacks can go
    const stacks = [0, 9, 10, 11, 12, 13, 14, 15].map((slot) => ({ slot, count: slot === 15 ? 32 : 64 }));
    const h = rocketHold(stacks, 64);
    expect(h.get(0)).toBe(64);
    expect([...h].filter(([, k]) => k === 0).map(([slot]) => slot)).toEqual([9, 10, 11, 12, 13, 14, 15]);
    expect(rocketHold(stacks, 100).get(9)).toBe(36); // a stack kept in part stays
    const d = decidePark({ items: [...six.slice(0, 3), ...rocketStacks], need: 1500, carried: 128, roundS: 112, mendPpm: 0 });
    expect(parkLine(['netherite_pickaxe', 'netherite_pickaxe', 'netherite_pickaxe'], { n: 192, keep: 64 }, d)).toMatch(/^upkeep: put 3 netherite pickaxes set aside for mending \(nothing mends them here; the mend chore takes them back\) and 192 rockets over the 64 kept \(no fireworks box\) into the home chests: 6 more slots, about [\d.]+ fewer fetch rounds, about \d+ min less$/);
    expect(parkLine([], { n: 192, keep: 64 }, d)).not.toMatch(/mend chore/);
    // every line within a chat reply (256 characters), the longest shapes too
    const big = decidePark({ items: [...six, ...rocketStacks, ...rocketStacks.map((x) => ({ ...x, slot: x.slot + 10 }))], need: 9000, carried: 64, roundS: 600, mendPpm: 0 });
    expect(parkLine(['netherite_pickaxe', 'netherite_pickaxe', 'diamond_sword', 'netherite_shovel', 'netherite_axe'], { n: 1920, keep: 640 }, big).length).toBeLessThanOrEqual(256);
    expect(parkLine(['netherite_pickaxe', 'diamond_sword', 'netherite_shovel', 'netherite_axe'], undefined, big)).toMatch(/^upkeep: put 4 items set aside/);
    const long = decideElytra(round({ trips: 400, blocks: 900, levels: 100, membranes: { loose: 0, boxes: 0, home: 64 } }));
    expect(doneLine('elytra', long, { trips: 400, job: 'this build' }).length).toBeLessThanOrEqual(256);
  });
  it('the words', () => {
    expect(piecesWords(['netherite_pickaxe', 'diamond_sword', 'netherite_pickaxe'])).toBe('2 netherite pickaxes and a diamond sword');
    expect(piecesWords(['shears', 'shears'])).toBe('2 shears');
  });
});

describe('the chore with a Mending elytra (mendOrRenew)', () => {
  it('the anvil is quicker than the mend chore by hours; never the last renewal', () => {
    const p = ely(60);
    const op = { kind: 'material' as const, target: p, units: 4, material: 'phantom_membrane', cost: 4, result: { left: 432, repairCost: 1, enchants: [...p.enchants] }, gain: 372 };
    const m = mendOrRenew(op, 3, { loose: 4, boxes: 0, home: 0 }, UPKEEP.mendChorePpm);
    expect(m.renew).toBe(true);
    expect(Math.round(m.renewS)).toBe(66); // the visit 5.6 s, the price 60 s
    expect(Math.round(m.mendS / 60)).toBe(496); // 186 points at 0.375 a minute
    expect(mendOrRenew({ ...op, result: { ...op.result, repairCost: 63 } }, 3, { loose: 4, boxes: 0, home: 0 }, UPKEEP.mendChorePpm).renew).toBe(false);
  });
});

// ---- the controller on fakes ----------------------------------------------------------------------------------------
type Slots = (ItemStack | null)[];
const item = (name: string, o: Partial<ItemStack> = {}): ItemStack => ({ name, networkId: 1, count: 1, metadata: 0, ...o });
const elyItem = (left: number, o: Partial<ItemStack> = {}): ItemStack => item('elytra', { damage: 432 - left, enchants: [M, U3], ...o });
const pick = (left: number, o: Partial<ItemStack> = {}): ItemStack => item('netherite_pickaxe', { damage: 2031 - left, enchants: [M, U3, E5], ...o });
const empty = (): Slots => Array.from({ length: 36 }, () => null);

function fakeDeps(o: { slots: Slots; worn?: ItemStack | null; level?: number; anvil?: Vec3 | undefined; home?: number; settings?: Record<string, unknown>; chore?: boolean }) {
  const slots = o.slots;
  const armour: (ItemStack | null)[] = [null, o.worn ?? null, null, null];
  const calls: string[] = [];
  const said: string[] = [];
  const clock = { now: 1_000_000 };
  let level = o.level ?? 30;
  const settings: Record<string, unknown> = { toolWearLimit: 10, mendAt: 10, autoRepair: true, autoMend: true, autoFly: true, ...o.settings };
  const elytraState = (): ElytraState => {
    const back = armour[1];
    const left = (s: ItemStack): number => 432 - (s.damage ?? 0);
    const mend = (s: ItemStack): boolean => (s.enchants ?? []).some((e) => e.id === 26);
    const carried = slots.map((s, i) => ({ s, i })).filter((x) => x.s?.name === 'elytra');
    const current = back ? { source: 'back' as const, left: left(back), mending: mend(back) } : carried[0] ? { source: 'kit' as const, slot: carried[0].i, left: left(carried[0].s!), mending: mend(carried[0].s!) } : undefined;
    const spares = carried.slice(back ? 0 : 1).map((x) => ({ source: 'loose' as const, slot: x.i, left: left(x.s!), mending: mend(x.s!) }));
    return { ...(current ? { current } : {}), spares, home: 0, homeInReach: false };
  };
  const count = (names: readonly string[]): number => slots.reduce((a, s) => a + (s && names.includes(s.name) ? s.count : 0), 0);
  const d: RepairDeps = {
    processes: new ProcessManager(),
    settings: { get: ((k: string) => settings[k]) as never },
    inventory: { slots, window: (id) => (id === 120 ? { slots: armour } : undefined) },
    elytra: elytraState,
    level: () => level,
    position: () => ({ x: 0.5, y: 0, z: 0.5 }),
    home: () => ({ x: 0, y: 0, z: 0 }),
    anvils: () => (o.anvil ? [o.anvil] : []),
    available: (names) => ({ loose: count(names), boxes: 0, home: o.home ?? 0, homeInReach: (o.home ?? 0) > 0 }),
    fetch: (names, n) => {
      calls.push(`fetch ${n} ${names.join(',')}`);
      const got = Math.min(n, o.home ?? 0);
      const free = slots.findIndex((s, i) => i >= 9 && !s);
      if (got > 0) slots[free] = item(names[0]!, { count: got });
      return Promise.resolve({ loose: count(names) });
    },
    walkTo: () => {
      calls.push('walk');
      return Promise.resolve({ ok: true as const });
    },
    inReach: () => true,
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
        const p = pieceOf(t);
        level -= p ? 4 : 0;
        return Promise.resolve({ ok: true, slot: u.input, levelsBefore: before, levelsAfter: level, item: slots[u.input] });
      },
    },
    wear: (from) => {
      calls.push(`wear ${from}`);
      armour[1] = slots[from]!;
      slots[from] = null;
      return Promise.resolve({ ok: true });
    },
    isDay: () => true,
    threat: () => undefined,
    cancel: () => undefined,
    idle: () => o.chore === true, // (the chore stays out of the upkeep's cases: a build holds the body there)
    say: (l) => said.push(l),
    now: () => clock.now,
  };
  return { d, calls, said, slots, armour, settings, clock };
}

describe('RepairController.upkeep (a fetch round at home)', () => {
  const anvil = { x: 2, y: 0, z: 0 };
  const trips: UpkeepUse = { job: 'this build', trips: { count: 20, blocks: 216 } };

  // (decision 0121 addendum 6: a Mending elytra is renewed only worn, 44 or under, with nothing to mend it)
  it('a worn Mending elytra at 44 with nothing to mend it, membranes in a home chest, an anvil, 20 trips: fetched, renewed, put on again, one line', async () => {
    const f = fakeDeps({ slots: empty(), worn: elyItem(44), anvil, home: 8, settings: { autoMend: false } });
    const r = await new RepairController(f.d).upkeep(trips, () => false);
    expect(f.calls).toEqual(['fetch 4 phantom_membrane', 'takeOff 10', 'use input 10 material 9x4', 'wear 10']); // (the anvil in reach: no walk)
    expect(f.armour[1]?.damage).toBe(0);
    expect(r.lines).toEqual(['upkeep: renewed the elytra with 4 phantom membranes (4 levels): the 20 trips left on this build fly in about 10 min less than walking']);
    expect(r.asks).toEqual([]);
    expect(r.logs[0]).toMatch(/^upkeep: the elytra 44\/432 for 20 trips of 216 blocks: renew 4 phantom membranes/);
    // autoMend on: not renewed, nothing asked (the trips are walked or it is mended)
    const kept = fakeDeps({ slots: empty(), worn: elyItem(44), anvil, home: 8 });
    const k = await new RepairController(kept.d).upkeep(trips, () => false);
    expect(kept.calls).toEqual([]);
    expect(k.lines).toEqual([]);
    expect(k.asks).toEqual([]);
  });

  it('1 trip left: nothing done, nothing said; autoFly or autoRepair off: nothing looked at', async () => {
    const f = fakeDeps({ slots: empty(), worn: elyItem(51), anvil, home: 8 });
    const r = await new RepairController(f.d).upkeep({ ...trips, trips: { count: 1, blocks: 216 } }, () => false);
    expect(f.calls).toEqual([]);
    expect(r.lines).toEqual([]);
    expect(r.asks).toEqual([]);
    f.settings.autoFly = false; // every trip walked whatever the elytra: nothing to look at
    expect(await new RepairController(f.d).upkeep(trips, () => false)).toEqual({ lines: [], asks: [], logs: [] });
    f.settings.autoFly = true;
    f.settings.autoRepair = false;
    expect(await new RepairController(f.d).upkeep(trips, () => false)).toEqual({ lines: [], asks: [], logs: [] });
  });

  it('no anvil: nothing done, the line for the owner', async () => {
    const f = fakeDeps({ slots: empty(), worn: elyItem(44), home: 8, settings: { autoMend: false } });
    const r = await new RepairController(f.d).upkeep(trips, () => false);
    expect(f.calls).toEqual([]);
    expect(r.lines).toEqual([]);
    expect(r.asks).toEqual(['an anvil within 24 blocks of home would let me renew the elytra (4 phantom membranes, 4 levels) and save about 10 min on this build']);
  });

  it('two set-aside netherite pickaxes and a stone one, 2000 scaffold blocks: the two combined at the anvil', async () => {
    const slots = empty();
    slots[0] = pick(184);
    slots[1] = pick(198);
    slots[2] = item('stone_pickaxe');
    const f = fakeDeps({ slots, anvil, level: 30 });
    const r = await new RepairController(f.d).upkeep({ job: 'this build', digs: { count: 2000, block: 'cobblestone', fallback: 'stone_pickaxe' } }, () => false);
    expect(f.calls).toEqual(['use input 0 material 1x1']); // the base the cheaper way round (a tie: the first), the other one spent
    expect(slots[1]).toBeNull();
    expect(slots[0]?.damage).toBe(2031 - 625);
    expect(slots[2]?.name).toBe('stone_pickaxe');
    expect(r.lines[0]).toMatch(/^upkeep: combined two netherite pickaxes set aside \(184 \+ 198 -> 625\/2031, \d+ levels?\): the 2000 cobblestone left to dig on this build go in about 12 min less than the digs with stone pickaxe$/);
  });

  it('carry or park: three set-aside Mending pickaxes at a site with no experience, 1500 blocks still to fetch: parked in one visit, one line, kept to take back', async () => {
    const slots = empty();
    slots[0] = pick(0);
    slots[1] = pick(10);
    slots[2] = pick(150);
    slots[3] = item('netherite_pickaxe', { damage: 31 }); // usable, no Mending: the digs' pickaxe, kept
    slots[4] = item('stone_pickaxe', { damage: 125 }); // worn, no Mending: the build's own park of worn tools (decision 0167)
    slots[5] = item('gray_terracotta', { count: 64 });
    slots[6] = item('gray_terracotta', { count: 64 });
    const f = fakeDeps({ slots, anvil });
    const parks: number[][] = [];
    f.d.park = (sl) => {
      parks.push([...sl]);
      const parked: Record<string, number> = {};
      for (const i of sl) {
        parked[slots[i]!.name] = (parked[slots[i]!.name] ?? 0) + 1;
        slots[i] = null;
      }
      return Promise.resolve({ parked });
    };
    const c = new RepairController(f.d);
    const use: UpkeepUse = { job: 'this build', rounds: { need: 1500, carried: 128, blocks: 216 } };
    const r = await c.upkeep(use, () => false);
    expect(parks).toEqual([[0, 1, 2]]);
    expect(r.lines).toEqual([expect.stringMatching(/^upkeep: put 3 netherite pickaxes set aside for mending \(nothing mends them here; the mend chore takes them back\) into the home chests: 3 more slots, about 7\.0 fewer fetch rounds, about \d+ min less$/)]);
    expect(r.logs).toEqual([expect.stringMatching(/^upkeep: 3 set-aside Mending pieces \(netherite_pickaxe 0\/2031, netherite_pickaxe 10\/2031, netherite_pickaxe 150\/2031\): park: 3 slots: 7\.0 fewer rounds of 114 s/)]);
    expect([...c.parked]).toEqual([['netherite_pickaxe', 3]]);
    expect(slots[3]?.name).toBe('netherite_pickaxe');
    c.unpark('netherite_pickaxe');
    expect(c.parked.get('netherite_pickaxe')).toBe(2);
    // where the job mends them (a source at hand), or with autoRepair off: carried, nothing moved
    slots[0] = pick(0);
    const g = await new RepairController(f.d).upkeep({ ...use, mendPpm: 4.2 }, () => false);
    expect(parks).toHaveLength(1);
    expect(g.logs[0]).toMatch(/: carry: mended where the job runs$/);
    f.settings.autoRepair = false;
    expect((await new RepairController(f.d).upkeep(use, () => false)).logs).toEqual([]);
    expect(parks).toHaveLength(1);
  });

  it('carry or park, rockets: no fireworks box, 448 loose: the stacks beyond what the trips need go with the pieces; with a fireworks box all stay', async () => {
    const slots = empty();
    slots[0] = item('firework_rocket', { count: 64 });
    for (const i of [9, 10, 11, 12, 13, 14]) slots[i] = item('firework_rocket', { count: 64 });
    slots[1] = pick(0);
    slots[5] = item('gray_terracotta', { count: 64 });
    slots[6] = item('gray_terracotta', { count: 64 });
    const f = fakeDeps({ slots, anvil, settings: { fireworksKeep: 64, flyMaxClimb: 60 } });
    const parks: number[][] = [];
    f.d.park = (sl) => {
      parks.push([...sl]);
      const parked: Record<string, number> = {};
      for (const i of sl) {
        parked[slots[i]!.name] = (parked[slots[i]!.name] ?? 0) + slots[i]!.count;
        slots[i] = null;
      }
      return Promise.resolve({ parked });
    };
    const c = new RepairController(f.d);
    // 3 trips of 216 blocks left (the one back and one round): keep max(64, what they burn and one flight wants)
    const use: UpkeepUse = { job: 'this build', trips: { count: 3, blocks: 216 }, rounds: { need: 1500, carried: 128, blocks: 216 } };
    const r = await c.upkeep(use, () => false);
    expect(parks).toEqual([[1, 9, 10, 11, 12, 13, 14]]);
    expect(slots[0]?.count).toBe(64); // the hotbar's stack kept
    expect(r.lines).toEqual([expect.stringMatching(/^upkeep: put a netherite pickaxe set aside for mending \(nothing mends it here; the mend chore takes it back\) and 384 rockets over the 64 kept \(no fireworks box\) into the home chests: 7 more slots, /)]);
    expect([...c.parked]).toEqual([['netherite_pickaxe', 1]]); // the rockets are no piece to take back
    // a fireworks box carried: the loose rockets stay (the box refills the hotbar; decision 0097)
    const g = empty();
    for (const i of [0, 9, 10]) g[i] = item('firework_rocket', { count: 64 });
    g[2] = item('gray_terracotta', { count: 64 });
    g[3] = item('undyed_shulker_box');
    const h = fakeDeps({ slots: g, anvil, settings: { fireworksKeep: 64, flyMaxClimb: 60 } });
    const boxRaw = { extra: { nbt: { nbt: { value: { Items: { value: { value: [{ Name: { value: 'minecraft:firework_rocket' }, Count: { value: 64 } }] } } } } } } };
    h.d.inventory = { ...h.d.inventory, rawItem: (_w: number, i: number) => (i === 3 ? boxRaw : undefined) };
    const parked: number[][] = [];
    h.d.park = (sl) => {
      parked.push([...sl]);
      return Promise.resolve({ parked: {} });
    };
    expect((await new RepairController(h.d).upkeep(use, () => false)).lines).toEqual([]);
    expect(parked).toEqual([]);
  });

  it('a pickaxe on its last renewal: never touched', async () => {
    const slots = empty();
    slots[0] = pick(184, { repairCost: 31 });
    slots[1] = item('netherite_ingot');
    slots[2] = item('stone_pickaxe');
    const f = fakeDeps({ slots, anvil, level: 40 });
    const r = await new RepairController(f.d).upkeep({ job: 'this build', digs: { count: 2000, block: 'cobblestone', fallback: 'stone_pickaxe' } }, () => false);
    expect(f.calls).toEqual([]);
    expect(r.lines).toEqual([]);
    expect(r.logs[0]).toMatch(/last renewal/);
  });
});

describe('the renewal chore and a Mending elytra', () => {
  const anvil = { x: 2, y: 0, z: 0 };
  // decision 0121 addendum 6: from Track K9 to EL1 the chore renewed one whenever the anvil was quicker than experience
  it('a Mending elytra low on uses: left to mending while a source keeps it up; worn with nothing to mend it, renewed', () => {
    const slots = empty();
    slots[1] = elyItem(60);
    slots[2] = item('phantom_membrane', { count: 4 });
    const f = fakeDeps({ slots, anvil, chore: true });
    expect(new RepairController(f.d).chore.reason()).toMatch(/^the elytra has Mending and autoMend keeps it up/);
    slots[1] = elyItem(40);
    f.settings.autoMend = false;
    const c = new RepairController(f.d);
    expect(c.chore.reason()).toBeUndefined();
    expect(c.chore.running).toBe(true); // (started as it was added)
  });

  it('no anvil near home: the line once, not again at the next check', () => {
    const slots = empty();
    slots[1] = elyItem(40);
    slots[2] = item('phantom_membrane', { count: 4 });
    const f = fakeDeps({ slots, chore: true, settings: { autoMend: false } });
    const c = new RepairController(f.d);
    expect(c.chore.wants()).toBe(false);
    expect(c.chore.reason()).toBe('no anvil within 24 blocks of me or of home'); // (Track K10: the one by home counts too)
    f.clock.now += 3_600_000;
    expect(c.chore.wants()).toBe(false);
    expect(f.said).toEqual(['an anvil within 24 blocks of home would let me renew the elytra (4 phantom membranes, 4 levels) and fly the trips I walk now']);
  });
});

describe('the mend chore takes a parked piece back at home before it mends', () => {
  it('none carried low, one parked: the pass takes it out of the home chests first, then mends; none parked: no pass', async () => {
    const order: string[] = [];
    let parked: string | undefined = 'netherite_pickaxe';
    const job = {
      phase: 'starting',
      aborted: undefined,
      planLine: () => undefined, // (Track XP1: the chore logs its planner's choice as it starts)
      run: () => {
        order.push(`run (${job.phase})`);
        return Promise.resolve({ line: 'mend: netherite_pickaxe 0 -> 2031', uses: 2031, steps: [], why: 'every Mending piece is mended' });
      },
    };
    const d: MendChoreDeps = {
      processes: { userProcesses: () => [] },
      settings: { get: () => true },
      isDay: () => true,
      home: () => ({ x: 0, y: 64, z: 0 }),
      position: () => ({ x: 3, y: 64, z: 0 }),
      threat: () => undefined,
      pieces: () => [],
      busy: () => false,
      job: () => job as unknown as MendJob,
      cancel: () => undefined,
      parked: () => parked,
      bringBack: (name) => {
        order.push(`bring ${name}`);
        parked = undefined;
        return Promise.resolve(true);
      },
      now: () => 10_000,
    };
    const chore = new MendChore(d);
    expect(chore.wants()).toBe(true);
    chore.start();
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(order).toEqual(['bring netherite_pickaxe', 'run (the netherite_pickaxe out of the chests at home)']);
    expect(chore.last?.uses).toBe(2031);
    // none parked, none carried low: no pass (as before)
    const none = new MendChore({ ...d, parked: () => undefined });
    expect(none.wants()).toBe(false);
  });
});

describe('the unload with no fireworks box: the loose rockets over fireworksKeep go like loot (skills/home/unloader.ts)', () => {
  const chest: PlanChest = { key: 'c', pos: { x: 3, y: 0, z: 0 }, kind: 'chest', free: 27, contents: {}, room: {}, boxes: { empty: 0, full: 0 } };
  const rockets = (n: number[]): UnloadSlot[] => n.map((slot) => ({ slot, name: 'firework_rocket', count: slot === 15 ? 32 : 64 }));
  it('480 loose rockets, fireworksKeep 64: the hotbar stack stays, 416 are stored; before (fireworksKeep 0) or with a fireworks box: all stay', () => {
    const slots = rockets([0, 9, 10, 11, 12, 13, 14, 15]);
    const p = planUnload(slots, [chest], { fireworksKeep: 64 });
    expect(p.kept.filter((k) => k.name === 'firework_rocket').reduce((a, k) => a + k.count, 0)).toBe(64);
    expect(p.moves.filter((m) => m.name === 'firework_rocket').reduce((a, m) => a + m.count, 0)).toBe(416);
    expect(p.moves.some((m) => m.slot === 0)).toBe(false);
    for (const opts of [{ fireworksKeep: 0 }, {}]) {
      const q = planUnload(slots, [chest], opts);
      expect(q.moves.filter((m) => m.name === 'firework_rocket')).toEqual([]);
    }
    const boxed: UnloadSlot[] = [...slots, { slot: 17, name: 'undyed_shulker_box', count: 1, boxUsed: 10, flightKit: true, boxItems: { firework_rocket: 640 } }];
    expect(planUnload(boxed, [chest], { fireworksKeep: 64 }).moves.filter((m) => m.name === 'firework_rocket')).toEqual([]);
    expect(looseRocketKeep(boxed, 64).size).toBe(0);
    // 100 kept: slot 0 whole and 36 of slot 9 (its other 28 stored)
    const k = looseRocketKeep(slots, 100);
    expect([k.get(0), k.get(9), k.get(10)]).toEqual([64, 36, 0]);
  });
});

// ---- the build's hooks ----------------------------------------------------------------------------------------------
describe('the build asks at home: the trips and digs it still expects, the alert once a build', () => {
  it('BuildJob.expectedUse: the rounds from what is carried against what the cells left need, the scaffold digs so far over the cells done', () => {
    // the first round's take at home, nothing placed yet: 192 gray terracotta to place, 64 carried: 2 rounds after this one
    const first = { stats: { processed: 0, scaffoldsRemoved: 0 }, rounds: 0, remainingCells: () => 192, needAhead: () => new Map([['gray_terracotta', 192]]), d: { have: (k: string) => (k === 'gray_terracotta' ? 64 : 0) } };
    expect(BuildJob.prototype.expectedUse.call(first as unknown as BuildJob)).toEqual({ rounds: 2, scaffoldDigs: 0, cellsLeft: 192, need: 128, carried: 64 });
    // nothing carried for them: the rounds so far over the cells done; the scaffold dug so far over the cells done
    const later = { stats: { processed: 64, scaffoldsRemoved: 40 }, rounds: 1, remainingCells: () => 128, needAhead: () => new Map([['stone', 128]]), d: {} };
    expect(BuildJob.prototype.expectedUse.call(later as unknown as BuildJob)).toEqual({ rounds: 2, scaffoldDigs: 80, cellsLeft: 128, need: 128, carried: 0 });
    expect(BuildJob.prototype.expectedUse.call({ ...later, stats: { processed: 0, scaffoldsRemoved: 0 } } as unknown as BuildJob)).toEqual({ rounds: 0, scaffoldDigs: 0, cellsLeft: 128, need: 128, carried: 0 });
  });

  it('boxDistance and digsOf', () => {
    expect(boxDistance({ min: { x: 200, y: 64, z: 0 }, max: { x: 220, y: 64, z: 10 } }, { x: 0.5, z: 5 })).toBeCloseTo(199.5);
    expect(boxDistance({ min: { x: 0, y: 64, z: 0 }, max: { x: 9, y: 64, z: 9 } }, { x: 5, z: 5 })).toBe(0);
    const world = { blockAt: (p: Vec3) => ({ name: p.y === 64 ? 'minecraft:cobblestone' : p.y === 65 ? 'minecraft:dirt' : 'minecraft:air' }) };
    const spec = { kind: 'clear', label: 'clear', box: { min: { x: 0, y: 64, z: 0 }, max: { x: 3, y: 66, z: 3 } }, places: [] } as unknown as BuildSpec;
    expect(digsOf(spec, world as never)).toEqual({ count: 16, block: 'cobblestone' }); // dirt needs no pickaxe, air no dig
    expect(digsOf({ ...spec, kind: 'file' } as unknown as BuildSpec, world as never)).toBeUndefined();
  });

  it('a fetch round at home: one trip back and two a round left, the scaffold digs; the alert once a build; away from home: nothing', async () => {
    const asked: UpkeepUse[] = [];
    const said: { l: string; tag?: TagLike | undefined }[] = [];
    let at = { x: 0.5, y: 64, z: 0.5 };
    const done: UpkeepDone = { lines: ['upkeep: renewed ...'], asks: ['an anvil within 24 blocks of home would let me ...'], logs: [] };
    const h = {
      position: () => at,
      home: () => ({ x: 0, y: 64, z: 0 }),
      flyMin: () => 20,
      inventory: { count: (k: string) => (k === 'dirt' ? 30 : k === 'cobblestone' ? 12 : 0) },
      log: silentLogger,
      say: (l: string, tag?: TagLike) => said.push({ l, tag }),
      upkeep: (use: UpkeepUse) => {
        asked.push(use);
        return Promise.resolve(done);
      },
    } as unknown as UpkeepHost;
    const c = new BuildUpkeep(h, BUILD_ALERT);
    const job = { expectedUse: () => ({ rounds: 3, scaffoldDigs: 500, cellsLeft: 900, need: 700, carried: 200 }), box: { min: { x: 216, y: 64, z: 0 }, max: { x: 250, y: 64, z: 30 } }, plan: { spec: { label: 'art' } } };
    await c.round(job, 'fetch round 2', () => false);
    expect(asked[0]).toMatchObject({ job: 'this build', trips: { count: 7 }, digs: { count: 500, block: 'dirt', fallback: 'stone_pickaxe' }, rounds: { need: 700, carried: 200 }, home: { x: 0, y: 64, z: 0 } });
    expect(asked[0]!.trips!.blocks).toBeCloseTo(215.5);
    await c.round(job, 'fetch round 3', () => false);
    expect(said.map((s) => s.l)).toEqual(['upkeep: renewed ...', 'an anvil within 24 blocks of home would let me ...', 'upkeep: renewed ...']);
    expect(said[1]!.tag).toBe(BUILD_ALERT);
    at = { x: UPKEEP_HOME + 10, y: 64, z: 0 };
    await c.round(job, 'fetch round 4', () => false);
    expect(asked).toHaveLength(2);
  });
});
