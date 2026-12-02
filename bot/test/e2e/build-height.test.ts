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
//   BUILD_HEIGHT=1        run it (with BDS_E2E=1)
//   BUILD_HEIGHT_ONLY     a regular expression of the cases to run (strip|drop|scaffold)
//   BUILD_HEIGHT_OUT      a file the summary lines are appended to
// Env: BUILD_BDS_HOST / BUILD_BDS_PORT / BUILD_BDS_CONTAINER (build-truth.ts), BUILD_VERBOSE=1, BUILD_LOG_FILE.
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/connection/types.ts';
import { isShulkerBox, shulkerContents } from '../../src/skills/container/chest.ts';
import { buildCmd, clearArea, E2E, FEET_Y, prepareServer, privateArea, sleep, startBuildBot, teleport, truthLoaded, until, type BuildBot } from './build-truth.ts';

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
});
