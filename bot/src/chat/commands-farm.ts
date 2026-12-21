// Farming and legit-mining chat commands (docs/farming.md,
// docs/mining.md), owner-only like every command:
//   !farm [radius]          farm the farmland within radius (default 8, 1..32) of where the bot stands:
//                           harvest, replant, bone meal, deposit into the nearest chest; until !farm stop
//   !farm stop | status
//   !mine <block> [n]       mine n (default 1, up to 9216) seen blocks of that kind (`coal`, `iron_ore`, ...)
//   !mine <block> n <block> n ...   several kinds in one trip, each with its quota; `ores n`: every ore kind
//   !mine stop | status
// Registered by the afk task (tasks/registry.ts) with the movement stack; without it every command
// answers "<cmd> needs a task that can walk (...)". Farming and mining exclude each other, and both
// stop the PvE foreground behaviour (follow, come, kill) first.
import type { Logger } from '../log.ts';
import { createFarmer } from '../skills/farm/index.ts';
import type { FarmDeps, FarmOptions, FarmTask } from '../skills/farm/farmer.ts';
import { homeAreaOf, homeControlOf } from './commands-home.ts';
import { survivalKitOf } from './commands-survival.ts';
import { homeTripFor, tooFarToUnload } from '../skills/home/trip.ts';
import { kindNames, minedCount, resolveTargets, type MineTask } from '../skills/mine/miner.ts';
import { itemCountPairs, resolveItemWord, splitItemCount } from '../skills/items/catalog.ts';
import { blockMining } from '../data/mining.ts';
import type { OreMemory } from '../skills/mine/seen.ts';
import { createMinerFor } from '../skills/mine/wire.ts';
import { useCachedForests, type GatherWoodTask } from '../tasks/gatherWood.ts';
import type { Mobility } from '../tasks/mobility.ts';
import { FarmProcess } from '../tasks/process/farm.ts';
import type { ProcessManager } from '../tasks/process/manager.ts';
import { MineProcess, mineEnd, mineLabel } from '../tasks/process/mine.ts';
import { stateWord } from '../tasks/process/result.ts';
import { Containers } from '../world/containers.ts';
import { Hotbar } from '../world/hotbar.ts';
import type { ItemStack, PacketSource, Vec3 } from '../world/types.ts';
import type { Chat } from './chat.ts';
import type { ChatLine } from '../core/text.ts';
import type { ItemClicker } from '../skills/farm/click.ts';
import type { TrampleWatch } from '../skills/farm/trample.ts';
import { asEnd, END_LINE, type TagLike } from '../core/levels.ts'; // a line's level (decision 0151)
import { EXTRA_CROPS, extraKindOf, type ExtraKind } from '../skills/farm/extra.ts'; // Track FD1

/** `!farm new` (chat/commands-farm-new.ts) registers here; `!farm new ...`, `!farm stop` and `!farm status` reach it. */
export interface FarmNewHook {
  run(line: ChatLine, args: readonly string[], reply: (m: string, tag?: TagLike) => void): void;
  /** Stop a running `!farm new`; its line, or undefined when none ran. */
  stop?(): string | undefined;
  /** Its part of `!farm status`. */
  status?(): string;
}
const farmNewHooks = new WeakMap<Chat, FarmNewHook>();
const farmers = new WeakMap<Chat, { farm: FarmTask; clicker: ItemClicker; watch: TrampleWatch }>();
export function setFarmNewHook(chat: Chat, h: FarmNewHook): void {
  farmNewHooks.set(chat, h);
}
/** the bot's one farmer (the field `!farm` works), for `!farm new` and the farm chore. */
export function farmerOf(chat: Chat): { farm: FarmTask; clicker: ItemClicker; watch: TrampleWatch } | undefined {
  return farmers.get(chat);
}

/** What the chat commands drive (unit tests fake it). */
export interface FarmController {
  /** Start farming; the reply. */
  /** Start farming; `wait`: the old wait-and-rescan mode; `onEnd` gets the line when a following run is done. */
  /** `onNote` gets what the farm says while it runs (what it found, a deposit, the route, a move, a take-back). */
  /** `only` (Track FD1): one other crop (`!farm melon`): the farmland is left alone. */
  farm(radius: number, o?: { wait?: boolean; only?: ExtraKind; onEnd?: (msg: string, full?: string) => void; onNote?: (msg: string, tag?: TagLike) => void }): string;
  farmStop(): string;
  farmStatus(): string;
  /** Start mining; `onEnd` gets the final line. The immediate reply. `kinds` = several kinds with quotas (block / n: the first and the sum). */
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

/** kinds with quotas of one `!mine` (`iron_ore 8 coal_ore 16`). */
export type MineKinds = { block: string; count: number }[];

/**
 * `!mine` arguments: `<block> [n]` (one kind) or `<block> n <block> n ...` (several kinds, one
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
    help: `[radius] [wait] [crop] | new [n] | stop | status (harvest, replant, bone meal; then the melons, pumpkins, sugar cane, sweet berries, cocoa and nether wart near; follows the field as it walks and stops when nothing is ready to harvest or plant; wait: stay and re-scan every minute; crop: that one only (melon, pumpkin, sugar_cane, sweet_berries, cocoa, nether_wart); default radius ${DEFAULT_FARM_RADIUS}; new: till, water, plant and fence an n x n plot by home)`,
    group: 'work', example: '!farm 8',
    run: ({ reply, args, line }) => {
      const words = args.map((x) => x.toLowerCase());
      const a = words[0] ?? '';
      const fresh = farmNewHooks.get(chat);
      if (a === 'new') return fresh ? fresh.run(line, words.slice(1), reply) : reply('farm new needs a task that can walk');
      if (a === 'stop') {
        const n = fresh?.stop?.();
        const f = c.farmStop();
        return reply(n && f === 'not farming' ? n : n ? `${n}; ${f}` : f);
      }
      if (a === 'status') return reply(`${c.farmStatus()}${fresh?.status ? `; ${fresh.status()}` : ''}`);
      const wait = words.includes('wait');
      // Track FD1: a crop named (`!farm melon`, `!farm 16 sugar cane`): that one only
      const crops = words.filter((x) => x !== 'wait' && Number.isNaN(Number(x)));
      const only = crops.length ? extraKindOf(crops.join('_')) : undefined;
      if (crops.length && !only) return reply(`usage: !farm [radius 1..${MAX_FARM_RADIUS}] [wait] [crop: melon, pumpkin, sugar_cane, sweet_berries, cocoa, nether_wart] | stop | status ("${crops.join(' ')}" is no crop I farm alone)`);
      const rest = words.filter((x) => x !== 'wait' && !crops.includes(x));
      const r = rest.length === 0 ? DEFAULT_FARM_RADIUS : Number(rest[0]);
      if (rest.length > 1 || !Number.isInteger(r) || r < 1 || r > MAX_FARM_RADIUS) return reply(`usage: !farm [radius 1..${MAX_FARM_RADIUS}] [wait] [crop] | stop | status`);
      // what the farm says while it starts comes after the start line
      const early: string[] = [];
      let started = false;
      const note = (m: string, t?: TagLike) => (started ? reply(m, t) : early.push(m));
      // Track RF44 (Realm check 41): the game gets the end's short line, the panel and the log the whole one too (the
      // done line of a terraced field was 326 characters in chat)
      // (Track RF53: through the end-line rule of every job, LineTag.end, the farm's short line its short words)
      const onEnd = (m: string, full?: string): void => reply(full ?? m, { ...END_LINE, end: m });
      reply(c.farm(r, { wait, ...(only ? { only } : {}), onEnd, onNote: note }));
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
      const p = parseMineArgs(args); // several kinds
      if ('error' in p) return reply(p.error);
      const first = p.kinds[0]!;
      if (p.kinds.length === 1) return reply(c.mine(first.block, first.count, (m, t) => reply(m, asEnd(t))));
      reply(c.mine(first.block, p.kinds.reduce((x, k) => x + k.count, 0), (m, t) => reply(m, asEnd(t)), p.kinds));
    },
  });
}

/** `mining 8 coal_ore/deepslate_coal_ore`; `mining in one trip: 4 iron_ore, 6 coal_ore, 2 diamond_ore` */
function startText(block: string, n: number, kinds: MineKinds | undefined): string {
  if (kinds && kinds.length > 1) return `mining in one trip: ${kinds.map((k) => `${k.count} ${k.block}`).join(', ')}`;
  return `mining ${n} ${[...(block.toLowerCase() === 'ores' ? ['ores (every kind)'] : resolveTargets(block))].join('/')}`;
}

/** One line for the end of a !mine run. */
export function mineEndLine(m: MineTask): string {
  const s = m.stats;
  if (m.quotas.length > 1) {
    // `mine iron+coal+diamond: iron 4/4, coal 6/6, diamond 2/2 done`
    const head = `mine ${m.quotas.map((q) => q.label).join('+')}: ${m.quotaLine()}`;
    if (m.state === 'done') return `${head} done`;
    if (m.state === 'none_left') return `${head}, nothing else known${s.unsafe.length + s.skipped.length ? ` (${s.unsafe.length + s.skipped.length} skipped)` : ''}${exploredText(m)}`;
    if (m.state === 'stopped') return `${head}, stopped`;
    return `${head}, ${m.state}${m.lastError ? ` (${m.lastError})` : ''}`;
  }
  const name = mineLabel(m) ?? (m.quotas[0]?.label === 'ores' ? 'ores' : ([...m.names][0] ?? m.opts?.block ?? '?')); // `ores`; Track RF4: `!get`'s item
  const want = m.opts?.count ?? 0;
  const got = minedCount(m); // a kind whose drops a pillar places: the items the job holds (the inventory)
  if (m.state === 'done') return `mine ${name}: ${got}/${want} done`;
  if (m.state === 'stopped') return `mine ${name}: stopped after ${got}/${want}`;
  // the why of the job's result (tasks/process/mine.ts mineEnd): the note, the queue and the panel say the same words
  const r = mineEnd(m, m.state, want);
  return `mine ${name}: ${stateWord(r.state)}: ${r.why ?? `${got}/${want}`}`;
}

/** `, explored 3 rounds (420 blocks dug)` when the job ran the explore fallback, else empty. */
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
  /** Settings (the settings registry can drive them): bone meal on/off, mining tunnel cap. */
  useBoneMeal?: () => boolean;
  /** setting `farmRoute` (default true: `!farm` plans the whole field and walks one route). */
  farmRoute?: () => boolean;
  /** Track FD1: the unload chore's settings the farm's deposit keeps to (autoUnload, foodReserve, seedReserve, fireworksKeep, milkKeep). */
  keepRules?: FarmDeps['keepRules'];
  /** the task (its home logistics give the farm's take-back of seeds from the home chests). */
  task?: object;
  mineTunnelLen?: () => number;
  /** setting `mineSeenOnly` (default false: any known ore). */
  mineSeenOnly?: () => boolean;
  /** setting `mineDirect` (default true: direct tunnels and shafts). */
  mineDirect?: () => boolean;
  /** setting `mineMode` (`v3` | `baritone`). */
  mineMode?: () => string;
  /** The survival kit's tool rule (worn, set aside for mending): a pickaxe failing it ends the mine job with the reason. */
  toolOk?: (item: ItemStack) => boolean;
  /**
   * the afk task's process manager. With it `!farm` and `!mine` are user processes
   * (pre-empted by guard / flee / night and resumed, held by `!pause`, ended by `!stop`, shown by
   * `!status`); `stopOthers` is not used then (commands stack). Without it they run directly (tests).
   */
  processes?: ProcessManager;
  /** the task's own Hotbar and Containers (already attached to the skills); one set per bot. */
  hotbar?: Hotbar;
  containers?: Containers;
  /** passive ore scan over the world cache's marks every this many ticks (0 = off). Default 100. */
  oreScanTicks?: number;
  /** the afk task's gather task (`!gather`): given the remembered forests (tasks/gatherWood.ts useCachedForests). */
  gather?: GatherWoodTask;
}

/**
 * decision 0142: the options of one `!farm`: following, or `wait`; the route (setting farmRoute) and the
 * take-back of seeds when following; what it says goes to the owner (`onNote`).
 */
export function farmOptions(at: { x: number; y: number; z: number }, radius: number, o: { wait?: boolean; only?: ExtraKind; onNote?: (msg: string, tag?: TagLike) => void }, deps: Pick<FarmCommandDeps, 'farmRoute'>): FarmOptions {
  return {
    ...(o.only ? { only: o.only } : {}),
    center: { x: at.x + 0.5, y: at.y, z: at.z + 0.5 },
    radius,
    follow: !o.wait,
    refill: true,
    // (Track RF13: a run done stores the seeds the field needs no more in its chest)
    stash: true,
    ...(!o.wait && (deps.farmRoute?.() ?? true) ? { route: true } : {}),
    ...(o.onNote ? { say: o.onNote } : {}),
  };
}

/**
 * Track RF46 (Realm check 43): what becomes of seeds the end's stash could not store (FarmOptions.afterStash): in the home
 * area the home chore stores them; out of it, within the trip's cap, the bot walks home with them (the farm's caller);
 * past the cap the line names `!home go`. On the Realm a run ended 65 off home with 206 carrots over the keep, out of the
 * home area (no chore there), and stayed there.
 */
export function afterStashOf(task: object | undefined, position: () => Vec3 | undefined): () => 'walk' | 'chore' | 'far' | undefined {
  return () => {
    const home = (task as { home?: { get(): Vec3 | undefined } } | undefined)?.home?.get();
    if (!task || !home) return undefined;
    if (homeAreaOf(task)()?.inside) return 'chore';
    return tooFarToUnload(position(), home) ? 'far' : 'walk';
  };
}

/** Track RF46: the walk home's reason for the seeds the end's stash left (`farm: 206 carrot to store at home`). */
export function unstashedWhy(left: Readonly<Record<string, number>>): string {
  return `farm: ${Object.entries(left).map(([k, v]) => `${v} ${k}`).join(', ')} to store at home`;
}

/** the farm's take-back from the home chests through the task's home logistics (none: says why). */
export function farmTakeHome(task: object): NonNullable<FarmDeps['takeHome']> {
  return async (want, cancelled, keepFree) => {
    const hc = homeControlOf(task);
    if (!hc) return { taken: {}, reason: 'no home logistics' };
    const r = await hc.logistics.takeLoose(cancelled, want, { keepFree });
    return { taken: r.taken, ...(r.reason ? { reason: r.reason } : {}) };
  };
}

/** passive ore scan radius (blocks around the bot). */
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
 * when given (one Containers per bot, two would each log the other's item stack responses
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
  useCachedForests(deps.gather, mob.world, mob.skills.nav.blacklist); // !gather walks to remembered forests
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
  // Track RF44: a bite under way holds the farm's next dig, plant, till or bone meal (its click or slot change cut the bite)
  const eating = (): boolean => (task ? survivalKitOf(task)?.eater.busy === true : false);
  // Track RF46: the home logistics' chest memory (the world cache's, else theirs): the end's stash takes a chest near the field
  const chests = task ? () => homeControlOf(task)?.memory() : undefined;
  const { farm, clicker, watch } = createFarmer({ ...parts, ...(task ? { takeHome: farmTakeHome(task) } : {}), tripHome, eating, ...(chests ? { chests } : {}) }, { ...(deps.useBoneMeal ? { useBoneMeal: deps.useBoneMeal } : {}), ...(deps.keepRules ? { keepRules: deps.keepRules } : {}) });
  farmers.set(deps.chat, { farm, clicker, watch });
  const afterStash = afterStashOf(task, () => mob.position()); // (Track RF46)
  const { mine, memory } = createMinerFor(parts, {
    ...(deps.mineTunnelLen ? { tunnelLen: deps.mineTunnelLen } : {}),
    ...(deps.mineSeenOnly ? { seenOnly: deps.mineSeenOnly } : {}),
    ...(deps.mineDirect ? { direct: deps.mineDirect } : {}),
    ...(deps.mineMode ? { mode: deps.mineMode } : {}),
    ...(deps.toolOk ? { toolOk: deps.toolOk } : {}),
  });
  const here = () => {
    const p = mob.position();
    return p ? { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) } : undefined;
  };
  // passive ore memory (only with a world cache: its marks make the scan cheap)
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
        const p = new FarmProcess(farm, { ...farmOptions(at, radius, o, deps), afterStash });
        fp = pm.add(p);
        void p.result.then((s) => {
          if (s === 'done' || s === 'failed') o.onEnd?.(farm.endShort(), farm.endLine()); // what is left empty and why
          // Track RF46: the seeds the end's stash left go home with the bot (its line said so)
          if (s === 'done' && farm.unstashed && afterStash() === 'walk') deps.returnHome?.(unstashedWhy(farm.unstashed));
        });
        return `farming r=${radius} around ${at.x} ${at.y} ${at.z}${o.only ? `, ${EXTRA_CROPS[o.only].label} only` : o.wait ? ', waiting for crops' : ', following the field'}${pm.paused ? ' (held: !resume)' : ''}`;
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
          // never past the trip's cap: the end line said `!home go sends me home` (an e2e walked 5 000 blocks after it)
          const home = (deps.task as { home?: { get(): Vec3 | undefined } } | undefined)?.home?.get();
          if (s === 'failed' && mine.lastError?.startsWith('inventory full') && !tooFarToUnload(mob.position(), home)) deps.returnHome?.('mine: inventory full');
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
      void farm.start({ ...farmOptions(at, radius, o, deps), afterStash }).then((s) => {
        if (s === 'done' || s === 'failed') o.onEnd?.(farm.endShort(), farm.endLine());
        if (s === 'done' && farm.unstashed && afterStash() === 'walk') deps.returnHome?.(unstashedWhy(farm.unstashed)); // (Track RF46)
      });
      return `farming r=${radius} around ${at.x} ${at.y} ${at.z}${o.only ? `, ${EXTRA_CROPS[o.only].label} only` : o.wait ? ', waiting for crops' : ', following the field'}`;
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
