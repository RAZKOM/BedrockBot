// Track RF56: the leftovers of Realm check 53, the builder: a design moved onto other ground seated on it, a section
// that never ends shut in its own pit, the fetch's chests probed again after a move, its wood chosen from what is
// stocked, its park keeping the kit, a stop that leaves no block, and the lines of a trapped build.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { silentLogger } from '../../src/log.ts';
import { DesignCommand, type DesignHost } from '../../src/chat/commands-design.ts';
import { designPlaces, designSite, type DesignFile } from '../../src/skills/build/design/answer.ts';
import { resolveDesignConfig } from '../../src/skills/build/design/config.ts';
import { columnDepths, groundNear, seatDepth, sliceCells, sunkText, TREE_HEAD } from '../../src/skills/build/design/move.ts';
import { loadPresets } from '../../src/skills/build/design/presets.ts';
import { siteCellOf, siteFromSnapshot, type SiteSnapshot } from '../../src/skills/build/design/site.ts';
import { loadDesign } from '../../src/skills/build/design/store.ts';
import { blockSchema } from '../../src/skills/build/formats/java.ts';
import { SceneWorld, canGetOf } from './skills/design-scenes.ts';
import { BuildController, type BuildHost } from '../../src/chat/commands-build.ts';
import { registerHardeningCommands, type HardeningDeps } from '../../src/chat/commands.ts';
import type { Chat } from '../../src/chat/chat.ts';
import type { ChatLine } from '../../src/core/text.ts';
import { BuildRunner } from '../../src/skills/build/runner.ts';
import type { JobResult } from '../../src/tasks/process/result.ts';
import { BaseProcess, PRIORITY, ProcessManager } from '../../src/tasks/process/manager.ts';
import { FakeBot, FakeInventory, FlatWorld } from './skills/build-fakes.ts';

// ---- (1) a design moved onto other ground is seated on it ---------------------------------------------------------------

const PRESETS = loadPresets().presets;
/** The Realm's starter house drawn on a hillside's low ground (the asker on a step 5 high beside it) and its kept site. */
const HILLSIDE = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures/design/starter-house-hillside.json'), 'utf8')) as { design: DesignFile; site: SiteSnapshot };

/**
 * The flat meadow of the check (grass at 94, the feet at 95) round 20225 -494, with an oak whose crown hangs over the
 * house's east columns 7 to 11 over its floor (trunk 20231 -494, 9 high) and a small oak on the path in front of the
 * door (trunk 20225 -488, 5 high, leaves from 98).
 */
const OAK = { x: 20231, z: -494, top: 103 };
const PATH_OAK = { x: 20225, z: -488, top: 99 };
const meadow = new SceneWorld((x, y, z) => {
  if (x < 10000 || x > 30000) return undefined; // (not loaded)
  if (x === OAK.x && z === OAK.z && y >= 95 && y <= OAK.top) return 'oak_log';
  if (y >= 102 && y <= 106 && Math.abs(x - OAK.x) <= 3 && Math.abs(z - OAK.z) <= 3) return 'oak_leaves';
  if (x === PATH_OAK.x && z === PATH_OAK.z && y >= 95 && y <= PATH_OAK.top) return 'oak_log';
  if (y >= 98 && y <= 101 && Math.abs(x - PATH_OAK.x) <= 1 && Math.abs(z - PATH_OAK.z) <= 1 && z > -490) return 'oak_leaves';
  return y > 94 ? 'air' : y === 94 ? 'grass_block' : y >= 80 ? 'dirt' : 'stone';
});

const hostFor = (tmp: string): DesignHost => {
  let t = Date.UTC(2026, 11, 20, 9);
  const dir = join(tmp, `c${Math.random().toString(36).slice(2)}`, 'build', 'designs');
  const d = HILLSIDE.design;
  mkdirSync(join(dir, 'versions', d.name), { recursive: true });
  writeFileSync(join(dir, `${d.name}.json`), JSON.stringify(d));
  writeFileSync(join(dir, 'versions', d.name, `site-${d.slice}.json`), JSON.stringify(HILLSIDE.site));
  return {
    config: resolveDesignConfig({ monthlyUsd: 5 }),
    dir,
    key: () => ({ state: 'unset' }),
    log: silentLogger,
    world: () => meadow,
    asker: () => ({ pos: { x: 20225.5, y: 95, z: -480.5 }, yaw: 0 }),
    waypoint: () => undefined,
    dimension: () => 0,
    stock: () => ({ carried: new Map([['cobblestone', 128], ['oak_planks', 64], ['oak_log', 16], ['glass', 8], ['torch', 4], ['dirt', 64], ['gravel', 4]]), home: new Map() }),
    canGet: (items) => canGetOf(items),
    bill: () => undefined,
    taken: () => false,
    presets: () => PRESETS,
    now: () => (t += 1000),
    schema: blockSchema(),
  };
};

describe('Track RF56 (1): a design moved onto other ground is seated on the ground there', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'rf56-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  it('the hillside house went 0 or 1 into its old ground in 42 of its 49 columns, 4 or 5 in 5 of its east wall (the step): its seat is 0', () => {
    const old = { places: designPlaces(HILLSIDE.design), slice: siteFromSnapshot(HILLSIDE.site) };
    const depths = columnDepths(sliceCells(old.slice), old.places);
    expect(depths).toHaveLength(49);
    expect(depths.filter((d) => d <= 1)).toHaveLength(42);
    expect(depths.filter((d) => d >= 4)).toHaveLength(5);
    expect(Math.max(...depths)).toBe(5);
    expect(seatDepth(old)).toBe(0);
    // (the old rule: its lowest layer 5 under the feet it was asked at)
    expect(HILLSIDE.design.at[1] - HILLSIDE.design.asked.y).toBe(-5);
  });

  it('moved to the flat meadow: its floor on the grass (95), no pit dug, the reply says it is on the ground (before: 5 into it, a pit of 262 cells)', async () => {
    const c = new DesignCommand(hostFor(tmp));
    const h = (c as unknown as { h: DesignHost }).h;
    const lines: string[] = [];
    const r = await c.placeAt('starter_house_west_of_oak', ['20225', '95', '-494'], 0, (m) => lines.push(m));
    expect(typeof r === 'string' ? r : '').toBe('');
    const name = (r as { name: string }).name;
    const m = loadDesign(h.dir!, name)!;
    expect(m.at).toEqual([20222, 95, -497]);
    expect(lines[0]).toMatch(/^design starter_house_west_of_oak v1 moved to 20225 95 -494: on the ground, \d+ columns of ground fitted \(\d+ cut down, \d+ filled up\)$/);
    // the build starts right after: no hint to run it (before: `... !build design <copy> builds it`)
    expect(lines[1]).not.toMatch(/no call|cost/); // (Track RF58: a copy that made no call says nothing of a cost)
    expect(lines.join(' ')).not.toMatch(/builds it/);
    // nothing of the meadow under the grass is dug: the path's gravel takes the grass's place (94), as it lay in the old
    // ground beside the doorstep (before: the path 89, the floor 90, a pit 5 deep)
    expect(m.digs.filter(([, y]) => y < 94)).toEqual([]);
    const gravel = designSite(m).filter((b) => b.name === 'gravel').map((b) => [b.pos.x, b.pos.y, b.pos.z]);
    expect(gravel).toEqual([
      [20225, 94, -489],
      [20225, 94, -488],
    ]);
    expect(m.digs.filter(([, y]) => y === 94)).toEqual(gravel);
  });

  it('the y given is only where the ground is looked for: the grass block itself (94) or a y over the meadow (110) seat it the same', async () => {
    for (const y of ['94', '110']) {
      const c = new DesignCommand(hostFor(tmp));
      const h = (c as unknown as { h: DesignHost }).h;
      const r = await c.placeAt('starter_house_west_of_oak', ['20225', y, '-494'], 0, () => undefined);
      const m = loadDesign(h.dir!, (r as { name: string }).name)!;
      expect([y, m.at[1]]).toEqual([y, 95]);
    }
  });

  it("a tree's crown over the head room is never dug (the oak's leaves 7 to 11 over the floor); a trunk on the path is dug whole, nothing left floating", async () => {
    const c = new DesignCommand(hostFor(tmp));
    const h = (c as unknown as { h: DesignHost }).h;
    const r = await c.placeAt('starter_house_west_of_oak', ['20225', '95', '-494'], 0, () => undefined);
    const m = loadDesign(h.dir!, (r as { name: string }).name)!;
    const dug = m.digs.map(([x, y, z]) => ({ x, y, z, name: meadow.blockAt({ x, y, z })?.name }));
    // the path's surface is 94: leaves are dug up to its head room only, never the crown
    expect(dug.filter((d) => d.name === 'oak_leaves' && d.y > 94 + TREE_HEAD)).toEqual([]);
    expect(dug.filter((d) => Math.abs(d.x - OAK.x) <= 3 && Math.abs(d.z - OAK.z) <= 3 && d.y >= 102)).toEqual([]);
    // the oak on the path: its 5 logs dug (from its foot up), its leaves left to decay
    const trunk = dug.filter((d) => d.x === PATH_OAK.x && d.z === PATH_OAK.z && d.name === 'oak_log').map((d) => d.y).sort((a, b) => a - b);
    expect(trunk).toEqual([95, 96, 97, 98, 99]);
  });

  it('the ground near a y; the words for how deep it goes', () => {
    const cell = (x: number, y: number, z: number) => siteCellOf(meadow.blockAt({ x, y, z }));
    expect(groundNear(cell, 20220, 95, -494)).toBe(95);
    expect(groundNear(cell, 20220, 94, -494)).toBe(95);
    expect(groundNear(cell, 20220, 130, -494)).toBe(95);
    expect(groundNear(cell, 20220, 60, -494)).toBe(95); // (up from under the ground)
    expect(groundNear(cell, 20220, 40, -494)).toBeUndefined(); // (more than 48 cells of dirt and stone over it)
    expect(groundNear(cell, OAK.x, 100, OAK.z)).toBe(95); // (down a trunk: a tree is no ground)
    expect(groundNear(cell, 5, 95, 5)).toBeUndefined(); // (not loaded)
    // (in blocks under the ground's top: a floor level with the grass is on the ground)
    expect(sunkText([0, 0, -1])).toBe('on the ground');
    expect(sunkText([1, 1, 0])).toBe('on the ground');
    expect(sunkText([5, 5, 5])).toBe('sunk 4 into the ground');
    expect(sunkText([0, 1, 4])).toBe('sunk up to 3 into the ground');
    expect(sunkText([3, 5])).toBe('sunk 2 to 4 into the ground');
    expect(sunkText([])).toBe('');
  });
});

// ---- (2), (3), (7): the build's lines and walks after a trap ----------------------------------------------------------

const F = -60;
const LINE: ChatLine = { type: 'chat', source: 'Owner', message: '!build', body: '!build', xuid: '', truth: false };

/** A build host on a flat world (build-commands.test's), the bot at 0 F 0. */
function buildHost(inv: Record<string, number> = {}): { h: BuildHost; said: string[]; dispatched: string[]; pm: ProcessManager } {
  const world = new FlatWorld();
  const bot = new FakeBot(world, new FakeInventory(inv), { x: 0.5, y: F, z: 0.5 });
  const pm = new ProcessManager();
  const said: string[] = [];
  const dispatched: string[] = [];
  const h: BuildHost = {
    world,
    position: () => bot.feet,
    inventory: bot.inv,
    throwawayMin: () => 16,
    scaffold: () => true,
    processes: pm,
    runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
    dispatch: (_line, c) => void dispatched.push(c),
    load: () => {
      throw new Error('no files');
    },
    say: (m) => said.push(m),
    log: silentLogger,
  };
  return { h, said, dispatched, pm };
}

/** A fetch step's process (a `!get` started by the dispatch) that ends at once with `result`. */
class Step extends BaseProcess {
  readonly kind = 'user' as const;
  readonly outcome: Promise<JobResult>;
  readonly name: string;
  constructor(name: string, result: JobResult) {
    super();
    this.name = name;
    this.outcome = Promise.resolve(result);
  }
  get priority(): number {
    return PRIORITY.user;
  }
  protected run(): void {
    queueMicrotask(() => this.finish());
  }
  protected halt(): void {}
  status() {
    return { line: this.name };
  }
}

describe('Track RF56 (7): the lines of a trapped build say the real cause', () => {
  it('a step that changed nothing: its own why and the walk home that failed (before: `!get gravel 2 changed nothing`)', async () => {
    const { h, dispatched, pm } = buildHost({ dirt: 16 });
    h.home = () => ({ x: 40, y: F, z: 40 });
    const why = 'got 0 of 40 cobblestone: 1496 cells inside the protected area round home';
    h.dispatch = (_l, c) => {
      dispatched.push(c);
      pm.add(new Step('mine', { state: 'failed', why }));
    };
    h.approach = (_p, o) => {
      o?.failed?.('unreachable (no way out of 0 -60 0)');
      return Promise.resolve(false);
    };
    const out: string[] = [];
    await new BuildController(h).run(LINE, `wall 0 ${F} 5 9 5 4 cobblestone fetch`.split(' '), (m) => out.push(m));
    expect(dispatched).toEqual(['get cobblestone 40']);
    expect(out[1]).toBe(`build: fetch for wall 10x4 cobblestone stopped after 1 command: !get cobblestone 40 changed nothing (${why}); no walk home from here (unreachable (no way out of 0 -60 0))`);
  });

  it('a fetch probes again the home chests marked unreachable from elsewhere before its first bill', async () => {
    const { h, dispatched } = buildHost({ dirt: 16 });
    const order: string[] = [];
    h.reprobe = vi.fn(() => {
      order.push('reprobe');
      return Promise.resolve('2 marked unreachable from elsewhere probed again: 2 read, 0 unreachable');
    });
    h.dispatch = (_l, c) => {
      order.push(c);
      dispatched.push(c);
    };
    await new BuildController(h).run(LINE, `wall 0 ${F} 5 9 5 4 cobblestone fetch`.split(' '), () => undefined);
    expect(order[0]).toBe('reprobe');
    expect(order[1]).toBe('get cobblestone 40');
  });

  it("`!build resume` after a design's dig out is done goes on with the design (before: `[dig out] is done (nothing to resume)`)", () => {
    const tmp = mkdtempSync(join(tmpdir(), 'rf56-resume-'));
    try {
      const file = join(tmp, 'progress.json');
      const box = { min: { x: 0, y: F - 3, z: 0 }, max: { x: 1, y: F - 1, z: 1 } };
      writeFileSync(file, JSON.stringify({ v: 1, args: ['design', 'house_at_20225_m494', 'dig'], feet: { x: 0, y: F, z: 0 }, label: '[dig out] house_at_20225_m494', kind: 'clear', box, total: 12, count: 12, done: '', state: 'done', fetch: true, owner: { type: 'chat', source: 'Owner', xuid: '' } }));
      const { h } = buildHost();
      h.progressFile = () => file;
      const c = new BuildController(h);
      const run = vi.spyOn(c, 'run').mockResolvedValue(undefined);
      const out: string[] = [];
      c.resume(LINE, (m) => out.push(m));
      expect(out.filter((m) => m.includes('nothing to resume'))).toEqual([]);
      expect(run).toHaveBeenCalledWith(LINE, ['design', 'house_at_20225_m494'], expect.any(Function));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('Track RF56 (2): an unreachable `!home go` says why', () => {
  it("in the base's rule words, the game chat's end line short (before: `home: unreachable`)", async () => {
    const cmds = new Map<string, { run: (c: { reply: (m: string, tag?: unknown) => void; args: string[] }) => void }>();
    const chat = { register: (c: { name: string; run: never }) => void cmds.set(c.name, c) } as unknown as Chat;
    const go = vi.fn(() => Promise.resolve({ ok: false, reason: 'unreachable', cause: 'rule:protected_area', note: 'no digging in the base (protectRadius)' }));
    const deps = { health: () => ({ health: 20, food: 20, deaths: 0, dead: false }), position: () => ({ x: 0, y: F, z: 0 }), home: { get: () => ({ x: 40, y: F, z: 40 }), set: () => undefined, go } } as unknown as HardeningDeps;
    registerHardeningCommands(chat, deps);
    const out: { m: string; tag?: unknown }[] = [];
    cmds.get('home')!.run({ reply: (m, tag) => out.push({ m, tag }), args: ['go'] });
    await vi.waitFor(() => expect(out).toHaveLength(2));
    expect(out[0]!.m).toBe('walking to home 40 -60 40');
    expect(out[1]!.m).toBe('home: unreachable (no digging in the base (protectRadius))');
    expect(out[1]!.tag).toMatchObject({ end: 'home: unreachable (no digging in the base)' });
  });
});
