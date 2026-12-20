// Track ST1 (docs/home.md "The Silk Touch pickaxe", docs/dev/enchanting-brewing.md "The enchanting corner"): the
// enchanting table's Silk Touch job (tasks/process/silk-table.ts) wired to the bot, for chat/commands-vault.ts
// (`!get silk_touch_pickaxe` and the vault chore with silkByTable on).
//
//   the table    the `enchanting` waypoint's table (the bot sets the waypoint when it sets its own table down; an owner's
//                waypoint of that name is never moved), the bot's own remembered one, else the strongest standing within
//                TABLE_NEAR of home (the owner's: used, nothing built)
//   materials    the chests at home as `!smelt` reads them (Track RF37 homeStock): loose stacks, never a machine's chest,
//                a shulker box or a kind a build keeps; the craft chain over what is carried and what they hold
//   put back     what the job took out of the chests at home and did not use goes back into a chest holding that item
//                (Track RF33's `put`); the enchanted books made go into the chest holding the most enchanted books
import { isShulkerBox } from '../skills/container/chest.ts';
import { carried, lackAt, planChain } from '../skills/craft/chain.ts';
import { cornerSpot, type CornerPlan } from '../skills/enchant/corner.ts';
import { TABLE_REACH } from '../skills/enchant/enchanter.ts';
import { BOOKSHELF, ENCHANTING_TABLE, LAPIS, tablePower } from '../skills/enchant/table.ts';
import { anvilDistance } from '../skills/items/anvil-use.ts';
import { placedOf } from '../skills/items/placed.ts';
import { nearBlockBound, nearWalk } from '../skills/nav/nearway.ts';
import { supplyOf } from '../skills/supply/supply.ts';
import { buildKindsOf } from '../tasks/process/build.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import { TABLE_NEAR } from '../tasks/process/enchant.ts';
import { makeSilkPickaxe, type SilkDeps } from '../tasks/process/silk.ts';
import { buildCorner, leftoversOf, silkByTable, tablePlan, tableStock, type SilkTableReport, type TablePlan, type TablePlanInput, type TableSite } from '../tasks/process/silk-table.ts';
import type { ChestRecord } from '../world/cache/chests.ts';
import type { ItemStack, Vec3 } from '../world/types.ts';
import { craftControlOf } from './commands-craft.ts';
import { enchantControlOf } from './commands-enchant.ts';
import { homeControlOf } from './commands-home.ts';
import { waypointStoreOf } from './commands-nav.ts';

/** The waypoint of the bot's own enchanting table. */
export const ENCHANT_WAYPOINT = 'enchanting';
/**
 * The corner's materials as the chests at home hold them (the craft chain picks among them). Track RF52: bookshelves and
 * an enchanting table stored count (Realm check 48: 6 bookshelves in a chest at home were not counted).
 */
const MATERIALS = /^(book|paper|leather|rabbit_hide|sugar_cane|obsidian|diamond|diamond_block|crafting_table|bookshelf|enchanting_table)$|_planks$|_log$|_wood$|_stem$|_hyphae$/;
/** Track RF52: the items the corner is planned at (its lack is said as these: `2 diamonds and 42 books`; chain.ts lackAt). */
const CORNER_LEVEL = (item: string): boolean => /^(book|obsidian|diamond|planks)$|_planks$/.test(item);
const PLAIN_PICK = 'diamond_pickaxe';
/** Track RF52: lapis lazuli in blocks (9 each; crafted down when the rolls need them). */
const LAPIS_BLOCK = 'lapis_block';

const bare = (n: string): string => n.replace(/^minecraft:/, '');
const same = (a: Vec3, b: Vec3): boolean => a.x === b.x && a.y === b.y && a.z === b.z;
const floorV = (p: Vec3): Vec3 => ({ x: Math.floor(p.x), y: Math.floor(p.y + 1e-6), z: Math.floor(p.z) });
const plainOf = (st: ItemStack | null | undefined, name: string): boolean => !!st && st.count > 0 && bare(st.name) === name && !(st.enchants?.length) && !st.customName;

export interface SilkTableWiring {
  machine(r: ChestRecord): boolean;
  /** The chests the vault may take from (read, reachable, no shulker box block, no machine's). */
  records(): ChestRecord[];
  buildKeeps(name: string): boolean;
  homeNear(): boolean;
  silkDeps: SilkDeps;
}

export interface SilkTable {
  /** The plan now (its line said before anything moves) and the table it uses. */
  plan(): { plan: TablePlan; site: TableSite; input: TablePlanInput };
  run(plan: Extract<TablePlan, { ok: true }>, site: Exclude<TableSite, { kind: 'none' }>, cancelled: () => boolean): Promise<SilkTableReport>;
}

/**
 * The chests at home to put `slots` stacks of `name` into, in order: those with room for all of them first, then those
 * with some room; among each, one holding the item before one that does not, then the nearest (room for all) or the
 * most room (some): what one does not take goes on to the next (an enchanted book does not stack, so 17 books want 17
 * free slots).
 */
export function chestOrder(records: readonly ChestRecord[], name: string, slots: number, from: Vec3): ChestRecord[] {
  const dist = (r: ChestRecord): number => Math.hypot(r.x - from.x, r.y - from.y, r.z - from.z);
  const room = (r: ChestRecord): number => r.free + Number((r.room[name] ?? 0) > 0);
  const all = (r: ChestRecord): number => Number(room(r) >= slots);
  const has = (r: ChestRecord): number => Number((r.contents[name] ?? 0) > 0);
  return records.filter((r) => room(r) > 0).sort((a, b) => all(b) - all(a) || has(b) - has(a) || (all(a) ? dist(a) - dist(b) : room(b) - room(a)));
}

export function silkTable(d: CommandDeps, w: SilkTableWiring): SilkTable {
  const { world, mobility } = d;
  const task = d.task;
  const log = d.log;
  const inv = world!.inventory;
  const skills = mobility!.skills;
  const blockAt = (p: Vec3): ReturnType<NonNullable<typeof world>['blockAt']> => world!.blockAt(p);
  const pos = (): Vec3 => mobility!.loop.state.pos;
  const home = (): Vec3 | undefined => task.home?.get();
  const placed = placedOf(task);
  const isOwn = (p: Vec3): boolean => placed.all().some((b) => same(b.p, p));
  const cc = (): ReturnType<typeof craftControlOf> => craftControlOf(task);

  /** Loose in the chests at home that the job may take (by name; build kinds and machines aside). */
  const homeStock = (test: (name: string) => boolean): Map<string, number> => {
    const out = new Map<string, number>();
    if (!w.homeNear()) return out;
    for (const r of w.records()) {
      if (isShulkerBox(r.kind)) continue;
      for (const [name, n] of Object.entries(r.contents)) {
        if (n <= 0 || !test(name) || w.buildKeeps(name)) continue;
        // enchanted pieces of the name are not the job's (a book with an enchantment is an enchanted_book)
        const plain = Math.max(0, n - (r.enchanted?.[name] ?? 0));
        if (plain > 0) out.set(name, (out.get(name) ?? 0) + plain);
      }
    }
    return out;
  };
  const carriedPlain = (name: string): number => inv.slots.slice(0, 36).reduce((a, s) => a + (plainOf(s, name) ? s!.count : 0), 0);

  /** The craft chain for `targets` over what is carried and what the chests at home hold: what it lacks and what it takes from home. */
  const chainWith = (targets: { item: string; n: number }[]): { missing: { item: string; n: number }[]; lack: { item: string; n: number }[]; fromHome: Map<string, number>; left: Map<string, number>; steps: string[] } | undefined => {
    const c = cc();
    if (!c) return undefined;
    const extra = homeStock((n) => MATERIALS.test(n));
    const have = new Map<string, number>();
    for (const st of inv.slots.slice(0, 36)) if (st && st.count > 0 && MATERIALS.test(bare(st.name)) && !st.enchants?.length) have.set(bare(st.name), (have.get(bare(st.name)) ?? 0) + st.count);
    for (const t of targets) have.set(t.item, (have.get(t.item) ?? 0) + carried(inv.slots, t.item));
    const carriedOf = new Map(have);
    for (const [k, v] of extra) have.set(k, (have.get(k) ?? 0) + v);
    const virtual: ItemStack[] = [...have].map(([name, count]) => ({ name, count, networkId: 0, metadata: 0 }));
    const base = c.chainOptions();
    const plan = planChain(c.recipes, targets, virtual, base);
    const fromHome = new Map<string, number>();
    for (const [k, v] of extra) {
      const pool = Math.max(0, (have.get(k) ?? 0) - (base.reserve?.(k) ?? 0));
      const used = pool - (plan.left?.get(k) ?? pool);
      const mine = Math.max(0, (carriedOf.get(k) ?? 0) - (base.reserve?.(k) ?? 0));
      const take = Math.min(v, used - mine);
      if (take > 0) fromHome.set(k, take);
    }
    // Track RF52: what lacks, said at the corner's level (books, diamonds) rather than the chain's raw materials
    const lack = plan.missing.length ? lackAt(c.recipes, targets, virtual, base, CORNER_LEVEL) : [];
    return { missing: plan.missing, lack, fromHome, left: plan.left ?? new Map<string, number>(), steps: plan.steps.map((st) => st.item) };
  };

  /** The table to use by home: the waypoint's, the bot's own, else the strongest standing within TABLE_NEAR. */
  const standing = (): { at: Vec3; power: number; own: boolean } | undefined => {
    const h = home();
    if (!h) return undefined;
    const wp = waypointStoreOf(task)?.get(ENCHANT_WAYPOINT);
    if (wp && wp.y !== null && bare(blockAt({ x: wp.x, y: wp.y, z: wp.z })?.name ?? '') === ENCHANTING_TABLE) {
      const at = { x: wp.x, y: wp.y, z: wp.z };
      if (Math.hypot(at.x - h.x, at.z - h.z) <= TABLE_NEAR) return { at, power: tablePower(blockAt, at).power, own: wp.auto };
    }
    const own = placed.near(ENCHANTING_TABLE, h, TABLE_NEAR, blockAt)[0];
    if (own) return { at: own, power: tablePower(blockAt, own).power, own: true };
    const found = world!.find((b) => bare(b.name) === ENCHANTING_TABLE, { origin: floorV(h), radius: TABLE_NEAR, max: 8 }).map((p) => ({ x: p.x, y: p.y, z: p.z }));
    const best = found.map((at) => ({ at, power: tablePower(blockAt, at).power, d: Math.hypot(at.x - h.x, at.y - h.y, at.z - h.z) })).sort((a, b) => b.power - a.power || a.d - b.d)[0];
    return best ? { at: best.at, power: best.power, own: false } : undefined;
  };
  const spot = (why?: (w: string) => void): CornerPlan | undefined => {
    const h = home();
    return h ? cornerSpot(blockAt, h, { box: buildKindsOf(task).box, own: isOwn }, why) : undefined;
  };

  const look = (): { input: TablePlanInput; site: TableSite } => {
    const level = world!.self.level;
    const cap = Number(d.settings.get('silkRollLevels'));
    // Track RF52: lapis blocks count 9 each (crafted down when the rolls need them: takeRoll); stored bookshelves and
    // enchanting tables count (the corner makes only the rest)
    const home0 = homeStock((n) => n === 'book' || n === LAPIS || n === LAPIS_BLOCK || n === BOOKSHELF || n === ENCHANTING_TABLE);
    const stock = tableStock((n) => carriedPlain(n) + (home0.get(n) ?? 0));
    const books = stock.books;
    const lapis = stock.lapis;
    const input = (site: TableSite, missing: { item: string; n: number }[] = [], rollBooks = books, more: Pick<TablePlanInput, 'lack' | 'stored'> = {}): { input: TablePlanInput; site: TableSite } => ({ site, input: { level, cap: Number.isFinite(cap) ? cap : 30, site, books, lapis, missing, rollBooks, ...more } });
    if (!home()) return input({ kind: 'none', why: 'no home set (!home set)' });
    if (!w.homeNear()) return input({ kind: 'none', why: 'the chests at home are not in reach (!home go, then ask again)' });
    const s = standing();
    if (s) return input({ kind: 'standing', ...s });
    let last: string | undefined;
    const plan = spot((x) => (last = x));
    if (last) log.info(`silk: ${last}`);
    if (!plan) return input({ kind: 'none', why: 'no place for an enchanting table and 15 bookshelves within 48 blocks\' walk of home (flat natural ground 5 by 5 with room above, 3 blocks from your things and builds, clear of every way)' });
    const site: TableSite = { kind: 'corner', plan };
    const ch = chainWith([
      { item: ENCHANTING_TABLE, n: 1 },
      { item: BOOKSHELF, n: plan.shelves.length },
    ]);
    if (!ch) return input({ kind: 'none', why: 'I cannot craft here' });
    // the books left for the rolls: those the chain leaves, and those its paper and leather still make
    const leftBooks = (ch.left.get('book') ?? 0) + Math.min(Math.floor((ch.left.get('paper') ?? 0) / 3), (ch.left.get('leather') ?? 0) + (ch.left.get('rabbit_hide') ?? 0) / 4);
    // Track RF52: the bookshelves and the table stored lower what the corner needs (its line says the rest)
    return input(site, ch.missing, Math.floor(leftBooks), { lack: ch.lack, stored: stock.stored });
  };

  /** Fetch from home what the chain takes from there, then craft the chain; undefined, or why not. */
  const obtain = async (targets: { item: string; n: number }[], cancelled: () => boolean): Promise<string | undefined> => {
    const c = cc();
    const sp = supplyOf(task);
    if (!c || !sp) return 'I cannot craft here';
    const ch = chainWith(targets);
    if (!ch) return 'I cannot craft here';
    if (ch.missing.length) return `missing ${ch.missing.map((m) => `${m.n} ${m.item}`).join(', ')}`;
    for (const [item, n] of ch.fromHome) {
      if (cancelled()) return 'stopped';
      touch(item);
      const before = sp.loose(item);
      const r = await sp.ensure(item, before + n, { cancelled, home: true, boxes: false, pick: { skip: (r) => w.machine(r), looseOnly: true, accept: (st) => !st.enchants?.length } });
      log.info(`silk: ${n} ${item} out of the chests at home: ${sp.loose(item) - before} came${r.reason ? ` (${r.reason})` : ''}`);
    }
    if (cancelled()) return 'stopped';
    const plan = planChain(c.recipes, targets, inv.slots, c.chainOptions());
    if (plan.missing.length) return `after the chests at home still missing ${plan.missing.map((m) => `${m.n} ${m.item}`).join(', ')}`;
    // what it crafts goes back too when the job leaves it over (the crafter's own table: crafted when none stood near)
    touch('crafting_table');
    for (const s of plan.steps) touch(s.item);
    for (const s of plan.steps) {
      if (cancelled()) return 'stopped';
      const r = await c.crafter.craft(s.item, s.n, cancelled);
      if (r.crafted < s.n) return `crafting ${s.n} ${s.item} made ${r.crafted} (${String(r.reason).replace(/_/g, ' ')})`;
    }
    const short = targets.find((t) => carried(inv.slots, t.item) < t.n);
    return short ? `${carried(inv.slots, short.item)} of ${short.n} ${short.item} carried after the craft` : undefined;
  };

  /**
   * The plain items carried when the job began, by name; what it carries over that of a name it took out of the chests
   * at home or crafted goes back at the end. Track RF52 (Realm check 48): after a failed corner the 86 planks and a
   * crafted crafting table stayed carried (only CORNER_LEFTOVERS' six names went back); now every name the job touched.
   */
  let base = new Map<string, number>();
  const touched = new Set<string>();
  const snapshot = (): void => {
    base = new Map();
    for (const st of inv.slots.slice(0, 36)) if (st && st.count > 0 && plainOf(st, bare(st.name))) base.set(bare(st.name), (base.get(bare(st.name)) ?? 0) + st.count);
  };
  const touch = (name: string): void => {
    touched.add(bare(name));
  };

  const walkTo = async (at: Vec3): Promise<ReturnType<typeof nearWalk>> => {
    const bound = nearBlockBound(pos(), at);
    return nearWalk(await skills.goto({ type: 'getToBlock', p: at, reach: TABLE_REACH - 0.5 }, { allowBreak: false, timeoutTicks: 1200, ...bound }), bound.maxWay);
  };
  /** The chests at home to put `name` in: those holding it with room first, then those with free slots, nearest first. */
  const chestsFor = (name: string, slots: number): ChestRecord[] => chestOrder(w.records(), name, slots, pos());
  const putInto = async (name: string, pick: () => { slot: number; count: number; name: string }[], cancelled: () => boolean): Promise<string | undefined> => {
    const hc = homeControlOf(task);
    if (!hc) return 'no chests at home';
    let why = 'no chest at home with room';
    for (const r of chestsFor(name, Math.max(1, pick().length)).slice(0, 3)) {
      if (cancelled()) return 'stopped';
      if (pick().length === 0) return undefined;
      const p = await hc.logistics.put(cancelled, { x: r.x, y: r.y, z: r.z }, pick);
      if (p.ok) return undefined;
      why = p.reason ?? 'it took no more';
    }
    return pick().length === 0 ? undefined : why;
  };

  const putBack = async (names: readonly string[], c: () => boolean): Promise<void> => {
    for (const name of names) {
      if (c()) return;
      if (name === 'enchanted_book') {
        // a Silk Touch book the anvil did not take: home, where the anvil's job finds it
        const pick = (): { slot: number; count: number; name: string }[] => inv.slots.slice(0, 36).flatMap((s, i) => (s && bare(s.name) === 'enchanted_book' && s.enchants?.some((e) => e.id === 16) ? [{ slot: i, count: s.count, name: s.name }] : []));
        if (pick().length) await putInto(name, pick, c);
        continue;
      }
      const was = base.get(name) ?? 0;
      let over = carriedPlain(name) - was;
      if (over <= 0) continue;
      const pick = (): { slot: number; count: number; name: string }[] => {
        const out: { slot: number; count: number; name: string }[] = [];
        let left = Math.max(0, carriedPlain(name) - was);
        for (let i = 35; i >= 0 && left > 0; i--) {
          const s = inv.slots[i];
          if (!plainOf(s, name)) continue;
          const n = Math.min(left, s!.count);
          out.push({ slot: i, count: n, name: s!.name });
          left -= n;
        }
        return out;
      };
      const why = await putInto(name, pick, c);
      over = carriedPlain(name) - was;
      log.info(`silk: put back ${name}: ${why ?? 'done'}${over > 0 ? ` (${over} still carried)` : ''}`);
    }
  };

  const run = async (plan: Extract<TablePlan, { ok: true }>, site: Exclude<TableSite, { kind: 'none' }>, cancelled: () => boolean): Promise<SilkTableReport> => {
    snapshot();
    touched.clear();
    const r = await silkByTable(
      {
        slots: () => inv.slots,
        level: () => world!.self.level,
        cap: () => Number(d.settings.get('silkRollLevels')) || 0,
        makeItems: async (shelves, c) => {
          return obtain(
            [
              { item: ENCHANTING_TABLE, n: 1 },
              { item: BOOKSHELF, n: shelves },
            ],
            c,
          );
        },
        spotAgain: () => spot(),
        build: (p, c) =>
          buildCorner(
            {
              blockAt,
              goto: async (cell) => skills.goto({ type: 'block', p: cell }, { timeoutTicks: 1200 }),
              dig: (p2) => skills.dig(p2),
              place: (p2, o) => skills.place(p2, o),
              record: (name, p2) => placed.record(name, p2),
              log,
            },
            p,
            c,
          ),
        remember: (at, own) => {
          if (!own) return;
          placed.record(ENCHANTING_TABLE, at);
          const store = waypointStoreOf(task);
          const was = store?.get(ENCHANT_WAYPOINT);
          // an owner's waypoint of that name stays; the bot's own moves with its table
          if (store && (!was || was.auto)) store.set(ENCHANT_WAYPOINT, at, { auto: true, note: 'my enchanting table' });
        },
        power: (at) => tablePower(blockAt, at).power,
        takeRoll: async (books, lapis, c) => {
          for (const n of ['book', LAPIS, LAPIS_BLOCK, PLAIN_PICK]) touch(n);
          const sp = supplyOf(task);
          if (!sp) return { pick: -1, why: 'no supply layer' };
          const whys: string[] = [];
          const want = (name: string, n: number): Promise<unknown> => sp.ensure(name, n, { cancelled: c, home: true, boxes: false, pick: { skip: (r) => w.machine(r), looseOnly: true, accept: (st) => !st.enchants?.length } });
          if (carriedPlain('book') < books) await want('book', books);
          // books short: made from paper and leather at home
          if (!c() && carriedPlain('book') < books) {
            const why = await obtain([{ item: 'book', n: books }], c);
            if (why) whys.push(`books: ${why}`);
          }
          if (!c() && carriedPlain(LAPIS) < lapis) await want(LAPIS, lapis);
          // Track RF52: lapis blocks crafted down for the rest (9 a block)
          if (!c() && carriedPlain(LAPIS) < lapis) {
            const blocks = Math.ceil((lapis - carriedPlain(LAPIS)) / 9);
            if (carriedPlain(LAPIS_BLOCK) < blocks) await want(LAPIS_BLOCK, blocks);
            const cr = cc();
            const k = Math.min(blocks, carriedPlain(LAPIS_BLOCK));
            if (cr && k > 0 && !c()) {
              const r = await cr.crafter.craft(LAPIS, 9 * k, c);
              log.info(`silk: lapis from ${k} lapis block${k === 1 ? '' : 's'}: ${r.crafted} made${r.crafted < 9 * k ? ` (${String(r.reason).replace(/_/g, ' ')})` : ''}`);
            }
          }
          // a plain diamond pickaxe to read offers with: never the one carried (it may be the one the bot digs with)
          let pick = -1;
          if (!c() && !w.buildKeeps(PLAIN_PICK)) {
            const t = await w.silkDeps.take(PLAIN_PICK, { accept: (st) => plainOf(st, PLAIN_PICK) }, c);
            if (t.slot !== undefined && plainOf(inv.slots[t.slot], PLAIN_PICK)) pick = t.slot;
            else whys.push(`no plain diamond pickaxe at home (${t.why ?? 'none came'}): only books are rolled`);
          }
          return { pick, ...(whys.length ? { why: whys.join('; ') } : {}) };
        },
        walkTo: (at) => walkTo(at),
        inReach: (at) => anvilDistance(pos(), at) <= TABLE_REACH,
        enchant: (at, slot, ask) => {
          const e = enchantControlOf(task);
          if (!e) return Promise.resolve({ ok: false, offers: [], slot, reason: 'no_table' as const });
          return e.serial(() => e.enchanter.enchant(at, slot, ask));
        },
        stow: async (made, back, c) => {
          const pick = (): { slot: number; count: number; name: string }[] => inv.slots.slice(0, 36).flatMap((s, i) => (s && made(i) ? [{ slot: i, count: s.count, name: s.name }] : []));
          if (pick().length === 0) return undefined;
          const why = await putInto('enchanted_book', pick, c);
          if (back && !c()) {
            const wk = await walkTo(back);
            if (!wk.ok) return `the walk back to the enchanting table: ${wk.why}`;
          }
          return why;
        },
        putBack,
        anvil: (pick, c) => makeSilkPickaxe(w.silkDeps, c, pick >= 0 ? { pick } : {}),
        log,
      },
      plan,
      site,
      cancelled,
    );
    // the job's leftovers go back too: everything it took out of the chests at home or crafted and still carries over
    // what it carried at the start (the rest of a diamond block, paper, planks, the crafter's table, lapis from a block)
    if (!cancelled()) await putBack(leftoversOf(touched, base, carriedPlain).map((l) => l.name), cancelled);
    return r;
  };

  return {
    plan: () => {
      const l = look();
      return { plan: tablePlan(l.input), site: l.site, input: l.input };
    },
    run,
  };
}
