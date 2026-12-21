// decision 0096, docs/dev/pve.md "Milk on hand": milk on hand for the `milkCure` rule, owner-only like every command:
//   !milk [n]       fill every empty bucket carried at the cows, mooshrooms and goats within 24 blocks, and stock up to
//                   milkKeep (or n) milk buckets: out of the carried boxes, the chests at home when the bot is there, a
//                   bucket crafted from 3 iron ingots with none anywhere (milkCraft); the reply says what it got
//   !milk far [n]   the same with the mobs within milkRange (default 24, up to 96) of the bot, in view or seen
//                   (the sightings are fed here from the entity tracker's removals), walked to by day, then home
//   !milk status    the counts (carried, in the boxes, at home), the mobs near, the chore, what the next pass would do
// Also wired here: the milk chore (autoMilk, default off; tasks/process/milk.ts), the trip readiness's milk step
// (tasks/pve.ts tripStocks: before a long trip, milk out of the boxes and the chests at home) and the `!status` part
// (`milk 1/2 (1 empty bucket)`). Registered by the afk task after the home logistics and the crafter (tasks/registry.ts).
import type { Vec3 } from '../connection/types.ts';
import { entityFeet } from '../skills/combat/hostiles.ts';
import { choreThreatOf, fightThreatDeps } from '../tasks/mend-threat.ts';
import { BabyTracker } from '../skills/food/finder.ts';
import { BUCKET, bucketCounts, candidateLine, homeChestReach, MILK, MILK_RADIUS, MILK_THREAT, Milker, type MilkStockInput } from '../skills/food/milk.ts';
import { closePenGates, PenDetector, type Pen } from '../skills/food/pen.ts';
import { canStepOver, enterPen, leavePen } from '../skills/food/cross.ts';
import { craftLine } from '../skills/craft/crafter.ts';
import { supplyOf } from '../skills/supply/supply.ts';
import { heldBySave } from '../skills/test/guard.ts';
import { respawnClaimed } from '../skills/test/recovery.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import type { TripStock } from '../tasks/process/readiness.ts';
import { MilkController, milkReply } from '../tasks/process/milk.ts';
import { craftControlOf } from './commands-craft.ts';
import { foodControllerOf, foodExtrasOf, isChoreTime, penCrossDeps } from './commands-food.ts';
import { homeAreaOf, homeControlOf } from './commands-home.ts';
import { END_LINE } from '../core/levels.ts'; // Track RF53: job end lines

export interface MilkCommandExtra {
  /** World clock (tasks/night.ts WorldClock): the chore runs by day. Unknown time counts as day. */
  clock?: { readonly time: number | undefined } | undefined;
}

const controllers = new WeakMap<object, MilkController>();

/** The milk controller of a task (tests, `!status`, the panel). */
export function milkControllerOf(task: object): MilkController | undefined {
  return controllers.get(task);
}

/** `1/2 (1 empty bucket)` for the `!status` line; undefined without the controller or with milkKeep 0 and no milk. */
export function milkStatusOf(task: object): string | undefined {
  try {
    return controllers.get(task)?.statusPart();
  } catch {
    return undefined;
  }
}

const MAX_MILK = 9;

export function registerMilkCommands(d: CommandDeps, extra: MilkCommandExtra = {}): MilkController | undefined {
  const { pve, world, mobility, processes } = d;
  if (!pve || !world || !mobility || !processes) {
    d.chat.register({ name: 'milk', help: '(needs walking)', run: ({ reply }) => reply(d.needsWalking('milk')) });
    return undefined;
  }
  const log = d.log;
  const task = d.task;
  // the food commands' pens and baby flags when they run (they do on the afk task), else our own
  const fx = (() => {
    const f = foodControllerOf(task);
    return f ? foodExtrasOf(f) : undefined;
  })();
  const ownBabies = fx ? undefined : new BabyTracker(d.conn);
  const babies = fx?.babies ?? ownBabies!;
  const pens = fx?.pens ?? new PenDetector({ blockAt: (p) => world.blockAt(p) });
  const penOf = (e: { type: string; pos: Vec3; username?: string }): Pen | undefined => pens.penAt(entityFeet(e));
  const penMove = penCrossDeps(d)!; // Track RF30: the step aside, the lure, the step over the fence
  const isDead = (rid: bigint): boolean => pve.mobs.get(rid)?.dead ?? false;
  // Track CT1: the mend chore's rule (tasks/mend-threat.ts choreThreat, by the fight's own tests): a hostile within
  // MILK_THREAT that can walk to the bot or shoot it, for the chore's start and for a milking under way (the milker asks it
  // at each cow and every 5 ticks of a far walk, from where the bot is then; a walker whose way is not known yet does not
  // end it). Before, any hostile within 16: drowned penned in water under the home floor held the chore off for good.
  const threat = choreThreatOf(fightThreatDeps(world, pve), () => mobility.loop.state.pos, MILK_THREAT);
  const cuts = (): string | undefined => {
    const t = threat();
    return t && !t.pending ? t.why : undefined;
  };
  const milker = new Milker({
    entities: () => world.entities,
    mover: pve.mover,
    loop: mobility.loop,
    inventory: world.inventory,
    hotbar: pve.hotbar,
    puller: pve.combat.puller,
    source: d.conn,
    isBaby: (rid) => babies.isBaby(rid),
    isDead,
    blockAt: (p) => world.blockAt(p),
    penOf,
    penAt: (p) => pens.penAt(p),
    leavePen: (pen, cancelled) => leavePen(penMove, pen, cancelled),
    enterPen: (pen, r, cancelled) => enterPen(penMove, pen, r, cancelled),
    canStep: (pen) => canStepOver(penMove, pen), // Track RF32: no gate wait when the step is possible (RF41: or the lure)
    closeGates: (pen, cancelled) => closePenGates(penMove, pen, cancelled),
    threat: cuts,
    isDay: () => isChoreTime(extra.clock?.time), // a walk beyond 24 blocks runs by day
    stopWalk: () => {
      if (pve.mover.nav.busy) pve.mover.cancel();
    },
    log,
  });
  // the milkable adults seen, where they were when they went out of view (`!milk far`)
  const offGone = world.entityTracker.onRemove((e) => milker.sightings.gone(e, babies.isBaby(e.runtimeId), isDead(e.runtimeId)));
  const loose = (name: string): number => world.inventory.slots.slice(0, 36).reduce((a, s) => a + (s?.name.replace(/^minecraft:/, '') === name ? s.count : 0), 0);
  const take = async (item: string, n: number, cancelled: () => boolean, home: boolean): Promise<{ got: number; why?: string | undefined; room?: string | undefined }> => {
    const s = supplyOf(task);
    if (!s) return { got: 0, why: 'no supply layer' };
    const before = s.loose(item);
    // a stack of k empty buckets turns into k milk buckets, k - 1 of them in new slots: a take from home with no
    // room for that unloads the stacks first (the withdrawal's room step)
    const spare = home && item === BUCKET ? Math.max(0, bucketCounts(world.inventory.slots).empty + n - 1) : 0;
    const r = await s.ensure(item, before + n, { cancelled, home, ...(spare > 0 ? { spare } : {}) });
    return { got: Math.max(0, r.loose - before), why: r.reason, ...(r.room ? { room: r.room } : {}) };
  };
  const controller = new MilkController({
    processes,
    settings: d.settings,
    milker,
    source: {
      input: (keep): MilkStockInput => {
        const c = bucketCounts(world.inventory.slots);
        const s = supplyOf(task);
        const hm = s?.available(MILK);
        const hb = s?.available(BUCKET);
        const cc = craftControlOf(task);
        // the chests at home within their radius of home, not only the logistics' 8 blocks (homeChestReach)
        const reach = homeChestReach(task.home?.get(), mobility.loop.state.pos, d.settings.get('homeChestRadius'));
        const atHome = (homeControlOf(task)?.logistics.atHome() ?? false) || reach.inReach;
        return {
          keep,
          milk: c.milk,
          empty: c.empty,
          boxedMilk: hm?.carried ?? 0,
          boxedEmpty: hb?.carried ?? 0,
          homeMilk: hm?.home ?? 0,
          homeEmpty: hb?.home ?? 0,
          atHome,
          ...(atHome ? {} : { homeWhy: reach.why }),
          iron: loose('iron_ingot'),
          craft: d.settings.get('milkCraft') && !!cc,
          table: loose('crafting_table') > 0 || (cc?.crafter.tablesAround().length ?? 0) > 0,
        };
      },
      fromBoxes: (item, n, cancelled) => take(item, n, cancelled, false),
      fromHome: (item, n, cancelled) => take(item, n, cancelled, true),
      craft: async (cancelled) => {
        const cc = craftControlOf(task);
        if (!cc) return { ok: false, line: 'no crafter' };
        const r = await cc.crafter.craft(BUCKET, 1, cancelled);
        return { ok: r.crafted > 0, line: craftLine(r) };
      },
    },
    position: () => mobility.loop.state.pos,
    home: () => task.home?.get(),
    homeArea: homeAreaOf(task), // Track RF23: the home area, every home chore's rule
    view: { position: () => (mobility.loop.state.ready ? mobility.loop.state.pos : undefined), isLoaded: (cx, cz) => world.isLoaded(cx, cz) },
    say: (line) => d.chat.say(line, { level: 'normal', topic: 'milk' }),
    inventory: world.inventory,
    isDay: () => isChoreTime(extra.clock?.time),
    threat,
    idle: () => !respawnClaimed(task) && !heldBySave(task, 'the milk chore'),
    cancel: () => {
      if (pve.mover.nav.busy) pve.mover.cancel();
      d.skills?.cancel();
    },
    afterJob: () => {
      if (task.home?.get()) void pve.returnHome('milk', { ifIdle: true, timeoutTicks: 6000 });
    },
    // the walk home inside the milk process (pve.returnHome queues the low-priority home process, which never
    // runs while this user process holds control: the job would wait on itself)
    goHome: async () => {
      const h = task.home?.get();
      if (!h) return { ok: false, reason: 'no home set' };
      const r = await pve.mover.goto({ type: 'block', p: h }, { timeoutTicks: 6000, closeDoors: true });
      return r.ok ? { ok: true } : { ok: false, reason: r.reason };
    },
    log,
  });
  controllers.set(task, controller);
  // the trip readiness (tasks/pve.ts TripPrep): milk out of the boxes and the chests at home before a long trip
  const tripStock: TripStock = {
    name: 'milk',
    needed: () => controller.tripNeeded(),
    run: async (alive) => {
      await controller.tripRun(alive);
    },
  };
  pve.addTripStock(tripStock); // one of the readiness's stock steps (the rockets' is the other)
  const stop = task.stop.bind(task);
  task.stop = () => {
    controller.dispose();
    offGone();
    ownBabies?.dispose();
    pve.removeTripStock(tripStock);
    stop();
  };

  d.chat.register({
    name: 'milk',
    help: `[far] [n] | status (fill the empty buckets I carry at a cow, mooshroom or goat within ${MILK_RADIUS} blocks, far: within milkRange by day, then home; keep milkKeep milk buckets: out of my boxes, the chests at home, a bucket crafted from 3 iron ingots; milk is drunk against a witch's poison)`,
    group: 'work',
    example: '!milk',
    auto: `a long trip first takes the milk buckets missing to milkKeep out of my boxes and the chests at home; with autoMilk on it also fills them at the cows within ${MILK_RADIUS} of home by day`,
    run: ({ reply, args }) => {
      const words = args.map((x) => x.toLowerCase());
      if (words[0] === 'status') {
        reply(controller.statusLine());
        return;
      }
      // `!milk far [n]` (or `!milk n far`): the mobs within milkRange, seen or in view, by day
      const far = words.includes('far');
      const rest = words.filter((x) => x !== 'far');
      const n = rest.length === 0 ? undefined : Number(rest[0]);
      if (rest.length > 1 || (n !== undefined && (!Number.isInteger(n) || n < 1 || n > MAX_MILK))) {
        reply(`usage: !milk [far] [n 1..${MAX_MILK}] | status`);
        return;
      }
      const c = bucketCounts(world.inventory.slots);
      const want = n ?? Math.max(controller.keep(), c.milk + c.empty);
      if (want <= c.milk) {
        reply(`milk: ${c.milk} milk bucket${c.milk === 1 ? '' : 's'} carried already (milkKeep ${controller.keep()})`);
        return;
      }
      let where = '';
      if (far) {
        if (!isChoreTime(extra.clock?.time)) {
          reply('milk: !milk far walks by day only (it is night)');
          return;
        }
        const look = controller.farLook();
        where = look.target ? `; the nearest within ${look.range}: ${candidateLine(look.target)}` : `; none known within ${look.range}${look.nearest ? ` (the nearest I know: ${candidateLine(look.nearest)})` : ''}`;
      }
      reply(`milk: ${c.milk} of ${want} carried, ${c.empty} empty bucket${c.empty === 1 ? '' : 's'}; getting ${want - c.milk}${where}${processes.paused ? ' (held: !resume)' : ''}`);
      void controller.milk(want, far).result.then((r) => reply(milkReply(r), END_LINE));
    },
  });
  return controller;
}
