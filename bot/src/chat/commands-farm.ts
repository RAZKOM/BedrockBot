// Farming and legit-mining chat commands (PLAN.md tasks 7.13 and 7.14, Track U; docs/farming.md,
// docs/mining.md), owner-only like every command:
//   !farm [radius]          farm the farmland within radius (default 8, 1..32) of where the bot stands:
//                           harvest, replant, bone meal, deposit into the nearest chest; until !farm stop
//   !farm stop | status
//   !mine <block> [n]       mine n (default 1, up to 9216) seen blocks of that kind (`coal`, `iron_ore`, ...)
//   !mine <block> n <block> n ...   Track AQ: several kinds in one trip, each with its quota; `ores n`: every ore kind
//   !mine stop | status
// Registered by the afk task (tasks/registry.ts) with the movement stack; without it every command
// answers "<cmd> needs a task that can walk (...)". Farming and mining exclude each other, and both
// stop the PvE foreground behaviour (follow, come, kill) first.
import type { Logger } from '../log.ts';
import { createFarmer } from '../skills/farm/index.ts';
import type { FarmDeps, FarmOptions, FarmTask } from '../skills/farm/farmer.ts';
import { homeControlOf } from './commands-home.ts';
import { homeTripFor } from '../skills/home/trip.ts';
import { kindNames, resolveTargets, type MineTask } from '../skills/mine/miner.ts';
import { itemCountPairs, resolveItemWord, splitItemCount } from '../skills/items/catalog.ts';
import { blockMining } from '../data/mining.ts';
import type { OreMemory } from '../skills/mine/seen.ts';
import { createMinerFor } from '../skills/mine/wire.ts';
import { useCachedForests, type GatherWoodTask } from '../tasks/gatherWood.ts';
import type { Mobility } from '../tasks/mobility.ts';
import { FarmProcess } from '../tasks/process/farm.ts';
import type { ProcessManager } from '../tasks/process/manager.ts';
import { MineProcess } from '../tasks/process/mine.ts';
import { Containers } from '../world/containers.ts';
import { Hotbar } from '../world/hotbar.ts';
import type { ItemStack, PacketSource } from '../world/types.ts';
import type { Chat } from './chat.ts';
import type { ChatLine } from './text.ts';
import type { ItemClicker } from '../skills/farm/click.ts';
import type { TagLike } from './levels.ts'; // a line's level (ADR 0151)

/** Track E6: `!farm new` (chat/commands-farm-new.ts) registers here; `!farm new ...`, `!farm stop` and `!farm status` reach it. */
export interface FarmNewHook {
  run(line: ChatLine, args: readonly string[], reply: (m: string, tag?: TagLike) => void): void;
  /** Stop a running `!farm new`; its line, or undefined when none ran. */
  stop?(): string | undefined;
  /** Its part of `!farm status`. */
  status?(): string;
}
const farmNewHooks = new WeakMap<Chat, FarmNewHook>();
const farmers = new WeakMap<Chat, { farm: FarmTask; clicker: ItemClicker }>();
export function setFarmNewHook(chat: Chat, h: FarmNewHook): void {
  farmNewHooks.set(chat, h);
}
/** Track E6: the bot's one farmer (the field `!farm` works), for `!farm new` and the farm chore. */
export function farmerOf(chat: Chat): { farm: FarmTask; clicker: ItemClicker } | undefined {
  return farmers.get(chat);
}

/** What the chat commands drive (unit tests fake it). */
export interface FarmController {
  /** Start farming; the reply. */
  /** Start farming; `wait`: the old wait-and-rescan mode; `onEnd` gets the line when a following run is done. */
  /** Track E14: `onNote` gets what the farm says while it runs (what it found, a deposit, the route, a move, a take-back). */
  farm(radius: number, o?: { wait?: boolean; onEnd?: (msg: string) => void; onNote?: (msg: string, tag?: TagLike) => void }): string;
  farmStop(): string;
  farmStatus(): string;
  /** Start mining; `onEnd` gets the final line. The immediate reply. Track AQ: `kinds` = several kinds with quotas (block / n: the first and the sum). */
  mine(block: string, n: number, onEnd: (msg: string, tag?: TagLike) => void, kinds?: MineKinds): string;
  mineStop(): string;
  mineStatus(): string;
}

export const FARM_COMMANDS = ['farm', 'mine'] as const;
const NEEDS_WALK = 'needs a task that can walk (start with --walk, --home or --target realm)';
export const DEFAULT_FARM_RADIUS = 8;
/** The farm's radius: where it looks for the field (a route follows the field on, FIELD_RANGE). Was 32; 64 is four chunks, still loaded and ticked around the bot. */
export const MAX_FARM_RADIUS = 64;
/** The most one `!mine` asks for: a full inventory is a trip home (skills/home/trip.ts), so only a sanity bound, as `!gather`'s (was 9216, before that 256). */
export const MAX_MINE = 100_000;

/** Track AQ: kinds with quotas of one `!mine` (`iron_ore 8 coal_ore 16`). */
export type MineKinds = { block: string; count: number }[];

/**
 * Track AQ: `!mine` arguments: `<block> [n]` (one kind) or `<block> n <block> n ...` (several kinds, one
 * trip); `ores` names every ore kind. An error text for anything else.
 */
export function parseMineArgs(args: readonly string[]): { kinds: MineKinds } | { error: string } {
  const name = /^[a-z0-9_:]+$/i;
  // the shared item grammar (catalog.ts): the count before or after the block, a plural (`diamonds`) as the block it names
  const block = (w: string): string => resolveItemWord(w, (x) => x === 'ores' || x === 'ore' || [...kindNames(x)].some((b) => blockMining(b) !== undefined));
  const pairs = itemCountPairs(args);
  if (pairs && 'error' in pairs) return { error: `usage: !mine <block> n <block> n ... (${pairs.error})` };
  if (!pairs) {
    const s = splitItemCount(args);
    if ('error' in s || s.words.length === 0 || !name.test(s.words.join('_'))) return { error: 'usage: !mine <block> [n] | <block> n <block> n ... | stop | status' };
    const n = s.count ?? 1;
    if (n < 1 || n > MAX_MINE) return { error: `usage: !mine <block> [n 1..${MAX_MINE}]` };
    return { kinds: [{ block: block(s.words.join('_')), count: n }] };
  }
  const kinds: MineKinds = [];
  for (const p of pairs) {
    if (!name.test(p.name)) return { error: `usage: !mine <block> n <block> n ... ("${p.name}" is no block)` };
    if (p.count < 1 || p.count > MAX_MINE) return { error: `usage: !mine <block> n ... (n 1..${MAX_MINE}, got "${p.count}")` };
    const b = block(p.name);
    if (kinds.some((k) => [...kindNames(k.block)].some((x) => kindNames(b).has(x)))) return { error: `usage: !mine ... (${b} named twice)` };
    kinds.push({ block: b, count: p.count });
  }
  return { kinds };
}

export function registerFarmChat(chat: Chat, c: FarmController | undefined): void {
  if (!c) {
    for (const name of FARM_COMMANDS) {
      chat.register({
        name,
        help: '(needs walking)',
        run: ({ reply }) => {
          reply(`${name} ${NEEDS_WALK}`);
        },
      });
    }
    return;
  }
  chat.register({
    name: 'farm',
    help: `[radius] [wait] | new [n] | stop | status (harvest, replant, bone meal; follows the field as it walks and stops when nothing is ready to harvest or plant; wait: stay and re-scan every minute; default radius ${DEFAULT_FARM_RADIUS}; new: till, water, plant and fence an n x n plot by home)`,
    group: 'work', example: '!farm 8', // Track AM
    run: ({ reply, args, line }) => {
      const words = args.map((x) => x.toLowerCase());
      const a = words[0] ?? '';
      const fresh = farmNewHooks.get(chat); // Track E6
      if (a === 'new') return fresh ? fresh.run(line, words.slice(1), reply) : reply('farm new needs a task that can walk');
      if (a === 'stop') {
        const n = fresh?.stop?.();
        const f = c.farmStop();
        return reply(n && f === 'not farming' ? n : n ? `${n}; ${f}` : f);
      }
      if (a === 'status') return reply(`${c.farmStatus()}${fresh?.status ? `; ${fresh.status()}` : ''}`);
      const wait = words.includes('wait');
      const rest = words.filter((x) => x !== 'wait');
      const r = rest.length === 0 ? DEFAULT_FARM_RADIUS : Number(rest[0]);
      if (rest.length > 1 || !Number.isInteger(r) || r < 1 || r > MAX_FARM_RADIUS) return reply(`usage: !farm [radius 1..${MAX_FARM_RADIUS}] [wait] | stop | status`);
      // Track E14: what the farm says while it starts comes after the start line
      const early: string[] = [];
      let started = false;
      const note = (m: string, t?: TagLike) => (started ? reply(m, t) : early.push(m));
      reply(c.farm(r, { wait, onEnd: (m) => reply(m, 'quiet'), onNote: note }));
      started = true;
      for (const m of early.splice(0)) reply(m);
    },
  });
  chat.register({
    name: 'mine',
    help: '<block> [n] | <block> n <block> n ... | ores n | stop | status (several kinds: one trip, nearest first)',
    group: 'work', example: '!mine coal_ore 8',
    run: ({ reply, args }) => {
      const a = (args[0] ?? '').toLowerCase();
      if (a === 'stop' && args.length === 1) return reply(c.mineStop());
      if (a === 'status' && args.length === 1) return reply(c.mineStatus());
      const p = parseMineArgs(args); // Track AQ: several kinds
      if ('error' in p) return reply(p.error);
      const first = p.kinds[0]!;
      if (p.kinds.length === 1) return reply(c.mine(first.block, first.count, (m, t) => reply(m, t ?? 'quiet')));
      reply(c.mine(first.block, p.kinds.reduce((x, k) => x + k.count, 0), (m, t) => reply(m, t ?? 'quiet'), p.kinds));
    },
  });
}

/** `mining 8 coal_ore/deepslate_coal_ore`; Track AQ: `mining in one trip: 4 iron_ore, 6 coal_ore, 2 diamond_ore` */
function startText(block: string, n: number, kinds: MineKinds | undefined): string {
  if (kinds && kinds.length > 1) return `mining in one trip: ${kinds.map((k) => `${k.count} ${k.block}`).join(', ')}`;
  return `mining ${n} ${[...(block.toLowerCase() === 'ores' ? ['ores (every kind)'] : resolveTargets(block))].join('/')}`;
}

/** One line for the end of a !mine run. */
export function mineEndLine(m: MineTask): string {
  const s = m.stats;
  if (m.quotas.length > 1) {
    // Track AQ: `mine iron+coal+diamond: iron 4/4, coal 6/6, diamond 2/2 done`
    const head = `mine ${m.quotas.map((q) => q.label).join('+')}: ${m.quotaLine()}`;
    if (m.state === 'done') return `${head} done`;
    if (m.state === 'none_left') return `${head}, nothing else known${s.unsafe.length + s.skipped.length ? ` (${s.unsafe.length + s.skipped.length} skipped)` : ''}${exploredText(m)}`;
    if (m.state === 'stopped') return `${head}, stopped`;
    return `${head}, ${m.state}${m.lastError ? ` (${m.lastError})` : ''}`;
  }
  const name = m.quotas[0]?.label === 'ores' ? 'ores' : ([...m.names][0] ?? m.opts?.block ?? '?'); // Track AQ: `ores`
  const want = m.opts?.count ?? 0;
  switch (m.state) {
    case 'done':
      return `mine ${name}: ${s.mined}/${want} done`;
    case 'none_left':
      return `mine ${name}: ${s.mined}/${want}, no seen ${name} left${s.unsafe.length ? ` (${s.unsafe.length} skipped as unsafe)` : ''}${s.skipped.length ? ` (${s.skipped.length} skipped: ${s.skipped[s.skipped.length - 1]!.why})` : ''}${exploredText(m)}`; // Track AQ: the skip reason; Track BD: how far it explored
    case 'low_health':
      return `mine ${name}: stopped at ${s.mined}/${want}, health low`;
    case 'no_pickaxe':
      return `mine ${name}: stopped at ${s.mined}/${want}, ${m.lastError ?? 'no pickaxe'}`; // e.g. the pickaxe set aside to be mended
    case 'stopped':
      return `mine ${name}: stopped after ${s.mined}/${want}`;
    default:
      return `mine ${name}: ${m.state} after ${s.mined}/${want}${m.lastError ? ` (${m.lastError})` : ''}`;
  }
}

/** Track BD: `, explored 3 rounds (420 blocks dug)` when the job ran the explore fallback, else empty. */
function exploredText(m: MineTask): string {
  const s = m.stats;
  if (!s.rounds) return '';
  return `, explored ${s.rounds} round${s.rounds === 1 ? '' : 's'} (${s.exploreBlocks} blocks dug)`;
}

export interface FarmCommandDeps {
  chat: Chat;
  /** Walk (or fly) home when nothing else is queued: a mine job ended with a full inventory (it unloads there). */
  returnHome?: (why: string) => void;
  /** The connection (Hotbar / Containers listen to it, clicks are queued on it). */
  conn: PacketSource;
  /** The movement stack; undefined when the task does not walk. */
  mob: Mobility | undefined;
  /** Stop other behaviours that move the bot (PvE follow / come / kill) before farming or mining. */
  stopOthers?: () => void;
  /** The bot can act besides being spawned and ready (e.g. not on the death screen). */
  alive?: () => boolean;
  logger?: (scope: string) => Logger;
  /** Settings (Track Q's registry can drive them): bone meal on/off, mining tunnel cap. */
  useBoneMeal?: () => boolean;
  /** Track E14: setting `farmRoute` (default true: `!farm` plans the whole field and walks one route). */
  farmRoute?: () => boolean;
  /** Track E14: the task (its home logistics give the farm's take-back of seeds from the home chests). */
  task?: object;
  mineTunnelLen?: () => number;
  /** Track Z: setting `mineSeenOnly` (default false: any known ore). */
  mineSeenOnly?: () => boolean;
  /** Track AQ: setting `mineDirect` (default true: direct tunnels and shafts). */
  mineDirect?: () => boolean;
  /** Track BD: setting `mineMode` (`v3` | `baritone`). */
  mineMode?: () => string;
  /** The survival kit's tool rule (worn, set aside for mending): a pickaxe failing it ends the mine job with the reason. */
  toolOk?: (item: ItemStack) => boolean;
  /**
   * Track Z: the afk task's process manager. With it `!farm` and `!mine` are user processes
   * (pre-empted by guard / flee / night and resumed, held by `!pause`, ended by `!stop`, shown by
   * `!status`); `stopOthers` is not used then (commands stack). Without it they run directly (tests).
   */
  processes?: ProcessManager;
  /** Track Z: the task's own Hotbar and Containers (already attached to the skills); one set per bot. */
  hotbar?: Hotbar;
  containers?: Containers;
  /** Track Z: passive ore scan over the world cache's marks every this many ticks (0 = off). Default 100. */
  oreScanTicks?: number;
  /** Track Z: the afk task's gather task (`!gather`): given the remembered forests (tasks/gatherWood.ts useCachedForests). */
  gather?: GatherWoodTask;
}

/**
 * Track E14 (decision 0142): the options of one `!farm`: following, or `wait`; the route (setting farmRoute) and the
 * take-back of seeds when following; what it says goes to the owner (`onNote`).
 */
export function farmOptions(at: { x: number; y: number; z: number }, radius: number, o: { wait?: boolean; onNote?: (msg: string, tag?: TagLike) => void }, deps: Pick<FarmCommandDeps, 'farmRoute'>): FarmOptions {
  return {
    center: { x: at.x + 0.5, y: at.y, z: at.z + 0.5 },
    radius,
    follow: !o.wait,
    refill: true,
    ...(!o.wait && (deps.farmRoute?.() ?? true) ? { route: true } : {}),
    ...(o.onNote ? { say: o.onNote } : {}),
  };
}

/** Track E14: the farm's take-back from the home chests through the task's home logistics (none: says why). */
export function farmTakeHome(task: object): NonNullable<FarmDeps['takeHome']> {
  return async (want, cancelled, keepFree) => {
    const hc = homeControlOf(task);
    if (!hc) return { taken: {}, reason: 'no home logistics' };
    const r = await hc.logistics.takeLoose(cancelled, want, { keepFree });
    return { taken: r.taken, ...(r.reason ? { reason: r.reason } : {}) };
  };
}

/** Track Z: passive ore scan radius (blocks around the bot). */
export const ORE_SCAN_RADIUS = 24;

export interface FarmCommandsResult {
  farm?: FarmTask;
  mine?: MineTask;
  memory?: OreMemory;
  /** The running processes (process mode). */
  farmProcess?(): FarmProcess | undefined;
  mineProcess?(): MineProcess | undefined;
}

/**
 * Register !farm and !mine on the afk task's movement stack. Uses the task's Hotbar and Containers
 * when given (Track Z: one Containers per bot, two would each log the other's item stack responses
 * as `unknown slot`); otherwise creates its own once, at registration (before connecting, so they see
 * the first inventory packets).
 */
export function registerFarmCommands(deps: FarmCommandDeps): FarmCommandsResult {
  const { mob, conn } = deps;
  if (!mob) {
    registerFarmChat(deps.chat, undefined);
    return {};
  }
  const log = deps.logger?.('farm');
  useCachedForests(deps.gather, mob.world, mob.skills.nav.blacklist); // Track Z: !gather walks to remembered forests
  let hotbar = deps.hotbar;
  let containers = deps.containers;
  if (!hotbar || !containers) {
    hotbar ??= new Hotbar(conn, { inventory: mob.world.inventory, runtimeId: () => mob.world.self.runtimeId });
    containers ??= new Containers(conn, mob.world.inventory, log ? { logger: log } : {});
    mob.skills.attach({ hotbar, containers, source: conn });
  }
  const parts = {
    skills: mob.skills,
    world: mob.world,
    loop: mob.loop,
    source: conn,
    hotbar,
    containers,
    ready: () => mob.loop.state.ready && mob.world.self.health > 0 && (deps.alive?.() ?? true),
    ...(log ? { log } : {}),
  };
  const task = deps.task;
  const trips = deps.processes; // the trip home of a full inventory (skills/home/trip.ts; set by the home commands)
  const tripHome: FarmDeps['tripHome'] = (job) => homeTripFor(trips)?.run(job);
  const { farm, clicker } = createFarmer({ ...parts, ...(task ? { takeHome: farmTakeHome(task) } : {}), tripHome }, deps.useBoneMeal ? { useBoneMeal: deps.useBoneMeal } : {});
  farmers.set(deps.chat, { farm, clicker }); // Track E6
  const { mine, memory } = createMinerFor(parts, {
    ...(deps.mineTunnelLen ? { tunnelLen: deps.mineTunnelLen } : {}),
    ...(deps.mineSeenOnly ? { seenOnly: deps.mineSeenOnly } : {}),
    ...(deps.mineDirect ? { direct: deps.mineDirect } : {}), // Track AQ
    ...(deps.mineMode ? { mode: deps.mineMode } : {}), // Track BD
    ...(deps.toolOk ? { toolOk: deps.toolOk } : {}),
  });
  const here = () => {
    const p = mob.position();
    return p ? { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) } : undefined;
  };
  // Track Z: passive ore memory (only with a world cache: its marks make the scan cheap)
  const every = deps.oreScanTicks ?? 100;
  if (every > 0) {
    let n = 0;
    mob.loop.onBeforeStep(() => {
      if (++n % every !== 0 || !mob.world.cache || !parts.ready()) return;
      const p = mob.position();
      if (p) memory.scanMarks(p, ORE_SCAN_RADIUS);
    });
  }
  const pm = deps.processes;
  if (pm) {
    let fp: FarmProcess | undefined;
    let mp: MineProcess | undefined;
    const live = <P extends { done: boolean }>(p: P | undefined) => (p && !p.done ? p : undefined);
    registerFarmChat(deps.chat, {
      farm: (radius, o = {}) => {
        const at = here();
        if (!at) return 'farm: not ready yet';
        const m = live(mp);
        if (m) pm.stop(m, 'stopped'); // farming and mining exclude each other
        const p = new FarmProcess(farm, farmOptions(at, radius, o, deps));
        fp = pm.add(p);
        void p.result.then((s) => {
          if (s === 'done' || s === 'failed') o.onEnd?.(farm.endLine()); // Track E14: what is left empty and why
        });
        return `farming r=${radius} around ${at.x} ${at.y} ${at.z}${o.wait ? ', waiting for crops' : ', following the field'}${pm.paused ? ' (held: !resume)' : ''}`;
      },
      farmStop: () => {
        const p = live(fp);
        if (!p) return 'not farming';
        pm.stop(p, 'stopped');
        return `stopped; ${farm.summary()}`;
      },
      farmStatus: () => `${farm.summary()}${live(fp) ? '' : ' (no farm process)'}`,
      mine: (block, n, onEnd, kinds) => {
        if (!here()) return 'mine: not ready yet';
        const f = live(fp);
        if (f) pm.stop(f, 'stopped');
        const p = new MineProcess(mine, { block, count: n, ...(kinds ? { kinds } : {}) });
        p.note = (m, t) => onEnd(m, t); // the trip home's start line (normal)
        mp = pm.add(p);
        void p.result.then((s) => {
          if (s !== 'stopped') onEnd(mineEndLine(mine));
          // a full inventory away from home: go home and unload rather than idle where the job stopped (Realm death 2026-11-05)
          if (s === 'failed' && mine.lastError?.startsWith('inventory full')) deps.returnHome?.('mine: inventory full');
        });
        return `${startText(block, n, kinds)}${pm.paused ? ' (held: !resume)' : ''}`;
      },
      mineStop: () => {
        const p = live(mp);
        if (!p) return 'not mining';
        pm.stop(p, 'stopped');
        return mineEndLine(mine);
      },
      mineStatus: () => `${mine.summary()}, ${memory.size} seen (${memory.recalled} remembered)`,
    });
    return { farm, mine, memory, farmProcess: () => live(fp), mineProcess: () => live(mp) };
  }
  registerFarmChat(deps.chat, {
    farm: (radius, o = {}) => {
      const at = here();
      if (!at) return 'farm: not ready yet';
      mine.stop();
      deps.stopOthers?.();
      void farm.start(farmOptions(at, radius, o, deps)).then((s) => {
        if (s === 'done' || s === 'failed') o.onEnd?.(farm.endLine());
      });
      return `farming r=${radius} around ${at.x} ${at.y} ${at.z}${o.wait ? ', waiting for crops' : ', following the field'}`;
    },
    farmStop: () => {
      const was = farm.running;
      farm.stop();
      return was ? `stopped; ${farm.summary()}` : 'not farming';
    },
    farmStatus: () => farm.summary(),
    mine: (block, n, onEnd, kinds) => {
      if (!here()) return 'mine: not ready yet';
      farm.stop();
      deps.stopOthers?.();
      const run = mine.start({ block, count: n, ...(kinds ? { kinds } : {}) });
      void run.then(() => {
        if (mine.state !== 'stopped') onEnd(mineEndLine(mine));
      });
      return startText(block, n, kinds);
    },
    mineStop: () => {
      const was = mine.running;
      mine.stop();
      return was ? mineEndLine(mine) : 'not mining';
    },
    mineStatus: () => `${mine.summary()}, ${mine.status().seen as number} seen`,
  });
  return { farm, mine, memory };
}
