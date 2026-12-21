// Villager trading (decision 0162, docs/trading.md, docs/dev/trading.md):
//   !trades [near|<waypoint>]     what the villagers I know trade, nearest first, from memory with its age; `near`
//                                 reads the windows of the villagers within 24 blocks first (walks to each)
//   !trade <item> [n]             buy n (default one trade's worth) from the best offer I know: the fewest emeralds an
//                                 item, then the nearest villager
//   !trade sell <item> [n]        sell n (default all I carry, in whole trades) to the villager who pays best
//   !trade stop | status
// A guest may use `!trades` (and `!trades <waypoint>`): it only reads the memory. Reading (`near`) and trading are a
// member's (chat/roles.ts). The payment comes from the inventory, then the carried boxes and the chests at home (the
// supply layer: skills/supply/supply.ts `ensure`, the route `!bring` uses; `!get` never takes from chests). The walks
// to a villager never dig, never place, close the doors they open and keep off falls onto farmland. The bot only
// right-clicks a villager; nothing it does hits one (skills/combat/hostiles.ts PROTECTED_TYPES).
import type { Vec3 } from '../connection/types.ts';
import type { Logger } from '../log.ts';
import { TradeBook, tradeBookFile, type TraderRecord } from '../skills/trade/book.ts';
import { ageWords, buyChoices, ENCHANTS, levelWord, offerWords, sellChoices, tradesFor, usesLeft, WORKSTATIONS, type Choice, type KnownTrader, type Offer, type TradeWindow } from '../skills/trade/offers.ts';
import { payable, Trader, TRADE_REACH, tradeDistance, type TradeRun, type TradeTarget } from '../skills/trade/trader.ts';
import { resolveItemWord, splitItemCount } from '../skills/items/catalog.ts';
import { itemsText } from '../skills/home/bring.ts';
import { supplyOf } from '../skills/supply/supply.ts';
import { EYE_HEIGHT } from '../skills/dig/look.ts';
import { reasonWords } from '../tasks/process/result.ts';
import { TradeProcess, type TradeJob, type TradeOutcome, type TradeProgress, type TradeRunner } from '../tasks/process/trade.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import { navRemaining } from '../tasks/process/goto.ts';
import { nearBlockBound, nearWalkWhy } from '../skills/nav/nearway.ts';
import { packLines } from '../tasks/process/repair.ts'; // lines of at most REPLY_MAX
import type { ProcessManager } from '../tasks/process/manager.ts';
import type { Containers } from '../world/containers.ts';
import { waypointStoreOf } from './commands-nav.ts';
import type { TagLike } from '../core/levels.ts';
import { plural } from '../core/style.ts';
import { END_LINE } from '../core/levels.ts'; // Track RF53: job end lines

/** `!trades near` reads the villagers within this many blocks. */
export const READ_RADIUS = 24;
/** `!trades <waypoint>` lists the villagers within this many blocks of it. */
export const PLACE_RADIUS = 48;
/** A window read this recently is not read again by `!trade`'s look round (ms). */
export const FRESH_MS = 10 * 60_000;
/** Villagers `!trades` lists at most (the rest in one line). */
export const LIST_MAX = 4;
const VILLAGER_TYPES = /^(minecraft:)?(villager|villager_v2|wandering_trader)$/;

/** A villager in view. */
export interface SeenTrader {
  id: string;
  runtimeId: bigint;
  feet: Vec3;
}

/** What the runner uses (wired below; faked in the unit tests). */
export interface TradeHost {
  book: TradeBook;
  position(): Vec3 | undefined;
  /** The villagers (and wandering traders) in view. */
  villagers(): SeenTrader[];
  /** A careful walk near `p` (no digging, no placing, doors closed behind, no falls onto farmland). */
  walk(p: Vec3, r: number, cancelled: () => boolean): Promise<{ ok: boolean; reason?: string }>;
  /** Make sure `n` of `item` are carried: the carried boxes, then the chests at home. The count carried after. */
  fetch(item: string, n: number, cancelled: () => boolean): Promise<{ carried: number; fromHome: number; reason?: string }>;
  /** How many plain `item` the inventory holds (what a villager takes). */
  carried(item: string): number;
  /** The workstation of `profession` within 4 blocks of `p`, if one is seen. */
  station(profession: string, p: Vec3): Vec3 | undefined;
  open(t: TradeTarget, where: () => Vec3 | undefined): Promise<TradeWindow | undefined>;
  trade(w: TradeWindow, offer: Offer, times: number, cancelled: () => boolean): Promise<TradeRun>;
  close(w: TradeWindow): Promise<void>;
  cancel(): void;
  remaining?(): number | undefined;
  now(): number;
  log?: Logger;
}

const dist = (a: Vec3, b: Vec3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const fmt = (p: Vec3): string => `${Math.floor(p.x)} ${Math.floor(p.y)} ${Math.floor(p.z)}`;
const an = (w: string): string => (/^[aeiou]/.test(w) ? `an ${w}` : `a ${w}`);
const emeralds = (n: number): string => `${n} emerald${n === 1 ? '' : 's'}`;
const blocksAway = (d: number): string => `${Math.round(d)} block${Math.round(d) === 1 ? '' : 's'} away`;
const secs = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

/** The villager's words: `farmer (novice)`. */
export const traderWords = (t: Pick<KnownTrader, 'profession' | 'level'>): string => `${t.profession} (${levelWord(t.level)})`;

/** One villager's lines for `!trades`: its open offers, the locked ones counted (lines of at most REPLY_MAX). */
export function traderLines(t: TraderRecord, from: Vec3 | undefined, now: number): string[] {
  const open = t.offers.filter((o) => o.tier <= t.level);
  const locked = t.offers.length - open.length;
  const where = from ? blocksAway(dist(t.pos, from)) : `at ${fmt(t.pos)}`;
  const parts = open.map(offerWords);
  if (locked > 0) parts.push(`${locked} more at higher levels`);
  const [first = 'no offers', ...rest] = parts;
  return packLines([`${traderWords(t)}, ${where}, read ${ageWords(now - t.readAt)}: ${first}`, ...rest], '  ');
}

/** The known villagers with where they stand now (in view) or last stood. */
export function known(h: TradeHost): TraderRecord[] {
  const seen = new Map(h.villagers().map((v) => [v.id, v]));
  return h.book.all().map((t) => {
    const s = seen.get(t.id);
    return s ? { ...t, pos: s.feet } : t;
  });
}

/** An item word as an item name the offers know (`breads` -> bread, `mending` stays an enchantment). */
export function tradeItem(words: readonly string[], traders: readonly KnownTrader[]): string {
  const names = new Set<string>();
  for (const t of traders) for (const o of t.offers) for (const i of [o.buyA, o.buyB, o.sell]) if (i) names.add(i.name);
  const raw = words.join('_').toLowerCase();
  if (ENCHANTS.includes(raw)) return raw;
  return resolveItemWord(raw, (n) => names.has(n) || ENCHANTS.includes(n));
}

/** The trading work (`!trade`, `!trades near`), resumable after a pre-emption. */
export class TradeJobRunner implements TradeRunner {
  private readonly h: TradeHost;

  constructor(h: TradeHost) {
    this.h = h;
  }

  cancel(): void {
    this.h.cancel();
  }

  remaining(): number | undefined {
    return this.h.remaining?.();
  }

  go(cancelled: () => boolean, job: TradeJob, p: TradeProgress): Promise<TradeOutcome> {
    if (job.kind === 'read') return this.readNear(cancelled, job.radius, p);
    return this.deal(cancelled, job, p);
  }

  /** Walk up to a villager in view and read its window; the record, or why not. */
  private async readOne(v: SeenTrader, cancelled: () => boolean, p: TradeProgress): Promise<TraderRecord | string> {
    const where = () => this.h.villagers().find((x) => x.id === v.id)?.feet;
    const near = await this.approach(v, cancelled, p);
    if (typeof near === 'string') return near;
    const w = await this.h.open({ runtimeId: v.runtimeId, feet: near }, where);
    if (cancelled()) {
      if (w) await this.h.close(w);
      return 'interrupted';
    }
    if (!w) return 'no window';
    try {
      const pos = where() ?? near;
      return this.h.book.note({ ...w, villager: v.id }, pos, this.h.station(w.profession, pos), this.h.now());
    } finally {
      await this.h.close(w);
    }
  }

  /** Walk until the villager is within reach (it may walk off: up to 3 tries). Its feet, or why not. */
  private async approach(v: SeenTrader, cancelled: () => boolean, p: TradeProgress): Promise<Vec3 | string> {
    let reason = 'not_found';
    for (let k = 0; k < 3; k++) {
      const cur = this.h.villagers().find((x) => x.id === v.id)?.feet ?? (k === 0 ? v.feet : undefined);
      if (!cur) return 'gone';
      const me = this.h.position();
      if (me && tradeDistance({ x: me.x, y: me.y + EYE_HEIGHT, z: me.z }, cur) <= TRADE_REACH) return cur;
      p.doing = 'walking to the villager';
      const r = await this.h.walk(cur, k === 0 ? 2 : 1.5, cancelled);
      if (cancelled()) return 'interrupted';
      if (!r.ok) reason = r.reason ?? 'unreachable';
    }
    const cur = this.h.villagers().find((x) => x.id === v.id)?.feet;
    const me = this.h.position();
    if (cur && me && tradeDistance({ x: me.x, y: me.y + EYE_HEIGHT, z: me.z }, cur) <= TRADE_REACH + 0.5) return cur;
    return reason;
  }

  private async readNear(cancelled: () => boolean, radius: number, p: TradeProgress, quiet = false): Promise<TradeOutcome> {
    const me = this.h.position();
    const all = me ? this.h.villagers().filter((v) => dist(v.feet, me) <= radius).sort((a, b) => dist(a.feet, me) - dist(b.feet, me)) : [];
    const skipped: string[] = [];
    const fresh = quiet ? this.h.now() - FRESH_MS : Infinity;
    for (const v of all) {
      if (cancelled()) break;
      if (p.read.includes(v.id) || (this.h.book.get(v.id)?.readAt ?? 0) > fresh) continue;
      p.doing = `reading villager ${p.read.length + 1} of ${all.length}`;
      const r = await this.readOne(v, cancelled, p);
      if (cancelled()) break;
      if (typeof r === 'string') skipped.push(r);
      else p.read.push(v.id);
    }
    const n = p.read.length;
    if (all.length === 0) return { got: 0, wanted: 0, line: `trades: no villager within ${radius} blocks of me: walk me to a village (!goto <place>), then !trades near`, error: `no villager within ${radius} blocks` };
    const why = skipped.length ? `; ${skipped.length} did not trade (${[...new Set(skipped.map((s) => (s === 'no window' ? 'no trades: a baby, a villager with no work, or one busy' : reasonWords(s))))].join('; ')})` : '';
    return {
      got: n,
      wanted: all.length,
      line: `trades: read ${n} of ${plural(all.length, 'villager')} near me${why}: !trades lists what they trade`,
      ...(n < all.length ? { short: skipped.length ? 'some did not open their trades' : 'it stopped before the last ones' } : {}),
    };
  }

  /** The best choice for the job now (after a look round the villagers in view when none is known). */
  private async choose(cancelled: () => boolean, job: Extract<TradeJob, { kind: 'buy' | 'sell' }>, p: TradeProgress): Promise<Choice[]> {
    const me = this.h.position() ?? { x: 0, y: 0, z: 0 };
    const pick = (): Choice[] => (job.kind === 'buy' ? buyChoices(known(this.h), job.item, me) : sellChoices(known(this.h), job.item, me));
    let c = pick();
    if (c.length === 0 && this.h.villagers().some((v) => dist(v.feet, me) <= READ_RADIUS && (this.h.book.get(v.id)?.readAt ?? 0) <= this.h.now() - FRESH_MS)) {
      await this.readNear(cancelled, READ_RADIUS, p, true);
      c = pick();
    }
    return c;
  }

  private async deal(cancelled: () => boolean, job: Extract<TradeJob, { kind: 'buy' | 'sell' }>, p: TradeProgress): Promise<TradeOutcome> {
    const t0 = this.h.now();
    const verb = job.kind === 'buy' ? 'bought' : 'sold';
    const end = (short: string | undefined, extra: Partial<TradeOutcome> = {}): TradeOutcome => {
      const amount = p.got < job.want ? `${p.got} of ${itemsText(job.want, job.item)}` : itemsText(p.got, job.item);
      const head = p.got > 0 ? `trade: ${verb} ${amount} for ${emeralds(p.emeralds)}` : `trade: ${verb} no ${job.item}`;
      const line = short ? `${head}: ${short}` : `${head} in ${secs(this.h.now() - t0)}`;
      return { got: p.got, wanted: job.want, line, ...(short ? { short } : {}), ...extra };
    };
    const fail = (why: string): TradeOutcome => ({ got: p.got, wanted: job.want, line: `trade: ${why}`, error: why });
    p.doing = 'choosing a villager';
    const choices = await this.choose(cancelled, job, p);
    if (cancelled()) return end('stopped');
    const c = choices[0];
    if (!c) return fail(job.kind === 'buy' ? `no villager I know sells ${job.item}: !trades lists what they trade, !trades near reads the ones near me` : `no villager I know buys ${job.item} for emeralds: !trades lists what they trade, !trades near reads the ones near me`);
    const o = c.offer;
    const who = traderWords(c.trader);
    const left = job.want - p.got;
    let times = tradesFor(o, left, job.kind);
    if (times <= 0) return end(`the ${who} takes ${o.buyA.count} ${o.buyA.name} a trade: ${itemsText(left, job.item)} is not enough for one`);
    // the payment: carried, else from the carried boxes and the chests at home
    for (const pay of [o.buyA, o.buyB]) {
      if (!pay) continue;
      const need = pay.count * times;
      if (this.h.carried(pay.name) >= need) continue;
      p.doing = `getting ${itemsText(need, pay.name)}`;
      await this.h.fetch(pay.name, need, cancelled);
      if (cancelled()) return end('stopped');
    }
    const afford = Math.min(Math.floor(this.h.carried(o.buyA.name) / o.buyA.count), o.buyB ? Math.floor(this.h.carried(o.buyB.name) / o.buyB.count) : Infinity);
    const noPay = (): string => {
      const short = [o.buyA, o.buyB].filter((x) => !!x && this.h.carried(x.name) < x.count).map((x) => x!.name);
      const names = short.length ? short.join(' and ') : o.buyA.name;
      return job.kind === 'buy'
        ? `out of ${names} (none left carried, in my boxes or in the chests I know): bring ${names}${names.includes('emerald') ? `, or get some with !trade sell <item>` : ''}`
        : `out of ${names} (none left carried, in my boxes or in the chests I know): bring more ${names}`;
    };
    if (afford <= 0) return end(noPay());
    times = Math.min(times, afford);
    // the villager
    const v = this.h.villagers().find((x) => x.id === c.trader.id) ?? { id: c.trader.id, runtimeId: -1n, feet: c.trader.pos };
    if (v.runtimeId === -1n) {
      p.doing = `walking to the ${who}`;
      const r = await this.h.walk(c.trader.pos, 3, cancelled);
      if (cancelled()) return end('stopped');
      const seen = this.h.villagers().find((x) => x.id === c.trader.id);
      if (!seen) return fail(`the ${who} is not where I saw it ${ageWords(this.h.now() - (this.h.book.get(c.trader.id)?.readAt ?? 0))}${r.ok ? '' : ` (${reasonWords(r.reason)})`}: !trades near reads the villagers near me`);
      Object.assign(v, seen);
    }
    const near = await this.approach(v, cancelled, p);
    if (cancelled()) return end('stopped');
    if (typeof near === 'string') return fail(`could not get to the ${who} at ${fmt(v.feet)}: ${reasonWords(near === 'gone' ? 'not_found' : near)}`);
    p.doing = `opening the ${who}'s trades`;
    const w = await this.h.open({ runtimeId: v.runtimeId, feet: near }, () => this.h.villagers().find((x) => x.id === v.id)?.feet);
    if (!w) return fail(`the ${who} did not open its trades (busy with someone, or it lost its work): !trades near reads it again`);
    let run: TradeRun;
    try {
      // the window as it is now (its level, its uses) replaces the memory
      const rec = this.h.book.note({ ...w, villager: v.id }, this.h.villagers().find((x) => x.id === v.id)?.feet ?? near, this.h.station(w.profession, near), this.h.now());
      const now = w.offers.find((x) => x.netId === o.netId) ?? w.offers.find((x) => x.buyA.name === o.buyA.name && x.sell.name === o.sell.name && x.tier <= w.level);
      if (!now || now.tier > w.level) return end(`the ${who} no longer makes that trade: !trades lists what it makes now`);
      times = Math.min(times, tradesFor(now, left, job.kind));
      if (times <= 0) return end(this.soldOut(traderWords(rec), job, choices));
      p.doing = `trading with the ${who}`;
      run = await this.h.trade(w, now, times, cancelled);
      const n = job.kind === 'buy' ? (run.got[job.item] ?? run.got[now.sell.name] ?? 0) : (run.paid[job.item] ?? 0);
      p.got += n;
      p.emeralds += job.kind === 'buy' ? (run.paid.emerald ?? 0) : (run.got.emerald ?? 0);
      if (run.trades > 0) this.h.book.used(v.id, now.netId, run.trades);
      if (run.stop === 'refused') this.h.book.soldOut(v.id, now.netId); // its offer is used up (the window does not say so)
    } finally {
      await this.h.close(w);
    }
    if (p.got >= job.want) return end(undefined, { line: `trade: ${verb} ${itemsText(p.got, job.item)} for ${emeralds(p.emeralds)} ${job.kind === 'buy' ? 'from' : 'to'} ${an(who)} in ${secs(this.h.now() - t0)}` });
    const offer = w.offers.find((x) => x.netId === o.netId) ?? o;
    switch (run.stop) {
      case 'done':
        if (usesLeft(offer) <= 0) return end(this.soldOut(who, job, choices));
        if (afford <= run.trades) return end(noPay());
        return end(`${itemsText(job.want - p.got, job.item)} is less than one trade (the ${who} takes ${offer.buyA.count} a trade)`);
      case 'no_payment':
        return end(noPay());
      case 'sold_out':
      case 'refused':
        return end(this.soldOut(who, job, choices));
      case 'inventory_full':
        return end('my inventory is full: !unload makes room, then run it again');
      case 'no_answer':
        return end(`the server did not answer a trade: !trade ${job.kind === 'sell' ? 'sell ' : ''}${job.item} ${job.want - p.got} tries again`);
      default:
        return end('stopped');
    }
  }

  /** The villager has no more of the offer: when it comes back, and who else makes it. */
  private soldOut(who: string, job: Extract<TradeJob, { kind: 'buy' | 'sell' }>, choices: readonly Choice[]): string {
    const others = new Set(choices.slice(1).filter((x) => usesLeft(x.offer) > 0).map((x) => x.trader.id)).size;
    const again = `!trade ${job.kind === 'sell' ? 'sell ' : ''}${job.item}`;
    return `the ${who} has no more of that trade for now (a villager restocks at its workstation, up to twice a day)${others > 0 ? `; ${others} more villager${others === 1 ? '' : 's'} I know make it: ${again} again` : `: ${again} again later`}`;
  }
}

/** What the controller needs besides the runner. */
export interface TradeControllerHost {
  processes: Pick<ProcessManager, 'add' | 'stop' | 'paused'>;
  runner: TradeRunner;
  h: TradeHost;
  waypoint(name: string): Vec3 | undefined;
}

export class TradeController {
  private readonly c: TradeControllerHost;
  job: { job: TradeJob; process: TradeProcess } | undefined;
  last: string | undefined;

  constructor(c: TradeControllerHost) {
    this.c = c;
  }

  /** The trading work and what it uses (the Mending kit reads the villagers and buys a book through them). */
  get runner(): TradeRunner {
    return this.c.runner;
  }
  get host(): TradeHost {
    return this.c.h;
  }

  /** `!trades [near|<waypoint>]`. */
  trades(args: readonly string[], reply: (m: string, tag?: TagLike) => void): void {
    const a = args.join(' ').trim().toLowerCase();
    const h = this.c.h;
    if (a === 'near') {
      this.start({ kind: 'read', radius: READ_RADIUS }, `trades: reading the villagers within ${READ_RADIUS} blocks of me (I walk up to each)`, reply);
      return;
    }
    const me = h.position();
    let from = me;
    let place = '';
    let radius = Infinity;
    if (a) {
      const wp = this.c.waypoint(a);
      if (!wp) return reply(`trades: no waypoint ${a} (!wp lists them); !trades near reads the villagers near me`);
      from = wp;
      place = ` near ${a}`;
      radius = PLACE_RADIUS;
    }
    const all = known(h).filter((t) => !from || dist(t.pos, from) <= radius);
    if (from) all.sort((x, y) => dist(x.pos, from) - dist(y.pos, from));
    if (all.length === 0) return reply(`trades: I know no villager's trades${place} yet: !trades near reads the villagers near me`);
    const now = h.now();
    reply(`trades: ${all.length} villager${all.length === 1 ? '' : 's'} I know${place}, nearest first:`);
    for (const t of all.slice(0, LIST_MAX)) for (const l of traderLines(t, from, now)) reply(l);
    if (all.length > LIST_MAX) reply(`  and ${all.length - LIST_MAX} more: !trades <waypoint> lists those near a place`);
  }

  /** `!trade <item> [n] | sell <item> [n] | stop | status`. */
  trade(args: readonly string[], reply: (m: string, tag?: TagLike) => void): void {
    const usage = 'usage: !trade <item> [n] | !trade sell <item> [n] | stop | status';
    const a0 = (args[0] ?? '').toLowerCase();
    if (args.length === 0) return reply(usage);
    if (args.length === 1 && a0 === 'stop') return reply(this.stop());
    if (args.length === 1 && a0 === 'status') return reply(this.status());
    const sell = a0 === 'sell';
    const rest = sell ? args.slice(1) : a0 === 'buy' ? args.slice(1) : args;
    const s = splitItemCount(rest);
    if ('error' in s || s.words.length === 0) return reply(usage);
    if (s.count !== undefined && (s.count < 1 || s.count > 2304)) return reply(`${usage} (n from 1 to 2304)`);
    const h = this.c.h;
    const traders = known(h);
    const item = tradeItem(s.words, traders);
    const me = h.position() ?? { x: 0, y: 0, z: 0 };
    const choices = sell ? sellChoices(traders, item, me) : buyChoices(traders, item, me);
    const best = choices[0];
    let want = s.count;
    if (want === undefined) {
      if (sell) want = Math.max(0, h.carried(item));
      else want = best ? best.offer.sell.count : 1;
    }
    if (sell && want <= 0) return reply(`trade: I carry no ${item} to sell: !trade sell ${item} <n> takes some from home first`);
    const job: TradeJob = sell ? { kind: 'sell', item, want } : { kind: 'buy', item, want };
    let plan: string;
    if (best) {
      const o = best.offer;
      const times = tradesFor(o, want, sell ? 'sell' : 'buy');
      const cost = sell ? `for ${emeralds(o.sell.count * times)}` : `for ${[o.buyA, o.buyB].filter(Boolean).map((x) => itemsText(x!.count * times, x!.name)).join(' and ')}`;
      plan = `${sell ? 'selling' : 'buying'} ${itemsText(sell ? o.buyA.count * times : o.sell.count * times, item)} ${cost} ${sell ? 'to' : 'from'} ${an(traderWords(best.trader))} ${blocksAway(best.dist)}`;
      if (sell ? o.buyA.count * times < want : o.sell.count * times < want) plan += ` (it has ${usesLeft(o)} trade${usesLeft(o) === 1 ? '' : 's'} left)`;
    } else {
      plan = `${sell ? 'selling' : 'buying'} ${itemsText(want, item)}: no villager I know ${sell ? 'buys' : 'sells'} it, so I look at the ones near me first`;
    }
    this.start(job, `trade: ${plan}`, reply);
  }

  private start(job: TradeJob, first: string, reply: (m: string, tag?: TagLike) => void): void {
    reply(`${first}${this.c.processes.paused ? ' (held: !resume)' : ''}`);
    const proc = this.c.processes.add(new TradeProcess(this.c.runner, job));
    const entry = { job, process: proc };
    this.job = entry;
    void proc.result.then((r) => {
      const line = r?.line ?? `${job.kind === 'read' ? 'trades' : 'trade'}: stopped`;
      this.last = line;
      if (this.job === entry) this.job = undefined;
      reply(line, END_LINE);
    });
  }

  stop(): string {
    const j = this.job;
    if (!j || j.process.done) return 'trade: nothing to stop';
    const line = j.process.status().line;
    this.c.processes.stop(j.process, 'stopped');
    return `stopped ${line}`;
  }

  status(): string {
    const j = this.job;
    if (j && !j.process.done) return j.process.status().line;
    return `trade: idle${this.last ? ` (last: ${this.last})` : ''}`;
  }
}

export interface TradeExtra {
  containers?: Containers | undefined;
  values?: Readonly<Record<string, unknown>>;
  logger?: Logger | undefined;
  /** Tests: a book of their own. */
  book?: TradeBook;
}

const controllers = new WeakMap<object, TradeController>();
export const tradeControllerOf = (task: object): TradeController | undefined => controllers.get(task);

/** Register `!trades` and `!trade` on the afk task (tasks/registry.ts, one line). */
export function registerTradeCommands(d: CommandDeps, extra: TradeExtra = {}): TradeController | undefined {
  const { processes, mobility: mob, pve } = d;
  const log = extra.logger ?? d.log;
  const containers = extra.containers;
  if (!processes || !mob || !pve || !containers) {
    for (const name of ['trades', 'trade']) d.chat.register({ name, help: '(needs walking)', run: ({ reply }) => reply(d.needsWalking(name)) });
    return undefined;
  }
  const world = mob.world;
  const book = extra.book ?? new TradeBook(tradeBookFile(extra.values), (m) => log.warn(m));
  const trader = new Trader({ source: d.conn, loop: mob.loop, inventory: world.inventory, registry: world.registry, containers, hotbar: pve.hotbar, log });
  const h: TradeHost = {
    book,
    position: () => mob.position(),
    villagers: () =>
      [...world.entities.values()]
        .filter((e) => VILLAGER_TYPES.test(e.type))
        .map((e) => {
          const id = e.uniqueId.toString();
          book.moved(id, e.pos);
          return { id, runtimeId: e.runtimeId, feet: { ...e.pos } };
        }),
    walk: async (p, r, cancelled) => {
      // a villager near the body (`!trades near` reads those within READ_RADIUS): a near way only (nav/nearway.ts)
      const bound = nearBlockBound(mob.position(), p);
      const res = await pve.mover.goto({ type: 'near', p, r }, { timeoutTicks: 2400, allowBreak: false, allowPlace: false, digWay: false, closeDoors: true, avoidFarmlandDrops: true, ...bound });
      if (cancelled()) return { ok: false, reason: 'interrupted' };
      if (res.ok) return { ok: true };
      return { ok: false, reason: res.reason === 'unreachable' && bound.maxWay !== undefined ? nearWalkWhy(res, bound.maxWay) : res.reason };
    },
    fetch: async (item, n, cancelled) => {
      const s = supplyOf(d.task);
      if (!s) return { carried: h.carried(item), fromHome: 0, reason: 'no supply' };
      const r = await s.ensure(item, n, { cancelled, home: true });
      return { carried: h.carried(item), fromHome: r.fromHome, ...(r.reason ? { reason: r.reason } : {}) };
    },
    carried: (item) => payable(world.inventory.slots, { name: item, count: 1 }),
    station: (profession, p) => {
      const want = WORKSTATIONS[profession];
      if (!want) return undefined;
      let best: Vec3 | undefined;
      for (let dx = -4; dx <= 4; dx++)
        for (let dy = -2; dy <= 2; dy++)
          for (let dz = -4; dz <= 4; dz++) {
            const q = { x: Math.floor(p.x) + dx, y: Math.floor(p.y) + dy, z: Math.floor(p.z) + dz };
            if (world.blockAt(q)?.name !== want) continue;
            if (!best || dist(q, p) < dist(best, p)) best = q;
          }
      return best;
    },
    open: (t, where) => trader.open(t, where),
    trade: (w, o, times, cancelled) => trader.trade(w, o, times, cancelled),
    close: (w) => trader.close(w),
    cancel: () => mob.skills.cancel(),
    remaining: () => navRemaining(mob.skills.nav, mob.position()),
    now: () => Date.now(),
    log,
  };
  const runner = new TradeJobRunner(h);
  const waypoint = (name: string): Vec3 | undefined => {
    const w = waypointStoreOf(d.task)?.get(name);
    return w ? { x: w.x, y: w.y ?? mob.position()?.y ?? 64, z: w.z } : undefined;
  };
  const c = new TradeController({ processes, runner, h, waypoint });
  controllers.set(d.task, c);
  d.chat.register({
    name: 'trades',
    help: '[near|<waypoint>] (what the villagers I know trade, from memory; near: read the ones near me first)',
    tier: 'more',
    group: 'work',
    example: '!trades near',
    run: ({ args, reply }) => c.trades(args, reply),
  });
  d.chat.register({
    name: 'trade',
    help: '<item> [n] | sell <item> [n] | stop | status (buy from or sell to the villager with the best offer I know)',
    tier: 'more',
    group: 'work',
    example: '!trade bread 12',
    run: ({ args, reply }) => c.trade(args, reply),
  });
  log.info(`trade: !trades and !trade ready (trade book ${book.path ?? 'in memory'})`);
  return c;
}
