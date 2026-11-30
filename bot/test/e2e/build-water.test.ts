// e2e (tag @bds), Track B20 (docs/build.md "Cells no walk of the plan reaches", decision 0149). On the Realm a house's
// pond (98 water cells) and 6 bubble columns were skipped `water: no stand that gives its states` from a plan made while
// the bot stood outside the house; a round planned andesite stairs from andesite from diorite from quartz and stopped
// `!get quartz 4 changed nothing` in the overworld; a round short of an item a player had put in a home chest after the
// last scan said it could not get it. On a flat, peaceful server with the truth pack (bds-build), whose blocksdiff
// compares the states it is given.
//   water    a file on an island in a moat 2 wide, 4 blocks out (the planner walks through no water, the navigator
//            wades): a basin the file gives with a pond of 5 x 5 sources, two bubble columns 3 high (soul sand and magma) in glass,
//            and a trough of 3 sources on top of a wall 4 high; the bot starts outside the moat with 2 empty buckets.
//            Done, 0 skipped, 0 differences with the states, the buckets carried at the end; then the water cells set
//            to air and the same file built again from outside the moat (the water planned from where no walk of the
//            plan reaches it): done, 0 skipped, 0 differences, the buckets carried
//   craft    4 andesite stairs with `fetch`, no andesite carried, andesite and stone in the ground past the base, no
//            quartz anywhere: the stairs crafted from andesite mined, no `!get quartz` and no `!get diorite`
//   home     a job (a snow layer in it) 40 blocks from home with its 6 sea lanterns taken from the bot once it started
//            and put in a home chest after the last scan: the round reads the home chests again (at home: they are out
//            of reach from the build) and takes them, with no `!chests scan`: done
//   BUILD_WATER=1        run it (with BDS_E2E=1)
//   BUILD_WATER_ONLY     a regular expression of the cases to run (water|craft|home)
//   BUILD_WATER_OUT      a file the summary lines are appended to
//   BUILD_WATER_END_MS   how long a build waits for its end line (default 900 000)
// Env: BUILD_BDS_HOST / BUILD_BDS_PORT / BUILD_BDS_CONTAINER (build-truth.ts), BUILD_VERBOSE=1, BUILD_LOG_FILE.
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { homeControlOf } from '../../src/chat/commands-home.ts';
import type { Vec3 } from '../../src/connection/types.ts';
import { buildCmd, clearArea, E2E, FEET_Y, prepareServer, privateArea, sleep, startBuildBot, teleport, truthLoaded, until, type BuildBot } from './build-truth.ts';

const F = FEET_Y;
const RUN = E2E && process.env.BUILD_WATER === '1';
const ONLY = process.env.BUILD_WATER_ONLY ? new RegExp(process.env.BUILD_WATER_ONLY) : undefined;
const want = (c: string): boolean => !ONLY || ONLY.test(c);
const OUT = process.env.BUILD_WATER_OUT;
const END_MS = Number(process.env.BUILD_WATER_END_MS ?? 900_000);
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
type St = Record<string, string | number | boolean>;
interface FileCell {
  x: number;
  y: number;
  z: number;
  name: string;
  states?: St;
}

/** The cells as a layers file (one legend character a block and state). */
function layersFile(name: string, cells: readonly FileCell[]): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const legend: Record<string, { name: string; states?: St }> = {};
  const by = new Map<string, string>();
  const sx = Math.max(...cells.map((c) => c.x)) + 1;
  const sy = Math.max(...cells.map((c) => c.y)) + 1;
  const sz = Math.max(...cells.map((c) => c.z)) + 1;
  const rows: string[][][] = Array.from({ length: sy }, () => Array.from({ length: sz }, () => Array.from({ length: sx }, () => '.')));
  for (const c of cells) {
    const k = `${c.name}|${JSON.stringify(c.states ?? {})}`;
    let ch = by.get(k);
    if (!ch) {
      ch = chars[by.size]!;
      by.set(k, ch);
      legend[ch] = { name: c.name, ...(c.states ? { states: c.states } : {}) };
    }
    rows[c.y]![c.z]![c.x] = ch;
  }
  return JSON.stringify({ name, layers: rows.map((l) => l.map((r) => r.join('').replace(/\.+$/, ''))), legend });
}

/** What truth:blocksdiff expects in a cell: the block and the states the file gives. */
function expected(c: FileCell): string {
  const st = Object.entries(c.states ?? {});
  return st.length ? `${c.name}[${st.map(([k, v]) => `${k}=${String(v)}`).join(';')}]` : c.name;
}

const isWater = (c: FileCell): boolean => c.name === 'water' || c.name === 'bubble_column';

/** The water file (its own coordinates, y 0 the floor on the ground). */
function waterCells(): FileCell[] {
  const out = new Map<string, FileCell>();
  const put = (x: number, y: number, z: number, name: string, states?: St): void => void out.set(`${x},${y},${z}`, { x, y, z, name, ...(states ? { states } : {}) });
  // the basin: a floor of 7 x 7, a rim one high, 5 x 5 sources inside
  for (let x = 0; x < 7; x++) {
    for (let z = 0; z < 7; z++) {
      put(x, 0, z, 'stone');
      if (x === 0 || z === 0 || x === 6 || z === 6) put(x, 1, z, 'stone');
      else put(x, 1, z, 'water', { liquid_depth: 0 });
    }
  }
  // two bubble columns 3 high in glass: up over soul sand, down over magma
  for (const [cx, base, drag] of [
    [9, 'soul_sand', false],
    [11, 'magma', true],
  ] as const) {
    put(cx, 0, 3, base);
    for (let y = 1; y <= 3; y++) {
      put(cx, y, 3, 'bubble_column', { drag_down: drag });
      for (const [dx, dz] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) put(cx + dx, y, 3 + dz, 'glass');
    }
  }
  // a wall 3 x 5, 4 high, a trough of 3 sources on its top
  for (let x = 13; x <= 15; x++) for (let z = 0; z <= 4; z++) for (let y = 0; y <= 3; y++) put(x, y, z, 'stone');
  for (let z = 1; z <= 3; z++) {
    put(14, 4, z, 'water', { liquid_depth: 0 });
    put(13, 4, z, 'stone');
    put(15, 4, z, 'stone');
  }
  put(14, 4, 0, 'stone');
  put(14, 4, 4, 'stone');
  return [...out.values()];
}

describe.skipIf(!RUN)('@bds build: water planned from outside, a craft whose raw is not got, a chest changed since the scan (Track B20)', () => {
  const area = privateArea();
  const notes: string[] = [];
  const builds = RUN ? mkdtempSync(join(tmpdir(), 'bedrockbot-builds-')) : '';
  let bot: BuildBot | undefined;
  const home = { x: area.x, y: F, z: area.z };
  const chest = { x: area.x - 3, y: F, z: area.z + 2 };
  const say = (l: string): void => {
    notes.push(l);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${l}\n`);
  };
  const endOf = (b: BuildBot, label: string, from: number): string | undefined => b.said.slice(from).find((x) => (x.startsWith(`build ${label}:`) && /: (done|stopped)/.test(x)) || /^build: (nothing fetched|fetch for .* stopped)/.test(x));
  const endFor = async (b: BuildBot, label: string, from: number, logFrom: number, what: string): Promise<string> => {
    try {
      return await until(() => endOf(b, label, from), END_MS, 'the end line', 500);
    } catch (e) {
      say(`${what}: no end line; replies ${b.said.slice(from).join(' || ')}`);
      say(`${what}: logs ${b.logs.slice(logFrom).filter((l) => /build|fetch|place|skipped|walk/.test(l)).slice(-40).join(' || ')}`);
      throw e;
    }
  };
  const idle = (b: BuildBot, what: string): Promise<true> => until(() => (b.processes.userProcesses().length === 0 ? true : undefined), 120_000, what, 500);
  /** The file's cells at `at` against the world (with their states; the rest of the box air). */
  async function compare(b: BuildBot, cells: readonly FileCell[], at: Vec3): Promise<{ diffs: number; compared: number; first: unknown[] }> {
    const want = new Map(cells.map((c) => [`${c.x},${c.y},${c.z}`, expected(c)] as const));
    const sx = Math.max(...cells.map((c) => c.x)) + 1;
    const sy = Math.max(...cells.map((c) => c.y)) + 1;
    const sz = Math.max(...cells.map((c) => c.z)) + 1;
    let diffs = 0;
    let compared = 0;
    const first: unknown[] = [];
    for (let y = 0; y < sy; y++) {
      const d = await b.truth.blocksDiff({ x: at.x, y: at.y + y, z: at.z }, { x: at.x + sx - 1, y: at.y + y, z: at.z + sz - 1 }, (p) => want.get(`${p.x - at.x},${p.y - at.y},${p.z - at.z}`) ?? 'air');
      diffs += d.diffs;
      compared += d.count;
      first.push(...d.first.slice(0, 10));
    }
    return { diffs, compared, first };
  }
  async function freshSite(b: BuildBot, c: { x: number; z: number }, r: number): Promise<void> {
    await teleport(b, centre(home));
    await clearArea(b.truth, c, r, 8);
    await b.truth.ok('clear', [b.name]);
  }

  beforeAll(async () => {
    await prepareServer();
    bot = await startBuildBot('Water', builds, { home }, { settings: { autoUnload: false, autoMend: false, autoFly: false } });
    await teleport(bot, centre(home));
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await truthLoaded(bot.truth, 'container', [chest.x, chest.y, chest.z, 'clear']).catch(() => undefined);
      await clearArea(bot.truth, home, 24, 8).catch(() => undefined);
      await clearArea(bot.truth, { x: home.x + 12, z: home.z + 7 }, 22, 8).catch(() => undefined);
      await clearArea(bot.truth, { x: home.x + 44, z: home.z }, 16, 8).catch(() => undefined);
      await clearArea(bot.truth, { x: home.x + 64, z: home.z }, 16, 8).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop().catch(() => undefined);
    }
    rmSync(builds, { recursive: true, force: true });
    console.log(`[build-water e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 300_000);

  it.skipIf(!want('water'))('water: a pond, bubble columns and a trough on an island the planner cannot walk to: done, 0 skipped, 0 differences, buckets carried', async () => {
    const b = bot!;
    const cells = waterCells();
    writeFileSync(join(builds, 'island.json'), layersFile('island', cells));
    const at = { x: home.x + 4, y: F, z: home.z + 4 };
    await freshSite(b, { x: at.x + 8, z: at.z + 3 }, 22);
    // the moat: the ground's top layer 2 wide round the island (4 blocks round the file's box: the runner's way out of
    // a build's footprint needs 3, sim.ts WAY_OUT), sources (the truth pack's fill gives no block update: they stay)
    const lo = { x: at.x - 6, z: at.z - 6 };
    const hi = { x: at.x + 21, z: at.z + 12 };
    await truthLoaded(b.truth, 'fill', [lo.x, F - 1, lo.z, hi.x, F - 1, lo.z + 1, 'water']);
    await truthLoaded(b.truth, 'fill', [lo.x, F - 1, hi.z - 1, hi.x, F - 1, hi.z, 'water']);
    await truthLoaded(b.truth, 'fill', [lo.x, F - 1, lo.z + 2, lo.x + 1, F - 1, hi.z - 2, 'water']);
    await truthLoaded(b.truth, 'fill', [hi.x - 1, F - 1, lo.z + 2, hi.x, F - 1, hi.z - 2, 'water']);
    const need: Record<string, number> = { bucket: 2, dirt: 64 };
    for (const c of cells) if (!isWater(c)) need[c.name] = (need[c.name] ?? 0) + 1;
    for (const [item, n] of Object.entries(need)) await b.truth.ok('give', [b.name, item, n]);
    const outside = { x: at.x - 9, y: F, z: at.z + 3 };
    const label = `file island at ${at.x} ${at.y} ${at.z}`;
    for (const round of ['first', 'again'] as const) {
      if (round === 'again') {
        // the water cells set to air: the same file built again from outside the moat plans only its water
        for (const c of cells) if (isWater(c)) await truthLoaded(b.truth, 'set', [at.x + c.x, at.y + c.y, at.z + c.z, 'air']);
      }
      await teleport(b, centre(outside));
      await sleep(1500);
      const from = b.said.length;
      const logFrom = b.logs.length;
      const t0 = Date.now();
      await b.command(`!build file island ${at.x} ${at.y} ${at.z}`);
      const end = await endFor(b, label, from, logFrom, `water ${round}`);
      await idle(b, 'the build over').catch(() => undefined);
      await sleep(3000);
      const cmp = await compare(b, cells, at);
      const counts = await b.truth.counts(b.name);
      const logs = b.logs.slice(logFrom);
      const walks = logs.filter((l) => /no walk from .* gets to|planned again from|trip to the cells/.test(l));
      say(`water ${round}: ${Date.now() - t0} ms; end ${end}; blocksdiff ${cmp.diffs} of ${cmp.compared} ${JSON.stringify(cmp.first)}; buckets ${counts.bucket ?? 0} empty, ${counts.water_bucket ?? 0} full`);
      say(`water ${round}: replies ${b.said.slice(from).join(' || ')}`);
      say(`water ${round}: walk-in ${walks.length}: ${walks.slice(0, 8).join(' || ')}`);
      say(`water ${round}: logs ${logs.filter((l) => /build: (section|job|planned|.*bucket|.*water|.*source)|skipped/.test(l)).slice(0, 30).join(' || ')}`);
      expect(end).toMatch(/: done, \d+ \/ \d+ placed, 0 skipped/);
      expect(cmp.diffs).toBe(0);
      expect((counts.bucket ?? 0) + (counts.water_bucket ?? 0)).toBe(2);
      // (the plan from outside the moat reached none of them: the walk in came first)
      expect(walks.length).toBeGreaterThan(0);
    }
  }, 3_600_000);

  it.skipIf(!want('craft'))('craft: andesite stairs with andesite in the ground and no quartz: andesite mined, no !get quartz', async () => {
    const b = bot!;
    // past the base (protectRadius 48): the site and the ground it mines
    const site = { x: home.x + 60, y: F, z: home.z };
    await freshSite(b, site, 14);
    await truthLoaded(b.truth, 'fill', [site.x + 4, F - 3, site.z - 3, site.x + 8, F - 1, site.z + 3, 'andesite']);
    await truthLoaded(b.truth, 'fill', [site.x - 8, F - 3, site.z - 3, site.x - 4, F - 1, site.z + 3, 'stone']);
    const cells: FileCell[] = [0, 1, 2, 3].map((x) => ({ x, y: 0, z: 0, name: 'andesite_stairs', states: { weirdo_direction: 0, upside_down_bit: false } }));
    writeFileSync(join(builds, 'steps.json'), layersFile('steps', cells));
    await b.truth.ok('give', [b.name, 'crafting_table', 1]);
    await b.truth.ok('give', [b.name, 'dirt', 32]);
    await b.truth.ok('give', [b.name, 'cobblestone', 32]);
    await b.truth.ok('give', [b.name, 'iron_pickaxe', 1]);
    const at = { x: site.x, y: F, z: site.z + 6 };
    await teleport(b, centre({ x: site.x, y: F, z: site.z + 4 }));
    await sleep(1500);
    const label = `file steps at ${at.x} ${at.y} ${at.z}`;
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command(`!build file steps ${at.x} ${at.y} ${at.z} fetch`);
    const end = await endFor(b, label, from, logFrom, 'craft');
    await idle(b, 'the build over').catch(() => undefined);
    const cmp = await compare(b, cells, at);
    const steps = b.logs.slice(logFrom).filter((l) => /build: fetch for .*: step \d+: /.test(l));
    say(`craft: ${Date.now() - t0} ms; end ${end}; blocksdiff ${cmp.diffs} of ${cmp.compared} ${JSON.stringify(cmp.first)}`);
    say(`craft: replies ${b.said.slice(from).join(' || ')}`);
    say(`craft: steps ${steps.join(' || ')}`);
    expect(end).toMatch(/: done, 4 \/ 4 placed, 0 skipped/);
    expect(steps.some((l) => /!get andesite \d+/.test(l))).toBe(true);
    expect(steps.some((l) => /!get (quartz|diorite)/.test(l))).toBe(false);
    expect(cmp.diffs).toBe(0);
  }, 1_200_000);

  it.skipIf(!want('home'))('home: a round short of what a player put in a home chest after the scan takes it, with no !chests scan', async () => {
    const b = bot!;
    const site = { x: home.x + 40, y: F, z: home.z };
    await freshSite(b, site, 14);
    await clearArea(b.truth, { x: home.x, z: home.z }, 6, 4);
    await truthLoaded(b.truth, 'set', [chest.x, chest.y, chest.z, 'chest']);
    await truthLoaded(b.truth, 'container', [chest.x, chest.y, chest.z, 'clear']);
    // the file: 20 stone, 6 sea lanterns on them (placed after the stone), one snow layer (a build with snow is a job)
    const cells: FileCell[] = [];
    for (let x = 0; x < 10; x++) for (const z of [0, 1]) cells.push({ x, y: 0, z, name: 'stone' });
    for (let x = 0; x < 6; x++) cells.push({ x, y: 1, z: 0, name: 'sea_lantern' });
    cells.push({ x: 9, y: 0, z: 4, name: 'snow_layer', states: { height: 0 } });
    writeFileSync(join(builds, 'lamps.json'), layersFile('lamps', cells));
    await b.truth.ok('give', [b.name, 'stone', 20]);
    await b.truth.ok('give', [b.name, 'sea_lantern', 6]);
    await b.truth.ok('give', [b.name, 'snow_layer', 4]);
    await b.truth.ok('give', [b.name, 'dirt', 32]);
    await teleport(b, centre(home));
    await sleep(1500);
    await homeControlOf(b.task)!.logistics.scan(() => false, { force: true, retry: true });
    const at = { x: site.x, y: F, z: site.z + 3 };
    await teleport(b, centre({ x: site.x - 3, y: F, z: site.z }));
    await sleep(1500);
    const label = `file lamps at ${at.x} ${at.y} ${at.z}`;
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command(`!build file lamps ${at.x} ${at.y} ${at.z} fetch`);
    await b.reply((s) => s.startsWith(`building ${label}`), from, 60_000);
    // the bot's lanterns taken (before the stone under them is placed) and put in the home chest: no scan after it
    await buildCmd('clear', b.name, 'sea_lantern');
    await truthLoaded(b.truth, 'chestput', [chest.x, chest.y, chest.z, 'sea_lantern', 6, 1]);
    const end = await endFor(b, label, from, logFrom, 'home');
    await idle(b, 'the build over').catch(() => undefined);
    const cmp = await compare(b, cells, at);
    const logs = b.logs.slice(logFrom);
    say(`home: ${Date.now() - t0} ms; end ${end}; blocksdiff ${cmp.diffs} of ${cmp.compared} ${JSON.stringify(cmp.first)}`);
    say(`home: replies ${b.said.slice(from).join(' || ')}`);
    say(`home: logs ${logs.filter((l) => /build: (fetch|.*home chests|.*cannot|.*trip)|chests scan/.test(l)).slice(0, 30).join(' || ')}`);
    expect(end).toMatch(/: done, /);
    expect(logs.some((l) => l.includes('home chests are out of reach to read again: going home'))).toBe(true);
    expect(logs.some((l) => l.includes('!chests scan'))).toBe(false);
    expect(cmp.diffs).toBe(0);
  }, 1_200_000);
});
