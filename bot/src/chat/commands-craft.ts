// docs/crafting.md: crafting commands and the compaction step of `!unload`.
//   !craft <item> [n]      make n (default 1) of an item through the normal screens: the inventory's
//                          2 x 2 grid, or a crafting table (one within reach, else the bot places the
//                          one it carries, or crafts one from planks, and picks it up again)
//   !compact [kind]        craft every compactable kind carried (raw iron / copper / gold, ingots, gems,
//                          coal, redstone, lapis: 9 -> 1 storage block), or one kind
// Both run as a user process (PRIORITY.user 40): `!stop` ends them between batches, a pre-emption
// (flee, guard, night) pauses them and the job runs again for what is left. The unload hook: the
// unload plan carries `compact` steps (skills/home/unloader.ts + skills/craft/compact.ts) and this
// module installs the runner that crafts them (`setCompactRunner`); the unload job runs it before its
// moves, under its own serial lock, and says `compacted 54 raw_iron into 6 raw_iron_block`.
// Never consumed: anything `!drop items` keeps (tools, armour, food, totems, shulker boxes, ender
// chests), the flight kit, and the `craftReserve` setting's counts.
import { parseReserve, type RuntimeSettings } from '../config/settings.ts';
import type { Logger } from '../log.ts';
import { compactAll, compactLine, installCompactPlanner, COMPACT_KINDS, type CompactDone } from '../skills/craft/compact.ts';
import { carried, chainText, planChain, type ChainOptions, type ChainPlan, type ChainStep } from '../skills/craft/chain.ts';
import { itemAlias, nextAction } from '../skills/items/obtain.ts';
import { resolveItemWord, splitItemCount } from '../skills/items/catalog.ts';
import { isItemName } from '../skills/container/chest.ts';
import { Crafter, craftLine, type CraftResult } from '../skills/craft/crafter.ts';
import { BLADE_ITEMS } from '../tasks/process/blade.ts';
import { buildNeedOf } from '../tasks/process/build.ts';
import { RecipeIndex, usedText } from '../skills/craft/recipes.ts';
import { isFlightKitItem } from '../skills/fly/kit.ts';
import { setCompactPlanner, setCompactRunner } from '../skills/home/unloader.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import { BaseProcess, PRIORITY, type ProcessKind, type ProcessManager, type ProcessStatus } from '../tasks/process/manager.ts';
import type { Containers } from '../world/containers.ts';
import { keepOnDropItems } from './commands-survival.ts';
import { plural } from './style.ts';
import { INGREDIENT_ONLY_FOR, keepFor } from '../skills/home/ender.ts'; // Track EC1
import { END_LINE } from './levels.ts'; // Track RF53: job end lines

export const CRAFT_COMMANDS = ['craft', 'compact'] as const;

export interface CraftExtra {
  /** The afk task's shared Containers (the screens are watched on it). */
  containers?: Containers | undefined;
  logger?: Logger | undefined;
}

/** `chain` are the crafts made first (planks, sticks, the table: skills/craft/chain.ts). */
export type CraftJob = { kind: 'craft'; item: string; n: number; chain?: ChainStep[] } | { kind: 'compact'; only?: string };

/** What the process drives (the Crafter in production, fakes in the unit tests). */
export interface CraftRunner {
  craft(cancelled: () => boolean, item: string, n: number): Promise<CraftResult>;
  /** Cancel the running skill (a pre-emption). */
  cancel(): void;
}

export interface CraftControl {
  crafter: Crafter;
  recipes: RecipeIndex;
  /** `!status` line. */
  status(): string;
  /** the plan options `!craft` uses (kept items, reserves, a table standing near), for the obtain job. */
  chainOptions(): ChainOptions;
}

const controls = new WeakMap<object, CraftControl>();

/** The crafting control of a task (tests, status). */
export function craftControlOf(task: object): CraftControl | undefined {
  return controls.get(task);
}

/** Items the crafter never consumes: `!drop items` keeps them, or they belong to the flight kit. */
export function neverConsume(name: string): boolean {
  return keepOnDropItems(name) || isFlightKitItem(name) || INGREDIENT_ONLY_FOR[name.replace(/^minecraft:/, '')] !== undefined; // Track EC1: an eye of ender (the Crafter lets it into an ender chest's own craft)
}

/** `!craft <item> [n]` -> { item, n } (n 1..2304), or undefined. */
export function parseCraftArgs(args: readonly string[]): { item: string; n: number } | undefined {
  // the shared item grammar (catalog.ts): either order, several words are one item, a plural is the item (`torches`)
  const s = splitItemCount(args);
  if ('error' in s || s.words.length === 0) return undefined;
  const item = s.words.join('_').toLowerCase();
  if (!/^(minecraft:)?[a-z][a-z0-9_]{0,63}$/.test(item)) return undefined;
  const n = s.count ?? 1;
  if (n < 1 || n > 2304) return undefined;
  return { item: resolveItemWord(item, isItemName), n };
}

/** `!craft` and `!compact` as a user process: one craft (or the compaction list) per run; a resumed run makes what is still missing. */
export class CraftProcess extends BaseProcess {
  readonly name: string;
  readonly kind: ProcessKind = 'user';
  readonly result: Promise<CraftResult[] | undefined>;
  private resolve!: (r: CraftResult[] | undefined) => void;
  private readonly runner: CraftRunner;
  readonly job: CraftJob;
  /** Results so far (a resumed craft adds to the first one's count). */
  readonly results: CraftResult[] = [];
  /** the chain's crafts (not counted as the item's). */
  readonly chainResults: CraftResult[] = [];
  private chainDone = 0;
  /** the chain step that made fewer than it should (the item is not tried). */
  chainFailed: CraftResult | undefined;
  private crafted = 0;
  private runs = 0;
  /** Compaction: the steps still to do. */
  private steps: { kind: string; block: string; blocks: number }[] | undefined;
  private readonly planSteps: () => { kind: string; block: string; blocks: number }[];

  constructor(runner: CraftRunner, job: CraftJob, planSteps: () => { kind: string; block: string; blocks: number }[] = () => []) {
    super();
    this.runner = runner;
    this.job = job;
    this.planSteps = planSteps;
    this.name = job.kind;
    this.result = new Promise((r) => {
      this.resolve = r;
    });
  }

  get priority(): number {
    return PRIORITY.user;
  }

  protected run(t: number): void {
    this.runs++;
    const cancelled = () => t !== this.token || this.done;
    void this.work(cancelled).then(
      (r) => {
        if (cancelled()) return;
        this.finish();
        this.resolve(r);
      },
      () => {
        if (cancelled()) return;
        this.finish();
        this.resolve(undefined);
      },
    );
  }

  private async work(cancelled: () => boolean): Promise<CraftResult[]> {
    if (this.job.kind === 'craft') {
      // the chain first, step by step (a resumed run goes on with the step it was in)
      const chain = this.job.chain ?? [];
      while (this.chainDone < chain.length) {
        if (cancelled()) return this.results;
        const step = chain[this.chainDone]!;
        const r = await this.runner.craft(cancelled, step.item, step.n);
        this.chainResults.push(r);
        if (r.reason === 'interrupted' || cancelled()) {
          step.n -= r.crafted;
          if (step.n <= 0) this.chainDone++;
          return this.results;
        }
        if (r.crafted < step.n) {
          this.chainFailed = r;
          return this.results;
        }
        this.chainDone++;
      }
      const left = this.job.n - this.crafted;
      if (left > 0) {
        const r = await this.runner.craft(cancelled, this.job.item, left);
        this.crafted += r.crafted;
        this.results.push(r);
      }
      return this.results;
    }
    this.steps ??= this.planSteps();
    while (this.steps.length > 0) {
      if (cancelled()) return this.results;
      const s = this.steps[0]!;
      const r = await this.runner.craft(cancelled, s.block, s.blocks);
      if (r.reason === 'interrupted' || cancelled()) {
        if (r.crafted > 0) s.blocks -= r.crafted;
        if (s.blocks <= 0) this.steps.shift();
        this.results.push(r);
        return this.results;
      }
      this.results.push(r);
      this.steps.shift();
    }
    return this.results;
  }

  protected halt(): void {
    this.runner.cancel();
  }

  protected override onStopped(): void {
    this.resolve(this.results.length ? this.results : undefined);
  }

  status(): ProcessStatus {
    const state = this.controlled ? 'running' : this.runs > 0 ? 'paused' : 'waiting';
    const what = this.job.kind === 'craft' ? `craft ${this.job.n} ${this.job.item}${this.crafted ? ` (${this.crafted} done)` : ''}` : `compact${this.job.only ? ` ${this.job.only}` : ''}`;
    return { line: `${what} (${state})` };
  }
}

/**
 * the refusal when an item cannot be crafted from what is carried, naming the raw material (not a tag:
 * `cobblestone`, not `stone_tool_materials`), what would be crafted first, and the `!get` that gets it all.
 */
export function missingLine(item: string, c: ChainPlan, shortfall?: { name: string; need: number; have: number }, gettable = false): string {
  const m = c.missing[0];
  const get = gettable ? `; !get ${item} gets it all` : '';
  if (!m) {
    const s = shortfall;
    return `craft: no ${s?.name ?? 'ingredients'} for ${item}${s ? ` (need ${s.need}, have ${s.have})` : ''}`;
  }
  if (c.steps.length > 1) return `craft: no ${m.item} for ${item} (${c.missing.map((x) => `${x.n} ${x.item}`).join(', ')} missing; it would craft ${chainText(c.steps.slice(0, -1))} first${get})`;
  const s = shortfall;
  return `craft: no ${m.item} for ${item} (${s ? `need ${s.need}, have ${s.have}` : `${m.n} missing`}${get})`;
}

/** The compaction results of a `!compact` run as one line. */
export function compactDone(results: readonly CraftResult[]): CompactDone[] {
  const out: CompactDone[] = [];
  for (const r of results) {
    if (r.crafted <= 0) continue;
    const [kind, uses] = Object.entries(r.used)[0] ?? ['?', 0];
    out.push({ kind, block: r.item, blocks: r.crafted, uses });
  }
  return out;
}

/**
 * The runner the unload job calls for `plan.compact` (unloader.ts `compactRunner`): crafts each kind's
 * blocks and answers the reply fragment. `craft` is the Crafter's craft (fakes in the unit tests).
 */
export function compactRunnerFor(
  craft: (block: string, blocks: number, cancelled: () => boolean) => Promise<CraftResult>,
  blockOf: (kind: string) => string | undefined,
  log?: Logger,
): (steps: readonly { kind: string; count: number }[], cancelled: () => boolean) => Promise<string | undefined> {
  return async (steps, cancelled) => {
    const done: CompactDone[] = [];
    for (const s of steps) {
      if (cancelled()) break;
      const blocks = Math.floor(s.count / 9);
      const block = blockOf(s.kind);
      if (!block || blocks <= 0) continue;
      log?.info(`unload: compacting ${s.count} ${s.kind} into ${blocks} ${block} first`);
      const r = await craft(block, blocks, cancelled);
      done.push(...compactDone([r]));
      if (!r.ok) log?.warn(`unload: compaction of ${s.kind}: ${craftLine(r)}`);
    }
    return done.length ? compactLine(done) : undefined;
  };
}

/** Register `!craft` and `!compact` on the afk task (tasks/registry.ts, one line, after the home logistics). */
export function registerCraftCommands(d: CommandDeps, extra: CraftExtra = {}): CraftControl | undefined {
  const { processes, mobility: mob, pve, world, skills } = d;
  const containers = extra.containers;
  if (!processes || !mob || !pve || !world || !skills || !containers) {
    for (const name of CRAFT_COMMANDS) d.chat.register({ name, help: '(needs walking)', run: ({ reply }) => reply(d.needsWalking(name)) });
    return undefined;
  }
  const log = extra.logger ?? d.log;
  const settings: RuntimeSettings = d.settings;
  const reserve = (name: string): number => parseReserve(settings.get('craftReserve')).get(name) ?? 0;
  const recipes = new RecipeIndex((id) => world.registry.itemName(id), d.conn);
  const crafter = new Crafter({
    source: d.conn,
    loop: mob.loop,
    world: { blockAt: (p) => world.blockAt(p), chunks: world.chunks, inventory: world.inventory, self: world.self }, // (Track RF33: the dimension)
    containers,
    recipes,
    runtimeId: () => world.self.runtimeId,
    hotbar: pve.hotbar,
    skills: { place: (p, o) => skills.place(p, o), dig: (p, o) => skills.dig(p, o), collect: (r, t, o) => skills.collect(r, t, o), goto: (g, o) => skills.goto(g, o) },
    keep: neverConsume,
    reserve,
    needed: (name) => buildNeedOf(d.task, name),
    log,
  });
  const runner: CraftRunner = {
    craft: (cancelled, item, n) => crafter.craft(item, n, cancelled),
    cancel: () => skills.cancel(),
  };
  // PveRules `craftBlade`: the best sword the inventory can make now (looked at most once a second), and its craft
  let bladeAt = -Infinity;
  let bladeItem: string | undefined;
  pve.bladeSmith = {
    item: () => {
      const now = performance.now();
      if (now - bladeAt >= 1000) {
        bladeAt = now;
        bladeItem = BLADE_ITEMS.find((it) => (crafter.plan(it, 1)?.crafts ?? 0) > 0);
      }
      return bladeItem;
    },
    craft: async (item, cancelled) => {
      const r = await crafter.craft(item, 1, cancelled, { leaveTable: true }); // (the table is picked up by the next craft near it)
      bladeAt = -Infinity;
      return { ok: r.crafted > 0, line: craftLine(r) };
    },
  };
  const planOpts = () => ({ keep: neverConsume, reserve });
  /** the crafts that make `n` more of `item` from what is carried, and the raw materials missing. */
  const chainFor = (item: string, n: number): ChainPlan => {
    const slots = world.inventory.slots;
    return planChain(recipes, [{ item, n: carried(slots, item) + n }], slots, { ...planOpts(), keep: keepFor(neverConsume, item) ?? neverConsume, tableNear: crafter.tablesAround().length > 0 }); // (Track EC1: an eye of ender for an ender chest only)
  };
  // the unload plan's compaction step and its runner (reset when the task stops)
  installCompactPlanner(() => (settings.get('compactOnUnload') ? planOpts() : { keep: () => true }));
  setCompactRunner(compactRunnerFor((block, blocks, cancelled) => crafter.craft(block, blocks, cancelled), (kind) => compactAll(world.inventory.slots, planOpts(), kind)[0]?.block, log));
  const control: CraftControl = {
    crafter,
    recipes,
    chainOptions: () => ({ ...planOpts(), needed: (name: string) => buildNeedOf(d.task, name), tableNear: crafter.tablesAround().length > 0 }),
    status: () => `craft: ${crafter.phase}; ${plural(recipes.size, 'recipe')}; ${crafter.stats.items} items in ${crafter.stats.crafts} crafts, ${crafter.stats.tablesPlaced} tables placed${crafter.pendingTables.length ? `, ${crafter.pendingTables.length} left standing` : ''}`,
  };
  controls.set(d.task, control);
  const stop = d.task.stop.bind(d.task);
  d.task.stop = () => {
    setCompactPlanner(undefined);
    setCompactRunner(undefined);
    pve.bladeSmith = undefined;
    crafter.dispose();
    recipes.dispose();
    stop();
  };

  d.chat.register({
    name: 'craft',
    tier: 'more',
    group: 'work',
    example: '!craft iron_block 4',
    auto: '!unload crafts raw iron, ingots, gems, coal, redstone and lapis into blocks when their chest cannot take the load (compactOnUnload)',
    help: '<item> [n] (craft n of an item from what I carry; a crafting table is placed and picked up for 3x3 recipes)',
    run: ({ args, reply }) => {
      const parsed = parseCraftArgs(args);
      const a = parsed ? { ...parsed, item: itemAlias(parsed.item) } : undefined; // `white_bed` is the bed item
      if (!a) return reply('usage: !craft <item> [n] (e.g. !craft iron_block 4, !craft 32 oak_planks)');
      if (recipes.size === 0) return reply('craft: no recipes yet (the server sends them at join)');
      if (processes.userProcesses().some((p) => p.name === 'craft' || p.name === 'compact')) return reply('craft: busy crafting already (!stop ends it)');
      const plan = crafter.plan(a.item, a.n);
      if (!plan) return reply(`craft: no recipe for ${a.item} I can use (crafting table and inventory recipes only)`);
      // short of an ingredient a recipe makes from what is carried (planks from logs, sticks, the table):
      // those crafts first, in the same process (skills/craft/chain.ts); a raw material still missing is named
      let chain: ChainStep[] | undefined;
      // a table recipe with the materials carried but no table carried or near: the table is chained too
      const noTable = plan.table && carried(world.inventory.slots, 'crafting_table') === 0 && crafter.tablesAround().length === 0;
      if (plan.crafts * plan.outputPer < a.n || noTable) {
        const c = chainFor(plan.item, a.n);
        if (c.missing.length === 0 && c.steps.length > 1) chain = c.steps.slice(0, -1);
        else if (plan.crafts <= 0) return reply(missingLine(plan.item, c, plan.shortfall, nextAction(recipes, [{ item: plan.item, n: carried(world.inventory.slots, plan.item) + a.n }], world.inventory.slots, planOpts()).kind !== 'stuck'));
      }
      const make = chain ? a.n : Math.min(a.n, plan.crafts * plan.outputPer);
      const short = !chain && plan.shortfall && make < a.n ? `; ${Math.max(0, plan.shortfall.need - plan.shortfall.have)} ${plan.shortfall.name} short for ${a.n}` : '';
      const uses = chain ? `first ${chainText(chain)}` : usedText(plan.perCraft, plan.crafts);
      reply(`crafting ${make} ${plan.item} (${uses}${plan.table ? ', crafting table' : ''}${short})${processes.paused ? ' (held: !resume)' : ''}`);
      const p = processes.add(new CraftProcess(runner, { kind: 'craft', item: a.item, n: a.n, ...(chain ? { chain } : {}) }));
      void p.result.then((rs) => {
        const failed = p.chainFailed;
        if (failed) return reply(`craft: made no ${plan.item} (${failed.item} first: ${craftLine(failed)})`, END_LINE);
        if (!rs || rs.length === 0) return reply('craft: stopped', END_LINE);
        const total: CraftResult = { ...rs[0]!, crafted: rs.reduce((x, r) => x + r.crafted, 0), used: {}, batches: rs.reduce((x, r) => x + r.batches, 0), requests: rs.reduce((x, r) => x + r.requests, 0), ms: rs.reduce((x, r) => x + r.ms, 0) };
        for (const r of rs) for (const [k, v] of Object.entries(r.used)) total.used[k] = (total.used[k] ?? 0) + v;
        const last = rs[rs.length - 1]!;
        total.reason = last.reason;
        if (last.shortfall) total.shortfall = last.shortfall;
        else delete total.shortfall;
        if (last.table) total.table = last.table;
        delete total.dropped;
        for (const r of rs) for (const [k, v] of Object.entries(r.dropped ?? {})) (total.dropped ??= {})[k] = (total.dropped[k] ?? 0) + v;
        const made = p.chainResults.filter((r) => r.crafted > 0);
        reply(`${craftLine(total)}${made.length ? `; first crafted ${made.map((r) => `${r.crafted} ${r.item}`).join(', ')}` : ''}`, END_LINE);
      });
    },
  });

  d.chat.register({
    name: 'compact',
    tier: 'more',
    group: 'work',
    example: '!compact',
    auto: '!unload compacts a kind by itself when its chest cannot take the load (compactOnUnload)',
    help: '[kind] (craft raw iron / copper / gold, ingots, gems, coal, redstone and lapis I carry into storage blocks, 9 -> 1)',
    run: ({ args, reply }) => {
      if (args.length > 1) return reply('usage: !compact [kind]');
      const only = args[0]?.toLowerCase().replace(/^minecraft:/, '');
      if (recipes.size === 0) return reply('compact: no recipes yet (the server sends them at join)');
      if (processes.userProcesses().some((p) => p.name === 'craft' || p.name === 'compact')) return reply('compact: busy crafting already (!stop ends it)');
      const steps = compactAll(world.inventory.slots, planOpts(), only);
      if (steps.length === 0) return reply(`compact: nothing to compact${only ? ` for ${only}` : ''} (9 or more of ${COMPACT_KINDS.slice(0, 6).join(', ')}, ...)`);
      reply(`compacting ${steps.map((s) => `${s.uses} ${s.kind} -> ${s.blocks} ${s.block}`).join(', ')}${processes.paused ? ' (held: !resume)' : ''}`);
      const p = processes.add(new CraftProcess(runner, { kind: 'compact', ...(only ? { only } : {}) }, () => compactAll(world.inventory.slots, planOpts(), only).map((s) => ({ kind: s.kind, block: s.block, blocks: s.blocks }))));
      void p.result.then((rs) => {
        if (!rs) return reply('compact: stopped', END_LINE);
        const done = compactDone(rs);
        const failed = rs.filter((r) => r.crafted <= 0);
        reply(done.length ? `${compactLine(done)}${failed.length ? `; ${failed.map((r) => `${r.item}: ${r.reason}`).join(', ')}` : ''}` : `compact: nothing compacted (${rs.map((r) => `${r.item}: ${r.reason}`).join(', ')})`, END_LINE);
      });
    },
  });
  log.info(`craft: !craft, !compact ready (${plural(recipes.size, 'recipe')} known so far)`);
  return control;
}

export type { ProcessManager };
