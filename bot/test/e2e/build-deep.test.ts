// e2e (tag @bds), docs/build.md "Deep pits and slab floors": a pit deeper than the column out of it used to
// climb (16), dug by the builder or stood in, and a house whose floors are slabs (both halves) under a roof of double
// slabs, in survival and instantly. Measured the same way on the code before a change and after it (the file imports
// nothing the change adds). On a flat, peaceful server with the truth pack (bds-build by default). Each case clears its
// ground, gives the bot its kit, builds, then reads every cell back (truth:blocksdiff, a slab's half and a stair's
// facing with it) and counts the scaffold blocks left in the world.
//   deeppit     the bot on the floor of a pit 6 x 6, 40 deep, in a mound of stone, a wall of 4 stone bricks on the mound
//               7 off the pit to build (64 dirt carried)
//   deepclear   `!build clear` of a shaft 3 x 3, 40 deep, into the mound from its top (a diamond pickaxe, no scaffold
//               carried), the shaft read back (every cell air), then the same wall on the mound: the bot gets out of the
//               shaft it dug
//   deepdrops   (Track RF32) the deepclear shaft with drops at its edge: while the clear digs, five times a drop is made
//               in the cell under a step of the stair the clear keeps (a stone put under it when that is air, a
//               cobblestone in it broken with `setblock ... destroy`), at the bot's level: the Realm's case, where a
//               pickup walk to such a drop planned `no way without digging` and dug the step, and the climb ended at the
//               gap. The steps are watched the whole run: none may go before its turn (the climb, bottom up), the
//               shaft is read back (every cell air but the case's own stones) and the bot must end out of it
//   shaft1      (Track B43) the bot on the floor of a shaft 1 x 1, BUILD_DEEP_SHAFT (30) deep, in the mound, the same wall
//               on the mound to build (64 dirt carried): before, no way out of a shaft 1 wide (no column of two cells fits)
//   shaftladder (Track B43) the same with no throwaway block and 40 ladders carried: out on ladders up its wall (Track
//               RF35: at most 2 move corrections; 16 on b3316671, the body fell in the model while each ladder click waited)
//   stairdrops  (Track B43) `!build clear` of a shaft 3 x 3, BUILD_DEEP_SHAFT deep: the blocks carried after it against
//               the cells dug, the items left lying in the shaft, the end line's count of what fell to its floor
//   shaftcave   (Track RF34) shaft1 with a cave 6 off the shaft at its floor's level (5 x 5, 3 high, shut in, its far end
//               a block higher): the way out rises (the pillar), no tunnel is dug towards the cave (the cells between
//               the shaft and the cave read back stone)
//   pitpick     (Track RF34) a pit 3 x 3, 7 deep, in a mound 8 high, a drop on its floor and one on the mound beside the
//               bot, then a pickup of radius 8 (the guard's after a fight): the drop in the pit is left where it lies
//               (no walk climbs out of it), the bot stays on the mound
//   slab        a house 9 x 9 x 9: a floor of bottom slabs, an upper floor of top slabs with a stair of 4 up to it, a
//               roof of double slabs, walls of stone bricks; from the inventory
//   slabinstant the same house with `!build file ... instant` and `!build yes` (the bot op'd)
// Each case writes one line: the end line, the seconds, the cells placed and skipped, the scaffold blocks placed, dug
// and left, the falls of more than 3 blocks and the health lost, deaths, the cells that differ (states too).
//   BUILD_DEEP=1          run it (with BDS_E2E=1)
//   BUILD_DEEP_ONLY       a regular expression of the cases (deeppit|deepclear|deepdrops|shaft1|shaftladder|shaftcave|
//                         stairdrops|pitpick|slab|slabinstant; all by default)
//   BUILD_DEEP_LABEL      a word for the lines (before / after)
//   BUILD_DEEP_OUT        a file the lines are appended to
//   BUILD_DEEP_DEPTH      the pits' depth (40)
//   BUILD_DEEP_SHAFT      the depth of the shaft cases (30)
//   BUILD_DEEP_TRACE      1: the body's ticks before the first move corrections of shaft1 and shaftladder
// Env: BUILD_BDS_HOST / BUILD_BDS_PORT / BUILD_BDS_CONTAINER (build-truth.ts), BUILD_VERBOSE=1, BUILD_LOG_FILE.
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/connection/types.ts';
import { placeStructure } from '../../src/skills/build/formats/index.ts';
import { readLayers } from '../../src/skills/build/formats/layers.ts';
import { resolveBlocks } from '../../src/skills/build/states.ts';
import type { BuildBlock } from '../../src/skills/build/types.ts';
import { buildCmd, clearArea, E2E, FEET_Y, prepareServer, privateArea, sleep, startBuildBot, teleport, truthLoaded, until, watchFalls, type BuildBot } from './build-truth.ts';

const F = FEET_Y;
const RUN = E2E && process.env.BUILD_DEEP === '1';
const ONLY = new RegExp(process.env.BUILD_DEEP_ONLY ?? '.');
const want = (c: string): boolean => ONLY.test(c);
const LABEL = process.env.BUILD_DEEP_LABEL ?? 'run';
const OUT = process.env.BUILD_DEEP_OUT;
const DEPTH = Number(process.env.BUILD_DEEP_DEPTH ?? 40);
const SHAFT = Number(process.env.BUILD_DEEP_SHAFT ?? 30);
const TRACE = process.env.BUILD_DEEP_TRACE === '1'; // Track RF35: the climb's ticks before its move corrections
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
const SCAFFOLD = 'dirt';
/** The mound's half width: the pit and the wall on its top, the fill a slab of layers at a time (the game's 32 768). */
const MOUND = 10;

interface Stats {
  placed: number;
  dug?: number;
  skipped: unknown[];
  scaffoldsPlaced: number;
  scaffoldsRemoved: number;
  walks: number;
  pitColumns?: number;
  pitOuts?: number;
  shaftPillars?: number;
  shaftLadders?: number;
  shaftLeft?: number;
  stairDug?: number;
  stairLost?: number;
  dropsLeft?: number;
}

/**
 * The slab house: 9 x 9, 9 high. Layer 0 a floor of bottom oak slabs inside walls of stone bricks (a doorway 1 x 2 in
 * the north wall), layer 4 an upper floor of top oak slabs (a hole over the stair), 4 oak stairs up the west side
 * (rising south), layer 8 a roof of stone brick double slabs.
 */
export function slabHouseText(): string {
  const layers: string[][] = [];
  for (let y = 0; y <= 8; y++) {
    const rows: string[] = [];
    for (let z = 0; z < 9; z++) {
      let row = '';
      for (let x = 0; x < 9; x++) {
        const edge = x === 0 || x === 8 || z === 0 || z === 8;
        let c = '.';
        if (y === 8) c = 'd';
        else if (edge) c = z === 0 && x === 4 && y <= 1 ? '.' : 's';
        else if (x === 1 && z === 3 + y && y <= 3) c = 'r';
        else if (y === 0) c = 'b';
        else if (y === 4) c = x === 1 && z >= 3 && z <= 6 ? '.' : 't';
        row += c;
      }
      rows.push(row);
    }
    layers.push(rows);
  }
  return JSON.stringify({
    name: 'slabhouse',
    layers,
    legend: {
      s: 'stone_bricks',
      d: 'stone_brick_double_slab',
      b: { name: 'oak_slab', states: { 'minecraft:vertical_half': 'bottom' } },
      t: { name: 'oak_slab', states: { 'minecraft:vertical_half': 'top' } },
      r: { name: 'oak_stairs', states: { weirdo_direction: 2, upside_down_bit: false } },
    },
  });
}

/** The items a structure's blocks take (a double slab two of its slab). */
function itemsOf(blocks: BuildBlock[]): Map<string, number> {
  const items = new Map<string, number>();
  for (const r of resolveBlocks(blocks).cells) items.set(r.placement.item, (items.get(r.placement.item) ?? 0) + 1 + r.placement.merges);
  return items;
}

/** A block as blocksdiff names it: its id and, for a slab or a stair, the states the build cares about. */
function entryOf(b: BuildBlock): string {
  const n = b.name.replace(/^minecraft:/, '');
  const st = Object.entries(b.states ?? {}).filter(([k]) => k === 'minecraft:vertical_half' || k === 'weirdo_direction' || k === 'upside_down_bit');
  return st.length ? `${n}[${st.map(([k, v]) => `${k}=${v === true ? 1 : v === false ? 0 : String(v)}`).join(';')}]` : n;
}

describe.skipIf(!RUN)('@bds build: deep pits and slab floors (Track B42)', () => {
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
  const H = DEPTH + 8;

  beforeAll(async () => {
    await prepareServer();
    bot = await startBuildBot('Deep', builds, { home }, { settings: { buildResume: false, autoUnload: false } });
    await teleport(bot, centre(home));
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await buildCmd('deop', bot.name).catch(() => undefined);
      await clearArea(bot.truth, area, 24, H).catch(() => undefined);
      await bot.stop().catch(() => undefined);
    }
    rmSync(builds, { recursive: true, force: true });
    console.log(`[build-deep e2e ${LABEL}] area cell ${area.cell} (${area.x}, ${area.z})\n  ${lines.join('\n  ')}`);
  }, 300_000);

  const fill = (b: BuildBot, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, block: string): Promise<unknown> => truthLoaded(b.truth, 'fill', [at.x + x0, y0, at.z + z0, at.x + x1, y1, at.z + z1, block]);

  /** A mound of stone (MOUND each way round `at`) from the ground up to `top - 1`: its feet cell `top`. */
  const mound = async (b: BuildBot, top: number): Promise<void> => {
    await clearArea(b.truth, area, 24, H);
    for (let y = F; y < top; y += 8) await fill(b, -MOUND, y, -MOUND, MOUND, Math.min(top - 1, y + 7), MOUND, 'stone');
  };

  /** The scaffold kind's blocks standing in the box round `min..max` (grown by 4). */
  const scaffoldLeft = async (b: BuildBot, min: Vec3, max: Vec3): Promise<number> => {
    let n = 0;
    for (let y = min.y; y <= max.y; y++) {
      const d = await b.truth.blocksDiff({ x: min.x - 4, y, z: min.z - 4 }, { x: max.x + 4, y, z: max.z + 4 }, () => '*');
      n += d.actual[`minecraft:${SCAFFOLD}`] ?? 0;
    }
    return n;
  };

  /** Cells of the box holding another block than `want` gives (with the states blocksdiff compares). */
  const differ = async (b: BuildBot, min: Vec3, max: Vec3, want: (c: Vec3) => string): Promise<{ n: number; first: string[] }> => {
    let n = 0;
    const first: string[] = [];
    for (let y = min.y; y <= max.y; y++) {
      const d = await b.truth.blocksDiff({ x: min.x, y, z: min.z }, { x: max.x, y, z: max.z }, want);
      n += d.diffs;
      for (const s of d.first) if (first.length < 6) first.push(`${s.x} ${s.y} ${s.z} ${s.expected}->${s.actual}`);
    }
    return { n, first };
  };

  /** The structure's cells against the world (`*` round them), states too. */
  const differBlocks = (_b: BuildBot, blocks: BuildBlock[]): Promise<{ n: number; first: string[] }> => {
    const w = new Map(blocks.map((x) => [`${x.pos.x},${x.pos.y},${x.pos.z}`, entryOf(x)] as const));
    const xs = blocks.map((x) => x.pos.x);
    const ys = blocks.map((x) => x.pos.y);
    const zs = blocks.map((x) => x.pos.z);
    return differ(bot!, { x: Math.min(...xs), y: Math.min(...ys), z: Math.min(...zs) }, { x: Math.max(...xs), y: Math.max(...ys), z: Math.max(...zs) }, (c) => w.get(`${c.x},${c.y},${c.z}`) ?? '*');
  };

  const give = async (b: BuildBot, items: Map<string, number>): Promise<void> => {
    await b.truth.ok('clear', [b.name]);
    for (const [k, v] of items) for (let n = v; n > 0; n -= 64) await b.truth.ok('give', [b.name, k, Math.min(64, n)]);
    await sleep(800);
  };

  const idle = (b: BuildBot, what: string): Promise<true> => until(() => (b.processes.userProcesses().length === 0 ? true : undefined), 600_000, what, 500);

  /** Run `cmd` to its end line; the line of the case. */
  const run = async (b: BuildBot, what: string, cmd: string, timeoutMs: number, end = (x: string): boolean => /^build [^:]+: (done|stopped|.* at \d+ \/)/.test(x) || x.startsWith('build: ')): Promise<{ end: string; secs: number; stats: Stats | undefined; falls: ReturnType<ReturnType<typeof watchFalls>['stop']> }> => {
    const falls = watchFalls(b);
    const from = b.said.length;
    const t0 = performance.now();
    await b.command(cmd);
    let line: string;
    try {
      line = await b.reply(end, from, timeoutMs);
    } catch (e) {
      line = `no end line (${String(e)})`;
      await b.command('!build stop');
      await sleep(30_000);
    }
    const secs = (performance.now() - t0) / 1000;
    const f = falls.stop();
    await sleep(1500);
    const stats = (b.build as unknown as { proc?: { runner: { stats: Stats } } }).proc?.runner.stats;
    say(`${what}: ${line.slice(0, 300)} | ${secs.toFixed(0)} s | placed ${stats?.placed ?? '?'} dug ${stats?.dug ?? '?'} skipped ${stats?.skipped.length ?? '?'} | scaffold ${stats?.scaffoldsPlaced ?? '?'} placed ${stats?.scaffoldsRemoved ?? '?'} dug | pit columns ${stats?.pitColumns ?? 0}, pit stairs ${stats?.pitOuts ?? 0}, shaft pillars ${stats?.shaftPillars ?? 0}, shaft ladders ${stats?.shaftLadders ?? 0}, left in shafts ${stats?.shaftLeft ?? 0} | walks ${stats?.walks ?? '?'} | falls ${f.falls} (deepest ${f.deepest.toFixed(1)}), hp lost ${f.hpLost}, deaths ${f.deaths}`);
    return { end: line, secs, stats, falls: f };
  };

  /** The wall of 4 stone bricks on the mound's top `top`, 7 off the pit's south edge (z 3 + 8). */
  const wallOnTop = async (b: BuildBot, what: string, top: number): Promise<string> => {
    const text = JSON.stringify({ name: 'pitwall', layers: [['ssss']], legend: { s: 'stone_bricks' } });
    writeFileSync(join(builds, 'pitwall.json'), text);
    const corner = { x: at.x, y: top, z: at.z + 8 };
    const blocks = placeStructure(readLayers(text, 'pitwall'), corner);
    const logFrom = b.logs.length;
    const r = await run(b, what, `!build file pitwall ${corner.x} ${corner.y} ${corner.z}`, 900_000);
    const pitLines = b.logs.slice(logFrom).filter((l) => /build: .*(in a pit at|climbing out of the pit|stuck|shut in|in a shaft|out of the shaft|climbing out of the shaft)/.test(l)).slice(0, 4).map((l) => l.replace(/^.*build: /, ''));
    const d = await differBlocks(b, blocks);
    const left = await scaffoldLeft(b, { x: at.x - 3, y: F, z: at.z - 3 }, { x: at.x + 6, y: top + 2, z: at.z + 12 });
    say(`${what}: ${pitLines.join(' | ') || 'no pit line'} | ${d.n} cells differ${d.first.length ? ` (${d.first.join(', ')})` : ''} | ${left} scaffold left | feet at the end ${JSON.stringify(b.built.mobility?.loop.state.pos)}`);
    return r.end;
  };

  it.skipIf(!want('deeppit'))(`deeppit: the bot on the floor of a pit 6 x 6, ${DEPTH} deep, a wall on the mound 7 off it`, async () => {
    const b = bot!;
    const top = F + DEPTH + 1;
    await mound(b, top);
    await fill(b, -2, top - DEPTH, -2, 3, top - 1, 3, 'air');
    await give(b, new Map([['stone_bricks', 4], [SCAFFOLD, 64], ['iron_pickaxe', 1], ['water_bucket', 1]]));
    await teleport(b, centre({ x: at.x, y: top - DEPTH, z: at.z }));
    await sleep(1500);
    const end = await wallOnTop(b, `deeppit ${DEPTH} deep`, top);
    expect(end).toMatch(/^build /);
    expect(end).toMatch(/4 \/ 4 placed/);
  }, 1_000_000);

  it.skipIf(!want('deepclear'))(`deepclear: a shaft 3 x 3, ${DEPTH} deep, dug from the mound's top, then a wall on the mound`, async () => {
    const b = bot!;
    const top = F + DEPTH + 1;
    await mound(b, top);
    await give(b, new Map([['stone_bricks', 4], ['diamond_pickaxe', 1], ['water_bucket', 1]]));
    await teleport(b, centre({ x: at.x - 2, y: top, z: at.z }));
    await sleep(1500);
    const min = { x: at.x, y: top - DEPTH, z: at.z };
    const max = { x: at.x + 2, y: top - 1, z: at.z + 2 };
    const r = await run(b, `deepclear 3x3x${DEPTH}`, `!build clear ${min.x} ${min.y} ${min.z} ${max.x} ${max.y} ${max.z}`, 3_600_000);
    await idle(b, 'the clear over').catch(() => undefined);
    const d = await differ(b, min, max, () => 'air');
    const feet = b.built.mobility?.loop.state.pos;
    say(`deepclear: the shaft read back: ${d.n} cells not air${d.first.length ? ` (${d.first.join(', ')})` : ''} | feet at the end of the clear ${JSON.stringify(feet)} (${feet && feet.y >= top - 0.01 ? 'out of the shaft' : 'in the shaft'})`);
    expect(r.end).toMatch(/^build clear /);
    expect(d.n).toBe(0);
    const end = await wallOnTop(b, `deepclear then the wall`, top);
    expect(end).toMatch(/4 \/ 4 placed/);
  }, 4_000_000);

  it.skipIf(!want('deepdrops'))(`deepdrops: the shaft 3 x 3, ${DEPTH} deep, with drops in pockets under its kept stair's steps`, async () => {
    const b = bot!;
    const top = F + DEPTH + 1;
    await mound(b, top);
    await give(b, new Map([['stone_bricks', 4], ['diamond_pickaxe', 1], ['water_bucket', 1]]));
    await teleport(b, centre({ x: at.x - 2, y: top, z: at.z }));
    await sleep(1500);
    const min = { x: at.x, y: top - DEPTH, z: at.z };
    const max = { x: at.x + 2, y: top - 1, z: at.z + 2 };
    const runner = (): { plan: { steps: { op: string; stair?: boolean; pos: Vec3 }[] }; stats: { stairDug?: number } } | undefined => (b.build as unknown as { proc?: { runner: { plan: { steps: { op: string; stair?: boolean; pos: Vec3 }[] }; stats: { stairDug?: number } } } }).proc?.runner;
    const air = async (c: Vec3): Promise<boolean> => (await b.truth.blocksDiff(c, c, () => 'air')).diffs === 0;
    // the watcher: pockets under steps 3 over the feet at five depths, and every step read: a step gone that the
    // runner's own stair digs do not account for was taken by another walk
    let stop = false;
    const made: string[] = [];
    const supports: Vec3[] = [];
    const lost = new Set<string>();
    const watch = (async (): Promise<void> => {
      const depths = [8, 12, 16, 20, 24].filter((d) => d < DEPTH - 4);
      while (!stop) {
        await sleep(400);
        const r = runner();
        const feet = b.built.mobility?.loop.state.pos;
        if (!r || !feet) continue;
        const steps = r.plan.steps.filter((x) => x.op === 'dig' && x.stair).map((x) => x.pos);
        const dug0 = r.stats.stairDug ?? 0;
        const gone: string[] = [];
        for (const c of steps) if (await air(c)) gone.push(`${c.x} ${c.y} ${c.z}`);
        // the climb digs from the bottom up: the lowest it has counted after the reads (and the next two, a dig is
        // counted a few ticks after the block goes) are its own
        const dugByStair = r.stats.stairDug ?? 0;
        const lowest = [...steps].sort((a, b2) => a.y - b2.y).slice(0, dugByStair + 2).map((c) => `${c.x} ${c.y} ${c.z}`);
        for (const g of gone) {
          if (lowest.includes(g) || lost.has(g)) continue;
          lost.add(g);
          if (OUT) appendFileSync(OUT, `${new Date().toISOString()} [${LABEL}] deepdrops: step ${g} gone (feet ${feet.y.toFixed(1)}, stair dug ${dugByStair}); the bot's lines naming it: ${b.logs.filter((l) => l.includes(g) || l.includes(g.replace(/ /g, ', '))).slice(-4).map((l) => l.slice(0, 220)).join(' || ') || 'none'}\n`);
        }
        if (dug0 > 0) continue; // the climb has begun: no more pockets
        const depth = top - Math.floor(feet.y);
        const next = depths[made.length];
        if (next === undefined || depth < next) continue;
        // the drop at the bot's level, in the cell under the step one level up (the Realm's: the item on the dig's
        // floor, the step over it at the head's height): stood at only with that step dug
        const pocket = Math.floor(feet.y + 0.01);
        const step = steps.find((c) => c.y === pocket + 1);
        if (!step || (step.x === Math.floor(feet.x) && step.z === Math.floor(feet.z))) continue;
        const cell = { x: step.x, y: pocket, z: step.z };
        const under = { x: step.x, y: pocket - 1, z: step.z };
        if (!(await air(cell))) continue;
        if (await air(under)) {
          await truthLoaded(b.truth, 'setblock', [under.x, under.y, under.z, 'stone']);
          supports.push(under);
        }
        await truthLoaded(b.truth, 'setblock', [cell.x, cell.y, cell.z, 'cobblestone']);
        await buildCmd('setblock', String(cell.x), String(cell.y), String(cell.z), 'air', '[]', 'destroy');
        made.push(`${cell.x} ${cell.y} ${cell.z} (feet ${feet.y.toFixed(1)})`);
      }
    })();
    const logFrom = b.logs.length;
    let r: Awaited<ReturnType<typeof run>>;
    try {
      r = await run(b, `deepdrops 3x3x${DEPTH}`, `!build clear ${min.x} ${min.y} ${min.z} ${max.x} ${max.y} ${max.z}`, 3_600_000);
      await idle(b, 'the clear over').catch(() => undefined);
    } finally {
      stop = true;
      await watch.catch(() => undefined);
    }
    // the supports the case put in the shaft are its own, not the clear's (the clear read them dug already)
    const own = new Set(supports.map((c) => `${c.x},${c.y},${c.z}`));
    const d = await differ(b, min, max, (c) => (own.has(`${c.x},${c.y},${c.z}`) ? '*' : 'air'));
    const feet = b.built.mobility?.loop.state.pos;
    const digWays = b.logs.slice(logFrom).filter((l) => l.includes('no way without digging')).length;
    const runLogs = b.logs.slice(logFrom);
    const digLines = runLogs.filter((l) => /no way without digging|shut in|goto: dug|dig way|drops left lying|was gone: filled/.test(l)).slice(0, 6).map((l) => l.slice(0, 200));
    // what a walk that planned a dig went on to dig (the next lines after it)
    const way = runLogs.findIndex((l) => l.includes('no way without digging'));
    if (way >= 0) digLines.push(`after it: ${runLogs.slice(way + 1, way + 12).map((l) => l.slice(0, 160)).join(' / ')}`);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} [${LABEL}] deepdrops dig lines: ${digLines.join(' || ') || 'none'}\n`);
    const left = b.logs.slice(logFrom).filter((l) => l.includes('drops left lying')).map((l) => l.replace(/^.*build: /, '')).slice(0, 3);
    say(`deepdrops: pockets ${made.join(', ') || 'none'} | steps gone before the climb ${lost.size}${lost.size ? ` (${[...lost].slice(0, 4).join(', ')})` : ''} | walks that planned a dig ${digWays} | ${left.join(' | ') || 'no drops left line'} | the shaft: ${d.n} cells not air${d.first.length ? ` (${d.first.join(', ')})` : ''} | feet ${JSON.stringify(feet)} (${feet && feet.y >= top - 0.01 ? 'out of the shaft' : 'in the shaft'})`);
    expect(made.length).toBeGreaterThan(0);
    expect(r.end).toMatch(/^build clear /);
    expect(lost.size).toBe(0);
    expect(d.n).toBe(0);
    expect(feet && feet.y >= top - 0.01).toBe(true);
  }, 4_000_000);

  /** The items lying in the box round `min..max` (grown by 1), by name: the bot's own view of the world's item entities. */
  const lying = (b: BuildBot, min: Vec3, max: Vec3): Map<string, number> => {
    const out = new Map<string, number>();
    for (const e of b.built.mobility!.world.entities.values()) {
      if (e.type !== 'minecraft:item') continue;
      const p = e.pos;
      if (p.x < min.x - 1 || p.x > max.x + 2 || p.y < min.y - 1 || p.y > max.y + 2 || p.z < min.z - 1 || p.z > max.z + 2) continue;
      const name = e.item?.name ?? '?';
      out.set(name, (out.get(name) ?? 0) + (e.item?.count ?? 1));
    }
    return out;
  };

  for (const [name, kit] of [
    ['shaft1', [[SCAFFOLD, 64]]],
    ['shaftladder', [['ladder', 40]]],
  ] as const) {
    it.skipIf(!want(name))(`${name}: the bot on the floor of a shaft 1 x 1, ${SHAFT} deep, a wall on the mound 7 off it`, async () => {
      const b = bot!;
      const top = F + SHAFT + 1;
      await mound(b, top);
      await fill(b, 0, top - SHAFT, 0, 0, top - 1, 0, 'air');
      await give(b, new Map<string, number>([['stone_bricks', 4], ['iron_pickaxe', 1], ['water_bucket', 1], ...kit]));
      await teleport(b, centre({ x: at.x, y: top - SHAFT, z: at.z }));
      await sleep(1500);
      // Track RF35: the move corrections of the climb (RF34: 10-18 on 30 rungs), and with BUILD_DEEP_TRACE=1 the body's
      // ticks before the first ones
      const loop = b.built.mobility!.loop;
      const c0 = loop.state.corrections;
      const ticks: { tick: bigint; line: string }[] = [];
      const offTrace = TRACE ? loop.onBeforeStep((tick, s) => {
        const cmd = loop.command;
        const w = b.built.mobility!.world;
        const fb = w.blockAt({ x: Math.floor(s.pos.x), y: Math.floor(s.pos.y), z: Math.floor(s.pos.z) });
        const live = (w as unknown as { liveBlockAt?: (p: Vec3) => { name: string } | undefined }).liveBlockAt?.({ x: Math.floor(s.pos.x), y: Math.floor(s.pos.y), z: Math.floor(s.pos.z) });
        ticks.push({ tick, line: `tick ${tick} p ${s.pos.x.toFixed(4)} ${s.pos.y.toFixed(4)} ${s.pos.z.toFixed(4)} v ${s.vel.x.toFixed(4)} ${s.vel.y.toFixed(4)} ${s.vel.z.toFixed(4)} g ${s.onGround} ch ${s.collidedHorizontally} feet ${fb?.name ?? '?'}/${live?.name ?? '-'} | ${JSON.stringify(cmd)}` });
      }) : () => undefined;
      const logFrom = b.logs.length;
      const end = await wallOnTop(b, `${name} ${SHAFT} deep`, top);
      offTrace();
      const corrections = loop.state.corrections - c0;
      say(`${name}: ${corrections} move corrections in the run`);
      // (Track RF35: a ladder placed while the body hangs on the ladders below no longer drops it in the model: 16 on
      // b3316671, 0 after)
      if (name === 'shaftladder') expect(corrections).toBeLessThanOrEqual(2);
      if (TRACE) {
        const at0 = b.logs.slice(logFrom).flatMap((l) => { const m = /correction #\d+ for tick (\d+).*$/.exec(l); return m ? [{ tick: BigInt(m[1]!), line: m[0] }] : []; });
        for (const c of at0.slice(0, 4)) say(`${name} trace: ${c.line}\n    ${ticks.filter((t) => t.tick >= c.tick - 20n && t.tick <= c.tick + 2n).map((t) => t.line).join('\n    ')}`);
      }
      const inShaft = await differ(b, { x: at.x, y: top - SHAFT, z: at.z }, { x: at.x, y: top - 1, z: at.z }, () => 'air');
      say(`${name}: the shaft read back: ${inShaft.n} of its ${SHAFT} cells not air (what the climb left)`);
      expect(end).toMatch(/4 \/ 4 placed/);
      expect(b.built.mobility!.loop.state.pos.y).toBeGreaterThanOrEqual(top - 0.01);
    }, 1_000_000);
  }

  it.skipIf(!want('shaftcave'))(`shaftcave: the bot on the floor of a shaft 1 x 1, ${SHAFT} deep, a cave 6 off at its floor, a wall on the mound`, async () => {
    const b = bot!;
    const top = F + SHAFT + 1;
    const floor = top - SHAFT;
    await mound(b, top);
    await fill(b, 0, floor, 0, 0, top - 1, 0, 'air');
    await fill(b, -2, floor, -10, 2, floor + 2, -6, 'air');
    await fill(b, -2, floor, -10, 2, floor, -9, 'dirt');
    await give(b, new Map<string, number>([['stone_bricks', 4], ['iron_pickaxe', 1], ['water_bucket', 1], [SCAFFOLD, 64]]));
    await teleport(b, centre({ x: at.x, y: floor, z: at.z }));
    await sleep(1500);
    const logFrom = b.logs.length;
    const end = await wallOnTop(b, `shaftcave ${SHAFT} deep`, top);
    // the rock between the shaft and the cave, at the floor's level and the head's
    const between = await differ(b, { x: at.x - 1, y: floor, z: at.z - 5 }, { x: at.x + 1, y: floor + 1, z: at.z - 1 }, () => 'stone');
    const outs = b.logs.slice(logFrom).filter((l) => /pit stair|steps up|dug out|shut in|in a shaft 1 wide/.test(l)).slice(0, 4).map((l) => l.replace(/^.*build: /, '').slice(0, 160));
    say(`shaftcave: between the shaft and the cave ${between.n} of 30 cells dug${between.first.length ? ` (${between.first.join(', ')})` : ''} | ${outs.join(' | ') || 'no way-out line'}`);
    expect(end).toMatch(/4 \/ 4 placed/);
    expect(between.n).toBe(0);
    expect(b.built.mobility!.loop.state.pos.y).toBeGreaterThanOrEqual(top - 0.01);
  }, 1_000_000);

  it.skipIf(!want('pitpick'))('pitpick: a pickup of radius 8 beside a pit 3 x 3, 7 deep, a drop on its floor', async () => {
    const b = bot!;
    const top = F + 8;
    await mound(b, top);
    await fill(b, 0, top - 7, 0, 2, top - 1, 2, 'air');
    await give(b, new Map([['iron_pickaxe', 1]]));
    await teleport(b, centre({ x: at.x - 1, y: top, z: at.z + 1 }));
    await sleep(1500);
    // a cobblestone dropped on the pit's floor and one on the mound 3 off the bot (setblock ... destroy)
    const drop = async (c: Vec3): Promise<void> => {
      await truthLoaded(b.truth, 'setblock', [c.x, c.y, c.z, 'cobblestone']);
      await buildCmd('setblock', String(c.x), String(c.y), String(c.z), 'air', '[]', 'destroy');
    };
    await drop({ x: at.x + 1, y: top - 7, z: at.z + 1 });
    await drop({ x: at.x - 4, y: top, z: at.z + 1 });
    await sleep(2500);
    const seen = lying(b, { x: at.x - 6, y: top - 8, z: at.z - 2 }, { x: at.x + 3, y: top + 1, z: at.z + 3 });
    const logFrom = b.logs.length;
    const m = b.built.mobility!;
    const falls = watchFalls(b);
    const r = await m.skills.collect(8, 600, { filter: (i) => i.name.replace(/^minecraft:/, '') === 'cobblestone' });
    await sleep(1000);
    const f = falls.stop();
    const feet = m.loop.state.pos;
    const said = b.logs.slice(logFrom).filter((l) => /collect: .*not walked to/.test(l)).map((l) => l.replace(/^.*collect: /, '').slice(0, 160));
    say(`pitpick: ${[...seen].map(([k, n]) => `${n} ${k}`).join(', ') || 'nothing'} lying before | picked up ${r.pickedUp} | feet ${feet.x.toFixed(1)} ${feet.y.toFixed(1)} ${feet.z.toFixed(1)} (${feet.y >= top - 0.01 ? 'on the mound' : 'in the pit'}) | falls ${f.falls} (deepest ${f.deepest.toFixed(1)}) | ${said.join(' | ') || 'no left line'}`);
    expect(feet.y).toBeGreaterThanOrEqual(top - 0.01);
    expect(said.length).toBeGreaterThan(0);
  }, 300_000);

  it.skipIf(!want('stairdrops'))(`stairdrops: a shaft 3 x 3, ${SHAFT} deep, dug from the mound's top: what comes back, what lies in it`, async () => {
    const b = bot!;
    const top = F + SHAFT + 1;
    await mound(b, top);
    await give(b, new Map([['stone_bricks', 4], ['diamond_pickaxe', 1], ['water_bucket', 1]]));
    await teleport(b, centre({ x: at.x - 2, y: top, z: at.z }));
    await sleep(1500);
    const min = { x: at.x, y: top - SHAFT, z: at.z };
    const max = { x: at.x + 2, y: top - 1, z: at.z + 2 };
    const inv = b.built.mobility!.world.inventory;
    const r = await run(b, `stairdrops 3x3x${SHAFT}`, `!build clear ${min.x} ${min.y} ${min.z} ${max.x} ${max.y} ${max.z}`, 3_600_000);
    await idle(b, 'the clear over').catch(() => undefined);
    await sleep(3000);
    const d = await differ(b, min, max, () => 'air');
    const carried = inv.count('cobblestone');
    const lie = lying(b, { x: min.x, y: min.y - 1, z: min.z }, max);
    const lieN = [...lie.values()].reduce((a, n) => a + n, 0);
    const cells = 9 * SHAFT;
    say(`stairdrops: ${cells} cells, ${d.n} not air | ${carried} cobblestone carried after (${cells - carried} short) | ${lieN} items lying in the shaft (${[...lie].map(([k, n]) => `${n} ${k}`).join(', ') || 'none'}) | stair dug ${r.stats?.stairDug ?? '?'}, said lost ${r.stats?.stairLost ?? 0}, drops left ${r.stats?.dropsLeft ?? 0} | end line ${r.end.includes("fell to the pit's floor") ? 'says' : 'does not say'} what fell`);
    expect(r.end).toMatch(/^build clear /);
    expect(d.n).toBe(0);
    // every block not carried back is one the end line names (the stair's, fallen to the floor) or a drop said left
    expect(r.end).toMatch(/\d+ stair blocks? fell to the pit's floor/);
    expect(cells - carried).toBeLessThanOrEqual((r.stats?.stairLost ?? 0) + (r.stats?.dropsLeft ?? 0));
  }, 4_000_000);

  it.skipIf(!want('slab'))('slab: the slab house from the inventory', async () => {
    const b = bot!;
    await clearArea(b.truth, area, 24, 16);
    const text = slabHouseText();
    writeFileSync(join(builds, 'slabhouse.json'), text);
    const blocks = placeStructure(readLayers(text, 'slabhouse'), at);
    const items = itemsOf(blocks);
    items.set(SCAFFOLD, 64);
    items.set('iron_pickaxe', 1);
    items.set('water_bucket', 1);
    await give(b, items);
    await teleport(b, centre({ x: at.x + 4, y: F, z: at.z - 4 }));
    const r = await run(b, 'slab house', `!build file slabhouse ${at.x} ${at.y} ${at.z}`, 3_600_000);
    await idle(b, 'the slab house over').catch(() => undefined);
    const d = await differBlocks(b, blocks);
    const left = await scaffoldLeft(b, { x: at.x, y: F, z: at.z }, { x: at.x + 8, y: F + 8, z: at.z + 8 });
    say(`slab house: ${d.n} cells differ${d.first.length ? ` (${d.first.join(', ')})` : ''} | ${left} scaffold left | the bot's own end check: ${b.logs.filter((l) => l.includes(' build: end check: ')).slice(-1)[0]?.replace(/^.* build: /, '') ?? 'none'}`);
    expect(r.end).toMatch(/^build /);
    expect(r.end).toMatch(/ 0 skipped/);
    expect(d.n).toBe(0);
    expect(left).toBe(0);
  }, 3_700_000);

  it.skipIf(!want('slabinstant'))('slabinstant: the slab house built instantly', async () => {
    const b = bot!;
    await clearArea(b.truth, area, 24, 16);
    const text = slabHouseText();
    writeFileSync(join(builds, 'slabhouse.json'), text);
    const blocks = placeStructure(readLayers(text, 'slabhouse'), at);
    await buildCmd('op', b.name);
    await teleport(b, centre({ x: at.x + 4, y: F, z: at.z - 4 }));
    await sleep(1500);
    const from = b.said.length;
    await b.command(`!build file slabhouse ${at.x} ${at.y} ${at.z} instant`);
    const preview = await b.reply((s) => s.startsWith('build: !build yes runs it') || s.startsWith('build: cannot'), from, 120_000);
    say(`slab instant: preview ${b.said.slice(from).join(' || ').slice(0, 300)}`);
    expect(preview).toMatch(/!build yes runs it/);
    const r = await run(b, 'slab house instant', '!build yes', 600_000, (s) => /^build: (preset|design|file) .*: (done|built|failed|stopped|\d+ of)/.test(s) || s.startsWith('build: cannot'));
    await idle(b, 'the instant job over').catch(() => undefined);
    const d = await differBlocks(b, blocks);
    say(`slab house instant: ${d.n} cells differ${d.first.length ? ` (${d.first.join(', ')})` : ''}`);
    await buildCmd('deop', b.name);
    expect(r.end).toMatch(/done|built/);
    expect(d.n).toBe(0);
  }, 900_000);
});
