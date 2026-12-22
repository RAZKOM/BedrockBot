// Track FD1, docs/food.md "Fishing", owner-only like every command:
//   !fish [n]        fish at open water near the bot (within FISH_NEAR) until n catches (default 10, 1..256): a rod in
//                    the hand (carried, else out of the chests at home), cast, reel at the bite; the raw cod and salmon
//                    cooked after when a furnace or smoker is near (the food job's cook)
//   !fish <m>m       the same for m minutes (`!fish 5m`, `!fish 5 min`; 1..120)
//   !fish stop | status
// Also wired here: the food chore's fishing (tasks/process/food.ts FoodChore.fisher): with nothing to hunt near and a
// rod carried, the chore may fish instead (setting foodFish), within FISH_CHORE_NEAR and FISH_CHORE_MS.
// Registered by the afk task after the food commands (tasks/registry.ts).
import { foodControllerOf } from './commands-food.ts';
import { survivalKitOf } from './commands-survival.ts';
import { homeControlOf } from './commands-home.ts';
import { findFishSpots, Fisher, FISH_ROD, type FishCells, type FishSearchInfo, type FishSpot } from '../skills/fish/fisher.ts';
import { bestRod, FishJob, parseFishArgs, rankStands, rodLeft, FISH_DEFAULT_N, FISH_MAX_MIN, FISH_MAX_N, FISH_PROBE_STANDS, type FishJobDeps } from '../skills/fish/job.ts';
import { pathBlocks, probePath } from '../skills/home/reach.ts';
import { nearWay } from '../skills/nav/nearway.ts';
import { supplyOf } from '../skills/supply/supply.ts';
import { classAt, worldSource } from '../skills/terrain/query.ts';
import { enchantLevel } from '../skills/survival/tools.ts';
import type { CookResult } from '../skills/food/cook.ts';
import { FishProcess } from '../tasks/process/fish.ts';
import { COOK_NEAR, fishStatusLast, keptLine, rawFishCount, rawKeptWhy, type FoodFisher } from '../tasks/process/food.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import type { Vec3 } from '../world/types.ts';
import { plural } from '../core/style.ts';
import { END_LINE } from '../core/levels.ts'; // Track RF53: job end lines

/** `!fish` looks for open water this far round the bot (blocks). */
export const FISH_NEAR = 32;
/** The food chore fishes only at water this near the bot (it is near home by then: the chore's own rule). */
export const FISH_CHORE_NEAR = 24;
/** The food chore fishes this long at most (ms). */
export const FISH_CHORE_MS = 5 * 60_000;
/** A stand whose casts did not reach the water (and the cells beside it) is not offered again for this long (ms). */
const BAD_SPOT_MS = 3_600_000;
/** Track RF62: a stand's walk is probed with this budget (a plan bounded by `nearWay`, no digging, no placing). */
export const FISH_PROBE_NODES = 8000;
export const FISH_PROBE_MS = 200;
const LURE = 24;

/** What `!fish` drives (tests, the panel). */
export interface FishControl {
  /** The job running (a `!fish` or the food chore's), if any. */
  job(): FishJob | undefined;
  /** The last job's end line. */
  last(): string | undefined;
  /** The last job that ended (its stats: the bite and catch times). */
  lastJob(): FishJob | undefined;
  /** The food chore's port. */
  fisher: FoodFisher;
  /** A place to fish near `at` within `r`, or why not (`skip`: stands not to offer besides those left for the hour). */
  spot(at: Vec3, r: number, skip?: (stand: Vec3) => boolean): FishSpot | string;
}

const controls = new WeakMap<object, FishControl>();

/** The fish control of a task (tests, `!status`). */
export function fishControlOf(task: object): FishControl | undefined {
  return controls.get(task);
}

/**
 * Track RF62 (Realm check 58): where `!fish` fishes from, for its start line: `from the stand at 310 63 -48 (13 blocks of
 * walk), casting to 306 62 -42`, or `from here, casting to ...` (it read `at the water 5 blocks off (302 62 -50)`: the
 * stand's distance with the water's cell).
 */
export function fishFromWords(s: FishSpot, me: Vec3): string {
  const off = Math.hypot(s.stand.x + 0.5 - me.x, s.stand.z + 0.5 - me.z);
  const walk = s.walk !== undefined ? Math.round(s.walk) : Math.round(off);
  const from = off <= 1.2 && Math.abs(me.y - s.stand.y) < 1 ? 'from here' : `from the stand at ${s.stand.x} ${s.stand.y} ${s.stand.z} (${plural(Math.max(1, walk), 'block')} of walk)`;
  return `${from}, casting to ${s.water.x} ${s.water.y} ${s.water.z}`;
}

export function registerFishCommands(d: CommandDeps): FishControl | undefined {
  const { pve, world, mobility, processes } = d;
  if (!pve || !world || !mobility || !processes) {
    d.chat.register({ name: 'fish', help: '(needs walking)', run: ({ reply }) => reply(d.needsWalking('fish')) });
    return undefined;
  }
  const task = d.task;
  const log = d.log;
  const inv = world.inventory;
  const cells: FishCells = (() => {
    const src = worldSource(world);
    return (x, y, z) => classAt(src, x, y, z);
  })();
  const fisher = new Fisher({ loop: mobility.loop, source: d.conn, inventory: inv, select: (slot) => void pve.hotbar.select(slot), entities: () => world.entities, cells, log });
  const limit = (): number => d.settings.get('toolWearLimit');
  /**
   * Track RF27: stands whose casts did not reach the water, until when (ms). Only the stand and the cells beside it are
   * left (Realm check 27: the whole place was, and a second `!fish` 30 s later tried nothing): the next stand or bank of
   * the same water is offered.
   */
  const bad = new Map<string, { at: Vec3; until: number }>();
  const isBad = (p: Vec3): boolean => {
    const now = Date.now();
    for (const [k, b] of bad) {
      if (b.until <= now) bad.delete(k);
      else if (Math.abs(b.at.x - p.x) <= 1 && Math.abs(b.at.z - p.z) <= 1 && Math.abs(b.at.y - p.y) <= 1) return true;
    }
    return false;
  };
  const markDry = (p: Vec3): void => void bad.set(`${p.x},${p.y},${p.z}`, { at: { ...p }, until: Date.now() + BAD_SPOT_MS });
  /**
   * Track RF62: the stands no walk reached, for the session (that cell only). On the Realm the nearest stand was the bush
   * on the owner's trapdoor planter: 33 s of searches, the job ended, and the next `!fish` chose it again.
   */
  const unreached = new Map<string, Vec3>();
  const keyOf = (p: Vec3): string => `${p.x},${p.y},${p.z}`;
  const markUnreached = (p: Vec3): void => void unreached.set(keyOf(p), { ...p });
  const skipOf = (skip?: (stand: Vec3) => boolean) => (p: Vec3): boolean => isBad(p) || unreached.has(keyOf(p)) || (skip?.(p) ?? false);
  const noWater = (at: Vec3, r: number, info?: FishSearchInfo): string => {
    const left = [...bad.values()].filter((b) => Math.hypot(b.at.x - at.x, b.at.z - at.z) <= r + 1).length;
    const gone = [...unreached.values()].filter((b) => Math.hypot(b.x - at.x, b.z - at.z) <= r + 1).length;
    const tail = `${left ? `; ${plural(left, 'stand')} whose casts did not reach the water left for an hour` : ''}${gone ? `; ${plural(gone, 'stand')} no walk reached left` : ''}`;
    // Track RF64: water was found but no stand cast to it: said with where the water is (`!goto` nearer, then `!fish`)
    if (info?.water) return `no stand within ${r} blocks casts into the water (${plural(info.tried, 'stand')} tried); the nearest open water is at ${info.water.x} ${info.water.y} ${info.water.z}, ${Math.round(Math.hypot(info.water.x - at.x, info.water.z - at.z))} blocks off${tail}`;
    return `no open water within ${r} blocks a cast reaches (2 deep, a dry bank by it)${tail}`;
  };
  /** The nearest place to fish by the cast's rules (no walk looked at: the chore's quick look, `!fish`'s first). */
  const spot = (at: Vec3, r: number, skip?: (stand: Vec3) => boolean): FishSpot | string => {
    const info: FishSearchInfo = { tried: 0 };
    return findFishSpots(cells, at, r, 8, skipOf(skip), 1, info)[0] ?? noWater(at, r, info);
  };
  /**
   * Track RF62: the place to fish with the shortest walk from the body: up to FISH_PROBE_STANDS stands by the cast's rules,
   * nearest first, each probed by a plan bounded by `nearWay` with no digging (rankStands). A probe cut short (unloaded
   * world, its budget) is kept as a last choice; with none found: why.
   */
  const spotWalk = async (at: Vec3, r: number, skip?: (stand: Vec3) => boolean, cancelled: () => boolean = () => false): Promise<FishSpot | string> => {
    const info: FishSearchInfo = { tried: 0 };
    const cands = findFishSpots(cells, at, r, 8, skipOf(skip), FISH_PROBE_STANDS, info);
    if (cands.length === 0) return noWater(at, r, info);
    const nav = d.skills?.nav;
    if (!nav) return cands[0]!;
    const me = { ...mobility.loop.state.pos };
    const cut: FishSpot[] = [];
    const { best, none } = await rankStands(
      cands,
      me,
      async (stand) => {
        const p = await probePath(nav, { type: 'block', p: stand }, me, { nodes: FISH_PROBE_NODES, ms: FISH_PROBE_MS, body: true, maxWay: nearWay(me, stand) });
        if (p?.status === 'found') return pathBlocks(p.path);
        if (p && p.status !== 'none' && (p.limited || p.unknown)) cut.push(cands.find((c) => c.stand === stand)!);
        return undefined;
      },
      cancelled,
    );
    const fmt = (p: Vec3): string => `${p.x} ${p.y} ${p.z}`;
    if (none.length) log?.info(`fish: no short walk without digging to ${none.length === 1 ? 'the stand' : 'the stands'} at ${none.map(fmt).join(', ')}${best ? `; the stand at ${fmt(best.stand)} (${plural(Math.round(best.walk ?? 0), 'block')} of walk)` : ''}`);
    if (best) return best;
    if (cut[0]) return cut[0];
    return `no stand by the water within ${r} blocks that I can walk to without digging (${plural(none.length, 'stand')} tried: ${none.slice(0, 3).map(fmt).join(', ')}${none.length > 3 ? ', ...' : ''})`;
  };
  /** The best rod into a hotbar slot; out of the chests at home when none is carried and home is in reach. */
  const rodInHand = async (cancelled: () => boolean): Promise<number | string> => {
    let slot = bestRod(inv.slots, limit());
    if (slot === undefined) {
      const s = supplyOf(task);
      const atHome = homeControlOf(task)?.logistics.inReach().inReach ?? false;
      if (s && atHome && s.available(FISH_ROD).home > 0) {
        await s.ensure(FISH_ROD, s.loose(FISH_ROD) + 1, { home: true, boxes: false, cancelled, pick: { accept: (st) => rodLeft(st, limit()) > 0, rank: (st) => 1000 * enchantLevel(st, LURE) - (st.damage ?? 0) } });
        if (cancelled()) return 'stopped';
        slot = bestRod(inv.slots, limit());
      }
    }
    if (slot === undefined) {
      const worn = inv.slots.slice(0, 36).some((x) => x?.name === FISH_ROD);
      return worn ? `my fishing rod is worn down to toolWearLimit (${limit()} uses kept)` : 'no fishing rod (carried or in the chests at home)';
    }
    if (slot < 9) return slot;
    const kit = survivalKitOf(task);
    if (!kit) return 'no hotbar slot for the fishing rod';
    for (let i = 0; i < 9; i++) if (!inv.slots[i]) return (await kit.moveSlot(slot, i)).ok ? i : 'the fishing rod could not be moved to the hotbar';
    for (let i = 0; i < 9; i++) {
      const it = inv.slots[i];
      if (i !== inv.selected && it && it.name !== 'firework_rocket' && it.name !== FISH_ROD) return (await kit.swapSlots(i, slot)).ok ? i : 'the fishing rod could not be moved to the hotbar';
    }
    return 'no hotbar slot for the fishing rod';
  };
  // Track RF27: the fish left raw said (Realm check 27: no furnace within 32, nothing cooked and nothing said) and cooked
  // by the food chore when the bot is next at home (FoodChore.cookLater)
  const cook = async (cancelled: () => boolean): Promise<string | undefined> => {
    const food = foodControllerOf(task);
    const f = food?.d;
    if (!f) return undefined;
    // Track RF62 (Realm check 58): near home the smelter's cooker rules (a cooker of its own, the fuel out of the home
    // chests: FoodDeps.smeltCook); on the Realm this cook opened 7 of the owner's kitchen furnaces one by one, each holding
    // its own coal blocks, and ended `furnace busy`. Away from home a cooker near, never one seen holding another's things
    const run = f.cooker.canCook() || (f.fuelHome?.() ?? false) ? f.smeltCook?.({ typed: false }) : undefined;
    let r: CookResult | undefined;
    if (run) {
      if (!(await run.run(cancelled))) return undefined;
      r = run.result().cook;
    } else if (f.cooker.canCook()) r = await f.cooker.cook({ near: COOK_NEAR, skipForeign: true, nearWalk: true }, cancelled);
    const n = Object.values(r?.cooked ?? {}).reduce((a, b) => a + b, 0);
    const done = n > 0 ? `cooked ${Object.entries(r!.cooked).map(([k, v]) => `${v} ${k}`).join(', ')}` : undefined;
    const why = cancelled() ? undefined : rawKeptWhy(f, r);
    if (!why) return done;
    food.chore.cookLater = true;
    const kept = keptLine(rawFishCount(inv.slots), why);
    return done ? `${done}; ${kept}` : kept;
  };
  const cancel = (): void => {
    if (pve.mover.nav.busy) pve.mover.cancel();
    d.skills?.cancel();
  };
  const deps = (o: { near: number; first?: FishSpot }): FishJobDeps & { cancel(): void } => {
    const at = { ...mobility.loop.state.pos };
    let first = o.first;
    return {
      cast: (slot, aim, c) => fisher.cast(slot, aim, c),
      inventory: inv,
      // (Track RF62: the stand `!fish` chose and named first, then the next by walk)
      spot: (skip) => {
        const f = first;
        first = undefined;
        return f && !skip?.(f.stand) && !unreached.has(keyOf(f.stand)) ? f : spotWalk(at, o.near, skip);
      },
      dry: markDry,
      unreached: markUnreached,
      // Track RF62: a walk bounded as the probe that chose the stand, with no digging (it searched 33 s with the dig
      // search and 4x budgets for a stand 6 blocks off)
      walkTo: async (stand) => {
        const me = mobility.loop.state.pos;
        const w = await mobility.skills.goto({ type: 'block', p: stand }, { allowBreak: false, digWay: false, maxWay: nearWay(me, stand), timeoutTicks: 1200 });
        return w.ok ? undefined : (w.reason ?? 'no way');
      },
      rodInHand,
      wearLimit: limit,
      position: () => mobility.loop.state.pos,
      waitTicks: (n) => mobility.loop.waitTicks(n),
      cook,
      cancel,
      ...(log ? { log } : {}),
    };
  };
  let current: FishJob | undefined;
  let lastLine: string | undefined;
  let lastJob: FishJob | undefined;
  /** Jobs whose end line `!fish stop` gave already (the result's own reply is not said twice). */
  const told = new WeakSet<FishJob>();

  // the food chore's fishing (tasks/process/food.ts): a rod carried, open water near, the time the chore gives it
  const foodFisher: FoodFisher = {
    ready: (at) => {
      if (!d.settings.get('foodFish')) return { ok: false, why: 'foodFish is off' };
      if (bestRod(inv.slots, limit()) === undefined) return { ok: false, why: 'no fishing rod carried' };
      const s = spot(at, FISH_CHORE_NEAR);
      if (typeof s === 'string') return { ok: false, why: s };
      return { ok: true, walk: Math.round(Math.hypot(s.stand.x + 0.5 - at.x, s.stand.z + 0.5 - at.z)), ms: FISH_CHORE_MS };
    },
    fish: async (want, ms, cancelled) => {
      const job = new FishJob({ n: want, ms, cook: false, fishOnly: true });
      current = job;
      try {
        // (the chore counts the fish: junk and treasure are kept but do not feed; a pause ends this job, the chore's
        // next call fishes on for what is left)
        await job.run(deps({ near: FISH_CHORE_NEAR }), cancelled);
      } finally {
        if (current === job) current = undefined;
        lastJob = job;
        lastLine = job.endLine();
      }
      return { fish: job.fish, catches: job.catches, ms: job.fishedMs, why: job.why || 'stopped', line: job.endLine() };
    },
  };
  const control: FishControl = { job: () => current, last: () => lastLine, lastJob: () => lastJob, fisher: foodFisher, spot };
  controls.set(task, control);
  const chore = foodControllerOf(task)?.chore;
  if (chore) chore.fisher = foodFisher;

  d.chat.register({
    name: 'fish',
    help: `[n | <minutes>m] | stop | status (fish at water within ${FISH_NEAR}: n catches, default ${FISH_DEFAULT_N}, or minutes; raw fish cooked after)`,
    group: 'work',
    example: '!fish 10',
    auto: 'with foodFish on the food chore fishes when nothing is near to hunt',
    run: ({ reply, args }) => {
      const a = (args[0] ?? '').toLowerCase();
      const running = processes.userProcesses().find((p): p is FishProcess => p instanceof FishProcess && !p.done);
      if (a === 'stop' && args.length === 1) {
        if (!running) return reply('not fishing');
        told.add(running.job);
        processes.stop(running, 'stopped');
        return reply(running.job.endLine());
      }
      if (a === 'status' && args.length === 1) {
        const rodSlot = bestRod(inv.slots, limit());
        const rod = rodSlot === undefined ? undefined : inv.slots[rodSlot];
        const rodText = rod ? `rod ${rodLeft(rod, 0)} uses left${enchantLevel(rod, LURE) ? `, Lure ${enchantLevel(rod, LURE)}` : ''}${rod.enchants?.some((e) => e.id === 26) ? ', Mending' : ''}` : 'no usable rod carried';
        const j = running?.job ?? current;
        // (Track RF28: `last: done: ...`, not `last: fish: done: ...`; the cook promise gone once no raw fish is carried)
        return reply(`fish: ${j ? j.progress() : 'idle'}; ${rodText}${!j && lastLine ? `; last: ${fishStatusLast(lastLine, rawFishCount(inv.slots))}` : ''}`);
      }
      const p = parseFishArgs(args);
      if ('error' in p) return reply(`usage: !fish [n 1..${FISH_MAX_N} | <minutes 1..${FISH_MAX_MIN}>m] | stop | status (${p.error})`);
      if (running) processes.stop(running, 'stopped');
      foodControllerOf(task)?.chore.drop();
      const from = { ...mobility.loop.state.pos };
      const quick = spot(from, FISH_NEAR);
      if (typeof quick === 'string') return reply(`fish: ${quick}`);
      // Track RF62: the stand with the shortest walk (a bounded plan, no digging), named in the start line
      void spotWalk(from, FISH_NEAR).then((near) => {
        if (typeof near === 'string') return reply(`fish: ${near}`, END_LINE);
        const job = new FishJob({ ...(p.n !== undefined ? { n: p.n } : {}), ...(p.minutes !== undefined ? { ms: p.minutes * 60_000 } : {}) });
        current = job;
        const proc = processes.add(new FishProcess(deps({ near: FISH_NEAR, first: near }), job));
        void proc.result.then((j) => {
          if (current === j) current = undefined;
          lastJob = j;
          lastLine = j.endLine();
          if (!told.has(j)) reply(lastLine, END_LINE);
        });
        reply(`fishing ${p.n !== undefined ? plural(p.n, 'catch', 'catches') : `for ${p.minutes} min`} ${fishFromWords(near, mobility.loop.state.pos)}${processes.paused ? ' (held: !resume)' : ''}`);
      });
    },
  });
  return control;
}
