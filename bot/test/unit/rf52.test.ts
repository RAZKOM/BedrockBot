// Track RF52: leftovers of Realm check 48 (ST1's first Realm trial, .work/rc48/report.md).
// 1. At the demo base home (a storage room floored with planks) `!get silk_touch_pickaxe` walked to the room's crafting
//    table, found it `not visible` (its top, the face toward the eye, under a furnace; its south face clear) and no cell
//    for a table of its own (every cell by the feet a built floor): `crafting 1 enchanting_table made 0 (no table)`, said
//    at the normal level (the job alerts' `reached no one` line carried it into the game). The faces in sight
//    (look.ts facesFacing; the crafter's cases are in skills/craft-crafter.test.ts), the table spots past the feet
//    (table-spot.ts tableSpotsNear, the built floor last) and a `!get` end at the quiet level (commands-get.ts sayEnd).
// 2. The bot's own Silk Touch pickaxe in a hopper line's chest (`cookerMachine`) was unseen by the stock and the fetch,
//    and the anvil job spent an owner's Silk Touch book on an owner's pickaxe: a take-back asks any chest, and nothing is
//    made while one is recorded (silk.ts fetchSilkPickaxe, silkAway, silkPrecheck).
// 3. Lapis blocks, stored bookshelves and enchanting tables not counted; the lack named as raw materials (silk-table.ts
//    tableStock, cornerNeeds, itemWords; chain.ts lackAt).
// 4. After a failed corner 86 planks and a crafted crafting table stayed carried (silk-table.ts leftoversOf).
// 5. Long in-game end lines (151 and 130 bytes): the chat's short form (style.ts chatShort, endLines).
// The imports are namespace imports where a name is new, so each case runs, and fails, on the base source.
import { describe, expect, it } from 'vitest';
import * as getMod from '../../src/chat/commands-get.ts';
import { GetController } from '../../src/chat/commands-get.ts';
import type { TagLike } from '../../src/chat/levels.ts';
import * as style from '../../src/chat/style.ts';
import type { ChatLine } from '../../src/chat/text.ts';
import * as chain from '../../src/skills/craft/chain.ts';
import type { Recipe } from '../../src/skills/craft/recipes.ts';
import type { CornerPlan } from '../../src/skills/enchant/corner.ts';
import * as spot from '../../src/skills/craft/table-spot.ts';
import * as look from '../../src/skills/dig/look.ts';
import type { Process } from '../../src/tasks/process/manager.ts';
import * as silk from '../../src/tasks/process/silk.ts';
import * as table from '../../src/tasks/process/silk-table.ts';
import type { ChestRecord } from '../../src/world/cache/chests.ts';
import type { BlockInfo, ItemStack, Vec3 } from '../../src/world/types.ts';

const SILK = { id: 16, lvl: 1 };
const EFFICIENCY = { id: 15, lvl: 4 };
const VANISHING = { id: 28, lvl: 1 };
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const stack = (name: string, count: number, o: Partial<ItemStack> = {}): ItemStack => ({ name, count, networkId: 1, metadata: 0, ...o });
const rec = (x: number, contents: Record<string, number>, o: Partial<ChestRecord> = {}): ChestRecord => ({ x, y: 66, z: -31, kind: 'chest', size: 27, free: 20, stacks: 3, contents, room: {}, boxes: { empty: 0, full: 0 }, double: false, readAt: 1, ...o });
const AIR: BlockInfo = { name: 'air', stateId: 0, states: {}, hardness: 0, solid: false, boxes: [] };
const full = (name: string): BlockInfo => ({ name, stateId: 1, states: {}, hardness: 1, solid: true, boxes: [[0, 0, 0, 1, 1, 1]] });
const built = (n: string): boolean => n.endsWith('_planks');

// ---- 1 ------------------------------------------------------------------------------------------------------------

describe('1: a crafting table used by any face in sight; a table spot past the feet; the end line reaches the owner (RC48 HIGH)', () => {
  it('facesFacing: the Realm table at 20222 95 -478 from the eye at 20223.5 96.62 -476.5: the top first (covered there), then the south and east faces', () => {
    const faces = look.facesFacing?.({ x: 20223.5, y: 96.62, z: -476.5 }, { x: 20222, y: 95, z: -478 });
    expect(faces?.[0]).toBe(look.FACE.up); // (faceToward's: the one the base source alone tried)
    expect(faces).toEqual(expect.arrayContaining([look.FACE.south, look.FACE.east]));
    expect(faces).toHaveLength(3);
    expect(faces).not.toContain(look.FACE.down);
    // an eye inside the block's column on two axes: one face only
    expect(look.facesFacing?.({ x: 0.5, y: 3.62, z: 0.5 }, { x: 0, y: 0, z: 0 })).toEqual([look.FACE.up]);
  });

  /** A plank floor `r` round 0 0 at y -1 (built), grass beyond, air at y 0 and over. */
  const room = (r: number): ((p: Vec3) => BlockInfo) => (p) => (p.y === -1 ? (Math.abs(p.x) <= r && Math.abs(p.z) <= r ? full('oak_planks') : full('grass_block')) : p.y < -1 ? full('stone') : AIR);
  const FEET: Vec3 = { x: 0.5, y: 0, z: 0.5 };

  it('tableSpotsNear: on a plank floor 2 round the feet the ring has no cell; the nearest natural cell 3 off is next (before: none, `no free cell next to the bot`)', () => {
    const at = room(2);
    expect(spot.tableSpots(at, FEET, built)).toEqual([]);
    const near = spot.tableSpotsNear?.(at, FEET, built) ?? [];
    expect(near.length).toBeGreaterThan(0);
    expect(Math.max(Math.abs(near[0]!.p.x), Math.abs(near[0]!.p.z))).toBe(3);
    expect(near[0]!.p.y).toBe(0);
    // every one on grass (never the planks), within TABLE_SPOT_NEAR, never in the body
    for (const s of near) {
      expect(at({ ...s.p, y: s.p.y - 1 }).name).toBe('grass_block');
      expect(Math.hypot(s.p.x, s.p.z)).toBeLessThanOrEqual((spot.TABLE_SPOT_NEAR ?? 6) + 0.5);
    }
    // a floor of planks 8 round: none near; the built floor by the feet is the last tier
    expect(spot.tableSpotsNear?.(room(8), FEET, built)).toEqual([]);
    const floor = spot.tableSpots(room(8), FEET, built, undefined, { builtFloor: true });
    expect(floor.length).toBe(12);
    expect(floor[0]!.p).toMatchObject({ y: 0 });
  });

  it('a cell one up beside the feet holding the head is no spot (the body is 1.8 high)', () => {
    // a step up: the cell at y 1 beside the feet stands on a natural block at y 0 the body is next to
    const at = (p: Vec3): BlockInfo => (p.y === 0 && p.x === 0 && p.z === 1 ? full('stone') : room(8)(p));
    const near = spot.tableSpotsNear?.(at, { x: 0.5, y: 0, z: 0.9 }, built) ?? [];
    expect(near.some((s) => s.p.x === 0 && s.p.y === 1 && s.p.z === 1)).toBe(false);
  });

  const LINE: ChatLine = { type: 'chat', source: 'Owner', message: '!get', body: '!get', xuid: '1', truth: false };
  const silkRig = (result: { ok: boolean; line: string; short?: string }) => {
    const said: [string, TagLike | undefined][] = [];
    const c = new GetController({ dispatch: () => undefined, processes: { userProcesses: () => [], find: () => [], stop: () => true } });
    const p = { name: 'get', kind: 'user', priority: 40, done: false } as unknown as Process;
    c.silkPickaxe = () => ({ process: p, done: Promise.resolve(result) });
    c.run(LINE, ['silk_touch_pickaxe'], (m, tag) => said.push([m, tag]));
    return said;
  };
  const levelOf = (t: TagLike | undefined): string | undefined => (typeof t === 'string' ? t : t?.level);

  it('`!get silk_touch_pickaxe` failed: its end line at the quiet level with the alert priority (before: normal, not in the game for a panel command)', async () => {
    const line = 'get silk_touch_pickaxe: making the enchanting table and its bookshelves failed (crafting 1 enchanting_table made 0 (no table))';
    const said = silkRig({ ok: false, line });
    await flush();
    const end = said.at(-1)!;
    expect(levelOf(end[1])).toBe('quiet');
    expect(typeof end[1] === 'object' ? end[1].priority : undefined).toBe('alert');
    expect(style.wireSize(end[0])).toBeLessThanOrEqual(80);
    expect(end[0].startsWith('get silk_touch_pickaxe: making the enchanting table')).toBe(true);
    // the whole line at the verbose level first (the panel and the log)
    expect(said.at(-2)).toEqual([line, 'verbose']);
  });

  it('sayEnd: a line that fits goes once, quiet; a failure carries the alert priority', () => {
    const said: [string, TagLike | undefined][] = [];
    getMod.sayEnd?.((m, t) => said.push([m, t]), 'get ender_chest: made 1', undefined, false);
    getMod.sayEnd?.((m, t) => said.push([m, t]), 'get ender_chest: made 0 of 1', undefined, true);
    expect(said).toEqual([
      ['get ender_chest: made 1', 'quiet'],
      ['get ender_chest: made 0 of 1', { level: 'quiet', priority: 'alert' }],
    ]);
  });
});

// ---- 2 ------------------------------------------------------------------------------------------------------------

describe('2: the bot\'s Silk Touch pickaxe in a machine\'s chest is taken back; nothing is made while one is recorded (RC48 MED)', () => {
  // the Realm's chests: 350 66 -31 in a hopper line (the bot's own pickaxe), 341 57 -51 the owner's Silk Touch book,
  // 327 60 -49 the owner's diamond pickaxe (Efficiency IV, Curse of Vanishing)
  const MACHINE = rec(350, { diamond_pickaxe: 1 }, { silk: { diamond_pickaxe: 1 } });
  const BOOKS = rec(341, { enchanted_book: 3 }, { z: -51, y: 57, kind: 'barrel', silk: { enchanted_book: 1 } });
  const PICKS = rec(327, { diamond_pickaxe: 1 }, { y: 60, z: -49, silk: {}, enchanted: { diamond_pickaxe: 1 } });
  const records = [MACHINE, BOOKS, PICKS];
  const machine = (r: ChestRecord): boolean => r.x === 350;
  const chestItems: Record<number, ItemStack[]> = {
    350: [stack('diamond_pickaxe', 1, { enchants: [SILK] })],
    341: [stack('enchanted_book', 1, { enchants: [SILK] })],
    327: [stack('diamond_pickaxe', 1, { enchants: [EFFICIENCY, VANISHING] })],
  };

  /** The wiring's take (commands-vault.ts silkDeps.take): a machine's chest skipped unless `anyChest`. */
  const rig = (recs: ChestRecord[] = records) => {
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    const asked: { name: string; chests: number[] }[] = [];
    const take: silk.SilkDeps['take'] = (name, pick) => {
      const p = pick as typeof pick & { anyChest?: boolean };
      const chests = recs.filter((r) => !((p.anyChest !== true && machine(r)) || (p.skip?.(r) ?? false)) && (p.chest?.(r) ?? 1) > 0).map((r) => r.x);
      asked.push({ name, chests });
      const items = chests.flatMap((x) => chestItems[x] ?? []).filter((st) => st.name === name && pick.accept(st));
      const best = [...items].sort((a, b) => (pick.rank?.(b) ?? 0) - (pick.rank?.(a) ?? 0))[0];
      if (!best) return Promise.resolve({ why: 'none fits' });
      const free = slots.findIndex((s) => !s);
      slots[free] = best;
      return Promise.resolve({ slot: free });
    };
    // (as the wiring passes it: the materials' skip beside the take)
    const deps = { inventory: { slots }, records: () => recs, skip: machine, take, level: () => 30, anvil: () => ({ x: 320, y: 64, z: -57 }) };
    return { slots, asked, take, deps };
  };

  it('the stock counts it in a machine\'s chest (before: 0, `!vault status` said none)', () => {
    expect(silk.silkStock(records, machine).stored).toBe(1);
    expect(silk.silkLine(false, silk.silkStock(records, machine))).toBe('Silk Touch pickaxe: none carried; 1 in the chests at home (!get silk_touch_pickaxe takes it)');
    // the materials still keep out of it: its plain pickaxes are no base
    expect(silk.silkStock([rec(350, { diamond_pickaxe: 2 }, { silk: {} })], machine).picks).toBe(0);
  });

  it('fetchSilkPickaxe takes it out of the machine\'s chest; no book and no other pickaxe is asked for (before: none seen, the anvil job spent the owner\'s book)', async () => {
    const r = rig();
    const f = await silk.fetchSilkPickaxe(r.deps, () => false);
    expect(f).toMatchObject({ ok: true });
    expect(r.asked).toEqual([{ name: 'diamond_pickaxe', chests: [350] }]);
    expect(r.slots.filter(Boolean).map((s) => s!.enchants)).toEqual([[SILK]]);
    expect(f?.short).toMatch(/^get silk_touch_pickaxe: took mine back from the chests at home \(slot \d+\)$/);
  });

  it('silkPrecheck refuses while one is recorded, in a machine\'s chest or out of reach (before: the anvil job went on)', () => {
    const r = rig();
    const pre = silk.silkPrecheck({ ...r.deps, makeAnvil: undefined }, {});
    expect(pre).toMatchObject({ ok: false });
    expect(pre?.line).toBe('get silk_touch_pickaxe: one lies in the chest at 350 66 -31 (!get silk_touch_pickaxe takes it); I make no other one while it is there');
  });

  it('one that does not come out while the memory still holds it: said, nothing made; a record the take proved stale lets the make go on', async () => {
    const r = rig();
    const deny: silk.SilkDeps['take'] = (name) => (r.asked.push({ name, chests: [] }), Promise.resolve({ why: 'the chest did not open' }));
    const f = await silk.fetchSilkPickaxe({ ...r.deps, take: deny }, () => false);
    expect(f).toMatchObject({ ok: false });
    expect(f?.interrupted).toBeUndefined();
    expect(f?.line).toBe('get silk_touch_pickaxe: the one in the chest at 350 66 -31 did not come out (the chest did not open); I make no other one while it is there');
    // the take read the chest again and found none: the record is gone, the make goes on
    const recs = [rec(350, { diamond_pickaxe: 1 }, { silk: { diamond_pickaxe: 1 } }), BOOKS, PICKS];
    const stale: silk.SilkDeps['take'] = () => {
      recs[0] = rec(350, {}, { silk: {} });
      return Promise.resolve({ why: 'none fits' });
    };
    expect(await silk.fetchSilkPickaxe({ ...rig(recs).deps, take: stale }, () => false)).toBeUndefined();
  });

  it('one recorded only out of reach: `!get silk_touch_pickaxe` is refused with where it lies; the status says so', async () => {
    const away = rec(350, { diamond_pickaxe: 1 }, { silk: { diamond_pickaxe: 1 }, unreachable: 'no path' });
    const recs = [away, BOOKS, PICKS];
    expect(silk.silkAway?.(recs)?.line).toBe('get silk_touch_pickaxe: one lies in the chest at 350 66 -31, which I cannot reach (no path); I make no other one while it is there');
    expect(silk.silkAway?.(records)).toBeUndefined();
    const r = rig(recs);
    expect(await silk.fetchSilkPickaxe(r.deps, () => false)).toMatchObject({ ok: false });
    expect(r.asked).toEqual([]);
    const st = silk.silkStock(recs, machine);
    expect(st).toMatchObject({ stored: 0, storedAway: 1 });
    expect(silk.silkLine(false, st)).toBe('Silk Touch pickaxe: none carried; 1 in a chest at home I cannot reach (clear the way, then !get silk_touch_pickaxe)');
  });
});

// ---- 3 ------------------------------------------------------------------------------------------------------------

/** A recipe of `out` (shapeless: a table when more than 4 inputs). */
const recipe = (out: string, count: number, input: Record<string, number>): Recipe => ({
  id: out,
  networkId: 1,
  shaped: false,
  width: 0,
  height: 0,
  input: Object.entries(input).map(([name, n]) => ({ name, metadata: 0, count: n })),
  output: [{ name: out, count, networkId: 1, metadata: 0, blockRuntimeId: 0 }],
  block: 'crafting_table',
  priority: 0,
});
const CORNER_RECIPES: Recipe[] = [
  recipe('enchanting_table', 1, { book: 1, diamond: 2, obsidian: 4 }),
  recipe('bookshelf', 1, { oak_planks: 6, book: 3 }),
  recipe('book', 1, { paper: 3, leather: 1 }),
  recipe('paper', 3, { sugar_cane: 3 }),
  recipe('leather', 1, { rabbit_hide: 4 }),
  recipe('diamond', 9, { diamond_block: 1 }),
  recipe('oak_planks', 4, { oak_log: 1 }),
];
const INDEX = { byOutput: (item: string) => CORNER_RECIPES.filter((r) => r.output[0]!.name === item) };
const CORNER_LEVEL = (i: string): boolean => /^(book|obsidian|diamond|planks)$|_planks$/.test(i);

describe('3: ST1\'s stock and words (RC48 LOW)', () => {
  it('tableStock: a lapis block is 9 lapis; stored bookshelves and enchanting tables count (before: `no lapis lazuli` with 2 blocks at home)', () => {
    const have: Record<string, number> = { book: 4, lapis_block: 2, bookshelf: 6, enchanting_table: 0 };
    expect(table.tableStock?.((n) => have[n] ?? 0)).toEqual({ books: 4, lapis: 18, stored: { shelves: 6, table: 0 } });
  });

  it('cornerNeeds: 6 bookshelves stored leave 9 to make: 28 books (before: the line asked for 46)', () => {
    expect(table.cornerNeeds?.(15, { shelves: 6, table: 0 })).toEqual({ shelves: 9, table: 1, books: 28, planks: 54, obsidian: 4, diamonds: 2 });
    expect(table.cornerNeeds?.(15, { shelves: 20, table: 1 })).toMatchObject({ shelves: 0, table: 0, books: 0, obsidian: 0, diamonds: 0 });
  });

  it('lackAt: the corner\'s lack in books and diamonds, not sugar cane, rabbit hide and a diamond block (the Realm\'s stock)', () => {
    const slots = [stack('book', 4), stack('sugar_cane', 90), stack('oak_planks', 90), stack('obsidian', 4), stack('bookshelf', 6)];
    const targets = [
      { item: 'enchanting_table', n: 1 },
      { item: 'bookshelf', n: 15 },
    ];
    // the chain alone names the raw materials
    expect(chain.planChain(INDEX, targets, slots, { tableNear: true }).missing.map((m) => m.item).sort()).toEqual(['diamond_block', 'rabbit_hide']);
    expect(chain.lackAt?.(INDEX, targets, slots, { tableNear: true }, CORNER_LEVEL)).toEqual([
      { item: 'diamond', n: 2 },
      { item: 'book', n: 24 },
    ]);
    // 10 leather make 10 of the books (the sugar cane gives the paper): 14 lack
    expect(chain.lackAt?.(INDEX, targets, [...slots, stack('leather', 10)], { tableNear: true }, CORNER_LEVEL)).toEqual([
      { item: 'diamond', n: 2 },
      { item: 'book', n: 14 },
    ]);
    expect(chain.lackAt?.(INDEX, targets, [...slots, stack('leather', 30), stack('diamond', 2)], { tableNear: true }, CORNER_LEVEL)).toEqual([]);
  });

  it('the plan line: what to bring at the level it plans (before: `I lack 1 diamond block, 90 sugar cane and 168 rabbit hide`)', () => {
    const plan: CornerPlan = { table: { x: 10, y: 64, z: 3 }, shelves: Array.from({ length: 15 }, (_, i) => ({ x: i, y: 64, z: 0 })), have: [], entrance: { x: 12, y: 64, z: 3 }, stand: { x: 11, y: 64, z: 3 }, covers: [], walk: 9 };
    const input = { level: 34, cap: 30, site: { kind: 'corner' as const, plan }, books: 4, lapis: 18, missing: [{ item: 'diamond_block', n: 1 }, { item: 'rabbit_hide', n: 96 }], rollBooks: 0, lack: [{ item: 'diamond', n: 2 }, { item: 'book', n: 24 }], stored: { shelves: 6, table: 0 } };
    const line = table.tablePlan(input).line;
    expect(line).toBe('get silk_touch_pickaxe: no Silk Touch book at home; an enchanting table and 15 bookshelves need 28 books, 4 obsidian and 2 diamonds, and I lack 2 diamonds and 24 books (not carried or in the chests at home)');
    expect(table.itemWords?.(1, 'diamond')).toBe('1 diamond');
    expect(table.itemWords?.(4, 'obsidian')).toBe('4 obsidian');
    expect(table.itemWords?.(9, 'bookshelf')).toBe('9 bookshelves');
    expect(table.itemWords?.(30, 'leather')).toBe('30 leather');
  });
});

// ---- 4 ------------------------------------------------------------------------------------------------------------

describe('4: everything the corner took or crafted goes back (RC48 LOW: 86 planks and a crafting table stayed carried)', () => {
  it('leftoversOf: of every name taken or crafted, what is carried over the count at the start; enchanted books never', () => {
    const base = new Map([
      ['oak_planks', 0],
      ['crafting_table', 1],
    ]);
    const now: Record<string, number> = { oak_planks: 86, crafting_table: 2, book: 46, obsidian: 4, diamond: 2, enchanted_book: 3, cobblestone: 64 };
    const touched = ['obsidian', 'diamond', 'book', 'oak_planks', 'crafting_table', 'enchanting_table', 'bookshelf', 'enchanted_book'];
    expect(table.leftoversOf?.(touched, base, (n) => now[n] ?? 0)).toEqual([
      { name: 'obsidian', n: 4 },
      { name: 'diamond', n: 2 },
      { name: 'book', n: 46 },
      { name: 'oak_planks', n: 86 },
      { name: 'crafting_table', n: 1 },
    ]);
  });
});

// ---- 5 ------------------------------------------------------------------------------------------------------------

describe('5: long end lines get a short form in chat (RC48 LOW: 151 and 130 bytes)', () => {
  it('chatShort: whole when it fits; the job\'s short words; the line up to its first `; `; else cut after a word', () => {
    const anvil = 'get silk_touch_pickaxe: made one: a diamond pickaxe with Silk Touch for 4 levels at the anvil at 320 64 -57 (slot 14); it picks my ender chest up again';
    expect(style.wireSize(anvil)).toBe(151);
    expect(style.chatShort?.(anvil, 'get silk_touch_pickaxe: made one at the anvil (4 levels, slot 14)')).toBe('get silk_touch_pickaxe: made one at the anvil (4 levels, slot 14)');
    const obtain = 'get diamond_pickaxe: done in 7 s, 1 step; took 1 diamond_block and 4 stick from the chests at home; steps: craft diamond_pickaxe 2';
    expect(style.wireSize(obtain)).toBe(130);
    expect(style.chatShort?.(obtain)).toBe('get diamond_pickaxe: done in 7 s, 1 step');
    expect(style.chatShort?.('get x: done')).toBe('get x: done');
    // the head before the first ` (` when no `; ` head fits (Track RF54: a failure keeps its why, the innermost one here)
    expect(style.chatShort?.('get silk_touch_pickaxe: making the enchanting table and its bookshelves failed (crafting 1 enchanting_table made 0 (no table))')).toBe('get silk_touch_pickaxe: making the enchanting table and its... (no table)');
    expect(style.chatShort?.('get stone_sword: done in 0 s, 4 steps (gather 3, craft wooden_pickaxe 1, mine stone 2, craft stone_sword 1)')).toBe('get stone_sword: done in 0 s, 4 steps');
    // neither: cut after a whole word
    const cut = style.chatShort?.('get oak_planks: stopped after 120 s, 1 step: !gather 4: 1 of 4 logs in 120 s: 3 flights took 90 s (skeleton); the step was mostly flight') ?? '';
    expect(style.wireSize(cut)).toBeLessThanOrEqual(style.CHAT_END_BYTES ?? 80);
    expect(cut).toBe('get oak_planks: stopped after 120 s, 1 step: !gather 4: 1 of 4 logs in 120 s...');
    expect(style.endLines?.(obtain)).toEqual({ full: obtain, chat: 'get diamond_pickaxe: done in 7 s, 1 step' });
    expect(style.endLines?.('get x: done')).toEqual({ chat: 'get x: done' });
  });

  it('the anvil\'s made-one line carries a short form of 80 bytes or less', async () => {
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    slots[3] = stack('enchanted_book', 1, { enchants: [SILK] });
    const recs = [rec(327, { diamond_pickaxe: 1 }, { silk: {} })];
    const r = await silk.makeSilkPickaxe(
      {
        inventory: { slots },
        records: () => recs,
        level: () => 30,
        take: () => {
          slots[14] = stack('diamond_pickaxe', 1, { damage: 0 });
          return Promise.resolve({ slot: 14 });
        },
        anvil: () => ({ x: 320, y: 64, z: -57 }),
        walkTo: () => Promise.resolve({ ok: true }) as never,
        inReach: () => true,
        use: (_at, u, predict) => {
          const now = predict(slots[u.input]!);
          slots[u.input] = now;
          return Promise.resolve({ ok: true, slot: u.input, item: now, levelsBefore: 30, levelsAfter: 26 });
        },
      },
      () => false,
    );
    expect(r).toMatchObject({ ok: true, slot: 14 });
    expect(r.line).toBe('get silk_touch_pickaxe: made one: a diamond pickaxe with Silk Touch for 4 levels at the anvil at 320 64 -57 (slot 14); it picks my ender chest up again');
    expect(r.short).toBe('get silk_touch_pickaxe: made one at the anvil (4 levels, slot 14)');
    expect(style.wireSize(r.short ?? r.line)).toBeLessThanOrEqual(80);
  });
});
