// decision 0121, docs/dev/flight-kit.md "Renewing an elytra at an anvil": an item renewed at an anvil, owner-only
// like every command:
//   !repair [elytra|<item>] [membranes|combine] [anyway] [last]
//                     the elytra at hand (on the back, else the one the kit puts on) or the most worn carried <item>, at an
//                     anvil within 24 blocks (walked to; never placed): its repair material (phantom membranes) out of the
//                     inventory, the carried boxes or the chests at home in reach, else a second one combined; the levels
//                     and the cost checked before it pays, and the item's last renewal (after it every operation would be
//                     too expensive) only with `last`; a worn elytra goes on again afterwards; Track K11: a Mending piece
//                     above half is refused with what mends it unless `anyway` (a renewal's penalty lasts); decision 0121
//                     addendum 6: a Mending elytra autoMend or mendOnTheWay keeps up too
//   !repair status    the elytra's uses, its prior-work penalty and the renewals left, the membranes, the levels, the anvil,
//                     the chore
// Also wired here: the renewal chore (autoRepair, default off, its goal row) and the takeoff's hint (repairHintFor:
// chat/commands-fly.ts offers `!repair` when an elytra refuses a trip). Registered by the afk task after the elytra.
// Track K9 (decision 0121 addendum): upkeepFor, the upkeep decision by time a build asks at its start and at each fetch
// round at home (tasks/process/repair.ts RepairController.upkeep).
// Track K10 (decision 0121 addendum 2): `!repair` from wherever the bot is (RepairController.fromAnywhere): the means in
// the chests at home (boxed too) and the anvil by home make the trip home first, said with its price; the trip is
// pve.walk (flown when the kit covers it).
import { isAnvil } from '../skills/items/anvil.ts';
import { ANVIL_REACH, anvilDistance, AnvilUser } from '../skills/items/anvil-use.ts';
import { ELYTRA, type ElytraNeed } from '../skills/supply/elytra.ts';
import { supplyOf } from '../skills/supply/supply.ts';
import { maxDurability } from '../skills/survival/tools.ts';
import { heldBySave } from '../skills/test/guard.ts';
import { respawnClaimed } from '../skills/test/recovery.ts';
import { registerGoal } from '../tasks/goals.ts';
import { choreThreatOf, fightThreatDeps, type HoldThreatDeps } from '../tasks/mend-threat.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import { ANVIL_NEAR, REPAIR_THREAT, RepairController, repairLines, type RepairAsk, type RepairMode, type UpkeepDone, type UpkeepUse } from '../tasks/process/repair.ts';
import type { Vec3 } from '../world/types.ts';
import { nearBlockBound, nearWalk } from '../skills/nav/nearway.ts';
import { craftControlOf } from './commands-craft.ts';
import { elytraControlOf } from './commands-elytra.ts';
import { isChoreTime } from './commands-food.ts';
import { homeAreaOf, homeControlOf } from './commands-home.ts';
import { survivalKitOf } from './commands-survival.ts';
import { END_LINE } from '../core/levels.ts'; // Track RF53: job end lines

export interface RepairCommandExtra {
  /** The shared container tracker (tasks/registry.ts): the anvil's window. */
  containers?: ConstructorParameters<typeof AnvilUser>[0]['containers'] | undefined;
  /** World clock (tasks/night.ts WorldClock): the chore runs by day. Unknown time counts as day. */
  clock?: { readonly time: number | undefined } | undefined;
}

const controllers = new WeakMap<object, RepairController>();

/** The repair controller of a task (tests, the takeoff's hint). */
export function repairControlOf(task: object | undefined): RepairController | undefined {
  return task ? controllers.get(task) : undefined;
}

/** The takeoff's refusal tail for the elytra (chat/commands-fly.ts): `; !repair renews it at an anvil (...)` or ''. */
export function repairHintFor(task: object | undefined, need: ElytraNeed): string {
  return repairControlOf(task)?.tripHint(need) ?? '';
}

/** Track K9: the upkeep decision of a task (chat/commands-build.ts); undefined without the repair controller. */
export function upkeepFor(task: object | undefined, use: UpkeepUse, cancelled: () => boolean): Promise<UpkeepDone | undefined> {
  const c = repairControlOf(task);
  return c ? c.upkeep(use, cancelled) : Promise.resolve(undefined);
}

const USAGE = 'usage: !repair [elytra|<item>] [membranes|combine] [anyway] [last] | status';

/** `!repair` arguments: the item (default elytra), the mode, `anyway` (Track K11), `last`; `{ error }` (the reply) when they do not parse. */
export function parseRepairArgs(args: readonly string[]): RepairAsk | 'status' | { error: string } {
  const words = args.map((a) => a.toLowerCase());
  if (words.length === 1 && words[0] === 'status') return 'status';
  let item: string | undefined;
  let mode: RepairMode | undefined;
  let last = false;
  let anyway = false;
  for (const w of words) {
    if (w === 'membranes' || w === 'membrane' || w === 'material' || w === 'phantom_membrane') mode = 'membranes';
    else if (w === 'combine') mode = 'combine';
    else if (w === 'last') last = true;
    else if (w === 'anyway') anyway = true;
    else if (item === undefined) {
      const name = w.replace(/^minecraft:/, '');
      if (maxDurability(name) === undefined) return { error: `repair: ${name} has no uses to renew; ${USAGE}` };
      item = name;
    } else return { error: USAGE };
  }
  return { item: item ?? ELYTRA, ...(mode ? { mode } : {}), ...(anyway ? { anyway: true } : {}), ...(last ? { last: true } : {}) };
}

export function registerRepairCommands(d: CommandDeps, extra: RepairCommandExtra = {}): RepairController | undefined {
  const { pve, world, mobility, processes } = d;
  const containers = extra.containers;
  if (!pve || !world || !mobility || !processes || !containers) {
    d.chat.register({ name: 'repair', help: '(needs walking)', run: ({ reply }) => reply(d.needsWalking('repair')) });
    return undefined;
  }
  const log = d.log;
  const task = d.task;
  const inv = world.inventory;
  const anvil = new AnvilUser({
    source: d.conn,
    loop: mobility.loop,
    world: { blockAt: (p) => world.blockAt(p), chunks: world.chunks, inventory: inv, self: world.self },
    containers,
    hotbar: pve.hotbar,
    // the survival kit's requests, looked up when used (the inventory screen for a worn elytra taken off)
    screen: {
      send: (actions, timeoutTicks) => survivalKitOf(task)?.requests.send(actions, timeoutTicks) ?? Promise.resolve({ status: 'timeout' as const, request_id: 0 }),
      withScreen: <T>(fn: () => Promise<T>) => survivalKitOf(task)?.requests.withScreen(fn) ?? Promise.resolve({ ok: false as const, reason: 'no_inventory_window' as const }),
    },
    log,
  });
  // Track RP1 (RC22 F1): the mend chore's rule (tasks/mend-threat.ts choreThreat, by the fight's own tests: its mob
  // tracker, the planner's grid for lines, the guard's path probes): a hostile within REPAIR_THREAT that can walk to the
  // bot, or shoot it with a line. Before, any hostile within 16: drowned penned in water under the home floor kept the
  // chore off for good and cut a pass short of the chest.
  const threatDeps: HoldThreatDeps = fightThreatDeps(world, pve);
  const homeInReach = (): boolean => homeControlOf(task)?.logistics.inReach().inReach ?? false;
  const controller = new RepairController({
    processes,
    settings: d.settings,
    inventory: inv,
    elytra: () => elytraControlOf(task)?.d.source.state(),
    level: () => world.self.level,
    position: () => mobility.loop.state.pos,
    home: () => task.home?.get(),
    homeArea: homeAreaOf(task), // Track RF23: the home area, every home chore's rule
    anvils: (origin: Vec3, radius: number) => world.find((b) => isAnvil(b.name), { origin, radius, max: 8 }).map((p) => ({ x: p.x, y: p.y, z: p.z })),
    available: (names) => {
      const s = supplyOf(task);
      const a = s?.available(names);
      return { loose: a?.loose ?? 0, boxes: a?.carried ?? 0, home: a?.home ?? 0, homeInReach: (a?.home ?? 0) > 0 && homeInReach() };
    },
    fetch: async (names, n, o) => {
      const s = supplyOf(task);
      if (!s) return { loose: 0, why: 'no supply layer' };
      const r = await s.ensure(names, n, { cancelled: o.cancelled, home: o.home && homeInReach() });
      return { loose: r.loose, why: r.reason };
    },
    elytraFromBox: async (slot, inBox, cancelled) => {
      const src = elytraControlOf(task)?.d.source;
      return src ? src.fromBox(slot, inBox, cancelled) : { got: 0, why: 'no elytra controller' };
    },
    elytraFromHome: async (rank, cancelled) => {
      const src = elytraControlOf(task)?.d.source;
      return src ? src.fromHome({ accept: () => true, rank }, cancelled) : { got: 0, why: 'no elytra controller' };
    },
    // decision 0121 addendum 6: the spare pass's spare out of the chests at home (the one whose wear it read), and the
    // grid join of two plain spares (Crafter.combine, the grid's repair recipe)
    spareFromHome: async (accept, cancelled) => {
      const src = elytraControlOf(task)?.d.source;
      return src ? src.fromHome({ accept, rank: () => 0 }, cancelled) : { got: 0, why: 'no elytra controller' };
    },
    gridJoin: async (a, b) => {
      const crafter = craftControlOf(task)?.crafter;
      if (!crafter) return { ok: false, why: 'no crafter' };
      const r = await crafter.combine(a, b);
      return r.ok ? { ok: true } : { ok: false, why: r.reason };
    },
    // Track K10: `!repair` from anywhere: where home is against the bot, and the trip home the way `!goto` goes
    homeInReach,
    // every column within `r` loaded and its ground known: far off a server keeps some columns of a place and not others
    // (an anvil 4 blocks from home in the next column was not there), and sends some with no sections (all air)
    loaded: (p, r) => {
      const y = Math.floor(p.y) - 1;
      for (let cx = Math.floor((p.x - r) / 16); cx <= Math.floor((p.x + r) / 16); cx++) {
        for (let cz = Math.floor((p.z - r) / 16); cz <= Math.floor((p.z + r) / 16); cz++) {
          // (the column's cell nearest to p: a column the circle only grazes counts too)
          const x = Math.min(Math.max(Math.floor(p.x), cx * 16), cx * 16 + 15);
          const z = Math.min(Math.max(Math.floor(p.z), cz * 16), cz * 16 + 15);
          if (Math.hypot(x + 0.5 - p.x, z + 0.5 - p.z) > r + 1) continue;
          // (ground within 16 below home's floor: a column sent with no sections reads air all the way down)
          let ground = false;
          for (let dy = 0; dy < 16 && !ground; dy++) {
            const g = world.blockAt({ x, y: y - dy, z });
            if (g === undefined) return false;
            ground = g.name !== 'air';
          }
          if (!ground) return false;
        }
      }
      return true;
    },
    travel: async (to, why) => {
      const goal = { x: Math.floor(to.x), y: Math.floor(to.y), z: Math.floor(to.z) };
      // (commands-fly.ts wraps pve.walk: flown when autoFly, the kit and the distance allow; else walked)
      const r = await pve.walk({ type: 'block', p: goal }, { timeoutTicks: 6000 }, `walking home for ${why}`);
      if (r.ok) return { ok: true };
      const interrupted = /^(stopped|interrupted|replaced|cancelled)/.test(r.reason);
      return { ok: homeInReach(), why: r.reason, ...(interrupted ? { interrupted } : {}) };
    },
    walkTo: async (p) => {
      const bound = nearBlockBound(mobility.loop.state.pos, p); // an anvil near the body: a near way only (nav/nearway.ts)
      return nearWalk(await mobility.skills.goto({ type: 'getToBlock', p, reach: ANVIL_REACH - 0.5 }, { allowBreak: false, timeoutTicks: 1200, ...bound }), bound.maxWay);
    },
    inReach: (p) => anvilDistance(mobility.loop.state.pos, p) <= ANVIL_REACH,
    anvil,
    wear: async (from) => {
      const kit = survivalKitOf(task);
      if (!kit) return { ok: false, reason: 'no survival kit' };
      const worn = kit.armour.worn()[1];
      const ok = await kit.armour.wear({ slot: 1, from, item: ELYTRA, replaces: worn?.name ?? null });
      return ok ? { ok } : { ok, reason: kit.armour.busy ? 'the armour is busy' : 'the item stack request was refused' };
    },
    isDay: () => isChoreTime(extra.clock?.time),
    threat: choreThreatOf(threatDeps, () => mobility.loop.state.pos, REPAIR_THREAT),
    cancel: () => {
      if (pve.mover.nav.busy) pve.mover.cancel();
      d.skills?.cancel();
    },
    idle: () => !respawnClaimed(task) && !heldBySave(task, 'the repair chore'),
    afterJob: () => {
      if (task.home?.get()) void pve.returnHome('repair', { ifIdle: true, timeoutTicks: 6000 });
    },
    say: (line) => d.chat.say(line, { level: 'quiet', topic: 'repair' }), // Track K9: the chore's one line when only an anvil is missing: a request to the owner, so quiet (the public chat shows a chore's lines at quiet only)
    // Track K9: carry or park: set-aside Mending pieces into the home chests in a fetch round (none owed to a chest)
    park: async (slots, cancelled) => {
      const hc = homeControlOf(task);
      if (!hc) return { parked: {}, reason: 'no home logistics' };
      const owed = hc.logistics.owedSlots();
      const r = await hc.logistics.park(cancelled, slots.filter((i) => !owed.has(i)));
      const parked: Record<string, number> = {};
      for (const m of r.moved) parked[m.name] = (parked[m.name] ?? 0) + m.count;
      return { parked, reason: r.reason };
    },
    log,
  });
  controllers.set(task, controller);
  registerGoal(task, { id: 'repair', label: 'elytra renewal', setting: 'autoRepair', process: controller.chore.name, target: () => `a low elytra renewed with phantom membranes at an anvil within ${ANVIL_NEAR} blocks of home (one with Mending only when nothing mends it); in a build, what saves it time` });
  const stop = task.stop.bind(task);
  task.stop = () => {
    controller.dispose();
    anvil.dispose();
    controllers.delete(task);
    stop();
  };

  d.chat.register({
    name: 'repair',
    help: '[elytra|<item>] [membranes|combine] [anyway] [last] | status (renew a worn elytra at an anvil near me or by home, going home first when the membranes or the anvil are there: phantom membranes, else a second elytra combined; checks the levels and the cost first; a Mending one above half, or one autoMend keeps up, is mended instead unless anyway, the last renewal only with last)',
    group: 'work',
    example: '!repair elytra membranes',
    auto: 'with autoRepair on I renew a low elytra with phantom membranes at an anvil near home by day (a Mending one when that is quicker than experience), and in a build whatever saves it time: the elytra for its trips, set-aside pickaxes for its digs',
    run: ({ reply, args }) => {
      const ask = parseRepairArgs(args);
      if (ask === 'status') {
        for (const line of controller.statusLines()) reply(line);
        return;
      }
      if ('error' in ask) {
        reply(ask.error);
        return;
      }
      if (processes.userProcesses().some((p) => p.name === 'repair') || controller.traveling) {
        reply('repair: busy already (!stop ends it)');
        return;
      }
      // Track RF23 (RC23 F2): a plain refusal (no such piece, none left, a Mending piece mended rather than renewed:
      // mendFirstWhy) is said before any process starts; before, a `repair` process started, cut the home chest scan and
      // left `job repair failed` as an away note
      const no = controller.refusal(ask);
      if (no) {
        for (const line of repairLines(no)) reply(line);
        return;
      }
      // Track K10: from wherever the bot is: the trip home first when the means or the anvil are there (said with its price)
      void controller.fromAnywhere(ask, (line) => reply(line)).then((r) => {
        for (const line of repairLines(r)) reply(line, END_LINE);
      });
    },
  });
  return controller;
}
