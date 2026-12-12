// decision 0170 addendum, docs/dev/design.md "Versions": a design's versions and the change call. The site kept with a
// design (read back exactly as it was read), the versions folder (list, load, make current, forget), what changed from
// one version to the next, the answer a change starts from (also for a design made before versions), what building a
// version over another takes down first, and `!design change|from|versions|use` with recorded answers (a fake fetch;
// never the real API).
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { silentLogger } from '../../../src/log.ts';
import type { Sender } from '../../../src/chat/chat.ts';
import { DesignCommand, planForPreset, type DesignHost } from '../../../src/chat/commands-design.ts';
import { designPlaces, designSite, placeAnswer, type DesignFile } from '../../../src/skills/build/design/answer.ts';
import { DESIGN_JOB_MODELS, resolveDesignConfig } from '../../../src/skills/build/design/config.ts';
import { loadPresets } from '../../../src/skills/build/design/presets.ts';
import { changeText, designSystem, fromPresetText } from '../../../src/skills/build/design/prompt.ts';
import { isSiteSnapshot, readSite, siteCellOf, siteFromSnapshot, sitePlanFor, snapshotSite, type SiteCell } from '../../../src/skills/build/design/site.ts';
import { designPath, forgetDesign, loadDesign, monthSpend, saveDesign, spendFile } from '../../../src/skills/build/design/store.ts';
import { answerOf, cellBoxes, designCells, designDiff, diffText, keepFirst, listVersions, loadSite, loadVersion, needOf, nextRev, revOf, saveSite, saveVersion, undoCells, undoDigs, useVersion, versionsDir, withoutDesign } from '../../../src/skills/build/design/versions.ts';
import { blockSchema } from '../../../src/skills/build/formats/java.ts';
import { viewCardinal } from '../../../src/skills/build/states.ts';
import type { Bill } from '../../../src/skills/build/bill.ts';
import { canGetOf, flatHouse, gapBridge, stoneHouse, type Scene } from './design-scenes.ts';
import { BuildController, type BuildHost } from '../../../src/chat/commands-build.ts';
import { FlatWorld, FLOOR_Y } from './build-fakes.ts';

const PRESETS = loadPresets().presets;
const SYSTEM = designSystem(PRESETS);
const KEY = `sk-ant-api03-${'x'.repeat(93)}AA`;
const schema = blockSchema()!;
const HUT = /^EXAMPLE 1[\s\S]*?\n(\{.*\})$/m.exec(SYSTEM)![1]!;

/** The hut with a chimney on its roof (two cobblestone cells over its north-west corner). */
const hutWith = (f: (a: Record<string, unknown> & { structure: { layers: string[][] }; site?: Record<string, unknown> }) => void): string => {
  const a = JSON.parse(HUT) as Record<string, unknown> & { structure: { layers: string[][] }; site?: Record<string, unknown> };
  f(a);
  return JSON.stringify(a);
};
const CHIMNEY = hutWith((a) => {
  a.structure.layers.push(['c....', '.....', '.....', '.....', '.....'], ['c....', '.....', '.....', '.....', '.....']);
});
/** The chimney one stone high, and no path. */
const LOWER = hutWith((a) => {
  a.structure.layers.push(['c....', '.....', '.....', '.....', '.....']);
  a.site = { fill: (a.site as { fill: unknown }).fill };
});
const NO_PATH = hutWith((a) => {
  a.structure.layers.push(['c....', '.....', '.....', '.....', '.....'], ['c....', '.....', '.....', '.....', '.....']);
  a.site = { fill: (a.site as { fill: unknown }).fill };
});

/** An SSE stream of one answer. */
function answerSse(text: string, usd = { input: 900, output: 1200 }): string {
  const ev = (e: string, d: unknown) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`;
  return [
    ev('message_start', { type: 'message_start', message: { model: 'claude-fable-5-2', usage: { input_tokens: usd.input, cache_read_input_tokens: 0, cache_creation_input_tokens: 2400, output_tokens: 1 } } }),
    ev('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
    ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }),
    ev('content_block_stop', { type: 'content_block_stop', index: 0 }),
    ev('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: usd.output } }),
    ev('message_stop', { type: 'message_stop' }),
  ].join('');
}

interface Sent {
  body: { model: string; messages: { content: { text: string }[] | string }[]; system: { text: string }[] };
}
/** An answer: a recorded stream, or one made from the request (a model that keeps what it is shown). */
type Answer = string | ((body: Sent['body']) => string);
function fakeFetch(answers: Answer[], sent: Sent[] = []): typeof fetch {
  let n = 0;
  return (async (_url: string | URL, init?: RequestInit) => {
    await Promise.resolve();
    const body = JSON.parse(init?.body as string) as Sent['body'];
    sent.push({ body });
    const a = answers[Math.min(n++, answers.length - 1)]!;
    return new Response(typeof a === 'string' ? a : a(body), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
}
/** The current design a change call shows (its JSON line), changed by `f`, as the answer. */
const keeping = (f: (a: { structure: { layers: string[][] } }) => void): Answer => (body) => {
  const turn = body.messages[0]!.content as { text: string }[];
  const json = /at this site:\n(\{.*\})\n/.exec(turn[1]!.text)![1]!;
  const a = JSON.parse(json) as { structure: { layers: string[][] } };
  f(a);
  return answerSse(JSON.stringify(a));
};

const same = (a: SiteCell | undefined, b: SiteCell | undefined): boolean => JSON.stringify(a) === JSON.stringify(b);

describe('the site kept with a design', () => {
  it('reads back every cell the checks read, as it was read, from tens of kilobytes; nothing outside it', () => {
    for (const scene of [flatHouse(), stoneHouse(), gapBridge()] as Scene[]) {
      const live = readSite(scene.world, scene.feet, viewCardinal(scene.yaw), sitePlanFor(scene.words));
      const snap = snapshotSite(live);
      const text = JSON.stringify(snap);
      const back = JSON.parse(text) as unknown;
      expect(isSiteSnapshot(back)).toBe(true);
      const kept = siteFromSnapshot(back as typeof snap);
      let cells = 0;
      for (let z = -1; z <= live.side; z++)
        for (let x = -1; x <= live.side; x++)
          for (let y = live.low - 1; y <= live.high + 1; y++) {
            cells++;
            if (!same(kept.read(x, y, z), live.read(x, y, z))) throw new Error(`${scene.name}: ${x} ${y} ${z}: ${JSON.stringify(kept.read(x, y, z))} != ${JSON.stringify(live.read(x, y, z))}`);
          }
      expect([scene.name, kept.ground, kept.top.map((t) => t?.name), kept.origin, kept.side, kept.low, kept.high, kept.layers]).toEqual([scene.name, live.ground, live.top.map((t) => t?.name), live.origin, live.side, live.low, live.high, live.layers]);
      expect(kept.read(-2, 0, 0)).toBeUndefined();
      expect(kept.read(0, live.high + 2, 0)).toBeUndefined();
      // (runs per column: 18 to 32 KB for 18 000 to 45 000 cells, ores and all)
      expect([scene.name, cells > 10_000, text.length < 60_000]).toEqual([scene.name, true, true]);
    }
  });

  it('a cell not loaded stays not loaded; the flags the checks read survive', () => {
    const scene = flatHouse();
    scene.world.set({ x: 101, y: -60, z: 203 }, 'water');
    scene.world.set({ x: 101, y: -59, z: 203 }, 'oak_planks'); // a player's (built)
    const live = readSite({ blockAt: (p) => (p.x === 105 ? undefined : scene.world.blockAt(p)) }, scene.feet, 'south', sitePlanFor('a hut'));
    const kept = siteFromSnapshot(snapshotSite(live));
    const l = (wx: number, wy: number, wz: number) => kept.read(wx - live.origin.x, wy - live.origin.y, wz - live.origin.z);
    expect(l(105, -61, 205)).toBeUndefined();
    expect(l(101, -60, 203)).toEqual(siteCellOf({ name: 'water', stateId: -1, states: {}, hardness: 0, solid: false, boxes: [] }));
    expect(l(101, -59, 203)?.built).toBe(true);
    expect(kept.unknown).toBe(live.unknown);
  });
});

describe('the versions folder', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'design-versions-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  const file = (name: string, over: Partial<DesignFile> = {}): DesignFile => ({ format: 'bedrockbot-design', version: 2, name, about: 'a', layers: [['cc']], legend: { c: 'stone' }, at: [0, 0, 0], rotation: 0, digs: [], site: [], size: [2, 1, 1], asked: { x: 0, y: 0, z: 0, facing: 'south' }, request: 'two stones', model: 'm', usd: 0.1, created: '2026-12-09T10:00:00.000Z', blocks: 2, siteBlocks: 0, ...over });

  it('a design made before versions is version 1; a change keeps it and makes v2 current; use goes back; forget takes all', () => {
    const dir = join(tmp, 'a');
    saveDesign(dir, file('hut')); // (DG1's way: no rev, no folder)
    expect(listVersions(dir, 'hut').map((v) => [v.rev, v.current, v.ask])).toEqual([[1, true, 'two stones']]);
    expect(nextRev(dir, 'hut')).toBe(2);
    keepFirst(dir, 'hut');
    saveVersion(dir, file('hut', { rev: 2, from: 1, change: 'one more stone', layers: [['ccc']], blocks: 3, usd: 0.2, created: '2026-12-09T11:00:00.000Z' }));
    expect(listVersions(dir, 'hut').map((v) => [v.rev, v.from ?? null, v.current, v.ask, v.blocks])).toEqual([[1, null, false, 'two stones', 2], [2, 1, true, 'one more stone', 3]]);
    expect(loadDesign(dir, 'hut')!.layers).toEqual([['ccc']]);
    expect(loadVersion(dir, 'hut', 1)!.layers).toEqual([['cc']]);
    expect(loadVersion(dir, 'hut', 9)).toBeUndefined();
    expect(useVersion(dir, 'hut', 1)!.layers).toEqual([['cc']]);
    expect([revOf(loadDesign(dir, 'hut')!), loadDesign(dir, 'hut')!.layers]).toEqual([1, [['cc']]]);
    expect(listVersions(dir, 'hut').map((v) => [v.rev, v.current])).toEqual([[1, true], [2, false]]);
    expect(nextRev(dir, 'hut')).toBe(3);
    expect(useVersion(dir, 'hut', 7)).toBeUndefined();
    // the versions folder is no structure: the designs folder lists the current files only
    expect(readdirSync(dir).sort()).toEqual(['hut.json', 'versions']);
    expect(() => versionsDir(dir, '../x')).toThrow(/no design name/);
    expect(forgetDesign(dir, 'hut')).toBe(true);
    expect([existsSync(designPath(dir, 'hut')), existsSync(join(dir, 'versions', 'hut'))]).toEqual([false, false]);
  });

  it('a kept site is written once per site and read back; a bad reference or file reads as none', () => {
    const dir = join(tmp, 'b');
    const s = flatHouse();
    const snap = snapshotSite(readSite(s.world, s.feet, 'south', sitePlanFor('a hut')));
    const ref = saveSite(dir, 'hut', snap);
    expect(ref).toMatch(/^[0-9a-f]{12}$/);
    expect(saveSite(dir, 'hut', snap)).toBe(ref);
    expect(readdirSync(versionsDir(dir, 'hut'))).toEqual([`site-${ref}.json`]);
    expect(loadSite(dir, 'hut', ref)?.side).toBe(snap.side);
    expect(loadSite(dir, 'hut', '../../etc')).toBeUndefined();
    expect(loadSite(dir, 'hut', undefined)).toBeUndefined();
    writeFileSync(join(versionsDir(dir, 'hut'), 'site-000000000000.json'), '{"format":"x"}');
    expect(loadSite(dir, 'hut', '000000000000')).toBeUndefined();
  });
});

describe('what changed, the answer a change starts from, and what a build over another version takes down', () => {
  const scene = flatHouse();
  const live = readSite(scene.world, scene.feet, 'south', sitePlanFor('a hut'));
  const placed = (json: string) => {
    const p = placeAnswer(JSON.parse(json) as never, live.origin, PRESETS);
    if (!p.ok) throw new Error(p.errors.join('; '));
    return p.placed;
  };
  const fileOf = (json: string, rev: number): DesignFile => {
    const p = placed(json);
    return {
      format: 'bedrockbot-design', version: 2, name: 'cobble_hut', about: 'a hut', layers: p.layers, legend: p.legend, at: [p.at.x, p.at.y, p.at.z], rotation: p.rotation, size: [p.size.x, p.size.y, p.size.z],
      digs: p.site.digs.map((c) => [c.x, c.y, c.z]), site: [...new Map(p.site.places.map((b) => [b.name, { block: b.name, cells: p.site.places.filter((x) => x.name === b.name).map((x) => [x.pos.x, x.pos.y, x.pos.z] as [number, number, number]) }])).values()],
      asked: { x: scene.feet.x, y: scene.feet.y, z: scene.feet.z, facing: 'south' }, request: 'a small hut', model: 'm', usd: 0.1, created: '2026-12-09T10:00:00.000Z', blocks: p.places.length, siteBlocks: p.site.places.length, rev,
    };
  };

  it('added, removed and changed cells, and the dug cells; in words', () => {
    const a = fileOf(HUT, 1);
    const b = fileOf(CHIMNEY, 2);
    const d = designDiff(a, b);
    expect([d.added.length, d.removed.length, d.changed.length]).toEqual([2, 0, 0]);
    expect(d.added.map((x) => x.name)).toEqual(['cobblestone', 'cobblestone']);
    expect(diffText(d)).toBe('2 blocks added');
    const c = fileOf(NO_PATH, 3);
    const back = designDiff(b, c);
    expect([back.added.length, back.removed.length, back.changed.length]).toEqual([0, 3, 0]);
    expect(diffText(back)).toBe('3 blocks removed');
    expect(diffText(designDiff({ ...b, digs: [[1, 2, 3]] }, { ...c, digs: [[1, 2, 4], [1, 2, 5]] }))).toBe('3 blocks removed, 2 more cells dug, 1 fewer cell dug');
    // a block turned (another state) is changed
    const turned = fileOf(HUT.replace('"west"', '"east"'), 4);
    expect(diffText(designDiff(a, turned))).toBe('1 block changed');
    expect(diffText(designDiff(a, a))).toBe('');
  });

  it('a design made before versions: its answer written back from the file places the same blocks', () => {
    const a = fileOf(HUT, 1);
    const back = answerOf({ ...a, answer: undefined }, live.origin);
    const p = placeAnswer(back, live.origin, PRESETS);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    const cells = (list: { pos: { x: number; y: number; z: number }; name: string }[]) => list.map((b) => `${b.pos.x},${b.pos.y},${b.pos.z}=${b.name}`).sort();
    expect(cells(p.placed.places)).toEqual(cells(designPlaces(a)));
    expect(cells(p.placed.site.places)).toEqual(cells(designSite(a)));
    expect(cellBoxes([{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, { x: 1, y: 0, z: 1 }, { x: 5, y: 5, z: 5 }])).toEqual([[0, 0, 0, 1, 0, 1], [5, 5, 5, 5, 5, 5]]);
  });

  it('building a version over another: the other\'s blocks this one does not want are dug, never the ground, never a block that is not theirs', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'design-undo-'));
    try {
      const snap = snapshotSite(live);
      const ref = saveSite(tmp, 'cobble_hut', snap);
      const v1 = { ...fileOf(CHIMNEY, 1), slice: ref };
      const v2 = { ...fileOf(LOWER, 2), from: 1, change: 'one stone lower, no path', slice: ref };
      saveVersion(tmp, v1);
      saveVersion(tmp, v2);
      const undo = undoCells(tmp, v2);
      // the chimney's top stone (v2 has it no more), the gravel path's 3 cells are the grass's: the ground, never undone
      expect(undo.map((u) => [u.pos.y - live.origin.y, u.names])).toEqual([[5, ['cobblestone']]]);
      const top = undo[0]!.pos;
      const want = new Map([...designCells(v2)].map(([k, b]) => [k, b.name]));
      const cell = (name: string): SiteCell => siteCellOf({ name, stateId: -1, states: {}, hardness: 1, solid: name !== 'air', boxes: name === 'air' ? [] : [[0, 0, 0, 1, 1, 1]] })!;
      expect(undoDigs(undo, want, () => cell('cobblestone'), new Set())).toEqual([top]);
      expect(undoDigs(undo, want, () => cell('oak_planks'), new Set())).toEqual([]); // (not v1's block there: a player's)
      expect(undoDigs(undo, want, () => cell('air'), new Set())).toEqual([]);
      expect(undoDigs(undo, want, () => undefined, new Set())).toEqual([]);
      // v1 current again: v2's cells it does not want are what it takes down (none: v2 has nothing v1 lacks)
      expect(undoCells(tmp, useVersion(tmp, 'cobble_hut', 1)!)).toEqual([]);
      // a path of stone where v1's gravel path was: v1's gravel in the ground comes out first (this one wants another
      // block there), the chimney's top as before
      const stone = hutWith((a) => {
        a.structure.layers.push(['c....', '.....', '.....', '.....', '.....']);
        (a.site as { set: { block: string }[] }).set[0]!.block = 'cobblestone';
      });
      const v3 = { ...fileOf(stone, 3), from: 1, change: 'a stone path', slice: ref };
      saveVersion(tmp, v3);
      expect(undoCells(tmp, v3).map((u) => [u.pos.y - live.origin.y, u.names])).toEqual([[5, ['cobblestone']], [-1, ['gravel']], [-1, ['gravel']], [-1, ['gravel']]]);
      // the world with the design built reads as the world before it (a change re-reads a site with no snapshot)
      const built = new Map(designPlaces(v1).map((b) => [`${b.pos.x},${b.pos.y},${b.pos.z}`, b.name]));
      const world = { blockAt: (p: { x: number; y: number; z: number }) => (built.has(`${p.x},${p.y},${p.z}`) ? { name: built.get(`${p.x},${p.y},${p.z}`)!, stateId: -1, states: {}, hardness: 1, solid: true, boxes: [[0, 0, 0, 1, 1, 1]] as const } : scene.world.blockAt(p)) };
      const b0 = designPlaces(v1)[0]!.pos;
      expect([world.blockAt(b0)?.name, withoutDesign(world, v1).blockAt(b0)?.name]).toEqual(['cobblestone', 'air']);
      expect(needOf({ ...v1, need: undefined }).get('cobblestone')).toBeGreaterThan(40);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('the dig part of a version built over another (BuildController.partsLeft)', () => {
  it("another version's blocks it does not want are dug first, also in a cell it digs itself; a player's block and the ground are left", () => {
    const world = new FlatWorld();
    const y = FLOOR_Y + 1;
    const at = (x: number, yy = y) => ({ x, y: yy, z: 1 });
    world.set(at(1), 'oak_planks'); // v2's porch post: v3 wants nothing there
    world.set(at(2), 'oak_planks'); // v2's, in a cell v3 digs (its own digs list): dug, not left as a player's
    world.set(at(3), 'stone_bricks'); // v2 had planks there; a player's block now: left
    world.set(at(4), 'stone_bricks'); // in v3's digs, no version's: a player's, left and counted
    world.set(at(5), 'cobblestone'); // v2 had planks, v3 wants cobblestone and it is there: kept
    const c = new BuildController({ world, log: silentLogger } as unknown as BuildHost);
    const left = c.partsLeft({
      places: [{ pos: at(5), name: 'cobblestone' }],
      site: [],
      digs: [at(2), at(4), at(6), at(1, FLOOR_Y)],
      undo: [1, 2, 3, 5].map((x) => ({ pos: at(x), names: ['oak_planks'] })).concat([{ pos: at(7, FLOOR_Y), names: ['oak_planks'] }]),
    });
    // (at 6: air already; the grass at 1 is dug as a natural block in the dig list; the grass at 7 is no version's block)
    expect(left.digs).toEqual([at(1), at(2), at(1, FLOOR_Y)]);
    expect(left.built).toBe(1);
  });

  it('a structure with every block there already ends with a done line, no build (a change that only took blocks away)', () => {
    const world = new FlatWorld();
    const y = FLOOR_Y + 1;
    const c = new BuildController({ world, log: silentLogger } as unknown as BuildHost);
    const places = [1, 2, 3].map((x) => ({ pos: { x, y, z: 1 }, name: 'cobblestone' }));
    const p = { kind: 'design' as const, name: 'hut', places, at: { x: 0, y, z: 0 } };
    expect(c.structureThere(p)).toBeUndefined();
    for (const b of places.slice(0, 2)) world.set(b.pos, 'cobblestone');
    expect(c.structureThere(p)).toBeUndefined(); // (one cell still free: the build places it)
    world.set(places[2]!.pos, 'stone_bricks');
    expect(c.structureThere(p)).toBe('build design hut: done, its 2 blocks there already, 1 cell holding another block (left)');
    world.set(places[2]!.pos, 'cobblestone');
    expect(c.structureThere({ ...p, kind: 'preset' })).toBe('build preset hut at 0 -60 0: done, its 3 blocks there already');
    // a door the bot walked through and left open: the build's own (Track B39: it was said `in other states (left)`)
    const door = { pos: { x: 4, y, z: 1 }, name: 'wooden_door', states: { 'minecraft:cardinal_direction': 'west', open_bit: 0, door_hinge_bit: 0, upper_block_bit: 0 } };
    world.set(door.pos, 'wooden_door', { 'minecraft:cardinal_direction': 'west', open_bit: 1, door_hinge_bit: 0, upper_block_bit: 0 });
    expect(c.structureThere({ ...p, places: [...places, door] })).toBe('build design hut: done, its 4 blocks there already');
    // (a door turned another way is still in other states)
    world.set(door.pos, 'wooden_door', { 'minecraft:cardinal_direction': 'north', open_bit: 0, door_hinge_bit: 0, upper_block_bit: 0 });
    expect(c.structureThere({ ...p, places: [...places, door] })).toBe('build design hut: done, its 3 blocks there already, 1 wooden_door in other states (left)');
  });
});

describe('!design change, from, versions and use (the command, recorded answers)', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'design-change-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  const owner: Sender = { kind: 'player', name: 'Owner', xuid: '1' };

  function host(answers: Answer[], sent: Sent[] = [], o: Partial<DesignHost> = {}): DesignHost & { scene: Scene } {
    const scene = flatHouse();
    let t = Date.UTC(2026, 11, 9, 12);
    return {
      scene,
      config: resolveDesignConfig({ monthlyUsd: 5 }),
      dir: join(tmp, `c${Math.random().toString(36).slice(2)}`, 'build', 'designs'),
      key: () => ({ state: 'set', key: KEY, source: 'file' }),
      fetch: fakeFetch(answers, sent),
      log: silentLogger,
      world: () => scene.world,
      asker: () => ({ pos: { x: scene.feet.x + 0.5, y: scene.feet.y, z: scene.feet.z + 0.5 }, yaw: 0 }),
      waypoint: () => undefined,
      dimension: () => 0,
      stock: () => ({ carried: new Map(scene.carried), home: new Map(scene.home) }),
      canGet: (items) => canGetOf(items),
      bill: () => undefined,
      taken: () => false,
      presets: () => PRESETS,
      now: () => (t += 1000),
      schema,
      ...o,
    };
  }
  const run = async (c: DesignCommand, args: string[]): Promise<string[]> => {
    const lines: string[] = [];
    await c.run({ sender: owner, args, reply: (m) => lines.push(m) });
    return lines;
  };

  it('a change is the next version, drawn from the current one at its kept site, wherever the bot is; v1 is kept; use goes back', async () => {
    const sent: Sent[] = [];
    const h = host([answerSse(HUT), answerSse(CHIMNEY), answerSse(NO_PATH)], sent);
    const c = new DesignCommand(h);
    const heard: number[] = [];
    c.onChange(() => heard.push(c.rev));
    expect((await run(c, ['a', 'small', 'hut']))[1]).toMatch(/^design cobble_hut: /);
    const v1 = loadDesign(h.dir!, 'cobble_hut')!;
    expect([v1.rev, v1.slice, typeof v1.answer, v1.need]).toEqual([1, expect.stringMatching(/^[0-9a-f]{12}$/), 'object', { cobblestone: 41, oak_planks: 25, glass_pane: 5, wooden_door: 1, torch: 1, gravel: 3 }]);
    // the world moved on (the bot is far away: nothing loaded); the kept site still checks the change
    const lines = await run(new DesignCommand({ ...h, world: () => ({ blockAt: () => undefined }) }), ['change', 'cobble_hut', 'add', 'a', 'chimney']);
    expect(lines[0]).toBe('designing v2 of cobble_hut: "add a chimney" (about a minute or more; it comes in a later line)');
    expect(lines[1]).toBe('design cobble_hut v2 (from v1): 2 blocks added');
    expect(lines[2]).toBe('5 wide, 6 tall, 5 deep: 75 blocks + 3 for the ground work; missing 5 glass panes and 2 more kinds (I can get them); this design cost $0.08 by Fable 5.2; details and materials in the panel (Designs); !build design cobble_hut builds it');
    // the call: the site as it was read, the current version in the answer's schema, the words; the same system block
    const change = sent[1]!.body;
    const turn = change.messages[0]!.content as { text: string }[];
    expect(turn[1]!.text).toContain('THE CURRENT DESIGN: version 1 of "cobble_hut"');
    expect(turn[1]!.text).toContain('CHANGE asked by the owner: add a chimney');
    expect(turn[1]!.text).toContain('"structure":{"layers":[["ccDcc"');
    expect(turn[1]!.text).toContain('The owner stands at x 8');
    expect(change.system[0]!.text).toBe(sent[0]!.body.system[0]!.text);
    // decision 0170 addendum 3: a new design asks the draw model, a change the change model
    expect([sent[0]!.body.model, change.model]).toEqual([DESIGN_JOB_MODELS.draw, DESIGN_JOB_MODELS.change]);
    const v2 = loadDesign(h.dir!, 'cobble_hut')!;
    expect([v2.rev, v2.from, v2.change, v2.request, v2.slice, v2.blocks]).toEqual([2, 1, 'add a chimney', 'a small hut', v1.slice, 75]);
    expect(loadVersion(h.dir!, 'cobble_hut', 1)!.blocks).toBe(73);
    // a third, then the versions and back to v2
    expect((await run(c, ['change', 'cobble_hut', 'remove', 'the', 'path']))[1]).toMatch(/: 3 blocks removed, 3 fewer cells dug$/);
    expect(await run(c, ['versions', 'cobble_hut'])).toEqual(['cobble_hut: v1 "a small hut" (76 blocks, $0.08), v2 "add a chimney" (78 blocks, $0.08), v3 current "remove the path" (75 blocks, $0.08); !design use cobble_hut v<n> makes one current, !design change cobble_hut <words> makes the next']);
    expect(await run(c, ['use', 'cobble_hut', 'v2'])).toEqual(['design cobble_hut: v2 is the current version now ("add a chimney", 78 blocks); !build design cobble_hut builds it']);
    expect(await run(c, ['use', 'cobble_hut', '2'])).toEqual(['design cobble_hut: v2 is the current version already']);
    expect(await run(c, ['use', 'cobble_hut', 'v9'])).toEqual(['design cobble_hut has no v9 (!design versions cobble_hut)']);
    expect(await run(c, ['use', 'cobble_hut', 'nine'])).toEqual(['usage: !design use <name> v<n> (!design versions <name> lists them)']);
    expect(await run(c, ['list'])).toEqual(['designs (1, newest first; !build design <name> builds one): cobble_hut v2 (5x6x5, 78 blocks, 3 dug)']);
    // every call counted; the topic heard every change (a call starting, its round, its end, a save, a use)
    expect(monthSpend(spendFile(h.dir!), Date.UTC(2026, 11, 9)).calls).toBe(3);
    expect(heard.length).toBeGreaterThanOrEqual(8);
    expect(c.lastNow()).toMatchObject({ ok: true, kind: 'change', name: 'cobble_hut', rev: 3 });
    // forget takes every version
    expect(await run(c, ['forget', 'cobble_hut'])).toEqual(['design cobble_hut forgotten']);
    expect(existsSync(join(h.dir!, 'versions', 'cobble_hut'))).toBe(false);
  });

  it('a change that fails its checks keeps the current version; no such design; the words needed', async () => {
    const h = host([answerSse(HUT), answerSse(HUT.replace('"origin":[6,0,5]', '"origin":[6,5,5]'))]);
    const c = new DesignCommand(h);
    await run(c, ['a', 'hut']);
    const lines = await run(c, ['change', 'cobble_hut', 'lift', 'it']);
    expect(lines[1]).toMatch(/^design: no buildable version \(the change to cobble_hut\) after 3 rounds/);
    expect(revOf(loadDesign(h.dir!, 'cobble_hut')!)).toBe(1);
    expect(listVersions(h.dir!, 'cobble_hut').length).toBe(1);
    expect(c.lastNow()).toMatchObject({ ok: false, kind: 'change', name: 'cobble_hut' });
    expect(await run(c, ['change', 'nohut', 'more'])).toEqual(['design: no design nohut (!design list)']);
    expect(await run(c, ['change', 'cobble_hut'])).toEqual(['usage: !design change <name> <words> (the next version of a design: !design change oak_cottage add a chimney)']);
  });

  it('a design made before versions (no kept site) is changed on the site read again, its own blocks there read as air', async () => {
    const sent: Sent[] = [];
    const h = host([answerSse(HUT), keeping((a) => a.structure.layers.push(['c....', '.....', '.....', '.....', '.....'], ['c....', '.....', '.....', '.....', '.....']))], sent);
    const c = new DesignCommand(h);
    await run(c, ['a', 'small', 'hut']);
    // as DG1 saved it: no rev, answer, slice or need; and it was built
    const d = loadDesign(h.dir!, 'cobble_hut')!;
    const old: DesignFile = { ...d };
    for (const k of ['rev', 'answer', 'slice', 'need'] as const) delete old[k];
    rmSync(join(h.dir!, 'versions'), { recursive: true, force: true });
    saveDesign(h.dir!, old);
    for (const b of designPlaces(old)) h.scene.world.set(b.pos, b.name);
    const lines = await run(c, ['change', 'cobble_hut', 'add', 'a', 'chimney']);
    expect(lines[1]).toMatch(/^design cobble_hut v2 \(from v1\): 2 blocks added$/);
    const turn = sent[1]!.body.messages[0]!.content as { text: string }[];
    expect(turn[1]!.text).toContain('THE CURRENT DESIGN: version 1');
    expect(listVersions(h.dir!, 'cobble_hut').map((v) => v.rev)).toEqual([1, 2]);
    expect(loadVersion(h.dir!, 'cobble_hut', 1)!.blocks).toBe(73);
  });

  it('`!design from <preset>`: a design of its own from the preset\'s layers, the shipped preset untouched', async () => {
    const sent: Sent[] = [];
    const p = PRESETS.get('starter_house')!;
    const before = JSON.stringify(p);
    // the model answers with the preset's own layers placed at the site
    const answer = JSON.stringify({ name: 'my_starter', about: 'the starter house, a copy', structure: { layers: p.layers, legend: p.legend }, origin: [4, -1, 6], rotation: 0 });
    const h = host([answerSse(answer)], sent);
    const c = new DesignCommand(h);
    const lines = await run(c, ['from', 'starter_house', 'with', 'a', 'stone', 'floor']);
    expect(lines[0]).toBe('designing from starter_house: "with a stone floor" (about a minute or more; the design comes in a later line)');
    expect(lines[1]).toMatch(/^design my_starter \(from the preset starter_house\): the starter house, a copy$/);
    const turn = sent[0]!.body.messages[0]!.content as { text: string }[];
    expect(turn[1]!.text).toContain('START FROM THE PRESET "starter_house"');
    expect(sent[0]!.body.model).toBe(DESIGN_JOB_MODELS.fit);
    expect(turn[1]!.text).toContain('CHANGE asked by the owner: with a stone floor');
    const d = loadDesign(h.dir!, 'my_starter')!;
    expect([d.basedOn, d.preset, d.rev, d.request]).toEqual(['starter_house', undefined, 1, 'with a stone floor']);
    expect(JSON.stringify(PRESETS.get('starter_house'))).toBe(before);
    expect(await run(c, ['from', 'no_such'])).toEqual(['design: no preset no_such (!design presets)']);
    expect(planForPreset(PRESETS.get('underground_house')!, '').kind).toBe('dig');
    expect(planForPreset(PRESETS.get('large_house')!, '').side).toBeGreaterThanOrEqual(26);
  });

  it('the panel\'s state: the call in flight (its kind, words and round), then how it ended', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const h = host([answerSse(HUT)]);
    const slow = h.fetch!;
    const c = new DesignCommand({ ...h, fetch: (async (u: string | URL, i?: RequestInit) => {
      await gate;
      return slow(u, i);
    }) as typeof fetch });
    const p = run(c, ['a', 'hut']);
    await Promise.resolve();
    expect(c.busyNow()).toMatchObject({ kind: 'new', words: 'a hut', round: 0 });
    release();
    await p;
    expect(c.busyNow()).toBeUndefined();
    expect(c.lastNow()).toMatchObject({ ok: true, kind: 'new', name: 'cobble_hut', rev: 1, usd: expect.any(Number) as number });
    expect(c.lastNow()!.line).toMatch(/^design cobble_hut: /);
  });

  it('recorded on the day: the starter house copied with a porch, a chimney added, the porch removed; building v3 over v2 takes the porch down', async () => {
    const rec = JSON.parse(readFileSync(new URL('../fixtures/design/change-rounds.json', import.meta.url), 'utf8')) as { scene: string; presets: string[]; steps: { args: string[]; lines: string[]; rounds: string[] }[] };
    // (recorded with the presets that ship now: a changed preset set or rule may make an old answer fail its checks)
    expect(rec.presets).toEqual([...PRESETS.keys()].sort());
    const h = host(rec.steps.flatMap((s) => s.rounds));
    const c = new DesignCommand(h);
    const said: string[][] = [];
    for (const s of rec.steps) said.push(await run(c, s.args));
    // the same lines as on the day but the cost (a recorded stream's usage is the day's)
    const plain = (l: string[]) => l.map((x) => x.replace(/cost \$[0-9.]+( by [A-Za-z0-9., ]+?(?=[;(]))?/, 'cost'));
    expect(said.map(plain)).toEqual(rec.steps.map((s) => plain(s.lines)));
    expect(said[1]![1]).toMatch(/: 6 blocks added, 1 changed$/);
    expect(said[2]![1]).toMatch(/: 45 blocks removed, 12 fewer cells dug$/);
    const v2 = loadVersion(h.dir!, 'starter_house_porch', 2)!;
    const v3 = loadDesign(h.dir!, 'starter_house_porch')!;
    expect([v3.rev, v3.from, v3.change, v3.basedOn, v3.slice]).toEqual([3, 2, 'remove the porch', 'starter_house', v2.slice]);
    // v3 over a built v2: every porch block over the ground is taken down; the porch's floor in the ground layer (the
    // grass it was set into) stays where v3 wants nothing there (no hole for it), and would come out where v3 wants
    // another block there (none here: v3's path goes where the porch floor's cobblestone already is)
    const undo = undoCells(h.dir!, v3);
    const at = new Set(undo.map((u) => `${u.pos.x},${u.pos.y},${u.pos.z}`));
    const removed = designDiff(v2, v3).removed;
    const over = removed.filter((b) => b.pos.y >= h.scene.feet.y);
    const mine = designCells(v3);
    const key = (p: { x: number; y: number; z: number }): string => `${p.x},${p.y},${p.z}`;
    const swap = [...designCells(v2).values()].filter((b) => b.pos.y < h.scene.feet.y && mine.has(key(b.pos)) && mine.get(key(b.pos))!.name !== b.name);
    // (and v1's block in the cell v2 changed for the chimney: dug only if the world holds v1's block there)
    expect([removed.length, over.length, swap.length, undo.length]).toEqual([45, 33, 0, 34]);
    expect(over.every((b) => at.has(`${b.pos.x},${b.pos.y},${b.pos.z}`))).toBe(true);
    expect(swap.every((b) => at.has(key(b.pos)))).toBe(true);
    expect(undo.every((u) => !u.names.includes(mine.get(`${u.pos.x},${u.pos.y},${u.pos.z}`)?.name ?? 'air'))).toBe(true);
  });

  it('Track DG6: `!design swap` makes the next version with no call: a material swapped with its shapes, a missing kind for a stored one; checked; `use` goes back', async () => {
    const sent: Sent[] = [];
    const h = host([answerSse(HUT)], sent);
    const c = new DesignCommand(h);
    await run(c, ['a', 'small', 'hut']);
    const v1 = loadDesign(h.dir!, 'cobble_hut')!;
    expect(v1.need?.cobblestone).toBe(41);
    // a material: every cobblestone cell (the structure and the site work) stone bricks, at the kept site, wherever the bot is
    const far = new DesignCommand({ ...h, world: () => ({ blockAt: () => undefined }) });
    const lines = await run(far, ['swap', 'cobble_hut', 'cobblestone', 'with', 'stone', 'bricks']);
    expect(lines[0]).toBe('design cobble_hut v2 (from v1): swapped 41 cobblestone for stone bricks');
    expect(lines[1]).toMatch(/^5 wide, 4 tall, 5 deep: 73 blocks \+ 3 for the ground work; .*; no call, no cost; details and materials in the panel \(Designs\); !build design cobble_hut builds it/);
    expect(lines).toHaveLength(2);
    expect(sent).toHaveLength(1); // no call
    const v2 = loadDesign(h.dir!, 'cobble_hut')!;
    expect([v2.rev, v2.from, v2.usd, v2.need?.cobblestone, v2.need?.stone_bricks, v2.blocks, v2.slice]).toEqual([2, 1, 0, undefined, 41, v1.blocks, v1.slice]);
    const last = far.lastNow()!;
    expect([last.ok, last.kind, last.name, last.rev, last.usd], JSON.stringify(last)).toEqual([true, 'swap', 'cobble_hut', 2, 0]);
    // only the structure: the site work keeps its kind
    expect((await run(c, ['swap', 'cobble_hut', 'stone_bricks', 'with', 'cobblestone', 'only', 'structure']))[0]).toMatch(/^design cobble_hut v3 \(from v2\): swapped \d+ stone bricks for cobblestone$/);
    // `stored`: a missing kind for the stored kind of its shape that holds the count; the kinds with none said
    const stored = await run(c, ['swap', 'cobble_hut', 'stored']);
    expect(stored[0]).toMatch(/^design cobble_hut v4 \(from v3\): swapped 5 glass panes for glass \(.*no stored kind of its shape holds/);
    expect(loadDesign(h.dir!, 'cobble_hut')!.need).toMatchObject({ glass: 5 });
    // refusals: no such kind, an unknown block, the usage; nothing saved
    expect(await run(c, ['swap', 'cobble_hut', 'lava', 'with', 'stone'])).toEqual(['design cobble_hut: swap: the design has no lava']);
    expect((await run(c, ['swap', 'cobble_hut', 'cobblestone', 'with', 'nonsense']))[0]).toMatch(/^design cobble_hut: swap: "nonsense" is no block I know/);
    expect((await run(c, ['swap', 'cobble_hut', 'cobblestone']))[0]).toMatch(/^usage: !design swap /);
    expect(listVersions(h.dir!, 'cobble_hut').map((v) => v.rev)).toEqual([1, 2, 3, 4]);
    // `use` goes back
    expect((await run(c, ['use', 'cobble_hut', 'v1']))[0]).toMatch(/^design cobble_hut: v1 is the current version now/);
    // the brief bill: the missing kinds first, then how many at home or carried
    expect(await run(c, ['bill', 'cobble_hut'])).toEqual([expect.stringMatching(/^bill for cobble_hut: missing 5 glass panes \(.*\), .*; and \d+ kinds at home or carried/) as string]);
  });

  it('Track RF13 (W5): `!design swap` to a kind the bot cannot get is a design all the same, said once; the bill still names it', async () => {
    const sent: Sent[] = [];
    // the builder's bill: oak leaves no recipe makes and !get does not get (before: the swap was refused until carried)
    const bill = (m: Record<string, number>): Bill | undefined =>
      m.oak_leaves ? { items: [], bring: [], unbox: [], crafts: [], smelts: [], furnace: false, fuel: [], get: [], cannot: [{ item: 'oak_leaves', n: m.oak_leaves, why: 'the home chests are out of it; no recipe and !get does not know it' }], ok: false } : undefined;
    const h = host([answerSse(HUT)], sent, { bill });
    const c = new DesignCommand(h);
    await run(c, ['a', 'small', 'hut']);
    const lines = await run(c, ['swap', 'cobble_hut', 'cobblestone', 'with', 'oak_leaves']);
    expect(lines[0]).toBe('design cobble_hut v2 (from v1): swapped 41 cobblestone for oak leaves (a survival build needs 41 oak leaves given: I cannot get them)');
    expect(lines.filter((l) => l.includes('given'))).toHaveLength(1);
    expect(loadDesign(h.dir!, 'cobble_hut')!.need).toMatchObject({ oak_leaves: 41 });
    expect(sent).toHaveLength(1); // no call
  });

  it('Track RF14 (F2): `!design swap` of a design whose site work levels and footings the ground: no site read, the site work as it was made with its kinds swapped; `only structure` leaves it', async () => {
    // the hut on ground that falls away by one south of its door row: a footing under its last row, the yard levelled
    const LEVELLED = hutWith((a) => {
      a.site = { level: [{ area: [6, 10, 10, 11], y: 0 }], footing: [{ block: 'cobblestone', upTo: 0 }], set: (a.site as { set: unknown }).set };
    });
    const sent: Sent[] = [];
    const h = host([answerSse(LEVELLED)], sent);
    const origin = readSite(h.scene.world, h.scene.feet, 'south', sitePlanFor('a small hut')).origin;
    for (let x = 6; x <= 10; x++) for (let z = 9; z <= 11; z++) h.scene.world.set({ x: origin.x + x, y: origin.y - 1, z: origin.z + z }, 'air');
    const c = new DesignCommand(h);
    expect((await run(c, ['a', 'small', 'hut']))[1]).toMatch(/^design cobble_hut: /);
    const v1 = loadDesign(h.dir!, 'cobble_hut')!;
    const siteOf = (d: DesignFile) => new Map(designSite(d).map((b) => [`${b.pos.x},${b.pos.y},${b.pos.z}`, b.name]));
    const s1 = siteOf(v1);
    const kinds = (m: Map<string, string>) => [...m.values()].reduce<Record<string, number>>((o, n) => ({ ...o, [n]: (o[n] ?? 0) + 1 }), {});
    expect(kinds(s1)).toEqual({ cobblestone: 5, dirt: 10, gravel: 3 });
    // from far away (nothing loaded): before, `the swap does not place: site: "level" and "footing" need the site read`
    const far = new DesignCommand({ ...h, world: () => ({ blockAt: () => undefined }) });
    const lines = await run(far, ['swap', 'cobble_hut', 'cobblestone', 'with', 'stone', 'bricks']);
    expect(lines[0]).toBe('design cobble_hut v2 (from v1): swapped 46 cobblestone for stone bricks');
    const v2 = loadDesign(h.dir!, 'cobble_hut')!;
    const s2 = siteOf(v2);
    expect(kinds(s2)).toEqual({ stone_bricks: 5, dirt: 10, gravel: 3 });
    expect([...s2.keys()].sort()).toEqual([...s1.keys()].sort());
    for (const [k, n] of s1) expect([k, s2.get(k)]).toEqual([k, n === 'cobblestone' ? 'stone_bricks' : n]);
    expect(v2.answer!.site!.footing).toEqual([{ block: 'stone_bricks', upTo: 0 }]);
    expect(v2.answer!.site!.level).toEqual([{ area: [6, 10, 10, 11], y: 0 }]);
    expect(v2.digs.length).toBe(v1.digs.length);
    // `only structure`, the bot near: the site work keeps its kinds
    expect((await run(c, ['swap', 'cobble_hut', 'stone_bricks', 'with', 'cobblestone', 'only', 'structure']))[0]).toBe('design cobble_hut v3 (from v2): swapped 41 stone bricks for cobblestone');
    const v3 = loadDesign(h.dir!, 'cobble_hut')!;
    expect(kinds(siteOf(v3))).toEqual({ stone_bricks: 5, dirt: 10, gravel: 3 });
    expect(designPlaces(v3).filter((b) => b.name === 'cobblestone')).toHaveLength(41);
    // the site only: the level's dirt for gravel, in the answer too
    expect((await run(c, ['swap', 'cobble_hut', 'dirt', 'with', 'gravel', 'only', 'site']))[0]).toMatch(/^design cobble_hut v4 \(from v3\): swapped 10 dirt for gravel/);
    const v4 = loadDesign(h.dir!, 'cobble_hut')!;
    expect(kinds(siteOf(v4))).toEqual({ stone_bricks: 5, gravel: 13 });
    expect(v4.answer!.site!.level).toEqual([{ area: [6, 10, 10, 11], y: 0, block: 'gravel' }]);
    expect(sent).toHaveLength(1); // no call
  });

  it('the change and from prompts', () => {
    expect(changeText('SITE', '{"a":1}', { name: 'hut', rev: 2, about: 'a hut', words: 'add a chimney' })).toMatch(/^SITE\n\nTHE CURRENT DESIGN: version 2 of "hut" \(a hut\), in the answer's schema, at this site:\n\{"a":1\}\n\nCHANGE asked by the owner: add a chimney\n/);
    expect(fromPresetText('SITE', 'tower', '{}', { about: 'a tower', words: '' })).toContain('CHANGE asked by the owner: none: the preset as it is');
  });
});
