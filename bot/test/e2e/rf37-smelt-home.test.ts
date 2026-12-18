// e2e (tag @bds), Track RF37 (Realm check 36), docs/build.md "A split smelt": the split smelt in the home hall of the
// Realm check, rebuilt block for block on bds-home at its own coordinates from test/unit/fixtures/home-hall.json (the
// map cache's blocks: the hall round the home point 343 57 -53 on an enchanting table, the owner's hopper smelter of
// blast furnaces and hoppers, the walls of chests, the ender chest at 341 57 -55, the 1-wide tunnel x 348 y 57
// z -68..-60), on a stone plate with grass at 63 round it.
//   tunnel  64 raw iron, 8 coal, a stone pickaxe, 32 cobblestone (RC36: 2 furnaces): the stand was in the tunnel and its
//           furnaces closed both ends (the bot shut in, its furnace at 341 57 -54 unreachable). Now no cooker in the
//           tunnel, 2 furnaces picked up, the walk home after.
//   home    the same with 16 cobblestone (what the bot normally carries) and 256 in a chest of the hall: before, no split
//           and no reason, one crafted furnace for 64 (615 s on the Realm) left standing; now 4 furnaces from 32
//           cobblestone of the chest, picked up.
//   one     8 raw iron, 16 cobblestone: one furnace crafted from the chest's cobblestone, set down 3 or more off the
//           ender chest and picked up again (before: 1 off it, left standing).
// RF37_BEFORE=1: a run of the base source (the notes say `before`, a smelt's end waited for 180 s at most, then `!stop`):
// each case fails its RF37 check there.
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts), HOME_VERBOSE=1, RF37_LOG=<file> (the
// bot's smelter lines of each case), RF37_ONLY=tunnel,one (those cases only).
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/world/types.ts';
import { E2E, HOME_CONTAINER, homeCmd, prepareServer, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const BEFORE = process.env.RF37_BEFORE === '1';
const skip = (k: string): boolean => process.env.RF37_ONLY !== undefined && !process.env.RF37_ONLY.split(',').includes(k);

interface Slice {
  size: Vec3;
  palette: [name: string, states: string][];
  rows: number[][];
}
const hall = JSON.parse(readFileSync(new URL('../unit/fixtures/home-hall.json', import.meta.url), 'utf8')) as Slice;
const MIN = { x: 310, y: 52, z: -70 };
const MAX = { x: MIN.x + hall.size.x - 1, y: MIN.y + hall.size.y - 1, z: MIN.z + hall.size.z - 1 };
/** the ground round the hall (stone to 62, grass at 63, air over it). */
const PLATE = { x0: MIN.x - 12, x1: MAX.x + 12, z0: MIN.z - 12, z1: MAX.z + 12 };
/** the home point: the bot stands on the enchanting table there. */
const HOME = { x: 343.5, y: 57.75, z: -52.5 };
const ENDER = { x: 341, y: 57, z: -55 };
/** the chest of the hall the cobblestone is put in (a wall of chests, no machine's). */
const STOCK = { x: 332, y: 57, z: -57 };
const inTunnel = (p: Vec3): boolean => p.x === 348 && p.y === 57 && p.z >= -68 && p.z <= -60;
const cheb = (a: Vec3, b: Vec3): number => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.z - b.z));

/** console lines written to the server's stdin in one exec (nav-planter-corner.test.ts). */
function consoleLines(container: string, lines: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn('docker', ['exec', '-i', container, 'sh', '-c', 'proc=$(find /proc -mindepth 2 -maxdepth 2 -name exe -lname "/data/bedrock_server-*" -printf "%h" -quit); [ -n "$proc" ] && cat > "$proc/fd/0"']);
    let err = '';
    p.stderr.on('data', (d: Buffer) => (err += d.toString()));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`console lines failed (${code}): ${err}`))));
    p.stdin.end(lines.join('\n') + '\n');
  });
}

/** `fill` lines for a box of one block, cut along x into fills of at most 32 768 blocks. */
function fills(a: Vec3, b: Vec3, block: string): string[] {
  const per = Math.max(1, Math.floor(32_768 / ((b.y - a.y + 1) * (b.z - a.z + 1))));
  const out: string[] = [];
  for (let x = a.x; x <= b.x; x += per) out.push(`fill ${x} ${a.y} ${a.z} ${Math.min(b.x, x + per - 1)} ${b.y} ${b.z} ${block}`);
  return out;
}

/** the hall's lines: the plate, the box cleared, then a fill per run of a block along x (air runs left out). */
function hallLines(): string[] {
  const out = [
    ...fills({ x: PLATE.x0, y: 40, z: PLATE.z0 }, { x: PLATE.x1, y: 62, z: PLATE.z1 }, 'stone'),
    ...fills({ x: PLATE.x0, y: 63, z: PLATE.z0 }, { x: PLATE.x1, y: 63, z: PLATE.z1 }, 'grass_block'),
    ...fills({ x: PLATE.x0, y: 64, z: PLATE.z0 }, { x: PLATE.x1, y: 76, z: PLATE.z1 }, 'air'),
    ...fills(MIN, MAX, 'air'),
  ];
  let r = 0;
  for (let y = 0; y < hall.size.y; y++)
    for (let z = 0; z < hall.size.z; z++) {
      const row = hall.rows[r++]!;
      let x = 0;
      for (let i = 0; i < row.length; i += 2) {
        const [name, states] = hall.palette[row[i]!]!;
        const n = row[i + 1]!;
        if (name !== 'air') out.push(`fill ${MIN.x + x} ${MIN.y + y} ${MIN.z + z} ${MIN.x + x + n - 1} ${MIN.y + y} ${MIN.z + z} ${name}${states ? ' ' + states : ''}`);
        x += n;
      }
    }
  return out;
}

/** water spreads and gravel or sand falls once set: a cell of either (in the fixture or now) is not compared. */
const SETTLES = /^(water|flowing_water|gravel|sand)$/;

/** the cells of the hall the bot's model does not show as the fixture has them, with the setblock that fixes each. */
function differing(bot: HomeBot): { text: string; line: string }[] {
  const w = bot.built.mobility!.world;
  const bad: { text: string; line: string }[] = [];
  let r = 0;
  for (let y = 0; y < hall.size.y; y++)
    for (let z = 0; z < hall.size.z; z++) {
      const row = hall.rows[r++]!;
      let x = 0;
      for (let i = 0; i < row.length; i += 2) {
        const [name, states] = hall.palette[row[i]!]!;
        for (let k = 0; k < row[i + 1]!; k++, x++) {
          const p = { x: MIN.x + x, y: MIN.y + y, z: MIN.z + z };
          const got = w.blockAt(p)?.name;
          if (got !== name && !(got === 'dirt' && name === 'grass_block') && !SETTLES.test(name) && !SETTLES.test(got ?? '')) bad.push({ text: `${p.x} ${p.y} ${p.z} ${got} != ${name}`, line: `setblock ${p.x} ${p.y} ${p.z} ${name}${states ? ' ' + states : ''}` });
        }
      }
    }
  return bad;
}

/** console lines, then a truth ping (BDS runs one console line a tick: it answers once they are done). */
async function sendAll(bot: HomeBot, lines: string[]): Promise<void> {
  for (let i = 0; i < lines.length; i += 200) await consoleLines(HOME_CONTAINER, lines.slice(i, i + 200));
  await bot.truth.cmd('ping', [], 30_000 + lines.length * 100);
}

describe.skipIf(!E2E)("@bds Track RF37: the split smelt in the Realm check's home hall (bds-home)", () => {
  const notes: string[] = [];
  let bot: HomeBot | undefined;

  /** the cells the bot set its cookers down on (its log). */
  const placedIn = (b: HomeBot, from: number): Vec3[] =>
    b.logs
      .slice(from)
      .map((l) => /smelter: placed \w+ at (-?\d+) (-?\d+) (-?\d+)/.exec(l))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => ({ x: Number(m[1]), y: Number(m[2]), z: Number(m[3]) }));
  /** cookers of the bot's still standing: the cells it set down that hold a cooker now. */
  const standing = async (b: HomeBot, cells: readonly Vec3[]): Promise<string[]> => {
    const out: string[] = [];
    for (const p of cells) {
      const t = (await truthLoaded<{ typeId: string }>(b.truth, 'block', [p.x, p.y, p.z])).typeId.replace(/^minecraft:/, '');
      if (/furnace|smoker/.test(t)) out.push(`${t} ${p.x} ${p.y} ${p.z}`);
    }
    return out;
  };

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('Rf37Smelt');
    bot = b;
    b.settings.set('autoUnload', 'off');
    b.settings.set('autoFood', 'off');
    await teleport(b, { x: 335.5, y: -60, z: -53.5 }); // under the hall, on the flat ground: its chunks in view
    await sendAll(b, hallLines());
    await teleport(b, HOME);
    await b.built.mobility!.loop.waitTicks(20);
    let bad = differing(b);
    for (let round = 0; bad.length && round < 2; round++) {
      await sendAll(b, bad.map((x) => x.line));
      await b.built.mobility!.loop.waitTicks(20);
      bad = differing(b);
    }
    expect(bad.slice(0, 10).map((x) => x.text), `${bad.length} cells differ`).toEqual([]);
    b.task.home?.set({ x: HOME.x, y: HOME.y, z: HOME.z });
    await b.built.mobility!.loop.waitTicks(10);
  }, 900_000);

  afterAll(async () => {
    if (bot) {
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await teleport(bot, { x: 335.5, y: -60, z: -53.5 }).catch(() => undefined);
      await sendAll(bot, fills({ x: PLATE.x0, y: 40, z: PLATE.z0 }, { x: PLATE.x1, y: 76, z: PLATE.z1 }, 'air')).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[rf37-smelt-home e2e${BEFORE ? ' before' : ''}]\n  ${notes.join('\n  ')}`);
  }, 300_000);

  /** one smelt: the kit, the home chest's stock, the command, its lines, what was set down and what stands. */
  async function run(b: HomeBot, label: string, kit: readonly (readonly [string, number])[], stock: number, command: string, timeoutMs: number) {
    await b.truth.ok('clear', [b.name]);
    for (const [item, n] of kit) await b.truth.ok('give', [b.name, item, n]);
    await truthLoaded(b.truth, 'container', [STOCK.x, STOCK.y, STOCK.z, 'clear']);
    for (let i = 0; i < stock / 64; i++) await homeCmd('replaceitem', 'block', String(STOCK.x), String(STOCK.y), String(STOCK.z), 'slot.container', String(i), 'cobblestone', '64');
    await teleport(b, HOME);
    await until(() => (b.built.mobility!.world.inventory.count('raw_iron') > 0 ? true : undefined), 10_000, 'the kit');
    await b.home.logistics.scan(() => false, { force: true, only: [STOCK] }); // the one chest with cobblestone read (the hall has 89)
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command(command);
    const start = await b.reply((s) => s.startsWith('smelting') || s.startsWith('smelt:'), from, 20_000).catch(() => '(no start line)');
    // before: the cookers set down is what is checked (a run shut in the tunnel never ends): 180 s, then stopped
    const end = await b.reply((s) => s.startsWith('smelted') || s.startsWith('smelt:'), from + 1, BEFORE ? Math.min(timeoutMs, 180_000) : timeoutMs).catch(() => '(no end line)');
    if (end === '(no end line)') await b.command('!stop');
    const ms = Date.now() - t0;
    await b.built.mobility!.loop.waitTicks(20);
    const cells = placedIn(b, logFrom);
    const left = await standing(b, cells);
    const chest = await b.truth.box(STOCK);
    if (process.env.RF37_LOG) appendFileSync(process.env.RF37_LOG, `--- ${label}\n${b.logs.slice(logFrom).filter((l) => /cook|smelt|supply|craft|furnace|place|dig|goto/.test(l)).join('\n')}\n`);
    notes.push(`${label}: ${start} | ${end}; ${(ms / 1000).toFixed(1)} s; set down ${cells.map((p) => `${p.x} ${p.y} ${p.z}`).join(', ') || 'none'}; standing ${left.join(', ') || 'none'}; the chest ${chest.counts.cobblestone ?? 0} cobblestone`);
    return { start, end, ms, cells, left, chest };
  }

  it.skipIf(skip('tunnel'))('tunnel: 32 cobblestone carried, 2 furnaces: never in the tunnel, picked up, the walk home after (before: both ends of the tunnel closed)', async () => {
    const b = bot!;
    const r = await run(
      b,
      'tunnel',
      [
        ['raw_iron', 64],
        ['coal', 8],
        ['stone_pickaxe', 1],
        ['cobblestone', 32],
      ],
      0,
      '!smelt raw_iron 64',
      900_000,
    );
    expect(r.cells.filter(inTunnel)).toEqual([]);
    expect(r.start).toMatch(/^smelting 64 raw_iron in 2 of my own furnaces/);
    expect(r.end).toMatch(/^smelted 64 iron_ingot in 2 of my own furnaces .*; picked up 2$/);
    expect(r.left).toEqual([]);
    const g = await b.built.mobility!.skills.goto({ type: 'near', p: HOME, r: 2 }, { timeoutTicks: 1200 });
    expect(g.ok).toBe(true);
  }, 1_200_000);

  it.skipIf(skip('home'))('home: 16 cobblestone carried, 256 in a chest of the hall: 4 furnaces from 32 of them, picked up (before: one furnace, no reason)', async () => {
    const b = bot!;
    const r = await run(
      b,
      'home',
      [
        ['raw_iron', 64],
        ['coal', 8],
        ['stone_pickaxe', 1],
        ['cobblestone', 16],
      ],
      256,
      '!smelt raw_iron 64',
      900_000,
    );
    expect(r.start).toMatch(/^smelting 64 raw_iron in 4 of my own furnaces \(16 each\)/);
    expect(r.end).toMatch(/^smelted 64 iron_ingot in 4 of my own furnaces .*; picked up 4$/);
    expect(r.chest.counts.cobblestone ?? 0).toBe(256 - 32);
    expect(r.left).toEqual([]);
    for (const c of r.cells) expect(cheb(c, ENDER), `${c.x} ${c.y} ${c.z}`).toBeGreaterThan(2);
  }, 1_200_000);

  it.skipIf(skip('one'))('one: 8 raw iron, 16 cobblestone: one furnace from the chest, 3 or more off the ender chest, picked up again (before: beside it, left standing)', async () => {
    const b = bot!;
    const r = await run(
      b,
      'one',
      [
        ['raw_iron', 8],
        ['coal', 1],
        ['stone_pickaxe', 1],
        ['cobblestone', 16],
      ],
      64,
      '!smelt raw_iron 8',
      300_000,
    );
    const placed = /furnace placed at (-?\d+) (-?\d+) (-?\d+)/.exec(r.end);
    expect(placed, r.end).not.toBeNull();
    const at = { x: Number(placed![1]), y: Number(placed![2]), z: Number(placed![3]) };
    expect(cheb(at, ENDER)).toBeGreaterThan(2);
    expect(r.end).toMatch(/^smelted 8 iron_ingot .*; furnace placed at -?\d+ -?\d+ -?\d+ \(crafted\) and picked up again$/);
    const t = (await truthLoaded<{ typeId: string }>(b.truth, 'block', [at.x, at.y, at.z])).typeId;
    expect(t).not.toMatch(/furnace/);
  }, 600_000);
});
