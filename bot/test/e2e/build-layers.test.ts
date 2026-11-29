// e2e (tag @bds), Track B17 (docs/build.md "Layered blocks", decision 0146). On the Realm a house's snow layer cells
// (4 layers each) melted by its lights; the bill asked 4 a cell again, nothing could get snow, and a resume left the
// part-melted cells `another block`. On a flat, peaceful server with the truth pack (bds-build).
//   layers  snow layer cells of several heights and sea pickles of several counts, some cells set lower before the
//           build and one higher: the plan counts by layer, the build ends done with every layered cell at the file's
//           count, and the higher one said and left as it is
//   melt    snow layer cells beside a froglight, randomTickSpeed raised in the test world (restored after): the build
//           ends within its bound, the cells it could top up topped up, and it says how many cells stand in that light
//   get     a fetch build of snow layers with no snow at home and snow blocks near the bot: snowballs dug (`!get
//           snowball`), snow blocks and layers crafted, the layers placed; the snowballs a dig drops measured first
//   BUILD_LAYERS=1        run it (with BDS_E2E=1)
//   BUILD_LAYERS_ONLY     a regular expression of the cases to run (layers|melt|get)
//   BUILD_LAYERS_OUT      a file the summary lines are appended to
//   BUILD_LAYERS_END_MS   how long a case waits for its end line (default 600 000)
// Env: BUILD_BDS_HOST / BUILD_BDS_PORT / BUILD_BDS_CONTAINER (build-truth.ts), BUILD_VERBOSE=1, BUILD_LOG_FILE.
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/connection/types.ts';
import { writeSchem, type JavaCell } from '../../src/skills/build/formats/schem.ts';
import { buildCmd, clearArea, E2E, FEET_Y, prepareServer, privateArea, sleep, startBuildBot, teleport, truthLoaded, until, type BuildBot } from './build-truth.ts';

const F = FEET_Y;
const RUN = E2E && process.env.BUILD_LAYERS === '1';
const ONLY = process.env.BUILD_LAYERS_ONLY ? new RegExp(process.env.BUILD_LAYERS_ONLY) : undefined;
const want = (c: string): boolean => !ONLY || ONLY.test(c);
const OUT = process.env.BUILD_LAYERS_OUT;
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
/** The test world's randomTickSpeed (the server's default) and the one the melt case raises it to. */
const TICKS_DEFAULT = 1;
const TICKS_MELT = 60;
/** How long a case waits for its build's end line (BUILD_LAYERS_END_MS, ms). */
const END_MS = Number(process.env.BUILD_LAYERS_END_MS ?? 600_000);
/** The base round home (protectRadius): nothing in it is mined, so the get case's snow lies past it. */
const PROTECT = 8;

describe.skipIf(!RUN)('@bds build: layered blocks counted, topped up, got and kept (Track B17)', () => {
  const area = privateArea();
  const notes: string[] = [];
  const builds = RUN ? mkdtempSync(join(tmpdir(), 'bedrockbot-builds-')) : '';
  let bot: BuildBot | undefined;
  const home = { x: area.x, y: F, z: area.z };
  const say = (l: string): void => {
    notes.push(l);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${l}\n`);
  };
  const block = async (b: BuildBot, p: Vec3): Promise<{ name: string; states: Record<string, unknown> }> => {
    const r = await truthLoaded<{ typeId: string; states: Record<string, unknown> }>(b.truth, 'block', [p.x, p.y, p.z]);
    return { name: r.typeId.replace(/^minecraft:/, ''), states: r.states };
  };
  // (a sea pickle set alive, dead_bit false, is set in water, and the water runs out over the cells round it: set dead)
  const setLayered = (b: BuildBot, p: Vec3, name: string, state: string, n: number): Promise<unknown> => truthLoaded(b.truth, 'setblock', [p.x, p.y, p.z, name, `${state}=${n}`, ...(name === 'sea_pickle' ? ['dead_bit=true'] : [])]);
  const endOf = (b: BuildBot, label: string, from: number): string | undefined => b.said.slice(from).find((x) => (x.startsWith(`build ${label}:`) && /: (done|stopped)/.test(x)) || /^build: (nothing fetched|fetch for .* stopped)/.test(x));
  /** The end line; on a timeout the replies and the build log lines so far are kept in the notes first. */
  const endFor = async (b: BuildBot, label: string, from: number, logFrom: number, what: string): Promise<string> => {
    try {
      return await until(() => endOf(b, label, from), END_MS, 'the end line', 500);
    } catch (e) {
      say(`${what}: no end line; replies ${b.said.slice(from).join(' || ')}`);
      say(`${what}: logs ${b.logs.slice(logFrom).filter((l) => /build|fetch|place|skipped/.test(l)).slice(-40).join(' || ')}`);
      throw e;
    }
  };
  const idle = (b: BuildBot, what: string): Promise<true> => until(() => (b.processes.userProcesses().length === 0 ? true : undefined), 120_000, what, 500);

  beforeAll(async () => {
    await prepareServer();
    await buildCmd('gamerule', 'randomtickspeed', String(TICKS_DEFAULT));
    bot = await startBuildBot('Layers', builds, { home }, { settings: { autoUnload: false, autoMend: false, autoFly: false, protectRadius: PROTECT } });
    await teleport(bot, centre(home));
  }, 180_000);

  afterAll(async () => {
    await buildCmd('gamerule', 'randomtickspeed', String(TICKS_DEFAULT)).catch(() => undefined);
    if (bot) {
      await clearArea(bot.truth, home, 24, 6).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop().catch(() => undefined);
    }
    rmSync(builds, { recursive: true, force: true });
    console.log(`[build-layers e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 300_000);

  it.skipIf(!want('layers'))('layers: counted by layer, the lower cells topped up, the higher one said and left', async () => {
    const b = bot!;
    await teleport(b, centre(home));
    await clearArea(b.truth, home, 16, 6);
    await b.truth.ok('clear', [b.name]);
    // row 0: snow of 2, 4, 6 and 3 layers; row 2: pickles of 1, 2, 3 and 4 (cluster_count 0..3)
    const snowLayers = [2, 4, 6, 3];
    const pickles = [1, 2, 3, 4];
    const cells: JavaCell[] = [];
    snowLayers.forEach((n, i) => cells.push({ pos: { x: 2 * i, y: 0, z: 0 }, java: `snow[layers=${n}]` }));
    pickles.forEach((n, i) => cells.push({ pos: { x: 2 * i, y: 0, z: 2 }, java: `sea_pickle[pickles=${n},waterlogged=false]` }));
    writeFileSync(join(builds, 'layers.schem'), writeSchem({ x: 7, y: 1, z: 3 }, cells, 3));
    const site = { x: home.x + 3, y: F, z: home.z + 3 };
    const at = (x: number, z: number): Vec3 => ({ x: site.x + x, y: F, z: site.z + z });
    // set before: the 4-layer cell at 2 layers, the 3-layer cell at 6 (higher), the 3-pickle cell at 1, the 4-pickle at 2
    await setLayered(b, at(2, 0), 'snow_layer', 'height', 1);
    await setLayered(b, at(6, 0), 'snow_layer', 'height', 5);
    await setLayered(b, at(4, 2), 'sea_pickle', 'cluster_count', 0);
    await setLayered(b, at(6, 2), 'sea_pickle', 'cluster_count', 1);
    await b.truth.ok('give', [b.name, 'snow_layer', 32]);
    await b.truth.ok('give', [b.name, 'sea_pickle', 16]);
    await sleep(1500);
    const inv = b.built.mobility!.world.inventory;
    const before = { snow: inv.count('snow_layer'), pickle: inv.count('sea_pickle') };
    const seen: string[] = [];
    for (let i = 0; i < 4; i++) for (const z of [0, 2]) {
      const c = b.built.mobility!.world.blockAt(at(2 * i, z));
      const t = await block(b, at(2 * i, z));
      seen.push(`${2 * i},${z}: bot ${c?.name ?? '-'} ${JSON.stringify(c?.states ?? {})} / server ${t.name} ${JSON.stringify(t.states)}`);
    }
    say(`layers: before ${seen.join(' | ')}`);
    const label = `file layers at ${site.x} ${site.y} ${site.z}`;
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command(`!build file layers ${site.x} ${site.y} ${site.z}`);
    const end = await endFor(b, label, from, logFrom, 'layers');
    await idle(b, 'the build over').catch(() => undefined);
    const used = { snow: before.snow - inv.count('snow_layer'), pickle: before.pickle - inv.count('sea_pickle') };
    const got: string[] = [];
    for (let i = 0; i < 4; i++) {
      const s = await block(b, at(2 * i, 0));
      const p = await block(b, at(2 * i, 2));
      got.push(`snow ${snowLayers[i]}: ${s.name} height ${String(s.states.height)}; pickles ${pickles[i]}: ${p.name} ${String(p.states.cluster_count)}`);
    }
    say(`layers: ${Date.now() - t0} ms; replies ${b.said.slice(from).join(' || ')}`);
    say(`layers: used ${JSON.stringify(used)} (want snow 2 + 2 + 6 = 10 of the 15 a bare row takes, pickles 1 + 2 + 2 + 2 = 7 of 10)`);
    say(`layers: cells ${got.join(' | ')}`);
    say(`layers: logs ${b.logs.slice(logFrom).filter((l) => /build: (section|planned|snow|place|.*skipped)|topped|another block/.test(l)).slice(0, 30).join(' || ')}`);
    expect(end).toMatch(/: done/);
    expect(end).toContain('1 with more layers than the file (left)');
    // by layer: the 15 layers less the 2 in the lower cell and the higher cell's 3; the 10 pickles less the 1 + 2 there
    expect(used).toEqual({ snow: 10, pickle: 7 });
    expect(end).toContain('3 topped up');
    for (let i = 0; i < 4; i++) {
      const s = await block(b, at(2 * i, 0));
      expect(s.name).toBe('snow_layer');
      expect(Number(s.states.height)).toBe(i === 3 ? 5 : snowLayers[i]! - 1);
      const p = await block(b, at(2 * i, 2));
      expect(p.name).toBe('sea_pickle');
      expect(Number(p.states.cluster_count)).toBe(pickles[i]! - 1);
    }
  }, 900_000);

  it.skipIf(!want('melt'))('melt: snow beside a froglight with randomTickSpeed raised: the build ends within its bound and says how many cells melt', async () => {
    const b = bot!;
    await teleport(b, centre(home));
    await clearArea(b.truth, home, 16, 6);
    await b.truth.ok('clear', [b.name]);
    // a froglight with snow of 4 layers on three sides; one more cell 8 east (no light reaches it)
    const site = { x: home.x + 3, y: F, z: home.z + 3 };
    const light = { x: site.x + 1, y: F, z: site.z + 1 };
    await truthLoaded(b.truth, 'set', [light.x, light.y, light.z, 'ochre_froglight']);
    const cells: JavaCell[] = [
      { pos: { x: 0, y: 0, z: 1 }, java: 'snow[layers=4]' },
      { pos: { x: 2, y: 0, z: 1 }, java: 'snow[layers=4]' },
      { pos: { x: 1, y: 0, z: 0 }, java: 'snow[layers=4]' },
      { pos: { x: 9, y: 0, z: 1 }, java: 'snow[layers=4]' },
    ];
    writeFileSync(join(builds, 'melt.schem'), writeSchem({ x: 10, y: 1, z: 2 }, cells, 3));
    await b.truth.ok('give', [b.name, 'snow_layer', 64]);
    await sleep(1500);
    const label = `file melt at ${site.x} ${site.y} ${site.z}`;
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    let end: string;
    const after: string[] = [];
    try {
      await buildCmd('gamerule', 'randomtickspeed', String(TICKS_MELT));
      await b.command(`!build file melt ${site.x} ${site.y} ${site.z}`);
      end = await endFor(b, label, from, logFrom, 'melt');
      await idle(b, 'the build over').catch(() => undefined);
      for (const c of cells) {
        const s = await block(b, { x: site.x + c.pos.x, y: F, z: site.z + c.pos.z });
        after.push(`${c.pos.x} ${c.pos.z}: ${s.name} ${JSON.stringify(s.states.height ?? null)}`);
      }
    } finally {
      await buildCmd('gamerule', 'randomtickspeed', String(TICKS_DEFAULT));
    }
    const far = await block(b, { x: site.x + 9, y: F, z: site.z + 1 });
    say(`melt: ${Date.now() - t0} ms at randomTickSpeed ${TICKS_MELT}; end ${end}`);
    say(`melt: cells at the end ${after.join(' | ')}`);
    say(`melt: logs ${b.logs.slice(logFrom).filter((l) => /snow|melt|section|skipped|kept|not as wanted/.test(l)).slice(0, 40).join(' || ')}`);
    expect(end).toMatch(/: done/);
    expect(end).toContain('3 by a block light over 11 (they melt again)');
    expect(far.name).toBe('snow_layer');
    expect(Number(far.states.height)).toBe(3);
  }, 900_000);

  it.skipIf(!want('get'))('get: no snow at home, snow blocks near: snowballs dug, snow blocks and layers crafted and placed', async () => {
    const b = bot!;
    await teleport(b, centre(home));
    await clearArea(b.truth, home, 20, 6);
    await b.truth.ok('clear', [b.name]);
    const mob = b.built.mobility!;
    const inv = mob.world.inventory;
    await b.truth.ok('give', [b.name, 'iron_shovel', 1]);
    await b.truth.ok('give', [b.name, 'iron_pickaxe', 1]);
    await sleep(1000);
    // the drops measured first: a snow block and layers of 1, 4 and 8 dug with the shovel
    const drops: string[] = [];
    for (const [name, h] of [['snow', -1], ['snow_layer', 0], ['snow_layer', 3], ['snow_layer', 7]] as const) {
      const p = { x: home.x + 2, y: F, z: home.z };
      if (h < 0) await truthLoaded(b.truth, 'set', [p.x, p.y, p.z, name]);
      else await setLayered(b, p, name, 'height', h);
      await sleep(500);
      const n0 = inv.count('snowball');
      const r = await mob.skills.dig(p);
      await mob.skills.collect(6, 100);
      await sleep(1000);
      drops.push(`${name}${h >= 0 ? ` height ${h}` : ''}: ${inv.count('snowball') - n0} snowballs (${r.ok ? 'dug' : r.reason})`);
    }
    say(`get: drops with an iron shovel ${drops.join(', ')}`);
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'iron_shovel', 1]);
    await b.truth.ok('give', [b.name, 'dirt', 32]); // (the scaffold reserve: the test world has no stone to mine)
    // 8 snow blocks 12 to 15 west of home (past the base), a crafting table by home; nothing in any chest
    for (let i = 0; i < 8; i++) await truthLoaded(b.truth, 'set', [home.x - PROTECT - 4 - (i % 4), F, home.z - 2 + Math.floor(i / 4), 'snow']);
    await truthLoaded(b.truth, 'set', [home.x + 1, F, home.z - 2, 'crafting_table']);
    // 2 cells of 4 layers: 8 layers, 2 crafts of 6, 6 snow blocks, 24 snowballs
    const cells: JavaCell[] = [
      { pos: { x: 0, y: 0, z: 0 }, java: 'snow[layers=4]' },
      { pos: { x: 2, y: 0, z: 0 }, java: 'snow[layers=4]' },
    ];
    writeFileSync(join(builds, 'snowget.schem'), writeSchem({ x: 3, y: 1, z: 1 }, cells, 3));
    const site = { x: home.x + 3, y: F, z: home.z + 4 };
    await sleep(1500);
    const label = `file snowget at ${site.x} ${site.y} ${site.z}`;
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command(`!build file snowget ${site.x} ${site.y} ${site.z} fetch`);
    const end = await endFor(b, label, from, logFrom, 'get');
    await idle(b, 'the build over').catch(() => undefined);
    const left: string[] = [];
    for (let i = 0; i < 8; i++) left.push((await block(b, { x: home.x - PROTECT - 4 - (i % 4), y: F, z: home.z - 2 + Math.floor(i / 4) })).name);
    const got = [await block(b, site), await block(b, { x: site.x + 2, y: F, z: site.z })];
    say(`get: ${Date.now() - t0} ms; replies ${b.said.slice(from).join(' || ')}`);
    say(`get: snow blocks left ${left.filter((n) => n === 'snow').length} of 8; cells ${got.map((g) => `${g.name} ${String(g.states.height)}`).join(', ')}; carried snowball ${inv.count('snowball')}, snow ${inv.count('snow')}, snow_layer ${inv.count('snow_layer')}`);
    say(`get: logs ${b.logs.slice(logFrom).filter((l) => /fetch|get |mine|craft|snow/.test(l)).slice(0, 40).join(' || ')}`);
    expect(end).toMatch(/: done/);
    for (const g of got) {
      expect(g.name).toBe('snow_layer');
      expect(Number(g.states.height)).toBe(3);
    }
  }, 900_000);
});
