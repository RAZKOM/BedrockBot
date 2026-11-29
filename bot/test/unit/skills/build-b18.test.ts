// Track B18 (ADR 0147, docs/build.md "A round never undoes itself (Track B18)"): a fetch round's steps never undo each
// other (no stow of what the round took out of the boxes, a stow planned again is planned away once), a craft's room is
// the slots its chain takes at its fullest (the inputs it uses up free theirs), a running section that places no
// scaffold asks no scaffold blocks, and the stuck line says why a craft waits.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { billOf, craftWhy, freeSlotsOf, nextFetchStep, stowUndoes, type Bill, type FetchNow, type FetchStep } from '../../../src/skills/build/bill.ts';
import { planChain } from '../../../src/skills/craft/chain.ts';
import { RecipeIndex, type CraftingDataPacket } from '../../../src/skills/craft/recipes.ts';
import { THROWAWAY_BLOCKS } from '../../../src/skills/survival/keeper.ts';
import { BuildJob, type JobDeps } from '../../../src/skills/build/job.ts';
import { planBuild, type PlanOptions } from '../../../src/skills/build/plan.ts';
import { BuildRunner } from '../../../src/skills/build/runner.ts';
import type { BuildSpec } from '../../../src/skills/build/types.ts';
import type { ItemStack } from '../../../src/world/types.ts';
import { FakeBot, FakeInventory, FlatWorld } from './build-fakes.ts';

// the building recipes and the server's campfire recipe (BDS 1.26.60.6 crafting_data of fixtures/1.26.60/login-idle)
const fx = JSON.parse(readFileSync(new URL('../fixtures/crafting-data-build-1.26.60.json', import.meta.url), 'utf8')) as CraftingDataPacket & { items: Record<string, string> };
const CAMPFIRE = {
  recipe_id: 'minecraft:campfire',
  width: 3,
  height: 3,
  input: [
    { type: 'invalid', metadata: 32767, count: 0 },
    { type: 'valid', descriptor_type: 'name', name: 'minecraft:stick', metadata: 32767, count: 1 },
    { type: 'invalid', metadata: 32767, count: 0 },
    { type: 'valid', descriptor_type: 'name', name: 'minecraft:stick', metadata: 32767, count: 1 },
    { type: 'valid', descriptor_type: 'item_tag', tag: 'minecraft:coals', metadata: 32767, count: 1 },
    { type: 'valid', descriptor_type: 'name', name: 'minecraft:stick', metadata: 32767, count: 1 },
    { type: 'valid', descriptor_type: 'item_tag', tag: 'minecraft:logs', metadata: 32767, count: 1 },
    { type: 'valid', descriptor_type: 'item_tag', tag: 'minecraft:logs', metadata: 32767, count: 1 },
    { type: 'valid', descriptor_type: 'item_tag', tag: 'minecraft:logs', metadata: 32767, count: 1 },
  ],
  output: [{ network_id: 601, count: 1, metadata: 0, block_runtime_id: 0, extra: { has_nbt: 0, can_place_on: [], can_destroy: [] } }],
  uuid: 'f84dca7e-45cc-d798-3763-71d5a8c3f9bb',
  block: 'crafting_table',
  priority: -1,
  assume_symmetry: true,
  network_id: 4039,
};
const items: Record<string, string> = { ...fx.items, '601': 'campfire' };
const recipes = new RecipeIndex((id) => items[String(id)]);
recipes.handle({ ...fx, shaped_recipes: [...(fx.shaped_recipes ?? []), CAMPFIRE] } as unknown as CraftingDataPacket);

const st = (name: string, count: number): ItemStack => ({ name, count, networkId: 0, metadata: 0 });
const stackOf = (n: string): number => (/(shulker_box|_sword|_pickaxe|_axe|_shovel|elytra|_helmet|_chestplate|_leggings|_boots)$/.test(n) ? 1 : n === 'ender_pearl' ? 16 : 64);
/** A kit like the Realm's: food, tools, an elytra, rockets, a fireworks box (kept), empty boxes; `free` slots left free. */
function kit(extra: ItemStack[], free: number): { slots: (ItemStack | null)[]; kept: Set<number> } {
  const k: ItemStack[] = [st('netherite_pickaxe', 1), st('netherite_axe', 1), st('netherite_shovel', 1), st('netherite_sword', 1), st('elytra', 1), st('firework_rocket', 64), st('red_shulker_box', 1), st('cooked_beef', 40), st('carrot', 30), st('golden_carrot', 20), st('bread', 12), st('dirt', 13)];
  for (let i = 0; i < 6; i++) k.push(st('white_shulker_box', 1)); // the carried boxes (their room is boxRoom)
  const slots: (ItemStack | null)[] = [...k, ...extra];
  let j = 0;
  while (slots.length < 36 - free) slots.push(st(`junk_${j++}`, 64));
  while (slots.length < 36) slots.push(null);
  return { slots, kept: new Set([6]) };
}

/** The fetch's own moves on a model inventory (no world): unbox, stow, park and crafts by the chain. */
class Model {
  boxed = new Map<string, number>();
  log: string[] = [];
  unboxed = new Set<string>();
  slots: (ItemStack | null)[];
  readonly kept: Set<number>;
  constructor(slots: (ItemStack | null)[], kept: Set<number>) {
    this.slots = slots;
    this.kept = kept;
  }
  count(n: string): number {
    return this.slots.reduce((a, s, i) => a + (s?.name === n && !this.kept.has(i) ? s.count : 0), 0);
  }
  add(n: string, c: number): void {
    for (const s of this.slots) {
      if (c <= 0) return;
      if (s?.name === n && s.count < stackOf(n)) {
        const t = Math.min(c, stackOf(n) - s.count);
        s.count += t;
        c -= t;
      }
    }
    while (c > 0) {
      const i = this.slots.findIndex((s) => !s);
      if (i < 0) throw new Error(`no slot for ${c} ${n}: ${this.log.join(' | ')}`);
      const t = Math.min(c, stackOf(n));
      this.slots[i] = st(n, t);
      c -= t;
    }
  }
  take(n: string, c: number): void {
    for (let i = this.slots.length - 1; i >= 0 && c > 0; i--) {
      const s = this.slots[i];
      if (s?.name !== n || this.kept.has(i)) continue;
      const t = Math.min(c, s.count);
      s.count -= t;
      c -= t;
      if (s.count <= 0) this.slots[i] = null;
    }
    if (c > 0) throw new Error(`short ${c} ${n}`);
  }
  apply(s: FetchStep): void {
    this.log.push(s.kind === 'run' ? s.command : `${s.kind} ${JSON.stringify(s.kind === 'unbox' ? s.want : s.kind === 'stow' ? s.keep : s.kind === 'park' ? s.items : s.kind === 'home' ? s.want : '')}`);
    if (s.kind === 'unbox') {
      for (const [k, n] of Object.entries(s.want)) {
        this.boxed.set(k, (this.boxed.get(k) ?? 0) - n);
        this.add(k, n);
        this.unboxed.add(k);
      }
    } else if (s.kind === 'stow') {
      for (const [k, keep] of Object.entries(s.keep)) {
        const n = this.count(k) - keep;
        if (n <= 0) continue;
        this.take(k, n);
        this.boxed.set(k, (this.boxed.get(k) ?? 0) + n);
      }
    } else if (s.kind === 'park') {
      for (const k of s.items) this.take(k, this.count(k));
    } else if (s.kind === 'run') {
      const m = /^craft (\S+) (\d+)$/.exec(s.command);
      if (!m) throw new Error(`unexpected step ${s.command}`);
      const p = planChain(recipes, [{ item: m[1]!, n: this.count(m[1]!) + Number(m[2]) }], this.slots.map((x, i) => (this.kept.has(i) ? null : x)), { keep: (n) => /shulker_box|_pickaxe|_axe|_sword|_shovel|elytra|firework|beef|carrot|bread/.test(n) });
      expect(p.missing).toEqual([]);
      // the crafter's order: each step's inputs off, its output on (a slot is free only when it is)
      for (const step of p.steps) {
        for (const [k, n] of p.uses?.get(step.item) ?? []) this.take(k, n);
        this.add(step.item, step.n);
      }
    }
  }
}

const billFor = (m: Model, need: Record<string, number>): Bill => {
  const loose = new Map<string, number>();
  m.slots.forEach((s, i) => {
    if (s && !m.kept.has(i)) loose.set(s.name, (loose.get(s.name) ?? 0) + s.count);
  });
  return billOf({ need: new Map(Object.entries(need)), loose, boxed: new Map([...m.boxed].filter(([, n]) => n > 0)), recipes, furnaceNear: false, chain: { keep: (n) => /shulker_box|_pickaxe|_axe|_sword|_shovel|elytra|firework|beef|carrot|bread/.test(n) } });
};
const nowOf = (m: Model, extra: Partial<FetchNow> = {}): FetchNow => ({
  slots: m.slots,
  kept: m.kept,
  recipes,
  chain: { keep: (n) => /shulker_box|_pickaxe|_axe|_sword|_shovel|elytra|firework|beef|carrot|bread/.test(n) },
  boxed: new Map([...m.boxed].filter(([, n]) => n > 0)),
  boxRoom: 150,
  never: THROWAWAY_BLOCKS,
  neverKeep: 16,
  stack: stackOf,
  round: true,
  asked: ['campfire'],
  park: true,
  kit: (n) => /_pickaxe|_axe|_sword|_shovel|elytra|firework|beef|carrot|bread/.test(n),
  ...(m.unboxed.size ? { unboxed: m.unboxed } : {}),
  ...extra,
});

/** The fetch loop on the model: steps until done or stuck (at most 20), the last one returned. */
function run(m: Model, need: Record<string, number>): FetchStep {
  for (let i = 0; i < 20; i++) {
    const s = nextFetchStep(billFor(m, need), nowOf(m, i > 0 ? { parked: m.log.some((l) => l.startsWith('park')) } : {}));
    if (s.kind === 'done' || s.kind === 'stuck') return s;
    // the rule the fetch loop checks before a stow runs
    expect(stowUndoes(s, m.unboxed), `step ${i}: ${JSON.stringify(s)}`).toEqual([]);
    m.apply(s);
  }
  throw new Error(`no end: ${m.log.join(' | ')}`);
}

describe('Track B18: a round for 2 campfires with the Realm kit and 3 free slots', () => {
  it('parks, takes the logs and planks out, crafts both; never stows what it took out (before: take, get, stow, take, stop)', () => {
    const { slots, kept } = kit([st('coal', 2), st('iron_trapdoor', 2), st('end_rod', 2), st('gunpowder', 2)], 3);
    const m = new Model(slots, kept);
    m.boxed.set('spruce_log', 64).set('spruce_planks', 64);
    expect(freeSlotsOf(m.slots)).toBe(3);
    const end = run(m, { campfire: 2 });
    expect(m.count('campfire')).toBe(2);
    expect(end.kind).toBe('done');
    expect(m.log[0]).toMatch(/^park /);
    expect(m.log.some((l) => l.startsWith('stow'))).toBe(false);
    expect(m.log.filter((l) => l.startsWith('craft campfire'))).toEqual(['craft campfire 2']);
    expect(m.log).not.toContain('get cobblestone 20');
  });

  it('with no park (the home chests full) the 3 free slots still craft them: the chain frees what it uses up', () => {
    const { slots, kept } = kit([st('coal', 2), st('spruce_log', 6), st('spruce_planks', 8)], 3);
    const m = new Model(slots, kept);
    // the inputs out already (an earlier step of the round): the craft runs, no stow of them
    m.unboxed.add('spruce_log').add('spruce_planks');
    const s = nextFetchStep(billFor(m, { campfire: 2 }), nowOf(m, { park: false }));
    expect(s).toEqual({ kind: 'run', command: 'craft campfire 2' });
    m.apply(s);
    expect(m.count('campfire')).toBe(2);
  });

  it('at 1 free slot the craft waits and the stuck line says why; nothing it crafts with is stowed', () => {
    const { slots, kept } = kit([st('coal', 2), st('spruce_log', 6), st('spruce_planks', 8)], 1);
    const m = new Model(slots, kept);
    m.unboxed.add('spruce_log').add('spruce_planks');
    const now = nowOf(m, { park: false });
    expect(craftWhy(now, 'campfire', 2)).toBe('it needs 2 free slots and I have 1');
    // before: `stow into my boxes: coal, spruce_log` and the take of both right after it, then the stop
    const s = nextFetchStep(billFor(m, { campfire: 2 }), now);
    expect(s.kind).toBe('stuck');
    expect(s.kind === 'stuck' && s.why).toContain('cannot craft 2 campfire yet: 2 campfire needs 2 free slots and I have 1');
    // with more coal than the craft uses, the rest may go into a box (what it crafts with stays)
    const more = new Model(kit([st('coal', 40), st('spruce_log', 6), st('spruce_planks', 8)], 1).slots, kept);
    more.unboxed.add('spruce_log');
    expect(nextFetchStep(billFor(more, { campfire: 2 }), nowOf(more, { park: false }))).toEqual({ kind: 'stow', keep: { coal: 2 } });
  });

  it('stowUndoes: the kinds a stow would put back, none for another step or none taken out', () => {
    expect(stowUndoes({ kind: 'stow', keep: { coal: 0, oak_log: 0 } }, new Set(['oak_log']))).toEqual(['oak_log']);
    expect(stowUndoes({ kind: 'stow', keep: { coal: 0 } }, new Set(['oak_log']))).toEqual([]);
    expect(stowUndoes({ kind: 'unbox', want: { oak_log: 6 } }, new Set(['oak_log']))).toEqual([]);
    expect(stowUndoes({ kind: 'stow', keep: { oak_log: 0 } }, undefined)).toEqual([]);
  });
});

describe('Track B18: the craft chain says what each step uses up', () => {
  it('2 campfires from logs, planks and coal: the table and the sticks from the planks, the campfire from sticks, coal and logs', () => {
    const p = planChain(recipes, [{ item: 'campfire', n: 2 }], [st('coal', 2), st('spruce_log', 6), st('spruce_planks', 8)]);
    expect(p.missing).toEqual([]);
    expect(p.steps.map((s) => `${s.n} ${s.item}`)).toEqual(['1 crafting_table', '8 stick', '2 campfire']);
    expect(Object.fromEntries(p.uses!.get('campfire')!)).toEqual({ stick: 6, coal: 2, spruce_log: 6 });
    expect(Object.fromEntries(p.uses!.get('stick')!)).toEqual({ spruce_planks: 4 });
    expect(Object.fromEntries(p.uses!.get('crafting_table')!)).toEqual({ spruce_planks: 4 });
  });
});

describe('Track B18: a running section that places no scaffold asks no scaffold blocks', () => {
  const spec: BuildSpec = { kind: 'file', label: 'f', places: [{ pos: { x: 4, y: -60, z: 4 }, name: 'campfire' }, { pos: { x: 5, y: -60, z: 4 }, name: 'campfire' }] };
  const job = (): BuildJob => {
    const w = new FlatWorld();
    const bot = new FakeBot(w, new FakeInventory({}), { x: 0.5, y: -60, z: 0.5 });
    const deps: JobDeps = { world: w, position: () => bot.feet, plan: (sp: BuildSpec, o: PlanOptions) => Promise.resolve(planBuild(w, sp, o)), runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }), options: { scaffold: true, maxColumn: 6 }, have: () => 0, canFetch: () => true };
    return new BuildJob(spec, { x: 0, y: -60, z: 0 }, deps, { max: 4096 });
  };
  const running = (j: BuildJob, scaffolds: number) => {
    (j as unknown as { runner: unknown }).runner = { remainingNeed: () => ({ items: new Map([['campfire', 2]]), scaffolds, seq: [{ item: 'campfire', n: 2 }] }) };
    return j;
  };

  it('peak 0: none (before: 16, and the round ran `!get cobblestone 20`); peak 3: 16 at least; no section running: 24', () => {
    expect(running(job(), 0).roundNeed(10, () => 64)).toEqual({ materials: { campfire: 2 }, scaffoldPeak: 0 });
    expect(running(job(), 3).roundNeed(10, () => 64).scaffoldPeak).toBe(16);
    expect(running(job(), 30).roundNeed(10, () => 64).scaffoldPeak).toBe(30);
    expect(job().roundNeed(10, () => 64).scaffoldPeak).toBe(24);
  });

  it('the bill of the round: with 16 scaffold blocks asked and 6 throwaway blocks carried, 10 short and the reserve 10 short: `get cobblestone 20`', () => {
    // the Realm's step 3 (the reserve as billFor gives it: throwawayMin 16 less the throwaway blocks carried)
    const b = billOf({ need: new Map([['campfire', 2], ['cobblestone', 10]]), loose: new Map([['coal', 2]]), boxed: new Map([['spruce_log', 64], ['spruce_planks', 64]]), recipes, furnaceNear: false, reserve: { kinds: THROWAWAY_BLOCKS, short: 10 } });
    expect(b.get).toEqual([{ item: 'cobblestone', n: 20, command: 'cobblestone', count: 20 }]);
    // with no scaffold asked the bill gets nothing: the campfires are made of what is boxed
    const c = billOf({ need: new Map([['campfire', 2]]), loose: new Map([['coal', 2]]), boxed: new Map([['spruce_log', 64], ['spruce_planks', 64]]), recipes, furnaceNear: false, reserve: { kinds: THROWAWAY_BLOCKS, short: 10 } });
    expect(c.get).toEqual([]);
    expect(c.cannot).toEqual([]);
  });
});
