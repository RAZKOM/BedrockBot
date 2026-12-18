// docs/trading.md "A Mending book for your gear", decision 0162 "Addendum: the Mending kit": `!mending` as a user
// process. One item: the target (carried first; out of a carried box or the chests at home when that is where it is),
// the book (one the bot has with Mending alone, else one bought from the cheapest librarian in the trade book, else one
// with more on it only when the owner said `extra`), every check before anything is bought or moved (the item, the
// anvil's cost under 40 levels, the levels, the emeralds and a plain book for the price, an anvil within reach of a
// walk), then the walk, a worn piece taken off, the anvil (skills/items/anvil-use.ts), the piece worn again, and the end
// line: the levels, the emeralds, the anvil's wear. `all`: every piece at hand without Mending, one after the other,
// until a book, the emeralds or the levels run out. Pure rules: skills/items/mending.ts.
import type { Logger } from '../../log.ts';
import type { AnvilOutcome, AnvilUse } from '../../skills/items/anvil-use.ts';
import { pieceOf, type AnvilOp } from '../../skills/items/anvil.ts';
import {
  allTargets,
  anvilWear,
  bookOffers,
  booksOf,
  chooseBook,
  chooseTarget,
  costCheck,
  doneLine,
  ELYTRA_NAME,
  elytraRenewLine,
  EMERALD,
  ENCHANTED_BOOK,
  gearOf,
  itemRefusal,
  missingLine,
  offeredBook,
  others,
  PLAIN_BOOK,
  saleHints,
  withMoreLine,
  word,
  type BookAt,
  type BookOffer,
  type Gear,
  type Have,
  type HomeChest,
  type MendingInventory,
} from '../../skills/items/mending.ts';
import { ENCH_MENDING, hasMending } from '../../skills/survival/tools.ts';
import type { KnownTrader } from '../../skills/trade/offers.ts';
import type { ItemStack, Vec3 } from '../../world/types.ts';
import type { NearWalk } from '../../skills/nav/nearway.ts';
import { BaseProcess, PRIORITY, type ProcessStatus, type StopReason } from './manager.ts';
import { done, failed, partial, type JobResult } from './result.ts';
import type { Progress } from './watchdog.ts';
import { plural } from '../../chat/style.ts';

/** Anvils this near the bot are used (walked to; never placed). */
export const ANVIL_NEAR = 48;

export type MendingTarget = { kind: 'item'; name: string } | { kind: 'slot'; slot: number } | { kind: 'all' };

export interface MendingRequest {
  target: MendingTarget;
  /** A book with more on it than Mending may be spent (its other enchantments go on too). */
  extra?: boolean;
}

export interface MendingDeps {
  inventory: MendingInventory & { readonly slots: readonly (ItemStack | null)[] };
  limits(): { toolWearLimit: number; mendAt: number };
  /** The carried boxes the bot may take from (not the fireworks box, not one a build uses). */
  boxes(): number[];
  /** The chest records at home. */
  home(): HomeChest[];
  /** The villagers in the trade book (with when each was read). */
  traders(): (KnownTrader & { readAt?: number })[];
  /** Villagers in view the bot has not read lately (a look round may find a librarian). */
  unread(): boolean;
  /** Read the villagers near the bot (the trade code's `!trades near`). */
  readNear(cancelled: () => boolean): Promise<void>;
  /** Buy one Mending book (the trade code's `!trade mending`): emeralds paid, the end line, the villager. */
  buy(cancelled: () => boolean): Promise<{ got: number; emeralds: number; line: string }>;
  /** What the bot has of an item: carried, in its boxes, in the chests at home (in reach). */
  have(item: string): Have;
  level(): number | undefined;
  position(): Vec3;
  /** One item out of a carried box (the box's slot, the slot inside). */
  takeFromBox(slot: number, name: string, inBox: number, cancelled: () => boolean): Promise<{ got: number; why: string }>;
  /** One item of `name` out of the chests at home that `accept` takes (the best by `rank`). */
  fromHome(name: string, accept: (st: ItemStack) => boolean, rank: (st: ItemStack) => number, cancelled: () => boolean): Promise<{ got: number; why?: string | undefined }>;
  /** Anvils within `radius` of `origin`, nearest first. */
  anvils(origin: Vec3, radius: number): Vec3[];
  blockName(p: Vec3): string | undefined;
  /** A walk to the anvil (bounded when it is near: nav/nearway.ts nearBlockBound): arrived, or why not. */
  walkTo(p: Vec3, cancelled: () => boolean): Promise<NearWalk>;
  inReach(p: Vec3): boolean;
  anvil: { use(at: Vec3, u: AnvilUse, predict: (t: ItemStack) => ItemStack): Promise<AnvilOutcome>; takeOff(to: number, armourSlot?: number): Promise<boolean> };
  /** The piece in inventory slot `from` worn in armour slot `slot` again. */
  wear(slot: number, from: number, item: string): Promise<boolean>;
  /** What `!repair` would do for the elytra now (its membranes, a combine), for the elytra that has Mending already. */
  elytraRenewal?(): { membranes?: { units: number; cost: number }; combine?: { cost: number } };
  cancel(): void;
  log?: Logger;
  now?: () => number;
}

export interface MendingReport {
  ok: boolean;
  line: string;
  result: JobResult;
  /** Items that got Mending, emeralds and levels spent. */
  done: string[];
  emeralds: number;
  levels: number;
}

/** One item's end. */
type One = { ok: true; line: string; emeralds: number; levels: number; name: string } | { ok: false; why: string; stop: boolean; name?: string | undefined; already?: boolean };

const fmt = (p: Vec3): string => `${p.x} ${p.y} ${p.z}`;

function freeSlot(slots: readonly (ItemStack | null)[]): number | undefined {
  for (let i = 9; i < 36; i++) if (!slots[i]) return i;
  for (let i = 0; i < 9; i++) if (!slots[i]) return i;
  return undefined;
}

const sameEnch = (a: readonly { id: number; lvl: number }[], b: readonly { id: number; lvl: number }[]): boolean => a.length === b.length && a.every((e) => b.some((f) => f.id === e.id && f.lvl === e.lvl));

export class MendingJob {
  readonly req: MendingRequest;
  phase = 'starting';

  constructor(req: MendingRequest) {
    this.req = req;
  }

  line(): string {
    const t = this.req.target;
    return `mending ${t.kind === 'item' ? word(t.name) : t.kind === 'slot' ? `slot ${t.slot}` : 'all'}: ${this.phase}`;
  }

  private gear(d: MendingDeps): Gear[] {
    const l = d.limits();
    return gearOf(d.inventory, { ...l, boxes: d.boxes(), home: d.home() });
  }

  /** The command the reply tells the owner to type again (`!mending iron_pickaxe`). */
  private again(): string {
    const t = this.req.target;
    return `!mending ${t.kind === 'item' ? t.name : t.kind === 'slot' ? `slot ${t.slot}` : 'all'}`;
  }

  async run(d: MendingDeps, cancelled: () => boolean): Promise<MendingReport> {
    const t = this.req.target;
    if (t.kind !== 'all') {
      const r = await this.one(d, cancelled, t);
      if (r.ok) return { ok: true, line: r.line, result: done(`${word(r.name)} has Mending`), done: [r.name], emeralds: r.emeralds, levels: r.levels };
      // Track RF34: the item asked for has Mending already: an answer, not a failed job (RC34: `!mending slot 4` on a
      // Mending pickaxe left the away note `job mending failed`)
      if (r.already) return { ok: true, line: `mending: ${r.why}`, result: done('has Mending already'), done: [], emeralds: 0, levels: 0 };
      return { ok: false, line: `mending: ${r.why}`, result: failed(r.why), done: [], emeralds: 0, levels: 0 };
    }
    // all: the gear at hand without Mending, one after the other
    const list = allTargets(this.gear(d));
    if (list.length === 0) return { ok: true, line: 'mending: everything I carry and wear that wears out has Mending already (or cannot take it)', result: done('nothing to do'), done: [], emeralds: 0, levels: 0 };
    const got: string[] = [];
    let em = 0;
    let lv = 0;
    const skipped: string[] = [];
    let stopWhy: string | undefined;
    for (const g of list) {
      if (cancelled()) break;
      const r = await this.one(d, cancelled, { kind: 'gear', gear: g });
      if (r.ok) {
        got.push(r.name);
        em += r.emeralds;
        lv += r.levels;
        d.log?.info(r.line);
        continue;
      }
      if (r.stop) {
        stopWhy = r.why;
        break;
      }
      skipped.push(`the ${word(g.name)}: ${r.why}`);
    }
    if (cancelled()) return { ok: false, line: `mending: stopped${got.length ? ` (Mending on ${got.map(word).join(', ')})` : ''}`, result: failed('stopped'), done: got, emeralds: em, levels: lv };
    const head = got.length ? `mending: Mending on ${got.length} of ${list.length}: ${got.map(word).join(', ')} (${lv} level${lv === 1 ? '' : 's'}, ${em} emerald${em === 1 ? '' : 's'})` : `mending: Mending on none of ${list.length}`;
    const tail = [...(stopWhy ? [`then ${stopWhy}`] : []), ...skipped].join('; ');
    const line = tail ? `${head}; ${tail}` : head;
    const result: JobResult = got.length === list.length ? done(`${plural(got.length, 'item')} have Mending`) : got.length > 0 ? partial(tail, { got: got.length, wanted: list.length }) : failed(tail || 'none had Mending put on');
    return { ok: got.length > 0, line, result, done: got, emeralds: em, levels: lv };
  }

  /** One item, from the request or from `all`'s list. */
  private async one(d: MendingDeps, cancelled: () => boolean, spec: MendingTarget | { kind: 'gear'; gear: Gear }): Promise<One> {
    const fail = (why: string, stop = true): One => ({ ok: false, why, stop });
    const has = (g: Pick<Gear, 'enchants' | 'mending'>): boolean => g.mending || g.enchants.some((e) => e.id === ENCH_MENDING);
    const inv = d.inventory;
    // ---- the target ----------------------------------------------------------------------------------------------
    this.phase = 'choosing the item';
    let target: Gear | undefined;
    const gear = this.gear(d);
    if (spec.kind === 'gear') {
      // (the slots may have changed since the list was made: the same piece again, or skipped)
      const g = spec.gear;
      target = gear.find((x) => x.name === g.name && x.where === g.where && x.slot === g.slot && !itemRefusal(x));
      if (!target) return fail(`the ${word(g.name)} moved meanwhile`, false);
    } else if (spec.kind === 'slot') {
      const it = inv.slots[spec.slot];
      if (!it || it.count <= 0) return fail(`nothing in slot ${spec.slot} (!inv lists my slots)`);
      target = gear.find((g) => (g.where === 'held' || g.where === 'carried') && g.slot === spec.slot);
      if (!target) return fail(itemRefusal({ name: it.name, enchants: [], mending: false }) ?? `the ${word(it.name)} in slot ${spec.slot} cannot take Mending`);
      const no = itemRefusal(target);
      if (no) return { ...fail(this.elytraCase(d, target, no)), ...(has(target) ? { already: true } : {}) };
    } else if (spec.kind === 'item') {
      const c = chooseTarget(gear, spec.name);
      if (c.refusal) {
        const first = gear.find((g) => g.name === spec.name.replace(/^minecraft:/, '') && g.where !== 'home');
        const mine = gear.filter((g) => g.name === spec.name.replace(/^minecraft:/, ''));
        return { ...fail(first ? this.elytraCase(d, first, c.refusal) : c.refusal), ...(mine.length > 0 && mine.every(has) ? { already: true } : {}) };
      }
      if (!c.gear) return fail(`no ${word(spec.name)} carried, worn, in my boxes or in the chests at home I know: give me one (drop it to me), then ${this.again()}`);
      target = c.gear;
    }
    if (!target) return fail('which item? !mending <item>, !mending slot <0..35> or !mending all');
    const name = target.name;
    const w = word(name);
    // ---- the book --------------------------------------------------------------------------------------------------
    this.phase = 'choosing a Mending book';
    const boxes = d.boxes();
    let books = booksOf(inv, boxes, d.home());
    let pick = chooseBook(books, this.req.extra === true);
    let offer: BookOffer | undefined;
    if (!pick.book) {
      let offers = bookOffers(d.traders(), d.position());
      if (offers.length === 0 && d.unread()) {
        this.phase = 'reading the villagers near me';
        await d.readNear(cancelled);
        if (cancelled()) return fail('stopped');
        offers = bookOffers(d.traders(), d.position());
      }
      offer = offers[0];
      if (!offer) {
        if (pick.withMore) return fail(withMoreLine(name, pick.withMore, this.again()));
        return fail(`no Mending book carried, in my boxes or in the chests at home I know, and no librarian I know sells one: !trades near reads the villagers near me, or bring a Mending book`);
      }
    }
    const planned: Pick<BookAt, 'enchants' | 'repairCost'> = pick.book ?? offeredBook(offer!.offer);
    // ---- every check before anything moves -----------------------------------------------------------------------
    const cost = costCheck(target, planned, d.level());
    if (!cost.ok) return fail(`not the ${w}: ${cost.why}`, cost.kind !== 'expensive');
    if (offer) {
      const have = { emerald: d.have(EMERALD), book: d.have(PLAIN_BOOK) };
      const miss = missingLine(offer.offer, have, saleHints(d.traders(), (item) => {
        const h = d.have(item);
        return h.loose + h.boxes + h.home;
      }));
      if (miss) return fail(miss);
    }
    const anvil = d.anvils(d.position(), ANVIL_NEAR)[0];
    if (!anvil) return fail(`no anvil within ${ANVIL_NEAR} blocks that I can see (I never place one): bring me near one, then ${this.again()}`);
    // ---- the target into the inventory ---------------------------------------------------------------------------
    let at: { slot: number; worn?: number } | undefined;
    if (target.where === 'worn') at = { slot: -1, worn: target.slot! };
    else if (target.where === 'held' || target.where === 'carried') at = { slot: target.slot! };
    else if (target.where === 'offhand') return fail(`the ${w} is in my offhand: !offhand takes it back, then ${this.again()}`);
    else {
      const before = this.plainSlots(d, name);
      if (target.where === 'box') {
        this.phase = `the ${w} out of my box`;
        const r = await d.takeFromBox(target.slot!, name, target.inBox!, cancelled);
        if (cancelled()) return fail('stopped');
        if (r.got <= 0) return fail(`could not take the ${w} out of my box (${r.why})`);
      } else {
        this.phase = `a ${w} out of the chests at home`;
        const r = await d.fromHome(name, (st) => !hasMending(st) && !itemRefusal({ name: st.name, enchants: st.enchants ?? [], mending: false }), (st) => -(st.repairCost ?? 0), cancelled);
        if (cancelled()) return fail('stopped');
        if (r.got <= 0) return fail(`could not get a ${w} without Mending out of the chests at home${r.why ? ` (${r.why})` : ''}`);
      }
      const now = this.plainSlots(d, name).find((s) => !before.includes(s));
      if (now === undefined) return fail(`the ${w} I took out is not in my inventory`);
      at = { slot: now };
    }
    // ---- the book into the inventory -----------------------------------------------------------------------------
    let emeraldsPaid = 0;
    let bookFrom = 'my inventory';
    if (offer) {
      this.phase = `buying a Mending book from a ${offer.trader.profession}`;
      const before = this.bookSlots(d);
      const r = await d.buy(cancelled);
      if (cancelled()) return fail('stopped');
      emeraldsPaid = r.emeralds;
      bookFrom = `a ${offer.trader.profession}`;
      d.log?.info(`mending: the buy: ${r.line}`);
      if (r.got <= 0) return fail(`could not buy a Mending book: ${r.line.replace(/^trade: /, '')}`);
      if (this.bookSlots(d).length <= before.length) return fail('the book I bought is not a Mending book in my inventory: !inv shows what I have');
      books = booksOf(inv, [], []);
      pick = chooseBook(books, this.req.extra === true);
    } else if (pick.book && pick.book.where !== 'carried') {
      const b = pick.book;
      if (b.where === 'box') {
        this.phase = 'the Mending book out of my box';
        bookFrom = 'my box';
        const r = await d.takeFromBox(b.slot!, ENCHANTED_BOOK, b.inBox!, cancelled);
        if (cancelled()) return fail('stopped');
        if (r.got <= 0) return fail(`could not take the Mending book out of my box (${r.why})`);
      } else {
        this.phase = 'a Mending book out of the chests at home';
        bookFrom = 'the chests at home';
        const r = await d.fromHome(ENCHANTED_BOOK, (st) => hasMending(st) && (this.req.extra === true || (st.enchants ?? []).length === 1), (st) => -(st.enchants ?? []).length, cancelled);
        if (cancelled()) return fail('stopped');
        if (r.got <= 0) return fail(`could not get the Mending book out of the chests at home${r.why ? ` (${r.why})` : ''}`);
      }
      books = booksOf(inv, [], []);
      pick = chooseBook(books, this.req.extra === true);
      if (!pick.book && pick.withMore) return fail(withMoreLine(name, pick.withMore, this.again()));
    }
    const book = pick.book;
    if (book?.where !== 'carried' || book.slot === undefined) return fail(`no Mending book in my inventory to use${emeraldsPaid ? ` (${emeraldsPaid} emeralds were spent on one: !inv shows what I have)` : ''}`);
    // ---- the walk ------------------------------------------------------------------------------------------------
    if (!d.inReach(anvil)) {
      this.phase = `walking to the anvil at ${fmt(anvil)}`;
      const w = await d.walkTo(anvil, cancelled);
      if (cancelled()) return fail('stopped');
      if (!w.ok || !d.inReach(anvil)) return fail(`could not get to the anvil at ${fmt(anvil)}: ${w.ok ? 'the walk ended out of its reach' : w.why}${emeraldsPaid ? ' (the book I bought is carried)' : ''}`);
    }
    // ---- a worn piece comes off ----------------------------------------------------------------------------------
    let slot = at.slot;
    if (at.worn !== undefined) {
      this.phase = `taking the ${w} off`;
      const free = freeSlot(inv.slots);
      if (free === undefined) return fail(`no free inventory slot to take the ${w} off into: !unload makes room`);
      if (!(await d.anvil.takeOff(free, at.worn))) return fail(`could not take the ${w} off`);
      slot = free;
    }
    // ---- the last checks on what the slots hold now: never the wrong item, never another book --------------------
    const it = inv.slots[slot];
    const bk = inv.slots[book.slot];
    const putBack = async (): Promise<boolean> => (at.worn !== undefined ? d.wear(at.worn, slot, name) : true);
    const named = (s: ItemStack | null | undefined): string | undefined => s?.name.replace(/^minecraft:/, '');
    if (!it || named(it) !== name || hasMending(it)) {
      await putBack();
      return fail(`the ${w} moved before the anvil: nothing was done; ${this.again()} tries again`);
    }
    if (!bk || named(bk) !== ENCHANTED_BOOK || !hasMending(bk) || !sameEnch(bk.enchants ?? [], book.enchants)) {
      await putBack();
      return fail(`the Mending book moved before the anvil: nothing was done; ${this.again()} tries again`);
    }
    const now = pieceOf(it, inv.rawItem?.(0, slot));
    const check = costCheck({ name, enchants: [...(now?.enchants ?? [])], repairCost: now?.repairCost ?? 0, left: now?.left, max: now?.max }, book, d.level());
    if (!check.ok) {
      await putBack();
      return fail(`not the ${w}: ${check.why}${emeraldsPaid ? ' (the book I bought is carried)' : ''}`);
    }
    const op: AnvilOp = check.op;
    // ---- the anvil -----------------------------------------------------------------------------------------------
    this.phase = `at the anvil at ${fmt(anvil)}`;
    const blockBefore = d.blockName(anvil);
    const customName = it.customName;
    const r = await d.anvil.use(anvil, { input: slot, material: { slot: book.slot, count: 1 }, ...(customName !== undefined ? { name: customName } : {}) }, (x) => ({ ...x, repairCost: op.result.repairCost, enchants: op.result.enchants.map((e) => ({ ...e })) }));
    const after = inv.slots[slot];
    const worn = await putBack();
    if (!r.ok || !after || !hasMending(after)) {
      const why =
        r.reason === 'refused'
          ? `the anvil refused it (status ${String(r.status)}: too few levels or too expensive by the server's count; planned ${op.cost} levels at level ${r.levelsBefore ?? '?'})`
          : r.reason === 'open_failed'
            ? 'the anvil did not open'
            : r.reason === 'no_anvil'
              ? 'the anvil is gone'
              : r.ok
                ? 'the server does not show Mending on it after the anvil'
                : `the anvil did not do it (${r.reason ?? 'unknown'})`;
      return fail(`did not put Mending on the ${w}: ${why}${r.left ? `; left in the anvil: ${r.left}` : ''}${emeraldsPaid ? ' (the book I bought is carried)' : ''}`);
    }
    const paid = r.levelsBefore !== undefined && r.levelsAfter !== undefined ? r.levelsBefore - r.levelsAfter : op.cost;
    const extra = others(book);
    const line = doneLine({ name, levels: paid, levelsBefore: r.levelsBefore, levelsAfter: r.levelsAfter, emeralds: emeraldsPaid, bookFrom, ...(extra.length ? { extra } : {}), wear: anvilWear(blockBefore, d.blockName(anvil)) });
    d.log?.info(`${line}${at.worn !== undefined ? (worn ? '; worn again' : '; could not be worn again: carried') : ''}`);
    return { ok: true, line: at.worn !== undefined && !worn ? `${line}; it could not be put on again: carried` : line, emeralds: emeraldsPaid, levels: paid, name };
  }

  /** The refusal of a Mending elytra says how to renew it instead. */
  private elytraCase(d: MendingDeps, g: Gear, refusal: string): string {
    if (g.name !== ELYTRA_NAME || !g.mending) return refusal;
    const r = d.elytraRenewal?.() ?? {};
    return elytraRenewLine({ levels: d.level(), membranes: r.membranes, combine: r.combine, left: g.left, max: g.max });
  }

  /** Inventory slots holding a plain `name` (no Mending): to find the one a fetch brought. */
  private plainSlots(d: MendingDeps, name: string): number[] {
    const out: number[] = [];
    d.inventory.slots.slice(0, 36).forEach((s, i) => {
      if (s?.name.replace(/^minecraft:/, '') === name && !hasMending(s)) out.push(i);
    });
    return out;
  }

  private bookSlots(d: MendingDeps): number[] {
    const out: number[] = [];
    d.inventory.slots.slice(0, 36).forEach((s, i) => {
      if (s?.name.replace(/^minecraft:/, '') === ENCHANTED_BOOK && (s.enchants ?? []).some((e) => e.id === ENCH_MENDING)) out.push(i);
    });
    return out;
  }
}

export class MendingProcess extends BaseProcess {
  readonly kind = 'user' as const;
  readonly name = 'mending';
  readonly result: Promise<MendingReport>;
  readonly outcome: Promise<JobResult>;
  private resolve!: (r: MendingReport) => void;
  readonly job: MendingJob;
  private readonly d: MendingDeps;

  constructor(d: MendingDeps, req: MendingRequest) {
    super();
    this.d = d;
    this.job = new MendingJob(req);
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    this.outcome = this.outcomeFrom(this.result, (r) => r.result);
  }

  get priority(): number {
    return PRIORITY.user;
  }

  protected run(t: number): void {
    // a pre-empted job runs again from the start: every step reads the inventory again (a book it bought is carried)
    void this.job.run(this.d, () => t !== this.token).then(
      (r) => {
        if (t !== this.token) return;
        this.finish();
        this.resolve(r);
      },
      (err: unknown) => {
        const why = err instanceof Error ? err.message : String(err);
        this.d.log?.warn(`mending: ${why}`);
        this.finish();
        this.resolve({ ok: false, line: `mending: failed: ${why}`, result: failed(why), done: [], emeralds: 0, levels: 0 });
      },
    );
  }

  protected halt(): void {
    this.d.cancel();
  }

  protected override onStopped(_reason: StopReason): void {
    this.resolve({ ok: false, line: 'mending: stopped', result: failed('stopped'), done: [], emeralds: 0, levels: 0 });
  }

  behaviour(): string {
    return this.job.line();
  }

  stallSignal(): Progress {
    return { value: this.job.phase };
  }

  status(): ProcessStatus {
    return { line: this.job.line() };
  }
}
