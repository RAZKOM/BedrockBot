/* eslint-disable @typescript-eslint/require-await -- the fakes answer like the async skills they stand for */
// Track RF58 (Realm check 54), the leftovers:
//   1 unreachable marks made near the body: a mark made from a start that was shut in is probed again from any other
//     cell, and the marks made from one cell are all probed again when one of them is reached from here.
//   2 `!get <tool>` never takes a piece the wear rule calls worn, and says so when only worn ones are stocked.
//   3 a walk whose start is shut in says so (SkillResult `shut`): the fell and the gather end at once with that why, and
//     a tree is tried a few times only; `!chests scan` stops after one such walk.
//   4 lines: the smelt's estimate with input from home, the build's with its fetch, the glass a stopped build keeps, the
//     scan's `from x y z`, the build's done line short in chat, the moved design's line.
//   5 a design cell that lands after `!build stop` is counted.
//   6 a forest of branch logs with no trunk down to the ground is no forest.
//   7 a job that cuts the idle walk home arms it again.
//   8 the walk home after a chore counts an archer only with a line on the bot.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { buildDoneShort, buildEta, chatLabel, fetchSeconds } from '../../src/chat/commands-build.ts';
import { gearPick, keptLine, wornWhy, type WornSeen } from '../../src/chat/commands-get.ts';
import { scanLine, scanShort } from '../../src/chat/commands-home.ts';
import { smeltHomeEta } from '../../src/chat/commands-smelt.ts';
import { billOf, billSteps, nextFetchStep, type FetchNow } from '../../src/skills/build/bill.ts';
import { placeStructure } from '../../src/skills/build/formats/index.ts';
import { readLayers } from '../../src/skills/build/formats/layers.ts';
import { planBuild } from '../../src/skills/build/plan.ts';
import { BuildRunner, lateLanded } from '../../src/skills/build/runner.ts';
import { bareName, RecipeIndex, type CraftingDataPacket } from '../../src/skills/craft/recipes.ts';
import { resolveBringItem } from '../../src/skills/home/bring.ts';
import { markedAway, markedElsewhere, MARK_MOVED, reprobeLine, unreachableFrom, type ScanReport } from '../../src/skills/home/logistics.ts';
import type { PathResult } from '../../src/skills/nav/astar.ts';
import { shutNodes, shutWords, SHUT_NODES } from '../../src/skills/nav/shut.ts';
import { BotSkills } from '../../src/skills/index.ts';
import { THROWAWAY_BLOCKS } from '../../src/skills/survival/keeper.ts';
import { makeToolOk } from '../../src/skills/survival/tools.ts';
import { FELL_SHUT_WALKS, type FellResult } from '../../src/skills/tree/feller.ts';
import { groundedLogs, trunkGrounded, type Tree } from '../../src/skills/tree/tree.ts';
import { GatherWoodTask, HOSTILE_TREE_TRIES, type GatherDeps } from '../../src/tasks/gatherWood.ts';
import { BaseProcess, PRIORITY } from '../../src/tasks/process/manager.ts';
import { JOB_HOME_IDLE_MS, PveController } from '../../src/tasks/pve.ts';
import { chestKey, type ChestRecord } from '../../src/world/cache/chests.ts';
import { Inventory } from '../../src/world/inventory.ts';
import type { EntityInfo, ItemStack, Vec3 } from '../../src/world/types.ts';
import { FakeBot, FakeInventory, FLOOR_Y, FlatWorld } from './skills/build-fakes.ts';
import { fakeWorld, harness } from './skills/fakes.ts';
import { flatGen, type GenWorld } from './skills/genworld.ts';
import { fakeHome, item } from './skills/home-fakes.ts';
import { FakeLoop, FakeMover, FakeSource } from './skills/pve-fakes.ts';
import { loadFixture, recordedLogin } from './world/helpers.ts';

const never = () => false;
const src = (p: string): string => readFileSync(new URL(`../../src/${p}`, import.meta.url), 'utf8');

// ---- 2: a take of gear skips worn pieces ------------------------------------------------------------------------------

describe('Track RF58 (2): `!get <tool>` takes no piece the wear rule calls worn', () => {
  const shovel = (left: number, o: Partial<ItemStack> = {}): ItemStack => ({ ...item('iron_shovel', 1), damage: 250 - left, ...o });
  const ok = makeToolOk(() => 10, () => 10);

  it('Realm 2026-12-20: with a 10/250 shovel at home (toolWearLimit 10, `left > limit`) the take leaves it and says why (before: took it)', async () => {
    const h = fakeHome({ containers: { '3,0,0': { kind: 'chest', items: [shovel(10)] } }, inv: [shovel(8)] });
    await h.logistics.scan(never);
    const seen: WornSeen[] = [];
    const r = await h.logistics.withdraw(never, { item: resolveBringItem('iron_shovel', ['iron_shovel']), want: 2, pick: gearPick('iron_shovel', ok, seen) });
    expect(r.taken.iron_shovel ?? 0).toBe(0);
    expect(h.inv.filter((s) => s?.name === 'iron_shovel').map((s) => s!.damage)).toEqual([242]);
    expect(seen).toEqual([{ left: 10, max: 250 }]);
    expect(wornWhy('iron_shovel', seen, 10)).toBe('the iron_shovel at home is worn (10/250 uses left; toolWearLimit 10)');
  });

  it('a worn and a usable one: the usable one, the most uses left first; enchanted pieces stay; 11/250 is not worn', async () => {
    const h = fakeHome({ containers: { '3,0,0': { kind: 'chest', items: [shovel(10), shovel(11), shovel(200, { enchants: [{ id: 17, lvl: 2 }] })] }, '-6,0,0': { kind: 'chest', items: [shovel(120)] } }, inv: [] });
    await h.logistics.scan(never);
    const seen: WornSeen[] = [];
    const r = await h.logistics.withdraw(never, { item: resolveBringItem('iron_shovel', ['iron_shovel']), want: 2, pick: gearPick('iron_shovel', ok, seen) });
    expect(r.taken.iron_shovel).toBe(2);
    expect(h.inv.filter((s) => s?.name === 'iron_shovel').map((s) => 250 - s!.damage!).sort((a, b) => b - a)).toEqual([120, 11]);
    expect(h.inv.some((s) => s?.enchants?.length)).toBe(false);
  });

  it('a Mending piece at its mending reserve is worn for the take too; the words for several', () => {
    const seen: WornSeen[] = [];
    const p = gearPick('iron_shovel', ok, seen);
    expect(p.accept(shovel(24, { enchants: [{ id: 26, lvl: 1 }] }))).toBe(false); // (reserve 25 of 250)
    expect(p.accept(shovel(26))).toBe(true);
    expect(p.accept(shovel(4))).toBe(false);
    expect(p.accept(item('iron_pickaxe', 1))).toBe(false);
    expect(seen).toEqual([{ left: 4, max: 250 }]); // (the enchanted piece is the owner's: never counted as a worn one)
    p.accept(shovel(9));
    expect(wornWhy('iron_shovel', seen, 10)).toBe('the 2 iron_shovel at home are worn (9/250, 4/250 uses left; toolWearLimit 10)');
    expect(wornWhy('iron_shovel', [], 10)).toBeUndefined();
  });

  it("`!get`'s stock take uses the pick with the survival kit's rule and puts the worn words in its end line", () => {
    const s = src('chat/commands-home.ts');
    expect(s).toMatch(/pick: gearPick\(item, gearOk\(\), worn\)/);
    expect(s).toMatch(/wornWhy\(item, worn, d\.settings\.get\('toolWearLimit'\)\)/);
    expect(s).toMatch(/kit\(\)\?\.toolOk \?\? makeToolOk/);
  });
});

// ---- 1: unreachable marks made near the body -------------------------------------------------------------------------

const rec = (x: number, o: Partial<ChestRecord> = {}): ChestRecord => ({ x, y: 0, z: 0, kind: 'chest', size: 27, free: 27, stacks: 0, contents: {}, room: {}, boxes: { empty: 0, full: 0 }, double: false, readAt: 0, ...o });
const found = (blocks: number, at: Vec3): PathResult => ({ status: 'found', path: Array.from({ length: blocks + 1 }, (_, i) => ({ x: at.x - (blocks - i), y: at.y, z: at.z, feet: at.y, move: 'walk' as const, cost: 1 })), cost: blocks, expanded: blocks, ms: 1, unknown: false, limited: false });
const noWay = (at: Vec3, expanded = 900): PathResult => ({ status: 'none', path: [{ x: Math.floor(at.x), y: Math.floor(at.y), z: Math.floor(at.z), feet: at.y, move: 'start', cost: 0 }], cost: 0, expanded, ms: 1, unknown: false, limited: false });
const capture = (lines: string[]) => ({ debug() {}, info: (m: string) => lines.push(m), warn: (m: string) => lines.push(m), error: (m: string) => lines.push(m) });
const gotos = (calls: readonly string[]): string[] => calls.filter((c) => c.startsWith('goto '));

describe('Track RF58 (1): a start shut in, and the marks made near the body', () => {
  it('shutNodes: every plan an exhaustive none from a standable start over at most SHUT_NODES nodes, no segment walked', () => {
    const none = (expanded: number, o: object = {}) => ({ status: 'none' as const, nodes: 1, expanded, ...o });
    expect(SHUT_NODES).toBe(4096); // (Track RF60: by region, whatever its size; was 32)
    expect(shutNodes([none(1), none(1), none(1)], 0)).toBe(1); // (the Realm's pocket: `no move from the start`)
    expect(shutNodes([none(12), none(30)], 0)).toBe(30);
    expect(shutNodes([none(1), none(33)], 0)).toBe(33); // (Track RF60: an exhaustive region of 33 is shut in too)
    expect(shutNodes([none(1), none(SHUT_NODES + 1)], 0)).toBeUndefined(); // past the bound: not judged
    expect(shutNodes([none(1, { limited: true })], 0)).toBeUndefined();
    expect(shutNodes([none(1, { unknown: true })], 0)).toBeUndefined();
    expect(shutNodes([{ status: 'none', nodes: 0, expanded: 0 }], 0)).toBeUndefined(); // (no standable start)
    expect(shutNodes([none(1), { status: 'partial', nodes: 4, expanded: 2 }], 0)).toBeUndefined();
    expect(shutNodes([none(1)], 1)).toBeUndefined(); // (it walked)
    expect(shutNodes([], 0)).toBeUndefined();
    expect(shutWords({ x: 20216.4, y: 91, z: -487.6 }, 1)).toBe('I am shut in at 20216 91 -488: no way out without digging');
    expect(shutWords({ x: 1, y: 2, z: 3 }, 6)).toBe('I am shut in at 1 2 3: no way out without digging (6 places to stand)');
  });

  it('a mark made from a start shut in is probed again from any other cell; marks from another cell are `elsewhere`', () => {
    const m = rec(3, { unreachable: 'goto: unreachable', unreachableAt: 1, unreachableFrom: { x: 0, y: 0, z: 0 } });
    const shut = { ...m, unreachableShut: 1 };
    expect(MARK_MOVED).toBe(8);
    expect(markedAway(m, { x: 2.5, y: 0, z: 0.5 })).toBe(false); // (RF56: 2 off, kept)
    expect(markedAway(shut, { x: 2.5, y: 0, z: 0.5 })).toBe(true);
    expect(markedAway(shut, { x: 0.9, y: 0, z: 0.2 })).toBe(false); // (the same cell: still shut in)
    expect(markedElsewhere(m, { x: 2.5, y: 0, z: 0.5 })).toBe(true);
    expect(markedElsewhere(m, { x: 0.5, y: 0, z: 0.5 })).toBe(false);
    expect(markedElsewhere(rec(3, { unreachable: 'no path', unreachableAt: 1 }), { x: 9, y: 0, z: 0 })).toBe(false);
    // a probe's verdict (from home as a rule) keeps RF56's rule: not probed again each time the bot stands a block on
    expect(markedElsewhere({ ...m, unreachable: 'no path' }, { x: 2.5, y: 0, z: 0.5 })).toBe(false);
  });

  it('Realm 2026-12-20: the marks made from one cell 4 off and kept for their hour are probed again when a way from here reaches one of them, and read (before: all kept)', async () => {
    const lines: string[] = [];
    const h = fakeHome({
      containers: { '3,0,0': { kind: 'chest', items: [item('oak_log')] }, '5,0,0': { kind: 'chest', items: [item('glass')] }, '7,0,0': { kind: 'chest' }, '-6,0,0': { kind: 'chest' } },
      inv: [],
      probe: async (g, from) => {
        const p = (g as { p: Vec3 }).p;
        return p.x === -6 ? noWay(from) : found(Math.ceil(Math.abs(p.x - from.x)), p);
      },
      log: capture(lines),
    });
    const at = 1_000_000 - 10 * 60_000;
    const trench = { x: -4, y: -2, z: 0 }; // (a trench 4 off, within MARK_MOVED)
    for (const x of [3, 5, 7]) h.memory.set(rec(x, { unreachable: 'goto: unreachable', unreachableAt: at, unreachableFrom: trench }));
    h.memory.set(rec(-6, { unreachable: 'no path', unreachableAt: at, unreachableFrom: { x: 0, y: 0, z: 0 } })); // (made here: kept)
    h.setPos({ x: 0.5, y: 0, z: 0.5 });
    const r = await h.logistics.scan(never);
    expect(r.read.map(chestKey).sort()).toEqual(['3,0,0', '5,0,0', '7,0,0']);
    expect(r.unreachable!.map((u) => chestKey(u.p))).toEqual(['-6,0,0']);
    expect(r.reprobed).toBe(3);
    expect(lines).toContain('chests: the 3 containers marked unreachable from -4 -2 0 probed again: a way from here reaches 3 0 0');
    expect(reprobeLine(r)).toBe('3 marked unreachable from elsewhere probed again: 3 read, 1 unreachable');
    expect(reprobeLine({ ...r, reprobed: 0 })).toBeUndefined();
  });

  it('a group whose nearest mark is still out of reach stays marked, for one probe', async () => {
    const probes: string[] = [];
    const h = fakeHome({
      containers: { '3,0,0': { kind: 'chest' }, '5,0,0': { kind: 'chest' } },
      inv: [],
      probe: async (g, from) => {
        probes.push(chestKey((g as { p: Vec3 }).p));
        return noWay(from);
      },
    });
    const at = 1_000_000 - 60_000;
    for (const x of [3, 5]) h.memory.set(rec(x, { unreachable: 'goto: unreachable', unreachableAt: at, unreachableFrom: { x: -4, y: 0, z: 0 } }));
    h.setPos({ x: 0.5, y: 0, z: 0.5 });
    const r = await h.logistics.scan(never);
    expect(probes).toEqual(['3,0,0']);
    expect(r.unreachable!.map((u) => chestKey(u.p)).sort()).toEqual(['3,0,0', '5,0,0']);
    expect(r.reprobed ?? 0).toBe(0);
  });

  it('a probe that finds its start shut in marks with it; that mark is probed again from the next cell', async () => {
    let shutIn = true;
    const h = fakeHome({
      containers: { '3,0,0': { kind: 'chest' } },
      inv: [],
      probe: async (g, from) => (shutIn ? noWay(from, 1) : found(3, (g as { p: Vec3 }).p)),
    });
    h.setPos({ x: 0.5, y: 0, z: 0.5 }); // (on home's block: no probe from home besides)
    await h.logistics.scan(never);
    expect(h.memory.get({ x: 3, y: 0, z: 0 })).toMatchObject({ unreachable: 'no path', unreachableFrom: { x: 0, y: 0, z: 0 }, unreachableShut: 1 });
    shutIn = false;
    h.setPos({ x: 1.5, y: 0, z: 0.5 });
    const r = await h.logistics.scan(never);
    expect(r.read.map(chestKey)).toEqual(['3,0,0']);
    expect(h.memory.get({ x: 3, y: 0, z: 0 })).not.toHaveProperty('unreachableShut');
  });

  it("the build's reprobe hands every mark with a cell to the scan (before: only those MARK_MOVED off the body, then judged from home)", () => {
    const s = src('chat/commands-build.ts');
    // (Track RF59: of those, the marks whose last read holds what the bill lacks: logistics.ts marksFor)
    expect(s).toMatch(/marksFor\(hc\.logistics\.records\(\)/);
    expect(src('skills/home/logistics.ts')).toMatch(/filter\(\(x\) => !!x\.unreachable && !!x\.unreachableFrom/);
    expect(s).not.toMatch(/markedAway\(r, me/);
  });
});

// ---- 3 and 4: `!chests scan` from a start shut in ------------------------------------------------------------------

describe('Track RF58 (3, 4): `!chests scan` from a start shut in', () => {
  it('Realm 2026-12-20: the probes from home say all are reachable, the first walk finds the bot shut in: no other walk, nothing marked, said once with the cell (before: 19 walks, 19 marks)', async () => {
    const lines: string[] = [];
    const all = new Set(['3,0,0', '5,0,0', '7,0,0', '-5,0,0']);
    const h = fakeHome({
      containers: Object.fromEntries([...all].map((k) => [k, { kind: 'chest' }])),
      inv: [],
      gotoFail: all,
      gotoShut: 1,
      probe: async (g, from) => found(Math.ceil(Math.abs((g as { p: Vec3 }).p.x - from.x)), (g as { p: Vec3 }).p),
      log: capture(lines),
    });
    h.setPos({ x: 40.5, y: -3, z: 0.5 }); // (out of the home area: the probes start at home)
    expect(h.logistics.atHome()).toBe(false);
    const r = await h.logistics.scan(never);
    expect(new Set(gotos(h.calls).map((c) => c.slice(5))).size).toBe(1);
    expect(r.unreachable).toEqual([]);
    for (const k of all) expect(h.memory.get({ x: Number(k.split(',')[0]), y: 0, z: 0 })?.unreachable).toBeUndefined();
    expect(r.pending).toHaveLength(3);
    expect(r.shutIn).toEqual({ at: { x: 40, y: -3, z: 0 }, places: 1 });
    expect(r.failed[0]!.reason).toBe('goto: unreachable from 40 -3 0 (shut in)');
    expect(lines.filter((l) => l.includes('shut in'))).toEqual(['chests: I am shut in at 40 -3 0: no way out without digging: 3 containers left for a scan from elsewhere, none marked by this scan' /* (Track RF60) */]);
    expect(scanShort(r)).toMatch(/^chests: read 0 of 4 within \d+ blocks, I am shut in at 40 -3 0: no way out without digging, 3 read later, in /);
    expect(scanLine(r)).toMatch(/I am shut in at 40 -3 0: no way out without digging/);
    expect(scanLine(r)).not.toMatch(/could not open/);
    expect(reprobeLine(r)).toBe('I am shut in at 40 -3 0: no way out without digging');
  });

  it('unreachable lines say where they were judged from', () => {
    expect(unreachableFrom([{ from: { x: 1, y: 2, z: 3 } }, { from: { x: 1, y: 2, z: 3 } }, {}])).toBe(' from 1 2 3');
    expect(unreachableFrom([{ from: { x: 1, y: 2, z: 3 } }, { from: { x: 4, y: 2, z: 3 } }])).toBe(' from 1 2 3 and 4 2 3'); // (Track RF59: the places named)
    expect(unreachableFrom([])).toBe('');
    const r: ScanReport = { ok: true, found: 19, read: [], fresh: 0, forgotten: 0, failed: [], requests: 0, ms: 2000, radius: 24, unreachable: [{ p: { x: 1, y: 0, z: 0 }, kind: 'chest', reason: 'goto: unreachable', from: { x: 20216, y: 91, z: -488 } }] };
    expect(scanShort(r)).toBe('chests: read 0 of 19 within 24 blocks, 1 unreachable from 20216 91 -488, in 2.0 s');
  });
});

// ---- 3: the fell and the gather from a pocket ------------------------------------------------------------------------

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

describe('Track RF58 (3): a gather from a closed pocket ends at once with the why', () => {
  /** A 1x1 pocket 3 deep at 0 0 (feet at -63) and an oak 6 off. */
  function pocket(): GenWorld {
    const gen = flatGen();
    for (const y of [-61, -62, -63]) gen.set(0, y, 0, 'air');
    for (let y = -60; y < -55; y++) gen.put(6, y, 2, 'oak_log');
    for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) if (gen.blockAt(6 + dx, -55, 2 + dz)?.name === 'air') gen.put(6 + dx, -55, 2 + dz, 'oak_leaves');
    return gen;
  }

  it('the walk says the start is shut in (the real navigator: SkillResult `shut`), and the fell ends `shut_in` after FELL_SHUT_WALKS walks (before: logs_left after every stand and pillar spot)', async () => {
    const h = closedLoop(pocket(), { x: 0.5, y: -63, z: 0.5 });
    const g = await drive(h, h.skills.goto({ type: 'block', p: { x: 4, y: -60, z: 0 } }, { timeoutTicks: 400 }));
    expect(g).toMatchObject({ ok: false, reason: 'unreachable', shut: 1 });
    const tree = h.skills.treeAt({ x: 6, y: -58, z: 2 })!;
    expect(tree).toBeDefined();
    const r = await drive(h, h.skills.fellTree(tree));
    expect(r.reason).toBe('shut_in');
    expect(r.shut).toEqual({ at: { x: 0, y: -63, z: 0 }, places: 1 });
    expect(r.repaths).toBe(FELL_SHUT_WALKS);
    expect(r.broken).toEqual([]);
    // an open start is never shut in: the same walk from the ground
    const open = closedLoop(pocket(), { x: -3.5, y: -60, z: 0.5 });
    const g2 = await drive(open, open.skills.goto({ type: 'block', p: { x: 4, y: -60, z: 0 } }, { timeoutTicks: 400 }));
    expect(g2.ok).toBe(true);
  });

  const TREE: Tree = { kind: 'oak', logs: [0, 1, 2, 3].map((i) => ({ x: 6, y: -60 + i, z: 2 })), base: { x: 6, y: -60, z: 2 }, top: -57, leaves: 20, partial: false, grounded: true };
  const res = (o: Partial<FellResult>): FellResult => ({ ok: false, broken: [], left: TREE.logs, repaths: 2, digFailures: 0, corrections: 0, ticksDigging: 0, ...o });
  function gatherWith(fell: () => FellResult) {
    const fells: number[] = [];
    const deps: GatherDeps = {
      skills: {
        findTrees: () => (fells.length >= 10 ? [] : [TREE]), // (a cap: the old rule never ends)
        fellTree: () => (fells.push(1), Promise.resolve(fell())),
        collect: () => Promise.resolve({ ok: true as const, gained: {}, pickedUp: 0, skipped: 0, ticks: 5, corrections: 0 }),
        goto: () => Promise.resolve({ ok: true as const }),
        cancel: () => undefined,
        status: () => ({ running: undefined }),
      } as unknown as GatherDeps['skills'],
      inventory: new Inventory(() => null, () => 1n),
      position: () => ({ x: 0.5, y: -63, z: 0.5 }),
      ready: () => true,
      waitTicks: () => new Promise((r) => setTimeout(r, 0)),
      corrections: () => 0,
    };
    return { g: new GatherWoodTask(deps), fells };
  }

  it('Realm 2026-12-20: `!get oak_log 4` from the pocket ends after one fell with `I am shut in at ...` (before: the same oak 82 times in 226 s, then `no oak trees within 48 blocks`)', async () => {
    const { g, fells } = gatherWith(() => res({ reason: 'shut_in', shut: { at: { x: 20216, y: 91, z: -488 }, places: 1 } }));
    expect(await g.start({ target: 4, kind: 'oak' })).toBe('failed');
    expect(fells).toHaveLength(1);
    expect(g.lastError).toBe('I am shut in at 20216 91 -488: no way out without digging');
  });

  it('a tree whose fell ends `hostile_near` with no log off it is tried HOSTILE_TREE_TRIES times, then left (before: without end)', async () => {
    const { g, fells } = gatherWith(() => res({ reason: 'hostile_near' }));
    expect(await g.start({ target: 4, noTreeRounds: 1 })).toBe('failed');
    expect(fells).toHaveLength(3);
    expect(HOSTILE_TREE_TRIES).toBe(3);
  });
});

// ---- 4: the lines -------------------------------------------------------------------------------------------------------

describe('Track RF58 (4): the lines', () => {
  it('`!smelt` with input from home has an estimate: the cookers as if carried and the take (before: none)', () => {
    expect(smeltHomeEta(12, ['blast_furnace', 'blast_furnace'])).toBe('about 55 s'); // (12 x 10 / 4 + 15 + 10; the Realm took 47 s)
    expect(smeltHomeEta(8, undefined)).toMatch(/^about \d+ (s|min)$/);
    expect(src('chat/commands-smelt.ts')).toMatch(/out of the chests at home first, \$\{smeltHomeEta\(n, guess\?\.kinds\)\}/);
  });

  it("a build's estimate adds its fetch: the kinds not carried in full (before: the house said `about 80 s` for 127 s)", () => {
    const need = new Map([['oak_planks', 100], ['oak_stairs', 40], ['glass', 8], ['torch', 4], ['wooden_door', 1], ['cobblestone', 41]]);
    const carried = (n: string): number => (n === 'cobblestone' ? 64 : 0);
    expect(fetchSeconds(need, carried)).toBe(10 + 5 * 5);
    expect(fetchSeconds(need, () => 999)).toBe(0);
    expect(buildEta('clear', 2, 195, 35)).toBe('about 2 min in all'); // (81 s + 35 s; the Realm 127 s)
    expect(buildEta('clear', 2, 195)).toBe('about 81 s in all');
    expect(buildEta('fill', 150)).toBe('about 60 s');
  });

  it('`!get glass 2` while a stopped build keeps the home glass says so before it makes any (before: straight to `!mine sand 2`)', () => {
    expect(keptLine('glass', 112, 2)).toBe('get glass: the 112 at home are kept for the stopped build (!build resume uses them; !bring glass 2 takes 2 anyway); I get 2 another way');
    expect(keptLine('glass', 1, 1)).toBe('get glass: the 1 at home is kept for the stopped build (!build resume uses it; !bring glass 1 takes one anyway); I get 1 another way');
    expect(src('chat/commands-home.ts')).toMatch(/if \(getKept\(item\)\) return \{ loose: a\.loose, boxes: 0, home: 0, \.\.\.\(getNear\(\) && a\.home > 0 \? \{ kept: a\.home \} : \{\}\) \}/);
    expect(src('chat/commands-get.ts')).toMatch(/if \(h\.kept\) reply\(keptLine\(s\.item, h\.kept, n\)\)/);
  });

  it("a build's done line in chat: the copy's name without its place, no place said twice, no `0 skipped`, no rate", () => {
    expect(chatLabel('file starter_house_west_of_oak_at_20225_m494 at 20222 95 -497 (180)')).toBe('file starter_house_west_of_oak');
    expect(chatLabel('design starter_house_west_of_oak_at_20225_m494 [dig out]')).toBe('design starter_house_west_of_oak [dig out]');
    expect(chatLabel('preset farm_shed at 20230 94 -497 [dig out]')).toBe('preset farm_shed at 20230 94 -497 [dig out]');
    expect(chatLabel('file castle at 1 2 3')).toBe('file castle at 1 2 3');
    const short = buildDoneShort('file starter_house_west_of_oak_at_20225_m494 at 20222 95 -497 (180)', '192 / 192 placed, 0 skipped', 62.4);
    expect(short).toBe('build file starter_house_west_of_oak: done, 192 / 192 placed in 62 s');
    expect(Buffer.byteLength(short)).toBeLessThan(97);
    expect(buildDoneShort('preset farm_shed at 20230 94 -497 [dig out]', '35 / 35 dug, 2 skipped', 53)).toBe('build preset farm_shed at 20230 94 -497 [dig out]: done, 35 / 35 dug, 2 skipped in 53 s');
  });

  it('a design moved for `!build design <name> at <place>` names the design once and says no cost (its copy made no call)', () => {
    const s = src('chat/commands-design.ts');
    expect(s).toMatch(/else if \(job\.moved\) first = `design \$\{job\.moved\}`;/);
    expect(s).toMatch(/job\.movedFrom \? '' : 'no call, no cost'/);
  });
});

// ---- 4: the fetch's line and what it takes -------------------------------------------------------------------------

describe("Track RF58 (4): what the bill's made-first crafts use is taken with the crafts' class", () => {
  /** the server's whole recipe set (BDS 1.26.60.6 crafting_data of fixtures/1.26.60/login-idle), as rf56-home's. */
  const FULL = (): RecipeIndex => {
    const names = new Map(recordedLogin().itemRegistry.itemstates.map((s) => [s.runtime_id, bareName(s.name)] as const));
    const index = new RecipeIndex((id) => names.get(id));
    index.handle(loadFixture('login-idle.jsonl.gz').find((l) => l.name === 'crafting_data')!.params as CraftingDataPacket);
    return index;
  };
  const NEEDED = (n: string): number => (n === 'oak_planks' ? 300 : n === 'chest' || n === 'crafting_table' ? 1 : 0);

  it("Realm 2026-12-20: the line said `from home: 4 spruce_log; craft first 16 spruce_planks`, and the first step takes the spruce logs (before: `craft chest 1` of the build's own oak planks)", () => {
    const recipes = FULL();
    const home = new Map([['oak_log', 128], ['spruce_log', 64]]);
    const b = billOf({ need: new Map([['oak_planks', 40], ['chest', 1], ['crafting_table', 1]]), loose: new Map([['oak_planks', 64]]), boxed: new Map(), home, recipes, chain: { needed: NEEDED }, furnaceNear: true });
    expect(billSteps(b)[0]).toBe('from home: 4 spruce_log');
    const now: FetchNow = { slots: [{ name: 'oak_planks', count: 64, networkId: 0, metadata: 0 }], recipes, homeLoose: home, never: THROWAWAY_BLOCKS, round: true, chain: { needed: NEEDED } };
    expect(nextFetchStep(b, now)).toEqual({ kind: 'home', want: { spruce_log: 4 }, keep: 3 });
    expect(b.craftUses).toEqual(expect.arrayContaining(['spruce_log']));
  });
});

// ---- 5: a cell that lands after the stop --------------------------------------------------------------------------------

describe('Track RF58 (5): a design cell placed after `!build stop` is counted', () => {
  it('lateLanded: the place holds its block, the dig no block, the replace its new block', () => {
    const at = (n: string) => () => n;
    const torch = { op: 'place' as const, pos: { x: 20225, y: 98, z: -492 }, name: 'torch', item: 'torch' };
    expect(lateLanded(torch, at('torch'))).toBe(true);
    expect(lateLanded(torch, at('minecraft:torch'))).toBe(true);
    expect(lateLanded(torch, at('air'))).toBe(false);
    expect(lateLanded(torch, () => undefined)).toBe(false);
    expect(lateLanded({ op: 'dig', pos: { x: 0, y: 0, z: 0 }, name: 'dirt' }, at('air'))).toBe(true);
    expect(lateLanded({ op: 'dig', pos: { x: 0, y: 0, z: 0 }, name: 'dirt' }, at('dirt'))).toBe(false);
    expect(lateLanded({ op: 'replace', pos: { x: 0, y: 0, z: 0 }, from: 'dirt', to: 'stone', item: 'stone' }, at('stone'))).toBe(true);
    expect(lateLanded({ op: 'scaffold', pos: { x: 0, y: 0, z: 0 } }, at('dirt'))).toBe(false);
  });

  it('the runner counts a step that came back done after the pause (finishStep through lateCell)', () => {
    const s = src('skills/build/runner.ts');
    expect(s).toMatch(/this\.lateScaffold\(step\); \/\/ Track RF56\n\s+this\.lateCell\(step\); \/\/ Track RF58/);
    expect(s).toMatch(/this\.finishStep\(step, true, 'landed after the pause'\);/);
  });
});

// ---- 6: a forest of branch logs -------------------------------------------------------------------------------------

describe('Track RF58 (6): the gather walks to no forest of lone branch logs', () => {
  function branch(): GenWorld {
    const w = flatGen();
    // a big oak's branch 8 over the ground, its trunk out of the loaded logs: leaves under it, then air
    w.put(20, -53, 0, 'oak_log');
    w.put(20, -54, 0, 'oak_leaves');
    // a real tree further off
    for (let y = -60; y < -55; y++) w.put(40, y, 0, 'oak_log');
    return w;
  }

  it('trunkGrounded: a trunk down to the ground; a branch over leaves and air is none; unknown cells say nothing', () => {
    const w = branch();
    const at = (p: Vec3) => w.blockAt(p.x, p.y, p.z);
    expect(trunkGrounded(at, { x: 40, y: -56, z: 0 })).toBe(true);
    expect(trunkGrounded(at, { x: 40, y: -60, z: 0 })).toBe(true);
    expect(trunkGrounded(at, { x: 20, y: -53, z: 0 })).toBe(false);
    expect(trunkGrounded(() => undefined, { x: 20, y: -53, z: 0 })).toBeUndefined();
    expect(groundedLogs(at, [{ x: 20, y: -53, z: 0 }, { x: 40, y: -58, z: 0 }])).toEqual([{ x: 40, y: -58, z: 0 }]);
    expect(groundedLogs(undefined, [{ x: 20, y: -53, z: 0 }])).toHaveLength(1);
  });

  it('Realm 2026-12-20: a `forest of 1 log` that is a branch is blacklisted, not walked to; the next forest is (before: 21.7 s, 103 blocks for nothing)', async () => {
    const w = branch();
    const walks: Vec3[][] = [];
    const task = new GatherWoodTask({
      skills: { findTrees: () => [], goto: (g: { goals: { p: Vec3 }[] }) => (walks.push(g.goals.map((x) => x.p)), Promise.resolve({ ok: true })) } as never,
      inventory: { slots: [], freeSlots: () => [] },
      position: () => ({ x: 0, y: -60, z: 0 }),
      ready: () => true,
      waitTicks: () => Promise.resolve(),
      corrections: () => 0,
    });
    const bl: string[] = [];
    task.useForests({
      clusters: () => [
        { center: { x: 20, y: -53, z: 0 }, logs: [{ x: 20, y: -53, z: 0 }], cached: 0, distance: 20 },
        { center: { x: 40, y: -58, z: 0 }, logs: [0, 1, 2, 3, 4].map((i) => ({ x: 40, y: -60 + i, z: 0 })), cached: 0, distance: 40 },
      ],
      blockAt: (p: Vec3) => w.blockAt(p.x, p.y, p.z),
      blacklist: (p: Vec3, why: string) => bl.push(`${chestKey(p)} ${why}`),
    });
    const t = task as unknown as { walkToForest(gen: number, pos: Vec3, o: object): Promise<string>; gen: number };
    expect(await t.walkToForest(t.gen, { x: 0, y: -60, z: 0 }, {})).toBe('walked');
    expect(walks).toHaveLength(1);
    expect(walks[0]!.every((p) => p.x === 40.5)).toBe(true);
    expect(bl).toEqual(['20,-53,0 no trunk down to the ground (branch logs only)']);
  });
});

// ---- 7: the walk home a job cut -------------------------------------------------------------------------------------

const F = -60;
const HOME: Vec3 = { x: 0, y: F, z: 0 };

class QuickJob extends BaseProcess {
  readonly kind = 'user' as const;
  readonly priority = PRIORITY.user;
  readonly name: string;
  constructor(name: string) {
    super();
    this.name = name;
  }
  protected run(): void {}
  protected halt(): void {}
  status() {
    return { line: this.name };
  }
  end(): void {
    this.finish();
  }
}

function pve(grid?: { stand: () => number | undefined; cls: (x: number, y: number, z: number) => unknown }) {
  const source = new FakeSource();
  const loop = new FakeLoop();
  const ents = new Map<bigint, EntityInfo>();
  const mover = Object.assign(new FakeMover(), { collect: () => Promise.resolve({ ok: true }) });
  if (grid) Object.defineProperty(mover, 'nav', { value: { busy: false, grid } });
  const self = { runtimeId: 1n, health: 20, food: 20 };
  const c = new PveController({ source, world: { entities: ents, inventory: new Inventory(() => null, () => 1n), self }, loop, skills: mover, home: () => HOME, shelter: () => undefined, inactive: () => false, options: { guard: { on: false, radius: 16 } } });
  source.emit('start_game', { entity_id: -42n });
  source.emit('set_health', { health: 20 });
  c.settings.set('mobReflex', false);
  return { loop, ents, pve: c, mover };
}

const homeWalks = (m: FakeMover): number => m.gotos.filter((g) => (g.goal.type as string) === 'block' && (g.goal as unknown as { p: Vec3 }).p.x === 0 && (g.goal as unknown as { p: Vec3 }).p.z === 0).length;

function idlePast(s: ReturnType<typeof pve>): void {
  s.loop.step(40);
  const t = performance.now();
  const spy = vi.spyOn(performance, 'now').mockReturnValue(t + JOB_HOME_IDLE_MS + 1000);
  s.loop.step(40);
  spy.mockRestore();
}

describe('Track RF58 (7): a job that cuts the idle walk home arms it again', () => {
  it('Realm 2026-12-20: `!gather birch_log 8` cut the walk home 84 off; once it ends the walk home comes again (before: 133 s standing there)', async () => {
    const s = pve();
    s.loop.pos = { x: 2.5, y: F, z: 0.5 };
    const first = s.pve.processes.add(new QuickJob('gather'));
    s.loop.step(25);
    s.loop.pos = { x: 84.5, y: F, z: 0.5 };
    first.end();
    idlePast(s);
    expect(homeWalks(s.mover)).toBe(1); // the idle walk home starts
    const second = s.pve.processes.add(new QuickJob('gather')); // the owner's next gather, 84 off, cuts it
    s.loop.step(25);
    await new Promise((r) => setTimeout(r, 0));
    expect(s.pve.jobHomeArmed?.names).toEqual(['gather']);
    second.end();
    idlePast(s);
    expect(homeWalks(s.mover)).toBe(2);
    s.pve.dispose();
  });

  it('a job started 84 off with no walk home under way arms nothing, as before', () => {
    const s = pve();
    s.loop.pos = { x: 84.5, y: F, z: 0.5 };
    const job = s.pve.processes.add(new QuickJob('gather'));
    s.loop.step(25);
    job.end();
    idlePast(s);
    expect(homeWalks(s.mover)).toBe(0);
    s.pve.dispose();
  });
});

// ---- 8: the walk home's hostile check ----------------------------------------------------------------------------------

describe("Track RF58 (8): the walk home after a chore counts an archer only with a line on the bot (CT1's rule)", () => {
  /** a solid floor at y -62 and -63 (the bot stands on it), caves under it. */
  const solid = { boxes: [[0, 0, 0, 1, 1, 1]], top: 1, leaves: false };
  const air = { boxes: [], top: 0, leaves: false };
  const grid = { stand: () => undefined, cls: (_x: number, y: number) => (y === -62 || y === -63 ? solid : air) };
  const skeleton = (id: bigint, pos: Vec3): EntityInfo => ({ runtimeId: id, uniqueId: id, type: 'minecraft:skeleton', pos, vel: { x: 0, y: 0, z: 0 } }) as EntityInfo;

  it('Realm 2026-12-20: a skeleton in the caves under the bot holds no walk home with `reach`; one in sight does; without `reach` (the flee) as before', () => {
    const s = pve(grid);
    const me = { x: 10.5, y: -61, z: 0.5 };
    s.ents.set(7n, skeleton(7n, { x: 12.5, y: -72, z: 0.5 }));
    expect(s.pve.homeWayBlock(me, HOME, { reach: true })).toBeUndefined();
    expect(s.pve.homeWayBlock(me, HOME)).toBe('an archer or a witch within 16');
    s.ents.set(8n, skeleton(8n, { x: 18.5, y: -61, z: 0.5 }));
    expect(s.pve.homeWayBlock(me, HOME, { reach: true })).toBe('an archer or a witch within 16');
    s.pve.dispose();
  });
});

describe('Track RF58 (5): the real runner, a design cell placed as the stop comes', () => {
  it('Realm 2026-12-20: a torch whose place was under way when `!build stop` came is counted, and the resume does not place it again (before: 1 placed for 2 standing, the step run again)', async () => {
    const w = new FlatWorld();
    const ground = FLOOR_Y + 1;
    const blocks = placeStructure(readLayers(JSON.stringify({ name: 'row', layers: [['###']], legend: { '#': 'stone_bricks' } })), { x: 3, y: ground, z: 0 });
    const plan = planBuild(w, { kind: 'file', label: 'row', places: blocks }, { start: { x: 0, y: ground, z: 0 } });
    const bot = new FakeBot(w, new FakeInventory({ stone_bricks: 8 }), { x: 0.5, y: ground, z: 0.5 });
    const base = bot.deps();
    const places: string[] = [];
    let stops = 0;
    const lines: string[] = [];
    const second = { x: 4, y: ground, z: 0 };
    const r: BuildRunner = new BuildRunner(plan, {
      ...base,
      log: { ...capture(lines), debug: () => {} },
      place: (p, o) => {
        places.push(`${p.x},${p.y},${p.z}`);
        if (stops === 0 && p.x === second.x && p.y === second.y && p.z === second.z) {
          stops++;
          r.pause(); // (the stop came; the click already went: the block lands after it)
        }
        return base.place(p, o);
      },
    });
    expect(await r.run()).toEqual({ state: 'paused' });
    expect(w.name(second)).toBe('stone_bricks');
    expect(r.stats.placed).toBe(2);
    expect(lines).toContain(`build: the stone_bricks at ${second.x} ${second.y} ${second.z} landed after the pause: counted`);
    expect((await r.run()).state).toBe('done');
    expect(r.stats.placed).toBe(3);
    expect(places.filter((k) => k === `${second.x},${second.y},${second.z}`)).toHaveLength(1);
  }, 60_000);
});
