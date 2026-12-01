// Track B21 (decision 0154, docs/build.md "Map art", "Tall valley builds"): a tall valley map
// art built at a useful rate, every column reached.
// The offline measure (build-measure.ts) of the job on a generated tall valley art, and on a map art file when
// B21_MAPART_FILE names one (B21_PRINT=<file> appends its line).
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readStructure } from '../../../src/skills/build/formats/index.ts';
import type { Structure } from '../../../src/skills/build/formats/mcstructure.ts';
import { MAP_COLOURS } from '../../../src/skills/build/mapart.ts';
import { parseSpec } from '../../../src/skills/build/spec.ts';
import type { BuildBlock, BuildSpec, Cell } from '../../../src/skills/build/types.ts';
import { FakeBot, FakeInventory, FLOOR_Y, FlatWorld } from './build-fakes.ts';
import { planBuild } from '../../../src/skills/build/plan.ts';
import { BuildRunner, DESCEND_AGAIN_TICKS, ITEM_WAIT } from '../../../src/skills/build/runner.ts';
import { BuildJob, type JobDeps } from '../../../src/skills/build/job.ts';
import type { PlanOptions } from '../../../src/skills/build/plan.ts';
import { reachableStands } from '../../../src/skills/build/sim.ts';
import { key } from '../../../src/skills/build/types.ts';
import { keptForMending } from '../../../src/skills/items/wear.ts';
import { farFoodTakes, freshTool } from '../../../src/chat/commands-build.ts';
import type { ItemStack } from '../../../src/world/types.ts';
import { nextFetchStep, type Bill, type FetchNow } from '../../../src/skills/build/bill.ts';
import { RecipeIndex, type CraftingDataPacket } from '../../../src/skills/craft/recipes.ts';
import { DEFAULT_JUNK, pickHotbarToolVictim, pickHotbarVictim, THROWAWAY_BLOCKS } from '../../../src/skills/survival/keeper.ts';
import { measureJob, measureLine } from './build-measure.ts';

const F = FLOOR_Y + 1;
const KINDS = Object.keys(MAP_COLOURS).filter((k) => !/grass|leaves|purple_concrete|mycelium|amethyst/.test(k)).slice(0, 27);

/** A small deterministic random (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * A tall staircase map art (a dark picture: long descents north to south, short climbs and levels between), `sx` strips
 * of `sz` columns (z 0 the noob line): re-heighted by valley its strips stand 20 and more high.
 */
export function tallArt(sx: number, sz: number, seed: number): Structure {
  const r = rng(seed);
  const blocks: BuildBlock[] = [];
  let maxY = 0;
  for (let x = 0; x < sx; x++) {
    const ys: number[] = [0];
    let z = 1;
    while (z < sz) {
      const kind = r();
      const len = kind < 0.6 ? 8 + Math.floor(r() * 18) : 1 + Math.floor(r() * 6);
      const dir = kind < 0.6 ? -1 : kind < 0.8 ? 0 : 1;
      for (let i = 0; i < len && z < sz; i++, z++) ys.push(ys[z - 1]! + dir);
    }
    const lo = Math.min(...ys);
    for (let k = 0; k < sz; k++) {
      const y = ys[k]! - lo;
      maxY = Math.max(maxY, y);
      blocks.push({ pos: { x, y, z: k }, name: KINDS[Math.floor(r() * KINDS.length)]! });
    }
  }
  return { name: 'tall', size: { x: sx, y: maxY + 1, z: sz }, blocks };
}

/** The `!build file <art> map 0 F 0 valley` spec of a structure on the flat test world (the bot north of the art). */
export function valleySpec(s: Structure) {
  const r = parseSpec(['file', 'art', 'map', '0', String(F), '0', 'valley'], { load: () => s, solid: (_x, y) => y < F, allowUnknown: true });
  if (!r.ok) throw new Error(r.error);
  return r.spec;
}

const print = (line: string): void => {
  console.log(`[B21] ${line}`);
  if (process.env.B21_PRINT) appendFileSync(process.env.B21_PRINT, `${line}\n`);
};

describe('Track B21: the offline measure of a tall valley map art', () => {
  it('a generated art of 2 x 1 tiles, strips 20 and more high: every cell placed, every walk reached', () => {
    const s = tallArt(64, 33, 21);
    const spec = valleySpec(s);
    const box = spec.places.reduce((a, p) => Math.max(a, p.pos.y), 0) - F + 1;
    expect(box).toBeGreaterThanOrEqual(20);
    const m = measureJob(spec, { x: 32, y: F, z: -72 });
    print(measureLine(`generated 64x33 (${box} high)`, m));
    expect(m.placed).toBeGreaterThan(0);
  });

  const file = process.env.B21_MAPART_FILE;
  it.skipIf(!file || !existsSync(file))('the map art file named by B21_MAPART_FILE', () => {
    const s = readStructure(readFileSync(file!), 'litematic', 'art');
    const spec = valleySpec(s);
    // the bot starts north-west of the art, as at home
    const m = measureJob(spec, { x: 10, y: F, z: -80 });
    print(measureLine('map art file', m));
  }, 3_600_000);
});

describe('Track B21: scaffold digging with the tool kept for mending', () => {
  const pillarSpec = (): ReturnType<typeof valleySpec> => {
    const r = parseSpec(['pillar', '0', String(F), '6', '9', 'stone'], { feet: { x: 0, y: F, z: 0 } });
    if (!r.ok) throw new Error(r.error);
    return r.spec;
  };
  const kept = (b: string) => (b === 'cobblestone' ? { slot: 2, name: 'netherite_pickaxe', left: 198, limit: 10 } : undefined);
  const run = async (fetch: boolean, keptTool?: typeof kept) => {
    const p = planBuild(new FlatWorld(), pillarSpec(), { start: { x: 0, y: F, z: 0 }, maxColumn: 8 });
    const bot = new FakeBot(new FlatWorld(), new FakeInventory({ stone: 9, cobblestone: 16 }), { x: 0.5, y: F, z: 0.5 });
    const asked: string[][] = [];
    const tools: (number | undefined)[] = [];
    const base = bot.deps();
    const r = new BuildRunner(p, {
      ...base,
      dig: (c, o) => {
        if (bot.world.name(c) === 'cobblestone') tools.push(o?.tool);
        return base.dig(c, o);
      },
      harvests: (b) => b !== 'cobblestone', // the pickaxe carried is kept back by the wear rule
      ...(keptTool ? { keptTool } : {}),
      ...(fetch ? { fetchMore: (items: readonly string[]) => (asked.push([...items]), true) } : {}),
    });
    return { r, asked, tools, end: await r.run() };
  };

  it('a round is asked for a pickaxe first; when it brings none the kept tool digs the column, never the hand', async () => {
    const a = await run(true, kept);
    expect(a.end).toEqual({ state: 'restock', items: ['stone_pickaxe'] });
    expect(await a.r.run()).toEqual({ state: 'done' });
    expect(a.asked).toHaveLength(1);
    expect(a.tools.length).toBeGreaterThan(0);
    expect(a.tools.every((t) => t === 2)).toBe(true);
  });

  it('with no round to ask the kept tool digs at once; without one the hand digs as before', async () => {
    const a = await run(false, kept);
    expect(a.end).toEqual({ state: 'done' });
    expect(a.tools.length).toBeGreaterThan(0);
    expect(a.tools.every((t) => t === 2)).toBe(true);
    const b = await run(false);
    expect(b.end).toEqual({ state: 'done' });
    expect(b.tools.every((t) => t === undefined)).toBe(true);
  });

  it('keptForMending: a Mending tool in the hotbar between the hard limit and its reserve, the most uses left', () => {
    const pick = (damage: number, mending = true) => ({ name: 'netherite_pickaxe', count: 1, damage, ...(mending ? { enchants: [{ id: 26, lvl: 1 }] } : {}) }) as unknown as ItemStack;
    const slots = [null, pick(2031 - 198), null, pick(2031 - 150)];
    expect(keptForMending(slots, 'cobblestone', 10, 10)).toEqual({ slot: 1, name: 'netherite_pickaxe', left: 198, limit: 10 });
    expect(keptForMending([pick(2031 - 300)], 'cobblestone', 10, 10)).toBeUndefined(); // usable: no reserve
    expect(keptForMending([pick(2031 - 8)], 'cobblestone', 10, 10)).toBeUndefined(); // at the hard limit
    expect(keptForMending([pick(2031 - 198, false)], 'cobblestone', 10, 10)).toBeUndefined(); // no Mending: worn
    expect(keptForMending([pick(2031 - 198)], 'dirt', 10, 10)).toBeUndefined(); // the hand digs it
    const main = Array.from({ length: 12 }, (_, i) => (i === 10 ? pick(2031 - 198) : null));
    expect(keptForMending(main, 'cobblestone', 10, 10)).toBeUndefined(); // the main inventory: not in the hand
  });

  it('freshTool: a scaffold pickaxe over the wear limit counts as had by a round; a worn one, another tool or none does not', () => {
    const st = (damage: number, name = 'stone_pickaxe') => ({ name, count: 1, damage }) as unknown as ItemStack;
    expect(freshTool(st(0), 'stone_pickaxe')).toBe(true);
    expect(freshTool(st(131 - 11), 'stone_pickaxe')).toBe(true);
    expect(freshTool(st(131 - 10), 'stone_pickaxe')).toBe(false);
    expect(freshTool(st(0, 'iron_pickaxe'), 'stone_pickaxe')).toBe(false);
    expect(freshTool(null, 'stone_pickaxe')).toBe(false);
  });

  it('a descend dig that times out (the tool held is not the one counted on) waits past the pull pause and digs again', async () => {
    const p = planBuild(new FlatWorld(), pillarSpec(), { start: { x: 0, y: F, z: 0 }, maxColumn: 8 });
    const bot = new FakeBot(new FlatWorld(), new FakeInventory({ stone: 9, cobblestone: 16 }), { x: 0.5, y: F, z: 0.5 });
    const base = bot.deps();
    let timedOut = 0;
    const waits: number[] = [];
    const r = new BuildRunner(p, {
      ...base,
      waitTicks: (n) => (waits.push(n), base.waitTicks(n)),
      dig: (c, o) => {
        // the first scaffold block dug from on top of the column: the server keeps it (the held tool is not the one counted on)
        if (bot.world.name(c) === 'cobblestone' && timedOut === 0 && Math.floor(bot.feet.y) === c.y + 1) {
          timedOut++;
          return Promise.resolve({ ok: false, reason: 'timeout' });
        }
        return base.dig(c, o);
      },
    });
    expect(await r.run()).toEqual({ state: 'done' });
    expect(timedOut).toBe(1);
    expect(waits).toContain(DESCEND_AGAIN_TICKS);
    expect(r.stats.skipped).toEqual([]);
  });

  it('a column is climbed again only for cells that waited for their item', () => {
    expect(ITEM_WAIT.test('out of white_concrete on the column')).toBe(true);
    expect(ITEM_WAIT.test('waits for 3 -50 7 (nothing else to click)')).toBe(false);
    expect(ITEM_WAIT.test('no stand in reach')).toBe(false);
  });
});

describe('Track B21: a round makes the scaffold pickaxe of the build own planks and cobblestone', () => {
  const fx = JSON.parse(readFileSync(new URL('../fixtures/crafting-data-early-1.26.60.json', import.meta.url), 'utf8')) as CraftingDataPacket & { items: Record<string, string> };
  const recipes = new RecipeIndex((id) => fx.items[String(id)]);
  recipes.handle(fx);
  const st = (name: string, count = 64): ItemStack => ({ name, count, networkId: 0, metadata: 0 });
  const bill: Bill = {
    items: [{ item: 'stone_pickaxe', need: 2, loose: 0, boxed: 0, home: 0, make: 2, short: 0, how: 'craft', from: '6 cobblestone, 2 stick' }],
    bring: [],
    unbox: [],
    crafts: [
      { item: 'crafting_table', n: 1, table: false },
      { item: 'stick', n: 4, table: false },
      { item: 'stone_pickaxe', n: 2, table: true },
    ],
    smelts: [],
    furnace: false,
    fuel: [],
    get: [],
    cannot: [],
    ok: false,
  };
  it('the build needs every carried plank and cobblestone: the pickaxe is crafted of them all the same, not stuck', () => {
    const slots = [st('oak_planks', 40), st('cobblestone', 40), st('stone', 30)];
    const needed = (n: string): number => (n === 'oak_planks' || n === 'cobblestone' ? 200 : 0);
    const now: FetchNow = { slots, recipes, boxed: new Map(), boxRoom: 0, never: THROWAWAY_BLOCKS, round: true, chain: { needed } };
    const s = nextFetchStep(bill, now);
    expect(s.kind === 'stuck' ? s.why : s.kind).toBe('run');
    expect(s.kind === 'run' && s.command).toMatch(/^craft stone_pickaxe 2$/);
  });
});

describe('Track B21: a box taken into a hotbar of tools', () => {
  const t = (name: string, damage = 0) => ({ name, count: 1, damage, networkId: 0, metadata: 0 }) as unknown as ItemStack;
  const ok = (s: ItemStack): boolean => (s.damage ?? 0) < 2031 - 10;
  it('a tool kept back for wear gives its slot first, then a second tool of a kind, then any tool but a weapon', () => {
    // the Realm's hotbar: 6 pickaxes (4 worn to 10 and kept back), an axe, a shovel, a sword; slot 0 selected
    const realm = [t('netherite_pickaxe'), t('netherite_pickaxe', 2021), t('netherite_pickaxe', 2021), t('netherite_axe'), t('netherite_pickaxe', 2021), t('netherite_shovel'), t('netherite_pickaxe', 2021), t('netherite_pickaxe', 100), t('netherite_sword')];
    expect(pickHotbarVictim(realm, 0, DEFAULT_JUNK)).toBe(-1);
    expect(pickHotbarToolVictim(realm, 0, ok)).toBe(6); // the last worn one
    const fresh = [t('netherite_pickaxe'), t('netherite_axe'), t('netherite_pickaxe', 100), t('netherite_shovel'), t('bow'), t('netherite_sword'), t('netherite_hoe'), t('shears'), t('crossbow')];
    expect(pickHotbarToolVictim(fresh, 0, ok)).toBe(2); // the second pickaxe, the one with fewer uses left
    const one = [t('netherite_pickaxe'), t('netherite_axe'), t('netherite_shovel'), t('bow'), t('netherite_sword'), t('crossbow'), t('trident'), t('shield'), t('mace')];
    expect(pickHotbarToolVictim(one, 0, ok)).toBe(2); // the shovel: the last tool not a weapon
    const fight = [t('netherite_sword'), t('bow'), t('crossbow'), t('trident'), t('shield'), t('mace'), t('netherite_sword', 5), t('bow', 5), t('mace', 5)];
    expect(pickHotbarToolVictim(fight, 0, ok)).toBe(8); // the second mace
    expect(pickHotbarToolVictim([t('netherite_pickaxe', 2021)], 0, ok)).toBe(-1); // never the selected slot
  });
});

describe('Track B21: a round takes for the sections ahead', () => {
  const F0 = FLOOR_Y + 1;
  const job = async (homeLoose?: ReadonlyMap<string, number>) => {
    // a floor of stone and oak planks in several sections; the bot carries 16 stone
    const places: { pos: Cell; name: string }[] = [];
    for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) places.push({ pos: { x: x + 2, y: F0, z: z + 2 }, name: z % 4 === 3 ? 'oak_planks' : 'stone' });
    const s: BuildSpec = { kind: 'file', label: 'floor', places };
    const bot = new FakeBot(new FlatWorld(), new FakeInventory({ stone: 16, oak_planks: 64 }), { x: 0.5, y: F0, z: 0.5 });
    const deps: JobDeps = {
      world: bot.world,
      position: () => bot.feet,
      plan: (sp: BuildSpec, o: PlanOptions) => Promise.resolve(planBuild(bot.world, sp, o)),
      runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
      options: { scaffold: true, maxColumn: 6, safeEdge: 3 },
      have: (it) => bot.inv.count(it),
      canFetch: () => true,
      ...(homeLoose ? { homeLoose: () => homeLoose } : {}),
    };
    const j = new BuildJob(s, { x: 0, y: F0, z: 0 }, deps, { max: 64 });
    expect(await j.run()).toEqual({ state: 'restock', items: ['stone'] });
    return j;
  };
  it('the running section fits: the round goes on with the kinds home holds for the sections after it, up to the room', async () => {
    const lone = await job();
    expect(lone.sections.length).toBeGreaterThan(2);
    const own = lone.roundNeed(20, () => 64).materials.stone!;
    expect(own).toBeLessThan(64); // the running section's stone only
    const ahead = await job(new Map([['stone', 5000], ['oak_planks', 5000]]));
    const all = ahead.sections.reduce((a, x) => a + (x.items.get('stone') ?? 0), 0);
    const m = ahead.roundNeed(20, () => 64).materials;
    expect(m.stone).toBeGreaterThan(own);
    expect(m.stone).toBeLessThanOrEqual(all);
    // the room caps it: two slots hold the running section's stone and one stack more at most
    expect(ahead.roundNeed(2, () => 64).materials.stone!).toBeLessThanOrEqual(2 * 64);
    // a kind home does not hold loose is not taken ahead (it may be a craft)
    const none = await job(new Map([['oak_planks', 5000]]));
    expect(none.roundNeed(20, () => 64).materials.stone).toBe(own);
  });
});

describe('Track B21: a far site keeps its food', () => {
  const home = { x: 0, y: 64, z: 0 };
  const homeFood = new Map([
    ['cooked_beef', 30],
    ['bread', 20],
  ]);
  it('under foodStock and farther than the chore reaches: the round takes food from home, the best first', () => {
    expect(farFoodTakes({ points: 0, stock: 40, site: { x: 250, y: 64, z: 0 }, home, homeFood })).toEqual({ cooked_beef: 10 });
    expect(farFoodTakes({ points: 30, stock: 40, site: { x: 250, y: 64, z: 0 }, home, homeFood })).toEqual({ cooked_beef: 7 });
  });
  it('near home, with enough carried, foodStock 0 or no home: nothing', () => {
    expect(farFoodTakes({ points: 0, stock: 40, site: { x: 40, y: 64, z: 0 }, home, homeFood })).toEqual({});
    expect(farFoodTakes({ points: 40, stock: 40, site: { x: 250, y: 64, z: 0 }, home, homeFood })).toEqual({});
    expect(farFoodTakes({ points: 0, stock: 0, site: { x: 250, y: 64, z: 0 }, home, homeFood })).toEqual({});
    expect(farFoodTakes({ points: 0, stock: 40, site: { x: 250, y: 64, z: 0 }, home: undefined, homeFood })).toEqual({});
  });
});

describe('Track B21: stands taken as reached from outside', () => {
  it('lowSeeds: a tower on the face of the area gives its foot, not its top', () => {
    const w = new FlatWorld();
    for (let y = F; y < F + 10; y++) w.set({ x: 0, y, z: 5 }, 'stone');
    const area = { min: { x: 0, y: F - 4, z: 0 }, max: { x: 10, y: F + 14, z: 10 } };
    const top = key({ x: 0, y: F + 10, z: 5 });
    expect(reachableStands(w, area, undefined).has(top)).toBe(true);
    const low = reachableStands(w, area, undefined, { lowSeeds: true });
    expect(low.has(top)).toBe(false);
    expect(low.has(key({ x: 1, y: F, z: 5 }))).toBe(true); // the ground beside it
  });
});
