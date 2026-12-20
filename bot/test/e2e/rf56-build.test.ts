// e2e (tag @bds), Track RF56 (Realm check 53): a design moved onto flat ground sits on it, and a fetch's home chests
// after the bot was shut in. On bds-home through the build harness (build-truth.ts: BUILD_BDS_PORT=19196
// BUILD_BDS_CONTAINER=bds-home; flat, peaceful, the truth pack, the bot op'd by prepareServer), one bot in its own area.
//   seat: the Realm's starter house drawn on a hillside's low ground, asked from a step 5 high beside it
//     (bot/test/unit/fixtures/design/starter-house-hillside.json, its kept site slice with it), put into the bot's
//     designs folder and moved onto the flat ground: `!build design starter_house_west_of_oak at x F z instant yes`.
//     The reply says `on the ground`; the copy's floor is at F (on the grass); it digs nothing under the grass; the
//     build reads back every cell as planned (the bot's world model) and the dirt under the footprint is still there;
//     `!undo yes` after. Before: the copy 5 under the grass, 262 cells dug (a pit and a trench).
//   fetch: home with a chest 3 south holding 64 glass, the base's protected area round it (protectRadius 48, the
//     default: no walk digs there).
//     (a) the bot shut in a pocket of stone 5 east of home (in reach of home, no walk out): `!chests scan` leaves the
//         chest unmarked (a walk from home gets there; the scan says it failed from where the bot stands). Before:
//         marked unreachable for an hour.
//     (b) the bot shut in a pocket 12 east of home (in the home area, past AT_HOME): `!chests scan` probes from home
//         and its walk fails from the pocket: the chest is marked from the pocket's cell. The pocket taken away, the
//         bot at home: `!build fill <4 glass in a row> fetch` probes the chest again before its bill, takes the glass
//         from it, and builds: no `!get sand`. Before: the chest skipped as unreachable, `!get sand 4` planned first.
// Env: BUILD_BDS_HOST / BUILD_BDS_PORT / BUILD_BDS_CONTAINER (build-truth.ts), RF56_ONLY=seat,fetch, RF56_LOG=1 (the
// build's and the scan's log lines).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { homeControlOf } from '../../src/chat/commands-home.ts';
import type { Vec3 } from '../../src/connection/types.ts';
import { designPlaces, designSite, type DesignFile } from '../../src/skills/build/design/answer.ts';
import { loadDesign } from '../../src/skills/build/design/store.ts';
import { buildCmd, clearArea, E2E, FEET_Y, prepareServer, privateArea, sleep, startBuildBot, teleport, truthLoaded, until, type BuildBot } from './build-truth.ts';

const F = FEET_Y;
const LOG = process.env.RF56_LOG === '1';
const want = (k: string): boolean => process.env.RF56_ONLY === undefined || process.env.RF56_ONLY.split(',').includes(k);
const DUMMY_KEY = `sk-ant-api03-${'x'.repeat(93)}AA`;
const HILLSIDE = JSON.parse(readFileSync(new URL('../unit/fixtures/design/starter-house-hillside.json', import.meta.url), 'utf8')) as { design: DesignFile; site: unknown };
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
const k3 = (c: Vec3): string => `${c.x},${c.y},${c.z}`;
const bare = (n: string | undefined): string => (n ?? '?').replace(/^minecraft:/, '');

describe.skipIf(!E2E)('@bds Track RF56: a moved design on the ground; the home chests of a fetch after a trap', () => {
  const area = privateArea();
  const home = { x: area.x, y: F, z: area.z };
  const tmp = mkdtempSync(join(tmpdir(), 'rf56-e2e-'));
  const builds = join(tmp, 'builds');
  const designs = join(tmp, 'designs');
  const notes: string[] = [];
  const say = (m: string): void => {
    notes.push(m);
    console.log(`rf56: ${m}`);
  };
  let bot: BuildBot | undefined;

  const idle = (b: BuildBot, what: string): Promise<true> => until(() => (b.processes.userProcesses().length === 0 ? true : undefined), 600_000, what, 500);

  /** A pocket of stone round the cell `p` (feet and head free), the bot inside it. */
  async function pocket(b: BuildBot, p: Vec3): Promise<void> {
    await truthLoaded(b.truth, 'fill', [p.x - 1, F - 1, p.z - 1, p.x + 1, F + 2, p.z + 1, 'stone']);
    await truthLoaded(b.truth, 'fill', [p.x, F, p.z, p.x, F + 1, p.z, 'air']);
    await teleport(b, centre(p));
    await sleep(1500);
  }

  async function unpocket(b: BuildBot, p: Vec3): Promise<void> {
    await truthLoaded(b.truth, 'fill', [p.x - 1, F, p.z - 1, p.x + 1, F + 2, p.z + 1, 'air']);
    await truthLoaded(b.truth, 'fill', [p.x - 1, F - 1, p.z - 1, p.x + 1, F - 1, p.z + 1, 'grass_block']);
  }

  /** `!chests scan` to its end line. */
  async function scan(b: BuildBot, what: string): Promise<string> {
    const from = b.said.length;
    const logFrom = b.logs.length;
    await b.command('!chests scan');
    const end = await b.reply((s) => /^chests: (read|\d+ within|scan|nothing|none)/.test(s) && !s.startsWith('chests: reading'), from, 180_000);
    await idle(b, `${what}: the scan over`).catch(() => undefined);
    say(`${what}: ${b.said.slice(from).join(' || ')}`);
    if (LOG) say(`${what}: log ${b.logs.slice(logFrom).filter((l) => l.includes('chests: ')).join(' || ')}`);
    return end;
  }

  beforeAll(async () => {
    process.env.ANTHROPIC_API_KEY ??= DUMMY_KEY;
    mkdirSync(builds, { recursive: true });
    const d = HILLSIDE.design;
    mkdirSync(join(designs, 'versions', d.name), { recursive: true });
    writeFileSync(join(designs, `${d.name}.json`), JSON.stringify(d));
    writeFileSync(join(designs, 'versions', d.name, `site-${d.slice}.json`), JSON.stringify(HILLSIDE.site));
    await prepareServer();
    bot = await startBuildBot('Rf56', builds, { home }, { values: { designs }, settings: { autoUnload: false, autoMend: false, autoFly: false, buildResume: false } });
    await teleport(bot, centre(home));
    await clearArea(bot.truth, home, 40, 24);
    await sleep(1500);
  }, 600_000);

  afterAll(async () => {
    await bot?.stop();
    rmSync(tmp, { recursive: true, force: true });
    for (const n of notes) console.log(`rf56 note: ${n}`);
  });

  it.skipIf(!want('seat'))('seat: the hillside house moved onto the flat ground sits on the grass, nothing dug under it', async () => {
    const b = bot!;
    const name = HILLSIDE.design.name;
    const to = { x: home.x - 20, y: F, z: home.z };
    await teleport(b, centre({ x: to.x + 12, y: F, z: to.z + 12 }));
    await sleep(1500);
    const from = b.said.length;
    const logFrom = b.logs.length;
    await b.command(`!build design ${name} at ${to.x} ${to.y} ${to.z} instant yes`);
    const end = await b.reply((s) => /^build: (preset|design|file) .*: (done|built|failed|stopped|\d+ of)/.test(s) || s.startsWith('build: cannot') || s.startsWith('design: '), from, 1_800_000);
    await idle(b, 'seat: the job over').catch(() => undefined);
    say(`seat: ${b.said.slice(from).join(' || ')}`);
    if (LOG) say(`seat: log ${b.logs.slice(logFrom).filter((l) => /design|build: /.test(l)).slice(0, 40).join(' || ')}`);
    const moved = b.said.slice(from).find((x) => x.startsWith(`design ${name}_at_`) || x.startsWith(`design ${name.slice(0, 20)}`));
    expect(moved).toMatch(/moved to .*: on the ground, \d+ columns of ground fitted/);
    expect(end).toMatch(/: done/);
    const copyName = /^design ([a-z0-9_]+)/.exec(moved!)![1]!;
    const copy = loadDesign(designs, copyName)!;
    // its floor on the grass: the lowest layer at the feet level (the old rule: 5 under it)
    expect(copy.at[1]).toBe(F);
    expect(copy.digs.filter(([, y]) => y < F - 1)).toEqual([]);
    // read back by the bot's world model: every cell as planned, the dirt under the footprint still there
    const w = b.built.mobility!.world;
    const wanted = new Map<string, string>();
    for (const [x, y, z] of copy.digs) wanted.set(k3({ x, y, z }), 'air');
    for (const p of [...designSite(copy), ...designPlaces(copy)]) wanted.set(k3(p.pos), bare(p.name));
    let wrong = 0;
    const firsts: string[] = [];
    for (const [k, n] of wanted) {
      const [x, y, z] = k.split(',').map(Number) as [number, number, number];
      const got = bare(w.blockAt({ x, y, z })?.name);
      const ok = got === n || (n === 'air' && /^(air|cave_air|short_grass|tall_grass)$/.test(got)) || (n.endsWith('door') && got === n);
      if (!ok) {
        wrong++;
        if (firsts.length < 5) firsts.push(`${k} ${got} (want ${n})`);
      }
    }
    say(`seat: ${wanted.size} cells read, ${wrong} not as planned${firsts.length ? `: ${firsts.join(', ')}` : ''}`);
    expect(wrong).toBe(0);
    const under = designPlaces(copy).filter((p) => p.pos.y === copy.at[1]).map((p) => bare(w.blockAt({ ...p.pos, y: F - 2 })?.name));
    expect(under.filter((n) => n !== 'dirt')).toEqual([]);
    const uFrom = b.said.length;
    await b.command('!undo yes');
    const u = await b.reply((s) => /^undo: (put back|failed|\d+ of)/.test(s), uFrom, 1_800_000);
    say(`seat: ${u}`);
    expect(u).toMatch(/^undo: put back/);
  }, 3_600_000);

  it.skipIf(!want('fetch'))('fetch: a scan from a pocket marks nothing a walk from home reaches; a mark from elsewhere is probed again before the bill', async () => {
    const b = bot!;
    const chest = { x: home.x, y: F, z: home.z + 3 };
    await truthLoaded(b.truth, 'set', [chest.x, chest.y, chest.z, 'chest']);
    await sleep(500);
    await buildCmd('replaceitem', 'block', String(chest.x), String(chest.y), String(chest.z), 'slot.container', '0', 'glass', '64');
    const lg = homeControlOf(b.task)!.logistics;
    const rec = () => lg.records().find((r) => r.x === chest.x && r.y === chest.y && r.z === chest.z);
    // (a) shut in 5 east of home: nothing marked
    const p1 = { x: home.x + 5, y: F, z: home.z };
    await pocket(b, p1);
    await scan(b, 'fetch (a)');
    say(`fetch (a): the chest's record: ${JSON.stringify({ unreachable: rec()?.unreachable, from: rec()?.unreachableFrom, readAt: rec()?.readAt })}`);
    expect(rec()?.unreachable).toBeUndefined();
    await unpocket(b, p1);
    // (b) shut in 12 east: marked from there
    const p2 = { x: home.x + 12, y: F, z: home.z };
    await pocket(b, p2);
    await scan(b, 'fetch (b) scan');
    say(`fetch (b): the chest's record: ${JSON.stringify({ unreachable: rec()?.unreachable, from: rec()?.unreachableFrom })}`);
    expect(rec()?.unreachable).toBeDefined();
    expect(rec()?.unreachableFrom).toEqual({ x: p2.x, y: F, z: p2.z });
    await unpocket(b, p2);
    await teleport(b, centre(home));
    await sleep(1500);
    // 4 glass in a row 6 north of home
    const row = { x: home.x - 2, z: home.z - 6 };
    const from = b.said.length;
    const logFrom = b.logs.length;
    await b.command(`!build fill ${row.x} ${F} ${row.z} ${row.x + 3} ${F} ${row.z} glass fetch`);
    const end = await b.reply((s) => /^build:? fill .*: (done|stopped|failed)/.test(s) || /^build: (fetch|nothing fetched|cannot)/.test(s), from, 300_000).catch((err: unknown) => {
      say(`fetch (b) no end: said ${b.said.slice(from).join(' || ')}`);
      say(`fetch (b) no end: processes ${b.processes.userProcesses().map((p) => `${p.name}${p.done ? ' (done)' : ''}`).join(', ')}`);
      say(`fetch (b) no end: log ${b.logs.slice(logFrom).slice(-60).join(' || ')}`);
      throw err;
    });
    await idle(b, 'fetch (b): the build over').catch(() => undefined);
    const steps = b.logs.slice(logFrom).filter((l) => /build: (fetch for .*: (step \d+|.*probed again)|before the bill: .*probed again)/.test(l)).map((l) => l.replace(/^\S+ \w+ /, ''));
    say(`fetch (b): ${b.said.slice(from).join(' || ')}`);
    say(`fetch (b): steps ${steps.join(' || ')}`);
    // (the fetch's own probe reads it, or the home chore did at an idle moment at home before: the mark from elsewhere is
    // tried again by either; before, both skipped it for the hour)
    say(`fetch (b): read by ${steps.some((l) => l.includes('marked unreachable from elsewhere probed again: 1 read')) ? "the fetch's probe" : 'the home chore before the fetch'}`);
    expect(steps.filter((l) => /!get sand|smelt sand|!furnace/.test(l))).toEqual([]);
    // (the fetch's first line names what it takes, not sand: the bill came after the probe; before RF56's last change the
    // bill was made first and said `!get 4 sand ... smelt 4 sand -> glass`, then a `!furnace` step ran for nothing)
    expect(b.said.slice(from).filter((l) => l.includes('sand'))).toEqual([]);
    expect(end).toMatch(/: done/);
    expect(rec()?.unreachable).toBeUndefined();
  }, 1_800_000);
});
