// decision 0144, docs/build.md "Room near home": a build never stops for room while home has room, and a
// stopped build's boxes stay the build's. On the Realm a rebuild of a house with a kit that left 3 or 4 free slots and no
// spare empty box stopped at 2 126 of 9 571 (`my inventory is full (my shulker boxes still hold 45 stone)`) with the home
// chests 12 blocks away and room in them; the idle chore then boxed 27 stacks of smooth quartz into one of the house's
// own red boxes, parked in a chest, and every build trip said a list of reasons for its walk.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { kindsOf, kitItem, tripWalkWhy } from '../../../src/chat/commands-build.ts';
import { billOf, deadWeight, HOME_TAKE_FREE, nextFetchStep, takeFree, UNBOX_FREE, type Bill, type FetchNow } from '../../../src/skills/build/bill.ts';
import type { Plan, Step } from '../../../src/skills/build/plan.ts';
import { BuildProgress, loadProgress } from '../../../src/skills/build/progress.ts';
import { BuildRunner, LOAD_MARGIN, UNBOX_MIN, type RunnerSupply } from '../../../src/skills/build/runner.ts';
import type { Cell } from '../../../src/skills/build/types.ts';
import { RecipeIndex, type CraftingDataPacket } from '../../../src/skills/craft/recipes.ts';
import { planUnload, type PlanChest, type UnloadSlot } from '../../../src/skills/home/unloader.ts';
import { THROWAWAY_BLOCKS } from '../../../src/skills/survival/keeper.ts';
import { buildKindsOf, buildNeedOf, setBuildKinds, setBuildNeed } from '../../../src/tasks/process/build.ts';
import type { ItemStack } from '../../../src/world/types.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeBot, FakeInventory, FlatWorld } from './build-fakes.ts';

const F = -60;
const fx = JSON.parse(readFileSync(new URL('../fixtures/crafting-data-build-1.26.60.json', import.meta.url), 'utf8')) as CraftingDataPacket & { items: Record<string, string> };
const recipes = new RecipeIndex((id) => fx.items[String(id)]);
recipes.handle(fx);
const st = (name: string, count = 64): ItemStack => ({ name, count, networkId: 0, metadata: 0 });
const KIT = [st('netherite_pickaxe', 1), st('netherite_axe', 1), st('netherite_shovel', 1), st('netherite_sword', 1), st('elytra', 1), st('cooked_beef', 32), st('firework_rocket'), st('cobblestone', 26)];
const fill = (n: number): ItemStack[] => Array.from({ length: n }, (_, i) => st(`netherite_sword_${i}`, 1));
const kit = (n: string): boolean => kitItem(n) || n.startsWith('netherite_sword_');

describe('a round leaves the room the build needs right after it (Track B15)', () => {
  it('UNBOX_FREE is the runner\'s load margin and the stack it takes out', () => {
    expect(UNBOX_FREE).toBe(LOAD_MARGIN + 1);
  });

  // the stretch: 45 stone in the boxes, and 4 kinds the home chests hold loose
  const need = { stone: 45, oak_planks: 20, glass: 10, dirt: 10, sand: 10 };
  const bill = (): Bill => billOf({ need: new Map(Object.entries(need)), loose: new Map(), boxed: new Map([['stone', 45]]), home: new Map(Object.entries({ oak_planks: 20, glass: 10, dirt: 10, sand: 10 })), recipes });
  // 8 kit slots and 21 more: 7 free
  const slots = (): ItemStack[] => [...KIT, ...fill(21)];
  const now = (o: Partial<FetchNow> = {}): FetchNow => ({ slots: slots(), recipes, boxed: new Map([['stone', 45]]), boxRoom: 0, never: THROWAWAY_BLOCKS, kit, homeLoose: new Map(Object.entries({ oak_planks: 20, glass: 10, dirt: 10, sand: 10 })), round: true, ...o });

  it('the stone is in a box and no box takes anything: the takes leave UNBOX_FREE, not HOME_TAKE_FREE', () => {
    expect(36 - slots().length).toBe(7);
    expect(takeFree(bill(), now(), HOME_TAKE_FREE)).toBe(UNBOX_FREE);
    const s = nextFetchStep(bill(), now());
    // 7 free: 2 kinds, 5 left for the stone's box (before: 6 kinds into 6 slots and 1 left: nothing came out of the box)
    expect(s.kind).toBe('home');
    expect(s.kind === 'home' && Object.keys(s.want)).toHaveLength(2);
    expect(s.kind === 'home' && s.keep).toBe(UNBOX_FREE);
  });

  it('with room in the boxes for the stone\'s stack the runner makes room itself: the takes keep HOME_TAKE_FREE as before', () => {
    expect(takeFree(bill(), now({ boxRoom: 10 }), HOME_TAKE_FREE)).toBe(HOME_TAKE_FREE);
    const s = nextFetchStep(bill(), now({ boxRoom: 10 }));
    expect(s.kind === 'home' && Object.keys(s.want)).toHaveLength(4);
    expect(s.kind === 'home' && s.keep).toBeUndefined();
    // nothing boxed: as before
    const plain = billOf({ need: new Map(Object.entries({ oak_planks: 20, glass: 10 })), loose: new Map(), boxed: new Map(), home: new Map(Object.entries({ oak_planks: 20, glass: 10 })), recipes });
    expect(takeFree(plain, now(), HOME_TAKE_FREE)).toBe(HOME_TAKE_FREE);
    // a fetch that is no round: as before
    expect(takeFree(bill(), now({ round: false }), HOME_TAKE_FREE)).toBe(HOME_TAKE_FREE);
  });

  it('a `!bring` (a kind not loose at home) leaves UNBOX_FREE too', () => {
    const s = nextFetchStep(bill(), now({ homeLoose: undefined }));
    // 7 free, 5 kept: 2 slots of planks at most (20 planks: one)
    expect(s).toEqual({ kind: 'run', command: 'bring oak_planks 20 home' });
    const tight = nextFetchStep(bill(), now({ homeLoose: undefined, slots: [...KIT, ...fill(23)] }));
    // 5 free, all kept: nothing fits, the round is done with what it has (the stone in its box)
    expect(tight.kind).not.toBe('run');
  });
});

describe('a round for room parks the build\'s own items the next stretch does not place (Track B15)', () => {
  const build = (n: string): boolean => ['stone', 'oak_planks', 'glass', 'smooth_quartz', 'jungle_planks', 'moss_block'].includes(n);
  // the kit, 3 stacks of quartz, 2 of jungle planks and 1 of moss loose (later stretches), 21 filler: 0 free
  const slots = (): ItemStack[] => [...KIT, ...fill(22), st('smooth_quartz'), st('smooth_quartz'), st('smooth_quartz'), st('jungle_planks'), st('jungle_planks'), st('moss_block', 20)];
  const bill = (): Bill => billOf({ need: new Map([['stone', 45]]), loose: new Map(), boxed: new Map([['stone', 45]]), home: new Map(), recipes });
  const now = (o: Partial<FetchNow> = {}): FetchNow => ({ slots: slots(), recipes, boxed: new Map([['stone', 45]]), boxRoom: 0, never: THROWAWAY_BLOCKS, kit, buildItem: build, park: true, round: true, homeLoose: new Map(), ...o });

  it('0 free slots, no box room: the round parks the quartz, the jungle planks and the moss and is done', () => {
    expect(36 - slots().length).toBe(0);
    // a round asked for room: its first step parks the build's own items it does not place, with nothing to bring
    expect(nextFetchStep(bill(), now({ room: true }))).toEqual({ kind: 'park', items: ['smooth_quartz', 'jungle_planks', 'moss_block'] });
    // a round that is not for room: the free-slot park of what the bill does not use (as before)
    expect(nextFetchStep(bill(), now())).toEqual({ kind: 'park', items: ['smooth_quartz', 'jungle_planks', 'moss_block'] });
    // once parked, done (the runner takes the stone out with the 6 slots freed)
    expect(nextFetchStep(bill(), now({ room: true, parked: true, slots: [...KIT, ...fill(22)] }))).toEqual({ kind: 'done' });
  });

  it('deadWeight: the build\'s own items are dead weight when no box takes them and the round is short of room', () => {
    const takes = billOf({ need: new Map([['oak_planks', 128], ['glass', 64]]), loose: new Map(), boxed: new Map(), home: new Map([['oak_planks', 128], ['glass', 64]]), recipes });
    expect(deadWeight(takes, now()).items).toEqual(['smooth_quartz', 'jungle_planks', 'moss_block']);
    // a box with room for them: B13's rule (a box takes them), never parked
    expect(deadWeight(takes, now({ boxRoom: 30 })).items).toEqual([]);
    // room enough in the inventory for the takes: not parked
    const loose = [...KIT, ...fill(2), st('smooth_quartz'), st('moss_block', 20)];
    expect(deadWeight(takes, now({ slots: loose })).items).toEqual([]);
    // what the build carries loose only (a banner by its colour) is never parked
    expect(deadWeight(takes, now({ carryOnly: new Set(['moss_block']) })).items).toEqual(['smooth_quartz', 'jungle_planks']);
  });

  it('a full fake round with no spare box: parked, taken, the bill\'s stacks loose and UNBOX_FREE left', () => {
    // the stretch: 45 stone boxed, 64 planks and 30 glass at home; 8 free slots; quartz and moss of later stretches loose
    const inv: ItemStack[] = [...KIT, ...fill(14), st('smooth_quartz'), st('smooth_quartz'), st('smooth_quartz'), st('smooth_quartz'), st('jungle_planks'), st('moss_block', 20)];
    const home = new Map([['oak_planks', 64], ['glass', 30]]);
    const need = new Map([['stone', 45], ['oak_planks', 64], ['glass', 30]]);
    let parked = false;
    const steps: string[] = [];
    for (let i = 0; i < 10; i++) {
      const loose = new Map<string, number>();
      for (const s of inv) if (!kit(s.name)) loose.set(s.name, (loose.get(s.name) ?? 0) + s.count);
      const b = billOf({ need, loose, boxed: new Map([['stone', 45]]), home, recipes });
      const s = nextFetchStep(b, { slots: inv, recipes, boxed: new Map([['stone', 45]]), boxRoom: 0, never: THROWAWAY_BLOCKS, kit, buildItem: build, park: true, round: true, homeLoose: home, ...(parked ? { parked: true } : {}) });
      steps.push(s.kind);
      if (s.kind === 'done' || s.kind === 'stuck') break;
      if (s.kind === 'park') {
        parked = true;
        for (const k of s.items) for (let j = inv.length - 1; j >= 0; j--) if (inv[j]!.name === k) inv.splice(j, 1);
      } else if (s.kind === 'home') {
        for (const [k, n] of Object.entries(s.want)) {
          inv.push(st(k, n));
          home.set(k, (home.get(k) ?? 0) - n);
        }
      } else throw new Error(`unexpected ${JSON.stringify(s)}`);
    }
    // (8 free: the takes fit with UNBOX_FREE kept, then the free-slot park of the later stretches' blocks)
    expect(steps).toEqual(['home', 'park', 'done']);
    expect(36 - inv.length).toBeGreaterThanOrEqual(UNBOX_FREE);
    expect(inv.some((s) => s.name === 'oak_planks') && inv.some((s) => s.name === 'glass')).toBe(true);
  });
});

/** A supply whose boxes hold `boxed` and take nothing in (full), over the fake bot, with a slot count. */
class FullSupply implements RunnerSupply {
  readonly boxed = new Map<string, number>();
  readonly calls: string[] = [];
  slots = 36;
  private readonly bot: FakeBot;
  constructor(bot: FakeBot, init: Record<string, number>) {
    this.bot = bot;
    for (const [k, v] of Object.entries(init)) this.boxed.set(k, v);
  }
  freeSlots(): number {
    let used = 0;
    for (const [, n] of this.bot.inv.items) if (n > 0) used += Math.ceil(n / 64);
    return this.slots - used;
  }
  room(): number {
    return Math.max(0, this.freeSlots() - 4) * 64;
  }
  carried(n: string | readonly string[]): number {
    return (typeof n === 'string' ? [n] : [...n]).reduce((a, k) => a + (this.boxed.get(k) ?? 0), 0);
  }
  contents(): Map<string, number> {
    return new Map([...this.boxed].filter(([, n]) => n > 0));
  }
  ensure(n: string | readonly string[], target: number) {
    const ns = typeof n === 'string' ? [n] : [...n];
    const loose = ns.reduce((a, k) => a + this.bot.inv.count(k), 0);
    return Promise.resolve({ ok: loose >= target, loose, fromBoxes: 0 });
  }
  stow() {
    return Promise.resolve({ stowed: 0 });
  }
  takeMany(want: Record<string, number>) {
    const taken: Record<string, number> = {};
    for (const [k, n] of Object.entries(want)) {
      const t = Math.min(n, this.boxed.get(k) ?? 0, Math.max(0, this.freeSlots() - 2) * 64);
      if (t <= 0) continue;
      this.boxed.set(k, (this.boxed.get(k) ?? 0) - t);
      this.bot.inv.add(k, t);
      taken[k] = t;
    }
    this.calls.push(`take ${Object.entries(taken).map(([k, v]) => `${v} ${k}`).join(', ')}`);
    return Promise.resolve({ taken, boxes: 1 });
  }
  stowMany() {
    this.calls.push('stowMany nothing');
    return Promise.resolve({ stowed: {}, boxes: 0, reason: 'no carried box with room' });
  }
}

function row(kinds: readonly string[]): Plan {
  const cells = kinds.map((item, i) => ({ pos: { x: 2 + 2 * i, y: F, z: 2 }, item }));
  const steps: Step[] = cells.map((c) => ({ op: 'place', pos: c.pos, name: c.item, item: c.item }));
  const materials: Record<string, number> = {};
  for (const c of cells) materials[c.item] = (materials[c.item] ?? 0) + 1;
  return { spec: { kind: 'file', label: 'row', places: cells.map((c) => ({ pos: c.pos, name: c.item })) }, steps, work: steps.length, already: 0, occupied: 0, skipped: [], scaffolds: 0, scaffoldPeak: 0, materials, ms: 0 };
}

describe('the runner asks a round for room instead of stopping (Track B15)', () => {
  const setup = (slots: number, fetch: boolean) => {
    const w = new FlatWorld();
    const bot = new FakeBot(w, new FakeInventory({ dirt: 16, smooth_quartz: 64 * 3 }), { x: 0.5, y: F, z: 0.5 });
    const sup = new FullSupply(bot, { stone: 45 });
    sup.slots = slots;
    const r = new BuildRunner(row(['stone', 'stone', 'stone']), { ...bot.deps(), supply: sup, ...(fetch ? { fetchMore: () => true } : {}) });
    return { r, sup, bot };
  };

  it('the stone in a full box and 0 free slots: `restock` for room, once a step; then the stop as before', async () => {
    // 4 slots: dirt and 3 of quartz, 0 free
    const { r, sup } = setup(4, true);
    expect(sup.freeSlots()).toBe(0);
    expect(await r.run()).toEqual({ state: 'restock', items: ['stone'], room: true });
    // the round made no room: the same step stops (no loop of rounds)
    const end = await r.run();
    expect(end.state).toBe('restock'); // (the plain restock, once a step as before)
    expect(await r.run()).toEqual({ state: 'stopped', reason: 'my inventory is full (my shulker boxes still hold 45 stone)' });
  });

  it('room made by the round (the quartz parked): the stone comes out of the box and is placed', async () => {
    const { r, sup, bot } = setup(6, true);
    expect(sup.freeSlots()).toBe(2); // dirt, 3 quartz, 2 free: under UNBOX_MIN
    expect(await r.run()).toEqual({ state: 'restock', items: ['stone'], room: true });
    bot.inv.add('smooth_quartz', -64 * 3); // the round parked them at home
    r.reload();
    expect(await r.run()).toEqual({ state: 'done' });
    expect(r.stats.placed).toBe(3);
    expect(sup.calls).toContain('take 3 stone');
  });

  it('3 or 4 free slots (under LOAD_MARGIN + 1): one stack comes out all the same, no round', async () => {
    for (const slots of [7, 8]) {
      const { r, sup } = setup(slots, true);
      expect(sup.freeSlots()).toBe(slots - 4);
      expect(sup.freeSlots()).toBeGreaterThanOrEqual(UNBOX_MIN);
      expect(await r.run()).toEqual({ state: 'done' });
      expect(sup.calls[0]).toBe('take 3 stone');
    }
  });

  it('a runner that cannot fetch stops as before', async () => {
    const { r } = setup(4, false);
    expect(await r.run()).toEqual({ state: 'stopped', reason: 'my inventory is full (my shulker boxes still hold 45 stone)' });
  });
});

describe('a build\'s own boxes stay the build\'s (Track B15)', () => {
  const box = (slot: number, name: string, used = 0): UnloadSlot => ({ slot, name, count: 1, boxUsed: used });
  const chest = (key: string, contents: Record<string, number>, empty: number, free = 10): PlanChest => ({ key, pos: { x: Number(key), y: 0, z: 0 }, kind: 'chest', free, contents, room: {}, boxes: { empty, full: 0 }, fullStacks: {} });

  it('a carried box of a kind the build places is no spare: no fill or box step fills it, none is kept for the stash step', () => {
    // 27 full stacks of smooth quartz carried: a fill step, with a carried spare
    const quartz: UnloadSlot[] = Array.from({ length: 27 }, (_, i) => ({ slot: i + 1, name: 'smooth_quartz', count: 64 }));
    const slots = [box(0, 'red_shulker_box'), ...quartz];
    const chests = [chest('1', { smooth_quartz: 64 }, 0, 1)];
    const before = planUnload(slots, chests, { keepBox: false });
    expect(before.steps.filter((s) => s.kind === 'fill')).toHaveLength(1);
    const after = planUnload(slots, chests, { keepBox: false, buildBoxes: new Set(['red_shulker_box']) });
    expect(after.steps.filter((s) => s.kind === 'fill' || s.kind === 'box')).toEqual([]);
    expect(after.kept.find((k) => k.why === 'stash_box')).toBeUndefined();
  });

  it('a chest\'s empty boxes of the build\'s kind are no spares for a tidy step', () => {
    // a chest of 27 full stacks of smooth quartz and 1 empty red box, its only box
    const c = chest('1', { smooth_quartz: 27 * 64, red_shulker_box: 1 }, 1, 0);
    const tidy = planUnload([], [{ ...c, fullStacks: { smooth_quartz: 27 } }, chest('2', {}, 0, 27)], { tidy: true });
    const own = planUnload([], [{ ...c, fullStacks: { smooth_quartz: 27 } }, chest('2', {}, 0, 27)], { tidy: true, buildBoxes: new Set(['red_shulker_box']) });
    // (a chest holding the spares is never tidied itself: the spare comes from a chest of its own in the measure)
    const c2 = chest('3', { white_shulker_box: 0, red_shulker_box: 1 }, 1, 26);
    const q = chest('4', { smooth_quartz: 27 * 64 }, 0, 0);
    const t2 = planUnload([], [{ ...q, fullStacks: { smooth_quartz: 27 } }, c2], { tidy: true });
    const o2 = planUnload([], [{ ...q, fullStacks: { smooth_quartz: 27 } }, c2], { tidy: true, buildBoxes: new Set(['red_shulker_box']) });
    expect(t2.steps.filter((s) => s.kind === 'box')).toHaveLength(1);
    expect(o2.steps.filter((s) => s.kind === 'box')).toEqual([]);
    expect(tidy.steps.length).toBeGreaterThanOrEqual(own.steps.length);
  });

  it('kindsOf: the boxes and the items (a banner by its colour as the item)', () => {
    expect(kindsOf({ red_shulker_box: 6, stone: 40, 'banner/15': 3, glass: 0 })).toEqual({ boxes: ['red_shulker_box'], items: ['stone', 'banner'], loose: ['banner'] });
  });

  it('the build\'s kinds are kept in the progress file and read back after a restart; a done build has none', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bedrockbot-b15-'));
    try {
      const file = join(dir, 'p.json');
      const p = new BuildProgress(file, { args: ['house'], feet: { x: 0, y: 0, z: 0 }, label: 'house', kind: 'file', box: { min: { x: 0, y: 0, z: 0 }, max: { x: 3, y: 0, z: 0 } }, total: 4, fetch: true });
      p.setKinds({ boxes: ['red_shulker_box'], items: ['stone'] });
      p.setState('stopped');
      expect(loadProgress(file)?.kinds).toEqual({ boxes: ['red_shulker_box'], items: ['stone'] });
      expect(p.resumable()).toBe(true);
      for (let x = 0; x < 4; x++) p.mark({ x, y: 0, z: 0 });
      p.setState('done');
      expect(p.resumable()).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('buildKindsOf: none without a build registered', () => {
    const task = {};
    expect(buildKindsOf(task)).toEqual({ boxes: [], items: [] });
    setBuildKinds(task, () => ({ boxes: ['red_shulker_box'], items: ['stone'] }));
    expect(buildKindsOf(task).boxes).toEqual(['red_shulker_box']);
  });
});

describe('a build trip says why it walked (Track B15)', () => {
  it('the refusal Track F23 recorded, else that none was', () => {
    expect(tripWalkWhy('no elytra (I need one in the inventory or on my back)')).toBe('not flying: no elytra (I need one in the inventory or on my back)');
    expect(tripWalkWhy(undefined)).toBe('no flight refusal recorded: the flight was not asked for this trip');
  });

  it('the trip line reads FlyControl.walkWhy since the trip began (no list of possible reasons)', () => {
    const src = readFileSync(new URL('../../../src/chat/commands-build.ts', import.meta.url), 'utf8');
    // (Track B22: through tripHow, which names a move by the server first)
    expect(src).toContain('tripHow(flew, moved, secs, flyControlOf(d.task)?.walkWhy?.(t0))');
    expect(src).toContain('walked (${tripWalkWhy(walkWhy)})');
    expect(src).not.toContain('no elytra or rockets at hand, a trip the elytra does not cover, a closed sky');
    const fly = readFileSync(new URL('../../../src/chat/commands-fly.ts', import.meta.url), 'utf8');
    expect(fly).toMatch(/if \(why\) lastWalk = \{ why, at: Date\.now\(\) \}/);
  });
});

describe('a round gets what the runner ran out of first (Track B15)', () => {
  // 10 kinds loose at home, the stone none: it is smelted from cobblestone, which `!get` mines
  const kinds = ['oak_planks', 'glass', 'dirt', 'sand', 'bricks', 'andesite', 'diorite', 'granite', 'gravel', 'clay'];
  const need = new Map<string, number>([['stone', 30], ...kinds.map((k) => [k, 20] as [string, number])]);
  const home = new Map(kinds.map((k) => [k, 20] as [string, number]));
  const bill = (loose: Map<string, number> = new Map()): Bill => billOf({ need, loose, boxed: new Map(), home, recipes, furnaceNear: true });
  const now = (o: Partial<FetchNow> = {}): FetchNow => ({ slots: [...KIT, ...fill(18)], recipes, boxed: new Map(), boxRoom: 50, never: THROWAWAY_BLOCKS, kit, homeLoose: home, round: true, asked: ['stone'], ...o });

  it('the get and the smelt of the asked kind come before the takes', () => {
    const b = bill();
    expect(b.get.some((g) => g.item === 'cobblestone')).toBe(true);
    const first = nextFetchStep(b, now());
    expect(first.kind === 'run' && first.command.startsWith('get ')).toBe(true);
    // with the cobblestone carried: its fuel (planks from logs: the get), then the smelt
    const b2 = bill(new Map([['cobblestone', 30]]));
    const s2 = nextFetchStep(b2, now({ slots: [...KIT, ...fill(18), st('cobblestone', 30)] }));
    expect(s2.kind === 'run' && /^get oak_log \d+$/.test(s2.command)).toBe(true);
    const b3 = bill(new Map([['cobblestone', 30], ['coal', 16]]));
    const s3 = nextFetchStep(b3, now({ slots: [...KIT, ...fill(18), st('cobblestone', 30), st('coal', 16)] }));
    expect(s3).toEqual({ kind: 'run', command: 'smelt cobblestone 30' });
    // nothing asked (a section's start that is no round, or the kind in hand): the takes first, as before
    expect(nextFetchStep(b, now({ asked: [] })).kind).toBe('home');
  });

  it('a kind loose at home that was asked is first in the take, the others of its class ride along', () => {
    const s = nextFetchStep(bill(), now({ asked: ['clay'] }));
    expect(s.kind).toBe('home');
    const want = s.kind === 'home' ? Object.keys(s.want) : [];
    expect(want[0]).toBe('clay');
    expect(want.length).toBeGreaterThan(1);
  });
});

describe('a round that went on short: the cells of the kind it did not bring wait (Track B15)', () => {
  it('shortOf: the stone cell waits and the build goes on; the waits are skipped at the end for the job to try again', async () => {
    const w = new FlatWorld();
    const bot = new FakeBot(w, new FakeInventory({ dirt: 16, glass: 2 }), { x: 0.5, y: F, z: 0.5 });
    const r = new BuildRunner(row(['glass', 'stone', 'glass']), { ...bot.deps(), fetchMore: () => true });
    r.shortOf(['stone']);
    expect(await r.run()).toEqual({ state: 'done' });
    expect(r.stats.placed).toBe(2);
    expect(r.stats.skipped.map((s) => s.reason)).toEqual([expect.stringContaining('out of stone (a later round brings it)')]);
  });
});

describe('a resume reads a cell it cannot see as unknown, never as air (Track B15)', () => {
  it('the cells of a chunk not received stay done', async () => {
    const { BuildJob } = await import('../../../src/skills/build/job.ts');
    const w = new FlatWorld();
    const places = [0, 1, 2, 3].map((x) => ({ pos: { x: 2 + x, y: F + 1, z: 0 }, name: 'stone' }));
    for (const p of places) w.set(p.pos, 'stone');
    const p = new BuildProgress(undefined, { args: [], feet: { x: 0, y: F, z: 0 }, label: 'row', kind: 'file', box: { min: { x: 2, y: F + 1, z: 0 }, max: { x: 5, y: F + 1, z: 0 } }, total: 4, fetch: false });
    for (const b of places) p.mark(b.pos);
    // x 4 and 5: not received (blockAt undefined)
    const reader = { blockAt: (c: Cell) => (c.x >= 4 ? undefined : w.blockAt(c)) };
    const s = BuildJob.survey({ kind: 'file', label: 'row', places }, reader, p);
    expect(s.survey).toMatchObject({ done: 4, air: 0, unknown: 2 });
    expect(p.data.count).toBe(4);
  });
});

describe('a container a build placed is no home container while the build exists (Track B15)', () => {
  it('the scan and the records leave out the build box; without a build they are home containers again', async () => {
    const { fakeHome } = await import('./home-fakes.ts');
    let box: { min: Cell; max: Cell } | undefined = { min: { x: 4, y: 0, z: 4 }, max: { x: 8, y: 3, z: 8 } };
    const h = fakeHome({
      containers: { '3,0,0': { kind: 'chest' }, '5,1,5': { kind: 'white_shulker_box' }, '7,1,6': { kind: 'white_shulker_box' } },
      inv: [],
      build: () => ({ boxes: ['white_shulker_box'], items: ['stone'], ...(box ? { box } : {}) }),
    });
    const r = await h.logistics.scan(() => false, { force: true });
    expect(r.found).toBe(1);
    expect(h.logistics.records().map((x) => `${x.x},${x.y},${x.z}`)).toEqual(['3,0,0']);
    box = undefined;
    const r2 = await h.logistics.scan(() => false, { force: true });
    expect(r2.found).toBe(3);
    expect(h.logistics.records()).toHaveLength(3);
  });
});

describe('a full inventory near home parks before it says stuck (Track B15)', () => {
  it("a craft with no room and no box room: the park of what the bill does not use, the build's own items too", () => {
    // oak slabs to craft from carried planks (a table needed), 35 slots full: the kit, the planks, 25 stacks of dark
    // oak planks (the table's planks: the bill uses them) and a stack of the build's smooth quartz it does not use now
    const slots = [...KIT, st('oak_planks', 8), ...Array.from({ length: 25 }, () => st('dark_oak_planks')), st('smooth_quartz')];
    expect(36 - slots.length).toBe(1);
    const b = billOf({ need: new Map([['oak_slab', 6]]), loose: new Map([['oak_planks', 8]]), boxed: new Map(), home: new Map(), recipes });
    const s = nextFetchStep(b, { slots, recipes, boxed: new Map(), boxRoom: 0, never: THROWAWAY_BLOCKS, kit, round: true, park: true, buildItem: (n) => ['dark_oak_planks', 'oak_slab', 'smooth_quartz'].includes(n) });
    expect(s.kind === 'stuck' ? s.why : s.kind).toBe('park');
    expect(s.kind === 'park' && s.items).toEqual(['smooth_quartz']);
    // with no park (away from home): stuck as before, and it says why
    const away = nextFetchStep(b, { slots, recipes, boxed: new Map(), boxRoom: 0, never: THROWAWAY_BLOCKS, kit, round: true, buildItem: (n) => ['dark_oak_planks', 'oak_slab', 'smooth_quartz'].includes(n) });
    expect(away.kind === 'run' ? away.command : away.kind).toBe('stuck');
  });
});

describe('the asked kind gets a slot before what the crafts make (Track B15)', () => {
  it('2 free slots, a slab to craft (its slot kept), the stone asked and loose at home: a take of the stone', () => {
    const slots = [...KIT, st('oak_planks', 8), ...fill(25)];
    expect(36 - slots.length).toBe(2);
    const home = new Map([['stone', 300]]);
    const b = billOf({ need: new Map([['oak_slab', 1], ['stone', 64]]), loose: new Map(), boxed: new Map(), home, recipes });
    const s = nextFetchStep(b, { slots, recipes, boxed: new Map(), boxRoom: 0, never: THROWAWAY_BLOCKS, kit, homeLoose: home, round: true, asked: ['stone'] });
    expect(s).toEqual({ kind: 'home', want: { stone: 64 } });
  });
});

describe('a running build’s need, for the crafter’s planks (Track B15)', () => {
  it('buildNeedOf: what the registered build still places, 0 without one or for another kind', () => {
    const task = {};
    expect(buildNeedOf(task, 'spruce_planks')).toBe(0);
    let need: Map<string, number> | undefined = new Map([['spruce_planks', 8]]);
    setBuildNeed(task, () => need);
    expect(buildNeedOf(task, 'spruce_planks')).toBe(8);
    expect(buildNeedOf(task, 'oak_planks')).toBe(0);
    need = undefined; // the job ended
    expect(buildNeedOf(task, 'spruce_planks')).toBe(0);
  });
});
