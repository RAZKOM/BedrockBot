// Food v2 on bds-food (difficulty easy; docs/dev/food.md "Breeding"): breeding on the real afk task.
//   1. the breeding chore does not run while `autoBreed` is off (chorePen set, wheat carried, 2 cows in the pen);
//   2. `!breed cow 1` with 2 adult cows in a fenced pen and wheat in the inventory: a calf within 10 s
//      (truth `herd` shows baby: true), 2 wheat used, the bot's tracker saw both parents in love;
//   3. `autoBreed on`: the chore walks into the chorePen and breeds 2 more cows there (a second calf).
//   3b. (Track RF6) from 25 blocks west of the pen: `!breed pig 1` (no carrots) and `!breed sheep 1` (none) are refused
//      before anything starts; `!breed cow 1` with 2 ready cows in the pen (more than 16 blocks off) breeds them there.
//   4. (BREED_REPEAT=N, off by default) the benchmark's breed job N times, each in a fresh spot: a 7 x 7 fence ring with
//      no gate, 4 mobs of BREED_KIND (cow) spawned inside at its corners the way the benchmark does (BREED_SPAWN=spawn: the
//      Script API's spawnEntity, a baby about 1 time in 20; `adult`: all grown; `baby1`: 3 adults and 1 baby), the bot
//      in the middle with 16 of the kind's food, then `!breed <kind> BREED_PAIRS` (2). Each run is one row (BREED_OUT, a
//      jsonl file): the end line, the time, the server's herd before and after (truth `herd`, baby flags), every feed
//      (the mob, its result, the food in the bot's inventory before and after, love mode as the bot saw it then and
//      whether the server's `inlove` flag came at all), the food used (truth), and the bot's view of each mob at the end.
//      Run it alone: `-t repeat`.
// Needs BDS_E2E=1 and bds-food with the truth pack (`node scripts/bds.mjs --profile food up` and `... pack`).
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RuntimeSettings } from '../../src/config/settings.ts';
import { foodControllerOf, foodExtrasOf } from '../../src/chat/commands-food.ts';
import type { Logger } from '../../src/log.ts';
import { entityFeet } from '../../src/skills/combat/hostiles.ts';
import { breedFoodOf } from '../../src/skills/food/breed.ts';
import type { EntityInfo } from '../../src/world/types.ts';
import { centre, clearArea, E2E, FEET_Y, foodCmd, hdist, prepareServer, privateArea, sleep, startFoodBot, teleport, truthLoaded, until, type FoodBot } from './food-truth.ts';

const REPEAT = Number(process.env.BREED_REPEAT ?? 0);
const REPEAT_KIND = process.env.BREED_KIND ?? 'cow';
const REPEAT_PAIRS = Number(process.env.BREED_PAIRS ?? 2);
const REPEAT_SPAWN = process.env.BREED_SPAWN ?? 'spawn';
const REPEAT_OUT = process.env.BREED_OUT;

describe.skipIf(!E2E)('food v2: breeding (Track AF)', () => {
  let bot: FoodBot | undefined;
  const area = privateArea();
  const HOME = { x: area.x, y: FEET_Y, z: area.z };
  /** The pen: 7 x 7 from (HOME.x + 8, HOME.z - 3), gate in the middle of its north side. */
  const PEN = { x: HOME.x + 8, y: FEET_Y, z: HOME.z - 3 };
  const PEN_MID = { x: PEN.x + 3, y: FEET_Y, z: PEN.z + 3 };
  const measurements: string[] = [];
  const note = (s: string) => {
    console.log(s);
    measurements.push(s);
  };
  const summonAdults = async (at: { x: number; z: number }, n: number) => {
    for (let i = 0; i < n; i++) await foodCmd('summon', 'cow', String(at.x + (i % 2) + 0.5), String(FEET_Y), String(at.z + Math.floor(i / 2) + 0.5), '0', '0', 'minecraft:ageable_grow_up');
  };
  const cows = async () => (await bot!.truth.ok<{ mobs: { baby: boolean; typeId: string; location: { x: number; z: number } }[] }>('herd', [PEN_MID.x + 0.5, FEET_Y, PEN_MID.z + 0.5, 12])).mobs.filter((m) => m.typeId === 'minecraft:cow');

  beforeAll(async () => {
    await prepareServer();
    const settings = new RuntimeSettings();
    settings.applyStartup('autoFood', false);
    bot = await startFoodBot('Breed', { home: HOME }, { settings });
    await teleport(bot, centre(HOME));
    await bot.truth.clearAround(centre(HOME), 64);
    await clearArea(bot.truth, HOME, 24, 6);
    await bot.truth.ok('clear', [bot.name]);
    await bot.truth.ok('give', [bot.name, 'wheat', 16]);
    await bot.truth.ok('setfood', [bot.name, 20, 20]);
    await bot.truth.setHealth(bot.name, 20);
    const inv = bot.built.mobility!.world.inventory;
    await until(() => (inv.count('wheat') === 16 ? true : undefined), 5_000, 'wheat in the model');
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await bot.truth.cleanup().catch(() => undefined);
      await bot.truth.clearAround(centre(HOME), 64).catch(() => undefined);
      await clearArea(bot.truth, HOME, 24, 6).catch(() => undefined);
      await bot.stop();
    }
    console.log(`measurements (area cell ${area.cell}):\n  ${measurements.join('\n  ')}`);
  }, 120_000);

  it('the breeding chore does not run while autoBreed is off', async () => {
    const b = bot!;
    const ctl = foodControllerOf(b.task)!;
    await truthLoaded(b.truth, 'pen', [PEN.x, PEN.y, PEN.z, 7, 7]);
    await summonAdults({ x: PEN.x + 2, z: PEN.z + 2 }, 2);
    const w = b.built.mobility!.world;
    await until(() => ([...w.entities.values()].filter((e) => e.type === 'minecraft:cow').length >= 2 ? true : undefined), 15_000, '2 cows tracked');
    let n = b.said.length;
    await b.command(`!set chorePen ${PEN_MID.x} ${PEN_MID.y} ${PEN_MID.z}`);
    const set = await b.reply((s) => s.startsWith('chorePen'), n);
    expect(set).toMatch(new RegExp(`^chorePen = ${PEN_MID.x} ${PEN_MID.y} ${PEN_MID.z}`));
    expect(b.settings.get('autoBreed')).toBe(false);
    // the pen is detected around the chorePen block
    const ext = foodExtrasOf(ctl)!;
    const pen = ext.pens.penAt({ x: PEN_MID.x + 0.5, y: FEET_Y, z: PEN_MID.z + 0.5 });
    expect(pen, 'the truth pen is a pen').toBeDefined();
    note(`pen detected: ${JSON.stringify(pen)}`);
    let sawBreed = false;
    const t0 = Date.now();
    while (Date.now() - t0 < 8000) {
      if (ctl.breedChore?.running || b.processes.stack().some((e) => e.name === 'breed')) sawBreed = true;
      await sleep(100);
    }
    expect(sawBreed, 'no breeding chore with autoBreed off').toBe(false);
    expect(ctl.breedChore!.stats.started).toBe(0);
    expect(ctl.breedChore!.stats.checks).toBe(0);
    expect(w.inventory.count('wheat')).toBe(16);
    expect((await cows()).filter((c) => c.baby).length).toBe(0);
    n = b.said.length;
    await b.command('!food status');
    note(`!food status: ${await b.reply((s) => s.startsWith('food:'), n)}`);
  }, 60_000);

  it('!breed cow 1: two adult cows in a pen and wheat -> a calf within 10 s', async () => {
    const b = bot!;
    const w = b.built.mobility!.world;
    const ctl = foodControllerOf(b.task)!;
    const ext = foodExtrasOf(ctl)!;
    const loveSeen = new Set<bigint>();
    const off = b.built.mobility!.loop.onBeforeStep(() => {
      for (const rid of ext.babies.inLove) loveSeen.add(rid);
    });
    const n0 = b.said.length;
    const t0 = Date.now();
    await b.command('!breed cow 1');
    const start = await b.reply((s) => s.startsWith('breeding') || s.startsWith('breed:'), n0);
    expect(start).toBe('breeding 1 cow pair');
    // the second feed: the wheat count drops to 14
    const tFed = await until(() => (w.inventory.count('wheat') <= 14 ? Date.now() : undefined), 60_000, 'both cows fed', 50);
    const tCalf = await until(async () => ((await cows()).some((c) => c.baby) ? Date.now() : undefined), 10_000, 'a calf (truth herd baby: true) within 10 s of the second feed', 250);
    const done = await b.reply((s) => s.startsWith('breed:'), n0, 30_000);
    off();
    const herd = await cows();
    const inv = await b.truth.counts(b.name);
    note(
      `!breed cow 1: "${start}" -> "${done}"; both fed ${((tFed - t0) / 1000).toFixed(1)} s after the command, calf ${((tCalf - tFed) / 1000).toFixed(1)} s after the second feed ` +
        `(${((tCalf - t0) / 1000).toFixed(1)} s total); truth herd ${herd.filter((c) => !c.baby).length} adults + ${herd.filter((c) => c.baby).length} calf; wheat ${inv.wheat ?? 0}; inlove flags seen on ${loveSeen.size} mobs; ` +
        `breeder ${JSON.stringify(ext.breeder.totals)}`,
    );
    expect(done).toMatch(/^breed: fed 1\/1 cow pair, 1 baby/);
    expect(herd.filter((c) => c.baby).length).toBe(1);
    expect(herd.filter((c) => !c.baby).length).toBe(2);
    expect(inv.wheat).toBe(14);
    expect(loveSeen.size, 'the inlove actor flag of both parents').toBeGreaterThanOrEqual(2);
    // the bot walked out of the pen and closed the gate behind it
    const gate = await b.truth.ok<{ typeId: string; states: Record<string, unknown> }>('block', [PEN.x + 3, FEET_Y, PEN.z]);
    note(`gate after !breed: ${gate.typeId} open_bit ${String(gate.states.open_bit)}`);
    expect(gate.states.open_bit).toBe(false);
    // the bot's own tracker marks the calf as a baby too
    expect([...w.entities.values()].filter((e) => e.type === 'minecraft:cow' && ext.babies.isBaby(e.runtimeId)).length).toBe(1);
  }, 120_000);

  it('autoBreed on: the chore breeds the chorePen when it holds fewer than 8 adults', async () => {
    const b = bot!;
    const ctl = foodControllerOf(b.task)!;
    await summonAdults({ x: PEN.x + 4, z: PEN.z + 4 }, 2);
    const w = b.built.mobility!.world;
    await until(() => ([...w.entities.values()].filter((e) => e.type === 'minecraft:cow').length >= 5 ? true : undefined), 15_000, '5 cows tracked');
    await teleport(b, centre(HOME));
    await sleep(1500);
    const n = b.said.length;
    const t0 = Date.now();
    await b.command('!set autoBreed on');
    await b.reply((s) => s.startsWith('autoBreed'), n);
    const started = await until(() => (ctl.breedChore!.running ? Date.now() : undefined), 15_000, 'breeding chore started', 100);
    expect(b.processes.active?.name).toBe('breed');
    expect(b.processes.active?.kind).toBe('auto');
    await until(() => (!ctl.breedChore!.running ? true : undefined), 90_000, 'breeding chore done', 250);
    const last = ctl.breedChore!.last;
    const herd = await cows();
    note(`auto breed: started ${started - t0} ms after !set autoBreed on; result ${JSON.stringify(last)} ${ctl.breedChore!.lastWhy}; truth herd ${herd.filter((c) => !c.baby).length} adults + ${herd.filter((c) => c.baby).length} calves; wheat ${w.inventory.count('wheat')}`);
    expect(last?.pairs).toBe(1);
    expect(herd.filter((c) => c.baby).length).toBe(2);
    const gate = await b.truth.ok<{ states: Record<string, unknown> }>('block', [PEN.x + 3, FEET_Y, PEN.z]);
    expect(gate.states.open_bit, 'the gate is closed behind the bot').toBe(false);
    // next look in 10 minutes
    expect(ctl.breedChore!.nextTry).toBeGreaterThan(performance.now() + 9 * 60_000);
    const n2 = b.said.length;
    await b.command('!set autoBreed off');
    await b.reply((s) => s.startsWith('autoBreed'), n2);
  }, 180_000);

  it('Track RF6 (W12): `!breed` 25 blocks from the pen checks first and breeds in the known pen; a refusal starts nothing', async () => {
    const b = bot!;
    const w = b.built.mobility!.world;
    await summonAdults({ x: PEN.x + 1, z: PEN.z + 4 }, 2);
    await until(() => ([...w.entities.values()].filter((e) => e.type === 'minecraft:cow').length >= 7 ? true : undefined), 15_000, '7 cows tracked');
    // the bot 25 blocks west of the pen's middle: its cows more than 16 blocks off, the pen (the chorePen) within 48
    const far = { x: PEN_MID.x - 25, y: FEET_Y, z: PEN_MID.z };
    // `!stop` first: after the chore the bot walks home by itself (home is 11 blocks from the pen's middle); the stop's
    // quiet keeps it where it is put (decision 0012 addendum 2026-12-09), and the `!breed` below ends the quiet
    await b.command('!stop');
    await teleport(b, centre(far));
    await sleep(1500);
    expect(hdist(b.built.mobility!.loop.state.pos, PEN_MID), 'the bot stays 25 blocks out').toBeGreaterThan(20);
    const breedSeen = (): boolean => b.processes.stack().some((e) => e.name === 'breed');
    // no food for pigs: refused before anything starts (no `breeding` line, no job)
    let n = b.said.length;
    await b.command('!breed pig 1');
    const pig = await b.reply((s) => s.startsWith('breed'), n);
    note(`!breed pig 1 (no carrots): ${pig}`);
    expect(pig).toBe('breed: no carrot / potato / beetroot for the pigs (2 per pair): hand me 2, or !bring carrot 2 from the chests at home');
    expect(breedSeen()).toBe(false);
    // no sheep anywhere: refused, and it says where it looked
    n = b.said.length;
    await b.command('!breed sheep 1');
    const sheep = await b.reply((s) => s.startsWith('breed'), n);
    note(`!breed sheep 1 (none near): ${sheep}`);
    expect(sheep).toMatch(/^breed: no two sheep ready within 16 blocks of me or in the pen at -?\d+ -?\d+ -?\d+ \(/);
    expect(breedSeen()).toBe(false);
    expect(b.said.slice(n).some((s) => s.startsWith('breeding'))).toBe(false);
    // the live case: two ready cows in the pen, the bot 25 blocks off
    const wheat0 = w.inventory.count('wheat');
    const ext = foodExtrasOf(foodControllerOf(b.task)!)!;
    const me = b.built.mobility!.loop.state.pos;
    const view = [...w.entities.values()].filter((e) => e.type === 'minecraft:cow').map((e) => {
      const f = entityFeet(e);
      return `${e.runtimeId}@${f.x.toFixed(1)},${f.z.toFixed(1)} d${Math.hypot(f.x - me.x, f.z - me.z).toFixed(1)}${ext.babies.isBaby(e.runtimeId) ? ' baby' : ''}${ext.breeder.fedRecently(e.runtimeId) ? ' fed' : ''}`;
    });
    note(`before !breed cow 1: bot ${me.x.toFixed(1)},${me.z.toFixed(1)} (truth ${JSON.stringify((await b.truth.pos(b.name)).location)}); ready within 16: ${ext.breeder.candidates({ kind: 'cow', center: me, radius: 16 }).get('cow')?.length ?? 0}; cows ${view.join('; ')}`);
    n = b.said.length;
    const t0 = Date.now();
    await b.command('!breed cow 1');
    const start = await b.reply((s) => s.startsWith('breeding') || s.startsWith('breed:'), n);
    const done = await b.reply((s) => s.startsWith('breed:'), n, 90_000);
    const herd = await cows();
    note(`!breed cow 1 from ${Math.round(Math.hypot(far.x - PEN_MID.x, far.z - PEN_MID.z))} blocks: "${start}" -> "${done}" in ${((Date.now() - t0) / 1000).toFixed(1)} s; truth herd ${herd.filter((c) => !c.baby).length} adults + ${herd.filter((c) => c.baby).length} calves; wheat ${wheat0} -> ${w.inventory.count('wheat')}`);
    expect(start).toMatch(/^breeding 1 cow pair in the pen at -?\d+ -?\d+ -?\d+$/);
    expect(done).toMatch(/^breed: fed 1\/1 cow pair, 1 baby/);
    expect(w.inventory.count('wheat')).toBe(wheat0 - 2);
  }, 180_000);

  it.runIf(REPEAT > 0)(`repeat: !breed ${REPEAT_KIND} ${REPEAT_PAIRS}, ${REPEAT} runs (${REPEAT_SPAWN})`, async () => {
    const b = bot!;
    const ctl = foodControllerOf(b.task)!;
    const ext = foodExtrasOf(ctl)!;
    const w = b.built.mobility!.world;
    const loop = b.built.mobility!.loop;
    const food = breedFoodOf(REPEAT_KIND)[0]!;
    const foodCount = (): number => breedFoodOf(REPEAT_KIND).reduce((n, f) => n + w.inventory.count(f), 0);
    // the breeder's own lines and its feeds, read through its private members (instrumentation only)
    const internals = ext.breeder as unknown as { log: Logger; feed: (e: EntityInfo, kind: string, cancelled: () => boolean) => Promise<unknown> };
    const lines: { t: number; s: string }[] = [];
    const inner = internals.log;
    const t00 = performance.now();
    const at = (): number => Math.round(performance.now() - t00);
    internals.log = {
      debug: (m, ...r) => inner.debug(m, ...r),
      info: (m, ...r) => {
        if (m.startsWith('breed')) lines.push({ t: at(), s: m });
        inner.info(m, ...r);
      },
      warn: (m, ...r) => {
        lines.push({ t: at(), s: `warn ${m}` });
        inner.warn(m, ...r);
      },
      error: (m, ...r) => inner.error(m, ...r),
    };
    interface Feed {
      rid: string;
      t: number;
      ms: number;
      result: unknown;
      foodBefore: number;
      foodAfter: number;
      loveAtEnd: boolean;
      babyInTracker: boolean;
    }
    let feeds: Feed[] = [];
    const feedOrig = internals.feed.bind(ext.breeder);
    internals.feed = async (e, kind, cancelled) => {
      const f: Feed = { rid: String(e.runtimeId), t: at(), ms: 0, result: undefined, foodBefore: foodCount(), foodAfter: 0, loveAtEnd: false, babyInTracker: ext.babies.isBaby(e.runtimeId) };
      const r = await feedOrig(e, kind, cancelled);
      f.ms = at() - f.t;
      f.result = r;
      f.foodAfter = foodCount();
      f.loveAtEnd = ext.babies.isInLove(e.runtimeId);
      feeds.push(f);
      return r;
    };
    // the server's love and baby flags as they come (set_entity_data), by runtime id
    let flags: { t: number; rid: string; inlove: boolean; baby: boolean }[] = [];
    const offFlags = b.conn.on('set_entity_data', (p: Record<string, unknown>) => {
      for (const m of (p.metadata as { key: string; value: unknown }[] | undefined) ?? []) {
        if (m.key !== 'flags' || !m.value || typeof m.value !== 'object') continue;
        const v = m.value as { inlove?: boolean; baby?: boolean };
        flags.push({ t: at(), rid: String(p.runtime_entity_id), inlove: v.inlove === true, baby: v.baby === true });
      }
    });
    // the food in the bot's inventory every tick (a drop is the server's inventory_slot)
    let foodTicks: { t: number; n: number }[] = [];
    let lastFood = -1;
    const offTick = loop.onBeforeStep(() => {
      const n = foodCount();
      if (n !== lastFood) foodTicks.push({ t: at(), n });
      lastFood = n;
    });
    const summary: Record<string, number> = {};
    const herdAt = async (c: { x: number; z: number }) =>
      (await b.truth.ok<{ mobs: { entityId: string; baby: boolean; typeId: string; location: { x: number; y: number; z: number } }[] }>('herd', [c.x + 0.5, FEET_Y, c.z + 0.5, 6])).mobs.filter((m) => m.typeId === `minecraft:${REPEAT_KIND}`);
    try {
      for (let i = 0; i < REPEAT; i++) {
        const s = { x: HOME.x - 60 + (i % 5) * 24, y: FEET_Y, z: HOME.z + 40 + Math.floor(i / 5) * 24 };
        await teleport(b, centre(s));
        await b.truth.clearAround(centre(s), 12);
        await clearArea(b.truth, s, 6, 4);
        // the benchmark's pen: a 7 x 7 fence ring with no gate, the mobs at its inner corners
        await truthLoaded(b.truth, 'fill', [s.x - 3, s.y, s.z - 3, s.x + 3, s.y, s.z + 3, 'oak_fence']);
        await truthLoaded(b.truth, 'fill', [s.x - 2, s.y, s.z - 2, s.x + 2, s.y, s.z + 2, 'air']);
        const corners = [[-2, -2], [2, -2], [-2, 2], [2, 2]] as const;
        for (const [k, [dx, dz]] of corners.entries()) {
          const p = { x: s.x + dx + 0.5, y: s.y, z: s.z + dz + 0.5 };
          if (REPEAT_SPAWN === 'spawn') await b.truth.summon(REPEAT_KIND, p);
          else {
            const event = REPEAT_SPAWN === 'baby1' && k === 3 ? 'minecraft:entity_born' : 'minecraft:ageable_grow_up';
            await foodCmd('summon', REPEAT_KIND, String(p.x), String(p.y), String(p.z), '0', '0', event);
          }
        }
        await b.truth.ok('clear', [b.name]);
        await b.truth.ok('give', [b.name, food, 16]);
        await teleport(b, centre(s));
        await until(() => (foodCount() === 16 ? true : undefined), 5_000, `${food} in the model`);
        await sleep(1000);
        const before = await herdAt(s);
        const byUnique = (id: string): EntityInfo | undefined => [...w.entities.values()].find((e) => String(e.uniqueId) === id);
        const herdBefore = before.map((m) => ({ id: m.entityId, rid: String(byUnique(m.entityId)?.runtimeId ?? '?'), baby: m.baby, trackerBaby: (() => {
          const e = byUnique(m.entityId);
          return e ? ext.babies.isBaby(e.runtimeId) : undefined;
        })() }));
        feeds = [];
        flags = [];
        foodTicks = [];
        lines.length = 0;
        const n0 = b.said.length;
        const t0 = at();
        await b.command(`!breed ${REPEAT_KIND} ${REPEAT_PAIRS}`);
        const end = await b.reply((x) => x.startsWith('breed:'), n0, 90_000);
        const seconds = (at() - t0) / 1000;
        await sleep(2000);
        const after = await herdAt(s);
        const inv = await b.truth.counts(b.name);
        // love mode per fed mob: did the server's flag come at all, and how long after the feed began
        const rows = feeds.map((f) => {
          const love = flags.find((x) => x.rid === f.rid && x.inlove && x.t >= f.t);
          return { ...f, loveFlagAfterMs: love ? love.t - f.t : null };
        });
        const view = [...w.entities.values()]
          .filter((e) => e.type === `minecraft:${REPEAT_KIND}` && Math.hypot(e.pos.x - (s.x + 0.5), e.pos.z - (s.z + 0.5)) < 6)
          .map((e) => ({ rid: String(e.runtimeId), unique: String(e.uniqueId), baby: ext.babies.isBaby(e.runtimeId), inLove: ext.babies.isInLove(e.runtimeId), fed: ext.breeder.fedRecently(e.runtimeId), pen: ext.pens.penAt(entityFeet(e))?.id ?? null }));
        const babiesBefore = before.filter((m) => m.baby).length;
        const babiesAfter = after.filter((m) => m.baby).length;
        const row = {
          run: i,
          kind: REPEAT_KIND,
          pairs: REPEAT_PAIRS,
          spawn: REPEAT_SPAWN,
          end,
          seconds,
          adultsBefore: before.length - babiesBefore,
          babiesBefore,
          calves: babiesAfter - babiesBefore,
          foodUsed: 16 - (inv[food] ?? 0),
          foodModel: foodCount(),
          herdBefore,
          feeds: rows,
          flags: flags.filter((x) => x.inlove || x.baby),
          foodTicks,
          lines,
          view,
        };
        const tag = end.startsWith(`breed: fed ${REPEAT_PAIRS}/${REPEAT_PAIRS}`) ? 'full' : 'short';
        summary[tag] = (summary[tag] ?? 0) + 1;
        note(`repeat ${i}: "${end}" ${seconds.toFixed(1)} s; truth ${row.adultsBefore} adults + ${babiesBefore} babies before, ${row.calves} calves; ${food} used ${row.foodUsed}; feeds ${rows.map((f) => `#${f.rid} ${String(f.result)} ${f.foodBefore}->${f.foodAfter} love ${f.loveAtEnd ? 'yes' : 'no'}${f.loveFlagAfterMs === null ? ' (no flag)' : ` (flag +${f.loveFlagAfterMs} ms)`}`).join(', ')}`);
        if (REPEAT_OUT) appendFileSync(REPEAT_OUT, `${JSON.stringify(row)}\n`);
        await b.truth.clearAround(centre(s), 12);
        await sleep(500);
      }
    } finally {
      internals.log = inner;
      internals.feed = feedOrig;
      offFlags();
      offTick();
    }
    note(`repeat: ${JSON.stringify(summary)} of ${REPEAT}`);
    expect((summary.full ?? 0) + (summary.short ?? 0)).toBe(REPEAT);
  }, 120_000 + REPEAT * 90_000);
});
