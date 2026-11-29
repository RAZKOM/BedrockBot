// e2e (tag @bds), Track B18 (docs/build.md "A round never undoes itself (Track B18)", decision 0147). On the Realm a
// rebuild of a house stopped at 6 177 placed in a round for 2 campfires: it took their logs and planks out of its boxes,
// ran `!get cobblestone 20` near home (80 253 `mine: skipping stone at x y z: protected_area` lines in 10 s), stowed the
// coal and logs, took them out again and stopped on the same stow (`stow into my boxes: coal, oak_log: nothing moved`)
// without crafting. On a flat, peaceful server with the truth pack (bds-build by default; BUILD_BDS_CONTAINER/PORT).
//   campfire  a fetch build of 2 campfires, the logs, coal and planks in a carried box only, 3 free slots and the rest of
//             the inventory a kit like the Realm's (tools, an elytra, rockets, a fireworks box, food, empty boxes) and 3
//             kinds the build does not use: done, both campfires placed, no stow of what the fetch took out, no get
//   get       `!get cobblestone 20` beside a home whose ground is 2 layers of stone inside protectRadius and a patch of
//             stone outside it: fewer than 50 mine lines, the stone got from the patch, the protected stone untouched
//   BUILD_CRAFT=1        run it (with BDS_E2E=1)
//   BUILD_CRAFT_ONLY     a regular expression of the cases to run (campfire|get)
//   BUILD_CRAFT_OUT      a file the summary lines are appended to
// Env: BUILD_BDS_HOST / BUILD_BDS_PORT / BUILD_BDS_CONTAINER (build-truth.ts), BUILD_VERBOSE=1, BUILD_LOG_FILE.
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { homeControlOf } from '../../src/chat/commands-home.ts';
import type { Vec3 } from '../../src/connection/types.ts';
import { writeSchem, type JavaCell } from '../../src/skills/build/formats/schem.ts';
import { isShulkerBox } from '../../src/skills/container/chest.ts';
import { buildCmd, clearArea, E2E, FEET_Y, prepareServer, privateArea, sleep, startBuildBot, teleport, truthLoaded, until, type BuildBot } from './build-truth.ts';

const F = FEET_Y;
const RUN = E2E && process.env.BUILD_CRAFT === '1';
const ONLY = process.env.BUILD_CRAFT_ONLY ? new RegExp(process.env.BUILD_CRAFT_ONLY) : undefined;
const want = (c: string): boolean => !ONLY || ONLY.test(c);
const OUT = process.env.BUILD_CRAFT_OUT;
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
/** Tools that stack to 1: the kit's filler (never a material, never parked). */
const TOOLS = ['wooden_sword', 'stone_sword', 'iron_sword', 'golden_sword', 'wooden_axe', 'stone_axe', 'iron_axe', 'golden_axe', 'wooden_hoe', 'stone_hoe', 'iron_hoe', 'golden_hoe', 'diamond_hoe', 'wooden_shovel', 'stone_shovel', 'iron_shovel', 'golden_shovel', 'wooden_pickaxe', 'stone_pickaxe', 'iron_pickaxe', 'golden_pickaxe', 'shears', 'bow', 'fishing_rod', 'flint_and_steel', 'compass'];

describe.skipIf(!RUN)('@bds build: a round never undoes itself, a mine near home stays quiet (Track B18)', () => {
  const area = privateArea();
  const notes: string[] = [];
  const builds = RUN ? mkdtempSync(join(tmpdir(), 'bedrockbot-builds-')) : '';
  let bot: BuildBot | undefined;
  const c = area;
  const L = { home: { x: c.x, y: F, z: c.z }, chest: { x: c.x - 3, y: F, z: c.z + 2 }, patch: { x: c.x + 24, z: c.z } };
  const say = (l: string): void => {
    notes.push(l);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${l}\n`);
  };
  const inv = (b: BuildBot) => b.built.mobility!.world.inventory;
  const free = (b: BuildBot): number => inv(b).slots.slice(0, 36).filter((s) => !s || s.count <= 0).length + Math.max(0, 36 - inv(b).slots.length);
  const slotsLine = (b: BuildBot): string =>
    inv(b)
      .slots.slice(0, 36)
      .map((s, i) => (s ? `${i}:${s.name}x${s.count}` : undefined))
      .filter(Boolean)
      .join(' ');
  const boxCount = (b: BuildBot): number => inv(b).slots.slice(0, 36).filter((s) => !!s && isShulkerBox(s.name)).length;
  const idle = (b: BuildBot, what: string): Promise<true> => until(() => (b.processes.userProcesses().length === 0 ? true : undefined), 120_000, what, 500);

  beforeAll(async () => {
    await prepareServer();
    bot = await startBuildBot('Craft', builds, { home: L.home }, { settings: { autoUnload: false, autoMend: false, autoFly: false } });
    await teleport(bot, centre(L.home));
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await truthLoaded(bot.truth, 'container', [L.chest.x, L.chest.y, L.chest.z, 'clear']).catch(() => undefined);
      await teleport(bot, centre(L.home)).catch(() => undefined);
      await clearArea(bot.truth, L.home, 14, 6).catch(() => undefined);
      await truthLoaded(bot.truth, 'fill', [L.patch.x - 3, F - 3, L.patch.z - 3, L.patch.x + 3, F - 2, L.patch.z + 3, 'dirt']).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop().catch(() => undefined);
    }
    rmSync(builds, { recursive: true, force: true });
    console.log(`[build-craft e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 300_000);

  async function freshSite(b: BuildBot): Promise<void> {
    await teleport(b, centre(L.home));
    await clearArea(b.truth, L.home, 14, 6);
    await b.truth.ok('clearmobs', [c.x + 0.5, F, c.z + 0.5, 60]);
    await truthLoaded(b.truth, 'set', [L.chest.x, L.chest.y, L.chest.z, 'chest']);
    await truthLoaded(b.truth, 'container', [L.chest.x, L.chest.y, L.chest.z, 'clear']);
    await b.truth.ok('clear', [b.name]);
  }

  /** A box of `colour` holding `slots`, made at `at`, broken by the console and picked up. */
  async function carryBox(b: BuildBot, at: Vec3, colour: string, slots: [string, number][]): Promise<void> {
    const n0 = boxCount(b);
    await teleport(b, centre({ x: at.x, y: F, z: at.z - 2 }));
    await truthLoaded(b.truth, 'set', [at.x, at.y, at.z, `${colour}_shulker_box`]);
    for (const [item, n] of slots) await truthLoaded(b.truth, 'chestput', [at.x, at.y, at.z, item, n, 1]);
    const total = slots.reduce((a, [, n]) => a + n, 0);
    await until(async () => {
      const r = await b.truth.ok<{ counts?: Record<string, number> }>('container', [at.x, at.y, at.z]);
      return Object.values(r.counts ?? {}).reduce((a, v) => a + v, 0) === total ? true : undefined;
    }, 10_000, `the ${colour} box holds ${total}`);
    await buildCmd('setblock', String(at.x), String(at.y), String(at.z), 'air', '[]', 'destroy');
    for (let i = 0; i < 4 && boxCount(b) <= n0; i++) {
      await b.built.mobility!.skills.collect(5 + 3 * i, 100, { origin: centre(at), filter: (it) => isShulkerBox(it.name) });
      await until(() => (boxCount(b) > n0 ? true : undefined), 4_000, 'the box picked up').catch(() => undefined);
    }
    if (boxCount(b) <= n0) throw new Error(`the ${colour} box was not picked up`);
  }

  it.skipIf(!want('campfire'))('campfire: 2 campfires from a carried box with 3 free slots and the Realm kit: done, nothing taken out stowed again', async () => {
    const b = bot!;
    await freshSite(b);
    const cells: JavaCell[] = [
      { pos: { x: 0, y: 0, z: 0 }, java: 'campfire' },
      { pos: { x: 2, y: 0, z: 0 }, java: 'campfire' },
    ];
    const size = { x: 3, y: 1, z: 1 };
    writeFileSync(join(builds, 'twofire.schem'), writeSchem(size, cells, 3));
    // the kit: the fireworks box (a red box of rockets), the materials' box (logs, coal, planks), 3 empty boxes,
    // tools, an elytra, rockets, food; 3 kinds the build does not use (the Realm round parked them first); 3 free slots
    await carryBox(b, { x: L.home.x + 4, y: F, z: L.home.z - 4 }, 'red', [['firework_rocket', 64], ['firework_rocket', 64]]);
    await carryBox(b, { x: L.home.x + 6, y: F, z: L.home.z - 4 }, 'white', [['oak_log', 16], ['coal', 8], ['dark_oak_planks', 16]]);
    for (const k of ['orange', 'lime', 'blue']) await b.truth.ok('give', [b.name, `${k}_shulker_box`, 1]);
    for (const [k, n] of [['diamond_pickaxe', 1], ['diamond_axe', 1], ['diamond_shovel', 1], ['diamond_sword', 1], ['elytra', 1], ['firework_rocket', 64], ['bread', 32], ['cooked_beef', 32], ['golden_carrot', 32], ['iron_trapdoor', 2], ['end_rod', 2], ['gunpowder', 2]] as const) await b.truth.ok('give', [b.name, k, n]);
    await until(() => (free(b) < 36 - 15 ? true : undefined), 10_000, 'the kit given');
    for (const t of TOOLS) {
      if (free(b) <= 3) break;
      await b.truth.ok('give', [b.name, t, 1]);
      await until(() => (inv(b).count(t) > 0 ? true : undefined), 5_000, `${t} given`);
    }
    await until(() => (free(b) === 3 ? true : undefined), 10_000, '3 free slots');
    await teleport(b, centre(L.home));
    await sleep(1500);
    await homeControlOf(b.task)!.logistics.scan(() => false, { force: true, retry: true });
    say(`campfire: kit ${free(b)} free | ${slotsLine(b)}`);
    const site = { x: L.home.x + 3, y: F, z: L.home.z + 4 };
    const label = `file twofire at ${site.x} ${site.y} ${site.z}`;
    const from = b.said.length;
    const logFrom = b.logs.length;
    const fetchFrom = b.build.fetched.length;
    const t0 = Date.now();
    await b.command(`!build file twofire ${site.x} ${site.y} ${site.z} fetch`);
    const end = await until(() => b.said.slice(from).find((x) => (x.startsWith(`build ${label}:`) && !x.includes(': fetching')) || /^build: (nothing fetched|fetch for .* stopped)/.test(x)), 600_000, 'the end line', 1000);
    await idle(b, 'the build over');
    const s = (Date.now() - t0) / 1000;
    const fetched = b.build.fetched.slice(fetchFrom);
    const placed = [];
    for (const cell of cells) placed.push(((await truthLoaded<{ typeId?: string }>(b.truth, 'block', [site.x + cell.pos.x, site.y + cell.pos.y, site.z + cell.pos.z])).typeId ?? '?').replace(/^minecraft:/, ''));
    // no stow of a kind an earlier take of the fetch took out of the boxes
    const taken = new Set<string>();
    const undone: string[] = [];
    for (const f of fetched) {
      const t = /^take out of my boxes: (.*)$/.exec(f);
      if (t) for (const part of t[1]!.split(', ')) taken.add(part.replace(/^\d+ /, ''));
      const st = /^stow into my boxes: (.*)$/.exec(f);
      if (st) for (const k of st[1]!.split(', ')) if (taken.has(k)) undone.push(`${f} (after a take of ${k})`);
    }
    const logs = b.logs.slice(logFrom).filter((l) => / build: (fetch|.*free slots|park)| craft: /.test(l));
    say(`campfire: ${end} (${s.toFixed(0)} s); fetch steps ${fetched.join(' | ')}; placed ${placed.join(', ')}; undone ${undone.length ? undone.join('; ') : 'none'}; ${free(b)} free at the end`);
    say(`campfire: logs ${logs.join(' || ')}`);
    say(`campfire: replies ${b.said.slice(from).join(' || ')}`);
    expect(end).toMatch(/: done, /);
    expect(placed).toEqual(['campfire', 'campfire']);
    expect(undone).toEqual([]);
    expect(fetched.some((x) => x.startsWith('get '))).toBe(false);
    expect(fetched.some((x) => x.startsWith('craft campfire '))).toBe(true);
  }, 900_000);

  it.skipIf(!want('get'))('get: `!get cobblestone 20` beside a protected home of stone: under 50 mine lines, the stone from outside', async () => {
    const b = bot!;
    await freshSite(b);
    // the home's ground: 2 layers of stone under the grass in a square of 17 (578 blocks), all within protectRadius 12;
    // a 7 x 7 patch of stone 2 deep (98) 24 blocks east, outside it
    const radius0 = b.settings.get('protectRadius');
    b.settings.set('protectRadius', 12);
    await truthLoaded(b.truth, 'fill', [L.home.x - 8, F - 3, L.home.z - 8, L.home.x + 8, F - 2, L.home.z + 8, 'stone']);
    await truthLoaded(b.truth, 'fill', [L.patch.x - 3, F - 3, L.patch.z - 3, L.patch.x + 3, F - 2, L.patch.z + 3, 'stone']);
    await b.truth.ok('give', [b.name, 'diamond_pickaxe', 1]);
    await teleport(b, centre(L.home));
    await sleep(1500);
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command('!get cobblestone 20');
    await until(() => (b.processes.userProcesses().some((p) => p.name === 'mine') ? true : undefined), 30_000, 'the mine started', 200).catch(() => undefined);
    await idle(b, 'the mine over');
    const s = (Date.now() - t0) / 1000;
    const got = inv(b).count('cobblestone');
    const lines = b.logs.slice(logFrom).filter((l) => /\binfo mine\b| mine( \w+)?: /.test(l));
    const home = await b.truth.blocksDiff({ x: L.home.x - 8, y: F - 3, z: L.home.z - 8 }, { x: L.home.x + 8, y: F - 2, z: L.home.z + 8 }, () => 'stone');
    const patch = await b.truth.blocksDiff({ x: L.patch.x - 3, y: F - 3, z: L.patch.z - 3 }, { x: L.patch.x + 3, y: F - 2, z: L.patch.z + 3 }, () => 'stone');
    b.settings.set('protectRadius', radius0);
    say(`get: ${got} cobblestone in ${s.toFixed(0)} s; ${lines.length} mine lines; home ground ${home.diffs} of ${home.count} dug, patch ${patch.diffs} of ${patch.count} dug`);
    say(`get: mine lines ${lines.slice(0, 60).join(' || ')}`);
    say(`get: replies ${b.said.slice(from).join(' || ')}`);
    expect(got).toBeGreaterThanOrEqual(20);
    expect(lines.length).toBeLessThan(50);
    expect(home.diffs).toBe(0);
    expect(patch.diffs).toBeGreaterThanOrEqual(20);
  }, 900_000);
});
