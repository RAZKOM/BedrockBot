// e2e (tag @bds), docs/build.md "Shulker boxes", decision 0167: a build never loses what it carries. On the Realm a box
// of 26 stacks was set down beside the bot on a strip of a map art 81 blocks up; dug, its drop fell to the ground, the
// pickups round its cell gained nothing and it despawned. On a flat, peaceful server with the truth pack (bds-build by
// default):
//   strip     the bot on a 1-wide strip 15 up (a stair down at its end), its blocks only in a carried box, a row to
//             build on the ground: no box is set down on the strip; the build walks down first, done, no box lost
//   drop      the bot in the middle of a 5 x 5 platform 12 up (a stair down), the block under the box taken away while
//             the box stands and the box broken by the console, so its drop falls to the ground: the box is found where
//             it fell and picked up (or, not found, an alert says what it held)
//   scaffold  a pillar of 8 built with scaffold: the runner still takes its own scaffold down (the cells no other walk
//             digs are the build's, decision 0167)
//   overhang  (Track B26) a cell that hangs 8 up, reached from a column whose base the bot stands in 0.28 off the middle
//             towards a block 4 up in the column beside it: the runner centres before the jump; done, 0 skipped, the
//             scaffold all back, nothing on the ground
//   cobble    (Track B27) a cell of cobblestone that hangs 8 up, reached from a column, with a dirt cell on the ground
//             (both scaffold kinds are the build's), 3 cobblestone and 40 dirt carried: the pillar climbs on the dirt and
//             keeps the cobblestone for the cell; done in one climb, 0 skipped (B27_BEFORE=1: the measure on the old
//             code, its expectations of the fix left out)
//   detour    (Track B27) a job: the bot on a terrace of the build 3 up, the cell on a terrace 2 higher beside
//             it whose only stair is on its far side: no walk of the near bound gets to a stand, so the bot climbs
//             with scaffold blocks (dug at the end) instead of the walk round; done, the area as built (B27_BEFORE=1:
//             the measure on the old code)
//   walkway   (Track B28) a 1-wide strip of the build 22 up, a strip of 24 to place beside it, a water bucket carried:
//             buildWalkways off (walkway-off: the bot starts on the ground at the strip's foot; a start up on the strip
//             with no walk down plans nothing there, `nothing to do`) and on (walkway-on: the bot starts up on the
//             strip, as after a kept top or a resume up there: the strip walked as it builds, then the water drop);
//             done both ways, the area as built, no death; the times, walks and falls of each
//   BUILD_HEIGHT=1        run it (with BDS_E2E=1)
//   BUILD_HEIGHT_ONLY     a regular expression of the cases to run (strip|drop|scaffold|overhang|cobble|detour|walkway-off|walkway-on)
//   BUILD_HEIGHT_OUT      a file the summary lines are appended to
// Env: BUILD_BDS_HOST / BUILD_BDS_PORT / BUILD_BDS_CONTAINER (build-truth.ts), BUILD_VERBOSE=1, BUILD_LOG_FILE.
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/connection/types.ts';
import { writeSchem } from '../../src/skills/build/formats/schem.ts';
import { isShulkerBox, shulkerContents } from '../../src/skills/container/chest.ts';
import { buildCmd, clearArea, E2E, FEET_Y, prepareServer, privateArea, sleep, startBuildBot, teleport, truthLoaded, until, watchFalls, type BuildBot } from './build-truth.ts';

const F = FEET_Y;
const RUN = E2E && process.env.BUILD_HEIGHT === '1';
const ONLY = process.env.BUILD_HEIGHT_ONLY ? new RegExp(process.env.BUILD_HEIGHT_ONLY) : undefined;
const want = (c: string): boolean => !ONLY || ONLY.test(c);
const OUT = process.env.BUILD_HEIGHT_OUT;
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });

describe.skipIf(!RUN)('@bds build: no box lost at height (decision 0167)', () => {
  const area = privateArea();
  const notes: string[] = [];
  const builds = RUN ? mkdtempSync(join(tmpdir(), 'bedrockbot-builds-')) : '';
  let bot: BuildBot | undefined;
  const c = area;
  const home = { x: c.x, y: F, z: c.z };
  const say = (l: string): void => {
    notes.push(l);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${l}\n`);
  };
  const boxes = (b: BuildBot): { slot: number; name: string; contents: Record<string, number> }[] => {
    const inv = b.built.mobility!.world.inventory;
    return inv.slots.slice(0, 36).flatMap((s, i) => (s && isShulkerBox(s.name) ? [{ slot: i, name: s.name, contents: shulkerContents(inv.rawItem(0, i)) }] : []));
  };
  const ended = (b: BuildBot, label: string, from: number): string | undefined => b.said.slice(from).find((x) => x.startsWith(`build ${label}:`) && !x.includes(': fetching'));
  const idle = (b: BuildBot, what: string): Promise<true> => until(() => (b.processes.userProcesses().length === 0 ? true : undefined), 120_000, what, 500);

  beforeAll(async () => {
    await prepareServer();
    bot = await startBuildBot('Height', builds, { home }, { values: { buildProgress: join(builds, 'progress.json') }, settings: { autoUnload: false, autoMend: false, autoFly: false } });
    await teleport(bot, centre(home));
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await clearArea(bot.truth, home, 24, 24).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop().catch(() => undefined);
    }
    rmSync(builds, { recursive: true, force: true });
    console.log(`[build-height e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 300_000);

  /** A box of `colour` holding `slots`, made on the ground at `at`, broken by the console and picked up. */
  async function carryBox(b: BuildBot, at: Vec3, colour: string, slots: [string, number][]): Promise<void> {
    const n0 = boxes(b).length;
    await teleport(b, centre({ x: at.x, y: F, z: at.z - 2 }));
    await truthLoaded(b.truth, 'set', [at.x, at.y, at.z, `${colour}_shulker_box`]);
    for (const [item, n] of slots) await truthLoaded(b.truth, 'chestput', [at.x, at.y, at.z, item, n, 1]);
    await buildCmd('setblock', String(at.x), String(at.y), String(at.z), 'air', '[]', 'destroy');
    for (let i = 0; i < 4 && boxes(b).length <= n0; i++) {
      await b.built.mobility!.skills.collect(5 + 3 * i, 100, { origin: centre(at), filter: (it) => isShulkerBox(it.name) });
      await until(() => (boxes(b).length > n0 ? true : undefined), 4_000, 'the box picked up').catch(() => undefined);
    }
    if (boxes(b).length <= n0) throw new Error(`the ${colour} box was not picked up`);
  }
  /** The site cleared, the inventory empty but the throwaway reserve, a box of 64 stone carried. */
  async function fresh(b: BuildBot): Promise<void> {
    await teleport(b, centre(home));
    await clearArea(b.truth, home, 24, 24);
    await b.truth.ok('clearmobs', [c.x + 0.5, F, c.z + 0.5, 60]);
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'dirt', 16]);
    await b.truth.ok('give', [b.name, 'stone_pickaxe', 1]);
    await carryBox(b, { x: home.x - 6, y: F, z: home.z - 6 }, 'white', [['stone', 64]]);
  }
  /** A stair of single blocks from (x0, top, z) down to the ground along +x: the walk down from a height. */
  async function stair(b: BuildBot, x0: number, top: number, z: number): Promise<void> {
    for (let k = 1; top - k >= F; k++) await truthLoaded(b.truth, 'set', [x0 + k, top - k, z, 'stone']);
  }
  /** Every cell a shulker box stood in within 24 of the area's centre while it runs (the bot's world model, every 50 ms). */
  function boxCells(b: BuildBot, top: number): { stop(): Promise<Vec3[]> } {
    const seen = new Map<string, Vec3>();
    let on = true;
    const w = b.built.mobility!.world;
    const loop = (async () => {
      while (on) {
        for (let y = F; y <= top + 2; y++)
          for (let x = c.x - 24; x <= c.x + 24; x++)
            for (let z = c.z - 24; z <= c.z + 24; z++) if (isShulkerBox(w.blockAt({ x, y, z })?.name ?? '')) seen.set(`${x},${y},${z}`, { x, y, z });
        await sleep(50);
      }
    })();
    return {
      stop: async () => {
        on = false;
        await loop;
        return [...seen.values()];
      },
    };
  }
  const boxLines = (b: BuildBot, from: number): string[] => b.logs.slice(from).filter((l) => /shulker box|the box left|its drop|picked up|gave up|walking down|coming down/.test(l)).slice(-20);

  it.skipIf(!want('strip'))('strip: the bot on a 1-wide strip 15 up: no box on the strip, it walks down first; done, no box lost', async () => {
    const b = bot!;
    await fresh(b);
    const top = F + 15; // the strip's blocks; feet at F + 16
    await truthLoaded(b.truth, 'fill', [c.x - 2, top, c.z, c.x + 4, top, c.z, 'stone']);
    await stair(b, c.x + 4, top, c.z);
    const row = { x: c.x - 4, z: c.z + 6 };
    await teleport(b, { x: c.x + 0.5, y: top + 1, z: c.z + 0.5 });
    await sleep(1500);
    const n0 = boxes(b).length;
    const from = b.said.length;
    const logFrom = b.logs.length;
    const label = 'wall 8x1 stone';
    const t0 = Date.now();
    const cells = boxCells(b, top);
    await b.command(`!build wall ${row.x} ${F} ${row.z} ${row.x + 7} ${row.z} 1 stone`);
    const end = await until(() => ended(b, label, from), 300_000, 'the end line', 500);
    await idle(b, 'the build over');
    const s = (Date.now() - t0) / 1000;
    const diff = await b.truth.blocksDiff({ x: row.x, y: F, z: row.z }, { x: row.x + 7, y: F, z: row.z }, () => 'stone');
    const at = (await cells.stop()).map((p) => `${p.x - c.x} ${p.y - F} ${p.z - c.z}`);
    const onStrip = at.filter((p) => Number(p.split(' ')[1]) > 3).length;
    const ground = await b.truth.ok<{ items?: unknown[] }>('items', [c.x, F, c.z, 30, 'minecraft:undyed_shulker_box']).catch(() => ({ items: [] }));
    say(`strip: ${end} (${s.toFixed(0)} s); boxes set down at ${at.join(', ') || 'none seen'} (from the area's centre, over the feet y; ${onStrip} over the ground); carried boxes ${n0} -> ${boxes(b).length}; blocksdiff ${diff.diffs} of ${diff.count}; on the ground ${JSON.stringify(ground)}`);
    say(`strip: logs ${boxLines(b, logFrom).join(' || ')}`);
    expect(end).toMatch(/: done, 8 \/ 8 placed/);
    expect(diff.diffs).toBe(0);
    expect(onStrip).toBe(0);
    expect(boxes(b).length).toBe(n0);
    expect(b.build.status()).not.toMatch(/box/);
  }, 600_000);

  it.skipIf(!want('drop'))('drop: the block under a standing box taken away: its drop falls 12; found where it fell and picked up, or an alert with what it held', async () => {
    const b = bot!;
    await fresh(b);
    const top = F + 12;
    await truthLoaded(b.truth, 'fill', [c.x - 2, top, c.z - 2, c.x + 2, top, c.z + 2, 'stone']);
    await stair(b, c.x + 2, top, c.z);
    const row = { x: c.x - 4, z: c.z + 6 };
    await teleport(b, { x: c.x + 0.5, y: top + 1, z: c.z + 0.5 });
    await sleep(1500);
    const n0 = boxes(b).length;
    const mob = b.built.mobility!;
    // the watcher: a shulker box standing on the platform gets the floor round it taken away, then the box is broken
    // by the console (a player, an explosion) while the bot works at it: its drop falls 12 to the ground (once)
    let pulled: Vec3 | undefined;
    let hole = false;
    let watching = true;
    const watch = (async () => {
      while (watching && !pulled) {
        for (let x = c.x - 2; x <= c.x + 2 && !pulled; x++)
          for (let z = c.z - 2; z <= c.z + 2 && !pulled; z++) {
            const p = { x, y: top + 1, z };
            if (isShulkerBox(mob.world.blockAt(p)?.name ?? '')) {
              pulled = p;
              // the floor of the 3 x 3 round the box, but where the bot stands (a drop pops out a little sideways)
              const me = b.built.mobility!.loop.state.pos;
              for (let dx = -1; dx <= 1; dx++)
                for (let dz = -1; dz <= 1; dz++)
                  if (x + dx !== Math.floor(me.x) || z + dz !== Math.floor(me.z)) await buildCmd('setblock', String(x + dx), String(top), String(z + dz), 'air');
              await sleep(300);
              hole = (await b.truth.blocksDiff({ x, y: top, z }, { x, y: top, z }, () => 'air')).diffs === 0;
              await buildCmd('setblock', String(x), String(top + 1), String(z), 'air', '[]', 'destroy');
            }
          }
        await sleep(50);
      }
    })();
    const from = b.said.length;
    const logFrom = b.logs.length;
    const label = 'wall 8x1 stone';
    const t0 = Date.now();
    await b.command(`!build wall ${row.x} ${F} ${row.z} ${row.x + 7} ${row.z} 1 stone`);
    const end = await until(() => ended(b, label, from), 300_000, 'the end line', 500);
    await idle(b, 'the build over');
    watching = false;
    await watch;
    const s = (Date.now() - t0) / 1000;
    const diff = await b.truth.blocksDiff({ x: row.x, y: F, z: row.z }, { x: row.x + 7, y: F, z: row.z }, () => 'stone');
    const lost = b.said.slice(from).filter((x) => x.includes('lost a shulker box'));
    const ground = await b.truth.ok<{ items?: unknown[] }>('items', [c.x, F, c.z, 30, 'minecraft:white_shulker_box']).catch(() => ({ items: [] }));
    say(`drop: ${end} (${s.toFixed(0)} s); the floor under the box at ${pulled ? `${pulled.x - c.x} ${pulled.y - F} ${pulled.z - c.z} (from the area's centre, over the feet y)` : 'never (no box stood on the platform)'} taken away (${hole ? 'a hole' : 'no hole'}) and the box broken by the console; carried boxes ${n0} -> ${boxes(b).length}; ${lost.length} lost alerts ${lost.join(' | ')}; blocksdiff ${diff.diffs} of ${diff.count}; on the ground ${JSON.stringify(ground)}`);
    say(`drop: logs ${boxLines(b, logFrom).join(' || ')}`);
    expect(pulled).toBeDefined();
    expect(hole).toBe(true);
    expect(end).toMatch(/: done, 8 \/ 8 placed/);
    // found and picked up, or said with what it held: never gone without a word
    if (boxes(b).length < n0) expect(lost.length).toBe(1);
    else expect(lost).toEqual([]);
  }, 600_000);

  it.skipIf(!want('scaffold'))('scaffold: a pillar of 8 built off scaffold; the runner takes its own scaffold down', async () => {
    const b = bot!;
    await fresh(b);
    await b.truth.ok('give', [b.name, 'stone', 8]);
    await b.truth.ok('give', [b.name, 'cobblestone', 32]);
    const p = { x: c.x + 3, z: c.z + 3 };
    await teleport(b, centre(home));
    await sleep(1500);
    const from = b.said.length;
    const logFrom = b.logs.length;
    await b.command(`!build pillar ${p.x} ${F} ${p.z} 8 stone`);
    const end = await until(() => ended(b, 'pillar', from) ?? b.said.slice(from).find((x) => x.startsWith('build pillar') && / done, | stopped/.test(x)), 300_000, 'the end line', 500);
    await idle(b, 'the build over');
    const diff = await b.truth.blocksDiff({ x: p.x - 3, y: F, z: p.z - 3 }, { x: p.x + 3, y: F + 10, z: p.z + 3 }, (q) => (q.x === p.x && q.z === p.z && q.y < F + 8 ? 'stone' : 'air'));
    const scaffoldLines = b.logs.slice(logFrom).filter((l) => l.includes('scaffold')).length;
    say(`scaffold: ${end}; blocksdiff ${diff.diffs} of ${diff.count} ${JSON.stringify(diff.first.slice(0, 5))} (only the pillar stands); ${scaffoldLines} scaffold log lines`);
    expect(end).toMatch(/: done, 8 \/ 8 placed/);
    expect(diff.diffs).toBe(0);
  }, 600_000);

  // Track B26: the tall map art's column (B24 and B25): the walk to its base ended up to 0.3 off the middle, the body
  // over the neighbour column, whose block 2 over the feet stopped the jump (`in_body` three times, the cell skipped and
  // the column dug each time). Here the bot stands in the column's base 0.28 off its middle towards a block 4 up in the
  // column beside it; the one cell to place hangs under a block 8 up, so the column is the only way and its base the
  // cell the bot stands in (no walk to centre it).
  it.skipIf(!want('overhang'))('overhang: a column whose jump passes under a block beside it, the body off the middle: done, nothing skipped, no block lost', async () => {
    const b = bot!;
    await teleport(b, centre(home));
    await clearArea(b.truth, home, 24, 24);
    await b.truth.ok('clearmobs', [c.x + 0.5, F, c.z + 0.5, 60]);
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'dirt', 16]);
    await b.truth.ok('give', [b.name, 'stone_pickaxe', 1]);
    await b.truth.ok('give', [b.name, 'stone', 1]);
    await b.truth.ok('give', [b.name, 'cobblestone', 32]);
    const t = { x: c.x + 3, y: F + 8, z: c.z + 3 };
    const base = { x: t.x - 1, y: F, z: t.z };
    const hang = { x: base.x, y: F + 4, z: base.z + 1 }; // 2 over the feet when they are at F + 2 (the column is 3 or more high)
    await truthLoaded(b.truth, 'set', [t.x, t.y + 1, t.z, 'stone']); // what the cell hangs under (its only face)
    await truthLoaded(b.truth, 'set', [hang.x, hang.y, hang.z, 'stone']);
    await teleport(b, { x: base.x + 0.5, y: F, z: base.z + 0.5 + 0.28 });
    await sleep(1000);
    const mob = b.built.mobility!;
    const inv = mob.world.inventory;
    const cobble0 = inv.count('cobblestone');
    const p0 = b.task.position()!;
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command(`!build fill ${t.x} ${t.y} ${t.z} ${t.x} ${t.y} ${t.z} stone`);
    const end = await until(() => ended(b, 'fill', from) ?? b.said.slice(from).find((x) => x.startsWith('build fill') && / done, | stopped/.test(x)), 300_000, 'the end line', 500);
    await idle(b, 'the build over');
    await sleep(1500);
    const s = (Date.now() - t0) / 1000;
    const expected = (q: Vec3): string => (q.x === t.x && q.z === t.z && (q.y === t.y || q.y === t.y + 1) ? 'stone' : q.x === hang.x && q.y === hang.y && q.z === hang.z ? 'stone' : 'air');
    const diff = await b.truth.blocksDiff({ x: t.x - 3, y: F, z: t.z - 3 }, { x: t.x + 3, y: t.y + 2, z: t.z + 3 }, expected);
    const ground = await b.truth.ok<{ items?: unknown[] }>('items', [t.x, F, t.z, 16]).catch(() => ({ items: [] as unknown[] }));
    const logs = b.logs.slice(logFrom);
    const inBody = logs.filter((l) => l.includes('in_body')).length;
    const centring = logs.filter((l) => l.includes('centring'));
    const lines = logs.filter((l) => /pillar|centring|skipped|fell to/.test(l)).slice(-12);
    say(`overhang: ${end} (${s.toFixed(0)} s); feet at the start ${p0.x.toFixed(2)} ${p0.z.toFixed(2)} (the base ${base.x} ${base.z}); ${centring.length} centring lines, ${inBody} in_body lines; cobblestone ${cobble0} -> ${inv.count('cobblestone')}; blocksdiff ${diff.diffs} of ${diff.count} ${JSON.stringify(diff.first.slice(0, 5))}; on the ground ${JSON.stringify(ground.items ?? [])}`);
    say(`overhang: logs ${lines.join(' || ')}`);
    expect(Math.abs(p0.z - (base.z + 0.5))).toBeGreaterThan(0.2); // (the start was off the middle)
    expect(centring.length).toBeGreaterThanOrEqual(1); // (the column was this one, the body off its middle)
    expect(end).toMatch(/: done, 1 \/ 1 placed, 0 skipped/);
    expect(diff.diffs).toBe(0);
    expect(inv.count('cobblestone')).toBe(cobble0);
    expect(ground.items ?? []).toEqual([]);
  }, 600_000);

  // Track B27: on the Realm's valley art the pillar took the cobblestone (the first scaffold kind of a tie: the art placed
  // both cobblestone and dirt) and the column's cobblestone cell on its top waited `out of cobblestone on the column`; the
  // column was climbed again with the dirt still carried, 4 more times, and the cell skipped with every cell over it.
  // Here a cobblestone cell hangs under a block 8 up (a column is the only way), a dirt cell lies on the ground; the bot
  // carries 3 cobblestone (fewer than the column's blocks) and 40 dirt.
  it.skipIf(!want('cobble'))('cobble: a column whose top cell is cobblestone, both scaffold kinds the build’s: the pillar takes the dirt; done in one climb', async () => {
    const b = bot!;
    const before = process.env.B27_BEFORE === '1';
    await teleport(b, centre(home));
    await clearArea(b.truth, home, 24, 24);
    await b.truth.ok('clearmobs', [c.x + 0.5, F, c.z + 0.5, 60]);
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'dirt', 40]);
    await b.truth.ok('give', [b.name, 'stone_pickaxe', 1]);
    await b.truth.ok('give', [b.name, 'cobblestone', 3]);
    const o = { x: c.x + 3, y: F, z: c.z + 3 };
    const t = { x: o.x, y: F + 8, z: o.z };
    const dirt = { x: o.x + 2, y: F, z: o.z };
    await truthLoaded(b.truth, 'set', [t.x, t.y + 1, t.z, 'stone']); // what the cell hangs under (its only face)
    writeFileSync(join(builds, 'cobblecell.schem'), writeSchem({ x: 3, y: 9, z: 1 }, [{ pos: { x: 0, y: 8, z: 0 }, java: 'cobblestone' }, { pos: { x: 2, y: 0, z: 0 }, java: 'dirt' }], 3));
    await teleport(b, centre({ x: o.x - 3, y: F, z: o.z }));
    await sleep(1000);
    const inv = b.built.mobility!.world.inventory;
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    const label = `file cobblecell at ${o.x} ${o.y} ${o.z}`;
    await b.command(`!build file cobblecell ${o.x} ${o.y} ${o.z}`);
    const end = await until(() => ended(b, label, from) ?? b.said.slice(from).find((x) => x.startsWith('build file cobblecell') && / done, | stopped/.test(x)), 600_000, 'the end line', 500);
    await idle(b, 'the build over');
    await sleep(1500);
    const s = (Date.now() - t0) / 1000;
    const expected = (q: Vec3): string => (q.x === t.x && q.z === t.z && (q.y === t.y || q.y === t.y + 1) ? (q.y === t.y ? 'cobblestone' : 'stone') : q.x === dirt.x && q.y === dirt.y && q.z === dirt.z ? 'dirt' : 'air');
    const diff = await b.truth.blocksDiff({ x: o.x - 3, y: F, z: o.z - 3 }, { x: o.x + 3, y: t.y + 2, z: o.z + 3 }, expected);
    const logs = b.logs.slice(logFrom);
    const jumps = logs.filter((l) => /place \(.*jump, landed/.test(l)).length;
    const climbs = logs.filter((l) => /the column at .* again \(climb \d+\)/.test(l));
    const outOf = logs.filter((l) => l.includes('out of cobblestone on the column')).length;
    say(`cobble${before ? ' (before)' : ''}: ${end} (${s.toFixed(0)} s); ${jumps} pillar jumps, ${climbs.length} climbs again, ${outOf} waits out of cobblestone; cobblestone ${inv.count('cobblestone')} dirt ${inv.count('dirt')} after; blocksdiff ${diff.diffs} of ${diff.count} ${JSON.stringify(diff.first.slice(0, 5))}`);
    say(`cobble: logs ${logs.filter((l) => /pillar|again|skipped|waits|out of/.test(l)).slice(-12).join(' || ')}`);
    if (before) return;
    expect(end).toMatch(/: done, 2 \/ 2 placed, 0 skipped/);
    expect(climbs).toEqual([]);
    expect(outOf).toBe(0);
    expect(diff.diffs).toBe(0);
  }, 900_000);

  // Track B27: on the Realm's valley art the terraces differ by 2 blocks or more, and a stand 1.4 blocks off was a walk
  // of 129 blocks down to the valley floor and back up; such walks were 9.2 of an excerpt's 53 minutes. Here the bot
  // stands on a terrace of the build (A: 7 x 7, its top 3 up), the cell is on a higher terrace beside it (B: 31 x 27,
  // its top 5 up, 2 over A's) whose only stair is on its far side. Both terraces are the build's (there already), so it
  // is over one section of cells and runs as a job, as a map art does (a job digs what a climb leaves at the end). 64
  // blocks from home: the base's protectRadius (48 by default) lets no walk place a block, and the Realm's art is far
  // from home.
  it.skipIf(!want('detour'))('detour: a cell whose stands only a long walk reaches from the build’s terrace: a climb with scaffold blocks, dug at the end', async () => {
    const b = bot!;
    const before = process.env.B27_BEFORE === '1';
    const o = { x: home.x + 64, y: F, z: home.z };
    await teleport(b, centre({ x: o.x, y: F, z: o.z - 20 })); // (beside the terraces: not inside one when it is filled)
    await clearArea(b.truth, o, 34, 12);
    await b.truth.ok('clearmobs', [o.x + 0.5, F, o.z + 0.5, 60]);
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'dirt', 40]);
    await b.truth.ok('give', [b.name, 'stone_pickaxe', 1]);
    await b.truth.ok('give', [b.name, 'oak_planks', 4]);
    const A = { x0: o.x - 3, x1: o.x + 3, z0: o.z - 10, z1: o.z - 4, top: F + 2 };
    const B = { x0: o.x - 15, x1: o.x + 15, z0: o.z - 3, z1: o.z + 23, top: F + 4 };
    await truthLoaded(b.truth, 'fill', [A.x0, F, A.z0, A.x1, A.top, A.z1, 'stone']);
    await truthLoaded(b.truth, 'fill', [B.x0, F, B.z0, B.x1, B.top, B.z1, 'stone']);
    for (let i = 0; i < 4; i++) await truthLoaded(b.truth, 'fill', [o.x, F, B.z1 + 1 + i, o.x, B.top - 1 - i, B.z1 + 1 + i, 'stone']); // the stair
    const t = { x: o.x, y: B.top + 1, z: B.z0 + 5 }; // 5 in from B's near edge: no stand on A reaches it
    const inBox = (q: Vec3, r: typeof A): boolean => q.y >= F && q.y <= r.top && q.x >= r.x0 && q.x <= r.x1 && q.z >= r.z0 && q.z <= r.z1;
    const inStair = (q: Vec3): boolean => q.x === o.x && q.z > B.z1 && q.z <= B.z1 + 4 && q.y >= F && q.y <= B.top - 1 - (q.z - B.z1 - 1);
    // the schem (its corner at B.x0 F A.z0): both terraces (there already) and the cell, 4 333 cells
    const corner = { x: B.x0, y: F, z: A.z0 };
    const cells: { pos: Vec3; java: string }[] = [];
    for (const r of [A, B]) for (let x = r.x0; x <= r.x1; x++) for (let y = F; y <= r.top; y++) for (let z = r.z0; z <= r.z1; z++) cells.push({ pos: { x: x - corner.x, y: y - corner.y, z: z - corner.z }, java: 'stone' });
    cells.push({ pos: { x: t.x - corner.x, y: t.y - corner.y, z: t.z - corner.z }, java: 'oak_planks' });
    writeFileSync(join(builds, 'detour.schem'), writeSchem({ x: B.x1 - B.x0 + 1, y: t.y - F + 1, z: B.z1 - A.z0 + 1 }, cells, 3));
    await teleport(b, centre({ x: o.x, y: A.top + 1, z: A.z0 + 2 }));
    await sleep(1000);
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    const label = `file detour at ${corner.x} ${corner.y} ${corner.z}`;
    await b.command(`!build file detour ${corner.x} ${corner.y} ${corner.z}`);
    const end = await until(() => ended(b, label, from) ?? b.said.slice(from).find((x) => x.startsWith('build file detour') && / done, | stopped/.test(x)), 600_000, 'the end line', 500);
    await idle(b, 'the build over');
    await sleep(1500);
    const s = (Date.now() - t0) / 1000;
    const expected = (q: Vec3): string => (q.x === t.x && q.y === t.y && q.z === t.z ? 'oak_planks' : inBox(q, A) || inBox(q, B) || inStair(q) ? 'stone' : 'air');
    const diff = await b.truth.blocksDiff({ x: B.x0 - 2, y: F, z: A.z0 - 2 }, { x: B.x1 + 2, y: t.y + 3, z: B.z1 + 7 }, expected);
    const logs = b.logs.slice(logFrom);
    const walked = logs.reduce((a, l) => a + Number(/ info goto .*: ok after \d+ ticks, ([0-9.]+) blocks/.exec(l)?.[1] ?? 0), 0);
    const climbs = logs.filter((l) => l.includes('climbing to one with scaffold blocks'));
    const placed = logs.filter((l) => l.includes(' info place (')).length;
    const job = logs.some((l) => /section \d+ of \d+|sections?\)/.test(l));
    say(`detour${before ? ' (before)' : ''}: ${end} (${s.toFixed(0)} s); ${job ? 'a job' : 'not a job'}; walked ${walked.toFixed(1)} blocks, ${climbs.length} climbs, ${placed} blocks placed in all; blocksdiff ${diff.diffs} of ${diff.count} ${JSON.stringify(diff.first.slice(0, 5))}`);
    say(`detour: logs ${logs.filter((l) => /climb|: ok after|unreachable after|stand|skipped|dug|scaffold block/.test(l)).slice(-12).map((l) => l.replace(/"goals":\[.*\]\}/, '...').slice(0, 220)).join(' || ')}`);
    await clearArea(b.truth, o, 34, 12);
    if (before) return;
    expect(end).toMatch(/: done, /);
    expect(climbs.length).toBeGreaterThanOrEqual(1);
    expect(diff.diffs).toBe(0);
  }, 900_000);

  // Track B28 (decision 0169): a 1-wide strip of the build 22 up (its first strip, there already), the second strip
  // beside it to place, a water bucket carried; buildWalkways off (before: from the ground, columns) and on (up on the
  // strip: walked sneaking as it builds, then the water drop)
  for (const on of [false, true]) {
    it.skipIf(!want(on ? 'walkway-on' : 'walkway-off'))(`walkway (buildWalkways ${on ? 'on' : 'off'}): a strip of 24 placed beside the strip the bot stands on 22 up`, async () => {
      const b = bot!;
      const o = { x: home.x - 64, y: F, z: home.z };
      const up = 22;
      const L = 24;
      await teleport(b, centre({ x: o.x - 6, y: F, z: o.z }));
      await clearArea(b.truth, o, 20, up + 8);
      await b.truth.ok('clearmobs', [o.x + 0.5, F, o.z + 0.5, 60]);
      await b.truth.ok('clear', [b.name]);
      await b.truth.ok('give', [b.name, 'water_bucket', 1]);
      await b.truth.ok('give', [b.name, 'stone_pickaxe', 1]);
      await b.truth.ok('give', [b.name, 'white_wool', L]);
      await b.truth.ok('give', [b.name, 'cobblestone', 64]);
      await b.truth.ok('give', [b.name, 'dirt', 16]);
      const z0 = o.z - L / 2;
      await truthLoaded(b.truth, 'fill', [o.x, F + up, z0, o.x, F + up, z0 + L - 1, 'stone']);
      const corner = { x: o.x, y: F + up, z: z0 };
      const cells: { pos: Vec3; java: string }[] = [];
      for (let k = 0; k < L; k++) {
        cells.push({ pos: { x: 0, y: 0, z: k }, java: 'stone' });
        cells.push({ pos: { x: 1, y: 0, z: k }, java: 'white_wool' });
      }
      writeFileSync(join(builds, 'walkstrip.schem'), writeSchem({ x: 2, y: 1, z: L }, cells, 3));
      const colMax0 = b.settings.get('buildColumnMax');
      b.settings.set('buildColumnMax', 30); // (a column of 22 and more: the before's way up)
      b.settings.set('buildWalkways', on);
      // (off: at the strip's foot; up on it the plan without walkways has no way down: `nothing to do`, 24 skipped)
      await teleport(b, on ? { x: o.x + 0.5, y: F + up + 1, z: z0 + 0.5 } : { x: o.x - 2.5, y: F, z: z0 + 0.5 });
      await sleep(1000);
      const from = b.said.length;
      const logFrom = b.logs.length;
      const falls = watchFalls(b);
      const t0 = Date.now();
      const label = `file walkstrip at ${corner.x} ${corner.y} ${corner.z}`;
      await b.command(`!build file walkstrip ${corner.x} ${corner.y} ${corner.z} fetch`); // (a job, as a map art is)
      const end = await until(() => ended(b, label, from) ?? b.said.slice(from).find((x) => /^build( file walkstrip|: nothing to do)/.test(x) && / done, | stopped|nothing to do/.test(x)), 900_000, 'the end line', 500).catch(async (e: unknown) => {
        say(`walkway (${on ? 'on' : 'off'}): no end line; said ${b.said.slice(from).slice(-8).join(' || ')}; logs ${b.logs.slice(logFrom).slice(-40).map((l) => l.slice(0, 240)).join(' || ')}`);
        await b.command('!build stop').catch(() => undefined);
        throw e;
      });
      await idle(b, 'the build over');
      await sleep(1500);
      const s = (Date.now() - t0) / 1000;
      const f = falls.stop();
      b.settings.set('buildWalkways', false);
      b.settings.set('buildColumnMax', colMax0);
      const expected = (q: Vec3): string => (q.y === F + up && q.z >= z0 && q.z < z0 + L ? (q.x === o.x ? 'stone' : q.x === o.x + 1 ? 'white_wool' : 'air') : 'air');
      const diff = await b.truth.blocksDiff({ x: o.x - 4, y: F, z: z0 - 4 }, { x: o.x + 5, y: F + up + 3, z: z0 + L + 3 }, expected);
      const logs = b.logs.slice(logFrom);
      const times = logs.filter((l) => l.includes('build: time ')).map((l) => l.replace(/^.*build: time /, ''));
      const walked = logs.reduce((a, l) => a + Number(/ info goto .*: ok after \d+ ticks, ([0-9.]+) blocks/.exec(l)?.[1] ?? 0), 0);
      const gotos = logs.filter((l) => / info goto .*: (ok|unreachable|timeout|corrected)/.test(l)).length;
      const walkways = logs.filter((l) => l.includes('walkway'));
      const drops = logs.filter((l) => l.includes('water drop')).length;
      const pillars = logs.filter((l) => /pillar|column/.test(l) && l.includes('info')).length;
      say(`walkway (${on ? 'on' : 'off'}): ${end} (${s.toFixed(0)} s); time ${times.join(' | ') || '?'}; ${gotos} gotos, ${walked.toFixed(1)} blocks walked; ${walkways.length} walkway lines, ${drops} water drop lines, ${pillars} pillar/column lines; falls ${f.falls} (deepest ${f.deepest.toFixed(1)}), HP lost ${f.hpLost}, deaths ${f.deaths}; blocksdiff ${diff.diffs} of ${diff.count} ${JSON.stringify(diff.first.slice(0, 5))}`);
      say(`walkway (${on ? 'on' : 'off'}): logs ${walkways.slice(0, 6).concat(logs.filter((l) => /water drop|skipped|stuck|stopped/.test(l)).slice(-6)).map((l) => l.slice(0, 220)).join(' || ')}`);
      await clearArea(b.truth, o, 20, up + 8);
      expect(end).toMatch(/: done, /);
      expect(diff.diffs).toBe(0);
      expect(f.deaths).toBe(0);
      if (on) expect(walkways.length).toBeGreaterThan(0);
    }, 1_200_000);
  }
});
