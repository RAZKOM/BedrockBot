// decision 0138, docs/build.md "Rounds for a furnished part": a round for a furnished stretch brings the stretch
// (one slot a kind and one for the round), its takes from the home chests name every kind that fits and its stows carry
// all of them, the kit's dead weight is parked first, a `!get` waits while the stock lets the build go on, and a bot back
// from a trip, or taken away from the build, gets back into it: planned again at once, from the cell it stands in.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { kitItem } from '../../../src/chat/commands-build.ts';
import { billOf, deadWeight, nextFetchStep, type Bill, type FetchNow, type FetchStep } from '../../../src/skills/build/bill.ts';
import { AGAIN_CELLS, AWAY_MAX, BuildJob, type JobDeps } from '../../../src/skills/build/job.ts';
import { planBuild, type Plan, type PlanOptions, type Step } from '../../../src/skills/build/plan.ts';
import { BuildProgress } from '../../../src/skills/build/progress.ts';
import { BuildRunner, CUT_WALKS_BACK, type RunnerHooks } from '../../../src/skills/build/runner.ts';
import { RecipeIndex, type CraftingDataPacket } from '../../../src/skills/craft/recipes.ts';
import { THROWAWAY_BLOCKS } from '../../../src/skills/survival/keeper.ts';
import type { BuildSpec, Cell } from '../../../src/skills/build/types.ts';
import type { ItemStack } from '../../../src/world/types.ts';
import { FakeBot, FakeInventory, FlatWorld } from './build-fakes.ts';

const F = -60;
const fx = JSON.parse(readFileSync(new URL('../fixtures/crafting-data-build-1.26.60.json', import.meta.url), 'utf8')) as CraftingDataPacket & { items: Record<string, string> };
const recipes = new RecipeIndex((id) => fx.items[String(id)]);
recipes.handle(fx);
const st = (name: string, count = 64): ItemStack => ({ name, count, networkId: 0, metadata: 0 });
// a kit as a far build's: 4 tools, a bow and arrows, an elytra, food, rockets, a throwaway stack
const KIT = [st('netherite_pickaxe', 1), st('netherite_axe', 1), st('netherite_shovel', 1), st('netherite_sword', 1), st('bow', 1), st('arrow'), st('elytra', 1), st('cooked_beef', 32), st('firework_rocket'), st('cobblestone', 26)];
const whites = (n: number): ItemStack[] => Array.from({ length: n }, () => st('white_shulker_box', 1));
/** Decoration kinds of a furnished room, a few of each. */
const SMALL = ['flower_pot', 'lantern', 'candle', 'ladder', 'rail', 'lever', 'torch', 'loom', 'bell', 'anvil', 'barrel', 'cauldron'];

/** A fake round: the inventory in slots, the carried boxes, the home chests; the bill made again after every step. */
function round(o: { need: Record<string, number>; slots: ItemStack[]; home: Record<string, number>; boxed?: Record<string, number>; boxRoom?: number; emptyBoxes?: number; now?: Partial<FetchNow>; max?: number }) {
  const slots = [...o.slots];
  const home = new Map(Object.entries(o.home));
  const boxed = new Map(Object.entries(o.boxed ?? {}));
  let boxRoom = o.boxRoom ?? 100;
  let emptyBoxes = o.emptyBoxes ?? 0;
  const steps: FetchStep[] = [];
  let parked = false;
  const count = (k: string) => slots.reduce((a, s) => a + (s.name === k ? s.count : 0), 0);
  const give = (k: string, n: number): void => {
    for (const s of slots) {
      if (n <= 0) break;
      if (s.name !== k || s.count >= 64) continue;
      const m = Math.min(n, 64 - s.count);
      s.count += m;
      n -= m;
    }
    for (; n > 0; n -= 64) slots.push(st(k, Math.min(64, n)));
    if (slots.length > 36) throw new Error(`the inventory overflows with ${k}`);
  };
  const drop = (k: string, n = count(k)): void => {
    for (let i = slots.length - 1; i >= 0 && n > 0; i--) {
      const s = slots[i]!;
      if (s.name !== k) continue;
      const m = Math.min(n, s.count);
      s.count -= m;
      n -= m;
      if (s.count === 0) slots.splice(i, 1);
    }
  };
  const bill = (): Bill => {
    const loose = new Map<string, number>();
    for (const s of slots) if (!kitItem(s.name) && !s.name.endsWith('shulker_box') && !THROWAWAY_BLOCKS.includes(s.name)) loose.set(s.name, (loose.get(s.name) ?? 0) + s.count);
    return billOf({ need: new Map(Object.entries(o.need)), loose, boxed, home, recipes });
  };
  let last: Bill = bill();
  for (let i = 0; i < (o.max ?? 60); i++) {
    last = bill();
    const now: FetchNow = { slots, recipes, boxed, boxRoom, emptyBoxes, never: THROWAWAY_BLOCKS, kit: kitItem, homeLoose: home, round: true, ...(parked ? { parked: true } : {}), ...o.now };
    const s = nextFetchStep(last, now);
    steps.push(s);
    if (s.kind === 'done' || s.kind === 'stuck') break;
    if (s.kind === 'home') {
      for (const [k, n] of Object.entries(s.want)) {
        const m = Math.min(n, home.get(k) ?? 0);
        home.set(k, (home.get(k) ?? 0) - m);
        give(k, m);
      }
    } else if (s.kind === 'stow') {
      for (const k of Object.keys(s.keep)) {
        boxRoom -= slots.filter((x) => x.name === k).length;
        boxed.set(k, (boxed.get(k) ?? 0) + count(k));
        drop(k);
      }
    } else if (s.kind === 'unbox') {
      for (const [k, n] of Object.entries(s.want)) {
        boxed.set(k, (boxed.get(k) ?? 0) - n);
        give(k, n);
      }
    } else if (s.kind === 'park') {
      parked = true;
      for (const k of s.items) {
        home.set(k, (home.get(k) ?? 0) + count(k));
        drop(k);
      }
      for (let n = s.boxes ?? 0; n > 0; n--) {
        drop('white_shulker_box', 1);
        emptyBoxes--;
        boxRoom -= 27;
      }
    } else {
      const w = s.command.split(' ');
      if (w[0] === 'craft' && w[1] === 'oak_planks') {
        drop('oak_log', Math.ceil(Number(w[2]) / 4));
        give('oak_planks', Math.ceil(Number(w[2]) / 4) * 4);
      } else if (w[0] === 'get') give(w[1]!, Number(w[2]));
      else if (w[0] === 'bring') {
        const m = Math.min(Math.max(0, Number(w[2]) - count(w[1]!)), home.get(w[1]!) ?? 0);
        home.set(w[1]!, (home.get(w[1]!) ?? 0) - m);
        give(w[1]!, m);
      } else throw new Error(`the fake round does not run ${s.command}`);
    }
  }
  return { steps, kinds: steps.map((s) => s.kind), slots, home, boxed, count, bill: () => last };
}
const small = (n: number, each = 3): Record<string, number> => Object.fromEntries(SMALL.slice(0, n).map((k) => [k, each]));

describe('a take from the home chests names every kind that fits (Track B13)', () => {
  it('a dozen kinds of a few blocks: one take with room for them, no `!bring` a kind', () => {
    // 10 kit slots and 11 boxes: 15 free
    const r = round({ need: small(12), home: small(12), slots: [...KIT, ...whites(11)] });
    expect(r.kinds).toEqual(['home', 'done']);
    expect(r.steps[0]).toEqual({ kind: 'home', want: small(12) });
  });

  it('4 free slots: takes of 4 kinds (Track B15: a take a stow follows fills every slot), each stow carries every kind brought since the last, the last take stays loose', () => {
    const fill = Array.from({ length: 11 }, (_, i) => st(`netherite_sword_${i}`, 1)); // (does not stack: the kit's)
    const r = round({ need: small(12), home: small(12), slots: [...KIT, ...whites(11), ...fill], now: { kit: (n) => kitItem(n) || n.startsWith('netherite_sword_') } });
    expect(36 - (KIT.length + 11 + 11)).toBe(4);
    // before: bring a kind, stow that kind, 12 times over (24 steps)
    // (3 kinds a take before, 4 pairs)
    expect(r.kinds).toEqual(['home', 'stow', 'home', 'stow', 'home', 'done']);
    const takes = r.steps.filter((s) => s.kind === 'home');
    const stows = r.steps.filter((s) => s.kind === 'stow');
    for (const t of takes) expect(Object.keys(t.want)).toHaveLength(4);
    r.steps.forEach((s, i) => {
      if (s.kind !== 'stow') return;
      const before = r.steps[i - 1]!;
      expect(before.kind).toBe('home');
      expect(Object.keys(s.keep).sort()).toEqual(Object.keys((before as Extract<FetchStep, { kind: 'home' }>).want).sort());
    });
    expect(stows).toHaveLength(2);
    // what the last take brought is loose for the build to place
    expect(Object.keys(takes.at(-1)!.want).map((k) => r.count(k))).toEqual([3, 3, 3, 3]);
    expect(Object.keys(takes[0]!.want).map((k) => r.count(k))).toEqual([0, 0, 0, 0]);
  });

  it('a kind inside a shulker box in a chest is a `!bring` of its own; without the chests\' loose counts every kind is, as before', () => {
    const need = small(3);
    const slots = [...KIT, ...whites(11)];
    const b = billOf({ need: new Map(Object.entries(need)), loose: new Map(), boxed: new Map(), home: new Map(Object.entries(need)), recipes });
    const now: FetchNow = { slots, recipes, boxed: new Map(), boxRoom: 50, never: THROWAWAY_BLOCKS };
    expect(nextFetchStep(b, now)).toEqual({ kind: 'run', command: `bring ${b.bring[0]!.item} 3 home` });
    // loose at home: all but the first of the bill
    const loose = new Map(Object.entries(need));
    loose.delete(b.bring[0]!.item);
    const s = nextFetchStep(b, { ...now, homeLoose: loose });
    expect(s.kind === 'home' && Object.keys(s.want).sort()).toEqual([...loose.keys()].sort());
    const none = nextFetchStep({ ...b, bring: [b.bring[0]!] }, { ...now, homeLoose: loose });
    expect(none).toEqual({ kind: 'run', command: `bring ${b.bring[0]!.item} 3 home` });
  });

  it('a stack that tops up a carried one needs no slot', () => {
    const fill = Array.from({ length: 14 }, (_, i) => st(`netherite_sword_${i}`, 1));
    const slots = [...KIT, ...whites(11), ...fill, st('lantern', 10)];
    expect(36 - slots.length).toBe(0);
    const b = billOf({ need: new Map([['lantern', 30], ['rail', 4]]), loose: new Map([['lantern', 10]]), boxed: new Map(), home: new Map([['lantern', 20], ['rail', 4]]), recipes });
    const s = nextFetchStep(b, { slots, recipes, boxed: new Map(), boxRoom: 0, never: THROWAWAY_BLOCKS, homeLoose: new Map([['lantern', 20], ['rail', 4]]) });
    expect(s).toEqual({ kind: 'home', want: { lantern: 20 } });
  });
});

describe('the kit\'s dead weight is parked before a round\'s first take (Track B13)', () => {
  const own = (n: string) => n === 'red_shulker_box';
  const build = (n: string) => SMALL.includes(n) || n === 'string' || n === 'red_shulker_box';
  // the kit, 5 boxes that hold something and 6 empty ones, the 6 red boxes the build places, 23 logs, string a mob
  // dropped (the build places string), rotten flesh (food: the kit's)
  const slots = (): ItemStack[] => [...KIT, ...whites(11), ...Array.from({ length: 6 }, () => st('red_shulker_box', 1)), st('oak_log', 23), st('string', 5), st('rotten_flesh', 5)];
  const now = (o: Partial<FetchNow> = {}): FetchNow => ({ slots: slots(), recipes, boxed: new Map(), boxRoom: 6 * 27 + 20, emptyBoxes: 6, never: THROWAWAY_BLOCKS, kit: kitItem, ownBox: own, buildItem: build, park: true, round: true, homeLoose: new Map(Object.entries(small(12))), ...o });
  const bill = (): Bill => billOf({ need: new Map(Object.entries(small(12))), loose: new Map(), boxed: new Map(), home: new Map(Object.entries(small(12))), recipes });

  it('what neither the bill nor the build uses, the build\'s own empty boxes and the spare empty boxes', () => {
    expect(36 - slots().length).toBe(6);
    // 12 stacks to stow and 27 more: the 20 slots in the boxes in use and one empty box hold them
    expect(deadWeight(bill(), now())).toEqual({ items: ['red_shulker_box', 'oak_log'], boxes: 5 });
    expect(nextFetchStep(bill(), now())).toEqual({ kind: 'park', items: ['red_shulker_box', 'oak_log'], boxes: 5 });
    // a block of the build is never dead weight (a box takes it; parked, a later round brought it back), nor the kit
    expect(deadWeight(bill(), now()).items).not.toContain('string');
    expect(deadWeight(bill(), now()).items).not.toContain('rotten_flesh');
    // nor is a box spare that the rest of the build needs as room (the job's count): 100 stacks still to come
    expect(deadWeight(bill(), now({ roomAhead: 100 })).boxes).toBe(6 - Math.ceil((100 + 27 - 20) / 27));
    expect(deadWeight(bill(), now({ roomAhead: 400 })).boxes).toBe(0);
    // a round with more to stow keeps more boxes
    const big = billOf({ need: new Map(SMALL.map((k) => [k, 64 * 6])), loose: new Map(), boxed: new Map(), home: new Map(SMALL.map((k) => [k, 64 * 6])), recipes });
    expect(deadWeight(big, now()).boxes).toBe(6 - Math.ceil((72 + 27 - 20) / 27));
  });

  it('once a round: after it the takes; what is picked up later is no park step of its own', () => {
    const r = round({ need: small(12), home: small(12), slots: slots(), boxRoom: 6 * 27 + 20, emptyBoxes: 6, now: { park: true, ownBox: own, buildItem: build } });
    // 6 free slots, 18 once the 6 red boxes, the 5 spare boxes and the logs are parked: one take for the dozen kinds
    expect(r.kinds).toEqual(['park', 'home', 'done']);
    expect(r.slots.filter((s) => s.name === 'white_shulker_box')).toHaveLength(6);
    expect(r.count('string')).toBe(5);
    // parked already, gunpowder picked up since, 5 free slots: no park (before: `park at home: gunpowder`)
    const later = [...slots(), st('gunpowder', 3)];
    const s = nextFetchStep(bill(), now({ slots: later, parked: true }));
    expect(s.kind).toBe('home');
  });

  it('a round never parks a kind and brings it back; a fetch that is no round parks as before', () => {
    // the bill crafts planks from logs: the logs carried are its own
    const need = { ...small(4), oak_planks: 40 };
    const r = round({ need, home: { ...small(4), oak_log: 4 }, slots: slots(), boxRoom: 6 * 27 + 20, emptyBoxes: 6, now: { park: true, ownBox: own, buildItem: (n) => build(n) || n === 'oak_planks' } });
    const parked = new Set(r.steps.flatMap((s) => (s.kind === 'park' ? s.items : [])));
    const brought = new Set(r.steps.flatMap((s) => (s.kind === 'home' ? Object.keys(s.want) : s.kind === 'run' && s.command.startsWith('bring ') ? [s.command.split(' ')[1]!] : [])));
    expect([...parked].filter((k) => brought.has(k))).toEqual([]);
    expect(parked.has('oak_log')).toBe(false);
    expect(r.kinds.at(-1)).toBe('done');
    // no round (a small build's fetch): only when short of room, and then what the bill does not use
    const plain = now({ round: false });
    expect(nextFetchStep(bill(), plain).kind).toBe('park');
    const roomy = slots().filter((s) => s.name !== 'red_shulker_box');
    expect(nextFetchStep(bill(), { ...plain, slots: roomy }).kind).toBe('home');
  });
});

describe('logs only as needed, and no tree cut while the stock lets the build go on (Track B13)', () => {
  it('the round\'s bill brings the logs of the planks this round places', () => {
    // the section places 800 planks; the round names 40 of them
    const b = billOf({ need: new Map([['oak_planks', 40]]), loose: new Map(), boxed: new Map(), home: new Map([['oak_log', 200]]), recipes });
    expect(b.bring).toEqual([{ item: 'oak_log', n: 10 }]);
    expect(b.get).toEqual([]);
  });

  it('short of logs: the round takes what the chests hold, crafts, and is done; the next round, with no stock left, gets them', () => {
    const r = round({ need: { oak_planks: 100 }, home: { oak_log: 20 }, slots: [...KIT, ...whites(11)], now: { asked: ['oak_planks'] } });
    const said = r.steps.map((s) => (s.kind === 'run' ? s.command : s.kind === 'home' ? `home ${Object.entries(s.want).map(([k, n]) => `${n} ${k}`).join(', ')}` : s.kind));
    // before: `bring oak_log 20 home`, `get oak_log 5` (trees cut with planks for 80 blocks in reach), then the crafts
    expect(said).toEqual(['home 20 oak_log', 'craft oak_planks 80', 'done']);
    expect(r.bill().get).toEqual([{ item: 'oak_log', n: 5, command: 'oak_log', count: 5 }]);
    // nothing of it anywhere: the get runs
    const empty = round({ need: { oak_planks: 20 }, home: {}, slots: [...KIT, ...whites(11)], now: { asked: ['oak_planks'] }, max: 1 });
    expect(empty.steps[0]).toEqual({ kind: 'run', command: 'get oak_log 5' });
  });

  it('a fetch that is no round gets first, as before', () => {
    const b = billOf({ need: new Map([['oak_planks', 100]]), loose: new Map([['oak_log', 20]]), boxed: new Map(), home: new Map(), recipes });
    expect(nextFetchStep(b, { slots: [...KIT, st('oak_log', 20)], recipes })).toEqual({ kind: 'run', command: 'get oak_log 5' });
  });
});

describe('a round for a furnished stretch: a slot a kind, one more for the round (Track B13)', () => {
  const spec = (kinds: readonly string[], each: number): BuildSpec => ({ kind: 'file', label: 'room', places: kinds.flatMap((name, k) => Array.from({ length: each }, (_, i) => ({ pos: { x: 4 + i, y: F, z: 4 + k }, name }))) });
  const job = (s: BuildSpec, have: (it: string) => number): BuildJob => {
    const w = new FlatWorld();
    const bot = new FakeBot(w, new FakeInventory({}), { x: 0.5, y: F, z: 0.5 });
    const deps: JobDeps = { world: w, position: () => bot.feet, plan: (sp: BuildSpec, o: PlanOptions) => Promise.resolve(planBuild(w, sp, o)), runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }), options: { scaffold: true, maxColumn: 6 }, have, canFetch: () => true };
    return new BuildJob(s, { x: 0, y: F, z: 0 }, deps, { max: 4096 });
  };

  it('12 kinds of 3 blocks in 13 slots: all of them (6 before: a slot more a kind)', () => {
    const j = job(spec(SMALL, 3), () => 0);
    expect(Object.keys(j.roundNeed(13, () => 64).materials).sort()).toEqual([...SMALL].sort());
    expect(Object.keys(j.roundNeed(7, () => 64).materials)).toHaveLength(6);
    // no room at all: one stack of the next kind still
    expect(Object.keys(j.roundNeed(0, () => 64).materials)).toHaveLength(1);
  });

  it('stacksAhead: the stacks the cells still to place add to what is had (the room the boxes keep); nextItem: the kind of the next cell', () => {
    expect(job(spec(SMALL, 3), () => 0).stacksAhead(() => 64)).toBe(12);
    // a kind had tops up its stack; 70 of a kind are two stacks
    expect(job(spec(SMALL, 3), (it) => (it === 'lantern' ? 20 : 0)).stacksAhead(() => 64)).toBe(11);
    expect(job(spec(['lantern'], 70), () => 0).stacksAhead(() => 64)).toBe(2);
    expect(job(spec(['lantern'], 70), () => 64).stacksAhead(() => 64)).toBe(1);
    // (no section runs yet: no next cell)
    expect(job(spec(SMALL, 3), () => 0).nextItem()).toBeUndefined();
  });

  it('what is had of a kind tops up its stack: no slot for it', () => {
    // 20 lanterns had, 30 to place: the 10 more go on the stack there; a kind not had costs its slot
    const j = job(spec(['lantern'], 30), (it) => (it === 'lantern' ? 20 : 0));
    expect(j.roundNeed(0, () => 64).materials).toEqual({ lantern: 30 });
    const two = job(spec(['lantern', 'rail'], 30), (it) => (it === 'lantern' ? 20 : 0));
    expect(two.roundNeed(2, () => 64).materials).toEqual({ lantern: 30, rail: 30 });
  });
});

// ---- back into the build

function placePlan(cells: { pos: Cell; item: string; stand?: Cell }[], label = 'cells'): Plan {
  const steps: Step[] = cells.map((c) => ({ op: 'place', pos: c.pos, name: c.item, item: c.item, ...(c.stand ? { stand: c.stand } : {}) }));
  const materials: Record<string, number> = {};
  for (const c of cells) materials[c.item] = (materials[c.item] ?? 0) + 1;
  return { spec: { kind: 'file', label, places: cells.map((c) => ({ pos: c.pos, name: c.item })) }, steps, work: steps.length, already: 0, occupied: 0, skipped: [], scaffolds: 0, scaffoldPeak: 0, materials, ms: 0 };
}

describe('back into the build after a trip (Track B13)', () => {
  /** A platform 2 high (x 4..24, z -12..12): no walk climbs it from the ground. */
  const platformCells = (): Cell[] => {
    const out: Cell[] = [];
    for (let x = 4; x <= 24; x++) for (let z = -12; z <= 12; z++) for (let y = F; y < F + 2; y++) out.push({ x, y, z });
    return out;
  };
  const platform = (w: FlatWorld): void => {
    for (const c of platformCells()) w.set(c, 'stone_bricks');
  };
  const whole = { min: { x: 4, y: F, z: -12 }, max: { x: 24, y: F + 4, z: 12 } };
  const posts = (n: number): { pos: Cell; item: string; stand: Cell }[] => Array.from({ length: n }, (_, i) => ({ pos: { x: 10 + i, y: F + 2, z: 0 }, item: 'stone', stand: { x: 10 + i, y: F + 2, z: 1 } }));
  /** goto: no way up onto the platform from the ground while no scaffold block stands on the ground as a step. */
  const fromTheGround = (bot: () => FakeBot): Set<string> => {
    const s = new Set<string>();
    const step = () => [...bot().world.cells].some(([k, b]) => Number(k.split(',')[1]) === F && (b.name === 'dirt' || b.name === 'cobblestone'));
    s.has = (k: string) => Number(k.split(',')[1]) - Math.floor(bot().feet.y) >= 2 && !step();
    return s;
  };

  it('cutNow: on the ground beside the raised floor the stands ahead are proved out of reach; on the floor they are not', () => {
    const w = new FlatWorld();
    platform(w);
    const bot = new FakeBot(w, new FakeInventory({ stone: 8, dirt: 16 }), { x: 0.5, y: F, z: 0.5 });
    const r = new BuildRunner(placePlan(posts(6)), { ...bot.deps(), buildBox: () => whole });
    expect(r.cutNow()).toBe(true);
    expect(bot.gotos).toBe(0);
    bot.feet = { x: 12.5, y: F + 2, z: 3.5 };
    expect(r.cutNow()).toBe(false);
    // the next cell within reach of the feet: nothing to walk
    bot.feet = { x: 10.5, y: F + 2, z: 1.5 };
    expect(r.cutNow()).toBe(false);
  });

  it('back from a trip the first walk that finds no way asks for a plan; while building the second does', async () => {
    const run = async (trip: boolean): Promise<{ gotos: number; asked: number }> => {
      const w = new FlatWorld();
      platform(w);
      // (no build box given: the proof says nothing here, the goto finds no way)
      const bot: FakeBot = new FakeBot(w, new FakeInventory({ stone: 8, dirt: 16 }), { x: 0.5, y: F, z: 0.5 }, { unreachable: fromTheGround(() => bot) });
      let asked = 0;
      const r = new BuildRunner(placePlan(posts(6)), { ...bot.deps(), planAgain: () => (asked++, true) });
      if (trip) r.afterTrip();
      expect(await r.run()).toEqual({ state: 'again' });
      return { gotos: bot.gotos, asked };
    };
    const back = await run(true);
    const building = await run(false);
    expect(CUT_WALKS_BACK).toBe(1);
    expect(back.asked).toBe(1);
    expect(building.asked).toBe(1);
    expect(back.gotos).toBeLessThan(building.gotos);
    expect(back.gotos).toBeLessThanOrEqual(2); // (a failed walk once more after the shut-in check)
  });

  it('the job: a round begun on the ground (the bot had left the floor for a box): back there, planned again at once, no walk tried', async () => {
    const w = new FlatWorld();
    platform(w);
    const places = posts(6).map((c) => ({ pos: c.pos, name: 'stone' }));
    for (const pos of platformCells()) places.push({ pos, name: 'stone_bricks' });
    const s: BuildSpec = { kind: 'file', label: 'posts', places };
    const bot: FakeBot = new FakeBot(w, new FakeInventory({ dirt: 32, cobblestone: 32 }), { x: 12.5, y: F + 2, z: 3.5 }, { unreachable: fromTheGround(() => bot) });
    const starts: number[] = [];
    const lines: string[] = [];
    const deps: JobDeps = {
      world: w,
      position: () => bot.feet,
      plan: (sp: BuildSpec, o: PlanOptions) => {
        starts.push(o.start.y);
        // the plan holds from the floor; the bot then goes down to the ground beside the build before it asks its round
        if (starts.length === 1) bot.feet = { x: 0.5, y: F, z: 0.5 };
        return Promise.resolve(planBuild(w, sp, o));
      },
      runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
      options: { scaffold: true, maxColumn: 6 },
      have: (it) => bot.inv.count(it),
      canFetch: () => true,
      log: { info: (m: string) => void lines.push(m), warn: () => {}, error: () => {}, debug: () => {} },
    };
    const job = new BuildJob(s, { x: 12, y: F + 2, z: 3 }, deps, { max: 4096 });
    expect(await job.run()).toEqual({ state: 'restock', items: ['stone'] });
    bot.inv.add('stone', 16);
    job.roundDone();
    const before = bot.gotos;
    expect(await job.run()).toEqual({ state: 'done' });
    expect(lines.filter((l) => /^build: back from the round at 0 -60 0, no walk from here gets to the stands ahead: planned again from here$/.test(l))).toHaveLength(1);
    expect(lines.filter((l) => l.includes('cut off at'))).toEqual([]);
    expect(job.agains).toBe(1);
    expect(starts).toEqual([F + 2, F]);
    for (const c of posts(6)) expect(w.name(c.pos)).toBe('stone');
    expect(job.stats.skipped).toEqual([]);
    expect(bot.gotos).toBeGreaterThan(before);
  });

  it('cut off with no plan to be had: the bot climbs with scaffold blocks, once a cell, and builds on; what it left is scaffold', async () => {
    const w = new FlatWorld();
    platform(w);
    const bot: FakeBot = new FakeBot(w, new FakeInventory({ stone: 8, dirt: 16 }), { x: 0.5, y: F, z: 0.5 }, { unreachable: fromTheGround(() => bot) });
    const base = bot.deps();
    const out: string[] = [];
    const asked: Cell[] = [];
    let climbs = 0;
    const r = new BuildRunner(placePlan(posts(6)), {
      ...base,
      goto: (g, o) => {
        if (!o?.allowPlace) return base.goto(g, o);
        // the navigator's walk with pillar moves: two scaffold blocks up beside the platform, then onto it
        climbs++;
        expect(o).toMatchObject({ allowBreak: false, digWay: false });
        for (const y of [F, F + 1]) {
          w.set({ x: 3, y, z: 1 }, 'dirt');
          bot.inv.add('dirt', -1);
        }
        const to = g.type === 'any' ? g.goals[0]! : g;
        if (to.type === 'block') bot.feet = { x: to.p.x + 0.5, y: to.p.y, z: to.p.z + 0.5 };
        return Promise.resolve({ ok: true });
      },
      scaffoldAt: (c, up) => void (up && out.push(`${c.x},${c.y},${c.z}`)),
      // (a plan was made from this cell already: none again)
      planAgain: (at) => (asked.push(at), false),
    });
    r.afterTrip();
    expect(await r.run()).toEqual({ state: 'done' });
    // before: asked, refused, four walks, two probes, then every cell `waits: cut off` and nothing placed
    expect(asked).toEqual([{ x: 0, y: F, z: 0 }]);
    expect(climbs).toBe(1);
    expect(r.stats.placed).toBe(6);
    expect(r.stats.skipped).toEqual([]);
    for (const c of posts(6)) expect(w.name(c.pos)).toBe('stone');
    // the two blocks it left are scaffold blocks out: the progress has them, and they are dug at the end (Track RF34:
    // by the run itself, a plain run with no job to dig them, RunnerDeps.leftDug)
    expect(out.sort()).toEqual([`3,${F + 1},1`, `3,${F},1`].sort());
    expect(r.scaffoldCells()).toHaveLength(0);
    for (const y of [F, F + 1]) expect(w.name({ x: 3, y, z: 1 })).toBe('air');
  });

  it('Track B25: a climb that pillared with a kind of the navigator (andesite) finds those blocks too, and they are dug at the end', async () => {
    const w = new FlatWorld();
    platform(w);
    const bot: FakeBot = new FakeBot(w, new FakeInventory({ stone: 8, dirt: 2, andesite: 16 }), { x: 0.5, y: F, z: 0.5 }, { unreachable: fromTheGround(() => bot) });
    const base = bot.deps();
    const out: string[] = [];
    const r = new BuildRunner(placePlan(posts(6)), {
      ...base,
      goto: (g, o) => {
        if (!o?.allowPlace) return base.goto(g, o);
        for (const y of [F, F + 1]) {
          w.set({ x: 3, y, z: 1 }, 'andesite');
          bot.inv.add('andesite', -1);
        }
        const to = g.type === 'any' ? g.goals[0]! : g;
        if (to.type === 'block') bot.feet = { x: to.p.x + 0.5, y: to.p.y, z: to.p.z + 0.5 };
        return Promise.resolve({ ok: true });
      },
      scaffoldAt: (c, up) => void (up && out.push(`${c.x},${c.y},${c.z}`)),
      planAgain: () => false,
    });
    r.afterTrip();
    expect(await r.run()).toEqual({ state: 'done' });
    expect(r.stats.placed).toBe(6);
    // before: the scan knew the build's scaffold kinds only, and the two andesite stood for good. Track RF34: a plain
    // run digs what a climb left at its end, but andesite is no throwaway kind (Track RF33's rule): booked out, counted
    expect(out.sort()).toEqual([`3,${F + 1},1`, `3,${F},1`].sort());
    expect(r.scaffoldCells()).toHaveLength(2);
    expect(r.stats.climbLeft).toBe(2);
  });

  it('the job: back from a round with no walk to the cell it left: it climbs back with scaffold blocks, no plan from outside; the blocks are dug at the end', async () => {
    const w = new FlatWorld();
    platform(w);
    const places = posts(6).map((c) => ({ pos: c.pos, name: 'stone' }));
    for (const pos of platformCells()) places.push({ pos, name: 'stone_bricks' });
    const s: BuildSpec = { kind: 'file', label: 'posts', places };
    const bot: FakeBot = new FakeBot(w, new FakeInventory({ dirt: 32, cobblestone: 32 }), { x: 12.5, y: F + 2, z: 3.5 }, { unreachable: fromTheGround(() => bot) });
    const progress = new BuildProgress(undefined, { args: [], feet: { x: 12, y: F + 2, z: 3 }, label: s.label, kind: s.kind, box: whole, total: places.length, fetch: false });
    const lines: string[] = [];
    let plans = 0;
    let climbs = 0;
    const base = bot.deps();
    const deps: JobDeps = {
      world: w,
      position: () => bot.feet,
      plan: (sp: BuildSpec, o: PlanOptions) => (plans++, Promise.resolve(planBuild(w, sp, o))),
      runner: (plan, hooks) =>
        new BuildRunner(plan, {
          ...base,
          ...hooks,
          goto: (g, o) => {
            if (!o?.allowPlace) return base.goto(g, o);
            // the navigator pillars two up beside the floor where the bot had dropped off it, and steps on
            climbs++;
            for (const y of [F, F + 1]) {
              w.set({ x: 3, y, z: 3 }, 'cobblestone');
              bot.inv.add('cobblestone', -1);
            }
            const to = g.type === 'any' ? g.goals[0]! : g;
            if (to.type === 'block') bot.feet = { x: to.p.x + 0.5, y: to.p.y, z: to.p.z + 0.5 };
            return Promise.resolve({ ok: true });
          },
        }),
      options: { scaffold: true, maxColumn: 6 },
      have: (it) => bot.inv.count(it),
      canFetch: () => true,
      progress,
      log: { info: (m: string) => void lines.push(m), warn: () => {}, error: () => {}, debug: () => {} },
    };
    const job = new BuildJob(s, { x: 12, y: F + 2, z: 3 }, deps, { max: 4096 });
    expect(await job.run()).toEqual({ state: 'restock', items: ['stone'] });
    const planned = plans;
    // the round: the stone is there, and the bot stands on the ground beside the raised floor (it dropped off it)
    bot.inv.add('stone', 16);
    bot.feet = { x: 0.5, y: F, z: 0.5 };
    job.roundDone();
    expect(await job.run()).toEqual({ state: 'done' });
    expect(climbs).toBe(1);
    // before: `no walk back to 12 -58 3 ...: planned again from here`; a plan from outside closed walls reaches nothing inside
    expect(job.agains).toBe(0);
    expect(lines.filter((l) => l.includes('planned again'))).toEqual([]);
    for (const c of posts(6)) expect(w.name(c.pos)).toBe('stone');
    expect(job.stats.skipped).toEqual([]);
    // the column it climbed is dug before the job ends (a section of its own), and the progress has none out
    expect(plans).toBeGreaterThan(planned);
    for (const y of [F, F + 1]) expect(w.name({ x: 3, y, z: 3 })).toBe('air');
    expect(progress.scaffoldCells()).toEqual([]);
  });

  it('no scaffold block carried, or a climb that finds no way: the cells wait as before, and the same cell is not climbed from twice', async () => {
    const w = new FlatWorld();
    platform(w);
    const bot: FakeBot = new FakeBot(w, new FakeInventory({ stone: 8, dirt: 16 }), { x: 0.5, y: F, z: 0.5 }, { unreachable: fromTheGround(() => bot) });
    const base = bot.deps();
    let climbs = 0;
    const r = new BuildRunner(placePlan(posts(6)), { ...base, goto: (g, o) => (o?.allowPlace ? (climbs++, Promise.resolve({ ok: false, reason: 'unreachable' })) : base.goto(g, o)) });
    expect(await r.run()).toEqual({ state: 'done' });
    expect(climbs).toBe(1);
    expect(r.stats.placed).toBe(0);
    expect(r.stats.skipped).toHaveLength(6);
  });

  it('a plan made from the cell the bot stands in is not made again from it; from another cell it is', async () => {
    const w = new FlatWorld();
    const s: BuildSpec = { kind: 'file', label: 'row', places: Array.from({ length: 4 }, (_, i) => ({ pos: { x: 4 + i, y: F, z: 4 }, name: 'stone' })) };
    const bot = new FakeBot(w, new FakeInventory({ dirt: 16 }), { x: 0.5, y: F, z: 0.5 });
    let hooks: RunnerHooks | undefined;
    const deps: JobDeps = { world: w, position: () => bot.feet, plan: (sp: BuildSpec, o: PlanOptions) => Promise.resolve(planBuild(w, sp, o)), runner: (plan, h) => ((hooks = h), new BuildRunner(plan, { ...bot.deps(), ...h })), options: { scaffold: true, maxColumn: 6 }, have: (it) => bot.inv.count(it), canFetch: () => true };
    const job = new BuildJob(s, { x: 0, y: F, z: 0 }, deps, { max: 4096 });
    // no stone: planned from 0 -60 0, then a round before anything is placed
    expect(await job.run()).toEqual({ state: 'restock', items: ['stone'] });
    expect(hooks!.planAgain!({ x: 0, y: F, z: 0 })).toBe(false);
    bot.feet = { x: 1.5, y: F, z: 0.5 };
    expect(hooks!.planAgain!({ x: 1, y: F, z: 0 })).toBe(true);
  });

  it('planned again once a cell with nothing done between, from another cell again, at most AGAIN_CELLS times', async () => {
    const w = new FlatWorld();
    const s: BuildSpec = { kind: 'file', label: 'row', places: Array.from({ length: 4 }, (_, i) => ({ pos: { x: 4 + i, y: F, z: 4 }, name: 'stone' })) };
    const bot = new FakeBot(w, new FakeInventory({ stone: 1, dirt: 16 }), { x: 0.5, y: F, z: 0.5 });
    let hooks: RunnerHooks | undefined;
    const deps: JobDeps = { world: w, position: () => bot.feet, plan: (sp: BuildSpec, o: PlanOptions) => Promise.resolve(planBuild(w, sp, o)), runner: (plan, h) => ((hooks = h), new BuildRunner(plan, { ...bot.deps(), ...h })), options: { scaffold: true, maxColumn: 6 }, have: (it) => bot.inv.count(it), canFetch: () => true };
    const job = new BuildJob(s, { x: 0, y: F, z: 0 }, deps, { max: 4096 });
    // one stone: the section places a cell and asks a round for the rest
    expect(await job.run()).toEqual({ state: 'restock', items: ['stone'] });
    const ask = (x: number): boolean => {
      bot.feet = { x: x + 0.5, y: F, z: 0.5 };
      return hooks!.planAgain!({ x, y: F, z: 0 });
    };
    expect(ask(0)).toBe(true);
    expect(ask(0)).toBe(false); // (a plan made from this cell did not help: not made twice)
    expect(ask(1)).toBe(true); // before: refused, and every cell that needs a walk waited
    expect(ask(2)).toBe(true);
    expect(AGAIN_CELLS).toBe(3);
    expect(ask(3)).toBe(false);
  });
});

describe('a bot taken away from the build comes back first (Track B13)', () => {
  const s: BuildSpec = { kind: 'file', label: 'row', places: Array.from({ length: 6 }, (_, i) => ({ pos: { x: 4 + i, y: F, z: 4 }, name: 'stone' })) };
  const make = (feet: { x: number; y: number; z: number }, stone: number, approach: (bot: FakeBot) => boolean) => {
    const w = new FlatWorld();
    const bot = new FakeBot(w, new FakeInventory({ stone, dirt: 16 }), feet);
    const lines: string[] = [];
    let walks = 0;
    let plans = 0;
    const deps: JobDeps = {
      world: w,
      position: () => bot.feet,
      plan: (sp: BuildSpec, o: PlanOptions) => (plans++, Promise.resolve(planBuild(w, sp, o))),
      runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
      options: { scaffold: true, maxColumn: 6 },
      have: (it) => bot.inv.count(it),
      canFetch: () => true,
      approach: () => (walks++, Promise.resolve(approach(bot))),
      log: { info: (m: string) => void lines.push(m), warn: () => {}, error: () => {}, debug: () => {} },
    };
    return { w, bot, lines, job: new BuildJob(s, { x: 0, y: F, z: 0 }, deps, { max: 4096 }), walks: () => walks, plans: () => plans };
  };

  it('a section is never planned from far away: no walk back, the job stops (resumable) with no cell skipped', async () => {
    const t = make({ x: -199.5, y: F, z: 0.5 }, 16, () => false);
    const end = await t.job.run();
    expect(end.state).toBe('stopped');
    expect(end.state === 'stopped' && end.reason).toMatch(/^I am 20\d blocks from the build and the walk back did not get there \(!build resume goes on\)$/);
    expect(t.plans()).toBe(0); // before: planned from there, every cell skipped, the job `done`
    expect(t.job.stats.skipped).toEqual([]);
    expect(AWAY_MAX).toBeGreaterThan(16);
  });

  it('taken away while a section runs (a flee): back to the build before the next cell, nothing skipped', async () => {
    const t = make({ x: 0.5, y: F, z: 0.5 }, 2, (bot) => ((bot.feet = { x: 2.5, y: F, z: 2.5 }), true));
    expect(await t.job.run()).toEqual({ state: 'restock', items: ['stone'] });
    expect(t.job.stats.placed).toBe(2);
    // the flee ends 200 blocks away, and what the build lacked is there (no round's walk back)
    t.bot.feet = { x: -199.5, y: F, z: 0.5 };
    t.bot.inv.add('stone', 16);
    expect(await t.job.run()).toEqual({ state: 'done' });
    expect(t.walks()).toBe(1);
    expect(t.lines.filter((l) => /^build: 20\d blocks from the build: back to it first$/.test(l))).toHaveLength(1);
    expect(t.job.stats.placed).toBe(6);
    expect(t.job.stats.skipped).toEqual([]);
  });

  it('no way back while a section runs: stopped where it stands, its cells not skipped', async () => {
    const t = make({ x: 0.5, y: F, z: 0.5 }, 2, () => false);
    expect(await t.job.run()).toEqual({ state: 'restock', items: ['stone'] });
    t.bot.feet = { x: -199.5, y: F, z: 0.5 };
    t.bot.inv.add('stone', 16);
    const end = await t.job.run();
    expect(end.state).toBe('stopped');
    expect(t.job.stats.skipped).toEqual([]);
    expect(t.job.stats.placed).toBe(2);
  });
});

describe('what stands in its cell already is not in the bill (Track B13)', () => {
  it('a build begun again over cells in place: the job\'s materials are what is left to place', () => {
    const w = new FlatWorld();
    const places = Array.from({ length: 9 }, (_, i) => ({ pos: { x: 4 + (i % 3), y: F, z: 4 + Math.floor(i / 3) }, name: i < 6 ? 'stone' : 'oak_planks' }));
    const s: BuildSpec = { kind: 'file', label: 'floor', places };
    for (const p of places.slice(0, 5)) w.set(p.pos, 'stone');
    w.set(places[6]!.pos, 'dirt'); // (another block in the cell is not the build's)
    const bot = new FakeBot(w, new FakeInventory({}), { x: 0.5, y: F, z: 0.5 });
    const deps: JobDeps = { world: w, position: () => bot.feet, plan: (sp: BuildSpec, o: PlanOptions) => Promise.resolve(planBuild(w, sp, o)), runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }), options: { scaffold: true, maxColumn: 6 } };
    // before: stone 6, oak_planks 3 (the whole file), and a fetch refused for what the world already held
    // (Track B34: nor the cell of dirt, left as it is: 2 oak planks)
    expect(new BuildJob(s, { x: 0, y: F, z: 0 }, deps, { max: 4096 }).plan.materials).toEqual({ stone: 1, oak_planks: 2 });
    expect(BuildJob.inPlace(places, w).map((b) => b.pos)).toEqual(places.slice(0, 5).map((p) => p.pos));
  });
});

describe('a scaffold block a section left out is dug at the end (Track B13)', () => {
  it('after a run that never planned again too: one more try before the job ends', async () => {
    const w = new FlatWorld();
    const s: BuildSpec = { kind: 'file', label: 'row', places: Array.from({ length: 3 }, (_, i) => ({ pos: { x: 4 + i, y: F, z: 4 }, name: 'stone' })) };
    const bot = new FakeBot(w, new FakeInventory({ stone: 8, dirt: 16 }), { x: 0.5, y: F, z: 0.5 });
    const progress = new BuildProgress(undefined, { args: [], feet: { x: 0, y: F, z: 0 }, label: s.label, kind: s.kind, box: { min: { x: 4, y: F, z: 4 }, max: { x: 6, y: F, z: 4 } }, total: 3, fetch: false });
    const deps: JobDeps = { world: w, position: () => bot.feet, plan: (sp: BuildSpec, o: PlanOptions) => Promise.resolve(planBuild(w, sp, o)), runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }), options: { scaffold: true, maxColumn: 6 }, progress };
    const job = new BuildJob(s, { x: 0, y: F, z: 0 }, deps, { max: 4096 });
    // a scaffold block of a section's plan that it could not reach when it ended
    const left = { x: 8, y: F, z: 6 };
    w.set(left, 'cobblestone');
    progress.scaffold(left, true);
    expect(await job.run()).toEqual({ state: 'done' });
    expect(job.agains).toBe(0);
    expect(w.name(left)).toBe('air');
    expect(progress.scaffoldCells()).toEqual([]);
  });
});
