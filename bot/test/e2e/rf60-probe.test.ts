// e2e (tag @bds), Track RF60 (Realm check 56). On bds-home through the build harness (build-truth.ts:
// BUILD_BDS_PORT=19196 BUILD_BDS_CONTAINER=bds-home; flat, peaceful, the truth pack, the bot op'd by prepareServer), one
// bot in its own area, protectRadius 8.
//   probe: a sand chest 3 south of home and a glass chest 6 south, both read and then marked unreachable from a cell 30
//     off (as a walk from a pit leaves them), a furnace by home holding 1 coal that is not the bot's, 8 coal and a
//     furnace carried, a third chest of 4 sand by home never marked. (This layout passes on c2ecfb1b as well: a take
//     from home is no get, so the bill's inputs hold no sand and the old nearest-first pass reached the glass chest too;
//     the order itself is checked in bot/test/unit/rf60.test.ts with the Realm's marks.) `!build fill <4
//     glass in a row> fetch` from home: the reprobe asks the glass chest (the block itself) and the fetch takes 4 glass;
//     no sand, no smelt. (On the Realm the reprobe went nearest-first, the sand chest met the inputs and the glass
//     chest stayed marked: the fetch planned a smelt.)
//   busy: the glass chest emptied; the bot carries 32 cobblestone, 2 coal, a crafting table and a stone pickaxe. `!build fill <2 glass>
//     fetch`: 2 sand from home, the smelt finds the furnace by home holding another's coal, sets its own down (crafted),
//     smelts the sand there and picks it up; the build ends done; the other furnace keeps its coal. Before: `!smelt sand
//     2 changed nothing (furnace busy)`, refused.
//   room: the bot in a closed room of bedrock 12 east of home, 7 x 7 inside and 2 high (49 places to stand), the glass
//     chest refilled. `!get glass 2` ends `I am shut in at x y z ...` with no `!mine sand`; `!chests scan` walks at most
//     once and marks none, saying the shut words. Before: the room over RF58's 32 places was no shut start: the get fell
//     to `!mine sand 2`, the scan walked to every container.
// Env: BUILD_BDS_HOST / BUILD_BDS_PORT / BUILD_BDS_CONTAINER (build-truth.ts), RF60_ONLY=probe,busy,room, RF60_LOG=1,
// RF60_NOTES=<file> (the notes written there too: vitest keeps a passed test's console to itself).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { homeControlOf } from '../../src/chat/commands-home.ts';
import type { Vec3 } from '../../src/connection/types.ts';
import { buildCmd, clearArea, E2E, FEET_Y, prepareServer, privateArea, sleep, startBuildBot, teleport, truthLoaded, until, type BuildBot } from './build-truth.ts';

const F = FEET_Y;
const LOG = process.env.RF60_LOG === '1';
const want = (k: string): boolean => process.env.RF60_ONLY === undefined || process.env.RF60_ONLY.split(',').includes(k);
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });

describe.skipIf(!E2E)("@bds Track RF60: the build's probe of the block's own chest, a busy furnace, a room shut in", () => {
  const area = privateArea();
  const home = { x: area.x, y: F, z: area.z };
  const SAND = { x: home.x + 2, y: F, z: home.z + 3 };
  const GLASS = { x: home.x + 2, y: F, z: home.z + 6 };
  const NEAR = { x: home.x - 2, y: F, z: home.z + 3 }; // a chest of 4 sand never marked: the bill's way to glass is a take and a smelt
  const OTHER = { x: home.x - 3, y: F, z: home.z }; // someone else's furnace, 1 coal in it
  const ROW = { x: home.x - 8, z: home.z - 4 }; // the build's row of glass (east), outside the chests' cells
  const tmp = mkdtempSync(join(tmpdir(), 'rf60-e2e-'));
  const notes: string[] = [];
  const say = (m: string): void => {
    notes.push(m);
    console.log(`rf60: ${m}`);
  };
  let bot: BuildBot | undefined;

  const idle = (b: BuildBot, what: string, ms = 600_000): Promise<true> => until(() => (b.processes.userProcesses().length === 0 ? true : undefined), ms, what, 500);
  const fill = (p: Vec3, item: string, n: number): Promise<void> => buildCmd('replaceitem', 'block', String(p.x), String(p.y), String(p.z), 'slot.container', '0', item, String(n));
  const empty = (p: Vec3): Promise<unknown> => truthLoaded(bot!.truth, 'container', [p.x, p.y, p.z, 'clear']);
  /** the chest records marked unreachable from a cell 30 off, as a walk from a pit leaves them (their last read kept). */
  const markAway = (b: BuildBot, ps: readonly Vec3[]): void => {
    const mem = homeControlOf(b.task)!.memory();
    for (const p of ps) {
      const r = mem.get(p);
      if (r) mem.set({ ...r, unreachable: 'goto: unreachable', unreachableAt: Date.now(), unreachableFrom: { x: home.x + 30, y: F, z: home.z } });
    }
  };
  const rec = (b: BuildBot, p: Vec3) => homeControlOf(b.task)!.memory().get(p);

  /** a `!build fill` of glass along ROW, `n` long, with fetch: its lines, its fetch steps and its end. */
  async function buildGlass(b: BuildBot, what: string, n: number): Promise<{ end: string; said: string[]; steps: string[] }> {
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command(`!build fill ${ROW.x} ${F} ${ROW.z} ${ROW.x + n - 1} ${F} ${ROW.z} glass fetch`);
    const end = await b.reply((x) => /^build:? fill .*: (done|stopped|failed)/.test(x) || /^build: (fetch|nothing fetched|cannot|still short)/.test(x) || x.includes('refused'), from, 400_000).catch((err: unknown) => {
      say(`${what}: no end: said ${b.said.slice(from).join(' || ')}`);
      say(`${what}: no end: log ${b.logs.slice(logFrom).slice(-40).join(' || ')}`);
      throw err;
    });
    await idle(b, `${what}: the build over`).catch(() => undefined);
    const steps = b.logs.slice(logFrom).filter((l) => /build: (fetch for .*: step \d+|before the bill: )|smelt: |cook: .*not mine|smelter: (placed|picked)/.test(l)).map((l) => l.replace(/^\S+ \w+ /, ''));
    const said = b.said.slice(from);
    say(`${what}: ${((Date.now() - t0) / 1000).toFixed(1)} s: ${said.join(' || ')}`);
    say(`${what}: steps ${steps.join(' || ')}`);
    if (LOG) say(`${what}: log ${b.logs.slice(logFrom).filter((l) => /build|chests|smelt|cook|bring|take/.test(l)).slice(0, 60).join(' || ')}`);
    return { end, said, steps };
  }

  beforeAll(async () => {
    await prepareServer();
    bot = await startBuildBot('Rf60', join(tmp, 'builds'), { home }, { settings: { autoUnload: false, autoMend: false, autoFly: false, buildResume: false, protectRadius: 8 } });
    await teleport(bot, centre(home));
    await clearArea(bot.truth, home, 44, 16);
    await sleep(1500);
    for (const p of [SAND, GLASS, NEAR]) {
      await truthLoaded(bot.truth, 'set', [p.x, p.y, p.z, 'chest']);
      await sleep(300);
    }
    await fill(SAND, 'sand', 64);
    await fill(GLASS, 'glass', 64);
    await fill(NEAR, 'sand', 4);
    await truthLoaded(bot.truth, 'set', [OTHER.x, OTHER.y, OTHER.z, 'furnace']);
    await sleep(300);
    await buildCmd('replaceitem', 'block', String(OTHER.x), String(OTHER.y), String(OTHER.z), 'slot.container', '1', 'coal', '1');
    await sleep(1000);
  }, 600_000);

  afterAll(async () => {
    await bot?.stop();
    rmSync(tmp, { recursive: true, force: true });
    for (const n of notes) console.log(`rf60 note: ${n}`);
    if (process.env.RF60_NOTES) writeFileSync(process.env.RF60_NOTES, notes.map((n) => `${n}\n`).join(''));
  });

  it.skipIf(!want('probe'))('probe: the marked glass chest is probed though the marked sand chest is nearer; the fetch takes glass, no sand, no smelt', async () => {
    const b = bot!;
    await b.truth.ok('clear', [b.name]);
    // the fuel and a furnace carried (the Realm bot's kit): the sand alone meets the bill's inputs
    for (const [item, n] of [['coal', 8], ['furnace', 1]] as const) await b.truth.ok('give', [b.name, item, n]);
    await teleport(b, centre(home));
    await sleep(1500);
    await homeControlOf(b.task)!.logistics.scan(() => false, { force: true, only: [SAND, GLASS, NEAR] });
    markAway(b, [SAND, GLASS]);
    say(`probe: marks ${JSON.stringify([SAND, GLASS].map((p) => ({ unreachable: rec(b, p)?.unreachable, glass: rec(b, p)?.contents.glass, sand: rec(b, p)?.contents.sand })))}`);
    const r = await buildGlass(b, 'probe', 4);
    expect(r.end).toMatch(/: done/);
    const glass = await truthLoaded<{ counts?: Record<string, number> }>(b.truth, 'container', [GLASS.x, GLASS.y, GLASS.z]).catch(() => undefined);
    say(`probe: the glass chest holds ${JSON.stringify(glass?.counts)}`);
    expect(glass?.counts?.['minecraft:glass'] ?? glass?.counts?.glass ?? 64).toBeLessThanOrEqual(60);
    expect(r.said.filter((l) => /sand|smelt/.test(l))).toEqual([]);
    expect(rec(b, GLASS)?.unreachable).toBeUndefined();
    await truthLoaded(b.truth, 'fill', [ROW.x, F, ROW.z, ROW.x + 3, F, ROW.z, 'air']);
  }, 1_800_000);

  it.skipIf(!want('busy'))("busy: the furnace by home holds another's coal: the smelt sets its own down, the build ends done, the coal stays", async () => {
    const b = bot!;
    await empty(GLASS);
    await b.truth.ok('clear', [b.name]);
    for (const [item, n] of [['cobblestone', 32], ['coal', 2], ['stone_pickaxe', 1], ['crafting_table', 1]] as const) await b.truth.ok('give', [b.name, item, n]);
    await teleport(b, centre(home));
    await sleep(1500);
    await homeControlOf(b.task)!.logistics.scan(() => false, { force: true, only: [SAND, GLASS, NEAR] });
    const r = await buildGlass(b, 'busy', 2);
    const other = await truthLoaded<{ counts?: Record<string, number> }>(b.truth, 'container', [OTHER.x, OTHER.y, OTHER.z]).catch(() => undefined);
    say(`busy: the other furnace holds ${JSON.stringify(other?.counts)}`);
    expect(r.end).toMatch(/: done/);
    expect(r.said.filter((l) => /furnace busy|hold things that are not mine/.test(l))).toEqual([]);
    expect(r.steps.some((l) => l.includes('smelter: placed furnace at '))).toBe(true);
    expect(other?.counts?.['minecraft:coal'] ?? other?.counts?.coal ?? 0).toBe(1);
    await truthLoaded(b.truth, 'fill', [ROW.x, F, ROW.z, ROW.x + 1, F, ROW.z, 'air']);
  }, 1_800_000);

  it.skipIf(!want('room'))('room: from a closed 7x7x2 room `!get glass 2` says shut in (no `!mine sand`); the scan walks at most once and marks none', async () => {
    const b = bot!;
    await fill(GLASS, 'glass', 16);
    await b.truth.ok('clear', [b.name]);
    await teleport(b, centre(home));
    await sleep(1500);
    await homeControlOf(b.task)!.logistics.scan(() => false, { force: true, only: [SAND, GLASS, NEAR] });
    const c = { x: home.x + 12, y: F, z: home.z };
    await truthLoaded(b.truth, 'fill', [c.x - 4, F - 1, c.z - 4, c.x + 4, F + 2, c.z + 4, 'bedrock']);
    await truthLoaded(b.truth, 'fill', [c.x - 3, F, c.z - 3, c.x + 3, F + 1, c.z + 3, 'air']);
    await teleport(b, centre(c));
    await sleep(2000);
    let from = b.said.length;
    let logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command('!get glass 2');
    const end = await b.reply((s) => s.startsWith("get glass") || s.includes('shut in') || /^(got|mined|mine:)/.test(s), from, 300_000).catch(() => '(no end line)');
    await idle(b, 'room: the get over').catch(() => undefined);
    const said = b.said.slice(from);
    say(`room: get in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${said.join(' || ')}`);
    if (LOG) say(`room: log ${b.logs.slice(logFrom).filter((l) => /get|bring|take|mine|shut|goto: (unreachable|no way)/.test(l)).slice(0, 40).join(' || ')}`);
    expect(end).toMatch(new RegExp(`I am shut in at ${c.x} ${F} ${c.z}: no way out without digging`));
    expect(said.filter((l) => /!mine|mine sand/.test(l))).toEqual([]);
    // the scan from the room
    from = b.said.length;
    logFrom = b.logs.length;
    await b.command('!chests scan');
    const sEnd = await b.reply((s) => /^chests: (read|\d+ within|scan|nothing|none)/.test(s) && !s.startsWith('chests: reading'), from, 300_000);
    await idle(b, 'room: the scan over').catch(() => undefined);
    const walks = b.logs.slice(logFrom).filter((l) => /goto \{.*: unreachable after/.test(l)).length;
    const marked = [SAND, GLASS].filter((p) => rec(b, p)?.unreachable).length;
    say(`room: scan ${walks} walk(s), ${marked} marked: ${b.said.slice(from).join(' || ')}`);
    expect(sEnd).toMatch(new RegExp(`I am shut in at ${c.x} ${F} ${c.z}: no way out without digging`));
    expect(walks).toBeLessThanOrEqual(1);
    expect(marked).toBe(0);
    await truthLoaded(b.truth, 'fill', [c.x - 4, F - 1, c.z - 4, c.x + 4, F + 2, c.z + 4, 'air']);
    await truthLoaded(b.truth, 'fill', [c.x - 4, F - 1, c.z - 4, c.x + 4, F - 1, c.z + 4, 'grass_block']);
  }, 1_800_000);
});
