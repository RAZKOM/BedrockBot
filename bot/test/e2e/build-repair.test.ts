// e2e (tag @bds), docs/build.md "What a fetch round gathers" and "The end check", decision 0160 addendum 3 (Track B32):
// a map art whose dirt pixels are dirt again (an art built before addendum 2), resumed, its pixel round stopped as it
// starts and resumed again: the end check makes every dirt pixel coarse dirt, part by part. On a flat, peaceful server
// with the truth pack (bds-build):
//   art      128 x 8: three parts of 32 x 32 columns with every other row dirt (128 dirt pixels each, the rest white
//            wool), the fourth all white wool. The bot builds it (`!build file <art> map <x> <y> <z> fetch`: coarse dirt
//            crafted from the home chests' dirt and gravel, 2 and 2 make 4; the wool from a chest; netherrack carried
//            for scaffold); then the console sets the dirt pixels back to dirt and puts cobblestone over the fourth
//            part's tops (a staircase 8 high and a pillar floating 6 to 9 over the art); `!build resume`, `!build stop`
//            as its pixel round starts (the wrong tops unmarked, still dirt), `!build resume` again. Says the second
//            resume's fetch rounds and the coarse dirt each asked, its seconds, its end line (`P / T placed`, `map
//            pixels: ... still wrong`), blocksdiff over the art (coarse dirt for dirt) and the blocks left over the art
//            (scaffold or the blocks over its tops). Passes when it ends done, placed never past the total, blocksdiff
//            0, nothing left over the art, and no `still wrong` the world does not show.
//   BUILD_REPAIR=1          run it (with BDS_E2E=1)
//   BUILD_REPAIR_OUT        a file the summary lines are appended to
//   BUILD_REPAIR_END_MS     how long it waits for an end line (default 2 400 000)
//   BUILD_REPAIR_LOOSE=0    expectations off but `done` (the before run: says what it saw)
// Env: BUILD_BDS_HOST / BUILD_BDS_PORT / BUILD_BDS_CONTAINER (build-truth.ts), BUILD_VERBOSE=1, BUILD_LOG_FILE.
import { randomInt } from 'node:crypto';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { homeControlOf } from '../../src/chat/commands-home.ts';
import type { Vec3 } from '../../src/connection/types.ts';
import { mapLayout } from '../../src/skills/build/mapart.ts';
import { clearArea, E2E, FEET_Y, prepareServer, sleep, startBuildBot, teleport, truthLoaded, until, type BuildBot } from './build-truth.ts';

const F = FEET_Y;
const RUN = E2E && process.env.BUILD_REPAIR === '1';
const OUT = process.env.BUILD_REPAIR_OUT;
const END_MS = Number(process.env.BUILD_REPAIR_END_MS ?? 2_400_000);
const CHECK = process.env.BUILD_REPAIR_LOOSE !== '0';
const W = 128;
const D = 8;
/** Over the art: the cells read for what is left (scaffold, the blocks over its tops). */
const OVER = 14;
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
const id = (n: string): string => n.replace(/^minecraft:/, '');

describe.skipIf(!RUN)('@bds build: an art built before made coarse dirt by its end check, across a stop (Track B32)', () => {
  const notes: string[] = [];
  const builds = RUN ? mkdtempSync(join(tmpdir(), 'bedrockbot-builds-')) : '';
  const progressFile = join(builds, 'progress.json');
  let bot: BuildBot | undefined;
  const corner = { x: 128 * (700 + 2 * randomInt(20)) - 64, z: 128 * (700 + randomInt(20)) - 64 };
  const layout = mapLayout({ x: W, z: D }, corner);
  const name = 'repairart';
  const home = { x: layout.x + 48, y: F, z: layout.z + D + 10 };
  const chests = [0, 1, 2].map((i) => ({ x: home.x + 3 + 2 * i, y: F, z: home.z }));
  /** The file's kind: dirt on the even rows of the first three parts, white wool on the rest. */
  const kindAt = (x: number, z: number): string => (x < 96 && z % 2 === 0 ? 'dirt' : 'white_wool');
  const cellOf = (x: number, z: number): Vec3 => ({ x: layout.x + x, y: F, z: layout.z + z });
  const coarseOf = (x: number, z: number): string => (kindAt(x, z) === 'dirt' ? 'coarse_dirt' : kindAt(x, z));
  // the blocks over the fourth part's tops: a staircase up from the art (walkable) and a pillar floating over it
  const stair = [...Array(8).keys()].map((i) => cellOf(100 + i, 3)).map((c, i) => ({ ...c, y: F + 1 + i }));
  const pillar = [6, 7, 8, 9].map((h) => ({ ...cellOf(116, 5), y: F + h }));
  const say = (l: string): void => {
    notes.push(l);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${l}\n`);
  };

  /** The site and home cleared in parts, the bot beside each (the truth pack fills loaded chunks only); then home. */
  const clearSite = async (b: BuildBot): Promise<void> => {
    for (let x = 0; x < W; x += 32) {
      const c = { x: layout.x + x + 16, z: layout.z + 4 };
      await teleport(b, centre({ x: c.x, y: F, z: c.z }));
      await sleep(1500);
      await clearArea(b.truth, c, 20, OVER + 2);
    }
    await teleport(b, centre(home));
    await sleep(1500);
    await clearArea(b.truth, { x: home.x, z: home.z }, 8, 6);
  };

  /** The build's end line after `from` (and the lines sent with it), the seconds since `t0`. */
  const endOf = async (b: BuildBot, from: number, logFrom: number, t0: number): Promise<{ end: string; whole: string; s: number }> => {
    let end: string;
    try {
      end = await until(() => b.said.slice(from).find((x) => new RegExp(`^build file ${name}.*: (done|stopped)`).test(x)), END_MS, 'the end line', 1000);
    } catch (e) {
      say(`no end line; status ${b.build.status()}; logs ${b.logs.slice(logFrom).filter((l) => l.includes('build: ')).slice(-30).join(' || ')}`);
      throw e;
    }
    const s = (Date.now() - t0) / 1000;
    await sleep(1500);
    const i = b.said.indexOf(end, from);
    return { end, whole: [end, ...b.said.slice(i + 1, i + 4).filter((x) => !/^(build|resuming|building) /.test(x))].join(' '), s };
  };

  /** What the world holds: the cells of the art that differ (coarse dirt for dirt), the blocks over it (3 round it). */
  const worldNow = async (b: BuildBot): Promise<{ art: number; artFirst: unknown[]; over: number; kinds: Record<string, number>; overFirst: unknown[] }> => {
    await teleport(b, centre({ x: layout.x + 64, y: F, z: layout.z - 8 }));
    await sleep(2000);
    const art = await b.truth.blocksDiff(cellOf(0, 0), cellOf(W - 1, D - 1), (p) => coarseOf(p.x - layout.x, p.z - layout.z));
    const o = await b.truth.blocksDiff({ x: layout.x - 3, y: F + 1, z: layout.z - 3 }, { x: layout.x + W + 2, y: F + OVER, z: layout.z + D + 2 }, () => 'air');
    const kinds: Record<string, number> = {};
    for (const [k, n] of Object.entries(o.actual)) if (id(k) !== 'air') kinds[id(k)] = n;
    return { art: art.diffs, artFirst: art.first.slice(0, 4), over: o.diffs, kinds, overFirst: o.first.slice(0, 6) };
  };

  beforeAll(async () => {
    const legend: Record<string, { name: string }> = { D: { name: 'dirt' }, W: { name: 'white_wool' } };
    writeFileSync(join(builds, `${name}.json`), JSON.stringify({ name, layers: [[...Array(D).keys()].map((z) => Array.from({ length: W }, (_, x) => (kindAt(x, z) === 'dirt' ? 'D' : 'W')).join(''))], legend }));
    await prepareServer();
    bot = await startBuildBot('Repair', builds, { home }, { values: { buildProgress: progressFile }, settings: { autoUnload: false, autoMend: false, autoFly: false, buildResume: false }, at: centre(home) });
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await bot.command('!build stop').catch(() => undefined);
      await teleport(bot, centre(home)).catch(() => undefined);
      for (const c of chests) await truthLoaded(bot.truth, 'container', [c.x, c.y, c.z, 'clear']).catch(() => undefined);
      await clearSite(bot).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop().catch(() => undefined);
    }
    rmSync(builds, { recursive: true, force: true });
    console.log(`[build-repair e2e] corner ${corner.x} ${corner.z}\n  ${notes.join('\n  ')}`);
  }, 600_000);

  it('a resumed pixel pass: the rounds bring the rest of the coarse dirt; placed within the total; no false `still wrong`; nothing left over the art', async () => {
    const b = bot!;
    await clearSite(b);
    // home: dirt, gravel and the art's white wool in three chests (768 coarse dirt in all take 384 of each)
    for (const c of chests) {
      await truthLoaded(b.truth, 'set', [c.x, c.y, c.z, 'chest']);
      await truthLoaded(b.truth, 'container', [c.x, c.y, c.z, 'clear']);
    }
    await truthLoaded(b.truth, 'chestput', [chests[0]!.x, F, chests[0]!.z, 'dirt', 64, 7]);
    await truthLoaded(b.truth, 'chestput', [chests[1]!.x, F, chests[1]!.z, 'gravel', 64, 7]);
    await truthLoaded(b.truth, 'chestput', [chests[2]!.x, F, chests[2]!.z, 'white_wool', 64, 11]);
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'netherrack', 128]);
    await b.truth.ok('give', [b.name, 'cooked_beef', 16]);
    await sleep(1500);
    await homeControlOf(b.task)!.logistics.scan(() => false, { force: true, retry: true });
    say(`art: ${W} x ${D} at ${layout.x} ${F} ${layout.z}, 384 dirt pixels in 3 parts; home 448 dirt, 448 gravel, 704 white wool`);

    // 1. the art built
    let from = b.said.length;
    let logFrom = b.logs.length;
    let t0 = Date.now();
    await b.command(`!build file ${name} map ${corner.x + 10} ${F} ${corner.z + 10} fetch`);
    say(`build: ${await b.reply((x) => x.startsWith('building ') || x.startsWith('build: '), from, 300_000)}`);
    let r = await endOf(b, from, logFrom, t0);
    say(`build end (${r.s.toFixed(0)} s): ${r.whole}`);
    expect(r.end).toMatch(/: done/);
    await until(() => (b.processes.userProcesses().length === 0 ? true : undefined), 120_000, 'the build over').catch(() => undefined);

    // 2. an art built before: its dirt pixels dirt again, cobblestone over the fourth part's tops
    for (let x = 0; x < W; x += 32) {
      await teleport(b, centre({ x: layout.x + x + 16, y: F, z: layout.z - 3 }));
      await sleep(1200);
      if (x < 96) for (let z = 0; z < D; z += 2) await truthLoaded(b.truth, 'fill', [layout.x + x, F, layout.z + z, layout.x + x + 31, F, layout.z + z, 'dirt']);
      else for (const c of [...stair, ...pillar]) await truthLoaded(b.truth, 'set', [c.x, c.y, c.z, 'cobblestone']);
    }
    await teleport(b, centre(home));
    await sleep(1500);
    say(`set: 384 dirt pixels dirt again, ${stair.length + pillar.length} cobblestone over the 4th part's tops (a staircase 8 high, a pillar 6 to 9 over it)`);

    // 3. the resume, stopped as its pixel round starts (the wrong tops unmarked, still dirt)
    from = b.said.length;
    logFrom = b.logs.length;
    await b.command('!build resume');
    say(`resume: ${await b.reply((x) => x.startsWith('resuming build ') || x.startsWith('build: '), from, 120_000)}`);
    const px = await until(() => b.logs.slice(logFrom).find((l) => /build: map pixels: \d+ checked: .* to place again/.test(l)), END_MS, 'the pixel round', 500);
    await b.command('!build stop');
    say(`stopped at: ${px.replace(/^.*?build: /, 'build: ')}`);
    await until(() => (b.processes.userProcesses().length === 0 ? true : undefined), 120_000, 'the build stopped').catch(() => undefined);
    await sleep(2000);

    // 4. the resume again: what is measured
    from = b.said.length;
    logFrom = b.logs.length;
    const fetchFrom = b.build.fetched.length;
    t0 = Date.now();
    await b.command('!build resume');
    say(`resume: ${await b.reply((x) => x.startsWith('resuming build ') || x.startsWith('build: '), from, 120_000)}`);
    r = await endOf(b, from, logFrom, t0);
    say(`end (${r.s.toFixed(0)} s): ${r.whole}`);
    const rounds = b.logs.slice(logFrom).filter((l) => /build: fetch round \d+ for .*\(out of/.test(l));
    const coarse = rounds.flatMap((l) => {
      const m = /(\d+) coarse_dirt/.exec(l);
      return m ? [Number(m[1])] : [];
    });
    const fetched = b.build.fetched.slice(fetchFrom);
    say(`fetch rounds: ${rounds.length} (${coarse.length} with coarse dirt: ${coarse.join(', ')}); fetch steps ${fetched.length} (${fetched.filter((x) => x.startsWith('craft ')).length} crafts)`);
    for (const l of rounds) say(`  ${l.replace(/^.*?build: /, 'build: ')}`);
    for (const l of b.logs.slice(logFrom).filter((x) => /build: (end check|map pixels|.*still out|.*climb)/.test(x))) say(`  ${l.replace(/^.*?build: /, 'build: ')}`);
    await until(() => (b.processes.userProcesses().length === 0 ? true : undefined), 120_000, 'the build over').catch(() => undefined);
    const w = await worldNow(b);
    say(`world: art ${w.art} cells differ ${JSON.stringify(w.artFirst)}; over the art ${w.over} blocks ${JSON.stringify(w.kinds)} ${JSON.stringify(w.overFirst)}`);
    const placed = /(\d+) \/ (\d+) placed/.exec(r.whole);
    const still = /(\d+) still wrong/.exec(r.whole);
    say(`counts: ${placed ? `${placed[1]} placed of a total of ${placed[2]}` : 'no placed count'}; ${still ? `${still[1]} said still wrong` : 'none said still wrong'}; the world: ${w.art + w.over} wrong`);
    expect(r.end).toMatch(/: done/);
    if (!CHECK) return;
    expect(placed).not.toBeNull();
    expect(Number(placed![1])).toBeLessThanOrEqual(Number(placed![2]));
    expect(w.art).toBe(0);
    expect(w.over).toBe(0);
    expect(Number(still?.[1] ?? 0)).toBe(w.art + w.over);
  }, 6_000_000);
});
