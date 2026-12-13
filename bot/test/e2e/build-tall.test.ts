// e2e (tag @bds), docs/build.md "Tall builds", decision 0171: tall and many-storey builds in survival, measured the
// same way on the code before a change and after it (the file imports nothing the change adds). On a flat, peaceful
// server with the truth pack (bds-build by default). Each case clears its ground, gives the bot its kit, builds,
// then reads every cell back (truth:blocksdiff) and counts the scaffold blocks left in the world.
//   room     a hollow room of cobblestone 6 x 6, BUILD_TALL_ROOM_H high (50), a doorway 1 x 2 in its north wall, built
//            from the inventory (its blocks, 64 dirt for the scaffold, an iron pickaxe, a water bucket)
//   pagoda   the cherry blossom pagoda keep (bot/test/unit/fixtures/build/pagoda.json: a design drawn by `!design`,
//            13 x 25 x 13, its storeys joined by its own ladders), its site work (a stone stair up the plinth's north
//            side) set by commands, built with `fetch` from two home chests holding its blocks (the bot carries the
//            pickaxe, the water bucket and 64 dirt)
//   house    the large_house preset with `!build preset large_house x y z` from the inventory
//   storeys  Track B39: two storeys of stone bricks 11 x 11 x 11 with nothing joining them (a doorway into the ground
//            storey), from the inventory with 16 ladders for its way up
//   ring     Track B40: a ring of stone bricks 6 x 6 x 18 with no way into its inside (the Realm's test ring), from the
//            inventory
//   glassring, sandring  Track B41: the same ring of glass, of sand
//   pit, sandpit  Track B41: the bot on the floor of a pit 6 x 6 in a mound of stone (10 deep; 8 deep with sides of sand
//            a band 4 wide round it), a wall of 4 stone bricks on the mound 7 off the pit to build
// Each case writes one line: the end line, the seconds from the command, the cells placed and skipped, the scaffold
// blocks placed and dug, the climbs (times the bot came to stand on a block of its scaffold kind from off it), the
// walks, the falls of more than 3 blocks and the health lost, deaths, the cells that differ, the scaffold left.
//   BUILD_TALL=1          run it (with BDS_E2E=1)
//   BUILD_TALL_ONLY       a regular expression of the cases (room|pagoda|house|storeys|ring|glassring|sandring|pit|sandpit|pitnear; all by default)
// (B33's castle, 44 x 19 x 44, hours in survival, is measured by the planner only: docs/build.md "Tall builds".)
//   BUILD_TALL_LABEL      a word for the lines (before / after)
//   BUILD_TALL_OUT        a file the lines are appended to
//   BUILD_TALL_RISE       the buildRise setting where the code has it (default 64; 0: off)
//   BUILD_TALL_ROOM_H     the room's height (50)
// Env: BUILD_BDS_HOST / BUILD_BDS_PORT / BUILD_BDS_CONTAINER (build-truth.ts), BUILD_VERBOSE=1, BUILD_LOG_FILE.
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/connection/types.ts';
import { SETTING_DEFS } from '../../src/config/settings.ts';
import { placeStructure } from '../../src/skills/build/formats/index.ts';
import { readLayers } from '../../src/skills/build/formats/layers.ts';
import { shippedPresets, presetStructure } from '../../src/skills/build/design/presets.ts';
import { resolveBlocks } from '../../src/skills/build/states.ts';
import type { BuildBlock } from '../../src/skills/build/types.ts';
import { clearArea, E2E, FEET_Y, prepareServer, privateArea, sleep, startBuildBot, teleport, truthLoaded, watchFalls, type BuildBot } from './build-truth.ts';

const F = FEET_Y;
const RUN = E2E && process.env.BUILD_TALL === '1';
const ONLY = new RegExp(process.env.BUILD_TALL_ONLY ?? '.');
const want = (c: string): boolean => ONLY.test(c);
const LABEL = process.env.BUILD_TALL_LABEL ?? 'run';
const OUT = process.env.BUILD_TALL_OUT;
const RISE = Number(process.env.BUILD_TALL_RISE ?? 64);
const ROOM_H = Number(process.env.BUILD_TALL_ROOM_H ?? 50);
const HAS_RISE = 'buildRise' in SETTING_DEFS;
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
const SCAFFOLD = 'dirt';

interface Stats {
  placed: number;
  skipped: unknown[];
  scaffoldsPlaced: number;
  scaffoldsRemoved: number;
  walks: number;
  columns?: number;
  climbs?: number;
  detourClimbs?: number;
}

function roomText(side: number, h: number): string {
  const layers: string[][] = [];
  for (let y = 0; y < h; y++) {
    const rows: string[] = [];
    for (let z = 0; z < side; z++) {
      let row = '';
      for (let x = 0; x < side; x++) {
        const edge = x === 0 || x === side - 1 || z === 0 || z === side - 1;
        const door = z === 0 && x === Math.floor(side / 2) && y < 2;
        row += edge && !door ? 'c' : '.';
      }
      rows.push(row);
    }
    layers.push(rows);
  }
  return JSON.stringify({ name: 'tallroom', layers, legend: { c: 'cobblestone' } });
}

/**
 * Track B39: two storeys of stone bricks `side` x `side`: a floor, walls 4 high, a floor, walls 4 high, a roof; a doorway
 * 1 x 2 into the ground storey (north), nothing joining the storeys.
 */
function storeysText(side: number): string {
  const layers: string[][] = [];
  for (let y = 0; y <= 10; y++) {
    const rows: string[] = [];
    for (let z = 0; z < side; z++) {
      let row = '';
      for (let x = 0; x < side; x++) {
        const floor = y === 0 || y === 5 || y === 10;
        const edge = x === 0 || x === side - 1 || z === 0 || z === side - 1;
        const door = z === 0 && x === Math.floor(side / 2) && (y === 1 || y === 2);
        row += (floor || edge) && !door ? 's' : '.';
      }
      rows.push(row);
    }
    layers.push(rows);
  }
  return JSON.stringify({ name: 'storeys', layers, legend: { s: 'stone_bricks' } });
}

/** Track B40: a ring of stone bricks `side` x `side`, `h` high: walls and no way in. */
function ringText(side: number, h: number, name = 'stone_bricks'): string {
  const layers: string[][] = [];
  for (let y = 0; y < h; y++) {
    const rows: string[] = [];
    for (let z = 0; z < side; z++) {
      let row = '';
      for (let x = 0; x < side; x++) row += x === 0 || x === side - 1 || z === 0 || z === side - 1 ? 's' : '.';
      rows.push(row);
    }
    layers.push(rows);
  }
  return JSON.stringify({ name: 'ring', layers, legend: { s: name } });
}

/** The items a structure's blocks take (a door one, its upper half none). */
function itemsOf(blocks: BuildBlock[]): Map<string, number> {
  const items = new Map<string, number>();
  for (const r of resolveBlocks(blocks).cells) items.set(r.placement.item, (items.get(r.placement.item) ?? 0) + 1 + r.placement.merges);
  return items;
}

describe.skipIf(!RUN)('@bds build: tall and many-storey builds in survival (decision 0171)', () => {
  const area = privateArea();
  const builds = RUN ? mkdtempSync(join(tmpdir(), 'bedrockbot-builds-')) : '';
  let bot: BuildBot | undefined;
  const lines: string[] = [];
  const say = (l: string): void => {
    lines.push(l);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} [${LABEL}] ${l}\n`);
  };
  const at: Vec3 = { x: area.x, y: F, z: area.z };
  const home: Vec3 = { x: area.x - 8, y: F, z: area.z + 6 };
  const chests = [0, 2, 4].map((dz) => ({ x: area.x - 10, y: F, z: area.z + 2 + dz }));

  beforeAll(async () => {
    await prepareServer();
    const settings: Record<string, number | boolean> = { buildResume: false };
    if (HAS_RISE) settings.buildRise = RISE;
    bot = await startBuildBot('Tall', builds, { home }, { settings });
    await teleport(bot, centre(home));
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      for (const p of chests) await truthLoaded(bot.truth, 'container', [p.x, p.y, p.z, 'clear']).catch(() => undefined);
      await clearArea(bot.truth, area, 40, Math.max(ROOM_H, 30) + 6).catch(() => undefined);
      await bot.stop().catch(() => undefined);
    }
    rmSync(builds, { recursive: true, force: true });
    console.log(`[build-tall e2e ${LABEL}] area cell ${area.cell} (${area.x}, ${area.z}), buildRise ${HAS_RISE ? RISE : 'none'}\n  ${lines.join('\n  ')}`);
  }, 300_000);

  /** Climbs: times the bot came to stand on a block of the scaffold kind above the ground from another block (sampled). */
  const watchClimbs = (b: BuildBot): { stop(): number } => {
    const mob = b.built.mobility!;
    let on = false;
    let n = 0;
    const t = setInterval(() => {
      const s = mob.loop.state;
      if (!s.onGround) return;
      // (the block the feet stand on: on a full top the cell under the feet's, on a half top its own)
      const under = { x: Math.floor(s.pos.x), y: Math.floor(s.pos.y - 0.01), z: Math.floor(s.pos.z) };
      const name = (mob.world.blockAt(under)?.name ?? '').replace(/^minecraft:/, '');
      // (a cell read as air or not known under the feet for a moment, a block just dug under them: no change)
      if (name === '' || name === 'air' || name === 'unknown') return;
      const now = name === SCAFFOLD && under.y >= F;
      if (now && !on) n++;
      on = now;
    }, 100);
    return { stop: () => (clearInterval(t), n) };
  };

  /** The scaffold kind's blocks standing at or over the ground in the box round `min..max` (grown by 4). */
  const scaffoldLeft = async (b: BuildBot, min: Vec3, max: Vec3): Promise<number> => {
    let n = 0;
    for (let y = F; y <= max.y + 2; y++) {
      const d = await b.truth.blocksDiff({ x: min.x - 4, y, z: min.z - 4 }, { x: max.x + 4, y, z: max.z + 4 }, () => '*');
      n += d.actual[`minecraft:${SCAFFOLD}`] ?? 0;
    }
    return n;
  };

  /** Cells of the box holding another block than the structure's (a door's upper half: any). */
  const differ = async (b: BuildBot, blocks: BuildBlock[]): Promise<{ n: number; first: string[] }> => {
    const want = new Map(blocks.map((x) => [`${x.pos.x},${x.pos.y},${x.pos.z}`, x.name.replace(/^minecraft:/, '')] as const));
    for (const x of blocks) if (x.name.endsWith('_door')) want.set(`${x.pos.x},${x.pos.y + 1},${x.pos.z}`, '*');
    const xs = blocks.map((x) => x.pos.x);
    const ys = blocks.map((x) => x.pos.y);
    const zs = blocks.map((x) => x.pos.z);
    const min = { x: Math.min(...xs), y: Math.min(...ys), z: Math.min(...zs) };
    const max = { x: Math.max(...xs), y: Math.max(...ys), z: Math.max(...zs) };
    let n = 0;
    const first: string[] = [];
    for (let y = min.y; y <= max.y; y++) {
      const d = await b.truth.blocksDiff({ x: min.x, y, z: min.z }, { x: max.x, y, z: max.z }, (c) => want.get(`${c.x},${c.y},${c.z}`) ?? (c.y < F ? '*' : 'air'));
      n += d.diffs;
      for (const s of d.first) if (first.length < 6) first.push(`${s.x} ${s.y} ${s.z} ${s.expected}->${s.actual}`);
    }
    return { n, first };
  };

  /** Chests at home holding `items` (and the scaffold); the bot's memory of them read. */
  const stockHome = async (b: BuildBot, items: Map<string, number>): Promise<void> => {
    for (const p of chests) await truthLoaded(b.truth, 'set', [p.x, p.y, p.z, 'chest']);
    let chest = 0;
    let slots = 0;
    for (const [item, total] of items) {
      for (let left = total; left > 0; ) {
        if (slots >= 27) {
          chest++;
          slots = 0;
        }
        const p = chests[chest]!;
        const k = Math.min(Math.floor(left / 64), 27 - slots);
        if (k > 0) {
          await truthLoaded(b.truth, 'chestput', [p.x, p.y, p.z, item, 64, k]);
          slots += k;
          left -= 64 * k;
        } else {
          await truthLoaded(b.truth, 'chestput', [p.x, p.y, p.z, item, left, 1]);
          slots++;
          left = 0;
        }
      }
    }
    await teleport(b, centre(home));
    const from = b.said.length;
    await b.command('!chests scan');
    await b.reply((x) => /^chests: \d+ within /.test(x), from, 120_000);
  };

  const give = async (b: BuildBot, items: Map<string, number>): Promise<void> => {
    await b.truth.ok('clear', [b.name]);
    for (const [k, v] of items) for (let n = v; n > 0; n -= 64) await b.truth.ok('give', [b.name, k, Math.min(64, n)]);
    await sleep(800);
  };

  /** Run `cmd`, wait for the end line, and write the case's line. */
  const run = async (b: BuildBot, what: string, cmd: string, blocks: BuildBlock[], timeoutMs: number): Promise<string> => {
    const falls = watchFalls(b);
    const climbs = watchClimbs(b);
    const from = b.said.length;
    const t0 = performance.now();
    await b.command(cmd);
    let end: string;
    try {
      // (a preset's dig out and site work end with their own done lines: the structure's is the end)
      end = await b.reply((x) => (/^build [^:]+: (done|stopped|.* at \d+ \/)/.test(x) && !/\[(dig out|site work)\]/.test(x)) || x.startsWith('build: '), from, timeoutMs);
    } catch (e) {
      end = `no end line (${String(e)})`;
      await b.command('!build stop');
      await sleep(30_000);
    }
    const secs = (performance.now() - t0) / 1000;
    const f = falls.stop();
    const c = climbs.stop();
    await sleep(1500);
    const stats = (b.build as unknown as { proc?: { runner: { stats: Stats } } }).proc?.runner.stats;
    const xs = blocks.map((x) => x.pos.x);
    const zs = blocks.map((x) => x.pos.z);
    const ys = blocks.map((x) => x.pos.y);
    const left = await scaffoldLeft(b, { x: Math.min(...xs), y: F, z: Math.min(...zs) }, { x: Math.max(...xs), y: Math.max(...ys), z: Math.max(...zs) });
    const d = await differ(b, blocks);
    const timeLine = b.logs.filter((l) => l.includes(' build: time ')).slice(-1)[0]?.replace(/^.* build: time /, '') ?? '';
    say(
      `${what}: ${end.slice(0, 300)} | ${secs.toFixed(0)} s from the command | placed ${stats?.placed ?? '?'} skipped ${stats?.skipped.length ?? '?'} | scaffold ${stats?.scaffoldsPlaced ?? '?'} placed ${stats?.scaffoldsRemoved ?? '?'} dug, ${left} left | climbs ${c}${stats?.columns !== undefined ? ` (columns ${stats.columns})` : ''}, cut-off climbs ${stats?.climbs ?? 0}, detour climbs ${stats?.detourClimbs ?? 0} | walks ${stats?.walks ?? '?'} | falls ${f.falls} (deepest ${f.deepest.toFixed(1)}), hp lost ${f.hpLost}, deaths ${f.deaths} | ${d.n} cells differ${d.first.length ? ` (${d.first.join(', ')})` : ''} | time ${timeLine}`,
    );
    return end;
  };

  it.skipIf(!want('room'))(`room: 6 x 6 x ${ROOM_H} from the inventory`, async () => {
    const b = bot!;
    await clearArea(b.truth, area, 24, ROOM_H + 6);
    const text = roomText(6, ROOM_H);
    writeFileSync(join(builds, 'tallroom.json'), text);
    const blocks = placeStructure(readLayers(text, 'tallroom'), at);
    await give(b, new Map([['cobblestone', blocks.length], [SCAFFOLD, 64], ['iron_pickaxe', 1], ['water_bucket', 1]]));
    await teleport(b, centre({ x: at.x + 2, y: F, z: at.z - 4 }));
    const end = await run(b, `room 6x6x${ROOM_H}`, `!build file tallroom ${at.x} ${at.y} ${at.z}`, blocks, 7_200_000);
    expect(end).toMatch(/^build /);
  }, 7_500_000);

  it.skipIf(!want('pagoda'))('pagoda: the cherry blossom pagoda keep with fetch from home chests', async () => {
    const b = bot!;
    await clearArea(b.truth, area, 24, 32);
    const raw = readFileSync(new URL('../unit/fixtures/build/pagoda.json', import.meta.url), 'utf8');
    const o = JSON.parse(raw) as { site: { block: string | { name: string; states?: Record<string, unknown> }; cells: [number, number, number][] }[] };
    writeFileSync(join(builds, 'pagoda.json'), raw);
    // the site work: the stair up the plinth, its walls and torches (and the fill under it, the ground here)
    // (with the states the builder gives each block, as build-design places a design by commands; what hangs on a face last)
    const site: BuildBlock[] = [];
    for (const s of o.site) {
      const name = typeof s.block === 'string' ? s.block : s.block.name;
      const states = typeof s.block === 'string' ? undefined : s.block.states;
      for (const [x, y, z] of s.cells) if (y >= 0) site.push({ pos: { x: at.x + x, y: at.y + y, z: at.z + z }, name, ...(states ? { states } : {}) });
    }
    const cells = resolveBlocks(site).cells;
    for (const c of [...cells.filter((x) => !x.placement.need.realSupport), ...cells.filter((x) => x.placement.need.realSupport)]) {
      const st = Object.entries(c.placement.final).map(([k, v]) => `${k}=${String(v)}`);
      await truthLoaded(b.truth, 'setblock', [c.block.pos.x, c.block.pos.y, c.block.pos.z, c.placement.name, ...st]);
    }
    const blocks = placeStructure(readLayers(raw, 'pagoda'), at);
    await stockHome(b, itemsOf(blocks));
    await give(b, new Map([[SCAFFOLD, 64], ['iron_pickaxe', 1], ['water_bucket', 1]]));
    await teleport(b, centre({ x: at.x - 2, y: F, z: at.z + 9 }));
    const end = await run(b, 'pagoda', `!build file pagoda ${at.x} ${at.y} ${at.z} fetch`, blocks, 7_200_000);
    expect(end).toMatch(/^build /);
  }, 7_500_000);

  it.skipIf(!want('storeys'))('storeys: two storeys of stone bricks with no stair or ladder from the inventory', async () => {
    const b = bot!;
    await clearArea(b.truth, area, 24, 20);
    const text = storeysText(11);
    writeFileSync(join(builds, 'storeys.json'), text);
    const blocks = placeStructure(readLayers(text, 'storeys'), at);
    await give(b, new Map([['stone_bricks', blocks.length], [SCAFFOLD, 128], ['ladder', 16], ['iron_pickaxe', 1]]));
    await teleport(b, centre({ x: at.x + 5, y: F, z: at.z - 4 }));
    const end = await run(b, 'storeys 11x11', `!build file storeys ${at.x} ${at.y} ${at.z}`, blocks, 3_600_000);
    expect(end).toMatch(/^build /);
    // Track DR2: nothing skipped, the way's ladders all back in the inventory (none left lying on the upper floor)
    const ladders = b.built.mobility?.world.inventory.count('ladder');
    const rung = b.logs.filter((l) => l.includes('dug from the rung under it')).length;
    say(`storeys 11x11: ladders carried at the end ${ladders ?? '?'} of 16, top ladders dug from their rung ${rung}`);
    expect(end).toMatch(/ 0 skipped/);
    expect(ladders).toBe(16);
  }, 3_700_000);

  for (const [c, name] of [['ring', 'stone_bricks'], ['glassring', 'glass'], ['sandring', 'sand']] as const) {
    it.skipIf(!want(c))(`${c}: 6 x 6 x 18 of ${name} with no way in, from the inventory`, async () => {
      const b = bot!;
      await clearArea(b.truth, area, 24, 24);
      const text = ringText(6, 18, name);
      writeFileSync(join(builds, 'ring.json'), text);
      const blocks = placeStructure(readLayers(text, 'ring'), at);
      await give(b, new Map([[name, blocks.length], [SCAFFOLD, 128], ['iron_pickaxe', 1], ['water_bucket', 1]]));
      await teleport(b, centre({ x: at.x - 3, y: F, z: at.z - 3 }));
      const end = await run(b, c === 'ring' ? 'ring 6x6x18' : `${name} ring 6x6x18`, `!build file ring ${at.x} ${at.y} ${at.z}`, blocks, 3_600_000);
      expect(end).toMatch(/^build /);
    }, 3_700_000);
  }

  // Track B41: a pit the bot stands in, in a mound of stone (the flat world is 3 deep), the wall on the mound's top;
  // Track RF16 (F7) `pitnear`: a pit 6 x 3 with the wall along its edge, the whole pit within the wall's footprint grown
  // by 3 (shut in there, as on a Realm)
  for (const [c, deep, sides, z0, z1, off] of [['pit', 10, undefined, -2, 3, 11], ['sandpit', 8, 'sand', -2, 3, 11], ['pitnear', 10, undefined, 0, 2, 3]] as const) {
    it.skipIf(!want(c))(`${c}: the bot on the floor of a pit 6 x ${z1 - z0 + 1} ${deep} deep${sides ? ` with sides of ${sides}` : ''}, a wall on the ground ${off - z1 - 1} off its edge`, async () => {
      const b = bot!;
      await clearArea(b.truth, area, 24, 24);
      const top = F + deep + 1; // (the mound's feet cell)
      const fill = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, block: string): Promise<unknown> => truthLoaded(b.truth, 'fill', [at.x + x0, y0, at.z + z0, at.x + x1, y1, at.z + z1, block]);
      await fill(-14, F, -14, 14, top - 1, 14, 'stone');
      if (sides) await fill(-6, top - deep, -6, 7, top - 1, 7, sides);
      await fill(-2, top - deep, z0, 3, top - 1, z1, 'air');
      const text = JSON.stringify({ name: 'pitwall', layers: [['ssss']], legend: { s: 'stone_bricks' } });
      writeFileSync(join(builds, 'pitwall.json'), text);
      const corner = { x: at.x, y: top, z: at.z + off };
      const blocks = placeStructure(readLayers(text, 'pitwall'), corner);
      await give(b, new Map([['stone_bricks', 4], [SCAFFOLD, 64], ['iron_pickaxe', 1], ['water_bucket', 1]]));
      await teleport(b, centre({ x: at.x, y: top - deep, z: at.z + Math.max(z0, 0) }));
      await sleep(1500);
      const logFrom = b.logs.length;
      const end = await run(b, `${c} ${deep} deep${sides ? ` in ${sides}` : ''}`, `!build file pitwall ${corner.x} ${corner.y} ${corner.z}`, blocks, 300_000);
      const pitLines = b.logs.slice(logFrom).filter((l) => /build: .*(in a pit at|climbing out of the pit|stuck|shut in)/.test(l)).slice(0, 4).map((l) => l.replace(/^.*build: /, ''));
      say(`${c}: ${pitLines.join(' | ') || 'no pit line'}`);
      // (a dig out from the floor cut a niche into the pit's wall before the column: Track RF16)
      say(`${c}: shut-in digs ${b.logs.slice(logFrom).filter((l) => /shut in .*digging/.test(l)).length}`);
      expect(end).toMatch(/^build /);
    }, 400_000);
  }

  it.skipIf(!want('house'))('house: the large_house preset from the inventory', async () => {
    const b = bot!;
    await clearArea(b.truth, area, 24, 20);
    const p = shippedPresets().get('large_house')!;
    const t = presetStructure(p);
    // (its floor in the ground's top layer, as build-design's presets case builds it)
    const corner = { x: at.x, y: F - 1, z: at.z };
    const blocks = placeStructure(readLayers(JSON.stringify({ name: p.name, layers: t.layers, legend: t.legend }), p.name), corner, 0);
    const items = itemsOf(blocks);
    items.set(SCAFFOLD, 64);
    items.set('iron_pickaxe', 1);
    items.set('water_bucket', 1);
    await give(b, items);
    await teleport(b, centre({ x: at.x + 5, y: F, z: at.z - 4 }));
    const end = await run(b, 'large_house', `!build preset large_house ${corner.x} ${corner.y} ${corner.z}`, blocks, 3_600_000);
    expect(end).toMatch(/^build /);
  }, 3_700_000);
});
