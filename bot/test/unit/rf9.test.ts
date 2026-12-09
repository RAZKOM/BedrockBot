// Track RF9: round 8's notes outside the flight (the Realm, 2026-12-09). F4 (a stash box that did not open) is in
// skills/stash.test.ts. Here: F5 (a throw picked back up by the walk to a kill's orbs, the throw's log line), W8 (an
// empty furnace is no source), W9 (a smelt sized to the time bound and its line), W10 (fuel out of the chests at home),
// W11 (the unload's start count), W12 (the hold goes to the piece that needs the points most; a hold a fight takes at
// once is none) and W15 (a pickup's log line).
import { describe, expect, it } from 'vitest';
import { smeltLine } from '../../src/chat/commands-smelt.ts';
import { emptiedSlots, startCount, unloadStartLine, type UnloadSlot } from '../../src/skills/home/unloader.ts';
import { pickupLine } from '../../src/skills/inventory/thrown.ts';
import { gearPieces, turnPiece, type GearInventory } from '../../src/skills/survival/mend.ts';
import { ENCH_MENDING, maxDurability } from '../../src/skills/survival/tools.ts';
import { MendHand, ORB_THROW_R, type MendHandDeps } from '../../src/tasks/mend-hand.ts';
import { chooseMendSource, MEND_HOME_FUEL, MendJob, smeltFit, stepDone, type MendJobDeps, type MendSourceState } from '../../src/tasks/process/mend.ts';
import type { SmeltJobResult } from '../../src/tasks/process/smelt.ts';
import type { EntityInfo, ItemStack, Vec3 } from '../../src/world/types.ts';

const tool = (name: string, left: number, mending = true): ItemStack => ({ name, count: 1, damage: maxDurability(name)! - left, ...(mending ? { enchants: [{ id: ENCH_MENDING, lvl: 1 }] } : {}) }) as ItemStack;
const invOf = (slots: (ItemStack | null)[], selected = 0): GearInventory & { slots: (ItemStack | null)[]; selected: number } => ({
  slots: Array.from({ length: 36 }, (_, i) => slots[i] ?? null),
  selected,
  window: () => undefined,
});
const orb = (id: number, x: number): EntityInfo => ({ runtimeId: BigInt(id), type: 'minecraft:xp_orb', pos: { x, y: 0, z: 0 } }) as EntityInfo;

/** A hand over a fake inventory; `onWait` runs at every tick waited (a fight taking the hand, orbs picked up). */
function handRig(o: { slots: (ItemStack | null)[]; selected?: number; throws?: Vec3[]; walk?: boolean; onWait?: (tick: number, inv: { selected: number }) => void }) {
  const inv = invOf(o.slots, o.selected ?? 0);
  const ents = new Map<bigint, EntityInfo>();
  const log: string[] = [];
  const selects: number[] = [];
  const walks: Vec3[] = [];
  let ticks = 0;
  const d: MendHandDeps = {
    inventory: inv,
    select: (s) => {
      selects.push(s);
      inv.selected = s;
    },
    swap: () => Promise.resolve({ ok: true }),
    entities: () => ents,
    position: () => ({ x: 0, y: 0, z: 0 }),
    ...(o.walk
      ? {
          walkTo: (p: Vec3) => {
            walks.push(p);
            return Promise.resolve(true);
          },
        }
      : {}),
    ...(o.throws ? { throws: () => o.throws! } : {}),
    threat: () => undefined,
    handFree: () => true,
    settings: () => ({ on: true, toolWearLimit: 10, mendAt: 10 }),
    waitTicks: (n) => {
      ticks += n;
      o.onWait?.(ticks, inv);
      return Promise.resolve();
    },
    log: { info: (m: string) => log.push(m), warn: (m: string) => log.push(m), error: (m: string) => log.push(m), debug: () => undefined },
  };
  return { hand: new MendHand(d), inv, ents, log, selects, walks };
}

/** Every microtask the hand's chain queues (the fakes never wait on a timer). */
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('W12: the hold goes to the piece that needs the points most', () => {
  it('a damaged Mending pickaxe in the hand keeps the orbs: no hold for a carried axe 2 uses short (before: the axe got the hand)', () => {
    const held = gearPieces(invOf([tool('netherite_pickaxe', 1050), null, null, null, tool('netherite_axe', 2029)], 0), 10, 10);
    expect(turnPiece(held)).toBeUndefined();
    // the axe in the hand, the pickaxe carried: the pickaxe gets the turn
    const axe = gearPieces(invOf([tool('netherite_pickaxe', 1050), null, null, null, tool('netherite_axe', 2029)], 4), 10, 10);
    expect(turnPiece(axe)?.name).toBe('netherite_pickaxe');
    // a full Mending piece (or one without Mending) in the hand takes nothing: the carried one gets the turn as before
    const sword = gearPieces(invOf([tool('netherite_sword', 2031), tool('elytra', 100)], 0), 10, 10);
    expect(turnPiece(sword)?.name).toBe('elytra');
    // `!mend <piece>` still names its piece
    expect(turnPiece(held, 'netherite_axe')?.name).toBe('netherite_axe');
  });

  it('the watcher leaves the hand on the needier piece it holds: no select, no hold', async () => {
    const r = handRig({ slots: [tool('netherite_pickaxe', 1050), null, null, null, tool('netherite_axe', 2029)], selected: 0 });
    r.ents.set(1n, orb(1, 1));
    r.hand.tick();
    await flush();
    expect(r.selects).toEqual([]);
    expect(r.hand.stats.holds).toBe(0);
    expect(r.log.some((l) => l.includes('held the netherite_axe'))).toBe(false);
  });

  it('a hold a fight takes the hand from at once is none: not counted, and the same orbs start the next hold (before: counted, the watcher quiet 200 ticks)', async () => {
    let fight = true;
    const r = handRig({
      slots: [tool('netherite_sword', 2031, false), null, null, null, tool('netherite_axe', 2031), tool('elytra', 143)],
      selected: 4,
      onWait: (_t, inv) => {
        if (fight && inv.selected === 5) inv.selected = 4; // the guard's fight puts the axe back in the hand
      },
    });
    r.ents.set(1n, orb(1, 1));
    r.hand.tick();
    await flush();
    expect(r.hand.stats.holds).toBe(0);
    expect(r.hand.stats.skipped.taken).toBe(1);
    expect(r.log).toContain('mend: no hold of the elytra for orbs: the hand was taken (hotbar slot 4: netherite_axe) at once');
    fight = false;
    r.hand.tick();
    await flush();
    // (the orb never comes in this rig: a hold that mended nothing, Track XP1 W3: not counted as one)
    expect(r.hand.stats.skipped.nothing).toBe(1);
    expect(r.log.some((l) => /^mend: the hold of the elytra for orbs mended nothing in \d+ ticks/.test(l))).toBe(true);
  });
});

describe('F5: the walk to the orbs keeps off the bot\'s own throws', () => {
  it('orbs lying by a throw are not walked to (on the Realm that walk picked the 7 thrown rotten flesh back up)', async () => {
    const r = handRig({ slots: [tool('netherite_sword', 2031, false), tool('elytra', 143)], walk: true, throws: [{ x: 5.5, y: 0, z: 1 }] });
    r.ents.set(1n, orb(1, 5));
    const prep = await r.hand.prepare();
    await r.hand.hold(prep!, 'orbs');
    expect(r.walks).toEqual([]);
    expect(r.log).toContain('mend: no walk to the orbs 5.0 blocks off: they lie by what I threw away (the walk would pick it back up)');
    // a throw farther than ORB_THROW_R from them: the walk goes
    const far = handRig({ slots: [tool('netherite_sword', 2031, false), tool('elytra', 143)], walk: true, throws: [{ x: 5 + ORB_THROW_R + 1, y: 0, z: 0 }] });
    far.ents.set(1n, orb(1, 5));
    await far.hand.hold((await far.hand.prepare())!, 'orbs');
    expect(far.walks).toHaveLength(1);
  });
});

describe('W15: a pickup has a log line', () => {
  it('pickupLine names the item, the place and an own throw that came back', () => {
    const lead = { type: 'minecraft:item', pos: { x: 240.4, y: 72, z: -124.6 }, item: { name: 'minecraft:lead', count: 1, networkId: 1, metadata: 0 } };
    expect(pickupLine(lead, false)).toBe('pickup: 1 lead at 240 72 -125');
    expect(pickupLine({ ...lead, item: { name: 'rotten_flesh', count: 7, networkId: 2, metadata: 0 } }, true)).toBe('pickup: 7 rotten_flesh at 240 72 -125 (my own throw, back)');
    expect(pickupLine({ type: 'minecraft:xp_orb', pos: lead.pos }, false)).toBeUndefined();
  });
});

const at = { x: 181, y: 57, z: -86 };
/** A typed job's deps over fakes: raw iron mends 1.4 uses an item smelted and taken out. */
function jobDeps(o: { carried?: Record<string, number>; fuel?: number; homeFuel?: number; theirs?: boolean; take?: (n: number) => number }) {
  let left = 119;
  let now = 0;
  let fuel = o.fuel ?? 0;
  const carried = new Map(Object.entries(o.carried ?? {}));
  const cmds: string[] = [];
  const log: string[] = [];
  const fuelAsked: number[] = [];
  const d: MendJobDeps = {
    pieces: () => [{ name: 'elytra', where: 'carried', slot: 5, left, max: 432, mending: true, aside: false, wornOut: false }],
    hand: { want: undefined, job: false },
    furnaces: () => [],
    ...(o.theirs ? { theirs: () => [at] } : {}),
    collect: () => {
      now += 2000;
      return Promise.resolve({ n: 0, what: '' });
    },
    carried: () => carried,
    rawFood: () => 0,
    fuelItems: () => fuel,
    ...(o.homeFuel !== undefined
      ? {
          homeFuel: () => o.homeFuel!,
          withdrawFuel: (items: number) => {
            fuelAsked.push(items);
            fuel += Math.min(items, o.homeFuel!);
            return Promise.resolve(fuel);
          },
        }
      : {}),
    home: () => new Map(),
    withdraw: () => Promise.resolve(0),
    ore: () => undefined,
    run: (cmd) => {
      cmds.push(cmd);
      const n = Number(cmd.split(' ')[2]);
      const out = o.take ? o.take(n) : n;
      carried.set('raw_iron', (carried.get('raw_iron') ?? 0) - n);
      carried.set('iron_ingot', (carried.get('iron_ingot') ?? 0) + out);
      left = Math.min(432, left + Math.round(out * 1.4));
      fuel = Math.max(0, fuel - n);
      now += n * 10_000 + 5_000;
      return Promise.resolve(`smelted ${out} iron_ingot`);
    },
    now: () => now,
    log: { info: (m: string) => log.push(m) },
  };
  return { d, cmds, log, fuelAsked };
}

describe('W8: an empty furnace is no source and makes no line', () => {
  it('the collect of an empty furnace says it held nothing (before: `smelted nothing ... (0 s)`)', () => {
    const r = { crafted: false, take: true, ok: true, reason: 'done', cook: { ok: true, reason: 'done', cooked: {}, fuel: {}, furnace: at, block: 'furnace', put: 0, ticks: 2 } } as unknown as SmeltJobResult;
    expect(smeltLine(r)).toBe('the furnace at 181 57 -86 held nothing to take');
  });
  it('the job opens another\'s empty furnace last and says nothing of it (before: `took 0 out of the furnace ... (not mine ...)`)', async () => {
    const j = jobDeps({ theirs: true });
    const rep = await new MendJob(j.d, 'elytra', 1).run();
    expect(rep.steps).toEqual([]);
    expect(j.log.some((l) => l.includes('took 0'))).toBe(false);
    expect(rep.line).not.toContain('took 0');
  });
});

describe('W9: a smelt sized to the time bound, and a cut one says what came out', () => {
  it('smeltFit: what a furnace smelts in the time left after the walk and the take', () => {
    expect(smeltFit(16, 60_000)).toBe(4);
    expect(smeltFit(16, 15 * 60_000)).toBe(16);
    expect(smeltFit(16, 20_000)).toBe(0);
  });
  it('`!mend elytra 1` with 16 raw iron puts 4 in, not 16 (before: all 16 for a 1-minute bound)', async () => {
    const j = jobDeps({ carried: { raw_iron: 16 }, fuel: 16 });
    const rep = await new MendJob(j.d, 'elytra', 1).run();
    expect(j.cmds).toEqual(['smelt raw_iron 4']);
    expect(rep.line).toMatch(/^mend: elytra 119 -> 125\/432 in 45 s: smelted 4 raw_iron; stopped: the 1-minute bound$/);
  });
  it('a smelt cut before its output came out says so: what went in, what came out, the rest in the furnace', async () => {
    expect(stepDone({ kind: 'smelt', item: 'raw_iron', n: 16, from: 'carried', xp: 0.7 }, 16, undefined, 0)).toBe('put 16 raw_iron in the furnace, took 0 iron_ingot out: the rest is still in it (the next !mend takes it)');
    expect(stepDone({ kind: 'smelt', item: 'raw_iron', n: 16, from: 'carried', xp: 0.7 }, 16, undefined, 16)).toBe('smelted 16 raw_iron');
    const j = jobDeps({ carried: { raw_iron: 16 }, fuel: 16, take: () => 0 });
    const rep = await new MendJob(j.d, 'elytra', 10).run();
    expect(rep.line).toContain('put 16 raw_iron in the furnace, took 0 iron_ingot out: the rest is still in it (the next !mend takes it)');
    expect(rep.line).toContain('uses gained 0: nothing came out of the furnace yet (its experience comes with the output)');
  });
});

describe('W10: the fuel for a smelt may come out of the chests at home', () => {
  const base: MendSourceState = { points: 100, furnaces: [], carried: new Map([['raw_iron', 8]]), rawFood: 0, fuelItems: 0, home: new Map(), tried: new Set() };
  it('chooseMendSource: no fuel carried, fuel at home: the smelt, with the fuel to bring (before: `needs fuel` with 1 652 logs at home)', () => {
    expect(chooseMendSource({ ...base, homeFuel: 2478 })).toEqual({ kind: 'smelt', item: 'raw_iron', n: 8, from: 'carried', xp: 0.7, fuelHome: 8 });
    expect(chooseMendSource({ ...base, fuelItems: 3, homeFuel: 100 })).toMatchObject({ n: 8, fuelHome: 5 });
    expect(chooseMendSource({ ...base, fuelItems: 8, homeFuel: 100 })).toEqual({ kind: 'smelt', item: 'raw_iron', n: 8, from: 'carried', xp: 0.7 });
    const none = chooseMendSource({ ...base, homeFuel: 0 });
    expect(none).toMatchObject({ kind: 'none' });
    expect((none as { why: string }).why).toContain('fuel (coal, charcoal, planks or logs, carried or in the chests at home in reach) for the smelt');
  });
  it('the job takes the fuel out first, then smelts', async () => {
    const j = jobDeps({ carried: { raw_iron: 8 }, homeFuel: 2478 });
    const rep = await new MendJob(j.d, 'elytra', 15).run();
    expect(j.fuelAsked).toEqual([8]);
    expect(j.cmds).toEqual(['smelt raw_iron 8']);
    expect(rep.line).toContain('smelted 8 raw_iron');
  });
  it('the fuel kinds, best first, every burning log and plank kind', () => {
    expect(MEND_HOME_FUEL[0]).toEqual(['coal', 'charcoal']);
    expect(MEND_HOME_FUEL[1]).toContain('oak_log');
    expect(MEND_HOME_FUEL[2]).toContain('birch_planks');
    expect(MEND_HOME_FUEL.flat().some((n) => n.startsWith('crimson') || n.startsWith('warped'))).toBe(false);
  });
});

describe('W11: the unload\'s start count means what its end counts', () => {
  const box = (slot: number, items: Record<string, number>): UnloadSlot => ({ slot, name: 'undyed_shulker_box', count: 1, boxUsed: Object.keys(items).length, boxItems: items });
  it('what the unload keeps of a box\'s contents is not counted (before: `26 stacks (23 out of 1 box)` and `unloaded: 23 stacks`)', () => {
    // 10 cobblestone in a box: the throwaway reserve keeps them; 64 oak logs go
    const slots = [box(9, { cobblestone: 10, oak_log: 64 })];
    const c = startCount(slots, true);
    expect(c).toEqual({ stacks: 1, fromBoxes: 1, boxes: 1 });
    expect(unloadStartLine({ stacks: 0, fullBoxes: 1 }, { boxes: c.boxes, stacks: c.fromBoxes }, 90)).toBe('unloading 1 stack (1 of them out of 1 shulker box) into 90 known containers');
    // nothing of it goes: no `0 of them`
    expect(unloadStartLine({ stacks: 0, fullBoxes: 1 }, { boxes: 1, stacks: 0 }, 90)).toBe('unloading 0 stacks into 90 known containers');
  });
  it('emptiedSlots lays the box out in the free slots', () => {
    const out = emptiedSlots([{ slot: 0, name: 'netherite_pickaxe', count: 1 }, box(1, { cobblestone: 130 })], true);
    expect(out.find((s) => s.slot === 1)).toMatchObject({ boxUsed: 0 });
    expect(out.filter((s) => s.name === 'cobblestone').map((s) => [s.slot, s.count])).toEqual([[2, 64], [3, 64], [4, 2]]);
  });
});
