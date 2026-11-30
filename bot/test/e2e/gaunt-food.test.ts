// docs/dev/food.md "A job's food stock", docs/dev/survival.md "Rotten flesh", docs/pve.md "After a flee: home to
// heal", decision 0139: a long job through a night with mobs on, on a gaunt-like server (normal difficulty, the clock
// running, mob spawning on). One afk-task bot (the CLI's wiring), in its own random area:
//   hunger   the Hunger effect's drain as the server applies it (truth:food exhaustion over 20 s at food 20, no
//            saturation): the number HUNGER_EXHAUSTION_PER_TICK stands on.
//   job      a loop of jobs, `!build fill` of cobblestone then `!build clear`, from late afternoon (time of day 8000)
//            through the night to the morning,
//            home set beside the build, no food in any chest, 3 bread carried, a few cows round home, a furnace with
//            coal at home, an iron sword, natural spawns plus a zombie and a skeleton summoned every 2 minutes of the
//            night. Measured: the lowest health, every eat (only real food while real food is carried), the farthest
//            the bot went from home, the food stock's refills; asserted: alive, at most HOME_LEASH from home, no
//            rotten flesh eaten with real food carried, no hit (poison ticks aside) taking the health under SAFE_HEALTH.
//   flee     a low-health flee 70 blocks from home (health 5, food 14, two zombies 5 off, no blade): once the bot ran
//            and the zombies are removed, it ends at home within 120 s (healHome), alive, and ate on the way.
// Needs BDS_E2E=1 and FOOD_SAFETY=1; GAUNT_BDS_HOST / GAUNT_BDS_PORT / GAUNT_BDS_CONTAINER (gaunt-truth.ts) name the
// server (a flat world with the truth pack: bds-act on 19158). FOOD_SAFETY_CASE=job|flee|hunger runs one.
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/connection/types.ts';
import { foodStockOf } from '../../src/tasks/process/food-stock.ts';
import { centre, cleanSpot, expectAlive, fill, hdist, sleep, teleport } from './pve-truth.ts';
import { E2E, FEET_Y, gauntCmd, prepareServer, privateArea, serverBuild, startGauntBot, type GauntBot } from './gaunt-truth.ts';

const ON = E2E && process.env.FOOD_SAFETY === '1';
const ONLY = process.env.FOOD_SAFETY_CASE;
const runs = (c: string): boolean => !ONLY || ONLY === c;
/** The job case: never farther than this from home (the flee's tether, 64, and an away leg). */
const HOME_LEASH = 80;
/**
 * The job case: no hit takes the health under this. A witch's poison is left out: it stops at 1 and never kills (on
 * the second run a natural witch's potion and its poison took the bot from 10 to 1.2, docs/dev/pve.md "The witch rush and the milk cure").
 */
const SAFE_HEALTH = 3;
const F = FEET_Y;
/** FOOD_SAFETY_LOG=<file>: the notes and the bot's lines appended to it (vitest holds a test's console). */
const LOG = process.env.FOOD_SAFETY_LOG;

describe.skipIf(!ON)('gaunt: food and the flee home (Track K8)', () => {
  let bot: GauntBot | undefined;
  const area = privateArea();
  const lines: string[] = [];
  const notes: string[] = [];

  beforeAll(async () => {
    await prepareServer({ time: 'noon' });
    bot = await startGauntBot('K8Food', {}, { onLine: (scope, msg) => lines.push(`${scope}: ${msg}`) });
    const build = await serverBuild();
    notes.push(`server ${build.container} ${build.image} ${build.build}, area cell ${area.cell}`);
  }, 120_000);

  afterAll(async () => {
    if (bot) {
      await bot.truth.cleanup().catch(() => undefined);
      await bot.truth.clearAround({ x: area.x, y: F, z: area.z }, 120).catch(() => undefined);
      await bot.stop();
    }
    for (const c of [
      ['gamerule', 'domobspawning', 'false'],
      ['gamerule', 'dodaylightcycle', 'false'],
      ['time', 'set', 'noon'],
      ['difficulty', 'peaceful'],
    ])
      await gauntCmd(...c).catch(() => undefined);
    const text = `[gaunt-food e2e]\n  ${notes.join('\n  ')}\n`;
    process.stdout.write(text);
    if (LOG) appendFileSync(LOG, `${text}--- the bot's lines ---\n${lines.join('\n')}\n`);
  }, 120_000);

  it.runIf(runs('hunger'))('the Hunger effect drains the food bar as the server applies it', async () => {
    const b = bot!;
    const at = centre({ x: area.x - 60, y: F, z: area.z - 60 });
    await teleport(b, at);
    await b.truth.ok('clear', [b.name]);
    b.task.home?.set(at);
    await b.truth.ok('setfood', [b.name, 20, 0, 0]);
    await b.truth.effect(b.name, 'hunger', 20, 0);
    const s0 = await b.truth.ok<{ food: number; saturation: number; exhaustion: number }>('food', [b.name]);
    const t0 = Date.now();
    await sleep(20_000);
    const s1 = await b.truth.ok<{ food: number; saturation: number; exhaustion: number }>('food', [b.name]);
    const ticks = ((Date.now() - t0) / 1000) * 20;
    // the exhaustion rolls over 4 into a point (saturation first, it is 0)
    const exh = (s0.food - s1.food) * 4 + (s1.exhaustion - s0.exhaustion);
    notes.push(`hunger: food ${s0.food} -> ${s1.food}, exhaustion ${s0.exhaustion.toFixed(3)} -> ${s1.exhaustion.toFixed(3)} in ${ticks.toFixed(0)} ticks: ${(exh / ticks).toFixed(4)} exhaustion a tick (level I)`);
    await b.truth.ok('cleareffects', [b.name]).catch(() => undefined);
    expect(exh).toBeGreaterThan(0);
  }, 60_000);

  it.runIf(runs('job'))('a long build through a night: real food only, near home, alive', async () => {
    const b = bot!;
    const home: Vec3 = centre({ x: area.x, y: F, z: area.z });
    await teleport(b, home);
    await cleanSpot(b, home, { r: 40, up: 6, entities: 80 });
    b.task.home?.set({ x: Math.floor(home.x), y: F, z: Math.floor(home.z) });
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('unequip', [b.name]).catch(() => undefined);
    for (const [slot, id] of [['Head', 'iron_helmet'], ['Chest', 'iron_chestplate'], ['Legs', 'iron_leggings'], ['Feet', 'iron_boots']] as const) await b.truth.ok('equip', [b.name, slot, id]).catch(() => undefined);
    await b.truth.give(b.name, 'iron_sword', 1);
    await b.truth.give(b.name, 'iron_pickaxe', 1);
    await b.truth.give(b.name, 'bread', 3);
    await b.truth.give(b.name, 'coal', 8);
    for (let i = 0; i < 22; i++) await b.truth.give(b.name, 'cobblestone', 64);
    await b.truth.give(b.name, 'dirt', 16);
    await b.truth.ok('setfood', [b.name, 12, 0]);
    await b.truth.setHealth(b.name, 20);
    // a furnace at home (the stock's cook), cows round home (the stock's hunt)
    await gauntCmd('setblock', String(Math.floor(home.x) - 3), String(F), String(Math.floor(home.z)), 'furnace');
    for (let i = 0; i < 4; i++) await b.truth.summon('cow', { x: home.x + 12 + i, y: F, z: home.z - 14 });
    // the build: a full fill of 18 x 4 x 18 = 1 296 cobblestone, 6 off home
    const min = { x: Math.floor(home.x) + 6, y: F, z: Math.floor(home.z) - 9 };
    const max = { x: min.x + 17, y: F + 3, z: min.z + 17 };
    await gauntCmd('gamerule', 'dodaylightcycle', 'true');
    await gauntCmd('gamerule', 'domobspawning', 'true');
    await gauntCmd('time', 'set', '8000');
    await sleep(1500);
    const deaths0 = b.built.respawn!.deaths;
    const box = [String(min.x), String(min.y), String(min.z), String(max.x), String(max.y), String(max.z)];
    let from = b.said.length;
    await gauntCmd('tell', b.name, '!build', 'fill', ...box, 'cobblestone');
    let filling = true;
    let rounds = 0;
    const t0 = Date.now();
    let minHealth = 20;
    let farthest = 0;
    let lastSummon = 0;
    let fleshWithFood = 0;
    let done = '';
    let tod = 8000;
    const slots = (): { real: number; flesh: number } => {
      let real = 0;
      let flesh = 0;
      for (const s of b.built.mobility!.world.inventory.slots.slice(0, 36)) {
        if (!s) continue;
        const n = s.name.replace(/^minecraft:/, '');
        if (n === 'rotten_flesh') flesh += s.count;
        else if (['bread', 'cooked_beef', 'beef', 'cooked_porkchop', 'porkchop', 'cooked_chicken', 'chicken', 'cooked_mutton', 'mutton', 'baked_potato', 'carrot', 'apple'].includes(n)) real += s.count;
      }
      return { real, flesh };
    };
    const eatsSeen = new Set<number>();
    // through the night to the morning: 8000 -> 24000 + 1000 is 17 000 ticks, about 14 min; at most 20 min
    while (Date.now() - t0 < 20 * 60_000) {
      await sleep(1000);
      const me = b.task.position();
      if (me) farthest = Math.max(farthest, hdist(me, home));
      const h = b.pve.health();
      if (h > 0) minHealth = Math.min(minHealth, h);
      tod = (await b.truth.time().catch(() => ({ timeOfDay: tod }))).timeOfDay;
      const night = tod >= 13000 && tod < 23000;
      if (night && Date.now() - lastSummon > 120_000 && me) {
        lastSummon = Date.now();
        await b.truth.summon('zombie', { x: me.x + 14, y: F, z: me.z + 3 }).catch(() => undefined);
        await b.truth.summon('skeleton', { x: me.x - 3, y: F, z: me.z + 15 }).catch(() => undefined);
      }
      // each eat line once: rotten flesh with real food carried is a failure
      for (let i = 0; i < lines.length; i++) {
        if (eatsSeen.has(i)) continue;
        const l = lines[i]!;
        if (!/ eat: \S+ from slot/.test(` ${l}`) && !l.includes(': eat: ')) continue;
        eatsSeen.add(i);
        if (l.includes('eat: rotten_flesh from slot') && slots().real > 0) fleshWithFood++;
      }
      // a loop of jobs: the fill, then a clear (the cobblestone back), then the fill again, until the morning
      const end = b.said.slice(from).find((s) => s.startsWith(filling ? 'build fill ' : 'build clear '));
      if (end) {
        rounds++;
        done = `${rounds} builds, the last: ${end} at time of day ${tod}`;
        from = b.said.length;
        filling = !filling;
        await gauntCmd('tell', b.name, '!build', ...(filling ? ['fill', ...box, 'cobblestone'] : ['clear', ...box]));
      }
      if (tod >= 0 && tod < 2000 && Date.now() - t0 > 5 * 60_000) break;
    }
    const eats = lines.filter((l) => l.includes('eat: ') && l.includes('from slot'));
    const stock = foodStockOf(b.task);
    const stockLines = lines.filter((l) => l.includes('food stock:'));
    const heal = lines.filter((l) => l.includes('heal: '));
    const flees = b.pve.stats.flees;
    const deaths = b.built.respawn!.deaths - deaths0;
    // the health after each hit that was no poison tick (`pve: took 6.0 damage (probably witch #1977, ranged), health 4.1`)
    let minHit = 20;
    for (const l of lines) {
      const m = /took [0-9.]+ damage \(([^)]*)\), health ([0-9.]+)/.exec(l);
      if (m && !m[1]!.startsWith('poison')) minHit = Math.min(minHit, Number(m[2]));
    }
    notes.push(`job: ${((Date.now() - t0) / 1000).toFixed(0)} s, time of day ${tod}; ${done || 'build not done'}; deaths ${deaths}; lowest health ${minHealth.toFixed(1)}, after a hit that was no poison tick ${minHit.toFixed(1)}; farthest from home ${farthest.toFixed(1)}; ${eats.length} eats: ${eats.map((l) => l.replace(/^.*eat: /, '')).join(' | ')}; rotten flesh with real food ${fleshWithFood}; flees ${flees}; food stock ${JSON.stringify(stock?.stats)} ${stockLines.join(' | ')}; heal ${heal.join(' | ')}`);
    expectAlive(b, deaths0, 'the night job');
    expect(fleshWithFood).toBe(0);
    expect(farthest).toBeLessThanOrEqual(HOME_LEASH);
    expect(minHealth).toBeGreaterThan(0);
    expect(minHit).toBeGreaterThan(SAFE_HEALTH);
    expect(eats.length).toBeGreaterThan(0);
    await gauntCmd('gamerule', 'domobspawning', 'false');
    await gauntCmd('gamerule', 'dodaylightcycle', 'false');
    await gauntCmd('tell', b.name, '!build', 'stop').catch(() => undefined);
    await b.truth.cleanup().catch(() => undefined);
    await fill(b, min, max, 'air').catch(() => undefined);
  }, 25 * 60_000);

  it.runIf(runs('flee'))('a low-health flee 70 from home ends at home (healHome), alive, with a bite on the way', async () => {
    const b = bot!;
    await gauntCmd('gamerule', 'domobspawning', 'false');
    await gauntCmd('gamerule', 'dodaylightcycle', 'false');
    await gauntCmd('time', 'set', 'midnight');
    const home: Vec3 = centre({ x: area.x + 40, y: F, z: area.z + 60 });
    const start: Vec3 = centre({ x: home.x + 70, y: F, z: home.z });
    await teleport(b, start);
    await cleanSpot(b, start, { r: 40, up: 5, entities: 80 });
    await cleanSpot(b, home, { r: 24, up: 5, entities: 40 });
    b.task.home?.set({ x: Math.floor(home.x), y: F, z: Math.floor(home.z) });
    await b.truth.ok('clear', [b.name]);
    for (const [slot, id] of [['Head', 'iron_helmet'], ['Chest', 'iron_chestplate'], ['Legs', 'iron_leggings'], ['Feet', 'iron_boots']] as const) await b.truth.ok('equip', [b.name, slot, id]).catch(() => undefined);
    await b.truth.give(b.name, 'bread', 8);
    await b.truth.ok('setfood', [b.name, 17, 0]);
    await b.truth.setHealth(b.name, 6);
    // no blade and the reflex off: the flight on foot (as gaunt-flee.test.ts)
    const reflex = b.pve.settings.get('mobReflex');
    b.pve.settings.set('mobReflex', false);
    await sleep(800);
    const deaths0 = b.built.respawn!.deaths;
    const flees0 = b.pve.stats.flees;
    const eats0 = lines.filter((l) => l.includes('eat: ') && l.includes('from slot')).length;
    b.pve.setGuard({ on: true, radius: 16 });
    for (const [dx, dz] of [[5, 1], [4, -3]] as const) {
      const z = await b.truth.summon('zombie', { x: start.x + dx, y: F, z: start.z + dz });
      await b.truth.effect(z.entityId, 'slowness', 60, 1);
    }
    const t0 = Date.now();
    while (Date.now() - t0 < 30_000 && !(b.pve.stats.flees > flees0 && hdist(b.pve.position(), start) >= 12)) await sleep(200);
    const ran = hdist(b.pve.position(), start);
    await b.truth.cleanup();
    // the flight ends where it is (as one that gave up, or an elytra flee's landing: pve-m10.test.ts does the same) with
    // the health still low: the rule must take the bot home
    await sleep(1500); // the removed zombies gone from the model too (else the flight starts again at once)
    (b.pve.fleeProcess as unknown as { cancelEpisode(): void }).cancelEpisode();
    await b.truth.setHealth(b.name, 9); // over fleeHealth (no new flight), under fleeHealth + 6
    await b.truth.ok('setfood', [b.name, 12, 0]);
    b.pve.settings.set('mobReflex', reflex);
    let atHome = false;
    let ms = 0;
    let healSeen = false;
    const t1 = Date.now();
    while (Date.now() - t1 < 120_000) {
      if (b.pve.processes.active?.name === 'heal') healSeen = true;
      if (hdist(b.pve.position(), home) <= 3) {
        atHome = true;
        ms = Date.now() - t1;
        break;
      }
      await sleep(250);
    }
    // at home it holds while the health is low (10 s looked at)
    let held = 0;
    let stayed = true;
    for (let i = 0; i < 40 && atHome; i++) {
      if (b.pve.processes.active?.name === 'heal') {
        held++;
        healSeen = true;
      }
      if (hdist(b.pve.position(), home) > 3) stayed = false;
      await sleep(250);
    }
    const eats = lines.filter((l) => l.includes('eat: ') && l.includes('from slot')).length - eats0;
    const food = await b.truth.ok<{ food: number; health: number }>('food', [b.name]);
    notes.push(`flee: ran ${ran.toFixed(1)} from the start, then the flight ended by hand; held at home ${held} of 40 looks, stayed ${stayed}; flees ${b.pve.stats.flees - flees0}; heal process ${healSeen ? 'yes' : 'no'}; ${atHome ? `at home ${(ms / 1000).toFixed(1)} s after the zombies were gone` : `not home after 120 s, ${hdist(b.pve.position(), home).toFixed(1)} off`}; ${eats} eats; food ${food.food}, health ${food.health}; heal lines ${lines.filter((l) => l.includes('heal: ')).slice(-4).join(' | ')}`);
    b.pve.setGuard({ on: false });
    expectAlive(b, deaths0, 'the flee home');
    expect(b.pve.stats.flees).toBeGreaterThan(flees0);
    expect(atHome).toBe(true);
    expect(healSeen).toBe(true);
    expect(eats).toBeGreaterThan(0);
    expect(stayed).toBe(true);
  }, 240_000);
});
