// e2e (tag @bds), docs/build.md "The end check", decision 0160 addendum (Track B30): `done` is true. On the Realm a map
// art's end pixel check was dropped when its own walk to a part not loaded paused the build (the end line had no
// `map pixels:` part), and a restart's resume kept cells done whose chunks were not loaded and ended `done` over cells
// that were gone. On a flat, peaceful server with the truth pack (bds-build), the bot asking for a chunk radius of
// BUILD_ENDCHECK_VIEW (4: about 64 blocks; its world model drops the columns 2 chunks past that), so no spot sees the
// whole art, as no spot on the Realm (a chunk radius of 10) sees the four corners of a 2 x 2 art:
//   art      a flat map art two map squares wide and 2 deep (512 cells, 2 kinds, carried), `!build file <art> map <x>
//            <y> <z>` from its west end; once the bot stands 200 blocks east of the west end, a placed cell there is set
//            to air by the console (a ticking area keeps its chunk loaded on the server; the bot's view does not reach
//            it). Passes when it ends done with the cell placed again, `end check: 512 cells read (N walks ...)` and
//            `map pixels: 512 checked, 1 fixed`, and blocksdiff 0 over the art.
//   restart  (after art) the bot goes away; 6 cells at the art's east end are set to air; it comes back at the west
//            end (the east end out of its view) and `!build resume`: the reply keeps them done (not loaded); the end
//            check walks there and places them again. Passes when it ends done, says the 6 cells (`6 cells ... gone`,
//            `6 cells undone since placed, 6 placed again`) and blocksdiff is 0.
//   box      (Track B33, decision 0160 addendum 4; on its own) a small file build (a ring of cobblestone 5 high, a
//            roof of oak planks: 105 cells, a plain run), built to done; then 5 of its cells set to air and 3 to stone
//            by the console, and `!build resume`. Passes when the resume reads the build and goes on (before: `is done
//            (nothing to resume)`), the 5 are placed again, the end line keeps the file's total (`102 / 105 placed`)
//            and says the 3 (`3 cells hold another block (left as they are): ...`), blocksdiff shows only the 3, and a
//            second resume answers done with the 3 said. Track B34 (decision 0160 addendum 5): before the resume the
//            bot carries exactly what the 5 cells need (3 cobblestone, 2 oak planks) and dirt for its scaffold, so the
//            resume goes on only when its bill leaves the 3 held cells out. With BUILD_ENDCHECK_BEFORE=1 it asserts the
//            base's answer (the resume refused: `need 3 more cobblestone`).
//   BUILD_ENDCHECK=1        run it (with BDS_E2E=1)
//   BUILD_ENDCHECK_ONLY     a regular expression of the cases to run (art|restart|box; restart needs art)
//   BUILD_ENDCHECK_OUT      a file the summary lines are appended to
//   BUILD_ENDCHECK_VIEW     the bot's chunk radius (4)
//   BUILD_ENDCHECK_END_MS   how long a case waits for its end line (default 1 200 000)
// Env: BUILD_BDS_HOST / BUILD_BDS_PORT / BUILD_BDS_CONTAINER (build-truth.ts), BUILD_VERBOSE=1, BUILD_LOG_FILE.
import { randomInt } from 'node:crypto';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/connection/types.ts';
import { mapLayout } from '../../src/skills/build/mapart.ts';
import { buildCmd, clearArea, E2E, FEET_Y, prepareServer, sleep, startBuildBot, teleport, truthLoaded, until, type BuildBot, type BuildBotExtra } from './build-truth.ts';

const F = FEET_Y;
const RUN = E2E && process.env.BUILD_ENDCHECK === '1';
const ONLY = process.env.BUILD_ENDCHECK_ONLY ? new RegExp(process.env.BUILD_ENDCHECK_ONLY) : undefined;
const want = (c: string): boolean => !ONLY || ONLY.test(c);
const OUT = process.env.BUILD_ENDCHECK_OUT;
const VIEW = Number(process.env.BUILD_ENDCHECK_VIEW ?? 4);
const END_MS = Number(process.env.BUILD_ENDCHECK_END_MS ?? 1_200_000);
const W = 256;
const D = 2;
const KINDS = ['white_wool', 'stone'];
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });

describe.skipIf(!RUN)('@bds build: the end check reads what it counts done, part by part (Track B30)', () => {
  const notes: string[] = [];
  const builds = RUN ? mkdtempSync(join(tmpdir(), 'bedrockbot-builds-')) : '';
  const progressFile = join(builds, 'progress.json');
  let bot: BuildBot | undefined;
  // two map squares far out (west to east); the art's cells at the ground's level
  const corner = { x: 128 * (520 + randomInt(30)) - 64, z: 128 * (520 + randomInt(30)) - 64 };
  const layout = mapLayout({ x: W, z: D }, corner);
  const west = { x: layout.x + 2, y: F, z: layout.z - 4 };
  const name = 'endart';
  const extra: BuildBotExtra = { values: { buildProgress: progressFile }, settings: { autoUnload: false, autoMend: false, autoFly: false, buildResume: false }, viewDistance: VIEW };
  const ticking = ['b30west', 'b30east'];
  // the art's kinds at random (a fixed seed: the same art every run)
  const kinds: string[] = [];
  let seed = 7;
  for (let i = 0; i < W * D; i++) {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    kinds.push(KINDS[seed % KINDS.length]!);
  }
  const kindAt = (x: number, z: number): string => kinds[z * W + x]!;
  const cellOf = (x: number, z: number): Vec3 => ({ x: layout.x + x, y: F, z: layout.z + z });
  const need = new Map<string, number>();
  for (const k of kinds) need.set(k, (need.get(k) ?? 0) + 1);
  let done = false;
  const say = (l: string): void => {
    notes.push(l);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${l}\n`);
  };

  /** The art's strip cleared in parts, the bot beside each (the truth pack fills loaded chunks only). */
  const clearSite = async (b: BuildBot): Promise<void> => {
    for (let x = 0; x < W; x += 32) {
      await teleport(b, centre({ x: layout.x + x + 16, y: F, z: layout.z - 4 }));
      await sleep(1000);
      await clearArea(b.truth, { x: layout.x + x + 16, z: layout.z + 1 }, 22, 6);
    }
  };

  /** blocksdiff over the art (its cells, air over them), in parts of 32 with the bot beside each. */
  const compare = async (b: BuildBot): Promise<{ diffs: number; compared: number; first: unknown[] }> => {
    let diffs = 0;
    let compared = 0;
    const first: unknown[] = [];
    for (let x0 = 0; x0 < W; x0 += 32) {
      await teleport(b, centre({ x: layout.x + x0 + 16, y: F, z: layout.z - 4 }));
      await sleep(1500);
      for (let y = F; y <= F + 2; y++) {
        const run = () => b.truth.blocksDiff({ x: layout.x + x0, y, z: layout.z }, { x: layout.x + x0 + 31, y, z: layout.z + D - 1 }, (p) => (y === F ? kindAt(p.x - layout.x, p.z - layout.z) : 'air'));
        const d = await run().catch(async () => (await sleep(3000), run()));
        diffs += d.diffs;
        compared += d.count;
        first.push(...d.first.slice(0, 5));
      }
    }
    return { diffs, compared, first };
  };

  /** The bot's own blocks: each kind's need and 8 more (a cell placed again). */
  const giveBlocks = async (b: BuildBot): Promise<void> => {
    await b.truth.ok('clear', [b.name]);
    for (const [k, n] of need) for (let left = n + 8; left > 0; left -= 64) await b.truth.ok('give', [b.name, k, Math.min(64, left)]);
  };

  /** The end line of the build after `from`, and the log lines of the end check after `logFrom`. */
  const endOf = async (b: BuildBot, from: number, logFrom: number, t0: number): Promise<{ end: string; s: number; logs: string[] }> => {
    let end: string;
    try {
      end = await until(() => b.said.slice(from).find((x) => new RegExp(`^build file ${name}.*: (done|stopped)`).test(x)), END_MS, 'the end line', 1000);
    } catch (e) {
      say(`no end line; status ${b.build.status()}; logs ${b.logs.slice(logFrom).filter((l) => l.includes('build: ')).slice(-30).join(' || ')}`);
      throw e;
    }
    const s = (Date.now() - t0) / 1000;
    // (the rest of a long end line: its next lines)
    await sleep(1500);
    const i = b.said.indexOf(end, from);
    const whole = [end, ...b.said.slice(i + 1, i + 4).filter((x) => !/^(build|resuming|building) /.test(x))].join(' ');
    const logs = b.logs.slice(logFrom).filter((l) => /build: (end check|map pixels|\d+ cells? placed before|one more try|section \d+ of)/.test(l));
    return { end: whole, s, logs };
  };

  beforeAll(async () => {
    writeFileSync(join(builds, `${name}.json`), JSON.stringify({ name, layers: [[0, 1].map((z) => Array.from({ length: W }, (_, x) => (kindAt(x, z) === 'stone' ? 'S' : 'W')).join(''))], legend: { S: { name: 'stone' }, W: { name: 'white_wool' } } }));
    await prepareServer();
    bot = await startBuildBot('EndChk', builds, {}, { ...extra, at: centre(west) });
    // the art's ends kept loaded on the server (the console sets their cells while the bot is far away or gone); a
    // run stopped before its afterAll leaves its areas, and an add under a name taken fails: removed first
    for (const t of ticking) await buildCmd('tickingarea', 'remove', t).catch(() => undefined);
    await buildCmd('tickingarea', 'add', 'circle', String(layout.x + 8), String(F), String(layout.z), '1', ticking[0]!).catch(() => undefined);
    await buildCmd('tickingarea', 'add', 'circle', String(layout.x + W - 8), String(F), String(layout.z), '1', ticking[1]!).catch(() => undefined);
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await bot.command('!build stop').catch(() => undefined);
      for (let x = 0; x < W; x += 32) {
        await teleport(bot, centre({ x: layout.x + x + 16, y: F, z: layout.z - 4 })).catch(() => undefined);
        await clearArea(bot.truth, { x: layout.x + x + 16, z: layout.z + 1 }, 22, 6).catch(() => undefined);
      }
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop().catch(() => undefined);
    }
    for (const t of ticking) await buildCmd('tickingarea', 'remove', t).catch(() => undefined);
    rmSync(builds, { recursive: true, force: true });
    console.log(`[build-endcheck e2e] corner ${corner.x} ${corner.z}, chunk radius ${VIEW}\n  ${notes.join('\n  ')}`);
  }, 900_000);

  it.skipIf(!want('art'))('art: a cell broken where the bot no longer sees is read by the end check, placed again and said; `map pixels:` on the end line', async () => {
    const b = bot!;
    await clearSite(b);
    await teleport(b, centre(west));
    await giveBlocks(b);
    await sleep(2000);
    const unload = b.built.mobility!.world.chunks.unloadDistance;
    say(`art: ${W} x ${D} (${W * D} cells: ${[...need].map(([k, n]) => `${n} ${k}`).join(', ')}) at ${layout.x} ${F} ${layout.z}; the bot's world model drops columns ${unload} chunks from it (${unload * 16} blocks)`);
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command(`!build file ${name} map ${corner.x + 10} ${F} ${corner.z}`);
    const start = await b.reply((x) => x.startsWith('building ') || x.startsWith('build: '), from, 120_000);
    say(`art: start: ${start}`);
    expect(start).toMatch(new RegExp(`^building file ${name} map`));
    // the bot 200 east of the west end: a placed cell there set to air (the server has its chunk; the bot does not)
    const broken = cellOf(3, 0);
    let brokeAt: number | undefined;
    let failedAt = 0;
    const watch = setInterval(() => {
      const p = b.task.position();
      if (brokeAt !== undefined || !p || p.x < layout.x + 200 || Date.now() - failedAt < 5000) return;
      brokeAt = -1;
      void (async () => {
        const d = await b.truth.blocksDiff(broken, broken, () => kindAt(3, 0));
        if (d.diffs) {
          brokeAt = undefined; // (not placed yet: looked at again)
          return;
        }
        await truthLoaded(b.truth, 'set', [broken.x, broken.y, broken.z, 'air']);
        brokeAt = (Date.now() - t0) / 1000;
        say(`art: ${broken.x} ${broken.y} ${broken.z} (${kindAt(3, 0)}) set to air at ${brokeAt.toFixed(0)} s, the bot at x ${p.x.toFixed(0)} (${(p.x - broken.x).toFixed(0)} blocks east of it; chunk ${Math.floor(broken.x / 16)} known to it: ${b.built.mobility!.world.blockAt(broken)?.name ?? 'no'})`);
      })().catch((e: unknown) => {
        brokeAt = undefined;
        failedAt = Date.now();
        say(`art: the break failed: ${e instanceof Error ? e.message : String(e)}`);
      });
    }, 250);
    let r: Awaited<ReturnType<typeof endOf>>;
    try {
      r = await endOf(b, from, logFrom, t0);
    } finally {
      clearInterval(watch);
    }
    say(`art: end (${r.s.toFixed(0)} s): ${r.end}`);
    for (const l of r.logs.filter((x) => /end check|map pixels/.test(x))) say(`art: ${l.replace(/^.*?build: /, 'build: ')}`);
    // (the restart case goes on from a done art: on the source before too, for its own before numbers)
    done = new RegExp(`^build file ${name}.*: done, `).test(r.end);
    await until(() => (b.processes.userProcesses().length === 0 ? true : undefined), 120_000, 'the build over').catch(() => undefined);
    const cmp = await compare(b);
    say(`art: blocksdiff ${cmp.diffs} of ${cmp.compared} ${JSON.stringify(cmp.first.slice(0, 6))}`);
    expect(brokeAt).toBeGreaterThan(0);
    expect(r.end).toMatch(new RegExp(`^build file ${name}.*: done, ${W * D} / ${W * D} placed, 0 skipped`));
    expect(r.end).toMatch(/end check: 512 cells read \(\d+ walks? to parts not loaded\)/);
    // (the cell is placed again by the pixel check, or by the section check of the cells placed before when the job goes
    // on after the end check's walk loaded it: either way said)
    expect(r.end).toMatch(/map pixels: 512 checked, [01] fixed/);
    expect(r.end).toMatch(/map pixels: 512 checked, 1 fixed|1 cell undone since placed, 1 placed again/);
    expect(cmp.diffs).toBe(0);
  }, 2_400_000);

  it.skipIf(!want('restart'))('restart: cells broken while the bot is away, out of its view at the resume: kept done unread, then read, placed again and said', async () => {
    if (!done) throw new Error('the art case did not end done');
    let b = bot!;
    const who = b.name;
    // 6 cells at the east end set to air as the bot goes away (its world model goes with it; their chunks are kept
    // loaded on the server by the ticking area)
    const gone = [cellOf(W - 6, 0), cellOf(W - 5, 0), cellOf(W - 4, 0), cellOf(W - 6, 1), cellOf(W - 5, 1), cellOf(W - 4, 1)];
    for (const c of gone) await truthLoaded(b.truth, 'set', [c.x, c.y, c.z, 'air'], 60_000);
    say(`restart: ${gone.length} cells at x ${gone[0]!.x} to ${gone[2]!.x} set to air, then the bot went away`);
    await b.stop();
    bot = undefined;
    await sleep(5000);
    // back at the west end (this server's offline players come back at the world spawn and empty-handed)
    b = await startBuildBot('EndChk', builds, {}, { ...extra, name: who, at: centre(west) });
    bot = b;
    await giveBlocks(b);
    await sleep(2000);
    const known = gone.filter((c) => { const n = b.built.mobility!.world.blockAt(c)?.name; return n !== undefined && n !== 'unknown'; }).length;
    say(`restart: back at ${west.x} ${west.z}: the 6 cells known to the bot: ${known}`);
    expect(known).toBe(0);
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command('!build resume');
    const resumed = await b.reply((x) => x.startsWith('resuming build ') || x.startsWith('build: '), from, 120_000);
    say(`restart: resume: ${resumed}`);
    expect(resumed).toMatch(new RegExp(`^resuming build file ${name}`));
    expect(resumed).toMatch(/not loaded yet \(kept done/);
    const r = await endOf(b, from, logFrom, t0);
    say(`restart: end (${r.s.toFixed(0)} s): ${r.end}`);
    for (const l of r.logs) say(`restart: ${l.replace(/^.*?build: /, 'build: ')}`);
    await until(() => (b.processes.userProcesses().length === 0 ? true : undefined), 120_000, 'the build over').catch(() => undefined);
    const cmp = await compare(b);
    say(`restart: blocksdiff ${cmp.diffs} of ${cmp.compared} ${JSON.stringify(cmp.first.slice(0, 6))}`);
    expect(r.end).toMatch(new RegExp(`^build file ${name}.*: done, ${W * D} / ${W * D} placed, 0 skipped`));
    // (a flat art's cell is its column's top: a top gone is the pixel check's, `6 fixed`; a cell under a top would be
    // `6 cells undone since placed`)
    expect(r.end).toMatch(/6 cells undone since placed, 6 placed again|map pixels: 512 checked, 6 fixed/);
    expect(r.end).toMatch(/end check: 512 cells read \(\d+ walks? to parts not loaded\)/);
    expect(r.logs.some((l) => /build: (end check: )?6 cells (counted done are gone|placed before are gone since)|build: map pixels: 512 checked: .*6 tops to place again/.test(l))).toBe(true);
    expect(cmp.diffs).toBe(0);
  }, 2_400_000);

  it.skipIf(!want('box'))('box: a done file build with 5 cells gone and 3 of stone: a resume reads it, places the 5, keeps the total and says the 3 (Track B33)', async () => {
    const b = bot!;
    const before = process.env.BUILD_ENDCHECK_BEFORE === '1';
    const box = 'endbox';
    // 5 x 6 x 5: a ring of cobblestone 5 high (16 a layer), a roof of oak planks (25)
    const ring = ['#####', '#...#', '#...#', '#...#', '#####'];
    const roof = ['ppppp', 'ppppp', 'ppppp', 'ppppp', 'ppppp'];
    const layers = [ring, ring, ring, ring, ring, roof];
    writeFileSync(join(builds, `${box}.json`), JSON.stringify({ name: box, layers, legend: { '#': 'cobblestone', p: 'oak_planks' } }));
    const kindAt = (x: number, y: number, z: number): string | undefined => {
      const ch = layers[y]?.[z]?.[x];
      return ch === '#' ? 'cobblestone' : ch === 'p' ? 'oak_planks' : undefined;
    };
    const cellsN = layers.flat().join('').replace(/\./g, '').length;
    const at = { x: layout.x + 40, y: F, z: layout.z + 12 };
    const cell = (x: number, y: number, z: number): Vec3 => ({ x: at.x + x, y: at.y + y, z: at.z + z });
    await teleport(b, centre({ x: at.x - 4, y: F, z: at.z + 2 }));
    await sleep(1500);
    await clearArea(b.truth, { x: at.x + 2, z: at.z + 2 }, 10, 12);
    await b.truth.ok('clear', [b.name]);
    // the build's blocks and more, and dirt (a scaffold kind the build never places: decision 0167 addendum 5)
    for (const [k, n] of [['cobblestone', 80 + 48], ['oak_planks', 25 + 8], ['dirt', 62], ['stone_pickaxe', 1]] as const) for (let left = n; left > 0; left -= 64) await b.truth.ok('give', [b.name, k, Math.min(64, left)]);
    await sleep(2000);
    say(`box: ${cellsN} cells at ${at.x} ${at.y} ${at.z}`);
    let from = b.said.length;
    let logFrom = b.logs.length;
    let t0 = Date.now();
    await b.command(`!build file ${box} ${at.x} ${at.y} ${at.z}`);
    const endLine = async (): Promise<{ end: string; s: number }> => {
      const end = await until(() => b.said.slice(from).find((x) => new RegExp(`^build file ${box}.*: (done|stopped)`).test(x)), END_MS, 'the box end line', 1000);
      await sleep(1500);
      const i = b.said.indexOf(end, from);
      return { end: [end, ...b.said.slice(i + 1, i + 3).filter((x) => !/^(build|resuming|building) /.test(x))].join(' '), s: (Date.now() - t0) / 1000 };
    };
    // (the blocks its pillars went up on: a jump-place under the feet, from the move log)
    const pillarKinds = (since: number): Record<string, number> => {
      const by: Record<string, number> = {};
      for (const l of b.logs.slice(since)) {
        const m = /place \(-?\d+, -?\d+, -?\d+\) (\w+) via up of .*jump/.exec(l);
        if (m) by[m[1]!] = (by[m[1]!] ?? 0) + 1;
      }
      return by;
    };
    const first = await endLine();
    say(`box: built (${first.s.toFixed(0)} s): ${first.end}; pillar blocks ${JSON.stringify(pillarKinds(logFrom))}`);
    expect(first.end).toMatch(new RegExp(`: done, ${cellsN} / ${cellsN} placed, 0 skipped`));
    await until(() => (b.processes.userProcesses().length === 0 ? true : undefined), 120_000, 'the build over').catch(() => undefined);
    // Track B34: exactly what the 5 cells need (3 cobblestone, 2 oak planks), the scaffold's dirt and the pickaxe: the
    // bill of a resume that counted the 3 held cells asks 6 cobblestone and refuses
    await b.truth.ok('clear', [b.name]);
    for (const [k, n] of [['cobblestone', 3], ['oak_planks', 2], ['dirt', 62], ['stone_pickaxe', 1]] as const) await b.truth.ok('give', [b.name, k, n]);
    await sleep(2000);
    // 5 cells to air (3 of the ring's bottom, 2 of the roof), 3 to stone (the ring, higher up)
    const gone = [cell(0, 0, 0), cell(1, 0, 0), cell(2, 0, 0), cell(1, 5, 1), cell(3, 5, 3)];
    const stone = [cell(0, 1, 4), cell(4, 2, 4), cell(2, 3, 0)];
    for (const c of gone) await truthLoaded(b.truth, 'set', [c.x, c.y, c.z, 'air']);
    for (const c of stone) await truthLoaded(b.truth, 'set', [c.x, c.y, c.z, 'stone']);
    await sleep(2000);
    say(`box: ${gone.length} cells set to air, ${stone.length} to stone`);
    from = b.said.length;
    logFrom = b.logs.length;
    t0 = Date.now();
    await b.command('!build resume');
    const resumed = await b.reply((x) => x.startsWith('resuming build ') || x.startsWith('build: '), from, 120_000);
    say(`box: resume: ${resumed}`);
    const key = (c: Vec3): string => `${c.x},${c.y},${c.z}`;
    const stoneAt = new Set(stone.map(key));
    const diffOf = async (want: (c: Vec3) => string) => b.truth.blocksDiff(cell(0, 0, 0), cell(4, 5, 4), want);
    if (before) {
      // (Track B34's base: the held cells billed, the resume refused)
      const refused = await b.reply((x) => / need \d+ more cobblestone/.test(x), from, 60_000);
      say(`box: before: ${refused}`);
      expect(refused).toContain('need 3 more cobblestone');
      return;
    }
    expect(resumed).toMatch(new RegExp(`^resuming build file ${box} .*: ${cellsN - 8} of ${cellsN} done; 8 changed since, 5 air again \\(placed again\\): `));
    const r = await endLine();
    say(`box: end (${r.s.toFixed(0)} s): ${r.end}; pillar blocks ${JSON.stringify(pillarKinds(logFrom))}`);
    for (const l of b.logs.slice(logFrom).filter((x) => /build: (end check|section \d+ of|planned)/.test(x))) say(`box: ${l.replace(/^.*?build: /, 'build: ')}`);
    await until(() => (b.processes.userProcesses().length === 0 ? true : undefined), 120_000, 'the build over').catch(() => undefined);
    const d = await diffOf((c) => (stoneAt.has(key(c)) ? 'stone' : (kindAt(c.x - at.x, c.y - at.y, c.z - at.z) ?? '*')));
    say(`box: blocksdiff ${d.diffs} of ${d.count} (the 3 of stone expected) ${JSON.stringify(d.first.slice(0, 8))}`);
    expect(r.end).toMatch(new RegExp(`^build file ${box}.*: done, ${cellsN - 3} / ${cellsN} placed, 0 skipped`));
    expect(r.end).toContain('; 3 cells hold another block (left as they are): ');
    for (const c of stone) expect(r.end).toContain(`${c.x} ${c.y} ${c.z} stone`);
    expect(d.diffs).toBe(0);
    // read again: done, the 3 said, no job
    from = b.said.length;
    await b.command('!build resume');
    const again = await b.reply((x) => x.startsWith('resuming build ') || x.startsWith('build: '), from, 120_000);
    say(`box: resume again: ${again}`);
    expect(again).toMatch(new RegExp(`^build: file ${box} .* is done \\(nothing to resume\\): its ${cellsN} cells read, ${cellsN - 3} in place; 3 cells hold another block \\(left as they are\\)`));
  }, 1_800_000);
});
