/* eslint-disable @typescript-eslint/require-await -- the fakes answer like the async skills they stand for */
// Track RF60 (Realm check 56), the leftovers:
//   1 a build's probe asks the marked chests holding the block itself before those holding what it is made of; a smelt
//     whose cookers all hold another's things sets its own furnace down and smelts there.
//   2 a start is shut in by its region, whatever its size (a closed 7x7x2 room: 49 places); a search bounded by its cost
//     or range says nothing; `!chests scan` from out of the home area judges the body's own start before any walk.
//   3 `!smelt` takes its fuel out of the home chests whenever the carried fuel smelts fewer than its input; no fuel names
//     the fuel missing.
//   4 `!chests clear` asks before it forgets; `clear all`, `clear unreachable`.
//   5 the lows: a `!get`'s items kept from the chore's unload, the unload's start count, one truth for a pocket scan, no
//     bow walk from a shut cell, worn pieces in `!stock`, the box step's swap.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { clearChests, GET_KEEP_MS, scanLine, scanShort } from '../../src/chat/commands-home.ts';
import { noFuelWords, smeltLine } from '../../src/chat/commands-smelt.ts';
import type { CookOptions, CookResult } from '../../src/skills/food/cook.ts';
import type { Smelter } from '../../src/skills/food/smelter.ts';
import type { SplitCooker } from '../../src/skills/food/split.ts';
import { marksFor, type ScanReport } from '../../src/skills/home/logistics.ts';
import { stockLine, wornWords } from '../../src/skills/home/memory.ts';
import { probePath } from '../../src/skills/home/reach.ts';
import { unloadStartLine } from '../../src/skills/home/unloader.ts';
import type { PathResult } from '../../src/skills/nav/astar.ts';
import { shutNodes, shutOver, shutVerdict, SHUT_NODES } from '../../src/skills/nav/shut.ts';
import { BotSkills } from '../../src/skills/index.ts';
import { fuelNeedWords, SmeltJob, type SmeltDeps } from '../../src/tasks/process/smelt.ts';
import { ChestMemory, chestKey, type ChestRecord } from '../../src/world/cache/chests.ts';
import { Inventory } from '../../src/world/inventory.ts';
import type { ItemStack, Vec3 } from '../../src/world/types.ts';
import { fakeWorld, harness } from './skills/fakes.ts';
import { flatGen, type GenWorld } from './skills/genworld.ts';
import { fakeHome, item } from './skills/home-fakes.ts';

const never = () => false;
const src = (p: string): string => readFileSync(new URL(`../../src/${p}`, import.meta.url), 'utf8');
const capture = (lines: string[]) => ({ debug() {}, info: (m: string) => lines.push(m), warn: (m: string) => lines.push(m), error: (m: string) => lines.push(m) });
const gotos = (calls: readonly string[]): string[] => calls.filter((c) => c.startsWith('goto '));
const found = (blocks: number, at: Vec3): PathResult => ({ status: 'found', path: Array.from({ length: blocks + 1 }, (_, i) => ({ x: at.x - (blocks - i), y: at.y, z: at.z, feet: at.y, move: 'walk' as const, cost: 1 })), cost: blocks, expanded: blocks, ms: 1, unknown: false, limited: false });
/** an exhaustive search from a standable start that found no way, over `places` places to stand. */
const noWay = (from: Vec3, places: number, o: Partial<PathResult> = {}): PathResult => ({ status: 'none', path: [{ x: Math.floor(from.x), y: Math.floor(from.y), z: Math.floor(from.z), feet: Math.floor(from.y), move: 'walk' as const, cost: 0 }], cost: 0, expanded: places, ms: 1, unknown: false, limited: false, ...o });

// ---- 1: the build's probe, the busy furnace ---------------------------------------------------------------------------

const rec = (x: number, o: Partial<ChestRecord> = {}): ChestRecord => ({ x, y: 0, z: 0, kind: 'chest', size: 27, free: 27, stacks: 0, contents: {}, room: {}, boxes: { empty: 0, full: 0 }, double: false, readAt: 1, ...o });
const MARK = { unreachable: 'goto: unreachable', unreachableAt: 1, unreachableFrom: { x: -4, y: -2, z: 0 } };

describe("Track RF60 (1): the build's probe asks the chest holding the block itself first", () => {
  it('Realm 2026-12-20: from the demo home the sand chest stood nearer than the glass chest; the glass chest is probed, the sand chest not (before: only the sand chest)', () => {
    const recs = [rec(2, { ...MARK, contents: { sand: 128 } }), rec(4, { ...MARK, contents: { glass: 128 } })];
    const at = (ps: Vec3[]) => ps.map((p) => p.x);
    expect(at(marksFor(recs, new Map([['glass', 4]]), new Map([['sand', 4]]), { x: 0.5, y: 0, z: 0.5 }))).toEqual([4]);
    // glass short in the marks: the glass chest, then the nearest sand for the rest
    const short = [rec(2, { ...MARK, contents: { sand: 128 } }), rec(4, { ...MARK, contents: { glass: 2 } }), rec(9, { ...MARK, contents: { sand: 64 } })];
    expect(at(marksFor(short, new Map([['glass', 4]]), new Map([['sand', 4]]), { x: 0.5, y: 0, z: 0.5 }))).toEqual([4, 2]);
    // no glass marked: the sand as before
    expect(at(marksFor([rec(2, { ...MARK, contents: { sand: 128 } })], new Map([['glass', 4]]), new Map([['sand', 4]]), { x: 0.5, y: 0, z: 0.5 }))).toEqual([2]);
  });
});

const pad = (xs: (ItemStack | null)[]): (ItemStack | null)[] => [...xs, ...Array.from({ length: 36 - xs.length }, () => null)];
const carriedOf = (slots: readonly (ItemStack | null)[], name: string): number => slots.reduce((a, s) => a + (s?.name === name ? s.count : 0), 0);
function take(slots: (ItemStack | null)[], name: string, n: number): void {
  for (let i = 0; i < slots.length && n > 0; i++) {
    const s = slots[i];
    if (s?.name !== name) continue;
    const k = Math.min(n, s.count);
    n -= k;
    slots[i] = s.count - k > 0 ? { ...s, count: s.count - k } : null;
  }
}
function give(slots: (ItemStack | null)[], name: string, n: number): void {
  const i = slots.findIndex((s) => s?.name === name);
  if (i >= 0) slots[i] = { ...slots[i]!, count: slots[i]!.count + n };
  else slots[slots.findIndex((s) => !s)] = item(name, n);
}
const inputsOf = (name: string) => (slots: readonly (ItemStack | null)[]) => new Map(carriedOf(slots, name) ? [[name, carriedOf(slots, name)]] : []);
const fuelOf = (slots: readonly (ItemStack | null)[]): number => carriedOf(slots, 'coal') * 8;

/** a cooker that smelts at once in `ok` furnaces; any other holds another's coal; no fuel carried: no_fuel. */
function cookerAt(slots: (ItemStack | null)[], ok: (p: Vec3) => boolean, other: Vec3, calls: string[]) {
  return {
    phase: 'idle',
    cook: async (o: CookOptions): Promise<CookResult> => {
      const at = o.only ?? o.prefer ?? other;
      calls.push(`cook ${chestKey(at)}${o.only ? ' only' : ''}`);
      if (!ok(at)) return { ok: false, reason: 'furnace_busy', cooked: {}, fuel: {}, ticks: 0, put: 0 };
      const have = o.inputs!(slots);
      const [name, n0] = [...have][0] ?? ['', 0];
      const n = Math.min(n0, o.limit ?? Infinity);
      if (n > 0 && fuelOf(slots) < n) return { ok: false, reason: 'no_fuel', cooked: {}, fuel: {}, ticks: 0, put: 0, furnace: at, block: 'furnace' };
      take(slots, name, n);
      const out = name === 'sand' ? 'glass' : 'iron_ingot';
      if (n > 0) give(slots, out, n);
      take(slots, 'coal', Math.ceil(n / 8));
      return { ok: true, reason: 'done', cooked: n > 0 ? { [out]: n } : {}, fuel: n > 0 ? { coal: Math.ceil(n / 8) } : {}, ticks: n * 200, put: n, furnace: at, block: 'furnace' };
    },
  };
}

describe('Track RF60 (1): a smelt whose cookers all hold another\'s things uses its own furnace', () => {
  it("Realm 2026-12-20: the demo furnace held 1 coal not the bot's: its own furnace set down and the 4 sand smelted there, picked up after (before: `furnace busy`, the build refused)", async () => {
    const slots = pad([item('sand', 4), item('coal', 1)]);
    const other = { x: 3, y: -60, z: 0 };
    const own = { x: 6, y: -60, z: 0 };
    const calls: string[] = [];
    const smelter = {
      plan: () => undefined,
      standing: () => false,
      placeOne: async (into: SplitCooker[]) => {
        calls.push('placeOne');
        into.push({ p: own, block: 'furnace' });
        return { r: { ok: true, pos: own, walked: false }, crafted: false };
      },
      pickUp: async (into: SplitCooker[]) => (calls.push(`pickUp ${into.length}`), { picked: into.length, kept: 0, left: [] }),
    } as unknown as Smelter;
    const d: SmeltDeps = { cooker: cookerAt(slots, (p) => p.x === own.x, other, calls), smelter, placeFurnace: async () => ({ ok: true, pos: other, walked: false, already: true }), furnacesCarried: () => 0, slots: () => slots, cancel: () => undefined, furnaceThere: () => other };
    const job = new SmeltJob({ kind: 'smelt', inputs: inputsOf('sand'), split: true, limit: 4 });
    await job.run(d, never);
    const r = job.result();
    expect(calls).toEqual(['cook 3,-60,0', 'placeOne', 'cook 6,-60,0 only', 'pickUp 1']);
    expect(r).toMatchObject({ ok: true, reason: 'done', cook: { cooked: { glass: 4 } }, pickUp: { picked: 1 } });
    expect(carriedOf(slots, 'glass')).toBe(4);
    expect(smeltLine(r)).toMatch(/^smelted 4 glass in the furnace at 6 -60 0 /);
  });

  it('no furnace of its own to be had: the busy line as before, tried once', async () => {
    const slots = pad([item('sand', 4), item('coal', 1)]);
    const calls: string[] = [];
    const smelter = { plan: () => undefined, standing: () => false, placeOne: async () => (calls.push('placeOne'), { r: { ok: false, reason: 'no_furnace_item' }, crafted: false }), pickUp: async () => ({ picked: 0, kept: 0, left: [] }) } as unknown as Smelter;
    const other = { x: 3, y: -60, z: 0 };
    const d: SmeltDeps = { cooker: cookerAt(slots, () => false, other, calls), smelter, placeFurnace: async () => ({ ok: true, pos: other, walked: false, already: true }), furnacesCarried: () => 0, slots: () => slots, cancel: () => undefined, furnaceThere: () => other };
    const job = new SmeltJob({ kind: 'smelt', inputs: inputsOf('sand'), split: true, limit: 4 });
    await job.run(d, never);
    expect(job.result().reason).toBe('furnace_busy');
    expect(calls.filter((c) => c === 'placeOne')).toHaveLength(1);
  });

  it("the cooker remembers a furnace that held another's things; the one-furnace smelt's furnaceThere passes it over", () => {
    const c = src('skills/food/cook.ts');
    expect(c).toMatch(/this\.foreign\.add\(keyOf\(opened\.pos\)\);\n\s+await this\.close\(opened\);/);
    expect(c).toMatch(/foreignAt\(p: Vec3\): boolean/);
    expect(src('chat/commands-smelt.ts')).toMatch(/furnaceThere: \(\) => furnaces\(\)\.find\(\(p\) => !cooker\.foreignAt\(p\)\)/);
  });
});

// ---- 2: shut in by region ---------------------------------------------------------------------------------------------

function closedLoop(gen: GenWorld, start: Vec3) {
  const { conn, loop } = harness(start);
  const inventory = new Inventory(() => null, () => 7n);
  const world = { ...fakeWorld(gen), blockAt: (p: Vec3) => gen.blockAt(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), inventory };
  const skills = new BotSkills({ loop, world });
  conn.tick(5);
  return { conn, loop, skills };
}

async function drive<T>(h: ReturnType<typeof closedLoop>, p: Promise<T>, max = 6000): Promise<T> {
  let done: T | undefined;
  let fin = false;
  void p.then((r) => {
    done = r;
    fin = true;
  });
  for (let i = 0; i < max && !fin; i++) {
    h.conn.tick();
    await Promise.resolve();
    await Promise.resolve();
  }
  for (let i = 0; i < 5 && !fin; i++) await new Promise((r) => setTimeout(r, 0));
  if (!fin) throw new Error('did not finish');
  return done!;
}

/** A closed room 7x7, 2 high, dug in the dirt under the grass (feet at -63), as on the Realm under the demo home. */
function room(): GenWorld {
  const gen = flatGen();
  for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) for (const y of [-63, -62]) gen.set(x, y, z, 'air');
  return gen;
}

describe('Track RF60 (2): a start is shut in by its region, whatever its size', () => {
  it('shutVerdict: an exhaustive region of 49 is shut in; a plan bounded by its cost or range neither proves nor refutes; past SHUT_NODES it is said, not judged', () => {
    const none = (expanded: number, o: object = {}) => ({ status: 'none' as const, nodes: 1, expanded, ...o });
    expect(shutNodes([none(49), none(49)], 0)).toBe(49); // (before: undefined, SHUT_NODES 32)
    expect(shutVerdict([none(49), none(800, { bounded: true })], 0)).toEqual({ shut: 49 }); // (the short dig search's range)
    expect(shutVerdict([none(12, { bounded: true })], 0)).toBeUndefined(); // no unbounded plan: no proof
    expect(shutVerdict([none(SHUT_NODES + 1)], 0)).toEqual({ over: SHUT_NODES + 1 });
    expect(shutOver(5000)).toBe(`no way out found within 5000 places to stand (more than ${SHUT_NODES}: not judged shut in)`);
    expect(shutVerdict([none(49, { limited: true })], 0)).toBeUndefined();
    expect(shutVerdict([none(49), { status: 'partial', nodes: 3, expanded: 40 }], 0)).toBeUndefined();
  });

  it('Realm 2026-12-20: the real navigator from inside a closed 7x7x2 room: `unreachable` with shut 49 and the cell remembered (before: no shut, the room over 32 places)', async () => {
    const h = closedLoop(room(), { x: 0.5, y: -63, z: 0.5 });
    const g = await drive(h, h.skills.goto({ type: 'block', p: { x: 10, y: -60, z: 0 } }, { timeoutTicks: 400 }));
    expect(g).toMatchObject({ ok: false, reason: 'unreachable', shut: 49 });
    expect(h.skills.nav.shutCell).toMatchObject({ x: 0, y: -63, z: 0, places: 49 });
  });

  it('a probe bounded by its walk on open ground says `bounded` and is no shut start; unbounded it finds the way', async () => {
    const h = closedLoop(flatGen(), { x: 0.5, y: -60, z: 0.5 });
    const goal = { type: 'block' as const, p: { x: 20, y: -60, z: 0 } };
    const b = await probePath(h.skills.nav, goal, { x: 0.5, y: -60, z: 0.5 }, { maxWay: 4 });
    expect(b).toMatchObject({ status: 'none', bounded: true });
    expect(shutNodes([{ status: b!.status, nodes: b!.path.length, expanded: b!.expanded, limited: b!.limited, unknown: b!.unknown, bounded: b!.bounded }], 0)).toBeUndefined();
    expect((await probePath(h.skills.nav, goal, { x: 0.5, y: -60, z: 0.5 }))?.status).toBe('found');
  });

  it('Realm 2026-12-20: `!chests scan` from a room out of the home area: the probe from the body finds it shut in; no walk, nothing marked, said once (before: probes from home said 17 reachable, 19 walks)', async () => {
    const lines: string[] = [];
    const all = new Set(['3,0,0', '5,0,0', '7,0,0', '-5,0,0']);
    const h = fakeHome({
      containers: Object.fromEntries([...all].map((k) => [k, { kind: 'chest' }])),
      inv: [],
      gotoFail: all,
      probe: async (g, from) => (from.x > 30 ? noWay(from, 49) : found(Math.ceil(Math.abs((g as { p: Vec3 }).p.x - from.x)), (g as { p: Vec3 }).p)),
      log: capture(lines),
    });
    h.setPos({ x: 40.5, y: -3, z: 0.5 }); // (out of the home area: the container probes start at home)
    expect(h.logistics.atHome()).toBe(false);
    const r = await h.logistics.scan(never);
    expect(gotos(h.calls)).toEqual([]);
    expect(r.shutIn).toEqual({ at: { x: 40, y: -3, z: 0 }, places: 49 });
    expect(r.pending).toHaveLength(4);
    expect(r.unreachable).toEqual([]);
    for (const k of all) expect(h.memory.get({ x: Number(k.split(',')[0]), y: 0, z: 0 })?.unreachable).toBeUndefined();
    expect(lines.filter((l) => l.includes('shut in'))).toEqual(['chests: I am shut in at 40 -3 0: no way out without digging (49 places to stand) (probed from where I stand): 4 containers left for a scan from elsewhere, none marked by this scan']);
    expect(scanShort(r)).toMatch(/^chests: read 0 of 4 within \d+ blocks, I am shut in at 40 -3 0: no way out without digging \(49 places to stand\), 4 read later, in /);
  });

  it('the body free to walk: the scan goes on as before (one probe more)', async () => {
    const h = fakeHome({ containers: { '3,0,0': { kind: 'chest' } }, inv: [], probe: async (g, from) => found(Math.ceil(Math.abs((g as { p: Vec3 }).p.x - from.x)), (g as { p: Vec3 }).p) });
    h.setPos({ x: 40.5, y: -3, z: 0.5 });
    const r = await h.logistics.scan(never);
    expect(r.shutIn).toBeUndefined();
    expect(r.read.map(chestKey)).toEqual(['3,0,0']);
  });
});

// ---- 3: the smelt's fuel ----------------------------------------------------------------------------------------------

describe('Track RF60 (3): `!smelt` takes its fuel out of the home chests', () => {
  const smeltDeps = (slots: (ItemStack | null)[], fetchFuel: SmeltDeps['fetchFuel'], calls: string[]): SmeltDeps => ({
    cooker: cookerAt(slots, () => true, { x: 3, y: -60, z: 0 }, calls),
    placeFurnace: async () => ({ ok: true, pos: { x: 3, y: -60, z: 0 }, walked: false, already: true }),
    furnacesCarried: () => 0,
    slots: () => slots,
    cancel: () => undefined,
    ...(fetchFuel ? { fetchFuel } : {}),
  });

  it('Realm 2026-12-20: 8 raw iron carried, no fuel, 746 coal at home: 1 coal taken first and the iron smelted (before: `no fuel ... in the furnace at x`)', async () => {
    const slots = pad([item('raw_iron', 8), item('stone_pickaxe', 1)]);
    const calls: string[] = [];
    const asked: number[] = [];
    const d = smeltDeps(slots, async (items) => {
      asked.push(items);
      give(slots, 'coal', Math.ceil(items / 8));
      return 746 * 8;
    }, calls);
    const job = new SmeltJob({ kind: 'smelt', inputs: inputsOf('raw_iron'), limit: 8 });
    await job.run(d, never);
    expect(asked).toEqual([8]);
    expect(job.result()).toMatchObject({ ok: true, cook: { cooked: { iron_ingot: 8 } } });
  });

  it('no fuel at home either: the line names the fuel missing, not the furnace', async () => {
    const slots = pad([item('raw_iron', 8)]);
    const job = new SmeltJob({ kind: 'smelt', inputs: inputsOf('raw_iron'), limit: 8 });
    await job.run(smeltDeps(slots, async () => 0, []), never);
    const r = job.result();
    expect(r.reason).toBe('no_fuel');
    expect(smeltLine(r)).toBe('smelt: no fuel for 8 raw_iron: 1 coal or charcoal (or 6 planks or logs) wanted; none carried and none loose in the chests at home');
    expect(fuelNeedWords(64)).toBe('8 coal or charcoal (or 43 planks or logs)');
    expect(noFuelWords({ items: 4, name: 'sand', home: undefined })).toBe('no fuel for 4 sand: 1 coal or charcoal (or 3 planks or logs) wanted; none carried (the chests at home are not in reach)');
  });

  it('a collect of a furnace (`at`) takes no fuel', async () => {
    const slots = pad([]);
    let asked = 0;
    const job = new SmeltJob({ kind: 'smelt', inputs: inputsOf('raw_iron'), at: { x: 3, y: -60, z: 0 }, limit: 0 });
    await job.run(smeltDeps(slots, async () => (asked++, 0), []), never);
    expect(asked).toBe(0);
  });
});

// ---- 4: `!chests clear` -----------------------------------------------------------------------------------------------

describe('Track RF60 (4): `!chests clear` asks before it forgets', () => {
  const mem = (): ChestMemory => {
    const m = new ChestMemory();
    m.set(rec(1, { contents: { dirt: 64 } }));
    m.set(rec(2, { ...MARK, contents: { glass: 128 } }));
    m.set(rec(3, { readAt: 0, ...MARK }));
    return m;
  };

  it('Realm 2026-12-20: the bare word forgets nothing and says what `all` would (before: all 288 containers forgotten)', () => {
    const m = mem();
    expect(clearChests(m, 'ask')).toBe('chests: that would forget all 3 containers I know (2 read, 2 marked unreachable): !chests clear all to forget them, !chests clear unreachable for the marks only');
    expect(m.all()).toHaveLength(3);
    expect(clearChests(new ChestMemory(), 'ask')).toBe('chests: I know no container; nothing to forget');
  });

  it('`clear unreachable` takes the marks off and keeps what was read; `clear all` forgets every one', () => {
    const m = mem();
    expect(clearChests(m, 'unreachable')).toBe('chests: took the unreachable mark off 2 containers; what I read of them stays (the next scan or walk tries the way again)');
    expect(m.all().filter((r) => r.unreachable)).toEqual([]);
    expect(m.get({ x: 2, y: 0, z: 0 })).toMatchObject({ contents: { glass: 128 }, readAt: 1 });
    expect(m.get({ x: 2, y: 0, z: 0 })).not.toHaveProperty('unreachableFrom');
    expect(clearChests(m, 'unreachable')).toBe('chests: no container is marked unreachable');
    expect(clearChests(m, 'all')).toBe('chests: forgot 3 containers (0 unreachable); I read them again the next time I stand near home (or !chests scan)');
    expect(m.all()).toEqual([]);
  });

  it('the command takes `all` and `unreachable` only; the unreachable list names `clear unreachable`', () => {
    const s = src('chat/commands-home.ts');
    expect(s).toMatch(/usage: !chests clear \[all \| unreachable\]/);
    expect(s).toMatch(/clearChests\(memory\(\), what === '' \? 'ask'/);
    expect(src('skills/home/memory.ts')).toMatch(/!chests clear unreachable forgets them, !chests scan tries again/);
  });
});

// ---- 5: the lows ------------------------------------------------------------------------------------------------------

describe('Track RF60 (5): the lows', () => {
  it("what a `!get` brought at home is kept from the chore's unloads for GET_KEEP_MS; the owner's `!unload` stores it", () => {
    expect(GET_KEEP_MS).toBe(5 * 60_000);
    const s = src('chat/commands-home.ts');
    // (Track RF61: by count, set by the take from home too: bot/test/unit/rf61.test.ts)
    expect(s).toMatch(/gotKept, \/\/ Track RF60, RF61/);
    expect(s).toMatch(/keepGot\(job\.item\.item, /);
    expect(s).toMatch(/gotKeep\.clear\(\); \/\/ \(Track RF60: the owner's unload stores/);
  });

  it("Realm 2026-12-20: `!unload`'s start counts what its end line counts: 3 part stacks of dirt are 1 stack (before: `7 stacks` then `5 stacks into 5 containers`)", async () => {
    const h = fakeHome({ containers: { '3,0,0': { kind: 'chest', items: [item('dirt', 10)] } }, inv: [item('dirt', 20), item('dirt', 20), item('dirt', 20), item('stone_pickaxe', 1)] });
    h.setPos({ x: 0.5, y: 0, z: 0.5 });
    await h.logistics.scan(never);
    expect(h.logistics.load().stacks).toBe(3); // (the slots: the old start count)
    const n = h.logistics.planStacks(false);
    expect(n).toBe(1);
    expect(unloadStartLine({ stacks: n, fullBoxes: 0 }, { boxes: 0, stacks: 0 }, 1)).toBe('unloading 1 stack into 1 known container');
    const r = await h.logistics.unload(never);
    const moved = new Map<string, number>();
    for (const m of r.moved) moved.set(m.name, (moved.get(m.name) ?? 0) + m.count);
    expect([...moved].reduce((a, [, c]) => a + Math.ceil(c / 64), 0)).toBe(n);
    expect(src('chat/commands-home.ts')).toMatch(/stacks: logistics\.planStacks\(a === 'all'\)/);
  });

  it('Realm 2026-12-20: a scan from a shut start counts the marks kept from earlier as such, as its log does (before: log `none marked`, chat `3 unreachable from ...`)', () => {
    const r: ScanReport = { ok: true, found: 19, read: [], fresh: 0, forgotten: 0, failed: [], requests: 0, ms: 2000, radius: 24, pending: [], shutIn: { at: { x: 20216, y: 91, z: -488 }, places: 1 }, unreachable: [1, 2, 3].map((x) => ({ p: { x, y: 0, z: 0 }, kind: 'chest', reason: 'goto: unreachable', from: { x: 20216, y: 91, z: -488 } })) };
    expect(scanShort(r)).toBe('chests: read 0 of 19 within 24 blocks, I am shut in at 20216 91 -488: no way out without digging, 3 marked unreachable earlier from 20216 91 -488, in 2.0 s');
    expect(scanLine(r)).toMatch(/3 marked unreachable earlier from 20216 91 -488/);
    expect(src('skills/home/logistics.ts')).toMatch(/none marked by this scan\$\{rep\.unreachable!\.length \? ` \(\$\{rep\.unreachable!\.length\} kept from earlier\)`/);
  });

  it('Realm 2026-12-20: shut in, the bow offers no walk to a place with a line from the cell a walk judged shut (before: 5 walks in 25 s, each failing at once)', () => {
    const s = src('tasks/pve.ts');
    expect(s).toMatch(/const sc = this\.mover\.nav\.shutCell;\n\s+if \(sc && Date\.now\(\) - sc\.at < BOW_SHUT_MS && sc\.x === Math\.floor\(v\.me\.x\)/);
    expect(src('skills/nav/navigator.ts')).toMatch(/if \(shut !== undefined && a\.start\) this\.shutCell = /);
  });

  it('Realm 2026-12-20: `!stock iron_shovel` says which piece is worn (before: `2 in double chest 332 59 -57`)', () => {
    const r = rec(1, { contents: { iron_shovel: 2 }, gearLeft: { iron_shovel: [10, 200] } });
    const worn = (_item: string, left: number): boolean => left <= 10;
    expect(wornWords(r, 'iron_shovel', worn)).toBe(' (1 worn: 10 uses left)');
    expect(wornWords(r, 'iron_shovel', undefined)).toBe('');
    expect(stockLine({ all: () => [r] }, 'iron_shovel', undefined, Infinity, undefined, worn)).toBe('iron_shovel: 2 in chest 1 0 0 (1 worn: 10 uses left)');
    expect(stockLine({ all: () => [rec(1, { contents: { iron_shovel: 2 }, gearLeft: { iron_shovel: [100, 200] } })] }, 'iron_shovel', undefined, Infinity, undefined, worn)).toBe('iron_shovel: 2 in chest 1 0 0');
  });

  it("the farm's unload box step with the hotbar full takes its spare into a main slot and swaps it in at the chest (before: `no free hotbar slot to place a shulker box from`)", () => {
    expect(src('skills/home/logistics.ts')).toMatch(/const swapIn = !this\.hotbarRoom\(\) && exchangeFor\(this\.d\.inventory\) !== undefined;\n\s+const r = await this\.takeSpare\(src, rep, cancelled, undefined, swapIn\);/);
  });
});
