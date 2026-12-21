// Food chat commands (docs/food.md), owner-only like every command:
//   !food [n]        hunt passive food mobs (cow, pig, sheep, chicken, rabbit, mooshroom) within 48
//                    blocks until n food items (default 8, 1..64) were picked up or none is left
//                    (never below `foodLeave` adults of a kind), then cook them when a furnace or smoker
//                    is within 16 blocks of home and fuel is carried
//   !food status     what the automatic chore sees (food points carried, foodMin, day, backoff)
//   !cook            walk to the furnace / smoker near home and cook every raw food carried
// Both run as user processes (!stop ends them; guard, flee and night pre-empt them). The automatic
// chore (settings autoFood, foodMin, foodLeave) is wired here too. Registered by the afk task
// (tasks/registry.ts, one line). Without walking every command answers `<cmd> needs a task that can walk`.
//
// food v2, docs/food.md: 
//   !food [n] pen    the same, and animals inside pens may be taken too (never below 2 adults of a kind)
//   !food herds      the remembered herds within 200 blocks
//   !breed [type] [n] feed n pairs (default 1) of adult cows / sheep / mooshrooms (wheat), pigs (carrot,
//                    potato, beetroot), chickens (seeds), rabbits (dandelion, carrot) within 16 blocks
// The herd memory observes the entity tracker once a second; the breeding chore (settings autoBreed,
// chorePen) is wired here too.
import type { Vec3 } from '../connection/types.ts';
import { provide } from '../core/services.ts';
import { plural, strip } from '../core/style.ts';
import { BabyTracker, foodKindOf, FOOD_ANIMALS, inventoryFoodPoints, rawFoodCounts } from '../skills/food/finder.ts';
import { resolveItemWord, splitItemCount } from '../skills/items/catalog.ts';
import { Breeder, BREED_FOOD, breedCheck, breedDetails, breedItemCount, kindPlural, penCentre, PullUndo, type BreedCheck, type BreedResult } from '../skills/food/breed.ts';
import { countsLine, HerdMemory, HERD_RANGE } from '../skills/food/herds.ts';
import { closePenGates, PEN_KEEP, PenDetector, penNear, type Pen } from '../skills/food/pen.ts';
import type { EntityInfo } from '../world/types.ts';
import { canStepOver, crossAfter, enterPen, leavePen, type PenCrossDeps } from '../skills/food/cross.ts';
import type { SkillResult } from '../skills/types.ts';
import { penAnimal, TEMPT_ITEMS, withinFence } from '../skills/food/gate.ts';
import { probePath } from '../skills/home/reach.ts';
import { foodItemCount } from '../skills/food/finder.ts';
import { entityFeet } from '../skills/combat/hostiles.ts';
import { Cooker, drainLine, type CookContainers, type CookResult } from '../skills/food/cook.ts';
import { Hunter } from '../skills/food/hunter.ts';
import { BOX_FOODS, FOODS } from '../skills/survival/eat.ts';
import { FoodStockProcess, setFoodStock } from '../tasks/process/food-stock.ts';
import { supplyOf } from '../skills/supply/supply.ts';
import { saveGuardOf } from '../skills/test/guard.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import { BREED_PERIOD_MS, BREED_RADIUS, BREED_TARGET, COOK_NEAR, DEFAULT_FOOD_ITEMS, FOOD_CHORE, FOOD_RADIUS, FoodController, HOME_RETURN_NEAR, noPenLine, parseChorePen, type FoodJobResult } from '../tasks/process/food.ts';
import { settingsMover } from '../tasks/process/goto.ts';
import { isNight } from '../tasks/night.ts';
import { JOB_HOME_MAX } from '../tasks/pve.ts'; // Track RF62: `!cook` with home farther than a walk home goes
import { NightProcess } from '../tasks/process/night.ts';
import { buildNeedOf } from '../tasks/process/build.ts';
import { sheepForBed } from '../skills/survival/bed-place.ts';
import { END_LINE } from '../core/levels.ts'; // Track RF53: job end lines

export interface FoodCommandExtra {
  /** The afk task's Containers (world/containers.ts); without it `!cook` cannot open a furnace. */
  containers?: CookContainers | undefined;
  /** World clock (tasks/night.ts WorldClock): the chore runs by day. Unknown time counts as day. */
  clock?: { readonly time: number | undefined } | undefined;
}

/** The chore starts between dawn (23000) and 11500 (it pauses from then to the next dawn). */
export const CHORE_END = 11500;
export const CHORE_START = 23000;
const MAX_FOOD = 64;

export function isChoreTime(time: number | undefined): boolean {
  return time === undefined || !isNight(time, CHORE_END, CHORE_START);
}

/** Track RF30: the probe of the step aside's place and the lure's (a short walk inside a pen or by its fence). */
export const PEN_PROBE_NODES = 4000;
export const PEN_PROBE_MS = 200;
export const PEN_PROBE_WAY = 16;
/** Track RF30: a real need to leave a pen through a crowded gate: food at or under this with none carried, health at or under PEN_NEED_HEALTH. */
export const PEN_NEED_FOOD = 6;
export const PEN_NEED_HEALTH = 6;

/**
 * Track RF30 (skills/food/cross.ts): what the walks out of a pen and into one drive (every pen job's): the gate, the
 * step aside's and the lure's probe, the lure (the animals' food in the hand, then out of it), the step over the fence
 * (place, dig, the input loop), and the need that alone opens a crowded gate. undefined without walking.
 */
export function penCrossDeps(d: Pick<CommandDeps, 'pve' | 'world' | 'mobility' | 'chat' | 'log'>): PenCrossDeps | undefined {
  const { pve, world, mobility } = d;
  if (!pve || !world || !mobility) return undefined;
  const inv = world.inventory;
  const skills = mobility.skills;
  const loop = mobility.loop;
  const bare = (n: string): string => n.replace(/^minecraft:/, '');
  // Track RF31: the lure's pull undone when the lure is over (RC31: seeds left in slot 8, the cobblestone parked)
  const lurePull = new PullUndo();
  const count = (item: string): number => inv.slots.slice(0, 36).reduce((n, s) => n + (s && bare(s.name) === item ? s.count : 0), 0);
  return {
    world,
    mover: pve.mover,
    position: () => loop.state.pos,
    entities: () => world.entities.values(),
    step: {
      place: async (p, o) => {
        const r = await skills.place(p, { item: o.item });
        return r.ok ? { ok: true } : { ok: false, reason: r.reason };
      },
      dig: async (p) => {
        const r = await skills.dig(p);
        return r.ok ? { ok: true } : { ok: false, reason: r.reason };
      },
      loop,
      inventory: inv,
    },
    hold: async (item) => {
      const has = (i: number): boolean => bare(inv.slots[i]?.name ?? '') === item && (inv.slots[i]?.count ?? 0) > 0;
      let slot = -1;
      for (let i = 0; i < 9 && slot < 0; i++) if (has(i)) slot = i;
      if (slot < 0) {
        const r = await pve.combat.puller.pull('lure', (it) => (bare(it.name) === item ? 100 : 0), { select: true });
        lurePull.note(r, inv.slots);
        if (r?.ok && has(inv.selected)) return true;
        for (let i = 0; i < 9 && slot < 0; i++) if (has(i)) slot = i;
      }
      if (slot < 0) return false;
      if (slot !== inv.selected) pve.hotbar.select(slot);
      await loop.waitTicks(2);
      return true;
    },
    stow: async () => {
      const tempts = (i: number): boolean => TEMPT_ITEMS.has(bare(inv.slots[i]?.name ?? ''));
      if (tempts(inv.selected)) {
        let to = -1;
        for (let i = 0; i < 9 && to < 0; i++) if (!inv.slots[i]) to = i;
        for (let i = 0; i < 9 && to < 0; i++) if (!tempts(i)) to = i;
        if (to >= 0) pve.hotbar.select(to);
      }
      await lurePull.undo(pve.combat.puller);
    },
    pickup: async (at, item, cancelled) => {
      const before = count(item);
      if (cancelled()) return 0;
      await skills.collect(2, 100, { origin: at, filter: (it) => bare(it.name) === item, near: 0.8, closeDoors: true, graceTicks: 0 });
      return Math.max(0, count(item) - before);
    },
    probe: async (goal, from) => {
      const r = await probePath(skills.nav, goal, from, { nodes: PEN_PROBE_NODES, ms: PEN_PROBE_MS, maxWay: PEN_PROBE_WAY, body: true, noHurtFalls: true });
      return r?.status === 'found';
    },
    need: () => {
      const food = world.self.food ?? 20;
      const health = world.self.health ?? 20;
      if (health <= PEN_NEED_HEALTH) return `hurt, health ${Math.round(health)}`;
      if (food <= PEN_NEED_FOOD && foodItemCount(inv.slots) === 0) return `hungry with no food carried, food ${food}`;
      return undefined;
    },
    tell: (line) => void d.chat.say(line),
    log: d.log,
  };
}

/**
 * Track RF30: the pen around an animal's feet: the pen whose interior holds them, or (an animal pressed against the
 * fence or the shut gate stands a little in its cell) the pen next to them whose fence's centre lines hold them.
 */
export function penAround(pens: Pick<PenDetector, 'penAt'>, f: Vec3): Pen | undefined {
  const at = pens.penAt(f);
  if (at) return at;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
    const q = { x: f.x + dx * 0.6, y: f.y, z: f.z + dz * 0.6 };
    if (Math.floor(q.x) === Math.floor(f.x) && Math.floor(q.z) === Math.floor(f.z)) continue;
    const pen = pens.penAt(q);
    if (pen && withinFence(pen, f)) return pen;
  }
  return undefined;
}

/**
 * Track RF30: the pen rule of `!kill` (PveController.killPen): an animal of a pen is `penned` (left alone) unless the
 * kill asked for pens (`allow`), and then `keep` while its pen holds PEN_KEEP adults of its kind or fewer; undefined:
 * it may be killed (not an animal, or in no pen).
 */
export function killPenRule(e: EntityInfo, allow: boolean, penOfFeet: (f: Vec3) => Pen | undefined, all: Iterable<EntityInfo>, isBaby: (rid: bigint) => boolean): 'penned' | 'keep' | undefined {
  if (!penAnimal(e)) return undefined;
  const pen = penOfFeet(entityFeet(e));
  if (!pen) return undefined;
  if (!allow) return 'penned';
  const kind = e.type;
  let adults = 0;
  for (const o of all) if (o.type === kind && !isBaby(o.runtimeId) && withinFence(pen, entityFeet(o))) adults++;
  return adults > PEN_KEEP ? undefined : 'keep';
}

/** Every food controller made by registerFoodCommands, by task (tests and !status read it). */
const controllers = new WeakMap<object, FoodController>();

export function foodControllerOf(task: object): FoodController | undefined {
  return controllers.get(task);
}

/** the herd memory, pen detector, breeder and baby tracker of a controller (tests, status). */
export interface FoodExtras {
  herds: HerdMemory;
  pens: PenDetector;
  breeder: Breeder;
  babies: BabyTracker;
}
const extras = new WeakMap<FoodController, FoodExtras>();

export function foodExtrasOf(food: FoodController): FoodExtras | undefined {
  return extras.get(food);
}

export function registerFoodCommands(d: CommandDeps, extra: FoodCommandExtra = {}): FoodController | undefined {
  const { pve, world, mobility, processes, skills } = d;
  if (!pve || !world || !mobility || !processes || !skills) {
    for (const name of ['food', 'cook', 'breed']) {
      d.chat.register({
        name,
        help: '(needs walking)',
        run: ({ reply }) => {
          reply(d.needsWalking(name));
        },
      });
    }
    return undefined;
  }
  const log = d.log;
  const babies = new BabyTracker(d.conn);
  const home = (): Vec3 | undefined => d.task.home?.get();
  // pens, remembered herds, breeding
  const pens = new PenDetector({ blockAt: (p) => world.blockAt(p) });
  // (Track RF30: one pressed against the fence or the gate is its pen's too)
  const penOf = (e: { type: string; pos: Vec3; username?: string }): Pen | undefined => penAround(pens, entityFeet(e));
  const isDead = (rid: bigint): boolean => pve.mobs.get(rid)?.dead ?? false;
  // Track RF30: `!kill` (and `!get`'s hunt through it) never kills an animal in a pen unless asked (`!kill sheep 1 pen`),
  // and then only while its pen keeps PEN_KEEP adults of the kind (RC30: `!get white_wool` killed a pen sheep over the fence)
  pve.killPen = (e, allow) => killPenRule(e, allow, (f) => penAround(pens, f), world.entities.values(), (rid) => babies.isBaby(rid));
  const penMove = penCrossDeps(d)!;
  const leave = (pen: Pen, cancelled: () => boolean) => leavePen(penMove, pen, cancelled);
  const enter = (pen: Pen, r: SkillResult, cancelled: () => boolean) => enterPen(penMove, pen, r, cancelled);
  // Track RF30: `!goto` and the walk home cross a pen's crowded gate the same way (the lure, the step over the fence)
  pve.penCross = (r, cancelled) => crossAfter(penMove, pens, r, cancelled);
  const closeGates = (pen: Pen, cancelled: () => boolean) => closePenGates(penMove, pen, cancelled);
  const chorePen = (): Pen | undefined => {
    const p = parseChorePen(d.settings.get('chorePen'));
    return p ? penNear((f) => pens.penAt(f), p) : undefined;
  };
  const herds = new HerdMemory({
    entities: () => world.entities,
    isBaby: (rid) => babies.isBaby(rid),
    isDead,
    position: () => (mobility.loop.state.ready ? mobility.loop.state.pos : undefined),
    store: () => world.cache?.herds,
    penOf,
  });
  const breeder = new Breeder({
    entities: () => world.entities,
    mover: pve.mover,
    loop: mobility.loop,
    inventory: world.inventory,
    hotbar: pve.hotbar,
    puller: pve.combat.puller,
    source: d.conn,
    isBaby: (rid) => babies.isBaby(rid),
    isInLove: (rid) => babies.isInLove(rid),
    isDead,
    babiesSince: (t) => [...babies.bornSeen].filter(([, at]) => at >= t).map(([rid]) => rid),
    penOf,
    penAt: (p) => pens.penAt(p),
    leavePen: leave,
    enterPen: enter,
    canStep: (pen) => canStepOver(penMove, pen), // Track RF32: no gate wait when the step is possible (RF41: or the lure)
    closeGates,
    log,
  });
  const hunter = new Hunter({
    entities: () => world.entities,
    position: () => mobility.loop.state.pos,
    mover: pve.mover,
    combat: pve.combat,
    inventory: world.inventory,
    isBaby: (rid) => babies.isBaby(rid),
    isDead,
    penOf,
    spare: (rid) => breeder.fedRecently(rid) || babies.isInLove(rid), // never hunt a mob fed for breeding
    penAt: (p) => pens.penAt(p),
    leavePen: leave,
    enterPen: enter,
    closeGates,
    log,
  });
  const noContainers: CookContainers = { open: undefined, onOpen: () => () => undefined, onClose: () => () => undefined, close: () => undefined };
  const cooker = new Cooker({
    source: d.conn,
    loop: mobility.loop,
    world,
    containers: extra.containers ?? noContainers,
    hotbar: pve.hotbar,
    mover: settingsMover(skills, d.settings),
    home,
    needed: (name) => buildNeedOf(d.task, name),
    log,
  });
  const food = new FoodController({
    processes,
    settings: d.settings,
    hunter,
    cooker,
    position: () => mobility.loop.state.pos,
    view: { position: () => (mobility.loop.state.ready ? mobility.loop.state.pos : undefined), isLoaded: (cx, cz) => world.isLoaded(cx, cz) },
    say: (line) => d.chat.say(line, { level: 'normal', topic: 'food' }),
    inventory: world.inventory,
    isDay: () => isChoreTime(extra.clock?.time),
    cancel: () => {
      if (pve.combat.busy) pve.combat.cancel();
      if (pve.mover.nav.busy) pve.mover.cancel();
    },
    // the food in the carried boxes counts too (the eater takes it out when nothing is loose)
    boxedFoodPoints: () => {
      const s = supplyOf(d.task);
      if (!s) return 0;
      let total = 0;
      for (const [name, f] of Object.entries(FOODS)) if (!f.bad) total += s.carried(name) * f.nutrition;
      return total;
    },
    afterJob: (from) => {
      const h = home();
      if (!h) return;
      // a !food started far from home stays there (it was sent there); the chores and jobs near home go back
      if (from && Math.hypot(from.x - h.x, from.z - h.z) > HOME_RETURN_NEAR) return;
      void pve.returnHome('food', { ifIdle: true, timeoutTicks: 6000 });
    },
    log,
    herds,
    chorePen,
    waitTicks: (n) => mobility.loop.waitTicks(n),
    restoreFirst: (why) => saveGuardOf(d.task)?.restoreFirst(why) ?? false,
    breeder,
    entities: () => world.entities,
    penOf,
    // the sheep a bed needs stay while the bot has no bed (where it sleeps or carried)
    keep: (kind) => {
      if (kind !== 'sheep') return 0;
      const night = processes.find('night').find((x): x is NightProcess => x instanceof NightProcess);
      return night?.bedAttached ? sheepForBed(world.inventory.slots, night.beds().length) : 0;
    },
    timeOfDay: () => extra.clock?.time, // the hunt window
    home, // the hunts start near home
  });
  controllers.set(d.task, food);
  provide(d.task, FOOD_CHORE, food.chore);
  // docs/dev/food.md "A job's food stock": a long job keeps foodStock points carried
  const stock = processes.add(
    new FoodStockProcess({
      food: food.d,
      points: () => food.chore.check().points,
      homeFood: () => {
        const s = supplyOf(d.task);
        const out = new Map<string, number>();
        if (!s) return out;
        for (const name of BOX_FOODS) {
          const n = s.available(name).home;
          if (n > 0) out.set(name, n);
        }
        return out;
      },
      fromHome: async (name, n, cancelled) => {
        const s = supplyOf(d.task);
        if (!s) return { got: 0, reason: 'no home logistics' };
        const before = s.loose(name);
        const r = await s.ensure(name, before + n, { home: true, boxes: false, cancelled });
        return { got: Math.max(0, s.loose(name) - before), ...(r.reason ? { reason: r.reason } : {}) };
      },
      bodyBusy: () => {
        const st = mobility.loop.state as { ready: boolean; onGround?: boolean; inWater?: boolean; gliding?: boolean };
        if (!st.ready) return 'not spawned';
        if (st.gliding) return 'in the air (gliding)';
        if (st.inWater) return 'in water';
        if (st.onGround === false) return 'not on the ground';
        if (pve.combat.busy) return 'in a fight';
        return undefined;
      },
      log,
    }),
  );
  setFoodStock(d.task, stock);
  extras.set(food, { herds, pens, breeder, babies });
  // the herd memory looks at the entity tracker once a second
  const observer = setInterval(() => {
    try {
      if (mobility.loop.state.ready) herds.observe();
    } catch (e) {
      log.warn(`herd memory: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, 1000);
  observer.unref();
  const stop = d.task.stop.bind(d.task);
  d.task.stop = () => {
    clearInterval(observer);
    processes.stop(stock);
    food.dispose();
    cooker.dispose();
    babies.dispose();
    stop();
  };

  const herdLine = (): string => hunter.herdLine(mobility.loop.state.pos, FOOD_RADIUS);

  d.chat.register({
    name: 'food',
    help: `[n] [pen] | status | herds (hunt cows, pigs, sheep, chickens, rabbits within ${FOOD_RADIUS} blocks, then remembered herds within ${HERD_RANGE}, for n food items, default ${DEFAULT_FOOD_ITEMS}; pen: animals in pens too; then cook them at the furnace near home)`,
    group: 'work', example: '!food 8', auto: 'with autoFood on it hunts by day when the food carried is below foodMin (the food chore)',
    run: ({ reply, args }) => {
      // `pen` anywhere in the arguments lets the hunt take penned animals
      const words = args.map((w) => w.toLowerCase());
      const withPens = words.includes('pen') || words.includes('pens');
      const a = words.find((w) => w !== 'pen' && w !== 'pens') ?? '';
      if (a === 'herds') {
        const me = mobility.loop.state.pos;
        const list = herds.near(me, HERD_RANGE);
        if (list.length === 0) {
          reply(`food: no herds remembered within ${HERD_RANGE} blocks`);
          return;
        }
        const parts = list.slice(0, 6).map((m) => {
          const w = countsLine(m.wild);
          const p = countsLine(m.penned);
          const age = Math.round((Date.now() - m.at) / 60_000);
          return `${Math.round(m.x)} ${Math.round(m.y)} ${Math.round(m.z)} (${Math.round(Math.hypot(m.x - me.x, m.z - me.z))} blocks, ${age} min ago): ${w || ''}${w && p ? '; ' : ''}${p ? `pen ${p}` : ''}`;
        });
        reply(`food: ${list.length} herd(s) remembered: ${parts.join(' | ')}`);
        return;
      }
      if (a === 'status') {
        const c = food.chore.check();
        const last = food.chore.last;
        reply(
          `food: ${c.points} points carried (foodMin ${c.min}), auto ${c.auto ? 'on' : 'off'}, ${c.day ? 'day' : 'night'}` +
            `${food.chore.running ? ', chore running' : c.waitS > 0 ? `, next try in ${c.waitS} s` : ''}; ${herdLine()} within ${FOOD_RADIUS}` +
            `${last ? `; last chore: ${last.gained} items (${last.reason})` : ''}` +
            `${food.chore.lastWhy ? ` (${food.chore.lastWhy})` : ''}; ${stock.statusLine()}` +
            `; ${herds.near(mobility.loop.state.pos, HERD_RANGE).length} herd(s) remembered within ${HERD_RANGE}` +
            `; autoBreed ${d.settings.get('autoBreed') ? 'on' : 'off'}, chorePen ${d.settings.get('chorePen')}${food.breedChore?.lastWhy ? ` (${food.breedChore.lastWhy})` : ''}`,
        );
        return;
      }
      const n = a === '' ? DEFAULT_FOOD_ITEMS : Number(a);
      if (!Number.isInteger(n) || n < 1 || n > MAX_FOOD) {
        reply(`usage: !food [n 1..${MAX_FOOD}] | status`);
        return;
      }
      const leave = d.settings.get('foodLeave');
      reply(`gathering ${n} food items (${herdLine()} within ${FOOD_RADIUS}; ${leave > 0 ? `keeping ${leave} wild of each` : 'wild animals'}${withPens ? ', pens down to 2 of each' : ', pens left alone'})`);
      void food.food(n, withPens).result.then((r) => {
        reply(foodReply(r, n, leave), END_LINE);
      });
    },
  });

  d.chat.register({
    name: 'cook',
    help: '(cook the raw food carried near home in a smoker or furnace of my own, set down and picked up after; coal out of the home chests)',
    group: 'work', example: '!cook', auto: 'after every hunt (!food, !get beef, the food chore) when it carries raw food and fuel and a furnace or smoker is within 16 blocks of home',
    run: ({ reply }) => {
      const raw = rawFoodCounts(world.inventory.slots);
      if (raw.size === 0) {
        reply('cook: no raw food');
        return;
      }
      const list = [...raw.entries()].map(([k, v]) => `${v} ${k}`).join(', ');
      // Track RF62: near home the cookers and the estimate (`cooking 12 cod in the smoker at x y z, about 1 min`); home
      // farther than a walk home goes: a cooker near me only, no walk home for a furnace
      const h = home();
      const me = mobility.loop.state.pos;
      const far = h ? Math.hypot(h.x - me.x, h.z - me.z) : 0;
      const away = far > JOB_HOME_MAX;
      const plan = away ? `in a furnace or smoker within ${COOK_NEAR} blocks of me (home is ${plural(Math.round(far), 'block')} off, too far to walk)` : food.d.cookPlan?.();
      reply(`cooking ${list}${plan ? ` ${plan}` : ''}`);
      void food.cook(away).result.then((r) => {
        reply(r.reason === 'interrupted' && !r.cook ? 'cook: stopped' : cookEndLine(r, inventoryFoodPoints(world.inventory.slots)), END_LINE);
      });
    },
  });
  /** The adults and babies of each kind standing in `pen` (loaded entities). */
  const penAnimals = (pen: Pen): string => {
    const n = new Map<string, { adults: number; babies: number }>();
    for (const e of world.entities.values()) {
      const k = foodKindOf(e.type);
      if (!k || pens.penAt(entityFeet(e))?.id !== pen.id) continue;
      const c = n.get(k) ?? { adults: 0, babies: 0 };
      if (babies.isBaby(e.runtimeId)) c.babies++;
      else c.adults++;
      n.set(k, c);
    }
    return n.size ? [...n].map(([k, c]) => `${c.adults} ${k}${c.adults === 1 ? '' : 's'}${c.babies ? ` + ${c.babies} ${c.babies === 1 ? 'baby' : 'babies'}` : ''}`).join(', ') : 'no animals in it now';
  };
  const penLine = (pen: Pen): string => `pen ${pen.max.x - pen.min.x + 1} x ${pen.max.z - pen.min.z + 1} (${pen.cells} cells)`;
  /** `!breed status`: the setting, the pen it finds there and what is in it, the chore's last word. */
  const breedStatus = (): string => {
    const set = d.settings.get('chorePen');
    const at = parseChorePen(set);
    const parts = [`autoBreed ${d.settings.get('autoBreed') ? 'on' : 'off'}`];
    if (!at) parts.push('no chorePen (stand in the pen and say !breed pen here)');
    else if (!world.blockAt({ x: Math.floor(at.x), y: Math.floor(at.y), z: Math.floor(at.z) })) parts.push(`chorePen ${set} (not loaded here)`);
    else {
      const pen = chorePen();
      parts.push(pen ? `chorePen ${set}: ${penLine(pen)}, ${penAnimals(pen)}` : noPenLine(set));
    }
    const chore = food.breedChore;
    if (chore?.lastWhy) parts.push(`last check: ${chore.lastWhy}`);
    if (chore?.last) parts.push(`last run: ${chore.last.pairs} pair(s), ${chore.last.babies} bab${chore.last.babies === 1 ? 'y' : 'ies'}`);
    parts.push(`the chore breeds by day every ${BREED_PERIOD_MS / 60_000} min while a kind has fewer than ${BREED_TARGET} adults, and the food chore may take this pen down to 2 of a kind`);
    return `breed: ${parts.join('; ')}`;
  };
  // !breed [type] [n]
  d.chat.register({
    name: 'breed',
    help: `[type] [n] | pen [here|x y z|none] | status (feed n pairs, default 1, of adult animals within ${BREED_RADIUS} blocks, two of a pair always in the same pen: cow / sheep / mooshroom wheat, pig carrot / potato / beetroot, chicken seeds, rabbit dandelion / carrot; pen: the pen the chore keeps)`,
    group: 'work', example: '!breed pen here', auto: `with autoBreed on and a pen set (!breed pen here, standing inside it) it breeds that pen's own animals by day every 10 minutes while a kind has fewer than ${BREED_TARGET} adults; never animals outside the pen`,
    run: ({ reply, args, sender }) => {
      const sub0 = args[0]?.toLowerCase();
      if (sub0 === 'status') {
        reply(breedStatus());
        return;
      }
      if (sub0 === 'pen') {
        const rest = args.slice(1);
        if (rest[0]?.toLowerCase() === 'none') {
          d.settings.set('chorePen', 'none');
          reply('breed: no pen (the chore breeds nothing)');
          return;
        }
        let at: Vec3 | undefined;
        if (rest.length === 0 || rest[0]?.toLowerCase() === 'here') {
          const who = sender.kind === 'player' ? pve.playerFeet(strip(sender.name)) : undefined;
          at = who ?? mobility.loop.state.pos;
        } else if (rest.length === 3 && rest.every((x) => /^-?\d+(\.\d+)?$/.test(x))) at = { x: Number(rest[0]), y: Number(rest[1]), z: Number(rest[2]) };
        if (!at) {
          reply('usage: !breed pen [here|x y z|none] (here: where you stand, inside the pen)');
          return;
        }
        const cell = { x: Math.floor(at.x), y: Math.floor(at.y + 0.01), z: Math.floor(at.z) };
        const pen = penNear((p) => pens.penAt(p), cell);
        if (!pen) {
          reply(`breed: no fenced pen at ${cell.x} ${cell.y} ${cell.z} (a fence, wall or gate all round, at most 25 x 25; stand inside it); chorePen not changed`);
          return;
        }
        d.settings.set('chorePen', `${cell.x} ${cell.y} ${cell.z}`);
        reply(`breed: chorePen ${cell.x} ${cell.y} ${cell.z}, ${penLine(pen)}, ${penAnimals(pen)}${d.settings.get('autoBreed') ? '' : '; !set autoBreed on to breed it by itself'}`);
        return;
      }
      // the shared item grammar (catalog.ts): the count before or after the kind, a plural as the kind
      let kind: string | undefined;
      const s = splitItemCount(args);
      const n = 'error' in s ? 0 : (s.count ?? 1);
      for (const w of 'error' in s ? [] : s.words) {
        const k = foodKindOf(resolveItemWord(w, (x) => foodKindOf(x) !== undefined));
        if (k) kind = k;
        else {
          reply(`usage: !breed [${Object.keys(FOOD_ANIMALS).join('|')}] [n 1..8]`);
          return;
        }
      }
      if (n < 1 || n > 8) {
        reply('usage: !breed [type] [n 1..8]');
        return;
      }
      // Track RF6 (W12): the check first (round the bot, else in the known pen when near); a refusal starts nothing
      if (kind && breedItemCount(world.inventory.slots, kind) < 2) {
        reply(breedRefusal({ ok: false, reason: 'no_food', kind, penLooked: undefined }, n));
        return;
      }
      const check = breedCheck(breeder, { kind, me: mobility.loop.state.pos, radius: BREED_RADIUS, pen: chorePen() });
      if (!check.ok) {
        log.info(`breed: refused before starting (${check.reason}${check.penLooked ? `, the pen ${check.penLooked.id} looked in too` : ''})`);
        reply(breedRefusal(check, n));
        return;
      }
      const p = food.breed(kind, n, check.area);
      if (!p) {
        reply('breed: not available');
        return;
      }
      reply(`breeding ${n} ${kind ?? check.area.kind ?? 'animal'} pair${n === 1 ? '' : 's'}${check.atPen && check.area.pen ? ` in the pen at ${cellText(penCentre(check.area.pen))}` : ''}`);
      void p.result.then((r) => {
        reply(breedReply(r, n), END_LINE);
      });
    },
  });
  return food;
}

const cellText = (p: Vec3): string => `${Math.floor(p.x)} ${Math.floor(p.y)} ${Math.floor(p.z)}`;

/**
 * Track RF6 (W12): `!breed`'s refusal before it starts: no job, no failed-job note. Without the food it says what the
 * player can do (hand some over, or `!bring` it from the chests at home); without a pair, where it looked.
 */
export function breedRefusal(c: Extract<BreedCheck, { ok: false }>, pairs: number): string {
  const kind = c.kind;
  if (c.reason === 'no_food') {
    if (!kind) return 'breed: no food for any kind with a pair near me: hand me some, or !bring it from the chests at home (!breed <kind> says what it eats)';
    const foods = BREED_FOOD[kind] ?? [];
    const need = 2 * pairs;
    return `breed: no ${foods.join(' / ') || 'food'} for the ${kindPlural(kind)} (2 per pair): hand me ${need}, or !bring ${foods[0] ?? 'it'} ${need} from the chests at home`;
  }
  const where = `within ${BREED_RADIUS} blocks of me${c.penLooked ? ` or in the pen at ${cellText(penCentre(c.penLooked))}` : ''}`;
  return `breed: no two ${kind ? kindPlural(kind) : 'adults of a kind'} ready ${where} (babies, and parents fed in the last 5 minutes, do not count): call me to them and try again`;
}

/** the `!breed` result line. */
export function breedReply(r: BreedResult, want: number): string {
  const kind = r.kind ?? 'animal';
  switch (r.reason) {
    case 'no_food':
      return breedRefusal({ ok: false, reason: 'no_food', kind: r.kind, penLooked: undefined }, want);
    case 'no_pair':
      return `breed: no two ${r.kind ? kindPlural(kind) : 'adults of a kind'} ready within ${BREED_RADIUS} blocks (babies, and parents fed in the last 5 minutes, do not count)`;
    case 'behind':
      // Track RF30: the pairs stood behind a crowded pen gate (kept shut so the animals stay in); not a failure
      return `breed: none fed this time: ${r.behind ?? 'the pen gate stayed crowded'} (kept shut for the animals in it)`;
    case 'refused':
      return `breed: the ${kindPlural(kind)} did not take the food`;
    case 'no_hand':
      // Track RF31: never a click (nor a walk into a pen) without the food in the hand
      return `breed: the ${(BREED_FOOD[kind] ?? [])[0] ?? 'food'} I carry could not be put in my hand (the hotbar move was refused): none fed${r.pairs ? ` after ${r.pairs}/${want} pairs` : ''}`;
    case 'interrupted':
      return `breed: stopped after ${r.pairs}/${want} pairs`;
    default:
      return `breed: fed ${r.pairs}/${want} ${kind} pair${want === 1 ? '' : 's'}, ${r.babies} ${r.babies === 1 ? 'baby' : 'babies'} so far${breedDetails(r)}`;
  }
}

export function foodReply(r: FoodJobResult, want: number, leave: number): string {
  const kinds = Object.entries(r.kinds)
    .map(([k, v]) => `${v} ${k}`)
    .join(', ');
  let s: string;
  if (r.reason === 'interrupted') s = `food: stopped after ${r.gained}/${want} items`;
  else if (r.reason === 'none_left') s = `food: ${r.gained}/${want} items${kinds ? ` from ${kinds}` : ''}, nothing left to hunt within ${FOOD_RADIUS} blocks${leave > 0 ? ` (keeping ${leave} wild of each)` : ''}`;
  else s = `food: ${r.gained}/${want} items${kinds ? ` from ${kinds}` : ''}`;
  if (r.trips?.length) s += ` (${r.trips.length} walk${r.trips.length === 1 ? '' : 's'} to remembered herds)`;
  if (r.left && r.reason !== 'interrupted') s += `; ${r.left}`; // Track RF30: drops behind a crowded pen gate, not hunted again
  if (r.cook) {
    const c = Object.entries(r.cook.cooked).map(([k, v]) => `${v} ${k}`);
    if (c.length) s += `; cooked ${c.join(', ')}`;
    else if (r.cook.reason !== 'done') s += r.cookLine ? `; ${r.cookLine}` : `; cook: ${cookReason(r.cook.reason)}`; // (Track RF62: the cook near home's why)
  }
  return s;
}

/** Track RF62: the `!cook` end line: the cook near home's own words (its cookers, set down and picked up) when it ran. */
export function cookEndLine(r: Pick<FoodJobResult, 'cook' | 'cookLine'>, points: number): string {
  if (!r.cookLine) return cookReply(r.cook, points);
  return r.cook?.ok ? `${r.cookLine}; food carried ${points} points` : r.cookLine;
}

export function cookReply(c: CookResult | undefined, points: number): string {
  if (!c) return 'cook: nothing to cook';
  const cooked = Object.entries(c.cooked).map(([k, v]) => `${v} ${k}`);
  const fuel = Object.entries(c.fuel).map(([k, v]) => `${v} ${k}`);
  const where = c.furnace ? ` in the ${c.block ?? 'furnace'} at ${c.furnace.x} ${c.furnace.y} ${c.furnace.z}` : '';
  // (Track SB2: a cooker the input left by itself is said, wherever the rest went)
  const drained = c.drained ? `; ${drainLine(c.drained)}` : '';
  if (c.ok) return `cooked ${cooked.join(', ') || 'nothing'}${where} (${Math.round(c.ticks / 20)} s${fuel.length ? `, fuel ${fuel.join(', ')}` : ''}); food carried ${points} points${drained}`;
  if (c.reason === 'drained' && c.drained) return `cook: ${drainLine(c.drained)}${cooked.length ? ` (cooked ${cooked.join(', ')} first)` : ''}`;
  return `cook: ${cookReason(c.reason)}${cooked.length ? ` (cooked ${cooked.join(', ')} first)` : ''}${where}${drained}`;
}

function cookReason(r: string): string {
  switch (r) {
    case 'no_furnace':
      return 'no furnace or smoker within 16 blocks of home';
    case 'no_furnace_near':
      return `no furnace or smoker within ${COOK_NEAR} blocks; the raw food is kept (!cook cooks it at home)`;
    case 'no_fuel':
      return 'no fuel (coal, charcoal, planks, logs, dried kelp blocks)';
    case 'nothing_to_cook':
      return 'no raw food';
    case 'furnace_busy':
      return 'the furnaces there hold things that are not mine';
    default:
      return r.replace(/_/g, ' ');
  }
}
