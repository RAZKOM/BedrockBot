// docs/trading.md "A Mending book for your gear", decision 0162 "Addendum: the Mending kit": the choice of book and
// item, the refusals, the anvil's cost check, the lines (skills/items/mending.ts), the job on fakes
// (tasks/process/mending.ts) and the arguments (chat/commands-mending.ts).
import { describe, expect, it } from 'vitest';
import { parseMendingArgs } from '../../../src/chat/commands-mending.ts';
import { COMMAND_ROLES } from '../../../src/chat/roles.ts';
import {
  allTargets,
  anvilWear,
  bookOffers,
  bookParts,
  booksOf,
  chooseBook,
  chooseTarget,
  costCheck,
  doneLine,
  elytraRenewLine,
  ENCH_INFINITY,
  gearOf,
  gearParts,
  itemRefusal,
  missingLine,
  saleHints,
  withMoreLine,
  type BookAt,
  type Gear,
} from '../../../src/skills/items/mending.ts';
import { ENCH_MENDING, maxDurability } from '../../../src/skills/survival/tools.ts';
import type { KnownTrader, Offer } from '../../../src/skills/trade/offers.ts';
import { MendingJob, type MendingDeps } from '../../../src/tasks/process/mending.ts';
import type { ItemStack } from '../../../src/world/types.ts';

const M = { id: ENCH_MENDING, lvl: 1 };
const UNBREAKING = { id: 17, lvl: 3 };
const stack = (name: string, extra: Partial<ItemStack> = {}): ItemStack => ({ name, count: 1, networkId: 1, metadata: 0, ...extra });
const book = (enchants: { id: number; lvl: number }[], extra: Partial<ItemStack> = {}): ItemStack => stack('enchanted_book', { enchants, ...extra });

function invOf(slots: Record<number, ItemStack>, armour: Record<number, ItemStack> = {}): MendingDeps['inventory'] & { slots: (ItemStack | null)[] } {
  const s: (ItemStack | null)[] = Array.from({ length: 36 }, (_, i) => slots[i] ?? null);
  const a: (ItemStack | null)[] = Array.from({ length: 4 }, (_, i) => armour[i] ?? null);
  return { slots: s, selected: 0, window: (id: number) => (id === 120 ? { slots: a } : id === 119 ? { slots: [null] } : undefined) };
}

const gear = (name: string, extra: Partial<Gear> = {}): Gear => ({ name, where: 'carried', slot: 3, mending: false, enchants: [], repairCost: 0, left: maxDurability(name), max: maxDurability(name), ...extra });

const offer = (emeralds: number, enchants = [M], extra: Partial<Offer> = {}): Offer => ({ netId: 7, buyA: { name: 'emerald', count: emeralds }, buyB: { name: 'book', count: 1 }, sell: { name: 'enchanted_book', count: 1, enchants }, uses: 0, maxUses: 12, tier: 0, ...extra });
const librarian = (id: string, offers: Offer[], x = 0, level = 0): KnownTrader & { readAt: number } => ({ id, profession: 'librarian', level, offers, pos: { x, y: 64, z: 0 }, readAt: 1_000 });
const farmer: KnownTrader = { id: 'f', profession: 'farmer', level: 0, offers: [{ netId: 1, buyA: { name: 'wheat', count: 20 }, sell: { name: 'emerald', count: 1 }, uses: 0, maxUses: 16, tier: 0 }], pos: { x: 3, y: 64, z: 0 } };
const none = { loose: 0, boxes: 0, home: 0 };

describe('the item', () => {
  it('refuses Mending already, Infinity, and things that do not wear out', () => {
    expect(itemRefusal(gear('iron_pickaxe'))).toBeUndefined();
    expect(itemRefusal(gear('iron_pickaxe', { mending: true, enchants: [M] }))).toBe('my iron pickaxe has Mending already');
    expect(itemRefusal(gear('bow', { enchants: [{ id: ENCH_INFINITY, lvl: 1 }] }))).toBe('my bow has Infinity, and Mending cannot sit with Infinity on one item');
    expect(itemRefusal(gear('cobblestone'))).toMatch(/^a cobblestone cannot take Mending: only things that wear out/);
  });

  it('takes the piece at hand first, then the most worn; the refusal when none can take it', () => {
    const g = [
      gear('iron_pickaxe', { where: 'home', count: 2, homeMending: 0, slot: undefined }),
      gear('iron_pickaxe', { where: 'carried', slot: 5, left: 200 }),
      gear('iron_pickaxe', { where: 'carried', slot: 6, left: 50 }),
      gear('iron_pickaxe', { where: 'box', slot: 9, inBox: 2 }),
    ];
    expect(chooseTarget(g, 'minecraft:iron_pickaxe').gear?.slot).toBe(6);
    expect(chooseTarget([g[3]!, g[0]!], 'iron_pickaxe').gear?.where).toBe('box');
    expect(chooseTarget([g[0]!], 'iron_pickaxe').gear?.where).toBe('home');
    expect(chooseTarget([gear('iron_pickaxe', { mending: true, enchants: [M] })], 'iron_pickaxe').refusal).toBe('my iron pickaxe has Mending already');
    expect(chooseTarget([gear('iron_pickaxe', { where: 'home', count: 1, homeMending: 1, mending: true })], 'iron_pickaxe').refusal).toBe('every iron pickaxe in the chests at home has Mending already');
    expect(chooseTarget(g, 'diamond_sword')).toEqual({});
  });

  it('all: the gear at hand that can take it, the cheapest first; never a box or home', () => {
    const list = allTargets([
      gear('iron_pickaxe', { repairCost: 3 }),
      gear('diamond_sword', { slot: 1 }),
      gear('iron_axe', { mending: true, enchants: [M] }),
      gear('bow', { enchants: [{ id: ENCH_INFINITY, lvl: 1 }] }),
      gear('shears', { where: 'box', slot: 9, inBox: 0 }),
      gear('iron_chestplate', { where: 'worn', slot: 1 }),
    ]);
    expect(list.map((g) => g.name)).toEqual(['diamond_sword', 'iron_chestplate', 'iron_pickaxe']);
  });

  it('reads the gear carried, worn, in a box (its NBT) and at home (counts with Mending when read)', () => {
    const boxRaw = { extra: { nbt: { nbt: { value: { Items: { value: { value: [{ Name: { value: 'minecraft:iron_shovel' }, Slot: { value: 4 }, tag: { value: { Damage: { value: 10 }, ench: { value: { value: [{ id: { value: 26 }, lvl: { value: 1 } }] } } } } }, { Name: { value: 'minecraft:enchanted_book' }, Slot: { value: 5 }, tag: { value: { ench: { value: { value: [{ id: { value: 26 }, lvl: { value: 1 } }] } } } } }] } } } } } } };
    const inv = { ...invOf({ 2: stack('iron_pickaxe', { damage: 30 }), 9: stack('shulker_box') }, { 1: stack('elytra', { enchants: [M] }) }), rawItem: (w: number, s: number) => (w === 0 && s === 9 ? boxRaw : undefined) };
    const g = gearOf(inv, { toolWearLimit: 0, mendAt: 25, boxes: [9], home: [{ contents: { iron_sword: 2, cobblestone: 64 }, mending: { iron_sword: 1 } }, { contents: { shears: 1 } }] });
    const brief = g.map((x) => `${x.name}@${x.where}${x.mending ? '+M' : ''}${x.homeMending !== undefined ? `:${x.homeMending}/${x.count}` : ''}`);
    expect(brief).toEqual(expect.arrayContaining(['iron_pickaxe@carried', 'elytra@worn+M', 'iron_shovel@box+M', 'iron_sword@home:1/2', 'shears@home']));
    const box = g.find((x) => x.where === 'box')!;
    expect([box.slot, box.inBox, box.left]).toEqual([9, 4, maxDurability('iron_shovel')! - 10]);
    const books = booksOf(inv, [9], [{ contents: { enchanted_book: 3 }, mending: { enchanted_book: 2 } }]);
    expect(books.map((b) => `${b.where}${b.count ?? ''}`)).toEqual(['box', 'home2']);
    expect(gearParts(g)[0]).toBe('carried and worn: Mending on elytra (worn); no Mending on iron pickaxe');
    expect(gearParts(g)[2]).toBe('at home: 2 iron swords (1 with Mending), 1 shears (Mending not checked yet: !chests scan checks)');
  });

  it('the same item in the same place is counted once, told apart by wear only when it differs', () => {
    // the Realm 2026-12-01: `netherite pickaxe` said 5 times in one line
    const p = (left: number, mending = true, slot = 0): Gear => ({ name: 'netherite_pickaxe', where: 'carried', slot, mending, enchants: [], repairCost: 0, left, max: 2031 });
    expect(gearParts([p(2031), p(2031, true, 1), p(2031, true, 2)])[0]).toBe('carried and worn: Mending on 3 netherite pickaxes');
    expect(gearParts([p(2031), p(1200, true, 1), p(10, true, 2), p(5, false, 3)])[0]).toBe('carried and worn: Mending on 3 netherite pickaxes (2031, 1200 and 10 uses left); no Mending on netherite pickaxe');
  });
});

describe('the book', () => {
  const pure = (where: BookAt['where'], slot?: number, repairCost = 0): BookAt => ({ where, slot, enchants: [M], repairCost });
  const more: BookAt = { where: 'carried', slot: 2, enchants: [M, UNBREAKING], repairCost: 0 };

  it('Mending alone first, carried before a box before home, the lowest penalty', () => {
    expect(chooseBook([pure('home'), pure('box', 9), pure('carried', 4, 1), pure('carried', 7)]).book).toEqual(pure('carried', 7));
    expect(chooseBook([more, pure('home')]).book?.where).toBe('home');
  });

  it('a book with more on it only with `extra`; else it is named before it is spent', () => {
    expect(chooseBook([more])).toEqual({ withMore: more });
    expect(chooseBook([more], true)).toEqual({ book: more });
    expect(withMoreLine('iron_pickaxe', more, '!mending iron_pickaxe')).toBe('the only Mending book I carry also has Unbreaking III, which would go on the iron pickaxe too: !mending iron_pickaxe extra spends it, or bring a book with Mending alone');
    expect(chooseBook([])).toEqual({});
  });

  it('offers: open Mending books with uses left, cheapest first, then the nearest', () => {
    const t = [
      librarian('a', [offer(30)], 5),
      librarian('b', [offer(12), offer(10, [M], { tier: 2 })], 40),
      librarian('c', [offer(12)], 10),
      librarian('d', [offer(5, [M], { uses: 12 })]),
      librarian('e', [offer(6, [{ id: 9, lvl: 1 }])]),
    ];
    expect(bookOffers(t, { x: 0, y: 64, z: 0 }).map((o) => `${o.trader.id}${o.emeralds}`)).toEqual(['c12', 'b12', 'a30']);
    const parts = bookParts([], bookOffers(t, { x: 0, y: 64, z: 0 }), 61_000, 2);
    expect(parts[0]).toBe('Mending books: none');
    expect(parts[1]).toBe('on offer, cheapest first: 12 emeralds + 1 book (librarian (novice), 10 blocks away, read 1 min ago); 12 emeralds + 1 book (librarian (novice), 40 blocks away, read 1 min ago); and 1 more');
    expect(bookParts([], [], 0)[1]).toBe('no librarian I know sells one (!trades near reads the villagers near me)');
  });
});

describe('the cost', () => {
  it('a Mending book costs 2 levels on a fresh item, plus both prior-work penalties', () => {
    const c = costCheck(gear('iron_pickaxe'), { enchants: [M], repairCost: 0 }, 30);
    expect(c.ok && c.op.cost).toBe(2);
    const worked = costCheck(gear('iron_pickaxe', { repairCost: 7 }), { enchants: [M], repairCost: 0 }, 30);
    expect(worked.ok && worked.op.cost).toBe(9);
  });

  it('refuses 40 levels or more with the cost said first, too few levels, unknown levels', () => {
    const exp = costCheck(gear('iron_pickaxe', { repairCost: 39 }), { enchants: [M], repairCost: 0 }, 100);
    expect(exp.ok).toBe(false);
    expect(!exp.ok && exp.kind).toBe('expensive');
    expect(!exp.ok && exp.why).toBe('it would cost 41 levels at the anvil, and the anvil refuses 40 or more ("too expensive"): the iron pickaxe has been worked on an anvil too often (prior-work penalty 39)');
    const low = costCheck(gear('iron_pickaxe'), { enchants: [M], repairCost: 0 }, 1);
    expect(!low.ok && low.why).toBe('it costs 2 levels at the anvil and I have 1: give me levels, or let me gain some (smelting, ores, fights)');
    expect(costCheck(gear('iron_pickaxe'), { enchants: [M], repairCost: 0 }, undefined).ok).toBe(false);
  });
});

describe('the emeralds', () => {
  it('says what is missing, where the emeralds are, and what could be sold', () => {
    const hints = saleHints([farmer], (item) => (item === 'wheat' ? 50 : 0));
    expect(hints).toEqual([{ item: 'wheat', n: 40, emeralds: 2, who: 'farmer (novice)' }]);
    expect(missingLine(offer(24), { emerald: { loose: 4, boxes: 6, home: 0 }, book: { ...none, loose: 1 } }, hints)).toBe(
      'the Mending book costs 24 emeralds and a book; I have 10 emeralds (4 carried, 6 in my boxes): 14 missing; I could sell 40 wheat to a farmer (novice) for 2 emeralds (!trade sell wheat 40)',
    );
    expect(missingLine(offer(24), { emerald: { ...none, home: 30 }, book: none }, [])).toBe('the Mending book costs 24 emeralds and a book; and I have no book: bring one, or !craft book (paper and leather)');
    expect(missingLine(offer(24), { emerald: none, book: { ...none, loose: 1 } }, [])).toMatch(/0 emeralds: 24 missing; nothing I have is bought for emeralds by a villager I know/);
    expect(missingLine(offer(24), { emerald: { ...none, boxes: 24 }, book: { ...none, home: 1 } }, [])).toBeUndefined();
  });
});

describe('the lines', () => {
  it('the end line: levels, emeralds, the anvil wear', () => {
    expect(doneLine({ name: 'iron_pickaxe', levels: 2, levelsBefore: 30, levelsAfter: 28, emeralds: 24, bookFrom: 'a librarian', wear: anvilWear('anvil', 'anvil') })).toBe(
      'mending: the iron pickaxe has Mending now, for 2 levels (level 30 -> 28) and 24 emeralds (the book from a librarian); the anvil is intact',
    );
    expect(doneLine({ name: 'shears', levels: 2, emeralds: 0, bookFrom: 'my inventory', extra: [UNBREAKING], wear: anvilWear('anvil', 'chipped_anvil') })).toBe(
      "mending: the shears has Mending now, for 2 levels and no emeralds (a book from my inventory); the book's Unbreaking III went on too; the anvil is chipped now (it was intact)",
    );
    expect(anvilWear('damaged_anvil', undefined)).toBe('the anvil broke');
  });

  it('an elytra with Mending already: the anvil when levels allow, else experience', () => {
    expect(elytraRenewLine({ levels: 10, membranes: { units: 2, cost: 3 }, combine: { cost: 5 }, left: 40, max: 432 })).toBe(
      'my elytra (40/432) has Mending already, so a book adds nothing; !repair elytra renews it with 2 phantom membranes for 3 levels, or !repair elytra combine joins it with my second elytra for 5 levels; or it mends itself from experience while worn or held: wear it while smelting or near an experience farm (!mend elytra does that)',
    );
    expect(elytraRenewLine({ levels: 0, membranes: { units: 2, cost: 3 } })).toMatch(/^my elytra has Mending already, so a book adds nothing, and I have no levels to spend at an anvil: it mends itself/);
    expect(elytraRenewLine({ levels: 5 })).toMatch(/I have no phantom membranes or second elytra for the anvil/);
  });

  it('no internal words in the lines a player reads', () => {
    const lines = [
      itemRefusal(gear('bow', { enchants: [{ id: ENCH_INFINITY, lvl: 1 }] }))!,
      missingLine(offer(24), { emerald: none, book: none }, [])!,
      elytraRenewLine({ levels: 0 }),
      ...gearParts([gear('iron_pickaxe')]),
    ];
    for (const l of lines) expect(l).not.toMatch(/\b(corridor|window|stand|section|round|process|preempt)\b/);
  });
});

describe('!mending arguments and roles', () => {
  it('parses item, slot, all, extra, status, stop', () => {
    expect(parseMendingArgs(['iron_pickaxe'])).toEqual({ target: { kind: 'item', name: 'iron_pickaxe' } });
    expect(parseMendingArgs(['minecraft:iron_pickaxe', 'extra'])).toEqual({ target: { kind: 'item', name: 'iron_pickaxe' }, extra: true });
    expect(parseMendingArgs(['slot', '7'])).toEqual({ target: { kind: 'slot', slot: 7 } });
    expect(parseMendingArgs(['all'])).toEqual({ target: { kind: 'all' } });
    expect(parseMendingArgs(['status'])).toBe('status');
    expect(parseMendingArgs(['stop'])).toBe('stop');
    expect(parseMendingArgs(['slot', '36'])).toHaveProperty('error');
    expect(parseMendingArgs([])).toHaveProperty('error');
    expect(parseMendingArgs(['cobblestone'])).toEqual({ error: expect.stringMatching(/^mending: a cobblestone cannot take Mending/) as unknown });
  });

  it('a member names the bot gear; a slot is the owner', () => {
    const rule = COMMAND_ROLES.mending;
    expect(typeof rule === 'function' ? rule(['iron_pickaxe']) : rule).toBe('member');
    expect(typeof rule === 'function' ? rule(['status']) : rule).toBe('member');
    expect(typeof rule === 'function' ? rule(['slot', '3']) : rule).toBe('owner');
  });
});

// ---- the job on fakes ------------------------------------------------------------------------------------------------

interface Fake {
  d: MendingDeps;
  calls: string[];
  inv: ReturnType<typeof invOf>;
  emeralds: { n: number };
}

function fake(o: { slots?: Record<number, ItemStack>; armour?: Record<number, ItemStack>; emeralds?: number; books?: number; level?: number; traders?: (KnownTrader & { readAt?: number })[]; anvil?: boolean } = {}): Fake {
  const inv = invOf(o.slots ?? {}, o.armour ?? {});
  const calls: string[] = [];
  const emeralds = { n: o.emeralds ?? 0 };
  let level = o.level ?? 30;
  const free = (): number => inv.slots.findIndex((s, i) => i >= 9 && !s);
  const d: MendingDeps = {
    inventory: inv,
    limits: () => ({ toolWearLimit: 0, mendAt: 25 }),
    boxes: () => [],
    home: () => [],
    traders: () => o.traders ?? [],
    unread: () => false,
    readNear: () => {
      calls.push('read');
      return Promise.resolve();
    },
    buy: () => {
      calls.push('buy');
      const price = 12;
      emeralds.n -= price;
      inv.slots[free()] = book([M]);
      return Promise.resolve({ got: 1, emeralds: price, line: 'trade: bought 1 enchanted book for 12 emeralds' });
    },
    have: (item) => ({ loose: item === 'emerald' ? emeralds.n : item === 'book' ? (o.books ?? 1) : 0, boxes: 0, home: 0 }),
    level: () => level,
    position: () => ({ x: 0, y: 64, z: 0 }),
    takeFromBox: () => Promise.resolve({ got: 0, why: 'none' }),
    fromHome: () => Promise.resolve({ got: 0 }),
    anvils: () => (o.anvil === false ? [] : [{ x: 2, y: 64, z: 0 }]),
    blockName: () => 'anvil',
    walkTo: () => {
      calls.push('walk');
      return Promise.resolve({ ok: true as const });
    },
    inReach: () => calls.includes('walk'),
    anvil: {
      use: (_at, u, predict) => {
        calls.push(`anvil ${u.input}+${u.material?.slot}`);
        const t = inv.slots[u.input]!;
        inv.slots[u.input] = predict(t);
        inv.slots[u.material!.slot] = null;
        const before = level;
        level -= 2;
        return Promise.resolve({ ok: true, slot: u.input, levelsBefore: before, levelsAfter: level });
      },
      takeOff: (to, armour) => {
        calls.push(`off ${armour ?? 1}->${to}`);
        const w = inv.window(120)!.slots as (ItemStack | null)[];
        inv.slots[to] = w[armour ?? 1]!;
        w[armour ?? 1] = null;
        return Promise.resolve(true);
      },
    },
    wear: (slot, from) => {
      calls.push(`wear ${from}->${slot}`);
      const w = inv.window(120)!.slots as (ItemStack | null)[];
      w[slot] = inv.slots[from]!;
      inv.slots[from] = null;
      return Promise.resolve(true);
    },
    cancel: () => undefined,
  };
  return { d, calls, inv, emeralds };
}

describe('the job', () => {
  const lib = librarian('L', [offer(12)], 3);

  it('buys the cheapest book, walks to the anvil and puts it on: the end line', async () => {
    const f = fake({ slots: { 0: stack('iron_pickaxe', { damage: 40 }) }, emeralds: 20, traders: [lib] });
    const r = await new MendingJob({ target: { kind: 'item', name: 'iron_pickaxe' } }).run(f.d, () => false);
    expect(r.line).toBe('mending: the iron pickaxe has Mending now, for 2 levels (level 30 -> 28) and 12 emeralds (the book from a librarian); the anvil is intact');
    expect(r.result.state).toBe('done');
    expect(f.calls).toEqual(['buy', 'walk', 'anvil 0+9']);
    expect(f.inv.slots[0]?.enchants).toEqual([M]);
  });

  it('a book carried with Mending alone: no emeralds, no trade', async () => {
    const f = fake({ slots: { 0: stack('iron_sword'), 4: book([M]) }, traders: [lib], emeralds: 50 });
    const r = await new MendingJob({ target: { kind: 'item', name: 'iron_sword' } }).run(f.d, () => false);
    expect(r.line).toMatch(/^mending: the iron sword has Mending now, for 2 levels \(level 30 -> 28\) and no emeralds \(a book from my inventory\)/);
    expect(f.calls).not.toContain('buy');
  });

  it('refuses before anything moves: Mending already, too few emeralds, a book with more on it, no anvil, too expensive', async () => {
    const run = async (f: Fake, name = 'iron_pickaxe', extra = false) => {
      const r = await new MendingJob({ target: { kind: 'item', name }, ...(extra ? { extra } : {}) }).run(f.d, () => false);
      return { line: r.line, calls: f.calls };
    };
    expect(await run(fake({ slots: { 0: stack('iron_pickaxe', { enchants: [M] }) }, traders: [lib], emeralds: 20 }))).toEqual({ line: 'mending: my iron pickaxe has Mending already', calls: [] });
    expect(await run(fake({ slots: { 0: stack('iron_pickaxe') }, traders: [lib, farmer], emeralds: 5 }))).toEqual({
      line: 'mending: the Mending book costs 12 emeralds and a book; I have 5 emeralds (5 carried): 7 missing; nothing I have is bought for emeralds by a villager I know (!trades lists what they buy)',
      calls: [],
    });
    expect((await run(fake({ slots: { 0: stack('iron_pickaxe'), 4: book([M, UNBREAKING]) } }))).line).toMatch(/^mending: the only Mending book I carry also has Unbreaking III/);
    const withExtra = await run(fake({ slots: { 0: stack('iron_pickaxe'), 4: book([M, UNBREAKING]) } }), 'iron_pickaxe', true);
    expect(withExtra.line).toMatch(/the book's Unbreaking III went on too/);
    expect(await run(fake({ slots: { 0: stack('iron_pickaxe') }, traders: [lib], emeralds: 20, anvil: false }))).toEqual({
      line: 'mending: no anvil within 48 blocks that I can see (I never place one): bring me near one, then !mending iron_pickaxe',
      calls: [],
    });
    expect((await run(fake({ slots: { 0: stack('iron_pickaxe', { repairCost: 39 }) }, traders: [lib], emeralds: 20 }))).line).toMatch(/^mending: not the iron pickaxe: it would cost 41 levels at the anvil, and the anvil refuses 40 or more/);
    expect((await run(fake({ slots: { 0: stack('bow', { enchants: [{ id: ENCH_INFINITY, lvl: 1 }] }) }, traders: [lib], emeralds: 20 }), 'bow')).line).toBe('mending: my bow has Infinity, and Mending cannot sit with Infinity on one item');
    expect((await run(fake({ traders: [lib], emeralds: 20 }))).line).toMatch(/^mending: no iron pickaxe carried, worn, in my boxes or in the chests at home I know/);
    expect((await run(fake({ slots: { 0: stack('iron_pickaxe') }, emeralds: 20 }))).line).toMatch(/no librarian I know sells one: !trades near reads the villagers near me/);
  });

  it('a worn piece comes off for the anvil and is worn again', async () => {
    const f = fake({ armour: { 1: stack('iron_chestplate', { damage: 10 }) }, slots: { 4: book([M]) } });
    const r = await new MendingJob({ target: { kind: 'item', name: 'iron_chestplate' } }).run(f.d, () => false);
    expect(r.ok).toBe(true);
    expect(f.calls).toEqual(['walk', 'off 1->9', 'anvil 9+4', 'wear 9->1']);
    expect(f.inv.window(120)!.slots[1]?.enchants).toEqual([M]);
  });

  it('all: one after the other until the emeralds run out', async () => {
    const f = fake({ slots: { 0: stack('iron_pickaxe'), 1: stack('iron_axe'), 2: stack('iron_shovel', { enchants: [M] }) }, traders: [librarian('L', [offer(12, [M], { maxUses: 12 })], 3)], emeralds: 20 });
    const r = await new MendingJob({ target: { kind: 'all' } }).run(f.d, () => false);
    expect(r.done).toEqual(['iron_pickaxe']);
    expect(r.result.state).toBe('partial');
    expect(r.line).toMatch(/^mending: Mending on 1 of 2: iron pickaxe \(2 levels, 12 emeralds\); then the Mending book costs 12 emeralds and a book; I have 8 emeralds/);
  });

  it('Track RF34: an item with Mending already is an answer, the job done (RC34: `job mending failed` for a question)', async () => {
    const bySlot = await new MendingJob({ target: { kind: 'slot', slot: 4 } }).run(fake({ slots: { 4: stack('netherite_pickaxe', { enchants: [M] }) } }).d, () => false);
    expect(bySlot.line).toBe('mending: my netherite pickaxe has Mending already');
    expect(bySlot.result.state).toBe('done');
    const byName = await new MendingJob({ target: { kind: 'item', name: 'iron_pickaxe' } }).run(fake({ slots: { 0: stack('iron_pickaxe', { enchants: [M] }) } }).d, () => false);
    expect(byName.result.state).toBe('done');
    // (an item that cannot take Mending is still a refusal)
    const r = await new MendingJob({ target: { kind: 'slot', slot: 5 } }).run(fake({ slots: { 5: stack('bread') } }).d, () => false);
    expect(r.result.state).toBe('failed');
  });

  it('a slot that holds no gear, an empty slot', async () => {
    const r1 = await new MendingJob({ target: { kind: 'slot', slot: 5 } }).run(fake().d, () => false);
    expect(r1.line).toBe('mending: nothing in slot 5 (!inv lists my slots)');
    const r2 = await new MendingJob({ target: { kind: 'slot', slot: 5 } }).run(fake({ slots: { 5: stack('bread') } }).d, () => false);
    expect(r2.line).toMatch(/^mending: a bread cannot take Mending/);
  });
});
