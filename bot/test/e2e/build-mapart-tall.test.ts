// e2e (tag @bds), Track B21 (docs/build.md "Valley", "Tall valley builds"; decision 0154): a
// tall valley map art built hands-off at a useful rate, every column reached. On the Realm a 2 x 2 valley map art (strips 17 to 106 high) went at about 700
// cells an hour: columns climbed again for nothing, walks to a column's base that its own blocks filled, the scaffold
// dug by hand while a pickaxe kept back for mending was in the hotbar, and the bot died of hunger trouble at a site 230
// blocks from home. On a flat, peaceful server with the truth pack (bds-build):
//   a generated staircase art one map square wide (128 strips) and BUILD_MAPART_TALL_ROWS (15) deep, re-heighted by
//   `valley` (every strip 20 and more high), built with `!build file <art> map <x> <y> <z> valley fetch`: its blocks
//   and the cobblestone of its supports in barrels at home, 100 blocks and more from the art; the bot carries scaffold
//   blocks, a netherite pickaxe with Mending worn into its reserve in the hotbar, and no food; 8 stone pickaxes and
//   cooked beef in a home barrel. Done, 0 skipped, blocksdiff 0 over the art's box (every art cell and support, air
//   elsewhere: every column reached, no scaffold left), the time line and the rate reported.
//   BUILD_MAPART_TALL=1          run it (with BDS_E2E=1)
//   BUILD_MAPART_TALL_ROWS       rows of the art (15: every strip 22 high once re-heighted)
//   BUILD_MAPART_TALL_OUT        a file the summary lines are appended to
//   BUILD_MAPART_TALL_END_MS     how long the build may take (default 4 h)
//   BUILD_MAPART_TALL_WATER      1: the bot carries a water bucket (Track B22: the way down off a kept column by water)
//   BUILD_MAPART_TALL_PUSH       seconds at least between pushes off (0: none; Track B22's pushed-off case): the bot, when more than
//                                8 over the ground, is put 1 block sideways at its height by the server (as a hit or a
//                                lag teleport puts it off its column) and falls; at most BUILD_MAPART_TALL_PUSHES (6)
//   BUILD_MAPART_TALL_EXTRA      stacks of cobblestone in the barrels over the art's need (default 1; Track B22: the
//                                scaffold blocks the art hides stay, so the rounds bring more of them)
//   BUILD_MAPART_TALL_WALKWAYS   1: buildWalkways on (Track B28, decision 0169: the art's own blocks at height as stands)
// Track B28: after each water drop the server's feet are read (truth:pos) and must stand in the landing cell (a drop
// the bot took for down while the server still fell is a failure: a drop of 15 beside its own column seen live).
// Env: BUILD_BDS_HOST / BUILD_BDS_PORT / BUILD_BDS_CONTAINER (build-truth.ts), BUILD_VERBOSE=1, BUILD_LOG_FILE.
import { randomInt } from 'node:crypto';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { homeControlOf } from '../../src/chat/commands-home.ts';
import type { Vec3 } from '../../src/connection/types.ts';
import { mapLayout } from '../../src/skills/build/mapart.ts';
import { parseSpec } from '../../src/skills/build/spec.ts';
import { buildCmd, clearArea, E2E, FEET_Y, hdist, prepareServer, sleep, startBuildBot, teleport, truthLoaded, until, watchFalls, type BuildBot } from './build-truth.ts';
import type { TruthPos } from './act-truth.ts';

const F = FEET_Y;
const RUN = E2E && process.env.BUILD_MAPART_TALL === '1';
const ROWS = Number(process.env.BUILD_MAPART_TALL_ROWS ?? 15);
const OUT = process.env.BUILD_MAPART_TALL_OUT;
const END_MS = Number(process.env.BUILD_MAPART_TALL_END_MS ?? 4 * 3_600_000);
const WATER = process.env.BUILD_MAPART_TALL_WATER === '1';
const EXTRA = Number(process.env.BUILD_MAPART_TALL_EXTRA ?? 1);
const PUSH_S = Number(process.env.BUILD_MAPART_TALL_PUSH ?? 0);
const PUSHES = Number(process.env.BUILD_MAPART_TALL_PUSHES ?? 6);
const WALKWAYS = process.env.BUILD_MAPART_TALL_WALKWAYS === '1';
const KINDS = ['white_wool', 'stone', 'oak_planks', 'light_blue_terracotta'];
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });

/** A small deterministic random (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * The art (y 0 its lowest): 128 strips north to south, a descent every row, every other strip a climb (the valley keeps
 * every step, 1 or 2 by the parity, so 15 rows stand about 22 high), the kinds at random.
 */
function tallCells(rows: number, seed: number): { x: number; y: number; z: number; name: string }[] {
  const r = rng(seed);
  const out: { x: number; y: number; z: number; name: string }[] = [];
  for (let x = 0; x < 128; x++) {
    const ys = [0];
    // (every other strip climbs: neighbours stand up to 22 apart, so no walk goes along the art and columns reach it)
    for (let z = 1; z < rows; z++) ys.push(ys[z - 1]! + (x % 2 === 0 ? -1 : 1));
    const lo = Math.min(...ys);
    for (let z = 0; z < rows; z++) out.push({ x, y: ys[z]! - lo, z, name: KINDS[Math.floor(r() * KINDS.length)]! });
  }
  return out;
}

/** The cells as a layers file. */
function layersFile(name: string, cells: readonly { x: number; y: number; z: number; name: string }[]): string {
  const chars = 'ABCDEFGHIJ';
  const legend: Record<string, { name: string }> = {};
  const by = new Map<string, string>();
  const sy = Math.max(...cells.map((c) => c.y)) + 1;
  const rows: string[][][] = Array.from({ length: sy }, () => Array.from({ length: ROWS }, () => Array.from({ length: 128 }, () => '.')));
  for (const c of cells) {
    let ch = by.get(c.name);
    if (!ch) {
      ch = chars[by.size]!;
      by.set(c.name, ch);
      legend[ch] = { name: c.name };
    }
    rows[c.y]![c.z]![c.x] = ch;
  }
  return JSON.stringify({ name, layers: rows.map((l) => l.map((row) => row.join('').replace(/\.+$/, ''))), legend });
}

describe.skipIf(!RUN)('@bds build: a tall valley map art one map square wide, fed from barrels at a far home (Track B21)', () => {
  const notes: string[] = [];
  const builds = RUN ? mkdtempSync(join(tmpdir(), 'bedrockbot-builds-')) : '';
  let bot: BuildBot | undefined;
  // a map square far out; the home 120 blocks south of the art's north edge
  const corner = { x: 128 * (400 + randomInt(30)) - 64, z: 128 * (400 + randomInt(30)) - 64 };
  const layout = mapLayout({ x: 128, z: ROWS }, corner);
  const home = { x: layout.x + 64, y: F, z: layout.z + ROWS + 120 };
  const barrels = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({ x: home.x - 8 + 2 * i, y: F, z: home.z + 4 }));
  const say = (l: string): void => {
    notes.push(l);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${l}\n`);
  };

  /** The art's map square cleared in parts, the bot beside each (the truth pack fills loaded chunks only); then home. */
  const clearSite = async (b: BuildBot): Promise<void> => {
    for (let x = 0; x < 128; x += 32) {
      const c = { x: layout.x + x + 16, z: layout.z + Math.floor(ROWS / 2) };
      await teleport(b, centre({ x: c.x, y: F, z: c.z }));
      await sleep(1500);
      await clearArea(b.truth, c, 22, 40);
    }
    await teleport(b, centre(home));
    await sleep(1500);
  };

  beforeAll(async () => {
    await prepareServer();
    bot = await startBuildBot('Tall', builds, { home }, { settings: { autoUnload: false, autoMend: false, autoFly: false, ...(WALKWAYS ? { buildWalkways: true } : {}) }, at: centre(home) });
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await bot.command('!build stop').catch(() => undefined);
      await clearSite(bot).catch(() => undefined);
      for (const c of barrels) await truthLoaded(bot.truth, 'container', [c.x, c.y, c.z, 'clear']).catch(() => undefined);
      await clearArea(bot.truth, { x: home.x, z: home.z }, 14, 6).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop().catch(() => undefined);
    }
    rmSync(builds, { recursive: true, force: true });
    console.log(`[build-mapart-tall e2e] corner ${corner.x} ${corner.z}\n  ${notes.join('\n  ')}`);
  }, 900_000);

  it('done, 0 skipped, blocksdiff 0 over the box, the rate and the time line', async () => {
    const b = bot!;
    const cells = tallCells(ROWS, 21);
    const name = 'tallart';
    writeFileSync(join(builds, `${name}.json`), layersFile(name, cells));
    // the valley spec as the bot makes it (the art's cells and its supports, world coordinates)
    const s = { name, size: { x: 128, y: Math.max(...cells.map((c) => c.y)) + 1, z: ROWS }, blocks: cells.map((c) => ({ pos: { x: c.x, y: c.y, z: c.z }, name: c.name })) };
    const vs = parseSpec(['file', name, 'map', String(corner.x + 10), String(F), String(corner.z + 10), 'valley'], { load: () => s, solid: (_x, y) => y < F });
    if (!vs.ok) throw new Error(vs.error);
    const places = vs.spec.places;
    const high = Math.max(...places.map((p) => p.pos.y)) - F + 1;
    const strips = new Map<number, { lo: number; hi: number }>();
    for (const p of places.filter((q) => q.name !== 'cobblestone')) {
      const t = strips.get(p.pos.x) ?? { lo: Infinity, hi: -Infinity };
      strips.set(p.pos.x, { lo: Math.min(t.lo, p.pos.y), hi: Math.max(t.hi, p.pos.y) });
    }
    const lowest = Math.min(...[...strips.values()].map((t) => t.hi - t.lo + 1));
    const need = new Map<string, number>();
    for (const p of places) need.set(p.name, (need.get(p.name) ?? 0) + 1);
    const mid = { x: layout.x + 64, z: layout.z + ROWS / 2 };
    say(`art: ${cells.length} cells, ${places.length - cells.length} supports, ${high} high, the lowest strip ${lowest} high; home ${hdist(home, mid).toFixed(0)} blocks from its middle, ${home.z - layout.z - ROWS + 1} from its south edge; ${[...need].map(([k, n]) => `${n} ${k}`).join(', ')}`);
    expect(lowest).toBeGreaterThanOrEqual(20);
    expect(home.z - (layout.z + ROWS - 1)).toBeGreaterThanOrEqual(100);

    // the site and home cleared; the barrels filled (the art's blocks, the supports' cobblestone, a stone pickaxe, food)
    await clearSite(b);
    await clearArea(b.truth, { x: home.x, z: home.z }, 14, 6);
    for (const c of barrels) {
      await truthLoaded(b.truth, 'set', [c.x, c.y, c.z, 'barrel']);
      await truthLoaded(b.truth, 'container', [c.x, c.y, c.z, 'clear']);
    }
    const stacks: [string, number][] = [];
    for (const [k, n] of need) for (let i = 0; i < Math.ceil(n / 64); i++) stacks.push([k, Math.min(64, n - 64 * i)]);
    // (8 stone pickaxes of 131 uses: the art's columns take about 1 300 digs; with one, the kept pickaxe wore down to its
    // hard limit after it and the rest was dug by hand at 10 s a block)
    for (let i = 0; i < 8; i++) stacks.push(['stone_pickaxe', 1]);
    // a stack of planks and of cobblestone over the art's need: once the 8 are worn the rounds craft more of what is
    // carried (6 planks and 6 cobblestone for 2), and with the exact need the art ended 12 planks short on a flat world
    // with no tree for `!get oak_log`
    stacks.push(['oak_planks', 64]);
    for (let i = 0; i < EXTRA; i++) stacks.push(['cobblestone', 64]);
    stacks.push(['cooked_beef', 32]);
    expect(stacks.length).toBeLessThanOrEqual(27 * barrels.length);
    for (const [i, [k, n]] of stacks.entries()) {
      const c = barrels[Math.floor(i / 27)]!;
      await truthLoaded(b.truth, 'chestput', [c.x, c.y, c.z, k, n, 1]);
    }
    // the bot: scaffold blocks, the worn Mending pickaxe held (150 of 2031 left: under its reserve of 204), no food
    await teleport(b, centre({ x: home.x, y: F, z: home.z - 2 }));
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'netherrack', 64 * 4]);
    if (WATER) await b.truth.ok('give', [b.name, 'water_bucket', 1]);
    await b.truth.ok('setslot', [b.name, 0, 'netherite_pickaxe', 1, 2031 - 150]);
    await until(() => (b.built.mobility!.world.inventory.slots[0]?.name === 'netherite_pickaxe' ? true : undefined), 5000, 'the pickaxe in hotbar slot 0');
    b.task.pve!.hotbar.select(0);
    await b.built.mobility!.loop.waitTicks(10);
    await buildCmd('enchant', b.name, 'mending', '1');
    await sleep(1000);
    b.task.pve!.hotbar.select(1);
    const scan = await homeControlOf(b.task)!.logistics.scan(() => false, { force: true, retry: true });
    say(`home scan: ${scan.found} found, ${scan.read.length} read`);

    // the command from the art's north-west, as on the Realm
    await teleport(b, centre({ x: layout.x + 2, y: F, z: layout.z - 6 }));
    await sleep(2000);
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command(`!build file ${name} map ${corner.x + 10} ${F} ${corner.z + 10} valley fetch`);
    const start = await b.reply((x) => x.startsWith('building ') || x.startsWith('build: '), from, 600_000);
    say(`start (${((Date.now() - t0) / 1000).toFixed(0)} s): ${start}`);
    expect(start).toMatch(/^building file tallart map valley/);
    const placedNow = (): number => Number(/(\d+) \/ (\d+) placed/.exec(b.build.status())?.[1] ?? 0);
    const trace: string[] = [];
    const poll = setInterval(() => trace.push(`${((Date.now() - t0) / 60_000).toFixed(0)} min ${placedNow()}`), 600_000);
    const falls = watchFalls(b);
    // Track B28: each water drop's end against the server's feet (read at once: the build goes on after it, so the feet
    // may have taken a step on: `ok` is down at the landing's height within 2.5 blocks of it, `cell` in the cell itself)
    const dropChecks: { drop: number; ok: boolean; cell: boolean; line: string }[] = [];
    let dropSeen = b.logs.length;
    let dropBusy = false;
    const dropWatch = setInterval(() => {
      if (dropBusy) return;
      const fresh = b.logs.slice(dropSeen);
      dropSeen = b.logs.length;
      // (off a column, stranded on the build, or off a walkway: `... the water drop of N onto X Y Z: down at ...`)
      const m = fresh.map((l) => /water drop of (\d+) .*?onto (-?\d+) (-?\d+) (-?\d+): (down|failed[^,]*)/.exec(l)).find((x) => x);
      if (!m) return;
      dropBusy = true;
      const land = { x: Number(m[2]), y: Number(m[3]), z: Number(m[4]) };
      void b.truth
        .ok<TruthPos>('pos', [b.name])
        .then((tp) => {
          const q = tp.location;
          const cell = Math.floor(q.x) === land.x && Math.floor(q.z) === land.z && Math.abs(q.y - land.y) < 0.05;
          const ok = Math.abs(q.y - land.y) < 1.05 && Math.hypot(q.x - land.x - 0.5, q.z - land.z - 0.5) < 2.5;
          dropChecks.push({ drop: Number(m[1]), ok, cell, line: `${m[1]} onto ${land.x} ${land.y} ${land.z} ${m[5]}: the server's feet ${q.x.toFixed(2)} ${q.y.toFixed(2)} ${q.z.toFixed(2)}${tp.isOnGround ? '' : ' (in the air)'}` });
        })
        .catch(() => undefined)
        .finally(() => (dropBusy = false));
    }, 50);
    // Track B22: the pushed-off case
    // (looked at every second: the first time up there after PUSH_S since the last push)
    const pushed: string[] = [];
    let lastPush = Date.now();
    const push = PUSH_S > 0
      ? setInterval(() => {
          const p = b.task.position();
          if (!p || pushed.length >= PUSHES || Date.now() - lastPush < PUSH_S * 1000 || p.y < F + 8 || !b.built.mobility!.loop.state.onGround) return;
          lastPush = Date.now();
          const to = { x: Math.floor(p.x) + 1.5, y: p.y, z: Math.floor(p.z) + 0.5 };
          pushed.push(`${((Date.now() - t0) / 60_000).toFixed(1)} min from ${p.x.toFixed(1)} ${p.y.toFixed(1)} ${p.z.toFixed(1)}`);
          void b.truth.tp(b.name, to, 0, 0).catch(() => undefined);
        }, 1000)
      : undefined;
    let end: string;
    try {
      end = await until(() => b.said.slice(from).find((x) => /^build file tallart.*: (done|stopped)/.test(x)), END_MS, 'the end line', 2000);
    } catch (e) {
      say(`no end line after ${((Date.now() - t0) / 60_000).toFixed(0)} min at ${placedNow()} placed; trace ${trace.join(', ')}`);
      say(`logs ${b.logs.slice(logFrom).filter((l) => /build: (time|fetch round|section|food|no other tool|not on the column)|skipped/.test(l)).slice(-40).join(' || ')}`);
      throw e;
    } finally {
      clearInterval(poll);
      clearInterval(dropWatch);
      if (push) clearInterval(push);
      if (PUSH_S > 0) say(`pushed off ${pushed.length} times: ${pushed.join('; ')}`);
      const f = falls.stop();
      say(`falls ${f.falls} (deepest ${f.deepest.toFixed(1)}), health lost ${f.hpLost} in ${f.hits} hits, deaths ${f.deaths}${f.list.length ? `: ${f.list.join('; ')}` : ''}`);
    }
    const ms = Date.now() - t0;
    say(`end line after ${(ms / 60_000).toFixed(1)} min: ${end}`);
    await until(() => (b.processes.userProcesses().length === 0 ? true : undefined), 300_000, 'the build over').catch(() => undefined);
    // blocksdiff over the art's box: the art and its supports, air elsewhere (every column reached, no scaffold left); in
    // parts 32 wide with the bot beside each, as the site is cleared (the whole width from one place timed out twice).
    // Track B22: a cell under its column's art block and no cell of the build is hidden (a scaffold block may stay there:
    // buildScaffoldKeep); it is compared apart (`*` in the first diff, air in the second: the blocks left), so a pixel
    // the map sees is exactly the file's
    const want = new Map(places.map((p) => [`${p.pos.x},${p.pos.y},${p.pos.z}`, p.name] as const));
    const artTop = new Map<string, number>();
    for (const p of places) artTop.set(`${p.pos.x},${p.pos.z}`, Math.max(artTop.get(`${p.pos.x},${p.pos.z}`) ?? -Infinity, p.pos.y));
    const hidden = (p: Vec3): boolean => !want.has(`${p.x},${p.y},${p.z}`) && p.y < (artTop.get(`${p.x},${p.z}`) ?? -Infinity);
    const xs = places.map((p) => p.pos.x);
    const zs = places.map((p) => p.pos.z);
    const box = { min: { x: Math.min(...xs), z: Math.min(...zs) }, max: { x: Math.max(...xs), z: Math.max(...zs) } };
    let diffs = 0;
    let compared = 0;
    let left = 0;
    const first: unknown[] = [];
    for (let x0 = box.min.x; x0 <= box.max.x; x0 += 32) {
      const x1 = Math.min(box.max.x, x0 + 31);
      await teleport(b, centre({ x: x0 + 16, y: F, z: box.min.z - 4 }));
      await sleep(1500);
      for (let y = F; y < F + high + 2; y++) {
        const diff = () => b.truth.blocksDiff({ x: x0, y, z: box.min.z }, { x: x1, y, z: box.max.z }, (p) => (hidden(p) ? '*' : (want.get(`${p.x},${p.y},${p.z}`) ?? 'air')));
        const d = await diff().catch(async () => (await sleep(3000), diff()));
        diffs += d.diffs;
        compared += d.count;
        first.push(...d.first.slice(0, 5));
        const kept = () => b.truth.blocksDiff({ x: x0, y, z: box.min.z }, { x: x1, y, z: box.max.z }, (p) => (hidden(p) ? 'air' : '*'));
        left += (await kept().catch(async () => (await sleep(3000), kept()))).diffs;
      }
    }
    say(`scaffold blocks left (hidden under the art): ${left}`);
    const logs = b.logs.slice(logFrom);
    const placed = Number(/(\d+) \/ \d+ placed/.exec(end)?.[1] ?? 0);
    const times = logs.filter((l) => l.includes('build: time '));
    const rounds = logs.filter((l) => /build: fetch round \d+ for .*\(out of/.test(l)).length;
    say(`end ${end}; ${(ms / 60_000).toFixed(1)} min, ${((placed * 3_600_000) / ms).toFixed(0)} cells an hour; ${rounds} fetch rounds; blocksdiff ${diffs} of ${compared} ${JSON.stringify(first.slice(0, 10))}`);
    say(`time lines: ${times.map((l) => l.replace(/^.*build: time /, '')).join(' || ')}`);
    say(`trace ${trace.join(', ')}`);
    say(`notes: ${logs.filter((l) => /build: (food for|no other tool|not on the column|no tool I carry)|dug by hand|kept for mending/.test(l)).slice(0, 12).join(' || ')}`);
    const hand = logs.filter((l) => /dig .*(cobblestone|netherrack) -> air .*slot \d+ hand\)/.test(l)).length;
    say(`scaffold digs by hand: ${hand}`);
    // Track B22: the scaffold digs by tool (each one use of it: the pickaxe durability the build wore) and their ticks
    const byTool = new Map<string, { n: number; ticks: number }>();
    for (const l of logs) {
      const m = /dig \(-?\d+, -?\d+, -?\d+\): (?:minecraft:)?(cobblestone|netherrack) -> \S*air after (\d+) ticks \(expected \d+, slot \d+ (\S+)\)/.exec(l);
      if (!m) continue;
      const t = byTool.get(m[3]!) ?? { n: 0, ticks: 0 };
      t.n++;
      t.ticks += Number(m[2]);
      byTool.set(m[3]!, t);
    }
    const uses = [...byTool].filter(([k]) => k !== 'hand').reduce((a, [, v]) => a + v.n, 0);
    say(`scaffold digs: ${[...byTool].map(([k, v]) => `${v.n} ${k} (${(v.ticks / 20).toFixed(0)} s)`).join(', ') || 'none'}; pickaxe uses ${uses}`);
    say(`water drops: ${logs.filter((l) => l.includes('build: water drop')).length}, came down: ${logs.filter((l) => /build: (came down|down before)/.test(l)).length}, kept: ${logs.filter((l) => l.includes('build: down by a step')).length} steps; ${logs.filter((l) => l.includes('build: water drop')).slice(0, 6).join(' || ')}`);
    say(`map pixels: ${logs.filter((l) => l.includes('build: map pixels')).join(' || ')}`);
    const dropsOff = dropChecks.filter((d) => !d.ok);
    say(`water drops against the server (Track B28${WALKWAYS ? ', walkways on' : ''}): ${dropChecks.length} read, ${dropChecks.length - dropsOff.length} down at the landing, ${dropChecks.filter((d) => d.cell).length} in its cell, the deepest ${Math.max(0, ...dropChecks.map((d) => d.drop))}; not in it: ${dropsOff.map((d) => d.line).join(' || ') || 'none'}`);
    say(`walkways: ${logs.filter((l) => l.includes('walkway')).length} lines; ${logs.filter((l) => /off the walkway|walkway step/.test(l)).slice(0, 6).join(' || ')}`);
    say(`descents: ${logs.filter((l) => /build: (down by|glide|water drop|came down)/.test(l)).length} (${logs.filter((l) => /build: (down by|glide|water drop|came down)/.test(l)).slice(0, 4).join(' || ')})`);
    expect(end).toMatch(/: done, \d+ \/ \d+ placed, 0 skipped/);
    expect(diffs).toBe(0);
    expect(dropsOff).toEqual([]);
  }, 6 * 3_600_000);
});
