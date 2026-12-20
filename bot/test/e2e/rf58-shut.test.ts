// e2e (tag @bds), Track RF58 (Realm check 54): a start shut in, and the unreachable marks made near the body. On bds-home
// through the build harness (build-truth.ts: BUILD_BDS_PORT=19196 BUILD_BDS_CONTAINER=bds-home; flat, peaceful, the truth
// pack, the bot op'd by prepareServer), one bot in its own area, protectRadius 8 (the oak stands outside the base).
//   shut: the bot in a pocket of bedrock 30 east of home (feet and head free, nothing round it a walk or a dig gets
//     through), an oak 6 off. `!gather 4 oak` ends at once with `I am shut in at x y z: no way out without digging`;
//     `!chests scan` (3 chests south of home, read by a probe from home) walks once, marks none, says the shut words.
//     Before: the gather tried the oak over and over (the Realm: 82 times in 226 s); every container walked to and marked
//     unreachable for the hour.
//   near: the bot in a closed room of bedrock 12 east of home (7 x 7 inside), `!chests scan` says it is shut in (Track
//     RF60: by region, whatever its size) and marks none; the 3 chests south of home are marked from the room's cell as a
//     failed walk marks them, with a read of 16 glass each; the room's west wall taken away, the bot 3 west in it
//     (within MARK_MOVED of the mark's cell), `!build fill <4 glass in a row> fetch`: the fetch probes the marks again
//     before its bill, reads the chests and takes their glass; no sand. Before: the build's reprobe chose the marks by
//     the body's distance (none past 8) and the bill counted none of the glass (`!get 4 sand`). (An explicit `!chests
//     scan` probes every mark again at once, before as now: not the case looked at.)
// Env: BUILD_BDS_HOST / BUILD_BDS_PORT / BUILD_BDS_CONTAINER (build-truth.ts), RF58_ONLY=shut,near, RF58_LOG=1,
// RF58_NOTES=<file> (the notes written there too: vitest keeps a passed test's console to itself).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { homeControlOf } from '../../src/chat/commands-home.ts';
import type { Vec3 } from '../../src/connection/types.ts';
import { buildCmd, clearArea, E2E, FEET_Y, prepareServer, privateArea, sleep, startBuildBot, teleport, truthLoaded, until, type BuildBot } from './build-truth.ts';

const F = FEET_Y;
const LOG = process.env.RF58_LOG === '1';
const want = (k: string): boolean => process.env.RF58_ONLY === undefined || process.env.RF58_ONLY.split(',').includes(k);
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });

describe.skipIf(!E2E)('@bds Track RF58: a start shut in; the marks made near the body', () => {
  const area = privateArea();
  const home = { x: area.x, y: F, z: area.z };
  const tmp = mkdtempSync(join(tmpdir(), 'rf58-e2e-'));
  const notes: string[] = [];
  const say = (m: string): void => {
    notes.push(m);
    console.log(`rf58: ${m}`);
  };
  let bot: BuildBot | undefined;

  const idle = (b: BuildBot, what: string, ms = 600_000): Promise<true> => until(() => (b.processes.userProcesses().length === 0 ? true : undefined), ms, what, 500);

  /** `!chests scan` to its end line. */
  async function scan(b: BuildBot, what: string): Promise<{ end: string; said: string[]; walks: number }> {
    const from = b.said.length;
    const logFrom = b.logs.length;
    await b.command('!chests scan');
    const end = await b.reply((s) => /^chests: (read|\d+ within|scan|nothing|none)/.test(s) && !s.startsWith('chests: reading'), from, 300_000);
    await idle(b, `${what}: the scan over`).catch(() => undefined);
    const said = b.said.slice(from);
    const log = b.logs.slice(logFrom).filter((l) => l.includes('chests: ') || l.includes('goto'));
    const walks = b.logs.slice(logFrom).filter((l) => /chests: (could not open|open) /.test(l) || /goto: (unreachable|no way)/.test(l)).length;
    say(`${what}: ${said.join(' || ')}`);
    if (LOG) say(`${what}: log ${log.slice(0, 40).join(' || ')}`);
    return { end, said, walks };
  }

  beforeAll(async () => {
    await prepareServer();
    bot = await startBuildBot('Rf58', join(tmp, 'builds'), { home }, { settings: { autoUnload: false, autoMend: false, autoFly: false, buildResume: false, protectRadius: 8 } });
    await teleport(bot, centre(home));
    await clearArea(bot.truth, home, 44, 16);
    await sleep(1500);
    // 3 chests 3 south of home, a stack each
    for (let i = 0; i < 3; i++) {
      await truthLoaded(bot.truth, 'set', [home.x - 2 + 2 * i, F, home.z + 3, 'chest']);
      await sleep(300);
      await buildCmd('replaceitem', 'block', String(home.x - 2 + 2 * i), String(F), String(home.z + 3), 'slot.container', '0', 'glass', '16');
    }
    await sleep(1000);
  }, 600_000);

  afterAll(async () => {
    await bot?.stop();
    rmSync(tmp, { recursive: true, force: true });
    for (const n of notes) console.log(`rf58 note: ${n}`);
    if (process.env.RF58_NOTES) writeFileSync(process.env.RF58_NOTES, notes.map((n) => `${n}\n`).join(''));
  });

  it.skipIf(!want('shut'))('shut: a gather from a pocket of bedrock ends at once with the why; the scan from it walks once and marks none', async () => {
    const b = bot!;
    const p = { x: home.x + 30, y: F, z: home.z };
    // the oak 6 east, 2 south: 5 logs, leaves round its top
    const oak = { x: p.x + 6, z: p.z + 2 };
    await truthLoaded(b.truth, 'fill', [oak.x - 2, F + 3, oak.z - 2, oak.x + 2, F + 5, oak.z + 2, 'oak_leaves']);
    await truthLoaded(b.truth, 'fill', [oak.x, F, oak.z, oak.x, F + 4, oak.z, 'oak_log']);
    // the pocket: bedrock round the feet and head cells, under and over them
    await truthLoaded(b.truth, 'fill', [p.x - 1, F - 1, p.z - 1, p.x + 1, F + 2, p.z + 1, 'bedrock']);
    await truthLoaded(b.truth, 'fill', [p.x, F, p.z, p.x, F + 1, p.z, 'air']);
    await teleport(b, centre(p));
    await sleep(2000);
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command('!gather 4 oak');
    const end = await b.reply((s) => s.startsWith('gather') && /(failed|done|stopped|shut in)/.test(s), from, 400_000);
    const secs = (Date.now() - t0) / 1000;
    await idle(b, 'shut: the gather over').catch(() => undefined);
    const fells = b.logs.slice(logFrom).filter((l) => l.includes('fell oak tree at ')).length;
    say(`shut: gather in ${secs.toFixed(1)} s, ${fells} fell(s): ${b.said.slice(from).join(' || ')}`);
    if (LOG) say(`shut: log ${b.logs.slice(logFrom).filter((l) => /fell|gather|shut/.test(l)).slice(0, 30).join(' || ')}`);
    expect(end).toMatch(new RegExp(`I am shut in at ${p.x} ${F} ${p.z}: no way out without digging`));
    expect(fells).toBeLessThanOrEqual(1);
    expect(secs).toBeLessThan(60);
    // the scan from the pocket: the chests' probes start at home (away from it), the first walk finds the start shut in
    const lg = homeControlOf(b.task)!.logistics;
    const marked = () => lg.records().filter((r) => r.z === home.z + 3 && r.unreachable).length;
    const s = await scan(b, 'shut: scan');
    expect(s.said.join(' ')).toMatch(new RegExp(`I am shut in at ${p.x} ${F} ${p.z}: no way out without digging`));
    expect(marked()).toBe(0);
    await truthLoaded(b.truth, 'fill', [p.x - 1, F, p.z - 1, p.x + 1, F + 2, p.z + 1, 'air']);
    await truthLoaded(b.truth, 'fill', [p.x - 1, F - 1, p.z - 1, p.x + 1, F - 1, p.z + 1, 'grass_block']);
  }, 1_800_000);

  it.skipIf(!want('near'))("near: marks made from a closed room are probed again by a build's fetch from 3 off once the room is open, and the glass taken", async () => {
    const b = bot!;
    const c = { x: home.x + 12, y: F, z: home.z }; // the room's centre: 7 x 7 inside, 3 high
    await truthLoaded(b.truth, 'fill', [c.x - 4, F - 1, c.z - 4, c.x + 4, F + 3, c.z + 4, 'bedrock']);
    await truthLoaded(b.truth, 'fill', [c.x - 3, F, c.z - 3, c.x + 3, F + 2, c.z + 3, 'air']);
    await teleport(b, centre(c));
    await sleep(2000);
    const lg = homeControlOf(b.task)!.logistics;
    const chest = { x: home.x, y: F, z: home.z + 3 };
    const rec = () => lg.records().find((r) => r.x === chest.x && r.y === chest.y && r.z === chest.z);
    // (Track RF60: a closed room is a start shut in whatever its size: the scan from it marks none and says so; the marks
    // a walk from the room makes are set below as such a walk leaves them, with the chests' last read)
    const s = await scan(b, 'near: scan from the room');
    expect(s.said.join(' ')).toMatch(new RegExp(`I am shut in at ${c.x} ${F} ${c.z}: no way out without digging`));
    expect(rec()?.unreachable).toBeUndefined();
    say(`near: the chest's record: ${JSON.stringify({ unreachable: rec()?.unreachable, from: rec()?.unreachableFrom, shut: rec()?.unreachableShut })}`);
    // the west wall taken away; the bot 3 west, still in the room (within MARK_MOVED of the mark's cell)
    await truthLoaded(b.truth, 'fill', [c.x - 4, F, c.z - 3, c.x - 4, F + 2, c.z + 3, 'air']);
    await teleport(b, centre({ x: c.x - 3, y: F, z: c.z }));
    await sleep(2000);
    const hc = homeControlOf(b.task)!;
    const mem = hc.memory();
    for (let i = 0; i < 3; i++) {
      const p = { x: home.x - 2 + 2 * i, y: F, z: home.z + 3 };
      const r = mem.get(p);
      mem.set({ ...(r ?? { ...p, kind: 'chest', size: 27, free: 26, stacks: 1, room: {}, boxes: { empty: 0, full: 0 }, double: false }), contents: { glass: 16 }, readAt: Date.now() - 60_000, unreachable: 'goto: unreachable', unreachableAt: Date.now(), unreachableFrom: { x: c.x, y: F, z: c.z } });
    }
    hc.chore.pending.clear(); // (the scan left them pending: the chore would read them now the room is open)
    const row = { x: c.x - 6, z: c.z - 1 };
    const from = b.said.length;
    const logFrom = b.logs.length;
    await b.command(`!build fill ${row.x} ${F} ${row.z} ${row.x} ${F} ${row.z + 3} glass fetch`);
    const end = await b.reply((x) => /^build:? fill .*: (done|stopped|failed)/.test(x) || /^build: (fetch|nothing fetched|cannot)/.test(x), from, 300_000).catch((err: unknown) => {
      say(`near: no end: said ${b.said.slice(from).join(' || ')}`);
      say(`near: no end: log ${b.logs.slice(logFrom).slice(-40).join(' || ')}`);
      throw err;
    });
    await idle(b, 'near: the build over').catch(() => undefined);
    const steps = b.logs.slice(logFrom).filter((l) => /build: (fetch for .*: (step \d+|.*probed again)|before the bill: )/.test(l)).map((l) => l.replace(/^\S+ \w+ /, ''));
    say(`near: ${b.said.slice(from).join(' || ')}`);
    say(`near: steps ${steps.join(' || ')}`);
    say(`near: the chest's record: ${JSON.stringify({ unreachable: rec()?.unreachable, readAt: rec()?.readAt, glass: rec()?.contents.glass })}`);
    expect(steps.some((l) => /probed again: [1-3] reachable by plan/.test(l))).toBe(true); // (Track RF59: by plans)
    expect(b.said.slice(from).filter((l) => l.includes('sand'))).toEqual([]);
    expect(end).toMatch(/: done/);
    expect(rec()?.unreachable).toBeUndefined();
  }, 1_800_000);
});
