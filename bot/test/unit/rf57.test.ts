// Track RF57 (Realm checks 52 and 53 leftovers): 1 `!smelt` takes its input (and fuel) out of the home chests; 2 a split
// takes the cookers the home chests hold before it crafts any; 3 `!get ender_chest` takes a stocked one before its
// craft; 4 the gather's forest walk and its felling share one rule (a tree with a log in the base is left whole); 5 the
// forest walk aims at the kind asked for, `!gather oak_log 32` takes the kind first; 6 `!get` counts as its plan counts
// (a worn tool is not carried), a one-craft `!get` says one quiet line; 7 short end lines and estimates; 8 a refused
// double chest's other half is not weighed by the farm.
// (the new names are imported inside each case, so on the base source each case fails for its own rule, not the file)
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { CommandEvent } from '../../src/chat/chat.ts';
import { GetController, type GetStock } from '../../src/chat/commands-get.ts';
import { ObtainController } from '../../src/chat/commands-kit.ts';
import type { TagLike } from '../../src/core/levels.ts';
import type { ChatLine } from '../../src/core/text.ts';
import { silentLogger } from '../../src/log.ts';
import { RecipeIndex, type CraftingDataPacket } from '../../src/skills/craft/recipes.ts';
import { FarmTask, type FarmDeps } from '../../src/skills/farm/farmer.ts';
import { PlacedBlocks } from '../../src/skills/items/placed.ts';
import { blockInfoOf } from '../../src/skills/terrain/shapes.ts';
import { detectTree } from '../../src/skills/tree/tree.ts';
import type { Process } from '../../src/tasks/process/manager.ts';
import { SmeltJob, type SmeltDeps } from '../../src/tasks/process/smelt.ts';
import { FarmlandMemory } from '../../src/world/cache/farmland.ts';
import type { BlockInfo, ItemStack, Vec3 } from '../../src/world/types.ts';
import { flatGen } from './skills/genworld.ts';

const LINE = { type: 'chat', source: 'Owner', message: '!get', body: '!get', xuid: '', truth: false } as unknown as ChatLine;
const stack = (name: string, count: number, metadata = 0): ItemStack => ({ name, count, networkId: 1, metadata });
const pad = (xs: (ItemStack | null)[]): (ItemStack | null)[] => [...xs, ...Array.from({ length: 36 - xs.length }, () => null)];
const carriedOf = (slots: readonly (ItemStack | null)[], name: string): number => slots.reduce((a, s) => a + (s?.name === name ? s.count : 0), 0);
const give = (slots: (ItemStack | null)[], name: string, n: number): void => {
  const i = slots.findIndex((s) => s?.name === name);
  if (i >= 0) slots[i] = { ...slots[i]!, count: slots[i]!.count + n };
  else slots[slots.indexOf(null)] = stack(name, n);
};
const takeOne = (slots: (ItemStack | null)[], name: string): boolean => {
  const i = slots.findIndex((s) => s?.name === name && s.count > 0);
  if (i < 0) return false;
  slots[i] = slots[i]!.count > 1 ? { ...slots[i]!, count: slots[i]!.count - 1 } : null;
  return true;
};
const same = (a: Vec3, b: Vec3): boolean => a.x === b.x && a.y === b.y && a.z === b.z;

// ---- 1 and 2: the smelt and the home chests ---------------------------------------------------------------------------

const GROUND = -61;
const FULL = [[0, 0, 0, 1, 1, 1]] as unknown as BlockInfo['boxes'];
const block = (name: string, solid = true): BlockInfo => {
  try {
    return blockInfoOf(solid ? name : 'air');
  } catch {
    return { name, stateId: -1, states: {}, hardness: 1, solid, boxes: solid ? FULL : [] };
  }
};

/** a flat home (grass at y -61) the Smelter sets cookers down on; `home` the home chests' cookers and what each fetch took. */
async function smelterAt(slots: (ItemStack | null)[], o: { homeCookers?: Map<string, number>; canHave?: (item: string, n: number) => boolean } = {}) {
  const { Smelter } = await import('../../src/skills/food/smelter.ts');
  const standing: { p: Vec3; kind: string }[] = [];
  const fetched: string[] = [];
  const made: string[] = [];
  const home = new Map(o.homeCookers ?? []);
  const s = new Smelter({
    blockAt: (p) => {
      const c = standing.find((x) => same(x.p, p));
      if (c) return block(c.kind);
      return p.y === GROUND ? block('grass_block') : p.y < GROUND ? block('dirt') : block('air', false);
    },
    slots: () => slots,
    me: () => ({ x: 0.5, y: -60, z: 0.5 }),
    home: () => ({ x: 0, y: -60, z: 0 }),
    placed: new PlacedBlocks(() => 0),
    unusable: () => undefined,
    canHave: o.canHave ?? (() => false),
    make: (item, n) => {
      made.push(`${n} ${item}`);
      give(slots, item, n - carriedOf(slots, item));
      return Promise.resolve(true);
    },
    goto: () => Promise.resolve({ ok: true }),
    place: (p, opt) => {
      const item = String(opt?.item);
      if (!takeOne(slots, item)) return Promise.resolve({ ok: false, reason: 'no_item' });
      standing.push({ p: { ...p }, kind: item });
      return Promise.resolve({ ok: true });
    },
    dig: () => Promise.resolve({ ok: true }),
    collect: () => Promise.resolve({ ok: true }),
    waitTicks: () => Promise.resolve(),
    buildBox: () => undefined,
    cookers: () => 4,
    keep: () => false,
    homeStock: () => new Map(),
    canHaveWith: () => undefined,
    homeCookers: () => home,
    fetch: (item, n) => {
      const have = Math.min(n, home.get(item) ?? 0);
      fetched.push(`${n} ${item}`);
      home.set(item, (home.get(item) ?? 0) - have);
      if (have > 0) give(slots, item, have);
      return Promise.resolve(have >= n);
    },
  });
  return { s, standing, fetched, made };
}

const iron = (n: number) => new Map([['raw_iron', n]]);

describe('2: a split takes the cookers the home chests hold before it crafts any (RC53 MED 6)', () => {
  it('Realm: 12 raw iron, 2 blast furnaces and 14 furnaces in a chest at home: the 2 blast furnaces taken, none crafted (before: 2 furnaces and 2 blast furnaces crafted from home iron)', async () => {
    const slots = pad([stack('raw_iron', 12), stack('coal', 8), stack('stone_pickaxe', 1)]);
    const m = await smelterAt(slots, { homeCookers: new Map([['blast_furnace', 2], ['furnace', 14]]), canHave: () => true });
    const plan = m.s.plan(iron(12), 12)!;
    expect(plan.stock).toEqual([{ kind: 'blast_furnace', n: 2, fetch: 2 }]);
    expect(plan.make).toBeUndefined();
    expect(plan.kinds).toEqual(['blast_furnace', 'blast_furnace']);
    const into: { p: Vec3; block: string }[] = [];
    const cookers = await m.s.setUp(plan, into, () => false);
    expect(m.fetched).toEqual(['2 blast_furnace']);
    expect(m.made).toEqual([]);
    expect(cookers.map((c) => c.block)).toEqual(['blast_furnace', 'blast_furnace']);
    expect(into).toHaveLength(2); // picked up at the end, as a crafted one
  });

  it('no blast furnace stocked: the stocked furnaces before blast furnaces to be crafted', async () => {
    const slots = pad([stack('raw_iron', 64), stack('coal', 8), stack('stone_pickaxe', 1)]);
    const m = await smelterAt(slots, { homeCookers: new Map([['furnace', 14]]), canHave: () => true });
    const plan = m.s.plan(iron(64), 64)!;
    expect(plan.stock).toEqual([{ kind: 'furnace', n: 4, fetch: 4 }]);
    expect(plan.make).toBeUndefined();
  });

  it('a carried blast furnace first, one more from the chests, the rest crafted (furnaces from carried cobblestone)', async () => {
    const slots = pad([stack('raw_iron', 64), stack('coal', 8), stack('stone_pickaxe', 1), stack('blast_furnace', 1), stack('cobblestone', 48)]);
    const m = await smelterAt(slots, { homeCookers: new Map([['blast_furnace', 1]]), canHave: (item) => item === 'furnace' });
    const plan = m.s.plan(iron(64), 64)!;
    expect(plan.stock).toEqual([{ kind: 'blast_furnace', n: 2, fetch: 1 }]);
    expect(plan.make).toMatchObject({ kind: 'furnace', n: 2 });
    const cookers = await m.s.setUp(plan, [], () => false);
    expect(m.fetched).toEqual(['1 blast_furnace']);
    expect(m.made).toEqual(['2 furnace']);
    expect(cookers.map((c) => c.block).sort()).toEqual(['blast_furnace', 'blast_furnace', 'furnace', 'furnace']);
  });

  it('a one-furnace smelt takes a stocked furnace before it crafts one', async () => {
    const slots = pad([stack('raw_iron', 8), stack('coal', 1), stack('stone_pickaxe', 1)]);
    const m = await smelterAt(slots, { homeCookers: new Map([['furnace', 3]]), canHave: () => true });
    const o = await m.s.placeOne([], () => false);
    expect(o.r.ok).toBe(true);
    expect(o.crafted).toBe(false);
    expect(m.fetched).toEqual(['1 furnace']);
    expect(m.made).toEqual([]);
  });
});

/** a smelt job whose cooker smelts what is carried at once. */
function smeltDeps(slots: (ItemStack | null)[], fetchInputs?: SmeltDeps['fetchInputs']): SmeltDeps {
  return {
    cooker: {
      phase: 'idle',
      cook: (o) => {
        const have = o.inputs?.(slots) ?? new Map<string, number>();
        const n = Math.min([...have.values()].reduce((a, b) => a + b, 0), o.limit ?? Infinity);
        for (let i = 0; i < n; i++) takeOne(slots, [...have.keys()][0]!);
        if (n > 0) give(slots, 'iron_ingot', n);
        const cooked: Record<string, number> = n > 0 ? { iron_ingot: n } : {};
        const fuel: Record<string, number> = n > 0 ? { coal: Math.ceil(n / 8) } : {};
        return Promise.resolve({ ok: true, reason: 'done', cooked, fuel, ticks: n * 200, put: n, furnace: { x: 3, y: -60, z: 0 } });
      },
    },
    placeFurnace: () => Promise.resolve({ ok: true, pos: { x: 3, y: -60, z: 0 }, walked: false, already: true }),
    furnacesCarried: () => 0,
    slots: () => slots,
    cancel: () => undefined,
    ...(fetchInputs ? { fetchInputs } : {}),
  };
}
const ironIn = (slots: readonly (ItemStack | null)[]) => new Map(carriedOf(slots, 'raw_iron') ? [['raw_iron', carriedOf(slots, 'raw_iron')]] : []);

describe('1: `!smelt` takes its input out of the home chests (RC53 MED 5)', () => {
  it('Realm: the idle unload stored the 12 raw iron; `!smelt raw_iron 12` takes them (and coal) and smelts them (before: `nothing to smelt`)', async () => {
    const { smeltFromHome } = await import('../../src/chat/commands-smelt.ts');
    expect(smeltFromHome(0, 12, 12)).toBe(12); // none carried, 12 asked, 12 at home
    expect(smeltFromHome(4, 12, 100)).toBe(8); // the count asked is the total
    expect(smeltFromHome(4, undefined, 100)).toBe(0); // no count: what is carried
    expect(smeltFromHome(0, undefined, 300)).toBe(64); // none carried, no count: a stack at most
    expect(smeltFromHome(0, 12, 0)).toBe(0); // away from home (or none there)
    const slots = pad([stack('stone_pickaxe', 1)]);
    const asked: string[] = [];
    const d = smeltDeps(slots, (names, want) => {
      asked.push(`${names.join('/')} ${want}`);
      give(slots, 'raw_iron', 12);
      give(slots, 'coal', 2);
      return Promise.resolve(carriedOf(slots, 'raw_iron'));
    });
    const job = new SmeltJob({ kind: 'smelt', inputs: ironIn, limit: 12, fetch: { names: ['raw_iron', 'iron_ore', 'deepslate_iron_ore'], want: 12 } });
    await job.run(d, () => false);
    const r = job.result();
    expect(asked).toEqual(['raw_iron/iron_ore/deepslate_iron_ore 12']);
    expect(r).toMatchObject({ ok: true, cook: { cooked: { iron_ingot: 12 } }, fetch: { want: 12, got: 12 } });
    expect(carriedOf(slots, 'iron_ingot')).toBe(12);
  });

  it('nothing came out of the chests: said, nothing set down', async () => {
    const { smeltLine } = await import('../../src/chat/commands-smelt.ts');
    const slots = pad([]);
    const d = smeltDeps(slots, () => Promise.resolve(0));
    let placed = 0;
    d.placeFurnace = () => (placed++, Promise.resolve({ ok: true, pos: { x: 3, y: -60, z: 0 }, walked: false, already: true }));
    const job = new SmeltJob({ kind: 'smelt', inputs: ironIn, limit: 12, fetch: { names: ['raw_iron'], want: 12 } });
    await job.run(d, () => false);
    const r = job.result();
    expect(r.reason).toBe('not_fetched');
    expect(placed).toBe(0);
    expect(smeltLine(r)).toBe('smelt: no raw_iron came out of the chests at home (!stock raw_iron says where some is)');
  });

  it('the start line says about how long: n x 10 s over the cookers (5 s in a blast furnace), and a split its own time', async () => {
    const { smeltEta, SPLIT_SETUP_S } = await import('../../src/chat/commands-smelt.ts');
    expect(SPLIT_SETUP_S).toBe(15);
    expect(smeltEta(12, ['blast_furnace', 'blast_furnace'], true)).toBe('about 45 s'); // RC53: 49 s
    expect(smeltEta(64, ['furnace', 'furnace', 'furnace', 'furnace'], true)).toBe('about 3 min'); // SM2: 184 s
    expect(smeltEta(8, ['furnace'], false)).toBe('about 80 s'); // SM2: 82 s
  });
});

// ---- 3 and 6: `!get` ---------------------------------------------------------------------------------------------------

function getC() {
  return new GetController({ dispatch: () => undefined, processes: { userProcesses: () => [], find: () => [], stop: () => true } });
}

describe('3: `!get ender_chest` takes a stocked one before its craft (RC53 MED 4)', () => {
  it('Realm: one in a chest: taken (before: `1 eye of ender short ...` and nothing made); the rest crafted', async () => {
    const c = getC();
    const takes: string[] = [];
    const crafts: number[] = [];
    let finish!: (r: { got: number }) => void;
    const p = { name: 'get', done: false } as unknown as Process;
    const stock: GetStock = {
      have: (item) => (item === 'ender_chest' ? { loose: 0, boxes: 0, home: 1 } : { loose: 0, boxes: 0, home: 0 }),
      take: (item, n) => {
        takes.push(`${n} ${item}`);
        return { process: p, done: new Promise((r) => (finish = r)) };
      },
    };
    c.stock = stock;
    c.enderChest = (n) => {
      crafts.push(n);
      return { error: 'get ender_chest: 1 ender chest takes 8 obsidian and 1 eye of ender; 1 eye of ender short' };
    };
    const replies: string[] = [];
    c.run(LINE, ['ender_chest', '2'], (m) => replies.push(m));
    expect(takes).toEqual(['1 ender_chest']);
    expect(crafts).toEqual([]);
    expect(replies[0]).toBe('getting 2 ender_chest: from the chests at home (1 there); 1 more made after');
    finish({ got: 1 });
    await new Promise((r) => setTimeout(r, 1));
    expect(crafts).toEqual([1]); // the rest to the craft
  });
});

const fixture = JSON.parse(readFileSync(new URL('./fixtures/crafting-data-early-1.26.60.json', import.meta.url), 'utf8')) as CraftingDataPacket & { items: Record<string, string> };
const recipes = new RecipeIndex((id) => fixture.items[String(id)]);
recipes.handle(fixture);

/** the obtain job's host (kit-commands.test.ts's, cut down): a craft adds the item; `metadata` 1 marks a worn tool. */
function obtainHost(slots: (ItemStack | null)[]) {
  const procs: (Process & { finish(): void })[] = [];
  const dispatched: string[] = [];
  return {
    dispatched,
    host: {
      dispatch: (_l: ChatLine, command: string) => {
        dispatched.push(command);
        const [verb, item, n] = command.split(' ');
        let done = false;
        const p = {
          name: verb,
          kind: 'user',
          priority: 40,
          get done() {
            return done;
          },
          status: () => ({ line: `${verb} running` }),
          finish: () => {
            if (done) return;
            if (verb === 'craft') give(slots, item!, Number(n));
            done = true;
          },
        } as unknown as Process & { finish(): void };
        procs.push(p);
        setTimeout(() => p.finish(), 5);
      },
      processes: { userProcesses: () => procs.filter((p) => !p.done), stop: () => true },
      slots: () => slots,
      recipes,
      options: () => ({ worn: [], toolOk: (s: ItemStack) => s.metadata !== 1 }),
      onCommand: (_fn: (e: CommandEvent) => void) => () => undefined,
      wait: (ms: number) => new Promise<void>((r) => setTimeout(r, Math.min(ms, 2))),
    },
  };
}

describe('6: `!get` counts as its plan counts; a one-craft `!get` says one quiet line (RC53 LOW 13, 14)', () => {
  it('Realm: `!get iron_shovel 2` with a worn shovel carried took a fresh one, then `1 more` crafted 2: the worn one is not carried for the count', () => {
    const slots = pad([stack('iron_shovel', 1, 1), stack('iron_shovel', 1)]);
    const c = new ObtainController(obtainHost(slots).host);
    expect(c.carried('iron_shovel')).toBe(1); // before: 2 (the worn one counted), so `1 more` was `3 in all` and 2 were crafted
    const { targets } = ObtainController.targetsFor('iron_shovel', 1, c.carried('iron_shovel'));
    expect(targets).toEqual([{ item: 'iron_shovel', n: 2, more: 1 }]);
  });

  it('`!get stone_sword` done in one craft: its end line goes to the panel only, the craft said it (before: `get stone_sword: done in 0 s, 1 step` too)', async () => {
    const { oneStepEnd } = await import('../../src/chat/commands-kit.ts');
    expect(oneStepEnd([{ command: 'craft shield 1', gained: 1 }])).toBe(true);
    expect(oneStepEnd([{ command: 'craft stick 4', gained: 4 }, { command: 'craft shield 1', gained: 1 }])).toBe(false);
    expect(oneStepEnd([{ command: 'gather 3', gained: 3 }])).toBe(false);
    const slots = pad([stack('cobblestone', 2), stack('stick', 1), stack('crafting_table', 1)]);
    const h = obtainHost(slots);
    const c = new ObtainController(h.host);
    const said: { m: string; tag: TagLike | undefined }[] = [];
    const job = c.start(LINE, 'stone_sword', [{ item: 'stone_sword', n: 1 }], (m, tag) => said.push({ m, tag }))!;
    const end = await job.result;
    expect(h.dispatched).toEqual(['craft stone_sword 1']);
    expect(end).toMatch(/^get stone_sword: done in \d+ s/);
    const last = said.at(-1)!;
    expect(last.m).toBe(end);
    expect(last.tag).toBe('verbose');
  });
});

// ---- 4 and 5: the gather -----------------------------------------------------------------------------------------------

/** an oak on flat ground: a trunk at (x, z) 5 high, a branch log `arm` blocks off at the top, leaves round the top. */
function oak(w: ReturnType<typeof flatGen>, x: number, z: number, arm: number, kind = 'oak_log'): Vec3[] {
  const logs: Vec3[] = [];
  for (let y = -60; y < -55; y++) {
    w.put(x, y, z, kind);
    logs.push({ x, y, z });
  }
  for (let i = 1; i <= arm; i++) {
    w.put(x - i, -56, z, kind);
    logs.push({ x: x - i, y: -56, z });
  }
  for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) if (w.blockAt(x + dx, -55, z + dz)?.name === 'air') w.put(x + dx, -55, z + dz, kind.replace('_log', '_leaves'));
  return logs;
}

describe('4: the forest walk and the felling share one rule: a tree with a log in the base is left whole (RC53 MED 9)', () => {
  /** the base: within 10 of (0, -60, 0). */
  const inBase = (p: Vec3, margin = 0): boolean => Math.hypot(p.x + 0.5, p.y + 0.5 + 60, p.z + 0.5) <= 10 + margin;

  it('a tree whose trunk stands outside the base and whose branch reaches into it: none of its logs walked to (before: the trunk was)', async () => {
    const { fellableLogs, treeExcluded } = await import('../../src/skills/tree/tree.ts');
    const w = flatGen();
    const edge = oak(w, 11, 0, 3); // the branch reaches x 8: inside the base
    const far = oak(w, 30, 0, 2);
    const blockAt = (p: Vec3) => w.blockAt(p.x, p.y, p.z);
    const t = detectTree(blockAt, edge[0]!)!;
    expect(treeExcluded(t, (p) => inBase(p))).toBe(true); // findTrees leaves it whole
    expect(edge.some((p) => !inBase(p))).toBe(true); // ... and some of its logs stand outside the base
    const kept = fellableLogs(blockAt, [...edge, ...far], (p) => inBase(p), inBase);
    expect(kept.filter((p) => edge.some((q) => same(p, q)))).toEqual([]);
    expect(kept).toHaveLength(far.length);
    // a remembered log (not loaded) right by the base is left; one far off kept
    const none = () => undefined;
    expect(fellableLogs(none, [{ x: 14, y: -58, z: 0 }, { x: 40, y: -58, z: 0 }], (p) => inBase(p), inBase)).toEqual([{ x: 40, y: -58, z: 0 }]);
  });

  it('the gather walks to no forest whose trees all reach into the base (before: walked 113.6 blocks to one and felled nothing)', async () => {
    const { GatherWoodTask } = await import('../../src/tasks/gatherWood.ts');
    const w = flatGen();
    const edge = oak(w, 11, 0, 3);
    const walks: unknown[] = [];
    const task = new GatherWoodTask({
      skills: { findTrees: () => [], goto: (g: unknown) => (walks.push(g), Promise.resolve({ ok: true })), inBase } as never,
      inventory: { slots: [], freeSlots: () => [] },
      position: () => ({ x: 0, y: -60, z: 0 }),
      ready: () => true,
      waitTicks: () => Promise.resolve(),
      corrections: () => 0,
    });
    task.useForests({ clusters: () => [{ center: { x: 10, y: -57, z: 0 }, logs: edge, cached: 0, distance: 8 }], blockAt: (p) => w.blockAt(p.x, p.y, p.z) });
    const t = task as unknown as { opts: object; walkToForest(gen: number, pos: Vec3, o: object): Promise<string>; gen: number };
    t.opts = {};
    expect(await t.walkToForest(t.gen, { x: 0, y: -60, z: 0 }, {})).toBe('none');
    expect(walks).toEqual([]);
  });
});

describe('5: the forest walk aims at the kind asked for; `!gather oak_log 32` (RC53 LOW 10, 11)', () => {
  it('Realm: `!gather 16 birch` aimed at an oak trunk 101.5 blocks off: the walk goals are the birch logs of the forest', async () => {
    const { GatherWoodTask } = await import('../../src/tasks/gatherWood.ts');
    const w = flatGen();
    const oaks = oak(w, 30, 0, 0);
    const birches = oak(w, 36, 4, 0, 'birch_log');
    const goals: Vec3[][] = [];
    const task = new GatherWoodTask({
      skills: { findTrees: () => [], goto: (g: { goals: { p: Vec3 }[] }) => (goals.push(g.goals.map((x) => x.p)), Promise.resolve({ ok: true })) } as never,
      inventory: { slots: [], freeSlots: () => [] },
      position: () => ({ x: 0, y: -60, z: 0 }),
      ready: () => true,
      waitTicks: () => Promise.resolve(),
      corrections: () => 0,
    });
    task.useForests({ clusters: () => [{ center: { x: 33, y: -58, z: 2 }, logs: [...oaks, ...birches], cached: 0, distance: 30 }], blockAt: (p) => w.blockAt(p.x, p.y, p.z) });
    const t = task as unknown as { walkToForest(gen: number, pos: Vec3, o: object): Promise<string>; gen: number };
    expect(await t.walkToForest(t.gen, { x: 0, y: -60, z: 0 }, { kind: 'birch' })).toBe('walked');
    expect(goals).toHaveLength(1);
    expect(goals[0]!.every((p) => p.x === 36.5 && p.z === 4.5)).toBe(true); // before: the oak trunk's logs first
  });

  it('`!gather oak_log 32` and `!gather oak 32 more` are asks (before: the usage line)', async () => {
    const { registerGatherCommands } = await import('../../src/chat/commands.ts');
    let run!: (c: { args: string[]; reply: (m: string) => void }) => void;
    const started: unknown[][] = [];
    registerGatherCommands({ register: (c: { run: typeof run }) => (run = c.run) } as never, { start: (...a: unknown[]) => (started.push(a), 'started'), stop: () => 'stopped', status: () => 'status' });
    const replies: string[] = [];
    run({ args: ['oak_log', '32'], reply: (m) => replies.push(m) });
    run({ args: ['oak', '32', 'more'], reply: (m) => replies.push(m) });
    run({ args: ['32', 'oak'], reply: (m) => replies.push(m) });
    expect(replies).toEqual(['started', 'started', 'started']);
    expect(started).toEqual([
      [32, undefined, false, 'oak'],
      [32, undefined, true, 'oak'],
      [32, undefined, false, 'oak'],
    ]);
  });
});

// ---- 7: short end lines and estimates ---------------------------------------------------------------------------------

describe('7: `!bring` has a short end line; a preset build says about how long (RC53 LOW 12, 15)', () => {
  it('Realm: `brought 1 ender_chest home (from 1 chest); <owner> is not online, so I took them home` (86 bytes) is short in chat', async () => {
    const { endShort } = await import('../../src/chat/commands-bring.ts');
    const r = { withdraw: { carried: 1 }, deliver: { ok: true, at: 'home', fallback: 'Owner is not online, so I took them home' } } as never;
    expect(endShort(r, 'brought 1 ender_chest home (from 1 chest); Owner is not online, so I took them home')).toBe('brought 1 ender_chest home; Owner offline');
    const r2 = { withdraw: { carried: 3 }, deliver: { ok: true, at: 'player' } } as never;
    expect(endShort(r2, 'brought 3 torch (from 1 chest; 2 short: the chests hold no more)')).toBe('brought 3 torch (2 short)');
    expect(endShort({ withdraw: {}, deliver: { ok: false, at: 'home' } } as never, 'bring: carrying 3 torch but could not get to Owner: unreachable')).toBeUndefined();
  });

  it('a preset: its dig-out and its blocks at the measured rates', async () => {
    const { buildEta } = await import('../../src/chat/commands-build.ts');
    expect(buildEta('clear', 35, 144)).toBe('about 2 min in all'); // RC53: 55 s dig-out, 39 s placing, its fetch rounds besides
    expect(buildEta('clear', 262, 195)).toBe('about 8 min in all');
  });
});

// ---- 8: the farm's double chest ---------------------------------------------------------------------------------------

describe('8: a refused double chest\'s other half is not weighed (RC52 LOW 1)', () => {
  it('Realm: 341 69 -45 refused (no way to it), its other half 341 69 -46 is not chosen; another chest is', () => {
    const A = { x: 341, y: 69, z: -45 };
    const B = { x: 341, y: 69, z: -46 };
    const C = { x: 350, y: 66, z: -31 };
    const chests = [A, B, C];
    const mem = new FarmlandMemory({ now: () => 1000 });
    mem.refuseChest(A, 'no way to it');
    const log: string[] = [];
    const deps = {
      world: {
        blockAt: (p: Vec3) => (chests.some((c) => same(c, p)) ? block('chest') : block('air', false)),
        find: () => [B, C], // nearest first (A left out by the search: refused before)
        inventory: { slots: [], freeSlots: () => [], count: () => 0 },
        blockEntityAt: (p: Vec3) => (same(p, A) ? { pairx: B.x, pairz: B.z } : same(p, B) ? { pairx: A.x, pairz: A.z } : undefined),
      },
      known: () => mem,
      position: () => ({ x: 345, y: 67, z: -38 }),
      skills: {},
      click: () => Promise.resolve({ ok: true }),
      waitTicks: () => Promise.resolve(),
      ready: () => true,
      stand: () => undefined,
      log: { ...silentLogger, info: (s: string) => log.push(s) },
    } as unknown as FarmDeps;
    const f = new FarmTask(deps) as unknown as { opts: object; findChest(): Vec3 | undefined };
    f.opts = { center: { x: 345, y: 67, z: -38 }, radius: 8 };
    expect(f.findChest()).toEqual(C); // before: B, the refused chest's other half
    expect(log.some((l) => l.includes('not the chest at 341 69 -46') || l.includes('nor its other half at 341 69 -46'))).toBe(true);
  });
});
