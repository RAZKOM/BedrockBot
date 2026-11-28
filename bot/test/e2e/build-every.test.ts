// e2e (tag @bds), Track B14 (ADR 0140, docs/build.md "Every block of a file"): a small structure file holding every
// kind the builder used to refuse or skip, built to the end with nothing refused and nothing skipped. On bds-build
// (flat, peaceful, truth pack), in its own random area, with the default `buildColumnMax` (6):
//
//   - what stands on a block whose click opens or uses it (clicked with the sneak key): a sign on a cauldron, carpets
//     on a crafter and a smithing table, a flower pot on a trapdoor in the upper half, an end rod on a button and one
//     on a tripwire hook;
//   - end rods nothing holds: two that point at each other, one in the air;
//   - string (trip_wire), one on another; vines on a block, under a vine, and beside the vine another one hangs on;
//   - dead coral fans on a floor and a wall, candle cakes (plain and white), grindstones on a side and standing;
//   - banners on a wall and on the floor, plain, in the file's colours;
//   - water: a pool of 28 cells with two bubble columns over soul sand, and a single source; two empty buckets, the
//     first water from a pond 12 blocks off;
//   - a roof 14 over the ground on four posts: no column of 6 reaches it.
//
// Passes when the end line says `done` with every cell placed and none skipped or refused, and truth:blocksdiff over
// the file's box is 0 with the states (a banner's pattern and colour are block entity data: its block and facing are
// compared). Gated by BUILD_EVERY=1 on top of BDS_E2E=1. Env: BUILD_BDS_HOST / BUILD_BDS_PORT / BUILD_BDS_CONTAINER
// (build-truth.ts), BUILD_LOG_FILE, BUILD_EVERY_OUT (a file the result line is appended to).
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/connection/types.ts';
import { buildCmd, clearArea, E2E, FEET_Y, prepareServer, privateArea, sleep, startBuildBot, teleport, truthLoaded, type BuildBot } from './build-truth.ts';

const F = FEET_Y;
const RUN = E2E && process.env.BUILD_EVERY === '1';
const OUT = process.env.BUILD_EVERY_OUT;
type St = Record<string, string | number | boolean>;
interface FileCell {
  x: number;
  y: number;
  z: number;
  name: string;
  states?: St;
}

const SX = 15;
const SZ = 17;
const ROOF_Y = 14;

/** The file's cells (its own coordinates, y 0 the floor). */
export function everyCells(): FileCell[] {
  const out = new Map<string, FileCell>();
  const put = (x: number, y: number, z: number, name: string, states?: St): void => {
    out.set(`${x},${y},${z}`, { x, y, z, name, ...(states ? { states } : {}) });
  };
  // the floor, soul sand under two cells of the pool
  for (let x = 0; x < SX; x++) for (let z = 0; z < SZ; z++) put(x, 0, z, 'stone');
  put(2, 0, 13, 'soul_sand');
  put(3, 0, 13, 'soul_sand');
  // on blocks whose click opens or uses them
  put(1, 1, 1, 'cauldron');
  put(2, 1, 1, 'jungle_wall_sign', { facing_direction: 5 });
  put(1, 1, 3, 'crafter', { orientation: 'north_up' });
  put(1, 2, 3, 'gray_carpet');
  put(1, 1, 5, 'smithing_table');
  put(1, 2, 5, 'gray_carpet');
  put(4, 1, 3, 'stone');
  put(3, 1, 3, 'pale_oak_trapdoor', { direction: 2, upside_down_bit: true, open_bit: false });
  put(3, 2, 3, 'flower_pot');
  put(5, 1, 1, 'cherry_button', { facing_direction: 1 });
  put(5, 2, 1, 'end_rod', { facing_direction: 1 });
  put(7, 1, 2, 'stone');
  put(7, 1, 1, 'tripwire_hook', { direction: 2 });
  put(7, 2, 1, 'end_rod', { facing_direction: 1 });
  // end rods nothing holds
  put(9, 3, 1, 'end_rod', { facing_direction: 3 });
  put(9, 3, 2, 'end_rod', { facing_direction: 2 });
  put(9, 3, 4, 'end_rod', { facing_direction: 1 });
  // string
  put(5, 1, 3, 'trip_wire');
  put(5, 2, 3, 'trip_wire');
  put(5, 1, 4, 'trip_wire');
  // vines: on a block, under a vine with nothing behind, and with another vine in the cell behind
  for (const y of [1, 2, 3]) put(11, y, 6, 'stone');
  put(11, 3, 5, 'stone');
  put(12, 3, 5, 'vine', { vine_direction_bits: 2 });
  put(12, 2, 5, 'vine', { vine_direction_bits: 2 });
  put(11, 2, 5, 'vine', { vine_direction_bits: 1 });
  put(12, 1, 5, 'vine', { vine_direction_bits: 2 });
  put(10, 2, 6, 'vine', { vine_direction_bits: 8 });
  // coral fans, candle cakes, grindstones
  put(1, 1, 8, 'dead_brain_coral_fan');
  put(2, 1, 8, 'dead_brain_coral_fan');
  put(4, 1, 8, 'stone');
  put(5, 1, 8, 'dead_horn_coral_wall_fan', { coral_direction: 1 });
  put(7, 1, 8, 'candle_cake');
  put(8, 1, 8, 'white_candle_cake');
  put(10, 1, 8, 'stone');
  put(11, 1, 8, 'grindstone', { attachment: 'side', direction: 3 });
  put(13, 1, 8, 'grindstone', { attachment: 'standing', direction: 0 });
  // banners
  put(13, 1, 1, 'stone');
  put(13, 2, 1, 'stone');
  put(12, 2, 1, 'wall_banner', { facing_direction: 4, colour: 'white' });
  put(13, 1, 3, 'standing_banner', { ground_sign_direction: 4, colour: 'black' });
  // the pool: a rim of stone, 7 x 4 of water inside, two bubble columns; a single source in a rim of its own
  for (let x = 0; x <= 8; x++) {
    for (let z = 11; z <= 16; z++) {
      const rim = x === 0 || x === 8 || z === 11 || z === 16;
      if (rim) put(x, 1, z, 'stone');
      else if (z === 13 && (x === 2 || x === 3)) put(x, 1, z, 'bubble_column', { drag_down: false });
      else put(x, 1, z, 'water', { liquid_depth: 0 });
    }
  }
  put(11, 1, 12, 'water', { liquid_depth: 0 });
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) put(11 + dx, 1, 12 + dz, 'stone');
  // the roof on four posts
  for (const [x, z] of [[10, 14], [14, 14], [10, 16], [14, 16]] as const) for (let y = 1; y < ROOF_Y; y++) put(x, y, z, 'stone');
  for (let x = 10; x <= 14; x++) for (let z = 14; z <= 16; z++) put(x, ROOF_Y, z, 'dark_oak_planks');
  return [...out.values()];
}

/** The cells as a layers file (one legend character a block and state). */
function layersFile(cells: readonly FileCell[]): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789#@%&*+=?!$';
  const legend: Record<string, { name: string; states?: St }> = {};
  const by = new Map<string, string>();
  const sy = Math.max(...cells.map((c) => c.y)) + 1;
  const rows: string[][][] = Array.from({ length: sy }, () => Array.from({ length: SZ }, () => Array.from({ length: SX }, () => '.')));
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
  return JSON.stringify({ name: 'every', layers: rows.map((l) => l.map((r) => r.join('').replace(/\.+$/, ''))), legend });
}

/** What truth:blocksdiff expects in a cell: the block and the states the file gives (a banner's colour is none). */
function expected(c: FileCell): string {
  const st = Object.entries(c.states ?? {}).filter(([k]) => k !== 'colour');
  return st.length ? `${c.name}[${st.map(([k, v]) => `${k}=${String(v)}`).join(';')}]` : c.name;
}

describe.skipIf(!RUN)('@bds build: every kind the builder used to refuse or skip (Track B14)', () => {
  const area = privateArea();
  const notes: string[] = [];
  const builds = mkdtempSync(join(tmpdir(), 'bedrockbot-builds-'));
  let bot: BuildBot | undefined;
  const at: Vec3 = { x: area.x + 2, y: F - 1, z: area.z + 2 };
  const cells = everyCells();
  const pond = { x: area.x - 12, z: area.z + 8 };

  beforeAll(async () => {
    writeFileSync(join(builds, 'every.json'), layersFile(cells));
    await prepareServer();
    // (random ticks stay on: with `randomtickspeed 0` no bubble column forms over soul sand, measured)
    bot = await startBuildBot('Every', builds);
    await teleport(bot, { x: area.x + 0.5, y: F, z: area.z + 0.5 });
    await clearArea(bot.truth, area, 28, 18);
    await sleep(500);
  }, 120_000);

  afterAll(async () => {
    if (bot) {
      await clearArea(bot.truth, area, 28, 18).catch(() => undefined);
      await bot.stop();
    }
    rmSync(builds, { recursive: true, force: true });
    console.log(`[build-every e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 120_000);

  it('builds every cell of the file: nothing refused, nothing skipped, the blocks and their states as the file has them', async () => {
    const b = bot!;
    // the file's floor replaces the ground's top layer; a pond of still water 12 blocks off for the first buckets
    await truthLoaded(b.truth, 'fill', [at.x - 1, at.y, at.z - 1, at.x + SX, at.y, at.z + SZ, 'air']);
    await truthLoaded(b.truth, 'fill', [pond.x - 1, F - 1, pond.z - 1, pond.x + 1, F - 1, pond.z + 1, 'water']);
    await b.truth.ok('clear', [b.name]);
    const need: Record<string, number> = {};
    for (const c of cells) {
      if (c.name === 'water' || c.name === 'bubble_column' || c.name.endsWith('banner')) continue;
      const item = c.name === 'trip_wire' ? 'string' : c.name === 'jungle_wall_sign' ? 'jungle_sign' : c.name === 'dead_horn_coral_wall_fan' ? 'dead_horn_coral_fan' : c.name.endsWith('candle_cake') ? 'cake' : c.name;
      need[item] = (need[item] ?? 0) + 1;
    }
    need.candle = 1;
    need.white_candle = 1;
    need.bucket = 2;
    need.dirt = 64;
    for (const [item, n] of Object.entries(need)) await b.truth.ok('give', [b.name, item, n]);
    await buildCmd('give', b.name, 'banner', '1', '15');
    await buildCmd('give', b.name, 'banner', '1', '0');
    await teleport(b, { x: at.x - 3.5, y: F, z: at.z - 3.5 });
    await sleep(1500);

    const where = `${at.x} ${at.y} ${at.z}`;
    let from = b.said.length;
    await b.command(`!build materials file every ${where}`);
    const materials = await b.reply((s) => s.startsWith('materials for '), from, 30_000);
    await sleep(1500);
    notes.push(`materials: ${b.said.slice(from).join(' || ')}`);
    expect(b.said.slice(from).join(' ')).not.toMatch(/refused/);
    expect(materials).toMatch(/^materials for file every /);

    from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command(`!build file every ${where}`);
    const first = await b.reply((s) => s.startsWith('building ') || s.startsWith('build'), from, 60_000);
    notes.push(`start: ${first}`);
    expect(first).toMatch(new RegExp(`^building file every at ${where}: ${cells.length} to place`));
    expect(first).not.toMatch(/refused/);
    // (polled in waits of a few minutes: the whole build takes 10 to 20)
    let end: string | undefined;
    for (let i = 0; i < 12 && !end; i++) {
      end = await b.reply((s) => s.startsWith('build file every at') && /: (done|stopped)/.test(s), from, 300_000).catch(() => undefined);
      if (!end) notes.push(`${((Date.now() - t0) / 1000).toFixed(0)} s: ${b.build.status()}`);
    }
    const secs = (Date.now() - t0) / 1000;
    await sleep(3000);
    const want = new Map(cells.map((c) => [`${c.x},${c.y},${c.z}`, expected(c)] as const));
    // (a vine grows on its own in the minutes the build takes: an empty cell beside or under one may hold a vine)
    const vines = cells.filter((c) => c.name === 'vine');
    const mayGrow = (x: number, y: number, z: number): boolean => vines.some((v) => Math.abs(v.x - x) <= 1 && Math.abs(v.z - z) <= 1 && y <= v.y + 1 && y >= v.y - 3);
    const expect0 = (x: number, y: number, z: number): string => want.get(`${x},${y},${z}`) ?? (mayGrow(x, y, z) ? '*' : 'air');
    const max = { x: at.x + SX - 1, y: at.y + ROOF_Y, z: at.z + SZ - 1 };
    // (the box in slabs of a few layers: a slab's palette and runs fit one command)
    let diffs = 0;
    let count = 0;
    const firstDiffs: unknown[] = [];
    for (let y = at.y; y <= max.y; y += 3) {
      const d = await b.truth.blocksDiff({ x: at.x, y, z: at.z }, { x: max.x, y: Math.min(max.y, y + 2), z: max.z }, (c) => expect0(c.x - at.x, c.y - at.y, c.z - at.z));
      diffs += d.diffs;
      count += d.count;
      firstDiffs.push(...d.first.slice(0, 8));
    }
    const counts = await b.truth.counts(b.name);
    const logs = b.logs.slice(logFrom);
    const said = b.said.slice(from);
    const water = logs.filter((l) => /build: .*(bucket|water|source)/.test(l)).slice(0, 12);
    notes.push(`end: ${end ?? 'none'} (${secs.toFixed(0)} s) | blocksdiff ${diffs} of ${count} ${JSON.stringify(firstDiffs.slice(0, 12))}`);
    notes.push(`said: ${said.filter((s) => !s.startsWith('building ')).join(' || ')}`);
    notes.push(`inventory after: ${JSON.stringify(counts)}`);
    for (const l of water) notes.push(l);
    for (const l of logs.filter((l) => /skipp|kept with|ends with| warn /.test(l)).slice(0, 20)) notes.push(l);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${end ?? 'no end'} | ${secs.toFixed(0)} s | blocksdiff ${diffs} of ${count} ${JSON.stringify(firstDiffs.slice(0, 12))}\n`);
    expect(end).toBeDefined();
    expect(end).toMatch(new RegExp(`: done, ${cells.length} / ${cells.length} placed, 0 skipped`));
    expect(end).not.toMatch(/refused|other states/);
    expect(end).toMatch(/2 banners plain/);
    expect(diffs).toBe(0);
    // the buckets came back, and no scaffold block stayed
    expect((counts.bucket ?? 0) + (counts.water_bucket ?? 0)).toBe(2);

    // a done build with nothing left has nothing to resume
    from = b.said.length;
    await b.command('!build resume');
    expect(await b.reply((s) => s.startsWith('build: '), from, 30_000)).toMatch(/is done \(nothing to resume\)/);
  }, 3_900_000);
});
