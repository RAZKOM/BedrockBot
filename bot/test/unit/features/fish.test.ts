// Fishing (src/features/fish; docs/food.md "Fishing"): the cast's flight and the stands chosen by it, one cast on the wire,
// the job, and `!fish` with the whole feature on a small fake world.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommandDef } from '../../../src/chat/chat.ts';
import { RuntimeSettings } from '../../../src/config/settings.ts';
import { provide, service } from '../../../src/core/services.ts';
import { castFlight, Fisher, findFishSpots, floatsAt, FISH_ROD, FLIGHT_SPREAD, hookInWater, type CastResult, type FishCells, type FishSearchInfo, type FishSpot } from '../../../src/features/fish/cast.ts';
import { FISHING } from '../../../src/features/fish/fishing.ts';
import { fishFromWords, registerFish } from '../../../src/features/fish/index.ts';
import { bestRod, catchKind, FishJob, FISH_STANDS, parseFishArgs, rankStands, type FishBody, type FishWant } from '../../../src/features/fish/job.ts';
import { silentLogger } from '../../../src/log.ts';
import { EYE_HEIGHT } from '../../../src/skills/dig/look.ts';
import { HOME_CHESTS, type HomeLogistics } from '../../../src/skills/home/logistics.ts';
import { blockInfoOf } from '../../../src/skills/terrain/shapes.ts';
import type { CommandDeps } from '../../../src/tasks/process/deps.ts';
import { setSupply, type Supply } from '../../../src/skills/supply/supply.ts';
import { FOOD_CHORE, fishStatusLast, type FoodChore } from '../../../src/tasks/process/food.ts';
import { ProcessManager } from '../../../src/tasks/process/manager.ts';
import type { EntityInfo, ItemStack, Vec3 } from '../../../src/world/types.ts';

const LURE = 24;
const MENDING = 26;
const st = (name: string, count = 1, o: Partial<ItemStack> = {}): ItemStack => ({ name, networkId: 1, count, metadata: 0, ...o });
const empty = (): (ItemStack | null)[] => new Array<ItemStack | null>(36).fill(null);
const never = (): boolean => false;
/** Enough turns of the event loop for a job's promises. */
const settle = async (n = 200): Promise<void> => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
});
afterEach(() => {
  vi.useRealTimers();
});
const pass = (ms: number): void => void vi.setSystemTime(Date.now() + ms);

const W = { liquid: 'water' as const, floor: false, boxes: [], danger: false };
const A = { liquid: undefined, floor: false, boxes: [], danger: false };
const S = { liquid: undefined, floor: true, boxes: [[0, 0, 0, 1, 1, 1]], danger: false };
const grid = (f: (x: number, y: number, z: number) => typeof W | typeof A | typeof S): FishCells => (x, y, z) => f(x, y, z) as never;
const eyeOf = (stand: Vec3): Vec3 => ({ x: stand.x + 0.5, y: stand.y + EYE_HEIGHT, z: stand.z + 0.5 });
const spotIn = (cells: FishCells, around: Vec3, r = 32, dy = 8, skip?: (p: Vec3) => boolean): FishSpot | undefined => findFishSpots(cells, around, r, dy, skip)[0];
const origin = { x: 0.5, y: 0, z: 0.5 };

describe('the cast and its stand', () => {
  /** The planned cast floats in deep water, thrown a little slower and faster too, and meets no block on its way. */
  const floats = (cells: FishCells, s: FishSpot | undefined): void => {
    expect(s).toBeDefined();
    for (const k of [1, 1 - FLIGHT_SPREAD, 1 + FLIGHT_SPREAD]) {
      const fl = castFlight(cells, eyeOf(s!.stand), s!.aim.yaw, s!.aim.pitch, k);
      expect(fl.lands, `speed x${k}`).toBe('water');
      expect(floatsAt(cells, fl.settle, 0.35), `speed x${k}: floats at ${fl.settle.x.toFixed(2)} ${fl.settle.z.toFixed(2)}`).toBe(true);
    }
  };

  it('the hook floats where the server let it float (height of the bank, pitch, blocks out)', () => {
    const measured: [number, number, number][] = [
      [0, -20, 17.77],
      [0, 0, 12.84],
      [0, 20, 7.78],
      [0, 40, 4.97],
      [0, 60, 3.29],
      [2, 0, 15.25],
      [2, 20, 10.78],
      [2, 60, 4.21],
    ];
    const pool = (h: number) => grid((x, y, z) => (x >= 1 && x <= 20 && Math.abs(z) <= 6 && y >= -3 && y <= -1 ? W : y < 0 || (x === 0 && z === 0 && y < h) ? S : A));
    for (const [h, pitch, out] of measured) {
      const fl = castFlight(pool(h), { x: 0.5, y: h + EYE_HEIGHT, z: 0.5 }, -90, pitch);
      expect(fl.lands, `h${h} pitch ${pitch}`).toBe('water');
      expect(Math.abs(fl.settle.x - 0.5 - out), `h${h} pitch ${pitch}: ${(fl.settle.x - 0.5).toFixed(2)} for ${out}`).toBeLessThan(0.2);
    }
    expect(castFlight(pool(0), eyeOf({ x: 0, y: 0, z: 0 }), -90, 75).lands).toBe('dry');
  });

  it('a pond of 5 by 5 a block under its bank, a ridge before a lake, a block beside the stand: the cast clears them', () => {
    const pond = grid((x, y, z) => (Math.abs(x) <= 2 && Math.abs(z) <= 2 ? (y >= -2 && y <= -1 ? W : y < -2 ? S : A) : y < 1 ? S : A));
    floats(pond, spotIn(pond, { x: 0.5, y: 1, z: 5.5 }));
    const ridge = grid((x, y, z) => (z >= 4 && z <= 14 && Math.abs(x) <= 10 && y >= -2 && y <= -1 ? W : y < 0 || (y === 0 && z === 1 && Math.abs(x) <= 3) ? S : A));
    floats(ridge, spotIn(ridge, origin));
    const wet = (x: number, z: number): boolean => (z >= 1 && x >= -13 && x <= 7) || (z === 0 && (x <= -3 || x >= 2)) || (z === -1 && x <= -5);
    const bank = grid((x, y, z) => {
      if (wet(x, z)) return y >= -2 && y <= -1 ? W : y < -2 ? S : A;
      return y < 0 || (y === 0 && x === -1 && z === 0) || (z <= -2 && y <= 1) || (z === -1 && x >= -3 && x <= 1 && y === 0) ? S : A;
    });
    floats(bank, spotIn(bank, origin));
  });

  it('no stand by water too small, too shallow or too far below, or with none', () => {
    const shallow = grid((x, y, z) => (x >= 3 && x <= 9 && Math.abs(z) <= 3 && y === -1 ? W : y < 0 ? S : A));
    const tiny = grid((x, y, z) => (Math.abs(x) <= 1 && Math.abs(z) <= 1 && y === -1 ? W : y < 0 ? S : A));
    const inPit = (x: number, z: number): boolean => x >= 2 && x <= 12 && Math.abs(z) <= 5;
    const deep = grid((x, y, z) => (inPit(x, z) ? (y >= -10 && y <= -8 ? W : y < -10 ? S : A) : y < 0 ? S : A));
    expect(spotIn(shallow, origin, 16)).toBeUndefined();
    expect(spotIn(tiny, { x: 4.5, y: 0, z: 0.5 }, 16)).toBeUndefined();
    expect(spotIn(deep, origin, 1, 2)).toBeUndefined();
    expect(spotIn(grid((_x, y) => (y < 0 ? S : A)), origin, 12)).toBeUndefined();
  });

  const lake = grid((x, y, z) => (z >= 3 && z <= 12 && Math.abs(x) <= 8 && y >= -2 && y <= -1 ? W : y < 0 ? S : A));

  it('stands come nearest first; one left out gives the next of the same water', () => {
    const many = findFishSpots(lake, origin, 32, 8, undefined, 6);
    expect(many.length).toBeGreaterThan(1);
    const far = (s: FishSpot): number => Math.hypot(s.stand.x, s.stand.z);
    for (let i = 1; i < many.length; i++) expect(far(many[i]!)).toBeGreaterThanOrEqual(far(many[i - 1]!));
    const by = (p: Vec3): boolean => Math.abs(p.x - many[0]!.stand.x) <= 1 && Math.abs(p.z - many[0]!.stand.z) <= 1;
    const next = spotIn(lake, origin, 32, 8, by)!;
    expect(by(next.stand)).toBe(false);
    floats(lake, next);
  });

  it('stands that see only water no cast gets into use up no tries: the pond farther off is found; with none the nearest water is named', () => {
    const arm = (x: number, z: number): boolean => x === 3 && z >= -12 && z <= 12;
    const pond = (x: number, z: number): boolean => x >= 22 && x <= 28 && z >= -3 && z <= 3;
    const world = (withPond: boolean) =>
      grid((x, y, z) => {
        if ((arm(x, z) || (withPond && pond(x, z))) && y >= -2 && y <= -1) return W;
        if ((arm(x, z) && y === 1) || ((x === 2 || x === 4) && z >= -13 && z <= 13 && y === 0) || (x === 3 && Math.abs(z) === 13 && y === 0)) return S;
        return y < 0 ? S : A;
      });
    const got = spotIn(world(true), origin)!;
    expect(pond(got.water.x, got.water.z)).toBe(true);
    const info: FishSearchInfo = { tried: 0 };
    expect(findFishSpots(world(false), origin, 32, 8, undefined, 1, info)).toEqual([]);
    expect(info.water).toMatchObject({ x: 3, y: -1, z: 0 });
    expect(info.tried).toBeGreaterThan(0);
  });

  it('a hook on the water floats, on the bank it does not', () => {
    expect(hookInWater(lake, { x: 0.5, y: -0.2, z: 5.5 })).toBe(true);
    expect(hookInWater(lake, { x: 0.5, y: 0, z: 0.5 })).toBe(false);
  });
});

describe('one cast on the wire', () => {
  const rig = (o: { hook: boolean; biteAfter?: number; cells?: FishCells; away?: [number, number]; takeIn?: boolean; selected?: number }) => {
    const uses: { transaction: { transaction_data: Record<string, unknown> } }[] = [];
    const ents = new Map<bigint, EntityInfo>();
    let handler: ((p: Record<string, unknown>) => void) | undefined;
    let ticks = -1;
    const slots = empty();
    slots[2] = st(FISH_ROD);
    let selected = o.selected ?? 0;
    const selects: number[] = [];
    const looks: { yaw?: number; pitch?: number }[] = [];
    const fisher = new Fisher({
      loop: {
        state: { pos: { x: 0.5, y: 64, z: 0.5 } },
        setCommand: (c) => looks.push(c),
        waitTicks: (n) => {
          pass(n * 50);
          if (ticks >= 0) ticks += n;
          // the hand is taken for a while (the piece Mending works on), then given back
          if (o.away?.[0] === ticks) {
            selected = 1;
            if (o.takeIn) ents.delete(77n);
          }
          if (o.away?.[1] === ticks) selected = 2;
          if (o.biteAfter !== undefined && ticks === o.biteAfter) handler?.({ runtime_entity_id: 77n, event_id: 'fish_hook_hook' });
          return Promise.resolve();
        },
      },
      source: {
        queue: (_name, p) => {
          uses.push(p as (typeof uses)[number]);
          if (o.hook && uses.length === 1) {
            ents.set(77n, { runtimeId: 77n, type: 'minecraft:fishing_hook', pos: { x: 4.5, y: 63, z: 0.5 } } as EntityInfo);
            ticks = 0;
          }
          if (uses.length === 2) ents.delete(77n);
        },
        on: (_name, fn) => {
          handler = fn;
          return () => (handler = undefined);
        },
      },
      inventory: { slots, get selected() { return selected; }, rawItem: () => ({ network_id: 1, count: 1, metadata: 0, has_stack_id: false, block_runtime_id: 0 }) },
      select: (s) => {
        selects.push(s);
        selected = s;
      },
      entities: () => ents,
      ...(o.cells ? { cells: o.cells } : {}),
    });
    const cast = (c: { maxMs?: number; afterReel?: () => Promise<void> } = {}): Promise<CastResult> => fisher.cast(2, { yaw: -90, pitch: 30 }, { cancelled: never, ...c });
    return { fisher, cast, uses, looks, selects };
  };

  it('the cast, the bite on its own hook, the reel at once, and what follows the tick after', async () => {
    const r = rig({ hook: true, biteAfter: 40 });
    let usesThen = 0;
    const c = await r.cast({ afterReel: async () => void (usesThen = r.uses.length) });
    expect(c.bite).toBe(true);
    expect(usesThen).toBe(2);
    expect(r.uses[0]!.transaction.transaction_data).toMatchObject({ action_type: 'click_air', hotbar_slot: 2 });
    expect(r.looks[0]).toEqual({ yaw: -90, pitch: 30 });
    expect(r.fisher.stats).toMatchObject({ casts: 1, bites: 1 });
  });

  it('no hook, no bite, a hook on dry ground: said so, and the hook reeled in', async () => {
    expect(await rig({ hook: false }).cast()).toMatchObject({ bite: false, why: 'no hook' });
    const slow = rig({ hook: true });
    expect(await slow.cast({ maxMs: 5000 })).toMatchObject({ bite: false, why: 'no bite' });
    expect(slow.uses.length).toBe(2);
    const dry = rig({ hook: true, cells: grid((_x, y) => (y <= 62 ? S : A)) });
    const c = await dry.cast();
    expect(c).toMatchObject({ bite: false, why: 'not in the water' });
    expect(c.ms).toBeLessThan(4000);
    expect(dry.uses.length).toBe(2);
  });

  it('the hand leaves the rod meanwhile: a hook still out is reeled once it is back; one the server took in is no miss of the place', async () => {
    const back = rig({ hook: true, biteAfter: 40, away: [30, 45] });
    expect((await back.cast()).bite).toBe(true);
    expect(back.uses.length).toBe(2);
    expect(await rig({ hook: true, away: [10, 60], takeIn: true }).cast()).toMatchObject({ bite: false, why: 'the hand left the rod' });
    // the slot is announced before a cast even when the bot thinks it is selected
    const again = rig({ hook: false, selected: 2 });
    await again.cast();
    expect(again.selects).toEqual([2]);
  });
});

/** A bank along x with stands at every cell: what the job does with it. */
function bank(o: { loot?: string[]; bites?: (stand: Vec3) => boolean; noWalk?: (stand: Vec3) => boolean; castMs?: number; mendBack?: number } = {}) {
  const slots = empty();
  slots[0] = st(FISH_ROD, 1, { damage: 50, enchants: [{ id: MENDING, lvl: 1 }] });
  const loot = o.loot ?? [];
  let at: Vec3 = { x: 0, y: 64, z: 0 };
  let casts = 0;
  let coming: string | undefined;
  const given: string[] = [];
  const body: FishBody = {
    cast: async (slot, _aim, c) => {
      pass(o.castMs ?? 20_000);
      casts++;
      if (!(o.bites?.(at) ?? true)) return { bite: false, why: 'not in the water', ms: 3000 };
      const rod = slots[slot]!;
      slots[slot] = { ...rod, damage: Math.max(0, (rod.damage ?? 0) + 1 - (o.mendBack ?? 0)) };
      coming = loot.shift() ?? 'cod';
      await c.afterReel?.();
      return { bite: true, ms: 15_000 };
    },
    inventory: { slots },
    spot: async (_around, _within, skip) => {
      pass(200);
      for (let x = 0; x <= 12; x++) if (!skip({ x, y: 64, z: 0 })) return { stand: { x, y: 64, z: 0 }, water: { x, y: 63, z: 6 }, aim: { yaw: 0, pitch: 20 } };
      return 'no open water';
    },
    giveUp: (p, why) => void given.push(`${p.x} ${why}`),
    walkTo: async (p) => {
      pass(15_000);
      if (o.noWalk?.(p)) return 'no way found';
      at = p;
      return undefined;
    },
    rodInHand: async () => 0,
    position: () => ({ x: at.x + 0.5, y: 64, z: at.z + 0.5 }),
    waitTicks: async () => {
      if (!coming) return;
      const i = slots.findIndex((s) => s?.name === coming);
      slots[i < 0 ? slots.indexOf(null) : i] = st(coming, (slots[i]?.count ?? 0) + 1);
      coming = undefined;
    },
    cook: async () => {
      pass(51_000);
      return 'cooked 4 cod';
    },
  };
  return { body, given, slots, casts: () => casts };
}
const want = (w: Partial<FishWant>): FishJob => new FishJob({ around: origin, within: 32, ...w });

describe('the job', () => {
  it('what may be typed, what a catch is, which rod is taken', () => {
    expect(parseFishArgs([])).toEqual({ n: 10 });
    expect(parseFishArgs(['16'])).toEqual({ n: 16 });
    expect(parseFishArgs(['5m'])).toEqual({ ms: 300_000 });
    expect(parseFishArgs(['5', 'min'])).toEqual({ ms: 300_000 });
    expect(parseFishArgs(['0'])).toEqual({ error: 'catches 1..256' });
    expect(parseFishArgs(['salmon'])).toEqual({ error: '"salmon" is no count or minutes' });
    expect(['cod', 'saddle', 'fishing_rod', 'bowl'].map((name) => catchKind({ name }))).toEqual(['fish', 'treasure', 'junk', 'junk']);
    expect(catchKind({ name: 'bow', enchants: [{ id: 19, lvl: 2 }] })).toBe('treasure');
    const slots = empty();
    slots[3] = st(FISH_ROD, 1, { damage: 10 });
    slots[4] = st(FISH_ROD, 1, { damage: 200, enchants: [{ id: MENDING, lvl: 1 }] });
    slots[5] = st(FISH_ROD, 1, { damage: 379, enchants: [{ id: LURE, lvl: 3 }] });
    expect(bestRod(slots, 5)).toBe(4); // the Lure rod is worn down to the 5 uses kept
    expect(bestRod(slots, 2)).toBe(5);
    expect(bestRod(empty(), 5)).toBeUndefined();
  });

  it('n catches, counted by kind as they come; the uses Mending gave back; then the cook', async () => {
    const r = bank({ loot: ['cod', 'cod', 'bowl', 'enchanted_book', 'salmon'], mendBack: 4 });
    const job = want({ n: 5, cook: true });
    expect(await job.run(r.body, never)).toBe(true);
    expect(job.stats.caught).toEqual({ cod: 2, bowl: 1, enchanted_book: 1, salmon: 1 });
    expect(job.stats.kinds).toEqual({ fish: 3, treasure: 1, junk: 1 });
    expect(job.stats.mended).toBe(20);
    expect(job.result()).toMatchObject({ state: 'done', got: 5, wanted: 5 });
    // 5 casts of 20 s, a look for the stand, the cook
    expect(job.endLine()).toBe('fish: done: 5 catches in 2.5 min (2 cod, 1 salmon, 1 enchanted_book, 1 bowl); of them 1 treasure, 1 junk; the rod got 20 uses back by Mending; cooked 4 cod (51 s of it)');
  });

  it('counts fish alone or bites alone when asked to', async () => {
    const fish = want({ n: 2, of: 'fish' });
    await fish.run(bank({ loot: ['bowl', 'cod', 'saddle', 'cod'] }).body, never);
    expect([fish.fish, fish.catches]).toEqual([2, 4]);
    const bites = want({ n: 3, of: 'bites' });
    await bites.run(bank().body, never);
    expect(bites.stats.bites).toBe(3);
  });

  it('minutes: until the time spent casting is up', async () => {
    const job = want({ ms: 180_000 });
    await job.run(bank({ castMs: 60_000 }).body, never);
    expect([job.why, job.catches]).toEqual(['3 min up', 3]);
    expect(job.result()).toMatchObject({ state: 'done', got: 3 });
  });

  it('three casts that miss the water: on from the next stand, not the one beside it; after three such stands it ends', async () => {
    const r = bank({ bites: (p) => p.x > 1 });
    const job = want({ n: 2 });
    await job.run(r.body, never);
    expect(job.result().state).toBe('done');
    expect(job.spot?.stand.x).toBe(2);
    expect(r.given).toEqual(['0 dry']);
    const none = bank({ bites: never });
    const dry = want({ n: 2 });
    await dry.run(none.body, never);
    expect(dry.why).toBe('the casts from 0 64 0, 2 64 0 and 4 64 0 do not reach the water');
    expect(none.given).toHaveLength(FISH_STANDS);
    expect(dry.result()).toMatchObject({ state: 'failed', got: 0, wanted: 2 });
  });

  it('a stand no walk reaches: on from the next; the end line counts the walks', async () => {
    const r = bank({ noWalk: (p) => p.x === 2, castMs: 5000 });
    const job = want({ n: 2, first: { stand: { x: 2, y: 64, z: 0 }, water: { x: 2, y: 63, z: 6 }, aim: { yaw: 0, pitch: 20 } } });
    await job.run(r.body, never);
    expect(r.given).toEqual(['2 unreached']);
    expect(job.spot?.stand.x).toBe(0);
    expect(job.endLine()).toMatch(/^fish: done: 2 catches in 25 s /); // the walk of 15 s, 2 casts of 5 s, a look
  });

  it('some of what was asked for is partly done; a reason to stop ends it', async () => {
    let hostile = false;
    const job = want({ n: 5, until: () => (hostile ? 'a hostile (zombie 6 blocks off)' : undefined), afterReel: async () => void (hostile = job.stats.casts === 1) });
    await job.run(bank().body, never);
    expect(job.result()).toMatchObject({ state: 'partial', got: 2, wanted: 5 });
    expect(job.why).toContain('a hostile');
  });

  it('cancelled and run again it goes on with what is left, at its stand', async () => {
    const r = bank();
    const job = want({ n: 4 });
    expect(await job.run(r.body, () => job.catches >= 2)).toBe(false);
    expect(await job.run(r.body, never)).toBe(true);
    expect(r.casts()).toBe(4);
    expect(job.result()).toMatchObject({ state: 'done', got: 4 });
  });

  it('a long end line leaves out the rate, then the Mending, then the kinds; never the catches or the raw fish', () => {
    const kept = '2 raw fish kept (no furnace or smoker within 32 blocks); I cook them at home';
    const job = want({ n: 3 });
    Object.assign(job, { why: 'done', cooked: kept });
    Object.assign(job.spent, { fish: 35_000 });
    Object.assign(job.stats, { casts: 3, caught: { cod: 2, tripwire_hook: 1 }, kinds: { fish: 2, treasure: 0, junk: 1 }, catchMs: [12_000, 12_000, 12_000], mended: 3 });
    const line = job.endLine();
    expect(line.length).toBeLessThanOrEqual(180);
    expect(line).toMatch(/^fish: done: 3 catches in 35 s \(2 cod, 1 tripwire_hook\); /);
    expect(line).toContain(kept);
    expect(line).not.toContain('a catch every');
    // `!fish status` later: the promise goes once the fish are cooked
    expect(fishStatusLast(line, 2)).toBe(line.slice('fish: '.length));
    expect(fishStatusLast(line, 0)).toMatch(/^done: 3 catches.*; none left raw$/);
  });

  it('the stand with the shortest walk, not the nearest by a straight line; none is probed that cannot be shorter', async () => {
    const at = (x: number): FishSpot => ({ stand: { x, y: 64, z: 0 }, water: { x, y: 63, z: 4 }, aim: { yaw: 0, pitch: 20 } });
    const walks = new Map([[8, 9], [-14, 15], [30, 31]]);
    const probed: number[] = [];
    const r = await rankStands([at(2), at(8), at(-14), at(30)], { x: 0.5, y: 64, z: 0.5 }, async (p) => (probed.push(p.x), walks.get(p.x)), never);
    expect(r.best).toMatchObject({ stand: { x: 8 }, walk: 9 });
    expect(r.none).toEqual([{ x: 2, y: 64, z: 0 }]);
    expect(probed).toEqual([2, 8]);
  });

  it('the start line names the stand and the water', () => {
    const spot = { stand: { x: 12, y: -60, z: 1 }, water: { x: 12, y: -61, z: 7 }, aim: { yaw: 0, pitch: 20 } };
    expect(fishFromWords({ ...spot, walk: 5 }, { x: 12.5, y: -60, z: 6.5 })).toBe('from the stand at 12 -60 1 (5 blocks of walk), casting to 12 -61 7');
    expect(fishFromWords(spot, { x: 12.5, y: -60, z: 1.5 })).toBe('from here, casting to 12 -61 7');
  });
});

/** The whole feature on a flat world, a lake some walk south of the bot; a bite 5 s after each cast. */
function world(o: { rod?: boolean; lake?: boolean } = {}) {
  const slots = empty();
  if (o.rod !== false) slots[20] = st(FISH_ROD, 1, { enchants: [{ id: LURE, lvl: 3 }] });
  let selected = 0;
  const inventory = { slots, get selected() { return selected; }, rawItem: () => ({ network_id: 1, count: 1, metadata: 0, has_stack_id: false, block_runtime_id: 0 }) };
  const NAMES = ['air', 'grass_block', 'water'];
  const wet = (x: number, z: number): boolean => o.lake !== false && z >= 3 && z <= 12 && Math.abs(x) <= 8;
  const pos = { x: 0.5, y: 0, z: -19.5 };
  const entities = new Map<bigint, EntityInfo>();
  let id = 0n;
  let out = 0;
  let bite: ((p: Record<string, unknown>) => void) | undefined;
  const step: { walk?: () => Promise<{ ok: boolean; reason?: string }>; cast?: () => void } = {};
  const w = {
    inventory,
    entities,
    chunks: { stateIdAt: (x: number, y: number, z: number) => (wet(x, z) && y >= -2 && y <= -1 ? 2 : y < 0 ? 1 : 0), runtimeIdAt: () => 0 },
    registry: { blockInfo: (s: number) => blockInfoOf(NAMES[s]!) },
  };
  const loop = {
    state: { pos, ready: true },
    setCommand: () => undefined,
    waitTicks: async (n: number) => {
      pass(n * 50);
      if (entities.size === 0 || (out += n) < 100) return;
      out = -Infinity;
      bite?.({ runtime_entity_id: id, event_id: 'fish_hook_hook' });
    },
  };
  const conn = {
    queue: () => {
      if (entities.size > 0) {
        entities.clear();
        const i = slots.findIndex((s) => s?.name === 'cod');
        slots[i < 0 ? 30 : i] = st('cod', (slots[i]?.count ?? 0) + 1);
        return;
      }
      step.cast?.();
      out = 0;
      entities.set(++id, { runtimeId: id, type: 'minecraft:fishing_hook', pos: { x: 0.5, y: -0.1, z: 7.5 } } as EntityInfo);
    },
    on: (_n: string, fn: typeof bite) => ((bite = fn), () => (bite = undefined)),
  };
  const skills = {
    goto: async (goal: { p: Vec3 }) => {
      const r = (await step.walk?.()) ?? { ok: true };
      if (r.ok) Object.assign(pos, { x: goal.p.x + 0.5, y: goal.p.y, z: goal.p.z + 0.5 });
      return r;
    },
    cancel: vi.fn(),
  };
  const task = {};
  const cook = vi.fn(async () => 'cooked 2 cod');
  const drop = vi.fn();
  const chore = provide(task, FOOD_CHORE, { cookCaught: cook, drop, fisher: undefined } as unknown as FoodChore);
  const commands = new Map<string, CommandDef>();
  const processes = new ProcessManager();
  const settings = new RuntimeSettings();
  const d = {
    chat: { register: (c: CommandDef) => commands.set(c.name, c) },
    task,
    world: w,
    mobility: { loop, skills },
    skills,
    pve: { hotbar: { select: (s: number) => (selected = s) }, combat: { busy: false, cancel: vi.fn() }, mover: { nav: { busy: false }, cancel: vi.fn() } },
    conn,
    processes,
    settings,
    log: silentLogger,
    position: () => pos,
    needsWalking: (c: string) => `${c} needs a task that can walk`,
  } as unknown as CommandDeps;
  // the survival kit brings the rod up from the inventory
  provide(task, { id: 'survival' }, { hotbarWhy: async (s: number) => ((slots[1] = slots[s]!), (slots[s] = null), 1) });
  registerFish(d);
  const said: string[] = [];
  const type = (line: string): void => commands.get('fish')!.run({ args: line.split(' ').filter(Boolean), reply: (l: string) => void said.push(l) } as never);
  const say = async (line: string): Promise<void> => {
    type(line);
    processes.tick();
    await settle();
  };
  return { type, say, said, processes, settings, chore, task, step, skills, cook, drop, pos };
}

describe('!fish', () => {
  it('fishes what was asked for, cooks, and says how it began and ended', async () => {
    const w = world();
    await w.say('2');
    await settle(3000);
    expect(w.said[0]).toMatch(/^fishing 2 catches from the stand at -?\d+ 0 -?\d+ \(\d+ blocks of walk\), casting to -?\d+ -1 \d+$/);
    expect(w.said[1]).toMatch(/^fish: done: 2 catches in \d+ s \(2 cod\).*; cooked 2 cod/);
    expect(w.said).toHaveLength(2);
    expect(w.drop).toHaveBeenCalled();
    await w.say('status');
    expect(w.said[2]).toMatch(/^fish: idle; rod 37\d uses left, Lure 3; last: done: 2 catches/);
  });

  it('!fish stop and !stop reach it from the moment it is typed, before it has a stand', async () => {
    const w = world();
    w.type('5');
    w.type('stop');
    await settle(3000);
    expect(w.said).toEqual(['fish: stopped']);
    const v = world();
    v.type('5');
    for (const p of v.processes.find('fish')) v.processes.stop(p, 'stopped');
    await settle(3000);
    expect(v.said).toEqual([]); // `!stop` has its own answer
    expect(v.processes.find('fish')).toEqual([]);
  });

  it('a newer !fish takes the place of the one before, which says nothing more', async () => {
    const w = world();
    w.step.walk = () => new Promise(() => undefined);
    await w.say('5');
    const before = w.processes.find('fish')[0] as unknown as { outcome: Promise<unknown> };
    expect(w.said).toHaveLength(1); // on its way to the stand
    delete w.step.walk;
    await w.say('1');
    await settle(3000);
    expect(await before.outcome).toMatchObject({ state: 'cancelled', by: 'newer command' });
    expect(w.said.filter((l) => l.startsWith('fish: '))).toHaveLength(1);
  });

  it('an error the pause itself caused ends nothing; one in the work fails the job and says why', async () => {
    const w = world();
    let fail: (e: Error) => void = () => undefined;
    w.step.walk = () => new Promise((_ok, no) => (fail = no));
    await w.say('1');
    w.processes.hold();
    w.processes.tick();
    fail(new Error('the walk was cut off'));
    await settle();
    expect(w.processes.find('fish')).toHaveLength(1);
    delete w.step.walk;
    w.processes.unhold();
    w.processes.tick();
    await settle(3000);
    expect(w.said.at(-1)).toMatch(/^fish: done: 1 catch /);
    const v = world();
    v.step.cast = () => {
      throw new Error('the wire broke');
    };
    await v.say('1');
    expect(v.processes.find('fish')).toEqual([]);
    expect(v.said.at(-1)).toBe('fish: an error stopped it: the wire broke (0 of 1 by then)');
  });

  it('no rod, no water, a wrong word: said, and nothing is left running', async () => {
    const noRod = world({ rod: false });
    await noRod.say('3');
    await settle(500);
    expect(noRod.said.at(-1)).toContain('no fishing rod (carried or in the chests at home)');
    const dry = world({ lake: false });
    await dry.say('');
    expect(dry.said).toEqual(['fish: no open water within 32 blocks a cast reaches (2 deep, a dry bank by it)']);
    await dry.say('salmon');
    expect(dry.said[1]).toMatch(/^usage: !fish \[n 1\.\.256 \| <minutes 1\.\.120>m\] \| stop \| status \("salmon" is no count or minutes\)$/);
    expect(dry.processes.find('fish')).toEqual([]);
  });
});

describe('fishing for the food chore and for mending', () => {
  it('a stand no walk reached is offered to nobody again', async () => {
    const w = world();
    const fishing = service(w.task, FISHING)!;
    const first = fishing.spot(w.pos, 24) as FishSpot;
    let walks = 0;
    w.step.walk = async () => (walks++ === 0 ? { ok: false, reason: 'no way found' } : { ok: true });
    const far = { ...first, stand: { ...first.stand, x: first.stand.x + 5 } };
    await fishing.run(new FishJob({ around: w.pos, within: 24, n: 1, first: far }), never);
    const cells = (s: FishSpot | string): string => (typeof s === 'string' ? s : `${s.stand.x} ${s.stand.z}`);
    expect(cells(fishing.spot({ ...far.stand }, 1))).not.toBe(cells(far));
  });

  it('the rod: the best one carried, else one in the chests at home while they are in reach, by its Lure', () => {
    const carried = service(world().task, FISHING)!.rod()!;
    expect(carried).toMatchObject({ at: 'carried', lure: 3 });
    const w = world({ rod: false });
    const fishing = service(w.task, FISHING)!;
    expect(fishing.rod()).toBeUndefined();
    let inReach = true;
    provide(w.task, HOME_CHESTS, { inReach: () => ({ inReach }), records: () => [{ contents: { [FISH_ROD]: 1 }, lure: 2 }, { contents: { bow: 1 }, lure: 3 }] } as unknown as HomeLogistics);
    setSupply(w.task, { available: () => ({ home: 1 }) } as unknown as Supply);
    expect(fishing.rod()).toMatchObject({ at: 'home', lure: 2 });
    inReach = false;
    expect(fishing.rod()).toBeUndefined();
  });

  it('the food chore may fish only with foodFish on and a rod carried; it counts the fish', async () => {
    const w = world();
    const port = w.chore.fisher!;
    w.settings.set('foodFish', false);
    expect(port.ready(w.pos)).toEqual({ ok: false, why: 'foodFish is off' });
    w.settings.set('foodFish', true);
    expect(port.ready(w.pos)).toMatchObject({ ok: true, ms: 300_000 });
    expect(await port.fish(2, 300_000, never)).toMatchObject({ fish: 2, catches: 2, why: 'done' });
    expect(world({ rod: false }).chore.fisher!.ready(w.pos)).toEqual({ ok: false, why: 'no fishing rod carried' });
  });
});
