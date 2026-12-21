// Track FD1 on BDS (docs/farming.md "Other crops", docs/food.md "Fishing"): a full bot (the afk task, as the CLI wires it).
//   FD1_CASE=crops   a garden by a small wheat field: melon and pumpkin stems that grew their fruit on the server (random
//                    ticks raised for a moment), sugar cane by water 3 tall, ripe sweet berry bushes, cocoa pods on a
//                    jungle log, nether wart on soul sand. `!farm 12`: everything ripe harvested and planted again, the
//                    stems, the cane's bottom blocks and the bushes left; the server's blocks and counts checked
//   FD1_CASE=fish    a pool by the bot and a Mending rod: `!fish FD1_FISH_N` (default 5): the catches, the time a catch
//   FD1_CASE=chore   no food carried, nothing to hunt, a rod, the pool: the food chore says it fishes instead and fishes
// Several cases: FD1_CASE=crops,fish,chore. Lines to FD1_OUT. Run one file a hold on the PC (docs/testing.md):
//   BDS_E2E=1 CRAFT_BDS_PORT=19186 CRAFT_BDS_CONTAINER=bds-farm FD1_CASE=crops pnpm exec vitest run --project e2e test/e2e/fd1-crops-fish.test.ts
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/world/types.ts';
import { service } from '../../src/core/services.ts';
import { FISHING } from '../../src/features/fish/fishing.ts';
import type { FishJob } from '../../src/features/fish/job.ts';
import { clearArea, craftCmd, E2E, FEET_Y, prepareServer, privateArea, sleep, startCraftBot, teleport, truthLoaded, until, type CraftBot } from './craft-truth.ts';

/** The fishing that ended last. */
const fished = (task: object): FishJob | undefined => {
  const f = service(task, FISHING);
  return f?.busy ? undefined : f?.job;
};

const F = FEET_Y;
const CASES = new Set((process.env.FD1_CASE ?? '').split(',').filter((s) => s !== ''));
const FISH_N = Number(process.env.FD1_FISH_N ?? 5);
const OUT = process.env.FD1_OUT;

describe.skipIf(!E2E || CASES.size === 0)('@bds FD1: other crops and fishing', () => {
  const area = privateArea();
  const cx = area.x;
  const cz = area.z;
  const feet = { x: cx + 0.5, y: F, z: cz + 0.5 };
  const notes: string[] = [];
  let bot: CraftBot | undefined;
  const note = (line: string): void => {
    notes.push(line);
    console.log(line);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${line}\n`);
  };
  const world = (b: CraftBot) => b.built.mobility!.world;
  const inv = (b: CraftBot) => world(b).inventory;
  const at = (b: CraftBot, p: Vec3) => world(b).blockAt(p);
  const cmd = (...w: (string | number)[]) => craftCmd(...w.map(String));
  const setb = (p: Vec3, name: string, states?: string) => cmd('setblock', p.x, p.y, p.z, name, ...(states ? [states] : []));
  const typeAt = async (b: CraftBot, p: Vec3): Promise<string> => (await b.truth.block(p)).typeId.replace(/^minecraft:/, '');
  /** An item into hotbar slot `slot` with these enchantments, the hand back to slot 8 (xp-sources.test.ts's helper). */
  const item = async (b: CraftBot, slot: number, name: string, damage: number, enchants: readonly (readonly [string, number])[]): Promise<void> => {
    b.task.pve!.hotbar.select(slot);
    await b.built.mobility!.loop.waitTicks(4);
    await b.truth.ok('setslot', [b.name, slot, name, 1, damage]);
    await until(() => (inv(b).slots[slot]?.name === name ? true : undefined), 5000, `the ${name} in slot ${slot}`);
    for (const [e, l] of enchants) {
      await cmd('enchant', b.name, e, l);
      await sleep(300);
    }
    if (enchants.length) await until(() => ((inv(b).slots[slot]?.enchants ?? []).length >= enchants.length ? true : undefined), 5000, `the enchantments on the ${name}`);
    b.task.pve!.hotbar.select(8);
    await b.built.mobility!.loop.waitTicks(10);
  };
  /** The bite (cast to the server's fish_hook_hook) and catch (cast to the item carried) times of a fishing job. */
  const statLine = (j: FishJob | undefined): string => {
    if (!j) return 'no fishing job';
    const s = j.stats;
    const avg = (l: number[]) => (l.length ? (l.reduce((a, x) => a + x, 0) / l.length / 1000).toFixed(1) : '-');
    return `${s.casts} casts, ${s.bites} bites, ${j.catches} catches; bite after ${s.biteMs.map((x) => (x / 1000).toFixed(1)).join('/')} s (mean ${avg(s.biteMs)}); cast to catch carried ${s.catchMs.map((x) => (x / 1000).toFixed(1)).join('/')} s (mean ${avg(s.catchMs)}); mended ${s.mended}`;
  };
  const counts = async (b: CraftBot): Promise<Record<string, number>> => (await b.truth.craftinv(b.name)).counts;
  const ground = async (b: CraftBot): Promise<void> => {
    await clearArea(b.truth, { x: cx, z: cz }, 14, 8).catch(() => undefined);
    await truthLoaded(b.truth, 'fill', [cx - 14, F - 3, cz - 14, cx + 14, F - 2, cz + 14, 'dirt']).catch(() => undefined);
    await truthLoaded(b.truth, 'fill', [cx - 14, F - 1, cz - 14, cx + 14, F - 1, cz + 14, 'grass_block']).catch(() => undefined);
  };

  beforeAll(async () => {
    await prepareServer();
    const b = await startCraftBot('Fd');
    bot = b;
    b.settings.set('autoUnload', false);
    b.settings.set('autoFood', false);
    b.settings.set('autoMend', false);
    await teleport(b, feet);
    await ground(b);
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await cmd('gamerule', 'randomtickspeed', 1).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await ground(bot);
      await bot.stop();
    }
    console.log(`[fd1 e2e] area cell ${area.cell} (${cx}, ${cz})\n  ${notes.join('\n  ')}`);
  }, 120_000);

  it.skipIf(!CASES.has('crops'))('crops: a garden of each new crop harvested and planted again by !farm', async () => {
    const b = bot!;
    await b.truth.ok('clear', [b.name]);
    // the stems: two melons, one pumpkin, on wet farmland, grown 7; their fruit grown by the server
    const stems: { p: Vec3; kind: 'melon' | 'pumpkin' }[] = [
      { p: { x: cx + 5, y: F, z: cz - 5 }, kind: 'melon' },
      { p: { x: cx + 5, y: F, z: cz - 1 }, kind: 'melon' },
      { p: { x: cx + 5, y: F, z: cz + 3 }, kind: 'pumpkin' },
    ];
    for (const s of stems) {
      await setb({ ...s.p, y: F - 1 }, 'farmland', '["moisturized_amount"=7]');
      await setb(s.p, `${s.kind}_stem`, '["growth"=7]');
    }
    const fruitName = (k: string) => (k === 'melon' ? 'melon_block' : 'pumpkin');
    const D4 = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const;
    const fruitOf = (s: { p: Vec3; kind: string }): Vec3 | undefined => {
      for (const [dx, dz] of D4) {
        const q = { x: s.p.x + dx, y: F, z: s.p.z + dz };
        if (at(b, q)?.name === fruitName(s.kind)) return q;
      }
      return undefined;
    };
    await cmd('gamerule', 'randomtickspeed', 400);
    const t0 = Date.now();
    try {
      await until(() => (stems.every((s) => fruitOf(s)) ? true : undefined), 90_000, 'a fruit on every stem');
    } finally {
      await cmd('gamerule', 'randomtickspeed', 1);
    }
    const fruits = stems.map((s) => fruitOf(s)!);
    // the stem's facing_direction as BDS sets it when the fruit grows (skills/farm/extra.ts STEM_DIR)
    for (const [i, s] of stems.entries()) {
      const st = at(b, s.p)!;
      note(`crops: ${s.kind} stem at +${s.p.x - cx} +${s.p.z - cz}: fruit at ${fruits[i]!.x - s.p.x} ${fruits[i]!.z - s.p.z} off, the stem ${st.name} facing_direction ${String(st.states.facing_direction)} growth ${String(st.states.growth)}`);
    }
    note(`crops: the fruit grew in ${((Date.now() - t0) / 1000).toFixed(1)} s at randomtickspeed 400`);
    // a small wheat field (8 ripe round a water cell)
    await cmd('fill', cx - 1, F - 1, cz + 4, cx + 1, F - 1, cz + 6, 'farmland', '["moisturized_amount"=7]');
    await setb({ x: cx, y: F - 1, z: cz + 5 }, 'water');
    for (let x = cx - 1; x <= cx + 1; x++) for (let z = cz + 4; z <= cz + 6; z++) if (x !== cx || z !== cz + 5) await setb({ x, y: F, z }, 'wheat', '["growth"=7]');
    // sugar cane: three columns 3 tall and one 1 tall on grass by a water trench
    await cmd('fill', cx - 7, F - 1, cz - 4, cx - 7, F - 1, cz, 'water');
    const canes = [cz - 4, cz - 3, cz - 2].map((z) => ({ x: cx - 6, y: F, z }));
    for (const c of canes) await cmd('fill', c.x, F, c.z, c.x, F + 2, c.z, 'reeds');
    const shortCane = { x: cx - 6, y: F, z: cz };
    await setb(shortCane, 'reeds');
    // sweet berry bushes: three ripe (growth 3), one not
    const bushes = [cx - 3, cx - 2, cx - 1].map((x) => ({ x, y: F, z: cz - 8 }));
    for (const p of bushes) await setb(p, 'sweet_berry_bush', '["growth"=3]');
    const youngBush = { x: cx, y: F, z: cz - 8 };
    await setb(youngBush, 'sweet_berry_bush', '["growth"=1]');
    // cocoa: a jungle log column, three ripe pods (age 2) on three sides
    const log = { x: cx + 2, y: F, z: cz - 9 };
    await cmd('fill', log.x, F, log.z, log.x, F + 2, log.z, 'jungle_log');
    const pods: { p: Vec3; dir: number }[] = [
      { p: { x: log.x + 1, y: F + 1, z: log.z }, dir: 1 },
      { p: { x: log.x, y: F + 1, z: log.z + 1 }, dir: 2 },
      { p: { x: log.x - 1, y: F + 2, z: log.z }, dir: 3 },
    ];
    for (const d of pods) await setb(d.p, 'cocoa', `["age"=2,"direction"=${d.dir}]`);
    // nether wart: two ripe (age 3) and one young on soul sand
    const warts = [cx - 3, cx - 2].map((x) => ({ x, y: F, z: cz + 8 }));
    const youngWart = { x: cx - 1, y: F, z: cz + 8 };
    for (const p of [...warts, youngWart]) await setb({ ...p, y: F - 1 }, 'soul_sand');
    for (const p of warts) await setb(p, 'nether_wart', '["age"=3]');
    await setb(youngWart, 'nether_wart', '["age"=1]');
    await until(() => (at(b, warts[1]!)?.name === 'nether_wart' && at(b, pods[2]!.p)?.name === 'cocoa' ? true : undefined), 10_000, 'the garden in the model');
    for (const d of pods) {
      const st = at(b, d.p)!;
      note(`crops: pod at ${d.p.x - log.x} ${d.p.y - F} ${d.p.z - log.z} from the log: set with direction ${d.dir}, the model reads ${st.name} direction ${String(st.states.direction)} age ${String(st.states.age)}`);
    }

    await teleport(b, feet);
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t1 = Date.now();
    await b.command('!farm 12');
    const end = await b.reply((s) => /^farm: (done|stopped|failed|gave up)/.test(s.replace(/§./g, '')), from, 300_000);
    const secs = (Date.now() - t1) / 1000;
    note(`crops: !farm 12 took ${secs.toFixed(1)} s: ${end.replace(/§./g, '')}`);
    for (const s of b.said.slice(from)) note(`crops:   said ${s.replace(/§./g, '').slice(0, 300)}`);
    for (const l of b.logs.slice(logFrom).filter((x) => /farm: (other|no farmland|inventory)|extra|cocoa|berr/.test(x)).slice(0, 20)) note(`crops:   log ${l.slice(0, 240)}`);
    await sleep(1500);
    const c = await counts(b);
    note(`crops: carried after: ${Object.entries(c).map(([k, v]) => `${v} ${k}`).join(', ')}`);
    // the server's blocks: stems, cane bottoms and bushes stand; fruit gone; pods and warts planted again
    for (const s of stems) expect(await typeAt(b, s.p)).toBe(`${s.kind}_stem`);
    for (const q of fruits) expect(await typeAt(b, q)).toBe('air');
    for (const q of canes) {
      expect(await typeAt(b, q)).toBe('reeds');
      expect(await typeAt(b, { ...q, y: F + 1 })).toBe('air');
    }
    expect(await typeAt(b, shortCane)).toBe('reeds');
    for (const q of [...bushes, youngBush]) expect(await typeAt(b, q)).toBe('sweet_berry_bush');
    for (const q of bushes) expect(Number(at(b, q)?.states.growth)).toBeLessThan(3);
    for (const d of pods) {
      expect(await typeAt(b, d.p)).toBe('cocoa');
      const st = at(b, d.p)!;
      note(`crops: pod planted again at ${d.p.x - log.x} ${d.p.y - F} ${d.p.z - log.z} from the log: direction ${String(st.states.direction)} age ${String(st.states.age)}`);
    }
    for (const q of [...warts, youngWart]) expect(await typeAt(b, q)).toBe('nether_wart');
    for (const q of warts) expect(Number(at(b, q)?.states.age)).toBe(0);
    expect(Number(at(b, youngWart)?.states.age)).toBe(1);
    expect(c.melon_slice ?? 0).toBeGreaterThanOrEqual(2 * 3);
    expect(c.pumpkin ?? 0).toBe(1);
    expect(c.sugar_cane ?? 0).toBeGreaterThanOrEqual(6);
    expect(c.sweet_berries ?? 0).toBeGreaterThanOrEqual(3);
    expect(c.nether_wart ?? 0).toBeGreaterThanOrEqual(2);
    expect(c.wheat ?? 0).toBeGreaterThanOrEqual(8);
    expect(end.replace(/§./g, '')).toMatch(/^farm: done/);
  }, 600_000);

  const pool = { x0: cx + 3, x1: cx + 9, z0: cz - 3, z1: cz + 3 };
  const fillPool = async (b: CraftBot): Promise<void> => {
    await truthLoaded(b.truth, 'fill', [pool.x0, F - 3, pool.z0, pool.x1, F - 1, pool.z1, 'water']);
    await until(() => (at(b, { x: pool.x0 + 3, y: F - 1, z: cz })?.name.includes('water') ? true : undefined), 10_000, 'the pool in the model');
  };

  it.skipIf(!CASES.has('fish'))('fish: !fish n at the pool with a Mending rod: the catches and the time a catch', async () => {
    const b = bot!;
    await ground(b);
    await b.truth.ok('clear', [b.name]);
    await teleport(b, feet);
    await fillPool(b);
    await item(b, 5, 'fishing_rod', 40, [['mending', 1]]);
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command(`!fish ${FISH_N}`);
    const start = await b.reply((s) => /^(fishing|fish:)/.test(s.replace(/§./g, '')), from, 15_000);
    note(`fish: ${start.replace(/§./g, '')}`);
    await until(() => (fished(b.task) ? true : undefined), FISH_N * 120_000, 'the fishing to end');
    const end = fished(b.task)!.endLine();
    note(`fish: ${end} (${((Date.now() - t0) / 1000).toFixed(1)} s with the walk)`);
    note(`fish: ${statLine(fished(b.task))}`);
    for (const l of b.logs.slice(logFrom).filter((x) => x.includes('fish')).slice(0, 40)) note(`fish:   log ${l.slice(0, 240)}`);
    const c = await counts(b);
    note(`fish: carried after: ${Object.entries(c).map(([k, v]) => `${v} ${k}`).join(', ')}`);
    expect(end).toMatch(new RegExp(`^fish: done: ${FISH_N} catches in `));
    // everything carried but the rod it fished with (a rod can be caught too)
    expect(Object.values(c).reduce((a, n) => a + n, 0) - 1).toBeGreaterThanOrEqual(FISH_N);
  }, FISH_N * 120_000 + 120_000);

  it.skipIf(!CASES.has('chore'))('chore: nothing to hunt, a rod and the pool: the food chore fishes instead', async () => {
    const b = bot!;
    await ground(b);
    await b.truth.ok('clear', [b.name]);
    await teleport(b, feet);
    await fillPool(b);
    await cmd('time', 'set', 1000); // (the fishing must be done by the hunt's back-by time, 11000)
    await item(b, 5, 'fishing_rod', 40, [['mending', 1]]);
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    // no animal to hunt round the pool (earlier runs on this server may have left some)
    await cmd('kill', `@e[type=!player,x=${cx},y=${F},z=${cz},r=80]`).catch(() => undefined);
    await sleep(1000);
    b.settings.set('autoFood', true);
    try {
      // (the chore's line is said at its own level: the log has it whatever the chat's verbosity)
      const said = await until(() => b.logs.slice(logFrom).find((l) => l.includes('fishing instead')), 90_000, 'the chore choosing to fish');
      note(`chore: after ${((Date.now() - t0) / 1000).toFixed(1)} s: ${said.replace(/^.*food chore: /, '')}`);
      const done = await until(() => b.logs.slice(logFrom).find((l) => l.includes('food chore: done')), 420_000, 'the chore done');
      note(`chore: ${done.replace(/^.*food chore: /, '')} (${((Date.now() - t0) / 60_000).toFixed(1)} min)`);
      note(`chore: ${statLine(fished(b.task))}`);
    } finally {
      b.settings.set('autoFood', false);
      await cmd('time', 'set', 'noon');
      for (const l of b.logs.slice(logFrom).filter((x) => /food|fish/.test(x)).slice(0, 30)) note(`chore:   log ${l.slice(0, 240)}`);
      for (const l of b.said.slice(from).slice(0, 10)) note(`chore:   said ${l.replace(/§./g, '').slice(0, 240)}`);
    }
    const c = await counts(b);
    note(`chore: carried after: ${Object.entries(c).map(([k, v]) => `${v} ${k}`).join(', ')}`);
    const fish = ['cod', 'salmon', 'cooked_cod', 'cooked_salmon', 'tropical_fish', 'pufferfish'].reduce((a, k) => a + (c[k] ?? 0), 0);
    expect(fish).toBeGreaterThanOrEqual(1);
  }, 600_000);
});
