// Track RF27: the faults of Realm check 27 (docs/food.md "Fishing", docs/farming.md "Other crops").
//   - 3: the raw fish no furnace near cooks: said in one line, cooked by the food chore the next time it is at home
//   - 4: the cocoa planted again after the pickup walk took the bot out of reach (or into a pod's cell); the end line
//     counts by crop
import { describe, expect, it } from 'vitest';
import { RuntimeSettings } from '../../src/config/settings.ts';
import { EYE_HEIGHT } from '../../src/skills/dig/look.ts';
import { bodyIn, ExtraCrops, extraDone, type ExtraDeps } from '../../src/skills/farm/extra.ts';
import { closestDistance } from '../../src/skills/place/place.ts';
import { supportOf } from '../../src/skills/place/face.ts';
import { blockInfoOf } from '../../src/skills/terrain/shapes.ts';
import { FoodChore, FoodJob, keptLine, rawKeptWhy, type FoodDeps, type FoodFisher } from '../../src/tasks/process/food.ts';
import { ProcessManager } from '../../src/tasks/process/manager.ts';
import type { BlockInfo, ItemStack, Vec3 } from '../../src/world/types.ts';

const st = (name: string, count: number): ItemStack => ({ name, networkId: 1, count, metadata: 0 });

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
