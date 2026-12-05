// e2e (tag @bds), docs/build.md "Pixels by map colour", decision 0160 addendum 2 (Track B31): a map art's dirt pixels
// turned into grass on a live 2 x 2 art (green on the map, dirt is brown), and the end check could not see it: it took
// grass for the dirt placed (a house's rule). On a flat, peaceful server with the truth pack (bds-build by default):
//   facts    the Bedrock facts the track relies on, measured: the map colour of dirt, coarse dirt and grass (a map made
//            over a patch of each, level with the grass north of it), and grass spreading onto dirt but not onto coarse
//            dirt (cells of each beside the grass ground, at the ground's level and one over it, with the random tick
//            speed raised for BUILD_DIRT_SPREAD_S seconds).
//   art      a flat map art 16 x 8 (half of it dirt pixels, the rest white wool and stone) built with fetch from a home
//            chest holding dirt and gravel (the wool and stone carried); the random tick speed is then raised for
//            BUILD_DIRT_SPREAD_S seconds (the ground's grass round the art spreads onto dirt pixels), some pixels are set
//            to grass and some to dirt by the console (an art built before the change, partly turned green), and the done
//            art is resumed (`!build resume`: its pixel check). Passes when the art is built with coarse dirt for its
//            dirt pixels (crafted from the dirt and gravel), the game turns none of them green, the resume says the dirt
//            pixels to build again and the end line counts them (`map pixels: 128 checked, N fixed (N dirt pixels made
//            coarse_dirt)`), and blocksdiff is 0 over the art with coarse dirt for dirt.
//   BUILD_DIRT=1          run it (with BDS_E2E=1)
//   BUILD_DIRT_ONLY       a regular expression of the cases to run (facts|art)
//   BUILD_DIRT_OUT        a file the summary lines are appended to
//   BUILD_DIRT_SPREAD_S   seconds of raised random ticks (60)
//   BUILD_DIRT_TICKS      the random tick speed for them (200; the server's default is 1)
// Env: BUILD_BDS_HOST / BUILD_BDS_PORT / BUILD_BDS_CONTAINER (build-truth.ts), BUILD_VERBOSE=1, BUILD_LOG_FILE.
import { randomInt } from 'node:crypto';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { homeControlOf } from '../../src/chat/commands-home.ts';
import type { Vec3 } from '../../src/connection/types.ts';
import { mapLayout, MAP_SIDE, pixelColour } from '../../src/skills/build/mapart.ts';
import { wireItemOf } from '../../src/skills/place/place.ts';
import { useItemTransaction } from '../../src/skills/survival/eat.ts';
import type { Hotbar } from '../../src/world/hotbar.ts';
import { buildCmd, clearArea, E2E, FEET_Y, prepareServer, sleep, startBuildBot, teleport, truthLoaded, until, type BuildBot } from './build-truth.ts';

const F = FEET_Y;
const RUN = E2E && process.env.BUILD_DIRT === '1';
const ONLY = process.env.BUILD_DIRT_ONLY ? new RegExp(process.env.BUILD_DIRT_ONLY) : undefined;
const want = (c: string): boolean => !ONLY || ONLY.test(c);
const OUT = process.env.BUILD_DIRT_OUT;
const SPREAD_S = Number(process.env.BUILD_DIRT_SPREAD_S ?? 60);
const TICKS = Number(process.env.BUILD_DIRT_TICKS ?? 200);
const W = 16;
const D = 8;
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
const rgba = (v: number): [number, number, number, number] => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, v >>> 24];
const id = (n: string): string => n.replace(/^minecraft:/, '');

interface MapPacket {
  map_id: bigint | number;
  origin?: { x: number; y: number; z: number };
  width?: number;
  x_offset?: number;
  y_offset?: number;
  pixels?: number[];
}
const json = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => (typeof x === 'bigint' ? x.toString() : x));

describe.skipIf(!RUN)('@bds build: a map art by map colour, its dirt pixels as coarse dirt (Track B31)', () => {
  const notes: string[] = [];
  const builds = RUN ? mkdtempSync(join(tmpdir(), 'bedrockbot-builds-')) : '';
  const progressFile = join(builds, 'progress.json');
  let bot: BuildBot | undefined;
  const packets: MapPacket[] = [];
  // a map square far out for the art, and the one east of the next for the facts
  const corner = { x: 128 * (600 + 2 * randomInt(20)) - 64, z: 128 * (600 + randomInt(20)) - 64 };
  const layout = mapLayout({ x: W, z: D }, corner);
  const facts = { x: corner.x + 3 * MAP_SIDE + 40, z: corner.z + 40 };
  const name = 'dirtart';
  const home = { x: layout.x + 8, y: F, z: layout.z + D + 8 };
  const chest = { x: home.x + 3, y: F, z: home.z };
  // the art's kinds: dirt on every other cell of a checker and along its whole border (beside the ground's grass), the
  // rest white wool and stone
  const kindAt = (x: number, z: number): string => (x === 0 || z === 0 || x === W - 1 || z === D - 1 || (x + z) % 2 === 0 ? 'dirt' : (x + 2 * z) % 3 === 0 ? 'stone' : 'white_wool');
  const cellOf = (x: number, z: number): Vec3 => ({ x: layout.x + x, y: F, z: layout.z + z });
  const need = new Map<string, number>();
  for (let x = 0; x < W; x++) for (let z = 0; z < D; z++) need.set(kindAt(x, z), (need.get(kindAt(x, z)) ?? 0) + 1);
  const dirtCells = [...Array(W * D).keys()].map((i) => ({ x: i % W, z: Math.floor(i / W) })).filter((c) => kindAt(c.x, c.z) === 'dirt');
  const say = (l: string): void => {
    notes.push(l);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${l}\n`);
  };

  /** Use an empty map where the bot stands: the map's origin and its pixels (build-mapart.test.ts's way). */
  async function useMap(b: BuildBot): Promise<{ origin: Vec3; pixels: Int32Array }> {
    const mob = b.built.mobility!;
    await b.truth.ok('clear', [b.name]);
    await sleep(300);
    await b.truth.ok('give', [b.name, 'empty_map', 1]);
    const slot = await until(() => {
      const i = mob.world.inventory.slots.findIndex((s, k) => k < 9 && s?.name === 'empty_map');
      return i >= 0 ? i : undefined;
    }, 10_000, 'the empty map in the hotbar');
    const hotbar = (mob.skills as unknown as { parts: { hotbar?: Hotbar } }).parts.hotbar;
    if (mob.world.inventory.selected !== slot) {
      if (!hotbar) throw new Error('no hotbar to select the map with');
      hotbar.select(slot);
      await mob.loop.waitTicks(4);
    }
    const from = packets.length;
    const p = mob.loop.state.pos;
    b.conn.queue('inventory_transaction', useItemTransaction({ hotbarSlot: slot, held: wireItemOf(mob.world.inventory.slots[slot], mob.world.inventory.rawItem(0, slot)), eye: { x: p.x, y: p.y + 1.62, z: p.z } }));
    await until(() => (mob.world.inventory.slots.some((s) => s?.name === 'filled_map') ? true : undefined), 10_000, 'the filled map');
    const filled = mob.world.inventory.slots.findIndex((s) => s?.name === 'filled_map');
    const raw = mob.world.inventory.rawItem(0, filled);
    let pk = await until(() => packets.slice(from).find((x) => x.origin !== undefined), 3_000, 'a map packet').catch(() => undefined);
    if (!pk) {
      const s = json(raw);
      const m = /"map_uuid":\{"type":"long","value":(\[[^\]]+\]|"?-?\d+"?)/.exec(s) ?? /"map_uuid":(\[[^\]]+\]|"?-?\d+"?)/.exec(s);
      if (!m) throw new Error('no map_uuid on the filled map');
      const v = JSON.parse(m[1]!) as unknown;
      const mid = Array.isArray(v) ? BigInt.asIntN(64, (BigInt(Number(v[0]) | 0) << 32n) | BigInt(Number(v[1]) >>> 0)) : BigInt(String(v));
      b.conn.queue('map_info_request', { map_id: mid, client_pixels: [] });
      pk = await until(() => packets.slice(from).find((x) => x.origin !== undefined), 10_000, 'a map packet after map_info_request');
    }
    const mapId = String(pk.map_id);
    await sleep(4000);
    const pixels = new Int32Array(MAP_SIDE * MAP_SIDE);
    for (const q of packets.slice(from)) {
      if (String(q.map_id) !== mapId || !q.pixels?.length || !q.width) continue;
      const w = q.width;
      q.pixels.forEach((v, i) => {
        const x = (q.x_offset ?? 0) + (i % w);
        const y = (q.y_offset ?? 0) + Math.floor(i / w);
        if (x < MAP_SIDE && y < MAP_SIDE) pixels[y * MAP_SIDE + x] = v;
      });
    }
    return { origin: pk.origin!, pixels };
  }

  /** The art's blocks by kind (truth:blocksdiff's actual counts) and the cells that differ from `expected`. */
  const artNow = async (b: BuildBot, expected: (x: number, z: number) => string): Promise<{ kinds: Record<string, number>; diffs: number; first: unknown[] }> => {
    const d = await b.truth.blocksDiff(cellOf(0, 0), cellOf(W - 1, D - 1), (p) => expected(p.x - layout.x, p.z - layout.z));
    const kinds: Record<string, number> = {};
    for (const [k, n] of Object.entries(d.actual)) kinds[id(k)] = n;
    return { kinds, diffs: d.diffs, first: d.first.slice(0, 6) };
  };

  /** The end line of the build after `from`, the end check's log lines after `logFrom`. */
  const endOf = async (b: BuildBot, from: number, logFrom: number, t0: number): Promise<{ end: string; s: number; logs: string[] }> => {
    let end: string;
    try {
      end = await until(() => b.said.slice(from).find((x) => new RegExp(`^build file ${name}.*: (done|stopped)`).test(x)), 900_000, 'the end line', 1000);
    } catch (e) {
      say(`no end line; status ${b.build.status()}; logs ${b.logs.slice(logFrom).filter((l) => l.includes('build: ')).slice(-30).join(' || ')}`);
      throw e;
    }
    const s = (Date.now() - t0) / 1000;
    await sleep(1500);
    const i = b.said.indexOf(end, from);
    const whole = [end, ...b.said.slice(i + 1, i + 4).filter((x) => !/^(build|resuming|building) /.test(x))].join(' ');
    const logs = b.logs.slice(logFrom).filter((l) => /build: (end check|map pixels|section \d+ of)| craft: /.test(l));
    return { end: whole, s, logs };
  };

  const ticks = async (n: number): Promise<void> => {
    await buildCmd('gamerule', 'randomtickspeed', String(n));
  };

  beforeAll(async () => {
    const legend: Record<string, { name: string }> = { D: { name: 'dirt' }, S: { name: 'stone' }, W: { name: 'white_wool' } };
    const letter = (k: string): string => (k === 'dirt' ? 'D' : k === 'stone' ? 'S' : 'W');
    writeFileSync(join(builds, `${name}.json`), JSON.stringify({ name, layers: [[...Array(D).keys()].map((z) => Array.from({ length: W }, (_, x) => letter(kindAt(x, z))).join(''))], legend }));
    await prepareServer();
    await ticks(1);
    bot = await startBuildBot('Dirt', builds, { home }, { values: { buildProgress: progressFile }, settings: { autoUnload: false, autoMend: false, autoFly: false, buildResume: false }, at: centre(home) });
    bot.conn.on('clientbound_map_item_data', (p) => packets.push(p as unknown as MapPacket));
  }, 180_000);

  afterAll(async () => {
    await ticks(1).catch(() => undefined);
    if (bot) {
      await bot.command('!build stop').catch(() => undefined);
      await teleport(bot, centre(home)).catch(() => undefined);
      await truthLoaded(bot.truth, 'container', [chest.x, chest.y, chest.z, 'clear']).catch(() => undefined);
      await clearArea(bot.truth, { x: layout.x + 8, z: layout.z + 8 }, 20, 6).catch(() => undefined);
      await teleport(bot, centre({ x: facts.x, y: F, z: facts.z })).catch(() => undefined);
      await clearArea(bot.truth, { x: facts.x + 6, z: facts.z + 4 }, 14, 4).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop().catch(() => undefined);
    }
    rmSync(builds, { recursive: true, force: true });
    console.log(`[build-dirt e2e] art corner ${corner.x} ${corner.z}\n  ${notes.join('\n  ')}`);
  }, 300_000);

  it.skipIf(!want('facts'))('facts: coarse dirt shows dirt colour on a Bedrock map; grass spreads onto dirt, not onto coarse dirt', async () => {
    const b = bot!;
    await teleport(b, centre({ x: facts.x, y: F, z: facts.z }));
    await sleep(1500);
    await clearArea(b.truth, { x: facts.x + 6, z: facts.z + 4 }, 14, 4);
    // no random ticks until the map is read (at the default of 1 a dirt cell beside the grass turned green before the
    // map read it: the dirt row showed two colours)
    await ticks(0);
    // the colours: 6 cells each of dirt, coarse dirt and grass at the ground's level (level with the grass north of it)
    const kinds = ['dirt', 'coarse_dirt', 'grass_block'];
    const colourCells = kinds.map((k, i) => ({ k, cells: [...Array(6).keys()].map((j) => ({ x: facts.x + 2 * j, y: F - 1, z: facts.z + 2 * i })) }));
    for (const r of colourCells) for (const c of r.cells) await truthLoaded(b.truth, 'set', [c.x, c.y, c.z, r.k]);
    // the spread: rows of dirt and of coarse dirt beside the grass ground, at its level (y F - 1) and one over it (y F,
    // as a flat art's pixel on the ground), each cell with grass round it
    const rows: { k: string; up: boolean; cells: Vec3[] }[] = [];
    for (const [i, k] of ['dirt', 'coarse_dirt'].entries()) {
      for (const up of [false, true]) {
        const z = facts.z + 8 + 2 * (2 * i + (up ? 1 : 0));
        const cells = [...Array(8).keys()].map((j) => ({ x: facts.x + 2 * j, y: up ? F : F - 1, z }));
        for (const c of cells) await truthLoaded(b.truth, 'set', [c.x, c.y, c.z, k]);
        rows.push({ k, up, cells });
      }
    }
    await sleep(1000);
    await teleport(b, centre({ x: facts.x + 6, y: F, z: facts.z - 6 }));
    const m = await useMap(b);
    const pix = (x: number, z: number): string => rgba(m.pixels[(z - (m.origin.z - 64)) * MAP_SIDE + (x - (m.origin.x - 64))]!).slice(0, 3).join(',');
    const colours = colourCells.map((r) => ({ k: r.k, seen: [...new Set(r.cells.map((c) => pix(c.x, c.z)))] }));
    say(`facts: map colours (level): ${colours.map((c) => `${c.k} ${c.seen.join(' / ')}`).join('; ')} (dirt's colour level by the table: ${pixelColour('dirt', 'level')!.join(',')})`);
    // the random ticks raised: what each row became
    await ticks(TICKS);
    const t0 = Date.now();
    await sleep(SPREAD_S * 1000);
    await ticks(1);
    const s = (Date.now() - t0) / 1000;
    const became: string[] = [];
    const grassOn = new Map<string, number>();
    for (const r of rows) {
      const got: string[] = [];
      for (const c of r.cells) got.push(id(((await truthLoaded<{ typeId?: string }>(b.truth, 'block', [c.x, c.y, c.z])).typeId ?? '?')));
      const g = got.filter((n) => n === 'grass_block').length;
      grassOn.set(`${r.k}${r.up ? ' up' : ''}`, g);
      became.push(`${r.k} ${r.up ? 'one over the ground' : 'at the ground'}: ${g} of ${r.cells.length} grass (${[...new Set(got)].join(', ')})`);
    }
    say(`facts: random tick speed ${TICKS} for ${s.toFixed(0)} s: ${became.join('; ')}`);
    const dirt = colours.find((c) => c.k === 'dirt')!.seen;
    const coarse = colours.find((c) => c.k === 'coarse_dirt')!.seen;
    const grass = colours.find((c) => c.k === 'grass_block')!.seen;
    expect(dirt.length).toBe(1);
    expect(coarse).toEqual(dirt);
    expect(grass[0]).not.toBe(dirt[0]);
    expect((grassOn.get('dirt') ?? 0) + (grassOn.get('dirt up') ?? 0)).toBeGreaterThan(0);
    expect((grassOn.get('coarse_dirt') ?? 0) + (grassOn.get('coarse_dirt up') ?? 0)).toBe(0);
  }, 600_000);

  it.skipIf(!want('art'))('art: dirt pixels built as coarse dirt (crafted); an art with dirt and grass pixels made coarse dirt by its pixel check', async () => {
    const b = bot!;
    await teleport(b, centre(home));
    await sleep(1500);
    await clearArea(b.truth, { x: layout.x + 8, z: layout.z + 8 }, 20, 6);
    await truthLoaded(b.truth, 'set', [chest.x, chest.y, chest.z, 'chest']);
    await truthLoaded(b.truth, 'container', [chest.x, chest.y, chest.z, 'clear']);
    // the home chest: dirt and gravel (2 of each make 4 coarse dirt); the wool and the stone carried
    await truthLoaded(b.truth, 'chestput', [chest.x, chest.y, chest.z, 'dirt', 64, 2]);
    await truthLoaded(b.truth, 'chestput', [chest.x, chest.y, chest.z, 'gravel', 64, 1]);
    await b.truth.ok('clear', [b.name]);
    for (const k of ['white_wool', 'stone']) await b.truth.ok('give', [b.name, k, (need.get(k) ?? 0) + 4]);
    await sleep(1500);
    await homeControlOf(b.task)!.logistics.scan(() => false, { force: true, retry: true });
    say(`art: ${W} x ${D} at ${layout.x} ${F} ${layout.z} (${[...need].map(([k, n]) => `${n} ${k}`).join(', ')}); home chest 128 dirt, 64 gravel`);
    // 1. the build
    let from = b.said.length;
    let logFrom = b.logs.length;
    const fetchFrom = b.build.fetched.length;
    let t0 = Date.now();
    await b.command(`!build file ${name} map ${corner.x + 10} ${F} ${corner.z + 10} fetch`);
    const start = await b.reply((x) => x.startsWith('building ') || x.startsWith('build: '), from, 300_000);
    say(`art: start: ${start}`);
    let r = await endOf(b, from, logFrom, t0);
    say(`art: build end (${r.s.toFixed(0)} s): ${r.end}`);
    say(`art: fetch steps: ${b.build.fetched.slice(fetchFrom).join(' | ')}`);
    await until(() => (b.processes.userProcesses().length === 0 ? true : undefined), 120_000, 'the build over').catch(() => undefined);
    const coarseOf = (x: number, z: number): string => (kindAt(x, z) === 'dirt' ? 'coarse_dirt' : kindAt(x, z));
    const built = await artNow(b, coarseOf);
    say(`art: built: ${JSON.stringify(built.kinds)}, ${built.diffs} cells differ from the art with coarse dirt for dirt ${JSON.stringify(built.first)}`);
    // 2. the game's spread, with the random ticks raised
    await ticks(TICKS);
    await sleep(SPREAD_S * 1000);
    await ticks(1);
    const spread = await artNow(b, coarseOf);
    say(`art: after ${SPREAD_S} s at random tick speed ${TICKS}: ${JSON.stringify(spread.kinds)} (${spread.kinds.grass_block ?? 0} pixels green)`);
    // 3. an art built before (dirt pixels), partly turned green: 6 dirt pixels set to grass, 6 to dirt
    const toGrass = dirtCells.filter((_c, i) => i % 5 === 1).slice(0, 6);
    const toDirt = dirtCells.filter((_c, i) => i % 5 === 3).slice(0, 6);
    for (const c of toGrass) await truthLoaded(b.truth, 'set', [layout.x + c.x, F, layout.z + c.z, 'grass_block']);
    for (const c of toDirt) await truthLoaded(b.truth, 'set', [layout.x + c.x, F, layout.z + c.z, 'dirt']);
    await sleep(2000);
    const before = await artNow(b, coarseOf);
    say(`art: ${toGrass.length} dirt pixels set to grass, ${toDirt.length} to dirt: ${JSON.stringify(before.kinds)}`);
    // 4. the resume: the done art's pixel check
    from = b.said.length;
    logFrom = b.logs.length;
    t0 = Date.now();
    await b.command('!build resume');
    const resumed = await b.reply((x) => x.startsWith('resuming build ') || x.startsWith('build: '), from, 120_000);
    say(`art: resume: ${resumed}`);
    r = await endOf(b, from, logFrom, t0);
    say(`art: resume end (${r.s.toFixed(0)} s): ${r.end}`);
    for (const l of r.logs.filter((x) => /end check|map pixels/.test(x))) say(`art: ${l.replace(/^.*?build: /, 'build: ')}`);
    await until(() => (b.processes.userProcesses().length === 0 ? true : undefined), 120_000, 'the build over').catch(() => undefined);
    const after = await artNow(b, coarseOf);
    say(`art: after the resume: ${JSON.stringify(after.kinds)}, ${after.diffs} cells differ ${JSON.stringify(after.first)}`);
    const fixed = (spread.kinds.grass_block ?? 0) + (spread.kinds.dirt ?? 0) + toGrass.length + toDirt.length;
    expect(start).toContain('dirt pixels built as coarse_dirt (same map colour; grass does not spread to it)');
    expect(built.diffs).toBe(0);
    expect(b.build.fetched.slice(fetchFrom).some((x) => x.startsWith('craft coarse_dirt'))).toBe(true);
    expect(spread.kinds.grass_block ?? 0).toBe(0);
    expect(resumed).toMatch(/\d+ dirt pixels to build again as coarse_dirt/);
    expect(r.end).toMatch(new RegExp(`map pixels: ${W * D} checked, ${fixed} fixed \\(${fixed} dirt pixels made coarse_dirt\\)`));
    expect(after.diffs).toBe(0);
  }, 2_400_000);
});
