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
import { findFishSpot, Fisher, FISH_ROD, type FishCells, type FishSpot } from '../skills/fish/fisher.ts';
import { bestRod, FishJob, parseFishArgs, rodLeft, FISH_DEFAULT_N, FISH_MAX_MIN, FISH_MAX_N, type FishJobDeps } from '../skills/fish/job.ts';
import { supplyOf } from '../skills/supply/supply.ts';
import { classAt, worldSource } from '../skills/terrain/query.ts';
import { enchantLevel } from '../skills/survival/tools.ts';
import { FishProcess } from '../tasks/process/fish.ts';
import { COOK_NEAR, type FoodFisher } from '../tasks/process/food.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import type { Vec3 } from '../world/types.ts';
import { plural } from './style.ts';

/** `!fish` looks for open water this far round the bot (blocks). */
export const FISH_NEAR = 32;
/** The food chore fishes only at water this near the bot (it is near home by then: the chore's own rule). */
export const FISH_CHORE_NEAR = 24;
/** The food chore fishes this long at most (ms). */
export const FISH_CHORE_MS = 5 * 60_000;
/** A place whose casts did not reach the water is not offered again for this long (ms). */
const BAD_SPOT_MS = 3_600_000;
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
  /** A place to fish near `at` within `r`, or why not. */
  spot(at: Vec3, r: number): FishSpot | string;
}

const controls = new WeakMap<object, FishControl>();

/** The fish control of a task (tests, `!status`). */
export function fishControlOf(task: object): FishControl | undefined {
  return controls.get(task);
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
  /** Places whose casts did not reach the water, until when (ms). */
  const bad = new Map<string, number>();
  const spot = (at: Vec3, r: number): FishSpot | string => {
    const s = findFishSpot(cells, at, r);
    if (!s) return `no open water within ${r} blocks (3 x 3 of water with air over it, a dry bank 2 to 5 blocks off)`;
    const k = `${s.stand.x},${s.stand.y},${s.stand.z}`;
    if ((bad.get(k) ?? 0) > Date.now()) return `the casts from ${s.stand.x} ${s.stand.y} ${s.stand.z} did not reach the water an hour ago`;
    return s;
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
  const cook = async (cancelled: () => boolean): Promise<string | undefined> => {
    const f = foodControllerOf(task)?.d;
    if (!f?.cooker.canCook()) return undefined;
    const r = await f.cooker.cook({ near: COOK_NEAR }, cancelled);
    const n = Object.values(r.cooked).reduce((a, b) => a + b, 0);
    return n > 0 ? `cooked ${Object.entries(r.cooked).map(([k, v]) => `${v} ${k}`).join(', ')}` : undefined;
  };
  const cancel = (): void => {
    if (pve.mover.nav.busy) pve.mover.cancel();
    d.skills?.cancel();
  };
  const deps = (o: { near: number }): FishJobDeps & { cancel(): void } => {
    const at = { ...mobility.loop.state.pos };
    return {
      cast: (slot, water, c) => fisher.cast(slot, water, c),
      inventory: inv,
      spot: () => spot(at, o.near),
      walkTo: async (stand) => {
        const w = await mobility.skills.goto({ type: 'block', p: stand }, { allowBreak: false, timeoutTicks: 1200 });
        return w.ok ? undefined : `could not walk to the water at ${stand.x} ${stand.y} ${stand.z} (${w.reason ?? 'no way'})`;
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
  const markBad = (job: FishJob): void => {
    if (job.stats.badSpots > 0 && job.spot) bad.set(`${job.spot.stand.x},${job.spot.stand.y},${job.spot.stand.z}`, Date.now() + BAD_SPOT_MS);
  };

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
        markBad(job);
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
        return reply(`fish: ${j ? j.line() : 'idle'}; ${rodText}${!j && lastLine ? `; last: ${lastLine}` : ''}`);
      }
      const p = parseFishArgs(args);
      if ('error' in p) return reply(`usage: !fish [n 1..${FISH_MAX_N} | <minutes 1..${FISH_MAX_MIN}>m] | stop | status (${p.error})`);
      if (running) processes.stop(running, 'stopped');
      foodControllerOf(task)?.chore.drop();
      const near = spot(mobility.loop.state.pos, FISH_NEAR);
      if (typeof near === 'string') return reply(`fish: ${near}`);
      const job = new FishJob({ ...(p.n !== undefined ? { n: p.n } : {}), ...(p.minutes !== undefined ? { ms: p.minutes * 60_000 } : {}) });
      current = job;
      const proc = processes.add(new FishProcess(deps({ near: FISH_NEAR }), job));
      void proc.result.then((j) => {
        if (current === j) current = undefined;
        markBad(j);
        lastJob = j;
        lastLine = j.endLine();
        if (!told.has(j)) reply(lastLine, 'quiet');
      });
      const walk = Math.round(Math.hypot(near.stand.x + 0.5 - mobility.loop.state.pos.x, near.stand.z + 0.5 - mobility.loop.state.pos.z));
      reply(`fishing ${p.n !== undefined ? plural(p.n, 'catch', 'catches') : `for ${p.minutes} min`} at the water ${walk >= 1 ? `${plural(walk, 'block')} off` : 'here'} (${near.water.x} ${near.water.y} ${near.water.z})${processes.paused ? ' (held: !resume)' : ''}`);
    },
  });
  return control;
}
