// docs/trading.md "A Mending book for your gear", decision 0162 "Addendum: the Mending kit":
//   !mending status                  which gear has Mending (carried, worn, in my boxes, in the chests at home I know),
//                                    the Mending books I have, the ones librarians sell (cheapest first, with the age)
//   !mending <item>|slot <n>|all [extra]
//                                    Mending on the item: a Mending book I have, else one bought from the cheapest
//                                    librarian I know; applied at the nearest anvil within 48 blocks (walked to, never
//                                    placed); `extra` lets a book with more on it than Mending be spent
//   !mending stop
// A member's, but a slot is the owner's (chat/roles.ts). The anvil is the one `!repair` uses (its AnvilUser), the book is
// bought through the trade code (its runner: the walk, the payment from the supply layer, the trade), the items come out
// of the carried boxes and the chests at home through the supply layer. A carried box a build uses is never touched.
import { anvilDistance, ANVIL_REACH } from '../skills/items/anvil-use.ts';
import { isAnvil } from '../skills/items/anvil.ts';
import { resolveItemWord } from '../skills/items/catalog.ts';
import { bookOffers, booksOf, bookParts, ELYTRA_NAME, gearOf, gearParts, itemRefusal, type HomeChest } from '../skills/items/mending.ts';
import { supplyOf } from '../skills/supply/supply.ts';
import { maxDurability } from '../skills/survival/tools.ts';
import type { ArmourSlot } from '../skills/survival/armour.ts';
import { buildKindsOf } from '../tasks/process/build.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import { ANVIL_NEAR, MendingProcess, type MendingDeps, type MendingRequest } from '../tasks/process/mending.ts';
import { packLines } from '../tasks/process/repair.ts';
import type { TradeProgress } from '../tasks/process/trade.ts';
import type { Vec3 } from '../world/types.ts';
import { nearBlockBound, nearWalk } from '../skills/nav/nearway.ts';
import { homeControlOf } from './commands-home.ts';
import { repairControlOf } from './commands-repair.ts';
import { survivalKitOf } from './commands-survival.ts';
import { FRESH_MS, known, READ_RADIUS, tradeControllerOf } from './commands-trade.ts';
import { END_LINE } from '../core/levels.ts'; // Track RF53: job end lines

const USAGE = 'usage: !mending <item>|slot <0..35>|all [extra] | status | stop';

/** `!mending` arguments: the request, `status`, `stop`, or the reply that says what is wrong. */
export function parseMendingArgs(args: readonly string[]): MendingRequest | 'status' | 'stop' | { error: string } {
  const all = args.map((a) => a.toLowerCase().replace(/^minecraft:/, '')).filter(Boolean);
  const extra = all.includes('extra');
  const words = all.filter((w) => w !== 'extra');
  if (words.length === 0) return { error: USAGE };
  if (words.length === 1 && words[0] === 'status' && !extra) return 'status';
  if (words.length === 1 && words[0] === 'stop' && !extra) return 'stop';
  const x = extra ? { extra: true } : {};
  if (words.length === 1 && words[0] === 'all') return { target: { kind: 'all' }, ...x };
  if (words[0] === 'slot') {
    const n = Number(words[1]);
    if (words.length !== 2 || !/^\d{1,2}$/.test(words[1] ?? '') || n > 35) return { error: USAGE };
    return { target: { kind: 'slot', slot: n }, ...x };
  }
  const name = resolveItemWord(words.join('_'), (n) => maxDurability(n) !== undefined);
  const no = maxDurability(name) === undefined ? itemRefusal({ name, enchants: [], mending: false }) : undefined;
  if (no) return { error: `mending: ${no}` };
  return { target: { kind: 'item', name }, ...x };
}

export function registerMendingCommands(d: CommandDeps): void {
  const { pve, world, mobility, processes } = d;
  if (!pve || !world || !mobility || !processes) {
    d.chat.register({ name: 'mending', help: '(needs walking)', run: ({ reply }) => reply(d.needsWalking('mending')) });
    return;
  }
  const task = d.task;
  const inv = world.inventory;
  const pos = (): Vec3 => mobility.loop.state.pos;
  /** The carried boxes the bot may read and take from: the supply layer's (not the fireworks box), none a build uses. */
  const boxes = (): number[] => {
    const s = supplyOf(task);
    if (!s) return [];
    const b = buildKindsOf(task);
    return s
      .boxes()
      .filter((x) => !b.boxes.includes(x.name.replace(/^minecraft:/, '')) && !Object.keys(x.contents).some((k) => b.items.includes(k.replace(/^minecraft:/, ''))))
      .map((x) => x.slot);
  };
  const home = (): HomeChest[] => homeControlOf(task)?.logistics.records() ?? [];
  const trade = () => tradeControllerOf(task);
  const progress = (): TradeProgress => ({ got: 0, emeralds: 0, read: [], doing: 'starting' });
  const deps: MendingDeps = {
    inventory: inv,
    limits: () => ({ toolWearLimit: d.settings.get('toolWearLimit'), mendAt: d.settings.get('mendAt') }),
    boxes,
    home,
    traders: () => {
      const t = trade();
      return t ? known(t.host) : [];
    },
    unread: () => {
      const t = trade();
      if (!t) return false;
      const me = pos();
      const now = Date.now();
      return t.host.villagers().some((v) => Math.hypot(v.feet.x - me.x, v.feet.y - me.y, v.feet.z - me.z) <= READ_RADIUS && (t.host.book.get(v.id)?.readAt ?? 0) <= now - FRESH_MS);
    },
    readNear: async (cancelled) => {
      await trade()?.runner.go(cancelled, { kind: 'read', radius: READ_RADIUS }, progress());
    },
    buy: async (cancelled) => {
      const t = trade();
      if (!t) return { got: 0, emeralds: 0, line: 'trading is not ready' };
      const p = progress();
      const o = await t.runner.go(cancelled, { kind: 'buy', item: 'mending', want: 1 }, p);
      return { got: o.got, emeralds: p.emeralds, line: o.line };
    },
    have: (item) => {
      const a = supplyOf(task)?.available(item);
      return { loose: a?.loose ?? inv.count(item), boxes: a?.carried ?? 0, home: a?.home ?? 0 };
    },
    level: () => world.self.level,
    position: pos,
    takeFromBox: async (slot, name, inBox, cancelled) => {
      const s = supplyOf(task);
      return s ? s.takeFromBox(slot, name, inBox, { cancelled }) : { got: 0, why: 'no supply layer' };
    },
    fromHome: async (name, accept, rank, cancelled) => {
      const s = supplyOf(task);
      if (!s) return { got: 0, why: 'no supply layer' };
      const before = s.loose(name);
      const r = await s.ensure(name, before + 1, { home: true, boxes: false, cancelled, pick: { accept, rank } });
      return { got: Math.max(0, r.loose - before), why: r.reason };
    },
    anvils: (origin, radius) => world.find((b) => isAnvil(b.name), { origin: { x: Math.floor(origin.x), y: Math.floor(origin.y), z: Math.floor(origin.z) }, radius, max: 4 }).map((p) => ({ x: p.x, y: p.y, z: p.z })),
    blockName: (p) => world.blockAt(p)?.name,
    walkTo: async (p) => {
      const bound = nearBlockBound(pos(), p); // an anvil near the body: a near way only (nav/nearway.ts)
      return nearWalk(await mobility.skills.goto({ type: 'getToBlock', p, reach: ANVIL_REACH - 0.5 }, { allowBreak: false, timeoutTicks: 1200, ...bound }), bound.maxWay);
    },
    inReach: (p) => anvilDistance(pos(), p) <= ANVIL_REACH,
    anvil: {
      use: (at, u, predict) => {
        const a = repairControlOf(task)?.d.anvil;
        return a ? a.use(at, u, predict) : Promise.resolve({ ok: false, slot: u.input, reason: 'no_anvil' as const });
      },
      takeOff: (to, armour) => repairControlOf(task)?.d.anvil.takeOff(to, armour) ?? Promise.resolve(false),
    },
    wear: async (slot, from, item) => {
      const kit = survivalKitOf(task);
      if (!kit) return false;
      const worn = kit.armour.worn()[slot];
      return kit.armour.wear({ slot: slot as ArmourSlot, from, item, replaces: worn?.name ?? null });
    },
    elytraRenewal: () => {
      const r = repairControlOf(task);
      if (!r) return {};
      const m = r.preview({ item: ELYTRA_NAME, mode: 'membranes' });
      const c = r.preview({ item: ELYTRA_NAME, mode: 'combine' });
      return {
        ...(m?.ok && m.kind === 'material' ? { membranes: { units: m.units, cost: m.op.cost } } : {}),
        ...(c?.ok && c.kind === 'combine' ? { combine: { cost: c.op.cost } } : {}),
      };
    },
    cancel: () => {
      if (pve.mover.nav.busy) pve.mover.cancel();
      d.skills?.cancel();
    },
    log: d.log,
  };
  const statusLines = (): string[] => {
    const l = deps.limits();
    const b = boxes();
    const h = home();
    const gear = gearOf(inv, { ...l, boxes: b, home: h });
    const offers = bookOffers(deps.traders(), pos());
    const parts = [...gearParts(gear), ...bookParts(booksOf(inv, b, h), offers, Date.now())];
    const lv = world.self.level;
    const anvil = deps.anvils(pos(), ANVIL_NEAR)[0];
    parts.push(`${lv === undefined ? 'my level is not known yet' : `I am at level ${lv}`}; ${anvil ? `the nearest anvil at ${anvil.x} ${anvil.y} ${anvil.z}` : `no anvil within ${ANVIL_NEAR} blocks that I can see`}`);
    return packLines([`mending: ${parts[0]!}`, ...parts.slice(1)], 'mending: ');
  };
  let running: MendingProcess | undefined;

  d.chat.register({
    name: 'mending',
    help: '<item>|slot <0..35>|all [extra] | status | stop (put Mending on gear: a Mending book I have, else one bought from the cheapest librarian I know, at the nearest anvil; status: what has Mending, the books I have and those on offer)',
    tier: 'more',
    group: 'work',
    example: '!mending iron_pickaxe',
    run: ({ reply, args }) => {
      const p = parseMendingArgs(args);
      if (p === 'status') {
        for (const line of statusLines()) reply(line);
        return;
      }
      if (p === 'stop') {
        if (!running || running.done) reply('mending: nothing to stop');
        else {
          processes.stop(running, 'stopped');
          reply('mending: stopping');
        }
        return;
      }
      if ('error' in p) {
        reply(p.error);
        return;
      }
      if (processes.userProcesses().some((x) => x.name === 'mending')) {
        reply('mending: busy already (!mending stop ends it)');
        return;
      }
      const proc = processes.add(new MendingProcess(deps, p));
      running = proc;
      void proc.result.then((r) => {
        if (running === proc) running = undefined;
        reply(r.line, END_LINE);
      });
    },
  });
  d.log.info(`mending: !mending ready (anvils within ${ANVIL_NEAR} blocks; books from the trade book)`);
}
