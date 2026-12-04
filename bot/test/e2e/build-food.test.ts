// e2e (tag @bds), docs/build.md "Food through a build", decision 0154 addendum and decision 0168: a build never starves.
// On a live map art the bot built for two days with 160 golden carrots at home and took none in 27 fetch rounds, built on
// starving to 0.78 health, took off with the elytra at that health and died flying into a wall, then walked home from a
// respawn 9 500 blocks away. On a flat server with the truth pack (bds-build by default; peaceful, except where a case
// says):
//   round    the bot carries no food and has 4 free slots, the home chest holds stone and cooked beef, a floor of 160
//            stone 8 blocks from home with fetch: the first round at home takes food (the bot carries food after it)
//   hungry   difficulty normal; the site 80 blocks from home (farther than the food stock's own refill goes), all the
//            stone not fitting (a job: 192 carried, 384 at home, 2 free slots), 2 cooked beef carried, foodStock 5 (no
//            food at the fetch rounds), the hunger effect once the build runs: the build's food step (a food round
//            home) comes before the health falls under 6
//   takeoff  difficulty normal; the flight kit, the health 3 (`/damage`), a `!goto` 300 blocks off and a `!fly` there
//            (flyMin 40): no takeoff, the trip walks and says why
//   respawn  keepInventory on, no elytra, `/kill` the bot: it respawns at the world spawn, farther than 1 000 blocks from
//            home, and says it cannot fly instead of walking; the health it reads is the respawned one
//   BUILD_FOOD=1        run it (with BDS_E2E=1)
//   BUILD_FOOD_ONLY     a regular expression of the cases to run (round|hungry|takeoff|respawn)
//   BUILD_FOOD_OUT      a file the summary lines are appended to
//   FOOD_BEFORE=1       the code before the change: record, assert nothing
// Env: BUILD_BDS_HOST / BUILD_BDS_PORT / BUILD_BDS_CONTAINER (build-truth.ts), BUILD_VERBOSE=1, BUILD_LOG_FILE.
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { homeControlOf } from '../../src/chat/commands-home.ts';
import type { Vec3 } from '../../src/connection/types.ts';
import { buildCmd, clearArea, E2E, FEET_Y, prepareServer, privateArea, sleep, startBuildBot, teleport, truthLoaded, until, type BuildBot } from './build-truth.ts';

const F = FEET_Y;
const RUN = E2E && process.env.BUILD_FOOD === '1';
const ONLY = process.env.BUILD_FOOD_ONLY ? new RegExp(process.env.BUILD_FOOD_ONLY) : undefined;
const want = (c: string): boolean => !ONLY || ONLY.test(c);
const OUT = process.env.BUILD_FOOD_OUT;
const BEFORE = process.env.FOOD_BEFORE === '1';
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
/** 30 tools that stack to 1 each: slots filled with nothing a build or a chore wants. */
const TOOLS = ['wooden_sword', 'stone_sword', 'iron_sword', 'golden_sword', 'diamond_sword', 'wooden_axe', 'stone_axe', 'iron_axe', 'golden_axe', 'diamond_axe', 'wooden_hoe', 'stone_hoe', 'iron_hoe', 'golden_hoe', 'diamond_hoe', 'wooden_shovel', 'stone_shovel', 'iron_shovel', 'golden_shovel', 'diamond_shovel', 'wooden_pickaxe', 'golden_pickaxe', 'diamond_pickaxe', 'shears', 'bow', 'fishing_rod', 'flint_and_steel', 'clock', 'lead', 'name_tag'];

describe.skipIf(!RUN)('@bds build: a build never starves (decision 0154 addendum, decision 0168)', () => {
  const area = privateArea();
  const notes: string[] = [];
  const builds = RUN ? mkdtempSync(join(tmpdir(), 'bedrockbot-builds-')) : '';
  let bot: BuildBot | undefined;
  const c = area;
  const L = { home: { x: c.x, y: F, z: c.z }, chest: { x: c.x - 3, y: F, z: c.z + 2 } };
  const say = (l: string): void => {
    notes.push(`${BEFORE ? '(before) ' : ''}${l}`);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${BEFORE ? '(before) ' : ''}${l}\n`);
  };
  const inv = (b: BuildBot) => b.built.mobility!.world.inventory;
  const free = (b: BuildBot): number => inv(b).slots.slice(0, 36).filter((s) => !s || s.count <= 0).length + Math.max(0, 36 - inv(b).slots.length);
  const self = (b: BuildBot) => b.built.mobility!.world.self;
  const ended = (b: BuildBot, label: string, from: number): string | undefined => b.said.slice(from).find((x) => (x.startsWith(`build ${label}:`) && !/: (fetching|fetch round \d+: made room)/.test(x)) || /^build: (nothing fetched|fetch for .* stopped)/.test(x));
  const idle = (b: BuildBot, what: string): Promise<true> => until(() => (b.processes.userProcesses().length === 0 ? true : undefined), 180_000, what, 500);
  const foodLines = (b: BuildBot, from: number): string[] => b.logs.slice(from).filter((l) => / build: (food|fetch round \d+ for)|food stock|eat/.test(l));

  beforeAll(async () => {
    await prepareServer();
    bot = await startBuildBot('Food', builds, { home: L.home }, { values: { buildProgress: join(builds, 'progress.json') }, settings: { autoUnload: false, autoMend: false, autoFly: false, flyMin: 40 } });
    await teleport(bot, centre(L.home));
  }, 180_000);

  afterAll(async () => {
    await buildCmd('difficulty', 'peaceful').catch(() => undefined);
    await buildCmd('gamerule', 'keepinventory', 'false').catch(() => undefined);
    if (bot) {
      await buildCmd('effect', bot.name, 'clear').catch(() => undefined);
      await teleport(bot, centre(L.home)).catch(() => undefined);
      await truthLoaded(bot.truth, 'container', [L.chest.x, L.chest.y, L.chest.z, 'clear']).catch(() => undefined);
      await clearArea(bot.truth, L.home, 20, 6).catch(() => undefined);
      await clearArea(bot.truth, { x: L.home.x + 86, z: L.home.z + 12 }, 16, 6).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop().catch(() => undefined);
    }
    rmSync(builds, { recursive: true, force: true });
    console.log(`[build-food e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 300_000);

  /** The home cleared, a chest at home holding `chest`, the inventory empty but `kit`; the chests read. */
  async function fresh(b: BuildBot, chest: [string, number][], kit: [string, number][]): Promise<void> {
    await buildCmd('difficulty', 'peaceful');
    await buildCmd('effect', b.name, 'clear').catch(() => undefined);
    await teleport(b, centre(L.home));
    await clearArea(b.truth, L.home, 20, 6);
    await b.truth.ok('clearmobs', [c.x + 0.5, F, c.z + 0.5, 60]);
    await truthLoaded(b.truth, 'set', [L.chest.x, L.chest.y, L.chest.z, 'chest']);
    await truthLoaded(b.truth, 'container', [L.chest.x, L.chest.y, L.chest.z, 'clear']);
    for (const [k, n] of chest) for (let left = n; left > 0; left -= 64) await truthLoaded(b.truth, 'chestput', [L.chest.x, L.chest.y, L.chest.z, k, Math.min(64, left), 1]);
    await b.truth.ok('clear', [b.name]);
    for (const [k, n] of kit) for (let left = n; left > 0; left -= 64) await b.truth.ok('give', [b.name, k, Math.min(64, left)]);
    await sleep(1500);
    await homeControlOf(b.task)!.logistics.scan(() => false, { force: true, retry: true });
  }

  it.skipIf(!want('round'))('round: no food carried, food at home: the first round at home takes food', async () => {
    const b = bot!;
    // 30 tools, a stone pickaxe and dirt: 4 free slots (the start fetch takes 2 stacks of stone and leaves its free slot)
    await fresh(b, [['stone', 192], ['cooked_beef', 32]], [['stone_pickaxe', 1], ['dirt', 16], ...TOOLS.map((t): [string, number] => [t, 1])]);
    await until(() => (free(b) === 4 ? true : undefined), 10_000, '4 free slots');
    const site = { x: L.home.x + 4, z: L.home.z + 6 };
    const label = 'fill 10x2x8 stone';
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    // the food carried after each round, read when its line is logged
    const seen: string[] = [];
    let n = logFrom;
    const watch = setInterval(() => {
      for (; n < b.logs.length; n++) if (/ build: (fetch round \d+ for .* done in|food at home for)/.test(b.logs[n]!)) seen.push(`${b.logs[n]!.replace(/^.* build: /, '').slice(0, 60)}... -> ${inv(b).count('cooked_beef')} cooked_beef carried`);
    }, 100);
    try {
      await b.command(`!build fill ${site.x} ${F} ${site.z} ${site.x + 9} ${F + 1} ${site.z + 7} stone fetch`);
      const end = await until(() => ended(b, label, from), 600_000, 'the end line', 1000);
      await idle(b, 'the build over');
      const s = (Date.now() - t0) / 1000;
      const diff = await b.truth.blocksDiff({ x: site.x, y: F, z: site.z }, { x: site.x + 9, y: F + 1, z: site.z + 7 }, () => 'stone');
      const beef = inv(b).count('cooked_beef');
      say(`round: ${end} (${s.toFixed(0)} s); blocksdiff ${diff.diffs} of ${diff.count}; ${beef} cooked_beef carried at the end; after each round: ${seen.join(' | ')}`);
      say(`round: logs ${foodLines(b, logFrom).join(' || ')}`);
      if (BEFORE) return;
      expect(end).toMatch(/: done, 160 \/ 160 placed/);
      expect(diff.diffs).toBe(0);
      expect(b.logs.slice(logFrom).some((l) => l.includes(' build: food at home for fetch round 1 (0 food points carried, foodStock 40): took 10 cooked_beef from home'))).toBe(true);
      expect(beef).toBeGreaterThanOrEqual(5);
    } finally {
      clearInterval(watch);
    }
  }, 900_000);

  it.skipIf(!want('hungry'))('hungry: the hunger effect mid-section, the site 80 blocks off: a food round before the health is under 6', async () => {
    const b = bot!;
    // a job (the stone does not fit: 28 tools, 3 stacks of stone carried, 2 free slots, the rest at home), foodStock 5 so
    // that its fetch rounds take no food (the food step alone is measured); 2 cooked beef carried
    await fresh(b, [['cooked_beef', 32], ['stone', 384]], [['stone_pickaxe', 1], ['dirt', 16], ['stone', 192], ['cooked_beef', 2], ...TOOLS.slice(0, 28).map((t): [string, number] => [t, 1])]);
    b.settings.set('foodStock', 5);
    const site = { x: L.home.x + 80, z: L.home.z };
    // (the bot by the site while it is cleared: a server with the default tick distance loads only the chunks within 4
    // of a player)
    await teleport(b, centre({ x: site.x + 6, y: F, z: site.z + 12 }));
    await clearArea(b.truth, { x: site.x + 6, z: site.z + 12 }, 16, 6);
    await teleport(b, centre({ x: site.x - 3, y: F, z: site.z - 3 }));
    await sleep(1500);
    const beefAtStart = homeControlOf(b.task)!.logistics.looseCounts().get('cooked_beef') ?? 0;
    const label = 'fill 12x2x24 stone';
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    let minHealth = 20;
    let minBar = 20;
    let underAt: number | undefined;
    const watch = setInterval(() => {
      const me = self(b);
      if (me.healthKnown === false) return;
      minHealth = Math.min(minHealth, me.health);
      minBar = Math.min(minBar, me.food);
      if (me.health < 6 && underAt === undefined) underAt = Date.now();
    }, 100);
    try {
      await buildCmd('difficulty', 'normal');
      // (with fetch: a build that makes trips home; all its stone is carried, so it makes none for blocks)
      await b.command(`!build fill ${site.x} ${F} ${site.z} ${site.x + 11} ${F + 1} ${site.z + 23} stone fetch`);
      await until(() => (b.logs.slice(logFrom).some((l) => / build: (section|placed|place)/.test(l)) || inv(b).count('stone') < 192 ? true : undefined), 60_000, 'the build placing', 250);
      await buildCmd('effect', b.name, 'hunger', '60', '255', 'true');
      const hungerAt = Date.now();
      // the food round's start, the end, or (before) 180 s
      const roundAt = await until(() => (b.logs.slice(logFrom).some((l) => l.includes(' build: food round for ')) ? Date.now() : ended(b, label, from) || underAt !== undefined || Date.now() - hungerAt > 180_000 ? -1 : undefined), 240_000, 'a food round', 250);
      await buildCmd('effect', b.name, 'clear').catch(() => undefined);
      const end = BEFORE ? (await b.command('!stop'), await until(() => ended(b, label, from) ?? (b.processes.userProcesses().length === 0 ? '(stopped)' : undefined), 120_000, 'the end', 500)) : await until(() => ended(b, label, from), 600_000, 'the end line', 1000);
      await idle(b, 'the build over');
      await buildCmd('difficulty', 'peaceful');
      const s = (Date.now() - t0) / 1000;
      const round = b.logs.slice(logFrom).find((l) => / build: food round for .* done in /.test(l));
      say(`hungry: ${end} (${s.toFixed(0)} s); the food round ${roundAt > 0 ? `${((roundAt - hungerAt) / 1000).toFixed(0)} s after the hunger effect` : 'never'}${round ? `: ${round.replace(/^.* build: /, '')}` : ''}; least health ${minHealth.toFixed(1)}${underAt ? ` (under 6 ${((underAt - hungerAt) / 1000).toFixed(0)} s after the effect)` : ''}, least bar ${minBar}; ${inv(b).count('cooked_beef')} cooked_beef carried at the end`);
      say(`hungry: logs ${foodLines(b, logFrom).slice(-20).join(' || ')}`);
      say(`hungry: the home chests by the memory: ${homeControlOf(b.task)!.logistics.looseCounts().get('cooked_beef') ?? 0} cooked_beef at the end, ${beefAtStart} at the start`);
      say(`hungry: replies ${b.said.slice(from).join(' || ')}`);
      if (BEFORE) return;
      expect(roundAt).toBeGreaterThan(0);
      expect(underAt === undefined || underAt > roundAt).toBe(true);
      // (at home the food stock may refill first: the round then takes what is still short, or none)
      expect(Number(/; (\d+) food points carried/.exec(round ?? '')?.[1] ?? 0)).toBeGreaterThanOrEqual(10);
      expect(end).toMatch(/: done, 576 \/ 576 placed/);
    } finally {
      clearInterval(watch);
      await buildCmd('effect', b.name, 'clear').catch(() => undefined);
      await buildCmd('difficulty', 'peaceful').catch(() => undefined);
      b.settings.set('foodStock', 40);
    }
  }, 900_000);

  it.skipIf(!want('takeoff'))('takeoff: health 3 with the flight kit: a !goto 300 off walks and says why, a !fly is refused', async () => {
    const b = bot!;
    await fresh(b, [], [['stone_pickaxe', 1], ['bread', 16]]);
    await b.truth.ok('setslot', [b.name, 0, 'firework_rocket', 64]);
    await b.truth.ok('setslot', [b.name, 9, 'elytra', 1]);
    b.settings.set('autoFly', true);
    try {
      await buildCmd('difficulty', 'normal');
      await buildCmd('damage', b.name, '17');
      await until(() => (self(b).health <= 4 ? true : undefined), 10_000, 'the health at 3', 100);
      const h0 = self(b).health;
      const goal = { x: L.home.x + 300, z: L.home.z };
      const from = b.said.length;
      const logFrom = b.logs.length;
      await b.command(`!goto ${goal.x} ${F} ${goal.z}`);
      const line = await until(() => b.said.slice(from).find((x) => /^walking to .*not flying|^fly/.test(x)) ?? (b.processes.userProcesses().some((p) => p.name.includes('fly')) ? '(a flight started)' : undefined), 30_000, 'the trip line', 100);
      await sleep(3000);
      const procs = b.processes.userProcesses().map((p) => p.name).join(', ');
      const flew = b.logs.slice(logFrom).some((l) => /fly: (ledge|vertical|jump) takeoff|flight: takeoff/.test(l));
      await b.command('!stop');
      await idle(b, 'the trip stopped');
      say(`takeoff: health ${h0.toFixed(1)}: !goto 300 off: ${line}; processes ${procs}; took off ${flew}`);
      const from2 = b.said.length;
      await b.command(`!fly ${goal.x} ${F} ${goal.z}`);
      const fly = await until(() => b.said.slice(from2).find((x) => /^(fly|flying|landed)/.test(x)), 30_000, 'the fly reply', 100).catch(() => '(no reply)');
      await sleep(2000);
      await b.command('!stop');
      await idle(b, 'the fly stopped');
      say(`takeoff: !fly: ${fly}; replies ${b.said.slice(from2).join(' || ')}`);
      if (BEFORE) return;
      expect(line).toMatch(/^walking to .* \(30\d blocks\), not flying: health \d\.\d is under 8: no takeoff/);
      expect(flew).toBe(false);
      expect(fly).toMatch(/health \d\.\d is under 8: no takeoff/);
    } finally {
      b.settings.set('autoFly', false);
      await buildCmd('effect', b.name, 'instant_health', '1', '10', 'true').catch(() => undefined);
      await buildCmd('difficulty', 'peaceful').catch(() => undefined);
      await teleport(b, centre(L.home));
    }
  }, 300_000);

  it.skipIf(!want('respawn'))('respawn: killed with no elytra, the world spawn far from home: the bot stays and says it cannot fly', async () => {
    const b = bot!;
    await fresh(b, [], [['stone_pickaxe', 1], ['bread', 16], ['firework_rocket', 64]]);
    b.settings.set('autoFly', true);
    await buildCmd('gamerule', 'keepinventory', 'true');
    const from = b.said.length;
    const logFrom = b.logs.length;
    try {
      await buildCmd('kill', b.name);
      const line = await until(() => b.said.slice(from).find((x) => x.startsWith('I respawned ')) ?? b.logs.slice(logFrom).find((l) => l.includes('return home: ')), 120_000, 'the respawn line', 250).catch(() => '(no respawn line and no end of the trip home in 120 s)');
      await sleep(3000);
      const me = b.task.position();
      const back = b.logs.slice(logFrom).find((l) => /returning home to .* after death/.test(l));
      const walked = b.logs.slice(logFrom).some((l) => /goto .*corridor|coarse/.test(l));
      say(`respawn: ${line}; ${back?.replace(/^.*returning/, 'returning')}; at ${me ? `${Math.round(me.x)} ${Math.round(me.z)}` : '?'}; health ${self(b).health}; corridor walk ${walked}`);
      say(`respawn: logs ${b.logs.slice(logFrom).filter((l) => /respawn|return|health|flight|fly/.test(l)).slice(-12).join(' || ')}`);
      if (BEFORE) return;
      expect(line).toMatch(/^I respawned \d+ blocks from home and cannot fly: no elytra .*; I stay here/);
      expect(back).toMatch(/health 20/);
    } finally {
      await b.command('!stop').catch(() => undefined);
      b.settings.set('autoFly', false);
      await buildCmd('gamerule', 'keepinventory', 'false').catch(() => undefined);
      await teleport(b, centre(L.home));
    }
  }, 300_000);
});
