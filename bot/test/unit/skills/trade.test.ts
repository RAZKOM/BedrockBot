// Decision 0162, docs/dev/trading.md: a villager's window as BDS 1.26.60.6 sends it (a mason's update_trade captured on
// bds-world), the choice of an offer, the wire requests of a trade (skills/trade/trader.ts), the job's end on fakes
// (chat/commands-trade.ts TradeJobRunner: done, partly done, failed), the book kept in a file, who may trade
// (chat/roles.ts) and that no fight ever targets a villager or an iron golem.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { traderLines, tradeItem, TradeJobRunner, type SeenTrader, type TradeHost } from '../../../src/chat/commands-trade.ts';
import { KILL_PROTECTED } from '../../../src/chat/commands-pve.ts';
import { GUEST_COMMANDS, queuedLineRefusal, requiredRole } from '../../../src/chat/roles.ts';
import { allowed, readOnly } from '../../../src/health/panel/client/preview.ts';
import { isProtected } from '../../../src/skills/combat/hostiles.ts';
import { isThreat } from '../../../src/skills/combat/targeting.ts';
import { TradeBook, tradeBookFile } from '../../../src/skills/trade/book.ts';
import { buyChoices, offerWords, parseUpdateTrade, plainNbt, professionOf, sellChoices, traderId, tradesFor, type Offer, type TradeWindow } from '../../../src/skills/trade/offers.ts';
import { batchSize, INGREDIENT_A, payable, Trader, type TradeRun } from '../../../src/skills/trade/trader.ts';
import { tradeResult, type TradeJob, type TradeProgress } from '../../../src/tasks/process/trade.ts';
import { nearWalkWhy } from '../../../src/skills/nav/nearway.ts';
import type { EntityInfo, ItemStack } from '../../../src/world/types.ts';

const FIXTURE = JSON.parse(readFileSync(join(import.meta.dirname, '../fixtures/update-trade-mason-1.26.60.json'), 'utf8')) as Record<string, unknown>;
const item = (name: string, count: number, extra: Partial<ItemStack> = {}): ItemStack => ({ name, networkId: 1, count, metadata: 0, ...extra });

describe('the trade window (a mason\'s update_trade, BDS 1.26.60.6)', () => {
  const w = parseUpdateTrade(FIXTURE)!;

  it('the window, the villager\'s id as add_entity gives it, its profession and level, every offer of every level', () => {
    expect(w).toMatchObject({ windowId: 2, villager: '-12884901795', profession: 'mason', level: 0 });
    expect(w.offers).toHaveLength(9);
    expect(w.offers.map((o) => o.tier)).toEqual([0, 0, 1, 1, 2, 2, 3, 3, 4]);
    expect(w.offers[0]).toEqual({ netId: 4989, buyA: { name: 'clay_ball', count: 10 }, sell: { name: 'emerald', count: 1, metadata: 0 }, uses: 0, maxUses: 16, tier: 0 });
    expect(w.offers[1]).toMatchObject({ buyA: { name: 'emerald', count: 1 }, sell: { name: 'brick', count: 10 } });
    // a block item carries its block (the bought stack's block id); 32767 is any data value
    expect(w.offers[2]!.buyA).toEqual({ name: 'stone', count: 20, metadata: 0, block: { name: 'stone', states: {} } });
    expect(w.offers[7]!.sell.block).toEqual({ name: 'white_glazed_terracotta', states: { facing_direction: 0 } });
    expect(offerWords(w.offers[0]!)).toBe('10 clay_ball -> 1 emerald (16 left)');
  });

  it('the ids: villager_unique_id is the unique id as an unsigned zigzag number', () => {
    expect(traderId('25769803589')).toBe('-12884901795');
    expect(traderId('25769803639')).toBe('-12884901820'); // a fisherman of the same run
    expect(traderId('-5')).toBe('-5');
    expect(traderId(8n)).toBe('4');
  });

  it('professions from display_name; prismarine-nbt lists of compounds as arrays', () => {
    expect(['entity.villager.armor', 'entity.villager.weapon', 'entity.villager.tool', 'entity.villager.leather', 'entity.villager.farmer', 'entity.wandering_trader.name'].map(professionOf)).toEqual(['armorer', 'weaponsmith', 'toolsmith', 'leatherworker', 'farmer', 'wandering trader']);
    expect(plainNbt({ type: 'list', value: { type: 'compound', value: [{ a: { type: 'int', value: 1 } }] } })).toEqual([{ a: 1 }]);
  });

  it('an offer with a second item, an enchanted one', () => {
    const p = {
      window_id: 3,
      trade_tier: 2,
      villager_unique_id: '3',
      display_name: 'entity.villager.librarian',
      offers: {
        type: 'compound',
        value: {
          Recipes: {
            type: 'list',
            value: {
              type: 'compound',
              value: [
                {
                  buyA: { type: 'compound', value: { Name: { type: 'string', value: 'minecraft:emerald' }, Count: { type: 'byte', value: 30 }, Damage: { type: 'short', value: 32767 } } },
                  buyB: { type: 'compound', value: { Name: { type: 'string', value: 'minecraft:book' }, Count: { type: 'byte', value: 1 }, Damage: { type: 'short', value: 32767 } } },
                  buyCountA: { type: 'int', value: 24 }, // the price with the villager's discount
                  buyCountB: { type: 'int', value: 1 },
                  sell: { type: 'compound', value: { Name: { type: 'string', value: 'minecraft:enchanted_book' }, Count: { type: 'byte', value: 1 }, Damage: { type: 'short', value: 0 }, tag: { type: 'compound', value: { ench: { type: 'list', value: { type: 'compound', value: [{ id: { type: 'short', value: 26 }, lvl: { type: 'short', value: 1 } }] } } } } } },
                  maxUses: { type: 'int', value: 12 },
                  uses: { type: 'int', value: 3 },
                  netId: { type: 'int', value: 77 },
                  tier: { type: 'int', value: 1 },
                },
              ],
            },
          },
        },
      },
    };
    const l = parseUpdateTrade(p)!;
    expect(l).toMatchObject({ villager: '-2', profession: 'librarian', level: 2 });
    expect(l.offers[0]).toMatchObject({ buyA: { name: 'emerald', count: 24 }, buyB: { name: 'book', count: 1 }, sell: { name: 'enchanted_book', enchants: [{ id: 26, lvl: 1 }] }, uses: 3, maxUses: 12 });
    expect(offerWords(l.offers[0]!)).toBe('24 emerald + 1 book -> 1 enchanted_book (mending) (9 left)');
  });
});

const off = (o: Partial<Offer> & Pick<Offer, 'buyA' | 'sell'>): Offer => ({ netId: 1, uses: 0, maxUses: 16, tier: 0, ...o });

describe('the choice', () => {
  const me = { x: 0, y: 64, z: 0 };
  const bread = (n: number, e: number) => off({ netId: n, buyA: { name: 'emerald', count: e }, sell: { name: 'bread', count: 6 } });
  const traders = [
    { id: 'far', profession: 'farmer', level: 0, pos: { x: 40, y: 64, z: 0 }, offers: [bread(1, 1)] },
    { id: 'near', profession: 'farmer', level: 0, pos: { x: 5, y: 64, z: 0 }, offers: [bread(2, 1), off({ netId: 3, buyA: { name: 'wheat', count: 20 }, sell: { name: 'emerald', count: 1 } })] },
    { id: 'dear', profession: 'farmer', level: 0, pos: { x: 1, y: 64, z: 0 }, offers: [bread(4, 2), off({ netId: 5, buyA: { name: 'wheat', count: 18 }, sell: { name: 'emerald', count: 1 } })] },
    { id: 'locked', profession: 'librarian', level: 0, pos: { x: 1, y: 64, z: 0 }, offers: [off({ netId: 6, tier: 1, buyA: { name: 'emerald', count: 1 }, buyB: { name: 'book', count: 1 }, sell: { name: 'enchanted_book', count: 1, enchants: [{ id: 26, lvl: 1 }] } })] },
  ];

  it('buy: the fewest emeralds an item, then the nearest; a locked or used-up offer never', () => {
    expect(buyChoices(traders, 'bread', me).map((c) => c.trader.id)).toEqual(['near', 'far', 'dear']);
    const used = [{ ...traders[1]!, offers: [{ ...bread(2, 1), uses: 16 }] }, traders[0]!];
    expect(buyChoices(used, 'bread', me).map((c) => c.trader.id)).toEqual(['far']);
    expect(buyChoices(traders, 'mending', me)).toEqual([]); // the librarian's level does not reach it
    expect(buyChoices([{ ...traders[3]!, level: 1 }], 'mending', me).map((c) => c.offer.netId)).toEqual([6]);
  });

  it('sell: the fewest items an emerald, then the nearest', () => {
    expect(sellChoices(traders, 'wheat', me).map((c) => c.trader.id)).toEqual(['dear', 'near']);
    expect(sellChoices(traders, 'bread', me)).toEqual([]);
  });

  it('trades for n items: whole trades, within the uses left; the batch fits a stack', () => {
    expect(tradesFor(bread(1, 1), 12, 'buy')).toBe(2);
    expect(tradesFor(bread(1, 1), 13, 'buy')).toBe(3);
    expect(tradesFor({ ...bread(1, 1), uses: 15 }, 13, 'buy')).toBe(1);
    expect(tradesFor(off({ buyA: { name: 'wheat', count: 20 }, sell: { name: 'emerald', count: 1 } }), 59, 'sell')).toBe(2);
    expect(batchSize(off({ buyA: { name: 'emerald', count: 1 }, sell: { name: 'brick', count: 10 } }), 16)).toBe(6); // 60 bricks a request
    expect(batchSize(off({ buyA: { name: 'clay_ball', count: 10 }, sell: { name: 'emerald', count: 1 } }), 16)).toBe(6);
    expect(batchSize(off({ buyA: { name: 'emerald', count: 9 }, sell: { name: 'iron_pickaxe', count: 1 } }), 3)).toBe(1);
  });

  it('item words: plural forms, enchantments', () => {
    expect(tradeItem(['breads'], traders)).toBe('bread');
    expect(tradeItem(['mending'], traders)).toBe('mending');
    expect(tradeItem(['enchanted', 'book'], traders)).toBe('enchanted_book');
  });
});

describe('the trade requests (skills/trade/trader.ts)', () => {
  interface Resp { status: 'ok' | number; containers?: { slot_type: { container_id: string }; slots: { slot: number; count: number; item_stack_id?: number }[] }[] }
  function wire(respond: (actions: Record<string, unknown>[], n: number) => Resp) {
    const sent: { name: string; p: Record<string, unknown> }[] = [];
    const handlers = new Map<string, ((p: Record<string, unknown>) => void)[]>();
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    let n = 0;
    let gen = 0;
    const source = {
      on: (name: string, fn: (p: Record<string, unknown>) => void) => {
        handlers.set(name, [...(handlers.get(name) ?? []), fn]);
        return () => handlers.set(name, (handlers.get(name) ?? []).filter((f) => f !== fn));
      },
      queue: (name: string, p: Record<string, unknown>) => {
        sent.push({ name, p });
        if (name === 'inventory_transaction') queueMicrotask(() => (handlers.get('update_trade') ?? []).forEach((f) => f(FIXTURE)));
        if (name === 'item_stack_request') {
          const req = (p.requests as { request_id: number; actions: Record<string, unknown>[] }[])[0]!;
          const res = { request_id: req.request_id, ...respond(req.actions, n++) };
          queueMicrotask(() => (handlers.get('item_stack_response') ?? []).forEach((f) => f({ responses: [res] })));
        }
      },
    };
    const inventory = {
      slots,
      selected: 0,
      get contentGeneration() {
        return gen;
      },
      setItem: (_w: number, s: number, it: ItemStack | null) => {
        slots[s] = it;
      },
      rawItem: () => undefined,
      requestResync: () => {
        gen++;
      },
    };
    const closes = new Set<(id: number, b: boolean) => void>();
    const trader = new Trader({
      source,
      loop: { state: { pos: { x: 0.5, y: 64, z: 0.5 } }, setCommand: () => undefined, waitTicks: () => Promise.resolve() },
      inventory,
      registry: { itemId: (nm) => (nm === 'brick' ? 386 : 2), stateIdOf: () => 5, runtimeIdOf: () => 4242 },
      containers: {
        onClose: (fn) => (closes.add(fn), () => closes.delete(fn)),
        close: (id) => {
          sent.push({ name: 'container_close', p: { window_id: id } });
          for (const f of [...closes]) f(id, true);
        },
      },
      hotbar: { select: () => true, rawItem: () => undefined },
    });
    const requests = () => sent.filter((s) => s.name === 'item_stack_request').map((s) => (s.p.requests as { request_id: number; actions: Record<string, unknown>[] }[])[0]!);
    return { trader, sent, slots, requests, resyncs: () => gen };
  }
  const ok = (containers: Resp['containers']): Resp => ({ status: 'ok', containers });

  it('open: a right click on the villager (interact, never an attack), then the window', async () => {
    const w = wire(() => ok([]));
    const win = await w.trader.open({ runtimeId: 140n, feet: { x: 2.5, y: 64, z: 0.5 } });
    expect(win).toMatchObject({ windowId: 2, profession: 'mason' });
    const tx = w.sent.filter((s) => s.name === 'inventory_transaction').map((s) => (s.p.transaction as { transaction_type: string; transaction_data: { action_type: string; entity_runtime_id: bigint } }));
    expect(tx).toHaveLength(1);
    expect(tx[0]).toMatchObject({ transaction_type: 'item_use_on_entity', transaction_data: { action_type: 'interact', entity_runtime_id: 140n } });
    expect(JSON.stringify(w.sent, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v))).not.toMatch(/attack/);
  });

  it('a buy: the price into trade2_ingredient1 slot 4, then craft_recipe (12) with the offer\'s id, consume, the goods from creative_output 50', async () => {
    const w = wire((actions) =>
      actions[0]!.type_id === 'craft_recipe'
        ? ok([{ slot_type: { container_id: 'trade2_ingredient1' }, slots: [{ slot: 4, count: 0 }] }, { slot_type: { container_id: 'inventory' }, slots: [{ slot: 9, count: 20, item_stack_id: 61 }] }])
        : ok([{ slot_type: { container_id: 'hotbar' }, slots: [{ slot: 0, count: 3 }] }, { slot_type: { container_id: 'trade2_ingredient1' }, slots: [{ slot: 4, count: 2, item_stack_id: 60 }] }]),
    );
    w.slots[0] = item('emerald', 5, { stackId: 10 });
    const win = parseUpdateTrade(FIXTURE)!;
    const r = await w.trader.trade(win, win.offers[1]!, 2);
    expect(r).toMatchObject({ trades: 2, stop: 'done', paid: { emerald: 2 }, got: { brick: 20 }, requests: 2 });
    const [fill, trade] = w.requests();
    expect(fill!.actions).toEqual([{ type_id: 'place', legacy_type_id: 1, count: 2, source: { slot_type: { container_id: 'hotbar' }, slot: 0, stack_id: 10 }, destination: { slot_type: { container_id: INGREDIENT_A.container }, slot: 4, stack_id: 0 } }]);
    expect(trade!.actions).toEqual([
      { type_id: 'craft_recipe', legacy_type_id: 12, recipe_network_id: 4990, times_crafted: 2 },
      { type_id: 'consume', legacy_type_id: 5, count: 2, source: { slot_type: { container_id: 'trade2_ingredient1' }, slot: 4, stack_id: 60 } },
      { type_id: 'place', legacy_type_id: 1, count: 20, source: { slot_type: { container_id: 'creative_output' }, slot: 50, stack_id: trade!.request_id }, destination: { slot_type: { container_id: 'inventory' }, slot: 9, stack_id: 0 } },
    ]);
    // the model: 3 emeralds left, 20 bricks with the server's stack id; the uses counted on the offer
    expect(w.slots[0]).toMatchObject({ name: 'emerald', count: 3 });
    expect(w.slots[9]).toMatchObject({ name: 'brick', count: 20, stackId: 61, networkId: 386 });
    expect(win.offers[1]!.uses).toBe(2);
  });

  it('a refused trade: the payment is taken back out of the ingredient slot before anything else (it would be lost on the close)', async () => {
    const w = wire((actions) => {
      if (actions[0]!.type_id === 'craft_recipe') return { status: 50 };
      const src = (actions[0]!.source as { slot_type: { container_id: string } }).slot_type.container_id;
      return src === 'trade2_ingredient1' ? ok([{ slot_type: { container_id: 'hotbar' }, slots: [{ slot: 0, count: 5, item_stack_id: 70 }] }]) : ok([{ slot_type: { container_id: 'trade2_ingredient1' }, slots: [{ slot: 4, count: 1, item_stack_id: 60 }] }]);
    });
    w.slots[0] = item('emerald', 5, { stackId: 10 });
    const win = parseUpdateTrade(FIXTURE)!;
    const r = await w.trader.trade(win, win.offers[1]!, 1);
    expect(r).toMatchObject({ trades: 0, stop: 'refused', status: 50 });
    const back = w.requests()[2]!;
    expect(back.actions).toEqual([{ type_id: 'place', legacy_type_id: 1, count: 1, source: { slot_type: { container_id: 'trade2_ingredient1' }, slot: 4, stack_id: 60 }, destination: { slot_type: { container_id: 'hotbar' }, slot: 0, stack_id: 10 } }]);
    expect(w.slots[0]).toMatchObject({ name: 'emerald', count: 5 });
    expect(w.slots[9]).toBeNull(); // no bricks predicted
  });

  it('a sell of 2 trades in one request; out of payment stops it short; only plain stacks pay (no named or enchanted ones)', async () => {
    const w = wire((actions) => (actions[0]!.type_id === 'craft_recipe' ? ok([]) : ok([{ slot_type: { container_id: 'trade2_ingredient1' }, slots: [{ slot: 4, count: (actions[0]!.count as number), item_stack_id: 80 }] }])));
    w.slots[1] = item('clay_ball', 25, { stackId: 11 });
    w.slots[2] = item('clay_ball', 30, { stackId: 12, customName: 'mine' });
    expect(payable(w.slots, { name: 'clay_ball', count: 10 })).toBe(25);
    const win = parseUpdateTrade(FIXTURE)!;
    const r = await w.trader.trade(win, win.offers[0]!, 5);
    expect(r).toMatchObject({ trades: 2, stop: 'no_payment', paid: { clay_ball: 20 }, got: { emerald: 2 } });
    expect(w.requests()[1]!.actions[0]).toMatchObject({ type_id: 'craft_recipe', times_crafted: 2 });
    expect(w.slots[1]).toMatchObject({ count: 5 });
    expect(w.slots[2]).toMatchObject({ count: 30, customName: 'mine' });
  });

  it('the close: the window closed by its id; the inventory read again from the server only when something moved', async () => {
    // a read (`!trades near`): nothing moved, no whole-inventory request (the Realm 2026-12-01: one per villager read)
    const w = wire(() => ok([]));
    const win = (await w.trader.open({ runtimeId: 140n, feet: { x: 2.5, y: 64, z: 0.5 } }))!;
    await w.trader.close(win);
    expect(w.sent.map((s) => s.name).filter((n) => n !== 'interact' && n !== 'inventory_transaction')).toEqual(['container_close']);
    expect(w.resyncs()).toBe(0);
    // a trade made in the window: read again once
    const t = wire((actions) => (actions[0]!.type_id === 'craft_recipe' ? ok([]) : ok([{ slot_type: { container_id: 'trade2_ingredient1' }, slots: [{ slot: 4, count: (actions[0]!.count as number), item_stack_id: 80 }] }])));
    t.slots[1] = item('clay_ball', 25, { stackId: 11 });
    const tw = (await t.trader.open({ runtimeId: 140n, feet: { x: 2.5, y: 64, z: 0.5 } }))!;
    await t.trader.trade(tw, tw.offers[0]!, 1);
    await t.trader.close(tw);
    expect(t.resyncs()).toBe(1);
  });
});

describe('the job (TradeJobRunner on a fake world)', () => {
  const window = (uses = 0): TradeWindow => ({
    windowId: 2,
    villager: '-7',
    profession: 'farmer',
    level: 0,
    offers: [
      { netId: 10, buyA: { name: 'wheat', count: 20 }, sell: { name: 'emerald', count: 1 }, uses: 0, maxUses: 16, tier: 0 },
      { netId: 11, buyA: { name: 'emerald', count: 1 }, sell: { name: 'bread', count: 6 }, uses, maxUses: 16, tier: 0 },
    ],
  });
  function host(o: { carried?: Record<string, number>; home?: Record<string, number>; villagers?: SeenTrader[]; window?: TradeWindow | undefined; refuse?: boolean; walkFails?: string } = {}) {
    const carried: Record<string, number> = { ...(o.carried ?? {}) };
    const home: Record<string, number> = { ...(o.home ?? {}) };
    const book = new TradeBook(undefined);
    const log: string[] = [];
    let t = 1_000_000;
    const h: TradeHost = {
      book,
      position: () => ({ x: 0, y: 64, z: 0 }),
      villagers: () => o.villagers ?? [{ id: '-7', runtimeId: 7n, feet: { x: 1, y: 64, z: 0 } }],
      walk: (p) => {
        log.push(`walk ${p.x}`);
        return Promise.resolve(o.walkFails ? { ok: false, reason: o.walkFails } : { ok: true });
      },
      fetch: (it, n) => {
        const take = Math.min(home[it] ?? 0, Math.max(0, n - (carried[it] ?? 0)));
        home[it] = (home[it] ?? 0) - take;
        carried[it] = (carried[it] ?? 0) + take;
        log.push(`fetch ${n} ${it}: ${take} from home`);
        return Promise.resolve({ carried: carried[it] ?? 0, fromHome: take });
      },
      carried: (it) => carried[it] ?? 0,
      station: () => undefined,
      open: () => Promise.resolve(o.window === undefined && 'window' in o ? undefined : (o.window ?? window())),
      trade: (w, offer, times): Promise<TradeRun> => {
        const run: TradeRun = { trades: 0, paid: {}, got: {}, stop: 'done', requests: 0, ms: 5 };
        for (let k = 0; k < times; k++) {
          if (o.refuse && offer.uses >= offer.maxUses) {
            run.stop = 'refused';
            break;
          }
          if ((carried[offer.buyA.name] ?? 0) < offer.buyA.count) {
            run.stop = 'no_payment';
            break;
          }
          carried[offer.buyA.name]! -= offer.buyA.count;
          carried[offer.sell.name] = (carried[offer.sell.name] ?? 0) + offer.sell.count;
          run.paid[offer.buyA.name] = (run.paid[offer.buyA.name] ?? 0) + offer.buyA.count;
          run.got[offer.sell.name] = (run.got[offer.sell.name] ?? 0) + offer.sell.count;
          run.trades++;
          offer.uses++;
        }
        log.push(`trade ${times} of ${offer.netId}`);
        void w;
        return Promise.resolve(run);
      },
      close: () => {
        log.push('close');
        return Promise.resolve();
      },
      cancel: () => undefined,
      now: () => (t += 100),
    };
    return { h, book, log, carried };
  }
  const progress = (): TradeProgress => ({ got: 0, emeralds: 0, read: [], doing: '' });
  const go = async (h: TradeHost, job: TradeJob) => {
    const p = progress();
    const o = await new TradeJobRunner(h).go(() => false, job, p);
    return { o, r: tradeResult(o, job), p };
  };

  it('!trades near reads each villager in view, remembers its offers and where it stands; !trades lists them with the age', async () => {
    const f = host();
    const { o, r } = await go(f.h, { kind: 'read', radius: 24 });
    expect(o.line).toBe('trades: read 1 of 1 villagers near me: !trades lists what they trade');
    expect(r).toMatchObject({ state: 'done', got: 1, wanted: 1 });
    expect(f.log).toEqual(['close']); // within reach: no walk
    const rec = f.book.get('-7')!;
    expect(rec).toMatchObject({ profession: 'farmer', level: 0, pos: { x: 1, y: 64, z: 0 } });
    expect(traderLines(rec, { x: 0, y: 64, z: 0 }, rec.readAt + 120_000)).toEqual(['farmer (novice), 1 block away, read 2 min ago: 20 wheat -> 1 emerald (16 left); 1 emerald -> 6 bread (16 left)']);
  });

  it('!trades near: a villager no short way reaches is skipped and the line says why and what to do (nav/nearway.ts)', async () => {
    // the wiring bounds each walk to a villager near the body (nearBlockBound) and hands an `unreachable` back in these words
    const why = nearWalkWhy({ reason: 'unreachable' }, 40);
    expect(why).toBe('no way of 40 blocks or less gets there: clear a way to it, or bring me closer');
    const f = host({ villagers: [{ id: '-7', runtimeId: 7n, feet: { x: 8, y: 64, z: 0 } }], walkFails: why });
    const { o } = await go(f.h, { kind: 'read', radius: 24 });
    expect(o.line).toBe('trades: read 0 of 1 villagers near me; 1 did not trade (no way of 40 blocks or less gets there: clear a way to it, or bring me closer): !trades lists what they trade');
  });

  it('a buy: done, with the emeralds carried; the uses kept in the book', async () => {
    const f = host({ carried: { emerald: 3 } });
    f.book.note(window(), { x: 1, y: 64, z: 0 }, undefined, 1);
    const { o, r } = await go(f.h, { kind: 'buy', item: 'bread', want: 12 });
    expect(r).toMatchObject({ state: 'done', got: 12, wanted: 12 });
    expect(o.line).toMatch(/^trade: bought 12 bread for 2 emeralds from a farmer \(novice\) in \d+\.\d s$/);
    expect(f.carried).toMatchObject({ emerald: 1, bread: 12 });
    expect(f.book.get('-7')!.offers[1]!.uses).toBe(2);
  });

  it('partly done: out of emeralds (none at home either), with what to do', async () => {
    const f = host({ carried: { emerald: 1 } });
    f.book.note(window(), { x: 1, y: 64, z: 0 }, undefined, 1);
    const { o, r } = await go(f.h, { kind: 'buy', item: 'bread', want: 12 });
    expect(r).toMatchObject({ state: 'partial', got: 6, wanted: 12 });
    expect(o.line).toBe('trade: bought 6 of 12 bread for 1 emerald: out of emerald (none left carried, in my boxes or in the chests I know): bring emerald, or get some with !trade sell <item>');
    expect(r.why).toBe('got 6 of 12 bread: out of emerald (none left carried, in my boxes or in the chests I know): bring emerald, or get some with !trade sell <item>');
    expect(f.log[0]).toBe('fetch 2 emerald: 0 from home');
  });

  it('the payment from home: the chests make up what is not carried', async () => {
    const f = host({ carried: { emerald: 0 }, home: { emerald: 5 } });
    f.book.note(window(), { x: 1, y: 64, z: 0 }, undefined, 1);
    const { r } = await go(f.h, { kind: 'buy', item: 'bread', want: 6 });
    expect(r).toMatchObject({ state: 'done', got: 6 });
    expect(f.log[0]).toBe('fetch 1 emerald: 1 from home');
  });

  it('failed: no emeralds at all; nobody sells it; the villager opens no window', async () => {
    const none = host();
    none.book.note(window(), { x: 1, y: 64, z: 0 }, undefined, 1);
    const a = await go(none.h, { kind: 'buy', item: 'bread', want: 6 });
    expect(a.r).toMatchObject({ state: 'failed', got: 0, wanted: 6 });
    expect(a.o.line).toBe('trade: bought no bread: out of emerald (none left carried, in my boxes or in the chests I know): bring emerald, or get some with !trade sell <item>');
    const nobody = host({ villagers: [] });
    const b = await go(nobody.h, { kind: 'buy', item: 'diamond', want: 1 });
    expect(b.r).toMatchObject({ state: 'failed' });
    expect(b.o.line).toBe('trade: no villager I know sells diamond: !trades lists what they trade, !trades near reads the ones near me');
    const shut = host({ carried: { emerald: 2 }, window: undefined });
    shut.book.note(window(), { x: 1, y: 64, z: 0 }, undefined, 1);
    const c = await go(shut.h, { kind: 'buy', item: 'bread', want: 6 });
    expect(c.r.state).toBe('failed');
    expect(c.o.line).toMatch(/^trade: the farmer \(novice\) did not open its trades/);
  });

  it('partly done: the villager has no more for now (its uses run out), and who else makes it', async () => {
    const f = host({ carried: { emerald: 10 }, window: window(15), refuse: true });
    f.book.note(window(15), { x: 1, y: 64, z: 0 }, undefined, 1);
    const { o, r } = await go(f.h, { kind: 'buy', item: 'bread', want: 12 });
    expect(r).toMatchObject({ state: 'partial', got: 6, wanted: 12 });
    expect(o.line).toBe('trade: bought 6 of 12 bread for 1 emerald: the farmer (novice) has no more of that trade for now (a villager restocks at its workstation, up to twice a day): !trade bread again later');
    expect(f.book.get('-7')!.offers[1]!.uses).toBe(16);
  });

  it('a sell: done; the price is whole trades', async () => {
    const f = host({ carried: { wheat: 45 } });
    f.book.note(window(), { x: 1, y: 64, z: 0 }, undefined, 1);
    const { o, r } = await go(f.h, { kind: 'sell', item: 'wheat', want: 40 });
    expect(r).toMatchObject({ state: 'done', got: 40, wanted: 40 });
    expect(o.line).toMatch(/^trade: sold 40 wheat for 2 emeralds to a farmer \(novice\) in /);
    expect(f.carried).toMatchObject({ wheat: 5, emerald: 2 });
  });

  it('a villager not in view: walked to where it was last seen; gone: failed with what to do', async () => {
    const f = host({ carried: { emerald: 2 }, villagers: [] });
    f.book.note(window(), { x: 30, y: 64, z: 0 }, undefined, 1);
    const { o, r } = await go(f.h, { kind: 'buy', item: 'bread', want: 6 });
    expect(f.log[0]).toBe('walk 30');
    expect(r.state).toBe('failed');
    expect(o.line).toMatch(/^trade: the farmer \(novice\) is not where I saw it .*: !trades near reads the villagers near me$/);
  });
});

describe('the book (a file per server)', () => {
  it('kept across a restart; the uses and the position follow; at most one record a villager', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bb-trades-'));
    try {
      const file = tradeBookFile({ 'no-config': true, server: 'x' }, { BEDROCKBOT_TRADES_DIR: dir });
      expect(file).toMatch(/[\\/]bb-trades-[^\\/]+[\\/][\w.-]+\.json$/);
      const a = new TradeBook(file);
      const w = parseUpdateTrade(FIXTURE)!;
      a.note(w, { x: 1, y: 64, z: 2 }, { x: 2, y: 64, z: 2 }, 1000);
      a.used(w.villager, 4990, 3);
      a.note(w, { x: 1, y: 64, z: 2 }, undefined, 2000); // read again: the station kept
      a.moved(w.villager, { x: 5, y: 64, z: 2 });
      const b = new TradeBook(file);
      expect(b.all()).toHaveLength(1);
      expect(b.get(w.villager)).toMatchObject({ profession: 'mason', station: { x: 2, y: 64, z: 2 }, pos: { x: 5, y: 64, z: 2 }, readAt: 2000 });
      expect(b.forget(w.villager)).toBe(true);
      expect(new TradeBook(file).all()).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('who may trade, and never a hit (decision 0162)', () => {
  it('!trades is everyone\'s (it reads the memory); !trades near and !trade are a member\'s', () => {
    expect(requiredRole('trades')).toBe('guest');
    expect(requiredRole('trades', ['home'])).toBe('guest');
    expect(requiredRole('trades', ['near'])).toBe('member');
    expect(requiredRole('trade', ['bread', '6'])).toBe('member');
    expect(GUEST_COMMANDS).toContain('trades');
    expect(queuedLineRefusal('!trade bread', 'guest')).toMatch(/^!trade: only the bot's owners and members may use it; you may use .*!trades/);
    expect(queuedLineRefusal('!trade sell wheat 20', 'member')).toBeUndefined();
    // the panel's preview says the same
    expect([allowed('guest', '!trades'), allowed('guest', '!trades near'), allowed('guest', '!trade bread'), allowed('member', '!trade bread')]).toEqual([true, false, false, true]);
    expect([readOnly('!trades'), readOnly('!trades home'), readOnly('!trades near'), readOnly('!trade bread')]).toEqual([true, true, false, false]);
  });

  it('a villager, a wandering trader or an iron golem is never a threat, even one that hits the bot; !kill refuses them', () => {
    for (const t of ['minecraft:villager_v2', 'villager', 'wandering_trader', 'iron_golem', 'villagers', 'iron golem']) expect([t, isProtected(t)]).toEqual([t, true]);
    expect(isProtected('zombie_villager_v2')).toBe(false);
    const golem = { runtimeId: 5n, uniqueId: 5n, type: 'minecraft:iron_golem', pos: { x: 1, y: 64, z: 0 } } as EntityInfo;
    const zombie = { ...golem, runtimeId: 6n, type: 'minecraft:zombie' };
    const mobs = { get: () => undefined, targetsUs: () => true, lastHitBy: { runtimeId: 5n, at: performance.now() } };
    expect(isThreat({ mobs } as never, golem)).toBe(false);
    expect(isThreat({ mobs } as never, zombie)).toBe(true);
    expect(KILL_PROTECTED).toBe('refused: I never attack villagers, wandering traders or iron golems');
  });
});
