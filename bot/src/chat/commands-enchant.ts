// Decision 0163, docs/enchanting-brewing.md: the enchanting table and the brewing stand, a member's like the other work:
//   !enchant <item>|slot <0..35> [best|cheap|<enchantment>] [at <waypoint>]
//                  the item at an enchanting table (the waypoint's, else the nearest within 48 blocks): the highest
//                  offer it can pay (best, the default), the cheapest, or the one naming the enchantment; says what it
//                  got and the table's power (its bookshelves). An enchanted item (Mending above all) goes on only when
//                  the owner names its slot
//   !enchant status  the nearest table and its power, the levels, the lapis
//   !brew <potion> [long|strong] [splash] [n] [at <waypoint>]
//                  n (default 3, at most 12) potions at a brewing stand: water bottles (filled at water), nether wart,
//                  the potion's ingredient, then redstone, glowstone dust or gunpowder; what is short said in one line
import { Brewer, STAND_REACH } from '../skills/brew/brewer.ts';
import { GLASS_BOTTLE, parseBrewArgs, POTION, POTION_LIST, WATER } from '../skills/brew/recipes.ts';
import { Enchanter, TABLE_REACH, type ScreenDeps } from '../skills/enchant/enchanter.ts';
import { ENCHANTING_TABLE, enchantIdOf, lapisCarried, powerText, tablePower, tableTakes, type EnchantAsk } from '../skills/enchant/table.ts';
import { surfaceSource } from '../skills/farm/water.ts';
import { anvilDistance } from '../skills/items/anvil-use.ts';
import { supplyOf } from '../skills/supply/supply.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import { BrewProcess, carriedPotions, type BrewDeps, type BrewJobRequest } from '../tasks/process/brew.ts';
import { EnchantProcess, TABLE_NEAR, type EnchantDeps, type EnchantRequest } from '../tasks/process/enchant.ts';
import type { Vec3 } from '../world/types.ts';
import { nearBlockBound, nearWalk } from '../skills/nav/nearway.ts';
import { waypointStoreOf } from './commands-nav.ts';
import { farmerOf } from './commands-farm.ts';
import { homeControlOf } from './commands-home.ts';
import { currentScope } from '../core/scope.ts';
import { END_LINE } from '../core/levels.ts'; // Track RF53: job end lines

/** Track ST1: the table's enchanter and its one-at-a-time chain, for the Silk Touch rolls (chat/commands-vault.ts). */
export interface EnchantControl {
  enchanter: Enchanter;
  serial<T>(fn: () => Promise<T>): Promise<T>;
}

const controls = new WeakMap<object, EnchantControl>();

/** The task's enchanter (undefined: `!enchant` is not wired: no walking). */
export function enchantControlOf(task: object): EnchantControl | undefined {
  return controls.get(task);
}

export interface EnchantCommandExtra {
  /** The shared container tracker (tasks/registry.ts): the table's and the stand's windows. */
  containers?: ScreenDeps['containers'] | undefined;
}

const ENCHANT_USAGE = 'usage: !enchant <item>|slot <0..35> [best|cheap|<enchantment>] [at <waypoint>] | status';
const BREW_USAGE = `usage: !brew <potion> [long|strong] [splash] [n] [at <waypoint>]; potions: ${POTION_LIST}`;
/** Water this near is used to fill glass bottles. */
const WATER_NEAR = 48;
/** Why no water bottle was filled: no slot for it (water bottles never stack). */
export const NO_BOTTLE_ROOM = 'no free inventory slot for a water bottle (they do not stack): make room (!drop <item>, or !unload at home), then brew again';

/**
 * Free slots `n` water bottles need: one each (they never stack), less one when the glass bottles carried are no more than
 * `n` (the last one fills in its own slot).
 */
export function bottleSlots(n: number, glass: number): number {
  return Math.max(0, glass <= n ? n - 1 : n);
}

/** The refusal before walking to the water when the inventory has no room for the bottles; undefined when it has. */
export function bottleRoomWhy(n: number, glass: number, free: number): string | undefined {
  const need = bottleSlots(n, glass);
  if (free >= need) return undefined;
  return `no room: water bottles do not stack, ${need} free slot${need === 1 ? ' is' : 's are'} needed and ${free === 0 ? 'none is' : `${free} ${free === 1 ? 'is' : 'are'}`} free; make room (!drop <item>, or !unload at home), then brew again`;
}

/** Why fewer water bottles were filled than wanted: the true reason first (no bottles, no room), else the water. */
export function fillWhy(glassLeft: number, room: boolean): string {
  if (glassLeft <= 0) return 'no glass bottles left';
  if (!room) return NO_BOTTLE_ROOM;
  return 'the water did not fill them';
}

/** `!enchant` arguments -> the request (without the role), `status`, or the reply that says what is wrong. */
export function parseEnchantArgs(args: readonly string[]): Omit<EnchantRequest, 'owner'> | 'status' | { error: string } {
  const words = args.map((a) => a.toLowerCase().replace(/^minecraft:/, ''));
  if (words.length === 1 && words[0] === 'status') return 'status';
  const atI = words.indexOf('at');
  const at = atI >= 0 ? words[atI + 1] : undefined;
  if (atI >= 0 && (!at || words.length > atI + 2)) return { error: ENCHANT_USAGE };
  const rest = atI >= 0 ? words.slice(0, atI) : words;
  let item: string | undefined;
  let slot: number | undefined;
  let i: number;
  if (rest[0] === 'slot') {
    const n = Number(rest[1]);
    if (rest[1] === undefined || !/^\d{1,2}$/.test(rest[1]) || n > 35) return { error: ENCHANT_USAGE };
    slot = n;
    i = 2;
  } else if (rest[0]) {
    item = rest[0];
    if (!tableTakes(item)) return { error: `enchant: the table does not enchant ${item.replace(/_/g, ' ')} (tools, weapons, armour and books); ${ENCHANT_USAGE}` };
    i = 1;
  } else return { error: ENCHANT_USAGE };
  const tail = rest.slice(i);
  let ask: EnchantAsk = { kind: 'best' };
  if (tail.length === 1 && (tail[0] === 'best' || tail[0] === 'cheap' || tail[0] === 'cheapest')) ask = { kind: tail[0] === 'best' ? 'best' : 'cheap' };
  else if (tail.length > 0) {
    const id = enchantIdOf(tail.join('_'));
    if (id === undefined) return { error: `enchant: ${tail.join(' ')} is no enchantment I know (best, cheap, or a name like efficiency, silk_touch, protection)` };
    ask = { kind: 'enchant', id };
  }
  return { ...(item ? { item } : {}), ...(slot !== undefined ? { slot } : {}), ask, ...(at ? { at } : {}) };
}

/** `!brew` arguments, `at <waypoint>` taken off first. */
export function parseBrewCommand(args: readonly string[]): BrewJobRequest | { error: string } {
  const words = args.map((a) => a.toLowerCase());
  const atI = words.indexOf('at');
  const at = atI >= 0 ? words[atI + 1] : undefined;
  if (atI >= 0 && (!at || words.length > atI + 2)) return { error: BREW_USAGE };
  const r = parseBrewArgs(atI >= 0 ? words.slice(0, atI) : words);
  if ('error' in r) return { error: `brew: ${r.error}` };
  return { ...r, ...(at ? { at } : {}) };
}

export function registerEnchantCommands(d: CommandDeps, extra: EnchantCommandExtra = {}): void {
  const { pve, world, mobility, processes } = d;
  const containers = extra.containers;
  if (!pve || !world || !mobility || !processes || !containers) {
    for (const name of ['enchant', 'brew']) d.chat.register({ name, help: '(needs walking)', run: ({ reply }) => reply(d.needsWalking(name)) });
    return;
  }
  const task = d.task;
  const log = d.log;
  const inv = world.inventory;
  const screen: ScreenDeps = {
    source: d.conn,
    loop: mobility.loop,
    world: { blockAt: (p) => world.blockAt(p), chunks: world.chunks, inventory: inv, self: world.self },
    containers,
    hotbar: pve.hotbar,
    log,
  };
  const enchanter = new Enchanter(screen);
  const brewer = new Brewer(screen);
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  };
  controls.set(task, { enchanter, serial });
  const homeInReach = (): boolean => homeControlOf(task)?.logistics.inReach().inReach ?? false;
  const find = (name: string, origin: Vec3, radius: number): Vec3[] => world.find((b) => b.name === name, { origin: { x: Math.floor(origin.x), y: Math.floor(origin.y), z: Math.floor(origin.z) }, radius, max: 4 }).map((p) => ({ x: p.x, y: p.y, z: p.z }));
  const common = {
    inventory: inv,
    position: () => mobility.loop.state.pos,
    find,
    waypoint: (name: string): Vec3 | undefined => {
      const w = waypointStoreOf(task)?.get(name);
      // a waypoint without a height: the bot's own (the table is looked for 8 blocks round it)
      return w ? { x: w.x, y: w.y ?? Math.floor(mobility.loop.state.pos.y), z: w.z } : undefined;
    },
    available: (name: string) => {
      const a = supplyOf(task)?.available(name);
      return { loose: a?.loose ?? inv.count(name), boxes: a?.carried ?? 0, home: a?.home ?? 0, homeInReach: (a?.home ?? 0) > 0 && homeInReach() };
    },
    fetch: async (name: string, n: number, o: { cancelled: () => boolean; home: boolean }) => {
      const s = supplyOf(task);
      if (!s) return { loose: inv.count(name), why: 'no supply layer' };
      const r = await s.ensure(name, n, { cancelled: o.cancelled, home: o.home && homeInReach() });
      return { loose: r.loose, why: r.reason };
    },
    walkTo: async (p: Vec3, reach: number) => {
      // a table, a stand or water near the body: a near way only (nav/nearway.ts)
      const bound = nearBlockBound(mobility.loop.state.pos, p);
      return nearWalk(await mobility.skills.goto({ type: 'getToBlock', p, reach }, { allowBreak: false, timeoutTicks: 1200, ...bound }), bound.maxWay);
    },
    inReach: (p: Vec3, reach: number) => anvilDistance(mobility.loop.state.pos, p) <= reach,
    cancel: () => {
      if (pve.mover.nav.busy) pve.mover.cancel();
      d.skills?.cancel();
    },
    log,
  };
  const enchantDeps: EnchantDeps = { ...common, level: () => world.self.level, power: (at) => tablePower((p) => world.blockAt(p), at), enchanter, reach: TABLE_REACH };
  const brewDeps: BrewDeps = {
    ...common,
    brewer,
    reach: STAND_REACH,
    fillBottles: async (n, cancelled) => {
      const clicker = farmerOf(d.chat)?.clicker;
      if (!clicker) return { filled: 0, why: 'I cannot use items on blocks here' };
      // a water bottle never stacks: each one filled needs a free slot, unless it is the last glass bottle (it fills in its own
      // slot). With no room the server drops it (the Realm 2026-12-01: 3 filled, 1 on the ground, `no glass bottles left`).
      const room = (): boolean => inv.freeSlots().length > 0 || inv.count(GLASS_BOTTLE) === 1;
      const roomWhy = bottleRoomWhy(n, inv.count(GLASS_BOTTLE), inv.freeSlots().length); // before the walk to the water
      if (roomWhy) return { filled: 0, why: roomWhy };
      const here = mobility.loop.state.pos;
      const water = world.find(surfaceSource((p) => world.blockAt(p)), { origin: { x: Math.floor(here.x), y: Math.floor(here.y), z: Math.floor(here.z) }, radius: WATER_NEAR, max: 4 })[0];
      if (!water) return { filled: 0, why: `no water within ${WATER_NEAR} blocks that I can see: bring water bottles, or bring me near water` };
      const w = { x: water.x, y: water.y, z: water.z };
      if (anvilDistance(mobility.loop.state.pos, w) > 4) {
        const walk = await common.walkTo(w, 3.5);
        if (!walk.ok) return { filled: 0, why: `could not get to the water at ${w.x} ${w.y} ${w.z}: ${walk.why}` };
      }
      const full = (): number => carriedPotions(inv.slots, POTION, WATER);
      const start = full();
      for (let tries = 0; tries < n * 2 && full() - start < n && !cancelled(); tries++) {
        if (inv.count(GLASS_BOTTLE) <= 0 || !room()) break;
        const before = full();
        // the water stays as it is: the answer is the inventory (a glass bottle less, a water bottle more)
        await clicker.useOn(w, GLASS_BOTTLE, { timeoutTicks: 2, keepsBlock: true });
        for (let i = 0; i < 20 && full() === before; i++) await mobility.loop.waitTicks(1);
      }
      const filled = full() - start;
      return filled < n ? { filled, why: fillWhy(inv.count(GLASS_BOTTLE), room()) } : { filled };
    },
  };
  const stop = task.stop.bind(task);
  task.stop = () => {
    enchanter.dispose();
    brewer.dispose();
    stop();
  };
  const owner = (sender: Parameters<typeof d.chat.roleOf>[0]): boolean => (currentScope()?.role ?? d.chat.roleOf(sender)) === 'owner';

  d.chat.register({
    name: 'enchant',
    help: '<item>|slot <0..35> [best|cheap|<enchantment>] [at <waypoint>] | status (enchant an item at an enchanting table: the best offer my levels pay, the cheapest, or the one with that enchantment; says the table power from its bookshelves; never an enchanted item unless the owner names its slot)',
    group: 'work',
    example: '!enchant diamond_pickaxe best',
    run: ({ reply, args, sender }) => {
      const p = parseEnchantArgs(args);
      if (p === 'status') {
        const here = mobility.loop.state.pos;
        const t = find(ENCHANTING_TABLE, here, TABLE_NEAR)[0];
        const tbl = t ? `the table at ${t.x} ${t.y} ${t.z}, ${powerText(tablePower((q) => world.blockAt(q), t))}` : `no enchanting table within ${TABLE_NEAR} blocks that I can see`;
        reply(`enchant: ${tbl}; level ${world.self.level ?? '?'}; ${lapisCarried(inv.slots)} lapis carried`);
        return;
      }
      if ('error' in p) {
        reply(p.error);
        return;
      }
      if (processes.userProcesses().some((x) => x.name === 'enchant')) {
        reply('enchant: busy already (!stop ends it)');
        return;
      }
      const proc = processes.add(new EnchantProcess(enchantDeps, { ...p, owner: owner(sender) }, serial));
      void proc.result.then((r) => reply(r.line, END_LINE));
    },
  });

  d.chat.register({
    name: 'brew',
    help: `<potion> [long|strong] [splash] [n] [at <waypoint>] (brew n potions, 3 by default, at a brewing stand: ${POTION_LIST}; fills water bottles at water and takes the ingredients from my inventory, my boxes or the chests at home)`,
    group: 'work',
    example: '!brew healing 3',
    run: ({ reply, args }) => {
      if (args.length === 0) {
        reply(BREW_USAGE);
        return;
      }
      const r = parseBrewCommand(args);
      if ('error' in r) {
        reply(r.error);
        return;
      }
      if (processes.userProcesses().some((x) => x.name === 'brew')) {
        reply('brew: busy already (!stop ends it)');
        return;
      }
      const proc = processes.add(new BrewProcess(brewDeps, r, serial));
      void proc.result.then((x) => reply(x.line, END_LINE));
    },
  });
}
