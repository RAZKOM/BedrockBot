// e2e (tag @bds), Track B19 (docs/build.md "What changes under a build", decision 0148). On the Realm a build cell that
// held water was left as `occupied`, cells a creeper blew away after they were placed were never placed again, and an
// end line listed a cell the melt round had topped up and was cut at the chat limit before its melt count. On a flat,
// peaceful server with the truth pack (bds-build), whose blocksdiff compares the states it is given.
//   water    a 5 x 2 x 5 file whose lower layer is a pit of water (two sources, flowing over the rest), and a 3 x 2 x 3
//            one over lava: cells the file wants solid and cells it leaves empty hold a source or flowing liquid; each
//            build ends done, 0 skipped, the liquid in its empty cells drained, and the blocks compared 0 differences
//   undone   a fetch build of 10 quartz blocks, 20 stone and a snow layer (a job); once its first section is done the
//            10 placed quartz cells are set to air; 3 spare quartz carried, 3 in a home chest and none anywhere else:
//            the job places 6 again and stops with the cells undone since placed; a /give and a resume: done, 0 differences
//   layers   snow by a froglight with randomTickSpeed raised (as build-layers' melt case) and 8 kinds nothing has
//            (`fetch skip missing`): the end line keeps its counts whole (the snow note), the lists after them cut
//   BUILD_CHANGED=1        run it (with BDS_E2E=1)
//   BUILD_CHANGED_ONLY     a regular expression of the cases to run (water|undone|layers)
//   BUILD_CHANGED_OUT      a file the summary lines are appended to
//   BUILD_CHANGED_END_MS   how long a case waits for its end line (default 600 000)
// Env: BUILD_BDS_HOST / BUILD_BDS_PORT / BUILD_BDS_CONTAINER (build-truth.ts), BUILD_VERBOSE=1, BUILD_LOG_FILE.
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { homeControlOf } from '../../src/chat/commands-home.ts';
import type { Vec3 } from '../../src/connection/types.ts';
import { writeSchem, type JavaCell } from '../../src/skills/build/formats/schem.ts';
import { LINE_BYTES, REPLY_LINES, wrapLine } from '../../src/skills/build/reply.ts';
import { buildCmd, clearArea, E2E, FEET_Y, prepareServer, privateArea, sleep, startBuildBot, teleport, truthLoaded, until, type BuildBot } from './build-truth.ts';

const F = FEET_Y;
const RUN = E2E && process.env.BUILD_CHANGED === '1';
const ONLY = process.env.BUILD_CHANGED_ONLY ? new RegExp(process.env.BUILD_CHANGED_ONLY) : undefined;
const want = (c: string): boolean => !ONLY || ONLY.test(c);
const OUT = process.env.BUILD_CHANGED_OUT;
const END_MS = Number(process.env.BUILD_CHANGED_END_MS ?? 600_000);
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
const TICKS_DEFAULT = 1;
const TICKS_MELT = 60;

describe.skipIf(!RUN)('@bds build: what changes under a build (Track B19)', () => {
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
  const block = async (b: BuildBot, p: Vec3): Promise<{ name: string; states: Record<string, unknown> }> => {
    const r = await truthLoaded<{ typeId: string; states: Record<string, unknown> }>(b.truth, 'block', [p.x, p.y, p.z]);
    return { name: r.typeId.replace(/^minecraft:/, ''), states: r.states };
  };
  /** The end line of the build `label` (done or stopped), or a refusal of its fetch. */
  const endOf = (b: BuildBot, label: string, from: number): string | undefined => b.said.slice(from).find((x) => (x.startsWith(`build ${label}:`) && /: (done|stopped)/.test(x)) || /^build: (nothing fetched|fetch for .* stopped)/.test(x));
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
  /** The file's cells at `at` against the world (ids; the rest of the box air). */
  async function compare(b: BuildBot, size: Vec3, cells: JavaCell[], at: Vec3): Promise<{ diffs: number; compared: number; first: unknown[] }> {
    // (a Java snow block with layers is Bedrock's snow_layer)
    const cellAt = new Map(cells.map((x) => [`${x.pos.x},${x.pos.y},${x.pos.z}`, x.java.startsWith('snow[') ? 'snow_layer' : x.java.replace(/\[.*$/, '')] as const));
    let diffs = 0;
    let compared = 0;
    const first: unknown[] = [];
    for (let y = 0; y < size.y; y++) {
      const d = await b.truth.blocksDiff({ x: at.x, y: at.y + y, z: at.z }, { x: at.x + size.x - 1, y: at.y + y, z: at.z + size.z - 1 }, (p) => cellAt.get(`${p.x - at.x},${p.y - at.y},${p.z - at.z}`) ?? 'air');
      diffs += d.diffs;
      compared += d.count;
      first.push(...d.first.slice(0, 10));
    }
    return { diffs, compared, first };
  }
  async function freshSite(b: BuildBot): Promise<void> {
    await teleport(b, centre(home));
    await clearArea(b.truth, home, 16, 6);
    await b.truth.ok('clear', [b.name]);
  }

  beforeAll(async () => {
    await prepareServer();
    await buildCmd('gamerule', 'randomtickspeed', String(TICKS_DEFAULT));
    bot = await startBuildBot('Changed', builds, { home }, { values: { buildProgress: join(builds, 'progress.json') }, settings: { autoUnload: false, autoMend: false, autoFly: false } });
    await teleport(bot, centre(home));
  }, 180_000);

  afterAll(async () => {
    await buildCmd('gamerule', 'randomtickspeed', String(TICKS_DEFAULT)).catch(() => undefined);
    if (bot) {
      await truthLoaded(bot.truth, 'container', [chest.x, chest.y, chest.z, 'clear']).catch(() => undefined);
      await clearArea(bot.truth, home, 20, 6).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop().catch(() => undefined);
    }
    rmSync(builds, { recursive: true, force: true });
    console.log(`[build-changed e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 300_000);

  /**
   * A file of `n` x 2 x `n` at `site` (its lower layer in the ground, F - 1): a ring of stone on both layers and the
   * lower layer's middle cell stone when `mid`; the rest empty. The lower layer a pit with two sources of `liquid` in
   * it, one in an empty cell and one in a ring cell, flowing over the rest.
   */
  async function wetSite(b: BuildBot, name: string, site: Vec3, n: number, liquid: 'water' | 'lava', mid: boolean): Promise<{ cells: JavaCell[]; size: Vec3; at: Vec3 }> {
    const cells: JavaCell[] = [];
    const m = (n - 1) / 2;
    for (let y = 0; y < 2; y++) {
      for (let x = 0; x < n; x++) {
        for (let z = 0; z < n; z++) {
          const ring = x === 0 || z === 0 || x === n - 1 || z === n - 1;
          if (ring || (y === 0 && mid && x === m && z === m)) cells.push({ pos: { x, y, z }, java: 'stone' });
        }
      }
    }
    const size = { x: n, y: 2, z: n };
    writeFileSync(join(builds, `${name}.schem`), writeSchem(size, cells, 3));
    const at = { x: site.x, y: F - 1, z: site.z };
    // the pit (the ground round it holds the liquid in): a source in an empty cell and one in a ring cell; it flows
    // over the rest of the pit (on the ground, a source over a source spreads nothing)
    await truthLoaded(b.truth, 'fill', [at.x, F - 1, at.z, at.x + n - 1, F - 1, at.z + n - 1, 'air']);
    const inner = n > 3 ? 1 : m;
    // (by the console's setblock: the truth pack's set gives no block update, and a water source set so never flows)
    await buildCmd('setblock', String(at.x + inner), String(F - 1), String(at.z + inner), liquid);
    await buildCmd('setblock', String(at.x), String(F - 1), String(at.z + n - 2), liquid);
    // (and a block set and taken away beside each: the block update that starts the flow)
    for (const [x, z] of [[inner + 1, inner], [0, n - 1]] as const) {
      await buildCmd('setblock', String(at.x + x), String(F - 1), String(at.z + z), 'stone');
      await buildCmd('setblock', String(at.x + x), String(F - 1), String(at.z + z), 'air');
    }
    return { cells, size, at };
  }
  /** What each cell of the file holds now: `solid` (the file's stone) or `empty` cells, by block name. */
  async function liquids(b: BuildBot, cells: JavaCell[], size: Vec3, at: Vec3): Promise<string> {
    const solid = new Set(cells.map((c) => `${c.pos.x},${c.pos.y},${c.pos.z}`));
    const by = new Map<string, number>();
    for (let y = 0; y < size.y; y++) {
      for (let x = 0; x < size.x; x++) {
        for (let z = 0; z < size.z; z++) {
          const s = await block(b, { x: at.x + x, y: at.y + y, z: at.z + z });
          const k = `${solid.has(`${x},${y},${z}`) ? 'solid' : 'empty'} ${s.name}${s.name.includes('water') || s.name.includes('lava') ? ` ${String(s.states.liquid_depth)}` : ''}`;
          by.set(k, (by.get(k) ?? 0) + 1);
        }
      }
    }
    return [...by].map(([k, v]) => `${v} ${k}`).join(', ');
  }

  it.skipIf(!want('water'))('water: cells that hold water or lava, a source or flowing, are placed into or drained: done, 0 skipped, 0 differences', async () => {
    const b = bot!;
    await freshSite(b);
    await b.truth.ok('give', [b.name, 'stone', 64]);
    await b.truth.ok('give', [b.name, 'dirt', 64]);
    for (const [name, liquid, n, site] of [
      ['wetwater', 'water', 5, { x: home.x + 4, y: F, z: home.z + 4 }],
      ['wetlava', 'lava', 3, { x: home.x - 8, y: F, z: home.z + 4 }],
    ] as const) {
      await teleport(b, centre(home));
      const { cells, size, at } = await wetSite(b, name, site, n, liquid, liquid === 'water');
      await sleep(liquid === 'lava' ? 8000 : 4000); // (the liquid flows over the pit: lava 30 ticks a cell)
      say(`water ${name}: before ${await liquids(b, cells, size, at)}`);
      const label = `file ${name} at ${at.x} ${at.y} ${at.z}`;
      const from = b.said.length;
      const logFrom = b.logs.length;
      const t0 = Date.now();
      await b.command(`!build file ${name} ${at.x} ${at.y} ${at.z}`);
      const end = await endFor(b, label, from, logFrom, name);
      await idle(b, 'the build over').catch(() => undefined);
      await sleep(2000);
      const cmp = await compare(b, size, cells, at);
      say(`water ${name}: ${Date.now() - t0} ms; replies ${b.said.slice(from).join(' || ')}`);
      say(`water ${name}: after ${await liquids(b, cells, size, at)}; blocksdiff ${cmp.diffs} of ${cmp.compared} ${JSON.stringify(cmp.first)}`);
      say(`water ${name}: logs ${b.logs.slice(logFrom).filter((l) => /build: (section|planned|drain|liquid|job)|skipped|occupied/.test(l)).slice(0, 30).join(' || ')}`);
      expect(end).toMatch(/: done, \d+ \/ \d+ placed, 0 skipped/);
      expect(end).toMatch(/drained/);
      expect(cmp.diffs).toBe(0);
    }
  }, 900_000);

  it.skipIf(!want('undone'))('undone: placed cells set to air while a round runs are placed again; what cannot be got is said; a resume ends done', async () => {
    const b = bot!;
    await freshSite(b);
    await truthLoaded(b.truth, 'set', [chest.x, chest.y, chest.z, 'chest']);
    await truthLoaded(b.truth, 'container', [chest.x, chest.y, chest.z, 'clear']);
    // the file: a row of 10 quartz blocks; beside it a row of stone 2 high (20); one snow layer (a build with snow runs
    // as a job: a small fetch build that fits after its first fetch runs as one plain run, which reads no cell again)
    const cells: JavaCell[] = [];
    for (let x = 0; x < 10; x++) {
      cells.push({ pos: { x, y: 0, z: 0 }, java: 'quartz_block' });
      cells.push({ pos: { x, y: 0, z: 2 }, java: 'stone' }, { pos: { x, y: 1, z: 2 }, java: 'stone' });
    }
    cells.push({ pos: { x: 9, y: 0, z: 8 }, java: 'snow[layers=1]' });
    const size = { x: 10, y: 2, z: 9 };
    writeFileSync(join(builds, 'undone.schem'), writeSchem(size, cells, 3));
    // carried: the 10 quartz and 3 spare, 12 stone (the build runs out at 12: a round for the rest); home: 3 quartz and
    // the stone; no quartz anywhere else
    await b.truth.ok('give', [b.name, 'quartz_block', 13]);
    await b.truth.ok('give', [b.name, 'stone', 12]);
    await b.truth.ok('give', [b.name, 'dirt', 32]);
    await b.truth.ok('give', [b.name, 'snow_layer', 4]);
    await truthLoaded(b.truth, 'chestput', [chest.x, chest.y, chest.z, 'quartz_block', 3, 1]);
    await truthLoaded(b.truth, 'chestput', [chest.x, chest.y, chest.z, 'stone', 32, 1]);
    await teleport(b, centre(home));
    await sleep(1500);
    await homeControlOf(b.task)!.logistics.scan(() => false, { force: true, retry: true });
    const site = { x: home.x + 3, y: F, z: home.z + 4 };
    const label = `file undone at ${site.x} ${site.y} ${site.z}`;
    let from = b.said.length;
    let logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command(`!build file undone ${site.x} ${site.y} ${site.z} fetch`);
    // the first section done (the quartz row and the stone, with a fetch round for the stone), the row is blown away
    // while the bot walks to the snow cell: the section's check is past, the one before `done` finds them (the bot's own
    // world model read at once)
    await until(() => (b.logs.slice(logFrom).some((l) => l.includes(' build: section 2 of ')) ? true : undefined), 300_000, 'the second section', 50);
    const world = b.built.mobility!.world;
    const quartz: string[] = [];
    for (let x = 0; x < 10; x++) quartz.push(world.blockAt({ x: site.x + x, y: F, z: site.z })?.name ?? '?');
    await truthLoaded(b.truth, 'fill', [site.x, F, site.z, site.x + 9, F, site.z, 'air']);
    say(`undone: at section 2 the quartz row held ${quartz.filter((n) => n === 'quartz_block').length} of 10 quartz (${Date.now() - t0} ms): set to air`);
    const end = await endFor(b, label, from, logFrom, 'undone');
    await idle(b, 'the build over').catch(() => undefined);
    const back: string[] = [];
    for (let x = 0; x < 10; x++) back.push((await block(b, { x: site.x + x, y: F, z: site.z })).name);
    say(`undone: ${Date.now() - t0} ms; end ${end}; the row holds ${back.filter((n) => n === 'quartz_block').length} quartz again`);
    say(`undone: replies ${b.said.slice(from).join(' || ')}`);
    say(`undone: logs ${b.logs.slice(logFrom).filter((l) => /build: (section|fetch round|.*gone since|.*undone|cannot)/.test(l)).slice(0, 30).join(' || ')}`);
    expect(quartz.filter((n) => n === 'quartz_block').length).toBe(10);
    expect(end).toMatch(/: stopped at /);
    expect(end).toMatch(/10 quartz_block cells undone since placed \(a blast or a player\?\)/);
    expect(end).toMatch(/quartz_block/);
    // (the 3 carried at least; the chest's 3 too when the round takes what it can get before it stops)
    expect(back.filter((n) => n === 'quartz_block').length).toBeGreaterThanOrEqual(3);
    // (the cells not there now are off the count: 20 stone, the snow layer and the quartz back)
    expect(end).toContain(`stopped at ${21 + back.filter((n) => n === 'quartz_block').length} / 31 placed`);
    // the rest given, a resume: done
    await b.truth.ok('give', [b.name, 'quartz_block', 4]);
    await sleep(1500);
    from = b.said.length;
    logFrom = b.logs.length;
    await b.command('!build resume');
    const end2 = await endFor(b, label, from, logFrom, 'undone resume');
    await idle(b, 'the build over').catch(() => undefined);
    const cmp = await compare(b, size, cells, site);
    say(`undone: resumed ${end2}; blocksdiff ${cmp.diffs} of ${cmp.compared} ${JSON.stringify(cmp.first)}`);
    say(`undone: resume replies ${b.said.slice(from).join(' || ')}`);
    expect(end2).toMatch(/: done, /);
    expect(cmp.diffs).toBe(0);
  }, 900_000);

  it.skipIf(!want('layers'))('layers: snow that melts and 8 kinds nothing has: the end line keeps its counts whole, the lists after them', async () => {
    const b = bot!;
    await freshSite(b);
    await truthLoaded(b.truth, 'set', [chest.x, chest.y, chest.z, 'chest']);
    await truthLoaded(b.truth, 'container', [chest.x, chest.y, chest.z, 'clear']);
    const site = { x: home.x + 3, y: F, z: home.z + 3 };
    const light = { x: site.x + 1, y: F, z: site.z + 1 };
    await truthLoaded(b.truth, 'set', [light.x, light.y, light.z, 'ochre_froglight']);
    const cells: JavaCell[] = [
      { pos: { x: 0, y: 0, z: 1 }, java: 'snow[layers=4]' },
      { pos: { x: 2, y: 0, z: 1 }, java: 'snow[layers=4]' },
      { pos: { x: 1, y: 0, z: 0 }, java: 'snow[layers=4]' },
      { pos: { x: 9, y: 0, z: 1 }, java: 'snow[layers=4]' },
    ];
    const none = ['light_blue_glazed_terracotta', 'magenta_glazed_terracotta', 'lime_glazed_terracotta', 'purple_glazed_terracotta', 'cyan_glazed_terracotta', 'orange_glazed_terracotta', 'pink_glazed_terracotta', 'yellow_glazed_terracotta'];
    none.forEach((java, i) => cells.push({ pos: { x: 2 * i, y: 0, z: 4 }, java }));
    writeFileSync(join(builds, 'meltandmissinglongname.schem'), writeSchem({ x: 16, y: 1, z: 5 }, cells, 3));
    await b.truth.ok('give', [b.name, 'snow_layer', 64]);
    await b.truth.ok('give', [b.name, 'dirt', 32]);
    await teleport(b, centre(home));
    await sleep(1500);
    await homeControlOf(b.task)!.logistics.scan(() => false, { force: true, retry: true });
    const label = `file meltandmissinglongname at ${site.x} ${site.y} ${site.z}`;
    const from = b.said.length;
    const logFrom = b.logs.length;
    let end: string;
    try {
      await buildCmd('gamerule', 'randomtickspeed', String(TICKS_MELT));
      await b.command(`!build file meltandmissinglongname ${site.x} ${site.y} ${site.z} fetch skip missing`);
      end = await endFor(b, label, from, logFrom, 'layers');
      await idle(b, 'the build over').catch(() => undefined);
    } finally {
      await buildCmd('gamerule', 'randomtickspeed', String(TICKS_DEFAULT));
    }
    // (the end line as said: its first chat line and the lines that follow it, at most REPLY_LINES)
    const i = b.said.indexOf(end, from);
    const said: string[] = [end];
    for (const l of b.said.slice(i + 1)) {
      if (said.length > REPLY_LINES || /^build(ing)? /.test(l)) break;
      said.push(l);
    }
    const all = said.join(' ');
    const lines = wrapLine(all, LINE_BYTES);
    say(`layers: end (${said.length} chat lines, ${Buffer.byteLength(all)} bytes) ${said.join(' || ')}`);
    say(`layers: replies ${b.said.slice(from).join(' || ')}`);
    say(`layers: logs ${b.logs.slice(logFrom).filter((l) => /snow|melt|section|skipped|refused|states/.test(l)).slice(0, 30).join(' || ')}`);
    expect(end).toMatch(/: done, /);
    expect(end).toMatch(/snow: .*3 by a block light over 11 \(they melt again\)/);
    expect(all).not.toMatch(/with other states/);
    expect(said.length).toBeLessThanOrEqual(REPLY_LINES);
    expect(lines.length).toBeLessThanOrEqual(REPLY_LINES);
    expect(all).toMatch(/8 refused/);
  }, 900_000);
});
