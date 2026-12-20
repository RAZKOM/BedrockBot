/* eslint-disable @typescript-eslint/require-await -- the fakes answer like the async skills they stand for */
// Track ST1: a Silk Touch pickaxe made by the bot at an enchanting table by home. EV1's `!get silk_touch_pickaxe` put a
// Silk Touch book from the home chests on a pickaxe at the anvil, and the Realm had no such book (`an enchanting table or
// a librarian makes one; I do neither`).
// 1. The enchanting corner (skills/enchant/corner.ts): the table and 15 bookshelves on natural ground by home, by walk
//    from home, 3 blocks from the owner's things and builds, never closing a way; power 15 by the table's own rule.
// 2. The rolls (skills/enchant/silk-roll.ts): a plain diamond pickaxe's offers read each round, a book enchanted with the
//    cheapest offer when neither has Silk Touch, a Silk Touch offer the levels do not pay never rolled away, the cap.
// 3. The plan line and the refusals said before anything moves (tasks/process/silk-table.ts tablePlan), the corner set
//    down (buildCorner) and the job end to end on fakes (silkByTable).
// 4. The books made go home and the chest memory notes their enchantments (ChestRecord.books); EV1's anvil job takes the
//    book and the pickaxe the table's job carries.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { BlockInfo, ItemStack, Vec3 } from '../../src/world/types.ts';
import type { EnchantOutcome } from '../../src/skills/enchant/enchanter.ts';
import type { EnchantAsk, Offer } from '../../src/skills/enchant/table.ts';
import type { ChestRecord } from '../../src/world/cache/chests.ts';
import { GenWorld } from './skills/genworld.ts';
import { fakeHome, item } from './skills/home-fakes.ts';

const cornerMod = () => import('../../src/skills/enchant/corner.ts');
const tableMod = () => import('../../src/skills/enchant/table.ts');
const rollMod = () => import('../../src/skills/enchant/silk-roll.ts');
const jobMod = () => import('../../src/tasks/process/silk-table.ts');
const silkMod = () => import('../../src/tasks/process/silk.ts');

const key = (p: Vec3): string => `${p.x},${p.y},${p.z}`;
const cheb = (a: Vec3, b: Vec3): number => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.z - b.z));

/** A world of stone up to y 0 and air over it (x, z in -r..r). */
function flat(r = 24, top = 8): GenWorld {
  const w = new GenWorld({ x: -r, y: -2, z: -r }, { x: 2 * r + 1, y: top + 3, z: 2 * r + 1 });
  w.fill({ x: -r, y: -2, z: -r }, { x: r, y: -1, z: r }, 'stone');
  w.fill({ x: -r, y: 0, z: -r }, { x: r, y: 0, z: r }, 'grass_block');
  return w;
}
const at = (w: GenWorld) => (p: Vec3): BlockInfo | undefined => w.blockAt(p.x, p.y, p.z);

/** RF37's fixture: the Realm check's home hall from the map cache (box min 310 52 -70), the home point. */
const HALL_MIN = { x: 310, y: 52, z: -70 };
const HALL_HOME = { x: 343, y: 57, z: -53 };
function statesOf(text: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const m of text.matchAll(/"([^"]+)"=("?)([^,"\]]+)\2/g)) out[m[1]!] = m[2] ? m[3] : m[3] === 'true' ? 1 : m[3] === 'false' ? 0 : Number(m[3]);
  return out;
}
function hall(): (p: Vec3) => BlockInfo | undefined {
  const c = JSON.parse(readFileSync(new URL('./fixtures/home-hall.json', import.meta.url), 'utf8')) as { size: Vec3; palette: [string, string][]; rows: number[][] };
  const w = new GenWorld(HALL_MIN, c.size);
  let r = 0;
  for (let y = 0; y < c.size.y; y++)
    for (let z = 0; z < c.size.z; z++) {
      const row = c.rows[r++]!;
      let x = 0;
      for (let i = 0; i < row.length; i += 2) {
        const [name, states] = c.palette[row[i]!]!;
        for (let k = 0; k < row[i + 1]!; k++, x++) w.put(HALL_MIN.x + x, HALL_MIN.y + y, HALL_MIN.z + z, name, states ? statesOf(states) : undefined);
      }
    }
  return at(w);
}

describe('ST1: the enchanting corner', () => {
  it('on open flat ground: 15 bookshelves at the table\'s level round it, an entrance on an edge, power 15 by the table\'s rule', async () => {
    const { cornerAt, cornerPower, RING } = await cornerMod();
    const w = flat();
    const c = cornerAt(at(w), { x: 0, y: 1, z: 0 });
    if ('why' in c) throw new Error(c.why);
    expect(c.shelves).toHaveLength(15);
    expect(c.have).toEqual([]);
    expect(c.shelves.every((p) => p.y === 1 && cheb(p, c.table) === 2)).toBe(true);
    // the entrance: a ring cell beside an edge's middle (never a corner), the stand the inner cell beside it
    expect(cheb(c.entrance, c.table)).toBe(2);
    expect(Math.abs(c.entrance.x) === 2 && Math.abs(c.entrance.z) === 2).toBe(false);
    expect(cheb(c.stand, c.table)).toBe(1);
    expect(cheb(c.stand, c.entrance)).toBe(1);
    expect(new Set([...c.shelves, c.entrance].map(key)).size).toBe(RING.length);
    expect(cornerPower(at(w), c)).toBe(15);
  });

  it('a ring cell of natural rock at the table\'s level takes its bookshelf one up; grass is cleared, the power still 15', async () => {
    const { cornerAt, cornerPower } = await cornerMod();
    const w = flat();
    w.put(-2, 1, 1, 'stone');
    w.put(-2, 1, 2, 'stone');
    w.put(1, 1, 1, 'short_grass');
    w.put(2, 1, -1, 'short_grass');
    const c = cornerAt(at(w), { x: 0, y: 1, z: 0 }, {}, undefined, { x: 10, y: 1, z: 0 });
    if ('why' in c) throw new Error(c.why);
    expect(c.shelves).toHaveLength(15);
    expect(c.shelves.filter((p) => p.y === 2).map(key).sort()).toEqual(['-2,2,1', '-2,2,2']);
    expect(c.covers.map(key)).toContain('1,1,1');
    expect(c.entrance).toEqual({ x: 2, y: 1, z: 0 }); // the edge cell facing home first
    expect(cornerPower(at(w), c)).toBe(15);
  });

  it('refused: a cell round the table not free, no natural ground (a built floor), the owner\'s chest within 2', async () => {
    const { cornerAt } = await cornerMod();
    const w = flat();
    w.put(1, 1, 0, 'stone');
    expect(cornerAt(at(w), { x: 0, y: 1, z: 0 })).toEqual({ why: 'a cell round the table is not free' });
    const p = flat();
    p.fill({ x: -3, y: 0, z: -3 }, { x: 3, y: 0, z: 3 }, 'oak_planks');
    expect(cornerAt(at(p), { x: 0, y: 1, z: 0 })).toEqual({ why: 'no natural ground under the table' });
    const ch = flat();
    ch.put(4, 1, 0, 'chest');
    const c = cornerAt(at(ch), { x: 0, y: 1, z: 0 });
    expect('why' in c).toBe(false); // the chest 4 off the table: 2 off the ring's x = 2 cells, which are left out
    if ('why' in c) return;
    expect(c.shelves.every((s) => cheb(s, { x: 4, y: 1, z: 0 }) > 2)).toBe(true);
    // with the chest 3 off, the ring's side by it is out: the bookshelves go one up on the far side, still power 15
    const ch3 = flat();
    ch3.put(3, 1, 0, 'chest');
    const c3 = cornerAt(at(ch3), { x: 0, y: 1, z: 0 });
    if ('why' in c3) throw new Error(c3.why);
    expect(c3.shelves).toHaveLength(15);
    expect(c3.shelves.some((s) => s.y === 2)).toBe(true);
    expect(c3.shelves.every((s) => cheb(s, { x: 3, y: 1, z: 0 }) > 2)).toBe(true);
    const { cornerPower } = await cornerMod();
    expect(cornerPower(at(ch3), c3)).toBe(15);
    // chests 3 off on both sides: too few cells
    ch3.put(-3, 1, 0, 'chest');
    const two = cornerAt(at(ch3), { x: 0, y: 1, z: 0 });
    expect('why' in two && two.why).toMatch(/^only \d+ bookshelves fit round the table$/);
  });

  it('the spot: by walk from home, 3 off the owner\'s chest and the house wall, every block on a cell the cooker rule allows', async () => {
    const { cornerSpot, cornerCellOk, cornerPower, CORNER_WALK } = await cornerMod();
    const w = flat();
    // a house round home: plank walls 2 high, a door gap, a chest inside
    for (let x = -4; x <= 4; x++)
      for (const z of [-4, 4]) {
        w.put(x, 1, z, 'oak_planks');
        w.put(x, 2, z, 'oak_planks');
      }
    for (let z = -4; z <= 4; z++)
      for (const x of [-4, 4]) {
        w.put(x, 1, z, 'oak_planks');
        w.put(x, 2, z, 'oak_planks');
      }
    w.put(4, 1, 0, 'air');
    w.put(4, 2, 0, 'air');
    w.put(-2, 1, -2, 'chest');
    const home = { x: 0, y: 1, z: 0 };
    const s = cornerSpot(at(w), home)!;
    expect(s).toBeDefined();
    expect(s.walk).toBeLessThanOrEqual(CORNER_WALK);
    for (const p of [s.table, ...s.shelves]) {
      expect(cornerCellOk(at(w), p)).toBe(true);
      expect(cheb(p, { x: -2, y: 1, z: -2 })).toBeGreaterThan(2);
      // nothing built within 2 (the house wall)
      for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) for (let dy = -2; dy <= 2; dy++) expect(w.blockAt(p.x + dx, p.y + dy, p.z + dz)?.name).not.toBe('oak_planks');
    }
    expect(cornerPower(at(w), s)).toBe(15);
  });

  it('never closes a way: in a 4-wide tunnel 2 high every corner would shut the field off, so it stands in the field', async () => {
    const { cornerSpot, laidOver } = await cornerMod();
    const { WalkFlood, cookerBlock } = await import('../../src/skills/food/walk-flood.ts');
    const w = new GenWorld({ x: -20, y: -1, z: -2 }, { x: 41, y: 8, z: 50 });
    w.fill({ x: -20, y: -1, z: -2 }, { x: 20, y: 6, z: 47 }, 'stone');
    // the tunnel x 0..3, z 0..12, y 1..2 (the floor y 0 natural); the field z 13..47 open to y 6
    w.fill({ x: 0, y: 1, z: 0 }, { x: 3, y: 2, z: 12 }, 'air');
    w.fill({ x: -20, y: 1, z: 13 }, { x: 20, y: 6, z: 47 }, 'air');
    const home = { x: 2, y: 1, z: 1 };
    const s = cornerSpot(at(w), home)!;
    expect(s).toBeDefined();
    // with the corner set down (each block with the cell over it: no way over the bookshelves), home and the field are
    // still walked between, and the cell by the entrance is walked to
    const f = new WalkFlood(at(w));
    for (const p of [s.table, ...s.shelves]) {
      f.set(p, cookerBlock());
      f.set({ ...p, y: p.y + 1 }, cookerBlock());
    }
    const start = f.startOf(home)!;
    expect(f.find(start, 200, (n) => n.z >= 40)).toBeDefined();
    expect(f.find(start, 200, (n) => n.x === s.stand.x && n.y === s.stand.y && n.z === s.stand.z)).toBeDefined();
    // a corner in the tunnel (the table at 2 1 6) fits: against the wall with its bookshelves one up too, and it cuts
    // the tunnel (the reason the spot is not there)
    const { cornerAt } = await cornerMod();
    const inTunnel = cornerAt(at(w), { x: 2, y: 1, z: 6 }, {}, undefined, home);
    if ('why' in inTunnel) throw new Error(inTunnel.why);
    const g = new WalkFlood(laidOver(at(w), inTunnel));
    g.set(inTunnel.table, cookerBlock());
    expect(inTunnel.shelves.some((p) => p.y === 2)).toBe(true);
    expect(g.find(g.startOf(home)!, 200, (n) => n.z >= 40)).toBeUndefined();
  });

  it('the Realm check\'s home hall (RF37\'s fixture): a corner within 48 steps, nothing of the owner\'s or built within 2, home walked to with it set down', async () => {
    const { cornerSpot, cornerCellOk, cornerPower, CORNER_WALK } = await cornerMod();
    const { WalkFlood, cookerBlock } = await import('../../src/skills/food/walk-flood.ts');
    const { ownerThing } = await import('../../src/skills/food/split.ts');
    const { isBuiltBlock } = await import('../../src/skills/terrain/classify.ts');
    const blockAt = hall();
    const s = cornerSpot(blockAt, HALL_HOME)!;
    expect(s).toBeDefined();
    expect(s.walk).toBeLessThanOrEqual(CORNER_WALK);
    expect(cornerPower(blockAt, s)).toBe(15);
    for (const p of [s.table, ...s.shelves]) {
      expect(cornerCellOk(blockAt, p), key(p)).toBe(true);
      for (let dx = -2; dx <= 2; dx++)
        for (let dz = -2; dz <= 2; dz++)
          for (let dy = -2; dy <= 2; dy++) {
            const n = blockAt({ x: p.x + dx, y: p.y + dy, z: p.z + dz })?.name ?? 'unknown';
            expect(ownerThing(n) || isBuiltBlock(n), `${n} by ${key(p)}`).toBe(false);
          }
    }
    const f = new WalkFlood(blockAt);
    for (const p of [s.table, ...s.shelves]) {
      f.set(p, cookerBlock());
      f.set({ ...p, y: p.y + 1 }, cookerBlock());
    }
    const from = f.startOf(s.stand)!;
    expect(f.find(from, 2 * s.walk + 16, (n) => Math.abs(n.x - HALL_HOME.x) <= 1 && Math.abs(n.z - HALL_HOME.z) <= 1 && Math.abs(n.y - HALL_HOME.y) <= 1)).toBeDefined();
  });

  it('a corner begun before: the bot\'s own bookshelves standing there count, only the rest is set down', async () => {
    const { cornerAt } = await cornerMod();
    const w = flat();
    const mine = new Set(['2,1,2', '-2,1,-2', '2,1,-2']);
    for (const k of mine) {
      const [x, y, z] = k.split(',').map(Number);
      w.put(x!, y!, z!, 'bookshelf');
    }
    const c = cornerAt(at(w), { x: 0, y: 1, z: 0 }, { own: (p) => mine.has(key(p)) });
    if ('why' in c) throw new Error(c.why);
    expect(c.have.map(key).sort()).toEqual([...mine].sort());
    expect(c.shelves).toHaveLength(12);
  });
});

// ---- the rolls -----------------------------------------------------------------------------------------------------

const off = (slot: number, cost: number, ench: [number, number][]): Offer => ({ slot, cost, take: slot + 1, enchants: ench.map(([id, lvl]) => ({ id, lvl })), recipe: 4771 + slot });
/** Three offers with nothing wanted (Efficiency, Unbreaking, Efficiency). */
const plain = (): Offer[] => [off(0, 5, [[15, 1]]), off(1, 15, [[17, 2]]), off(2, 30, [[15, 4]])];
const SILK = 16;

/** A table on fakes: the offers per round by item, the levels, the lapis and the books as the real one moves them. */
function fakeTable(o: { level: number; books?: number; lapis?: number; pick?: boolean; rounds: { pick?: Offer[]; book?: Offer[] }[]; free?: number }) {
  const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
  slots[0] = { ...item('netherite_pickaxe', 1) };
  if (o.pick !== false) slots[5] = { ...item('diamond_pickaxe', 1) };
  slots[30] = { ...item('book', o.books ?? 30) };
  slots[31] = { ...item('lapis_lazuli', o.lapis ?? 40) };
  // filler for the room cases (`free` empty slots left)
  const spare = Array.from({ length: 36 }, (_, i) => i).filter((i) => i !== 0 && i !== 30 && i !== 31 && !(i === 5 && o.pick !== false));
  for (const i of spare.slice(0, Math.max(0, spare.length - (o.free ?? spare.length)))) slots[i] = item('cobblestone', 64);
  const s = { level: o.level, round: 0, calls: [] as string[] };
  const enchant = async (slot: number, ask: EnchantAsk): Promise<EnchantOutcome> => {
    const { chooseOffer } = await tableMod();
    const it = slots[slot]!;
    const isBook = it.name === 'book';
    const r = o.rounds[Math.min(s.round, o.rounds.length - 1)]!;
    const offers = (isBook ? r.book : r.pick) ?? plain();
    const lapis = Math.min(3, slots.reduce((a, x) => a + (x?.name === 'lapis_lazuli' ? x.count : 0), 0));
    const c = chooseOffer(offers, ask, s.level, lapis);
    s.calls.push(`${isBook ? 'book' : 'pick'}@${s.round}${c.ok ? `:${c.offer.cost}` : ''}`);
    const out: EnchantOutcome = { ok: false, offers, slot, levelsBefore: s.level };
    if (!c.ok) return { ...out, reason: 'no_choice', why: c.why, levelsAfter: s.level };
    const e = c.offer.enchants.map((x) => ({ ...x }));
    let to = slot;
    if (isBook) {
      it.count -= 1;
      to = slots.findIndex((x) => !x);
      if (to < 0) return { ...out, reason: 'refused', why: 'no free inventory slot for the enchanted item' };
      if (it.count <= 0) slots[slot] = null;
      slots[to] = { ...item('enchanted_book', 1), enchants: e };
    } else slots[slot] = { ...it, enchants: e };
    s.level -= c.offer.take;
    const l = slots[31]!;
    l.count -= c.offer.take;
    s.round++;
    return { ...out, ok: true, chosen: c.offer, slot: to, item: slots[to], lapisUsed: c.offer.take, levelsAfter: s.level };
  };
  return { slots, s, enchant };
}

describe('ST1: rolling for Silk Touch', () => {
  it('reads the pickaxe each round (free), rolls a book with the cheapest offer, and takes Silk Touch on the pickaxe when the levels pay', async () => {
    const { rollForSilk } = await rollMod();
    const t = fakeTable({ level: 41, rounds: [{}, {}, {}, { pick: [off(0, 6, [[15, 1]]), off(1, 17, [[17, 2]]), off(2, 30, [[SILK, 1], [17, 3]])] }] });
    const r = await rollForSilk({ slots: () => t.slots, level: () => t.s.level, pick: () => 5, enchant: t.enchant, cap: 30 }, () => false);
    expect(r).toMatchObject({ ok: true, got: 'pickaxe', slot: 5, rolls: 3, looks: 4, levels: 3 + 3, lapis: 3 + 3, end: 'silk' });
    expect(t.s.calls).toEqual(['pick@0', 'book@0:5', 'pick@1', 'book@1:5', 'pick@2', 'book@2:5', 'pick@3:30']);
    expect(t.slots[5]?.enchants?.some((e) => e.id === SILK)).toBe(true);
    expect(r.made).toEqual(['Efficiency I', 'Efficiency I', 'Efficiency I']);
    expect(t.s.level).toBe(41 - 6);
  });

  it('a Silk Touch book: taken leaving the anvil\'s 4 levels, else kept on offer (never rolled away)', async () => {
    const { rollForSilk } = await rollMod();
    const book = [off(0, 4, [[SILK, 1]]), off(1, 12, [[17, 1]]), off(2, 30, [[15, 3]])];
    const t = fakeTable({ level: 5, rounds: [{ book }] });
    const r = await rollForSilk({ slots: () => t.slots, level: () => t.s.level, pick: () => 5, enchant: t.enchant, cap: 30, anvilLevels: 4 }, () => false);
    expect(r).toMatchObject({ ok: true, got: 'book', end: 'silk', levels: 1, lapis: 1 });
    expect(t.slots[r.slot!]).toMatchObject({ name: 'enchanted_book', enchants: [{ id: SILK, lvl: 1 }] });
    // level 4: the take would leave 3, under the anvil's 4: kept, no roll after it
    const k = fakeTable({ level: 4, rounds: [{ book }] });
    const r2 = await rollForSilk({ slots: () => k.slots, level: () => k.s.level, pick: () => 5, enchant: k.enchant, cap: 30, anvilLevels: 4 }, () => false);
    expect(r2).toMatchObject({ ok: false, end: 'kept', kept: { cost: 4, on: 'a book' }, rolls: 0, levels: 0 });
    expect(k.s.calls).toEqual(['pick@0', 'book@0']);
  });

  it('a Silk Touch offer on the pickaxe the levels do not pay: no roll (it would change the offers), kept and said', async () => {
    const { rollForSilk } = await rollMod();
    const t = fakeTable({ level: 25, rounds: [{ pick: [off(0, 6, [[15, 1]]), off(1, 17, [[17, 2]]), off(2, 30, [[SILK, 1]])] }] });
    const r = await rollForSilk({ slots: () => t.slots, level: () => t.s.level, pick: () => 5, enchant: t.enchant, cap: 30 }, () => false);
    expect(r).toMatchObject({ ok: false, end: 'kept', kept: { cost: 30, on: 'the diamond pickaxe' }, rolls: 0, levels: 0 });
    expect(t.s.calls).toEqual(['pick@0', 'book@0']);
    expect(t.slots[30]?.count).toBe(30);
  });

  it('the cap: no more than silkRollLevels levels on rolls, then it stops and says so', async () => {
    const { rollForSilk } = await rollMod();
    const t = fakeTable({ level: 50, rounds: [{}] });
    const r = await rollForSilk({ slots: () => t.slots, level: () => t.s.level, pick: () => 5, enchant: t.enchant, cap: 5 }, () => false);
    expect(r).toMatchObject({ ok: false, end: 'cap', rolls: 5, levels: 5, lapis: 5 });
    expect(t.s.level).toBe(45);
    // too few levels for the cheapest offer: ends there (level 4, the cheapest asks 5)
    const low = fakeTable({ level: 7, rounds: [{}] });
    const r2 = await rollForSilk({ slots: () => low.slots, level: () => low.s.level, pick: () => 5, enchant: low.enchant, cap: 30 }, () => false);
    expect(r2).toMatchObject({ end: 'levels', rolls: 3, levels: 3 });
  });

  it('enchanted books do not stack: with fewer than 2 free slots the books made go home first; no room at all ends it', async () => {
    const { rollForSilk } = await rollMod();
    const t = fakeTable({ level: 50, rounds: [{}], free: 4 });
    let stows = 0;
    const stow = async (): Promise<string | undefined> => {
      stows++;
      for (let i = 0; i < 36; i++) if (t.slots[i]?.name === 'enchanted_book') t.slots[i] = null;
      return undefined;
    };
    const r = await rollForSilk({ slots: () => t.slots, level: () => t.s.level, pick: () => 5, enchant: t.enchant, stow, cap: 6 }, () => false);
    expect(r).toMatchObject({ end: 'cap', rolls: 6 });
    expect(stows).toBe(1); // 3 rolls from 4 free slots, the books away, 3 more
    const full = fakeTable({ level: 50, rounds: [{}], free: 4 });
    const r2 = await rollForSilk({ slots: () => full.slots, level: () => full.s.level, pick: () => 5, enchant: full.enchant, stow: async () => 'no chest at home with room', cap: 6 }, () => false);
    expect(r2).toMatchObject({ end: 'room', rolls: 3, why: 'no room for more books (no chest at home with room)' });
  });

  it('the choices: the roll is the cheapest the levels and the cap pay; Silk Touch the fewest levels first', async () => {
    const { rollChoice, silkChoice } = await rollMod();
    expect(rollChoice(plain(), 30, 3, 30)).toMatchObject({ ok: true, offer: { slot: 0 } });
    expect(rollChoice(plain(), 30, 3, 0)).toMatchObject({ ok: false, why: 'the next roll takes 1 level and the cap leaves 0' });
    const two = [off(0, 5, [[15, 1]]), off(1, 15, [[SILK, 1]]), off(2, 30, [[SILK, 1], [17, 3]])];
    expect(silkChoice(two, 30, 3)).toMatchObject({ ok: true, offer: { slot: 1 } });
    expect(silkChoice(two, 14, 3)).toMatchObject({ ok: false });
    expect(rollChoice(two, 14, 3, 30)).toMatchObject({ ok: false }); // never rolled away
  });
});

// ---- the plan, the corner set down, the job --------------------------------------------------------------------------

describe('ST1: the plan line, the refusals, the job', () => {
  const corner = (n = 15) => ({ table: { x: 10, y: 64, z: 3 }, shelves: Array.from({ length: n }, (_, i) => ({ x: i, y: 64, z: 0 })), have: [], entrance: { x: 12, y: 64, z: 3 }, stand: { x: 11, y: 64, z: 3 }, covers: [], walk: 9 });

  it('says what it makes and spends before anything moves (the brief\'s line), and refuses in plain words', async () => {
    const { tablePlan, topLevel } = await jobMod();
    const base = { level: 41, cap: 30, books: 94, lapis: 1839, missing: [], rollBooks: 48 };
    expect(tablePlan({ ...base, site: { kind: 'corner', plan: corner() } })).toEqual({ ok: true, line: 'get silk_touch_pickaxe: no Silk Touch book at home: I make an enchanting table and 15 bookshelves (needs 46 books: have 94), then roll books for Silk Touch (up to 30 levels: I have 41)', shelves: 15, table: true, rolls: 30 });
    expect(tablePlan({ ...base, site: { kind: 'standing', at: { x: 1, y: 2, z: 3 }, power: 15, own: false } }).line).toBe('get silk_touch_pickaxe: no Silk Touch book at home: I roll books for Silk Touch at the enchanting table at 1 2 3 (15 bookshelves; up to 30 levels: I have 41)');
    expect(tablePlan({ ...base, level: 12, site: { kind: 'corner', plan: corner() } }).line).toBe("get silk_touch_pickaxe: no Silk Touch book at home, and an enchanting table offers its best for level 30: I have 12 (the mend chore's Nether trips get levels)");
    expect(topLevel(4)).toBe(14); // power 4: its best asks 14 at most
    expect(tablePlan({ ...base, level: 14, site: { kind: 'standing', at: { x: 1, y: 2, z: 3 }, power: 4, own: false } }).line).toBe('get silk_touch_pickaxe: no Silk Touch book at home: I roll books for Silk Touch at the enchanting table at 1 2 3 (power 4; up to 30 levels: I have 14)');
    expect(tablePlan({ ...base, level: 13, site: { kind: 'standing', at: { x: 1, y: 2, z: 3 }, power: 4, own: false } }).line).toBe("get silk_touch_pickaxe: no Silk Touch book at home, and an enchanting table of power 4 offers its best for level 14: I have 13 (the mend chore's Nether trips get levels)");
    expect(tablePlan({ ...base, missing: [{ item: 'leather', n: 30 }, { item: 'diamond', n: 2 }], site: { kind: 'corner', plan: corner() } }).line).toBe('get silk_touch_pickaxe: no Silk Touch book at home; an enchanting table and 15 bookshelves need 46 books, 4 obsidian and 2 diamonds, and I lack 30 leather and 2 diamonds (not carried or in the chests at home)');
    expect(tablePlan({ ...base, lapis: 0, site: { kind: 'corner', plan: corner() } }).line).toBe('get silk_touch_pickaxe: no Silk Touch book at home, and no lapis lazuli carried or in the chests at home (each roll at the enchanting table takes 1)');
    expect(tablePlan({ ...base, site: { kind: 'none', why: 'no place for it' } }).line).toBe('get silk_touch_pickaxe: no Silk Touch book at home, and no place for it');
    expect(tablePlan({ ...base, rollBooks: 0, site: { kind: 'corner', plan: corner() } }).line).toBe('get silk_touch_pickaxe: no Silk Touch book at home; an enchanting table and 15 bookshelves take 46 books of my 94, and none would be left to roll');
    expect(tablePlan({ ...base, rollBooks: 7, site: { kind: 'corner', plan: corner() } })).toMatchObject({ ok: true, rolls: 7 });
  });

  it('sets the corner down: plants cleared, the bookshelves low first from the table\'s cell, the table from the cell by the entrance', async () => {
    const { buildCorner } = await jobMod();
    const world = new Map<string, string>([['1,64,1', 'short_grass']]);
    const calls: string[] = [];
    const recorded: string[] = [];
    let feet = { x: 0, y: 64, z: 0 };
    const plan = { table: { x: 0, y: 64, z: 0 }, shelves: [{ x: 2, y: 65, z: 0 }, { x: 2, y: 64, z: 0 }, { x: -2, y: 64, z: 1 }], have: [], entrance: { x: 0, y: 64, z: 2 }, stand: { x: 0, y: 64, z: 1 }, covers: [{ x: 1, y: 64, z: 1 }], walk: 3 };
    const r = await buildCorner(
      {
        blockAt: (p) => ({ name: world.get(key(p)) ?? 'air' }),
        goto: async (p) => {
          feet = p;
          calls.push(`goto ${key(p)}`);
          return { ok: true };
        },
        dig: async (p) => {
          world.delete(key(p));
          calls.push(`dig ${key(p)}`);
          return { ok: true };
        },
        place: async (p, o) => {
          if (o.item === 'enchanting_table') expect(feet).toEqual(plan.stand);
          world.set(key(p), o.item);
          calls.push(`place ${o.item} ${key(p)}`);
          return { ok: true };
        },
        record: (n, p) => recorded.push(`${n} ${key(p)}`),
      },
      plan,
      () => false,
    );
    expect(r).toEqual({ at: { x: 0, y: 64, z: 0 } });
    expect(calls).toEqual(['goto 0,64,0', 'dig 1,64,1', 'place bookshelf 2,64,0', 'place bookshelf -2,64,1', 'place bookshelf 2,65,0', 'goto 0,64,1', 'place enchanting_table 0,64,0']);
    expect(recorded).toEqual(['bookshelf 2,64,0', 'bookshelf -2,64,1', 'bookshelf 2,65,0', 'enchanting_table 0,64,0']);
  });

  it('the job on fakes: the corner made and set down, the rolls, Silk Touch straight on the pickaxe, the books made put away and the rest back', async () => {
    const { silkByTable, tablePlan } = await jobMod();
    const t = fakeTable({ level: 41, rounds: [{}, {}, { pick: [off(0, 6, [[15, 1]]), off(1, 17, [[17, 2]]), off(2, 30, [[SILK, 1]])] }], pick: false });
    const steps: string[] = [];
    const site = { kind: 'corner' as const, plan: corner() };
    const plan = tablePlan({ level: 41, cap: 30, books: 94, lapis: 100, missing: [], rollBooks: 40, site });
    if (!plan.ok) throw new Error(plan.line);
    let stowed = 0;
    const r = await silkByTable(
      {
        slots: () => t.slots,
        level: () => t.s.level,
        cap: () => 30,
        makeItems: async (n) => (steps.push(`make ${n}`), undefined),
        spotAgain: () => corner(),
        build: async (p) => (steps.push(`build ${key(p.table)}`), { at: p.table }),
        remember: (p, own) => steps.push(`remember ${key(p)} ${own}`),
        power: () => 15,
        takeRoll: async (books, lapis) => {
          steps.push(`take ${books} ${lapis}`);
          t.slots[5] = item('diamond_pickaxe', 1);
          return { pick: 5 };
        },
        walkTo: async () => ({ ok: true }),
        inReach: () => true,
        enchant: (_at, slot, ask) => t.enchant(slot, ask),
        stow: async (made) => {
          for (let i = 0; i < 36; i++)
            if (made(i)) {
              t.slots[i] = null;
              stowed++;
            }
          return undefined;
        },
        putBack: async (names) => void steps.push(`put back ${names.join(' ')}`),
        anvil: async () => ({ ok: false, line: 'no anvil' }),
      },
      plan,
      site,
      () => false,
    );
    expect(r).toMatchObject({ ok: true, slot: 5, built: true, table: { x: 10, y: 64, z: 3 } });
    expect(r.line).toBe('get silk_touch_pickaxe: made one at the enchanting table at 10 64 3: a diamond pickaxe with Silk Touch (slot 5) after 2 rolls (5 levels, 5 lapis); 2 books made put away at home');
    expect(steps).toEqual(['make 15', 'build 10,64,3', 'remember 10,64,3 true', 'take 31 33', 'put back book lapis_lazuli']);
    expect(stowed).toBe(2);
  });

  it('a Silk Touch book from the table: onto the pickaxe it looked with at the anvil, said in one short line (the anvil\'s own line was cut off in chat)', async () => {
    const { silkByTable, tablePlan } = await jobMod();
    const t = fakeTable({ level: 41, rounds: [{}, { book: [off(0, 8, [[SILK, 1]]), off(1, 18, [[17, 2]]), off(2, 30, [[32, 3]])] }] });
    const site = { kind: 'standing' as const, at: { x: 1, y: 2, z: 3 }, power: 15, own: true };
    const plan = tablePlan({ level: 41, cap: 30, books: 30, lapis: 40, missing: [], rollBooks: 30, site });
    if (!plan.ok) throw new Error(plan.line);
    const anvils: number[] = [];
    const puts: string[] = [];
    const r = await silkByTable(
      {
        slots: () => t.slots,
        level: () => t.s.level,
        cap: () => 30,
        makeItems: async () => 'never',
        spotAgain: () => undefined,
        build: async () => ({ why: 'never' }),
        remember: () => undefined,
        power: () => 15,
        takeRoll: async () => ({ pick: 5 }),
        walkTo: async () => ({ ok: true }),
        inReach: () => true,
        enchant: (_at, slot, ask) => t.enchant(slot, ask),
        stow: async (made) => {
          for (let i = 0; i < 36; i++) if (made(i)) t.slots[i] = null;
          return undefined;
        },
        putBack: async (names) => void puts.push(names.join(' ')),
        anvil: async (pick) => {
          anvils.push(pick);
          return { ok: true, line: 'get silk_touch_pickaxe: made one: a diamond pickaxe with Silk Touch for 4 levels at the anvil at 4 5 6 (slot 5); it picks my ender chest up again', slot: 5, paid: 4 };
        },
      },
      plan,
      site,
      () => false,
    );
    expect(anvils).toEqual([5]);
    expect(r).toMatchObject({ ok: true, slot: 5, paid: 6 }); // 1 roll and the Silk Touch offer's 1 at the table, 4 at the anvil
    expect(r.line).toBe('get silk_touch_pickaxe: made one: a diamond pickaxe with Silk Touch (slot 5), its book from the enchanting table at 1 2 3 after 1 roll (2 levels, 2 lapis), then 4 levels at the anvil; 1 book made put away at home');
    expect(puts).toEqual(['book lapis_lazuli']);
  });

  it('the cap spent with no Silk Touch: says what was spent and got, the books made at home, the rest back', async () => {
    const { silkByTable, tablePlan } = await jobMod();
    const t = fakeTable({ level: 41, rounds: [{}] });
    const site = { kind: 'standing' as const, at: { x: 1, y: 2, z: 3 }, power: 15, own: true };
    const plan = tablePlan({ level: 41, cap: 4, books: 30, lapis: 40, missing: [], rollBooks: 30, site });
    if (!plan.ok) throw new Error(plan.line);
    const puts: string[] = [];
    const r = await silkByTable(
      {
        slots: () => t.slots,
        level: () => t.s.level,
        cap: () => 4,
        makeItems: async () => 'never',
        spotAgain: () => undefined,
        build: async () => ({ why: 'never' }),
        remember: () => undefined,
        power: () => 15,
        takeRoll: async () => ({ pick: 5 }),
        walkTo: async () => ({ ok: true }),
        inReach: () => true,
        enchant: (_at, slot, ask) => t.enchant(slot, ask),
        stow: async (made) => {
          for (let i = 0; i < 36; i++) if (made(i)) t.slots[i] = null;
          return undefined;
        },
        putBack: async (names) => void puts.push(names.join(' ')),
        anvil: async () => ({ ok: false, line: 'never' }),
      },
      plan,
      site,
      () => false,
    );
    expect(r.ok).toBe(false);
    expect(r.line).toBe('get silk_touch_pickaxe: no Silk Touch at the enchanting table at 1 2 3 after 4 rolls (4 levels, 4 lapis): the cap of 4 levels is spent (silkRollLevels; !get silk_touch_pickaxe rolls on); 4 books made put away at home');
    expect(puts).toEqual(['book lapis_lazuli diamond_pickaxe']);
    expect(t.slots[5]?.enchants).toBeUndefined(); // the pickaxe looked with is still plain
  });
});

describe('ST1: the books made at home, and the anvil after the table', () => {
  it('the chest memory notes the enchanted books by their enchantments (ChestRecord.books)', async () => {
    const { booksOf } = await tableMod();
    const eff = { ...item('enchanted_book', 1), enchants: [{ id: 15, lvl: 4 }] };
    const two = { ...item('enchanted_book', 1), enchants: [{ id: 17, lvl: 2 }, { id: 26, lvl: 1 }] };
    expect(booksOf([eff, eff, two, item('book', 12), null])).toEqual({ 'Efficiency IV': 2, 'Unbreaking II, Mending': 1 });
    const h = fakeHome({ containers: { '3,0,0': { kind: 'chest', items: [eff, two, item('book', 5)] } }, inv: [] });
    await h.logistics.scan(() => false);
    const rec = h.logistics.records().find((r: ChestRecord) => r.x === 3)!;
    expect(rec.books).toEqual({ 'Efficiency IV': 1, 'Unbreaking II, Mending': 1 });
    // the file keeps it
    const { ChestMemory } = await import('../../src/world/cache/chests.ts');
    const dir = mkdtempSync(join(tmpdir(), 'st1-'));
    try {
      const m = new ChestMemory({ dir });
      m.set(rec);
      m.flushSync();
      expect(new ChestMemory({ dir }).get(rec)!.books).toEqual({ 'Efficiency IV': 1, 'Unbreaking II, Mending': 1 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the books made spread over the chests with some room when none has room for all (an e2e run kept 17 books: 13 and 9 slots free)', async () => {
    const { chestOrder } = await import('../../src/chat/commands-silk-table.ts');
    const rec = (x: number, free: number, contents: Record<string, number> = {}): ChestRecord => ({ x, y: 0, z: 0, kind: 'chest', size: 27, free, stacks: 27 - free, contents, room: {}, boxes: { empty: 0, full: 0 }, readAt: 0 }) as unknown as ChestRecord;
    const at = { x: 0, y: 0, z: 0 };
    const near = rec(2, 13, { book: 140 });
    const far = rec(6, 9, { enchanted_book: 18 });
    const full = rec(1, 0, { enchanted_book: 27 });
    expect(chestOrder([full, far, near], 'enchanted_book', 17, at).map((r) => r.x)).toEqual([6, 2]); // the one holding books first
    expect(chestOrder([full, far, near], 'book', 17, at).map((r) => r.x)).toEqual([2, 6]);
    expect(chestOrder([full, rec(4, 3), near], 'stick', 17, at).map((r) => r.x)).toEqual([2, 4]); // the most room first
    // one with room for all first, the one holding the item before the nearer
    const big = rec(9, 20);
    const holds = rec(12, 18, { enchanted_book: 3 });
    expect(chestOrder([near, big, holds], 'enchanted_book', 17, at).map((r) => r.x)).toEqual([12, 9, 2]);
    expect(chestOrder([full], 'enchanted_book', 1, at)).toEqual([]);
  });

  it('EV1\'s anvil job takes the Silk Touch book the bot carries and the pickaxe the table\'s job took (before: refused, no book at home)', async () => {
    const { makeSilkPickaxe, silkPrecheck } = await silkMod();
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    slots[0] = item('netherite_pickaxe', 1);
    slots[7] = { ...item('enchanted_book', 1), enchants: [{ id: SILK, lvl: 1 }] };
    slots[9] = item('diamond_pickaxe', 1);
    const takes: string[] = [];
    const d = {
      inventory: { slots },
      records: () => [] as ChestRecord[],
      level: () => 20,
      take: async (name: string) => (takes.push(name), { why: 'none' }),
      anvil: () => ({ x: 5, y: 0, z: 5 }),
      walkTo: async () => ({ ok: true as const }),
      inReach: () => true,
      use: async (_at: Vec3, u: { input: number }, predict: (t: ItemStack) => ItemStack) => {
        slots[u.input] = predict(slots[u.input]!);
        slots[7] = null;
        return { ok: true, slot: u.input, levelsBefore: 20, levelsAfter: 16 };
      },
    };
    expect(silkPrecheck(d, { pick: 9 })).toBeUndefined();
    const r = await makeSilkPickaxe(d, () => false, { pick: 9 });
    expect(r.ok).toBe(true);
    expect(takes).toEqual([]); // nothing out of the chests: the book and the pickaxe carried
    expect(slots[9]?.enchants?.some((e) => e.id === SILK)).toBe(true);
    expect(slots[0]?.enchants).toBeUndefined(); // the bot's own pickaxe never goes on the anvil
  });

  it('the line where no book is: the enchanting table makes one now (before: a librarian, I do neither)', async () => {
    const { noSilkBookWords, silkLine } = await silkMod();
    expect(noSilkBookWords({ books: 0, unread: 0, picks: 1, iron: 0 }, 0)).toBe('no Silk Touch book at home (!get silk_touch_pickaxe makes one at an enchanting table)');
    expect(silkLine(false, { books: 0, unread: 0, picks: 1, iron: 0 })).toBe('Silk Touch pickaxe: none; no Silk Touch book at home (!get silk_touch_pickaxe makes one at an enchanting table)');
  });
});
