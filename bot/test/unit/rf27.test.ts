// Track RF27: the faults of Realm check 27 (docs/food.md "Fishing", docs/farming.md "Other crops").
//   - 1: the cast's flight (skills/fish/fisher.ts castFlight, as the probe measured it on BDS) and the stands chosen by it:
//     a pond whose water stands under its bank, a ridge 1 high between the stand and a lake, a block beside the stand
//     (the Realm's lake bank): the planned cast floats in the water; the look the old finder took comes down on land
//   - 2: a stand whose casts do not reach the water: the job goes on from the next stand of the same water; only the
//     stand (and the cells beside it) is left out
//   - 3: the raw fish no furnace near cooks: said in one line, cooked by the food chore the next time it is at home
//   - 4: the cocoa planted again after the pickup walk took the bot out of reach (or into a pod's cell); the end line
//     counts by crop
//   - 5: `!fish status` reads `fish: 2/5 catches`, not `fish: fish 2/5 catches`
import { describe, expect, it } from 'vitest';
import { RuntimeSettings } from '../../src/config/settings.ts';
import { EYE_HEIGHT, lookAngles } from '../../src/skills/dig/look.ts';
import { bodyIn, ExtraCrops, extraDone, type ExtraDeps } from '../../src/skills/farm/extra.ts';
import { castFlight, findFishSpot, floatsAt, FLIGHT_SPREAD, type FishCells, type FishSpot } from '../../src/skills/fish/fisher.ts';
import { FishJob, FISH_STANDS, type FishJobDeps } from '../../src/skills/fish/job.ts';
import { closestDistance } from '../../src/skills/place/place.ts';
import { supportOf } from '../../src/skills/place/face.ts';
import { blockInfoOf } from '../../src/skills/terrain/shapes.ts';
import { FoodChore, FoodJob, keptLine, rawKeptWhy, type FoodDeps, type FoodFisher } from '../../src/tasks/process/food.ts';
import { ProcessManager } from '../../src/tasks/process/manager.ts';
import type { BlockInfo, ItemStack, Vec3 } from '../../src/world/types.ts';

const W = { liquid: 'water' as const, floor: false, boxes: [], danger: false };
const A = { liquid: undefined, floor: false, boxes: [], danger: false };
const S = { liquid: undefined, floor: true, boxes: [[0, 0, 0, 1, 1, 1]], danger: false };
type Cell = typeof W | typeof A | typeof S;
const grid = (f: (x: number, y: number, z: number) => Cell): FishCells => (x, y, z) => f(x, y, z) as never;
const eyeOf = (stand: Vec3): Vec3 => ({ x: stand.x + 0.5, y: stand.y + EYE_HEIGHT, z: stand.z + 0.5 });
const st = (name: string, count: number): ItemStack => ({ name, networkId: 1, count, metadata: 0 });

/** The planned cast floats in deep water, also a little short and long; and flies over no block on its way. */
function floats(cells: FishCells, s: FishSpot): void {
  expect(s.aim).toBeDefined();
  for (const k of [1, 1 - FLIGHT_SPREAD, 1 + FLIGHT_SPREAD]) {
    const fl = castFlight(cells, eyeOf(s.stand), s.aim!.yaw, s.aim!.pitch, k);
    expect(fl.lands, `speed x${k}`).toBe('water');
    expect(floatsAt(cells, fl.settle, 0.35), `speed x${k}: floats at ${fl.settle.x.toFixed(2)} ${fl.settle.z.toFixed(2)}`).toBe(true);
  }
}

/** The old finder's look: at the water cell's top from the stand's eye. */
function oldLook(cells: FishCells, stand: Vec3, cell: Vec3): ReturnType<typeof castFlight> {
  const eye = eyeOf(stand);
  const l = lookAngles(eye, { x: cell.x + 0.5, y: cell.y + 0.9, z: cell.z + 0.5 });
  return castFlight(cells, eye, l.yaw, l.pitch, 1, 0);
}

describe('RF27 1: the cast flown as the server flies it, the stand chosen by it', () => {
  // the probe's pool: the water 3 deep east of the bank (x 1 to 20), the stand h high on the bank's last cell
  const pool = (h: number) => grid((x, y, z) => (x >= 1 && x <= 20 && Math.abs(z) <= 6 && y >= -3 && y <= -1 ? W : y < 0 || (x === 0 && z === 0 && y < h) ? S : A));

  it('the hook settles where it did on BDS (the probe: pitch, the bank over the water, how far out it floated)', () => {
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
    for (const [h, pitch, out] of measured) {
      const fl = castFlight(pool(h), { x: 0.5, y: h + EYE_HEIGHT, z: 0.5 }, -90, pitch);
      expect(fl.lands, `h${h} pitch ${pitch}`).toBe('water');
      expect(Math.abs(fl.settle.x - 0.5 - out), `h${h} pitch ${pitch}: ${(fl.settle.x - 0.5).toFixed(2)} for ${out}`).toBeLessThan(0.2);
    }
    // pitch 75 came down on the bank itself
    expect(castFlight(pool(0), { x: 0.5, y: EYE_HEIGHT, z: 0.5 }, -90, 75).lands).toBe('dry');
  });

  it('a 5 x 5 pond 2 deep whose water stands a block under its bank: the planned cast floats in it; the old look came down on the bank', () => {
    // the ground round the pond a block higher (top at 1), the pond's water at -2 and -1
    const cells = grid((x, y, z) => {
      if (Math.abs(x) <= 2 && Math.abs(z) <= 2) return y >= -2 && y <= -1 ? W : y < -2 ? S : A;
      return y < 1 ? S : A;
    });
    const s = findFishSpot(cells, { x: 0.5, y: 1, z: 5.5 }, 32)!;
    expect(s).toBeDefined();
    floats(cells, s);
    // the old finder: from the bank 3 back (0 1 5), the look at a cell 4 off (0 -1 1): on the bank's top before the water
    const old = oldLook(cells, { x: 0, y: 1, z: 5 }, { x: 0, y: -1, z: 1 });
    expect(old.lands).toBe('dry');
    expect(old.at.z).toBeGreaterThan(3.2);
  });

  it('a ridge 1 high between the stand and the lake: the planned cast clears it; the old look (a cell 5 off) came down on its top', () => {
    const cells = grid((x, y, z) => {
      if (z >= 4 && z <= 14 && Math.abs(x) <= 10 && y >= -2 && y <= -1) return W;
      if (y < 0 || (y === 0 && z === 1 && Math.abs(x) <= 3)) return S;
      return A;
    });
    const s = findFishSpot(cells, { x: 0.5, y: 0, z: 0.5 }, 32)!;
    floats(cells, s);
    const old = oldLook(cells, { x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 5 });
    expect(old.lands).toBe('dry');
    expect(old.at.z).toBeGreaterThan(1.2);
    expect(old.at.z).toBeLessThan(2);
  });

  it('the Realm lake bank: a block 1 high beside the stand on the water\'s side: the old look grazed it; the planned cast keeps clear of it', () => {
    // relative to the stand: water 2 deep south of it and west of the block, the land rising north
    const wet = (x: number, z: number): boolean => (z >= 1 && x >= -13 && x <= 7) || (z === 0 && (x <= -3 || x >= 2)) || (z === -1 && x <= -5);
    const cells = grid((x, y, z) => {
      if (wet(x, z)) return y >= -2 && y <= -1 ? W : y < -2 ? S : A;
      if (y < 0) return S;
      if (y === 0 && x === -1 && z === 0) return S;
      if (z <= -2 && y <= 1) return S;
      if (z === -1 && x >= -3 && x <= 1 && y === 0) return S;
      return A;
    });
    // the old look (the Realm's: a cell 3 west and 2 south) passes 0.01 under the block's top: the server took it
    const eye = eyeOf({ x: 0, y: 0, z: 0 });
    const l = lookAngles(eye, { x: -2.5, y: -0.1, z: 2.5 });
    expect(castFlight(cells, eye, l.yaw, l.pitch).lands).toBe('dry');
    const s = findFishSpot(cells, { x: 0.5, y: 0, z: 0.5 }, 32)!;
    floats(cells, s);
  });

  it('no stand when the water is too small or too shallow for the hook to float in, or out of a cast\'s reach below', () => {
    // a 7 x 7 pond 1 deep (the old finder took it: open water 3 x 3 was enough)
    const shallow = grid((x, y, z) => (x >= 3 && x <= 9 && Math.abs(z) <= 3 && y === -1 ? W : y < 0 ? S : A));
    expect(findFishSpot(shallow, { x: 0.5, y: 0, z: 0.5 }, 16)).toBeUndefined();
    const tiny = grid((x, y, z) => (Math.abs(x) <= 1 && Math.abs(z) <= 1 && y === -1 ? W : y < 0 ? S : A));
    expect(findFishSpot(tiny, { x: 4.5, y: 0, z: 0.5 }, 16)).toBeUndefined();
    const deep = grid((x, y, z) => (x >= 2 && x <= 12 && Math.abs(z) <= 5 && y >= -10 && y <= -8 ? W : y < 0 && !(x >= 2 && x <= 12 && Math.abs(z) <= 5) ? S : y < -10 ? S : A));
    expect(findFishSpot(deep, { x: 0.5, y: 0, z: 0.5 }, 1, 2)).toBeUndefined();
  });

  it('`skip`: a stand left out gives the next stand of the same water, not nothing', () => {
    const cells = grid((x, y, z) => (z >= 3 && z <= 12 && Math.abs(x) <= 8 && y >= -2 && y <= -1 ? W : y < 0 ? S : A));
    const first = findFishSpot(cells, { x: 0.5, y: 0, z: 0.5 }, 32)!;
    const near = (p: Vec3) => Math.abs(p.x - first.stand.x) <= 1 && Math.abs(p.z - first.stand.z) <= 1;
    const next = findFishSpot(cells, { x: 0.5, y: 0, z: 0.5 }, 32, 8, near)!;
    expect(next).toBeDefined();
    expect(near(next.stand)).toBe(false);
    floats(cells, next);
  });
});

// ---- 2: the next stand ------------------------------------------------------------------------------------------

describe('RF27 2: a stand whose casts do not reach the water', () => {
  const FEET = -60;
  /** Stands along the bank: `dry` ones throw onto land, the others bite. */
  const rig = (dry: (p: Vec3) => boolean) => {
    const inv = { slots: new Array<ItemStack | null>(36).fill(null), selected: 0 };
    inv.slots[0] = { ...st('fishing_rod', 1), damage: 10 };
    const marked: Vec3[] = [];
    const logs: string[] = [];
    let at: Vec3 = { x: 0, y: FEET, z: 0 };
    let now = 0;
    const deps: FishJobDeps = {
      cast: (_slot, _aim) => {
        now += 5000;
        if (dry(at)) return Promise.resolve({ bite: false, why: 'not in the water', ms: 3000, land: { x: at.x + 1.2, y: FEET + 1, z: at.z }, settle: { x: at.x + 1.2, y: FEET + 1, z: at.z }, on: 'grass_block' });
        inv.slots[5] = st('cod', (inv.slots[5]?.count ?? 0) + 1);
        return Promise.resolve({ bite: true, ms: 4000 });
      },
      inventory: inv,
      // the stands along the bank, nearest first, the ones `skip` leaves out not offered
      spot: (skip) => {
        for (let x = 0; x <= 12; x++) {
          const p = { x, y: FEET, z: 0 };
          if (!skip?.(p)) return { stand: p, water: { x, y: FEET - 1, z: 6 }, aim: { yaw: 0, pitch: 20 } };
        }
        return 'no open water within 32 blocks a cast reaches (2 deep, a dry bank by it)';
      },
      dry: (p) => void marked.push(p),
      walkTo: (p) => ((at = p), Promise.resolve(undefined)),
      rodInHand: () => Promise.resolve(0),
      wearLimit: () => 5,
      position: () => ({ x: at.x + 0.5, y: FEET, z: at.z + 0.5 }),
      waitTicks: () => Promise.resolve(),
      log: { info: (m: string) => void logs.push(m), debug: () => undefined, warn: () => undefined, error: () => undefined },
      now: () => now,
    };
    return { deps, marked, logs, inv };
  };

  it('3 casts on land from the first stand: the job walks to the next stand of the same water (not the one beside it) and fishes there', async () => {
    const r = rig((p) => p.x <= 1);
    const job = new FishJob({ n: 2, cook: false });
    expect(await job.run(r.deps, () => false)).toBe(true);
    expect(job.why).toBe('done');
    expect(job.catches).toBe(2);
    expect(r.marked).toEqual([{ x: 0, y: -60, z: 0 }]);
    expect(job.spot?.stand).toEqual({ x: 2, y: -60, z: 0 }); // 0 and the cell beside it left out
    expect(r.logs.some((l) => l === 'fish: the casts from 0 -60 0 did not reach the water: on to the stand at 2 -60 0')).toBe(true);
    // where each dry cast came down is in the log
    expect(r.logs.filter((l) => /^fish: not in the water from 0 -60 0 \(aimed yaw 0 pitch 20 to float at 0 -61 6; it came down at 1\.2 -59\.0 0\.0, was at 1\.2 -59\.0 0\.0 \(grass_block\) at the look\)$/.test(l))).toHaveLength(3);
  });

  it(`every stand dry: the job ends after ${FISH_STANDS} stands, naming them`, async () => {
    const r = rig(() => true);
    const job = new FishJob({ n: 2, cook: false });
    await job.run(r.deps, () => false);
    expect(job.why).toBe('the casts from 0 -60 0, 2 -60 0 and 4 -60 0 do not reach the water');
    expect(r.marked).toHaveLength(FISH_STANDS);
    expect(job.catches).toBe(0);
  });
});

// ---- 3: the raw fish kept -----------------------------------------------------------------------------------------

describe('RF27 3: no furnace near the fishing', () => {
  it('says why the fish stay raw in one line, then the food chore cooks them the next time it is at home', async () => {
    const pm = new ProcessManager();
    const slots: (ItemStack | null)[] = new Array<ItemStack | null>(36).fill(null);
    slots[1] = st('coal', 4);
    let pos = { x: 300, y: -60, z: 0 };
    let furnace = false;
    let now = 0;
    const said: string[] = [];
    const cooker = {
      phase: 'idle',
      canCook: () => slots.some((s) => s?.name === 'cod') && slots.some((s) => s?.name === 'coal'),
      furnaces: () => (furnace ? [{ x: 2, y: -60, z: 0 }] : []),
      cook: () => {
        if (!furnace) return Promise.resolve({ ok: false, reason: 'no_furnace_near', cooked: {}, fuel: {}, ticks: 0 });
        const n = slots[0]?.count ?? 0;
        slots[0] = st('cooked_cod', n);
        return Promise.resolve({ ok: true, reason: 'done', cooked: { cooked_cod: n }, fuel: { coal: 1 }, ticks: 200 });
      },
    };
    const settings = new RuntimeSettings();
    const deps = {
      processes: pm,
      settings,
      hunter: {},
      cooker,
      position: () => pos,
      view: {},
      inventory: { slots },
      isDay: () => true,
      cancel: () => undefined,
      now: () => now,
      say: (l: string) => void said.push(l),
      home: () => ({ x: 0, y: -60, z: 0 }),
    } as unknown as FoodDeps;
    const chore = pm.add(new FoodChore(deps));
    const fisher: FoodFisher = {
      ready: () => ({ ok: true, walk: 0, ms: 300_000 }),
      fish: () => {
        slots[0] = st('cod', 3);
        return Promise.resolve({ fish: 3, catches: 3, ms: 60_000, why: 'done', line: 'fish: done: 3 catches' });
      },
    };
    // the chore's fishing 300 blocks from home: no furnace within 32
    const job = new FoodJob(3, { hunt: false, cook: true, fish: { fisher, ms: 300_000 } });
    expect(await job.run(deps, () => false)).toBe(true);
    expect(job.result().kept).toBe('no furnace or smoker within 32 blocks');
    (chore as unknown as { end(j: FoodJob): void }).end(job);
    expect(said).toEqual(['food: 3 raw fish kept (no furnace or smoker within 32 blocks); I cook them at home']);
    expect(chore.cookLater).toBe(true);
    // still away: nothing; at home by its furnace: the cook
    now += 2000;
    pm.tick();
    expect(chore.running).toBe(false);
    pos = { x: 3, y: -60, z: 1 };
    furnace = true;
    now += 2000;
    pm.tick();
    expect(chore.running).toBe(true);
    for (let i = 0; i < 5 && chore.running; i++) await new Promise((r) => setTimeout(r, 0));
    expect(slots[0]).toMatchObject({ name: 'cooked_cod', count: 3 });
    expect(chore.cookLater).toBe(false);
    expect(chore.running).toBe(false);
  });

  it('the words: no fuel carried (no cook later promised), no furnace near, nothing left raw', () => {
    const slots: (ItemStack | null)[] = [st('salmon', 2)];
    const d = { inventory: { slots }, cooker: { canCook: () => false } } as unknown as FoodDeps;
    expect(rawKeptWhy(d, undefined)).toBe('no fuel carried');
    expect(keptLine(2, 'no fuel carried')).toBe('2 raw fish kept (no fuel carried)');
    expect(rawKeptWhy(d, { ok: false, reason: 'no_furnace_near', cooked: {}, fuel: {}, ticks: 0 })).toBe('no furnace or smoker within 32 blocks');
    expect(rawKeptWhy({ ...d, inventory: { slots: [st('cooked_salmon', 2)] } }, undefined)).toBeUndefined();
  });
});

// ---- 4: the cocoa replant -------------------------------------------------------------------------------------------

describe('RF27 4: cocoa planted again after the pickup walk', () => {
  const FEET = -60;
  const key = (p: Vec3) => `${p.x},${p.y},${p.z}`;

  it.each([
    ['7 blocks off', { x: 7.5, y: FEET, z: 0.5 }],
    // (BDS: the walk ended with the head in a pod's cell: "in body")
    ['in a pod\'s cell', { x: 1.5, y: FEET, z: 0.5 }],
  ])('the pickup walk ends %s: each pod is planted again from within reach and not from its cell; the end line counts by crop', async (_w, endAt) => {
    const blocks = new Map<string, BlockInfo>();
    const set = (p: Vec3, name: string, states: Record<string, unknown> = {}) => blocks.set(key(p), blockInfoOf(name, states));
    const blockAt = (p: Vec3): BlockInfo => blocks.get(key(p)) ?? blockInfoOf(p.y < FEET ? 'grass_block' : 'air');
    // a jungle log 3 high, three ripe pods on three sides; a wart on soul sand by it
    for (let y = FEET; y <= FEET + 2; y++) set({ x: 0, y, z: 0 }, 'jungle_log');
    set({ x: 1, y: FEET + 1, z: 0 }, 'cocoa', { age: 2, direction: 1 });
    set({ x: 0, y: FEET + 1, z: 1 }, 'cocoa', { age: 2, direction: 2 });
    set({ x: -1, y: FEET + 2, z: 0 }, 'cocoa', { age: 2, direction: 3 });
    set({ x: 1, y: FEET - 1, z: 2 }, 'soul_sand');
    set({ x: 1, y: FEET, z: 2 }, 'nether_wart', { age: 3 });
    const inv = {
      slots: new Array<ItemStack | null>(36).fill(null),
      freeSlots() {
        return this.slots.map((s, i) => (s ? -1 : i)).filter((i) => i >= 0);
      },
      count(n: string) {
        return this.slots.reduce((a, s) => a + (s?.name === n ? s.count : 0), 0);
      },
      add(n: string, c: number) {
        const i = this.slots.findIndex((s) => s?.name === n);
        if (i >= 0) this.slots[i] = st(n, this.slots[i]!.count + c);
        else this.slots[this.slots.indexOf(null)] = st(n, c);
      },
      take(n: string) {
        const i = this.slots.findIndex((s) => s?.name === n);
        if (i < 0) return false;
        this.slots[i] = this.slots[i]!.count > 1 ? st(n, this.slots[i]!.count - 1) : null;
        return true;
      },
    };
    let pos: Vec3 = { x: 3.5, y: FEET, z: 0.5 };
    const lying: [string, number][] = [];
    const walks: string[] = [];
    const deps: ExtraDeps = {
      skills: {
        goto: (g) => {
          if (g.type === 'getToBlock') {
            walks.push(`${g.p.x} ${g.p.y} ${g.p.z}`);
            pos = { x: g.p.x + 2.5, y: FEET, z: g.p.z + 0.5 };
          }
          return Promise.resolve({ ok: true });
        },
        dig: (p) => {
          const b = blockAt(p);
          set(p, 'air');
          if (b.name === 'cocoa') lying.push(['cocoa_beans', 3]);
          if (b.name === 'nether_wart') lying.push(['nether_wart', 2]);
          return Promise.resolve({ ok: true, block: b.name, ticks: 1 });
        },
        // the place checks the reach as place.ts does: the block clicked within 5 of the eye
        place: (p, o) => {
          const eye = { x: pos.x, y: pos.y + EYE_HEIGHT, z: pos.z };
          if (closestDistance(eye, supportOf(p, o!.face!)) > 5) return Promise.resolve({ ok: false, reason: 'out_of_reach' });
          if (bodyIn(pos, p)) return Promise.resolve({ ok: false, reason: 'in_body' });
          if (!inv.take(String(o?.item))) return Promise.resolve({ ok: false, reason: 'no_item' });
          set(p, o?.item === 'cocoa_beans' ? 'cocoa' : 'nether_wart', { age: 0 });
          return Promise.resolve({ ok: true, ticks: 1 });
        },
        // the pickup walk: the last drop lay 7 blocks east of the log
        collect: () => {
          for (const [n, c] of lying.splice(0)) inv.add(n, c);
          pos = { ...endAt };
          return Promise.resolve({ ok: true, gained: {}, pickedUp: 1, skipped: 0, ticks: 0, corrections: 0 });
        },
      },
      click: () => Promise.resolve({ ok: false, reason: 'rejected' }),
      world: {
        blockAt,
        find: (pred) => [...blocks].map(([k, b]) => [k.split(',').map(Number), b] as const).filter(([[x, y, z], b]) => pred(b, { x: x!, y: y!, z: z! })).map(([[x, y, z]]) => ({ x: x!, y: y!, z: z! })),
        inventory: inv,
      },
      position: () => pos,
      waitTicks: () => Promise.resolve(),
    };
    const x = new ExtraCrops(deps);
    expect(await x.pass({ centers: [{ x: 0, y: FEET, z: 0 }], radius: 8, go: () => true, minFree: 1 })).toBe('done');
    for (const p of [
      { x: 1, y: FEET + 1, z: 0 },
      { x: 0, y: FEET + 1, z: 1 },
      { x: -1, y: FEET + 2, z: 0 },
    ])
      expect(blockAt(p)).toMatchObject({ name: 'cocoa', states: { age: 0 } });
    expect(blockAt({ x: 1, y: FEET, z: 2 }).name).toBe('nether_wart');
    expect(walks.length).toBeGreaterThan(0); // walked back to the log
    expect(x.stats.replant).toEqual({ cocoa: { tried: 3, done: 3 }, nether_wart: { tried: 1, done: 1 } });
    expect(extraDone(x.stats)).toBe('other crops: 3 cocoa, 1 nether wart; planted again 3 of 3 cocoa, 1 of 1 nether wart; 11 items picked up (9 cocoa_beans, 2 nether_wart)');
  });

  it('the end line names the plantings not done and why (the Realm: "3 planted again" for 1 cocoa and 2 wart)', () => {
    const s = { harvested: { cocoa: 3, nether_wart: 2 }, replanted: 3, replant: { cocoa: { tried: 3, done: 1 }, nether_wart: { tried: 2, done: 2 } }, notPlanted: { 'out of reach': 2 }, failed: 0, items: {} };
    expect(extraDone(s)).toBe('other crops: 3 cocoa, 2 nether wart; planted again 1 of 3 cocoa, 2 of 2 nether wart (2 not: out of reach)');
    expect(extraDone({ ...s, notPlanted: { 'out of reach': 1, 'no cocoa_beans carried': 1 } })).toMatch(/\(2 not: 1 out of reach, 1 no cocoa_beans carried\)$/);
  });
});

// ---- 5: the status words ------------------------------------------------------------------------------------------

describe('RF27 5: !fish status', () => {
  it('`fish: 2/5 catches`: the progress without the process name; the process line keeps it', () => {
    const job = new FishJob({ n: 5 });
    expect(job.progress()).toBe('0/5 catches');
    expect(job.line()).toBe('fish 0/5 catches');
    expect(new FishJob({ ms: 5 * 60_000 }).progress()).toBe('0 of 5 min: 0 catches');
  });
});
