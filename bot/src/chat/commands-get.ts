// `!get <item> [n]` (docs/get.md), owner-only like every command: one front door
// to gathering, mining, hunting and farming. The catalog (skills/items/catalog.ts) says how an item
// is got; the command runs the existing command for it as the owner (`!gather 16`, `!mine coal_ore 8`,
// `!food 6`, `!kill spider 6`, `!farm`), so the processes, their replies and !stop work as before:
//
//   !get <item> [n] | [n] <item>    getting 16 oak_log: gathering wood    (then the command's own replies)
//   !get stop                       stops whichever job `!get` started (or any gather / mine / food / farm)
//   !get status                     get: 4 coal via !mine coal_ore 4: mine coal_ore 2/4 (dig, 0 skipped); stash: ...
//   !get bread                      get: I do not know how to get bread; I can get: wood (...), ores (...), ...
//   !get iron 8 coal 16             several ores in one trip (`!mine iron_ore 8 coal_ore 16`)
//   !get ores 32                    every ore kind, 32 blocks in all (`!mine ores 32`)
//
// Farming runs one round of the field around the bot (until nothing is left to do), or until n of
// that crop were harvested, then the farm process is stopped. The stash step (skills/container/
// stash.ts) is built here once per bot on the task's shared Containers and registered for the work
// processes (mine and food find it through the ProcessManager, the gather task gets it set); a
// control change of the manager (guard, flee, night, a new command) cancels a running stash step.
import type { Containers } from '../world/containers.ts';
import type { Logger } from '../log.ts';
import { setStash, Stash, stashFor, stepLine } from '../skills/container/stash.ts';
import { heldBySave } from '../skills/test/guard.ts';
import { throwAway, throwDeps } from '../skills/inventory/thrown.ts';
import { breakBlocker } from '../skills/nav/actions.ts';
import { lookup, lookupMulti, parseGetArgs, unknownReply, type Lookup } from '../skills/items/catalog.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import { settingsMover } from '../tasks/process/goto.ts';
import type { Process, ProcessManager } from '../tasks/process/manager.ts';
import { MineProcess } from '../tasks/process/mine.ts';
import { FarmProcess } from '../tasks/process/farm.ts';
import type { ChatLine } from './text.ts';
import type { TagLike } from './levels.ts';
import { survivalKitOf } from './commands-survival.ts';
import { smeltInputsOf } from '../skills/food/smelt.ts';
import { cutWords } from './style.ts';


/** The processes `!get` may start (by the command it runs). */
export const GET_PROCESSES: Record<string, string> = { gather: 'gather', mine: 'mine', food: 'food', kill: 'kill', farm: 'farm' };
/** Farm: how often the round / crop count is checked (ms). */
const FARM_CHECK_MS = 1000;

export interface GetExtra {
  /** The afk task's shared Containers (the stash step counts its round trips on it). */
  containers?: Containers | undefined;
  /** Logger for the stash and get lines. */
  logger?: Logger | undefined;
}

type Found = Extract<Lookup, { command: string }>;

export interface GetJob {
  item: Found;
  /** `mine coal_ore 4` */
  command: string;
  process: Process | undefined;
  startedAt: number;
  timer?: ReturnType<typeof setInterval> | undefined;
}

/** `getting 16 oak_log: gathering wood (any log kind counts)` */
export function startLine(f: Found): string {
  const what = f.strategy === 'farm' && f.count === 0 ? f.item : `${f.count} ${f.item}`;
  const how = f.strategy === 'farm' && f.count === 0 ? `${f.doing} (one round of the field)` : f.doing;
  return `getting ${what}: ${how}${f.note ? ` (${f.note})` : ''}`;
}

/**
 * Track RF4: the item a one-kind mine names at its end (`mine cobblestone: 64/64 done`, not `mine stone`): the catalog's
 * item when it is not the block mined and is what is counted (flint and snow count the blocks dug: their block is named).
 */
export function asked(f: Found, multi = false): string | undefined {
  if (multi || f.strategy !== 'mine' || f.note || !f.target || f.target === 'ores' || f.item === f.target) return undefined;
  return f.item;
}

/** Everything `!get` needs from the bot, faked in the unit tests. */
export interface GetHost {
  /** Run a chat command as the owner who typed `line` (`mine coal_ore 4`, no prefix). */
  dispatch(line: ChatLine, command: string): void;
  processes: Pick<ProcessManager, 'userProcesses' | 'stop' | 'find'>;
  stash?: Stash | undefined;
}

export class GetController {
  private readonly h: GetHost;
  job: GetJob | undefined;
  /** `getting 16 iron: the chests hold 128 (!bring iron 16 fetches it)` when the chests already hold enough (set by commands-bring.ts; `!get` still makes new ones). */
  stockHint: ((f: Found, typed: string) => string | undefined) | undefined;
  /**
   * items the catalog does not know but a recipe makes (`stone_pickaxe`, `bed`) and `!get kit`: the obtain
   * job (chat/commands-kit.ts). Returns false when it does not take the item (the catalog's reply then).
   */
  obtain: { run(line: ChatLine, name: string, n: number | undefined, reply: (m: string, tag?: TagLike) => void): boolean; stop(): string | undefined; status(): string | undefined; last?(): { line: string; at: number } | undefined } | undefined;

  constructor(h: GetHost) {
    this.h = h;
  }

  /** `!get <args>`: the reply (the command it runs then answers for itself); a line's tag goes through (cannot get it: an alert, decision 0164). */
  run(line: ChatLine, args: readonly string[], reply: (m: string, tag?: TagLike) => void): void {
    const a = (args[0] ?? '').toLowerCase();
    if (args.length === 0) return reply('usage: !get <item> [n] | stop | status');
    if (args.length === 1 && a === 'stop') {
      const o = this.obtain?.stop();
      return reply(o ?? this.stop());
    }
    if (args.length === 1 && a === 'status') return reply(this.obtain?.status() ?? this.status());
    const kit = a === 'kit' || (a === 'iron' && args.length === 2 && args[1]!.toLowerCase() === 'kit'); // `!get kit iron`, `!get iron kit`
    if (kit && this.obtain?.run(line, args.map((x) => x.toLowerCase()).join('_'), undefined, reply)) return;
    // several ores with a count each: one `!mine` job, one trip
    const multi = lookupMulti(args);
    if (multi && 'error' in multi) return reply(`usage: !get <item> n <item> n ... (${multi.error})`);
    const p = multi ? undefined : parseGetArgs(args);
    if (p && 'error' in p) return reply(`usage: !get <item> [n] (${p.error})`);
    // a smelted item (`iron_ingot`, `glass`) is mined or gathered, then smelted: the obtain job's (plain `!get iron` still mines raw iron)
    if (p && smeltInputsOf(p.name) && this.obtain?.run(line, p.name, p.count, reply)) return;
    const f: Lookup = multi ? { ...multi.items[0]!, item: multi.items.map((x) => `${x.count} ${x.item}`).join(', '), count: multi.items.reduce((a, x) => a + x.count, 0), command: multi.command, doing: `mining ${multi.items.map((x) => x.target).join(', ')} in one trip` } : lookup(p!.name, p!.count);
    if (f.strategy === 'unknown') {
      if (p && this.obtain?.run(line, p.name, p.count, reply)) return;
      return reply(unknownReply(f.name));
    }
    this.obtain?.stop();
    this.clearJob();
    const hint = p ? this.stockHint?.(f, p.name) : undefined; // a single kind; a multi-kind job has no hint
    const cut = p?.count !== undefined && p.count > f.count ? ` (asked ${p.count}, at most ${f.count})` : ''; // the catalog clamps to the command's maximum
    reply((hint ? `${hint}; ${f.doing} anyway${f.note ? ` (${f.note})` : ''}` : multi ? `getting ${f.item}: ${f.doing}` : startLine(f)) + cut);
    const kind = f.command.split(' ')[0]!;
    const before = new Set(this.h.processes.userProcesses());
    this.h.dispatch(line, f.command);
    const started = this.h.processes.userProcesses().find((x) => !before.has(x) && x.name === GET_PROCESSES[kind]);
    // Track RF4: a mine for another item (`!get cobblestone` mines stone) ends naming the item asked for
    const label = asked(f, !!multi);
    if (label && started instanceof MineProcess) started.askedFor(label);
    // (Track RF13: the crop asked for stays carried: the farm's end puts no seed surplus in its chest)
    if (started instanceof FarmProcess) started.opts.stash = false;
    const job: GetJob = { item: f, command: f.command, process: started, startedAt: Date.now() };
    this.job = job;
    if (f.strategy === 'farm' && started) job.timer = setInterval(() => this.checkFarm(job, reply), FARM_CHECK_MS);
  }

  /** Farm: one round of the field, or n of the crop harvested: stop the farm process. */
  private checkFarm(job: GetJob, reply: (m: string) => void): void {
    const p = job.process;
    const task = (p as unknown as { task?: { state: string; stats: { harvested: number; harvestedByCrop: Record<string, number>; rounds: number } } } | undefined)?.task;
    if (!p || p.done || !task) return this.clearJob(job);
    const st = task.stats;
    const got = st.harvestedByCrop[job.item.target ?? ''] ?? 0;
    const want = job.item.count;
    const enough = want > 0 ? got >= want : task.state === 'waiting' && st.rounds >= 1;
    if (!enough) return;
    this.h.processes.stop(p, 'stopped');
    this.clearJob(job);
    reply(`get ${job.item.item}: ${got} ${job.item.target ?? ''} harvested (${st.harvested} crops in all)${want > 0 ? '' : ', the field is done'}`);
  }

  private clearJob(job: GetJob | undefined = this.job): void {
    if (job?.timer) clearInterval(job.timer);
    if (job) job.timer = undefined;
  }

  /** The process `!get` started, if it still runs; else any running gather / mine / food / farm. */
  private running(): Process | undefined {
    const p = this.job?.process;
    if (p && !p.done) return p;
    const names = new Set(Object.values(GET_PROCESSES));
    return this.h.processes.userProcesses().find((x) => names.has(x.name) && !x.done);
  }

  stop(): string {
    const p = this.running();
    this.clearJob();
    if (!p) return 'get: nothing to stop';
    const line = p.status().line;
    this.h.processes.stop(p, 'stopped');
    return `stopped ${line}`;
  }

  status(): string {
    const p = this.running();
    const s = this.h.stash;
    const last = s?.attempts[s.attempts.length - 1];
    const stash = s ? `; stash: ${s.stats.attempts} attempts (${s.stats.ok} ok, ${s.stats.full} full)${last ? `, last: ${last.steps.map(stepLine).join('; ') || 'nothing to move'}` : ''}` : '';
    // an obtain job that ended after the last plain `!get` is the last (seen: `get: idle (last: 8 oak_log via
    // !gather 8)` right after `get oak_planks: done in 111 s, 3 steps`)
    const ob = this.obtain?.last?.();
    if (!p && ob && (!this.job || ob.at >= this.job.startedAt)) return `get: idle (last: ${cutWords(ob.line, 160)})${stash}`;
    if (!p) return `get: idle${this.job ? ` (last: ${this.job.item.count || ''} ${this.job.item.item} via !${this.job.command})` : ''}${stash}`;
    const job = this.job;
    const j = job?.process === p ? `${job.item.count || ''} ${job.item.item} via !${job.command}: ` : '';
    return `get: ${j}${p.status().line}${stash}`;
  }

  dispose(): void {
    this.clearJob();
  }
}

/** Every controller by task (tests and !status). */
const controllers = new WeakMap<object, GetController>();

export function getControllerOf(task: object): GetController | undefined {
  return controllers.get(task);
}

/**
 * Register `!get` on the afk task (tasks/registry.ts, one line) and build the bot's stash step.
 * Without walking it answers `get needs a task that can walk`.
 */
export function registerGetCommands(d: CommandDeps, extra: GetExtra = {}): GetController | undefined {
  const { processes, mobility: mob } = d;
  if (!processes || !mob) {
    d.chat.register({ name: 'get', help: '(needs walking)', run: ({ reply }) => reply(d.needsWalking('get')) });
    return undefined;
  }
  const log = extra.logger ?? d.log;
  const world = mob.world;
  const stash =
    stashFor(processes) ??
    new Stash({
      skills: settingsMover(mob.skills, d.settings),
      inventory: world.inventory,
      blockAt: (p) => world.blockAt(p),
      position: () => mob.position(),
      settings: d.settings,
      ...(extra.containers ? { containers: extra.containers } : {}),
      drop: (name, n) => survivalKitOf(d.task)?.drop(name, n) ?? Promise.resolve({ ok: false, dropped: 0, reason: 'no survival kit' }),
      log,
      say: (m) => d.chat.say(m),
      ...(d.pve ? { selectHotbar: (slot: number) => void d.pve!.hotbar.select(slot) } : {}), // the chosen box is the one placed
      toHotbar: (slot) => survivalKitOf(d.task)?.hotbar(slot) ?? Promise.resolve(undefined), // same-coloured boxes: the chosen one into the hotbar
      waitTicks: (n) => mob.loop.waitTicks(n), // a busy junk drop is tried again
      // junk thrown away from the job, walked away from; Track RF11: away from where the job walks next (its next work)
      throwAway: (drops) => throwAway({ ...throwDeps(mob, () => survivalKitOf(d.task)?.thrown, drops), goesTo: () => processes.nextWalk?.() }),
      cameBack: (n) => survivalKitOf(d.task)?.thrown?.cameBack(n) ?? false, // picked back up: not thrown again here
      breakBlocker: (p) => breakBlocker(mob.skills.nav.grid, p.x, p.y, p.z, mob.skills.nav.breakRules()), // a mine shaft: dig a cell for the box
      held: () => heldBySave(d.task, 'the stash step'), // no stash while a !test inv save waits
    });
  setStash(processes, stash);
  // a pre-emption (guard, flee, night) or a new command moves control: the stash step stops
  const offControl = processes.onHandover(() => { // Track RF7: before the new holder starts (its walk is not this step's)
    if (stash.busy) stash.cancel();
  });
  const g = d.task.gather?.task;
  if (g) g.stash = { ifFull: (job) => stash.ifFull(job) };
  const c = new GetController({
    dispatch: (line, command) => d.chat.handle({ ...line, body: `${d.chat.prefix}${command}`, message: `${d.chat.prefix}${command}` }),
    processes,
    stash,
  });
  controllers.set(d.task, c);
  const stop = d.task.stop.bind(d.task);
  d.task.stop = () => {
    c.dispose();
    offControl();
    stop();
  };
  d.chat.register({
    name: 'get',
    help: '<item> [n] [<item> n ...] | ores n | kit | stop | status (makes wood, ore, stone, food, crops, and what a recipe makes from them; never from chests)',
    tier: 'front', group: 'work', example: '!get wood 16', auto: 'the stash step: a full inventory during a job goes into stashChest, the job chest or a carried shulker box, then junk is dropped',
    run: ({ line, args, reply }) => {
      c.run(line, args, reply);
    },
  });
  log.info('get: !get and the stash step ready');
  return c;
}
