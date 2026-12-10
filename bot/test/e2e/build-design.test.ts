// e2e (tag @bds), docs/build.md "Design", docs/dev/design.md, decision 0170: a design made by `!design` on the real
// world's site (the model's answer replayed from a recording of a real call, or written here for a preset: no call
// leaves the test) and built by the real builder with `!build design <name>`: its dug cells, its site work, then its
// structure; and the presets that stand on level ground built with `!build preset <name>`. Each is read back cell by
// cell against the design (truth:blocksdiff). On a flat, peaceful server with the truth pack (bds-build).
//   house    `!design at ... <the recording's words>`: the recorded flat-house answer (bot/test/unit/fixtures/design), or
//            BUILD_DESIGN_HOUSE's recording (decision 0170 addendum 5: a medium design drawn as a program)
//   cellar   a stone hill made with /fill; the underground_house preset dug into it, a stairway from its door up
//   bridge   a gap cut in the flat world; the bridge_segment preset in copies from bank to bank
//   bridgecmd  decision 0170 addendum 2: `!design bridge` across a gap 20 wide with water 2 deep in it, to a bank 3
//            higher (no call: the plan drawn by the bot, no pillar in the water), built by `!build design`, read back,
//            then walked end to end by `!goto` (the bot's feet sampled: never down in the gap); the bot starts on the
//            first end's bank (BUILD_DESIGN_BRIDGE_DRY=1: the gap dry with a ramp out of it, its pillars built)
//   presets  every level preset with `!build preset <name> x y z`, one after the other (BUILD_DESIGN_PRESETS: a
//            regular expression of the names)
//   change   decision 0170 addendum: the recorded change rounds (bot/test/unit/fixtures/design/change-rounds.json): the
//            starter house copied with a porch (v1), a chimney added (v2) and built; the porch removed (v3) and built
//            over v2: the porch's blocks taken down, the house read back as v3 and the porch's cells as air
//   swap     Track DG6: the recorded flat house designed, then its oak stairs taken away and spruce stairs carried;
//            `!design swap <name> stored` (no call) makes v2 with the spruce stairs, `!build design` (no `fetch`) builds
//            it, read back
//   live     one real call (only with BUILD_DESIGN_RELAY): `!design` for a grass slope made with /fill, the design
//            placed by commands (truth:set and truth:setblock with its states: its digs, its site work, its structure)
//            and read back; it shows the site read off a real server, the model's answer and the checks together
//   BUILD_DESIGN=1         run it (with BDS_E2E=1)
//   BUILD_DESIGN_ONLY      a regular expression of the cases (house|cellar|bridge|bridgecmd|presets|change|swap|live)
//   BUILD_DESIGN_RELAY     a shell command that sends one request to the Claude API from a machine holding the key and
//                          prints the answer: stdin {"url","headers","body"} (its x-api-key a dummy the relay replaces),
//                          stdout {"status","contentType","body"}; the key never comes to this machine
//   BUILD_DESIGN_OUT       a file the summary lines are appended to
//   BUILD_DESIGN_HOUSE     the house case's recording instead of flat-house.json: a JSON file { words, rounds, need }
//   BUILD_DESIGN_BRIDGE_DRY=1  bridgecmd over a dry gap (pillars built down in it) instead of water
//   BUILD_DESIGN_END_MS    how long a build waits for its end line (default 2 400 000)
// Env: BUILD_BDS_HOST / BUILD_BDS_PORT / BUILD_BDS_CONTAINER (build-truth.ts), BUILD_VERBOSE=1, BUILD_LOG_FILE.
import { spawn } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/connection/types.ts';
import { designPlaces, designSite, type DesignFile } from '../../src/skills/build/design/answer.ts';
import { designCells } from '../../src/skills/build/design/versions.ts';
import { DESIGN_FETCH_KEY } from '../../src/skills/build/design/config.ts';
import { doorFront, presetStructure, shippedPresets } from '../../src/skills/build/design/presets.ts';
import { sitePlanFor, siteSpot } from '../../src/skills/build/design/site.ts';
import { loadDesign } from '../../src/skills/build/design/store.ts';
import { placeStructure } from '../../src/skills/build/formats/index.ts';
import { readLayers } from '../../src/skills/build/formats/layers.ts';
import { itemsUsed, resolveBlocks } from '../../src/skills/build/states.ts';
import { cellFill } from '../../src/skills/build/plan.ts';
import { billNeeds } from '../../src/skills/build/bill.ts';
import type { BuildBlock, Cell } from '../../src/skills/build/types.ts';
import { clearArea, E2E, FEET_Y, prepareServer, privateArea, sleep, startBuildBot, teleport, truthLoaded, until, type BuildBot, type Diff } from './build-truth.ts';

const F = FEET_Y;
const RUN = E2E && process.env.BUILD_DESIGN === '1';
const ONLY = process.env.BUILD_DESIGN_ONLY ? new RegExp(process.env.BUILD_DESIGN_ONLY) : undefined;
const want = (c: string): boolean => !ONLY || ONLY.test(c);
const PRESET_ONLY = process.env.BUILD_DESIGN_PRESETS ? new RegExp(process.env.BUILD_DESIGN_PRESETS) : undefined;
const OUT = process.env.BUILD_DESIGN_OUT;
const END_MS = Number(process.env.BUILD_DESIGN_END_MS ?? 2_400_000);
const RELAY = process.env.BUILD_DESIGN_RELAY;
const DRY = process.env.BUILD_DESIGN_BRIDGE_DRY === '1';
/** A key of the right shape for the command's check: the fetch is the test's own, nothing is sent anywhere. */
const DUMMY_KEY = `sk-ant-api03-${'x'.repeat(93)}AA`;
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
const k3 = (c: Cell): string => `${c.x},${c.y},${c.z}`;
const DIR: Record<string, [number, number]> = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };

/** An answer's stream as the API sends it (one text block, end_turn). */
function answerSse(text: string): string {
  const ev = (e: string, d: unknown) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`;
  return [
    ev('message_start', { type: 'message_start', message: { model: 'claude-fable-5-2', usage: { input_tokens: 400, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }),
    ev('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
    ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }),
    ev('content_block_stop', { type: 'content_block_stop', index: 0 }),
    ev('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2000 } }),
    ev('message_stop', { type: 'message_stop' }),
  ].join('');
}

describe.skipIf(!RUN)('@bds build: designs and presets built by the builder and read back (decision 0170)', () => {
  const area = privateArea();
  const notes: string[] = [];
  const builds = RUN ? mkdtempSync(join(tmpdir(), 'bedrockbot-builds-')) : '';
  const designs = RUN ? mkdtempSync(join(tmpdir(), 'bedrockbot-designs-')) : '';
  /** The answers the next `!design` calls get, in order. */
  const queue: string[] = [];
  /** The live case: the next calls go through the relay (a real call on the machine that holds the key). */
  let relayed = false;
  const relayFetch = (url: string | URL, init?: RequestInit): Promise<Response> =>
    new Promise<string>((resolve, reject) => {
      const c = spawn(RELAY!, { shell: true });
      let out = '';
      c.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')));
      c.stderr.on('data', (d: Buffer) => say(`relay: ${d.toString('utf8').trim()}`));
      c.on('error', reject);
      c.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`relay exit ${code}`))));
      c.stdin.end(JSON.stringify({ url: String(url), headers: init?.headers, body: init?.body }));
    }).then((out) => {
      const r = JSON.parse(out) as { status: number; contentType: string; body: string };
      return new Response(r.body, { status: r.status, headers: { 'content-type': r.contentType } });
    });
  let fetches = 0;
  const fetchFake = ((url: string | URL, init?: RequestInit) => {
    fetches++;
    if (relayed) return relayFetch(url, init);
    const body = queue.shift();
    if (body === undefined) return Promise.resolve(new Response(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'no recorded answer left' } }), { status: 500 }));
    return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
  }) as typeof fetch;
  let bot: BuildBot | undefined;
  const home = { x: area.x, y: F, z: area.z };
  const say = (l: string): void => {
    notes.push(l);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${l}\n`);
  };
  const idle = (b: BuildBot, what: string): Promise<true> => until(() => (b.processes.userProcesses().length === 0 ? true : undefined), 180_000, what, 500);

  /** Give the items (and 8 more of each) and the tools for the digs. */
  async function giveItems(b: BuildBot, need: Readonly<Record<string, number>>): Promise<void> {
    for (const [item, n] of Object.entries(need)) await b.truth.ok('give', [b.name, item, n + 8]);
    for (const t of ['netherite_pickaxe', 'netherite_shovel', 'netherite_axe']) await b.truth.ok('give', [b.name, t, 1]);
    await sleep(1500);
  }

  /** What a list of blocks takes, by item (the bill's need). */
  function needOf(blocks: readonly BuildBlock[]): Record<string, number> {
    const materials: Record<string, number> = {};
    for (const c of resolveBlocks(blocks).cells) for (const [item, n] of itemsUsed(c.placement)) materials[item] = (materials[item] ?? 0) + n;
    return Object.fromEntries(billNeeds(materials));
  }

  /** Every cell of a design against the world: its structure's and site work's blocks, its dug cells air (and `also`). */
  async function readBack(b: BuildBot, d: DesignFile, what: string, also: ReadonlyMap<string, string> = new Map()): Promise<{ diffs: number; count: number }> {
    const want = new Map<string, string>(also);
    for (const [x, y, z] of d.digs) want.set(`${x},${y},${z}`, 'air');
    const blocks = [...designSite(d), ...designPlaces(d)];
    for (const p of blocks) want.set(k3(p.pos), p.name);
    // a door's upper half is the door too
    for (const p of blocks) if (p.name.endsWith('door') && !p.name.endsWith('trapdoor')) want.set(k3({ ...p.pos, y: p.pos.y + 1 }), p.name);
    const cells = [...want.keys()].map((k) => k.split(',').map(Number) as [number, number, number]);
    const min = { x: Math.min(...cells.map((c) => c[0])), y: Math.min(...cells.map((c) => c[1])), z: Math.min(...cells.map((c) => c[2])) };
    const max = { x: Math.max(...cells.map((c) => c[0])), y: Math.max(...cells.map((c) => c[1])), z: Math.max(...cells.map((c) => c[2])) };
    // a layer at a time, as many rows as keep the command short (palette and runs within about 1 200 characters)
    const exp = (x: number, y: number, z: number): string => want.get(`${x},${y},${z}`) ?? '*';
    let diffs = 0;
    const first: Diff['first'] = [];
    for (let y = min.y; y <= max.y; y++) {
      for (let z = min.z; z <= max.z; ) {
        let z2 = z;
        const palette = new Set<string>();
        let runs = 0;
        for (;;) {
          let prev = '';
          for (let x = min.x; x <= max.x; x++) {
            const e = exp(x, y, z2);
            palette.add(e);
            if (e !== prev) runs++;
            prev = e;
          }
          if (z2 >= max.z || [...palette].join(',').length + runs * 7 > 1200) break;
          z2++;
        }
        const d = await b.truth.blocksDiff({ x: min.x, y, z }, { x: max.x, y, z: z2 }, (c) => exp(c.x, c.y, c.z));
        diffs += d.diffs;
        if (first.length < 12) first.push(...d.first.slice(0, 12 - first.length));
        z = z2 + 1;
      }
    }
    say(`${what}: read back ${want.size - diffs} of ${want.size} cells as designed; ${diffs} differ ${JSON.stringify(first)}`);
    return { diffs, count: want.size };
  }

  /**
   * `!design at <feet> <words>` with the answers queued, then `!build design <name>` to its last part's end line. The
   * items are carried before the design (its checks count them as carried, nothing to fetch or get).
   */
  async function designAndBuild(b: BuildBot, what: string, feet: Vec3, words: string, answers: string[], need: Readonly<Record<string, number>>): Promise<DesignFile> {
    await giveItems(b, need);
    say(`${what}: given ${JSON.stringify(need)}`);
    queue.length = 0;
    queue.push(...answers);
    const from = b.said.length;
    await b.command(`!design at ${feet.x} ${feet.y} ${feet.z} ${words}`);
    const line = await b.reply((s) => /^design [a-z0-9_]+( \(preset [^)]*\))?: /.test(s) || s.startsWith('design: '), from, 120_000);
    say(`${what}: ${b.said.slice(from).join(' || ')}`);
    const name = /^design ([a-z0-9_]+)/.exec(line)?.[1];
    expect(name, line).toBeTruthy();
    const d = loadDesign(designs, name!)!;
    expect(d).toBeTruthy();
    say(`${what}: ${d.preset ? `preset ${d.preset}${d.repeat ? ` x${d.repeat}` : ''}` : 'its own structure'}, ${d.blocks} blocks, ${d.siteBlocks} of site work, ${d.digs.length} dug, at ${d.at.join(' ')} turned ${d.rotation}`);
    await buildDesign(b, what, d);
    return d;
  }

  /** `!build materials design <name>`, then `!build design <name>` to its last part's end line (done). */
  async function buildDesign(b: BuildBot, what: string, d: DesignFile): Promise<void> {
    // its materials: the structure's, at its place
    const mFrom = b.said.length;
    await b.command(`!build materials design ${d.name}`);
    const m = await b.reply((x) => x.startsWith('materials for') || x.startsWith('bill for') || x.startsWith('build'), mFrom, 120_000);
    await sleep(1000);
    say(`${what}: materials ${b.said.slice(mFrom).join(' || ')}`);
    expect(m).not.toMatch(/^build: /);
    const bFrom = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command(`!build design ${d.name}`);
    const fileLabel = `build file ${d.name} at ${d.at[0]} ${d.at[1]} ${d.at[2]}`;
    // (a structure with every block there already ends with the design's own done line: a version that only took blocks away)
    const end = await until(() => b.said.slice(bFrom).find((s) => (s.startsWith(fileLabel) && /: (done|stopped|failed)/.test(s)) || s.startsWith('build: ') || s.endsWith('tries again') || /^build design .*: (stopped|failed)/.test(s) || s.startsWith(`build design ${d.name}: done`)), END_MS, `${what}: the end line`, 1000).catch((e: unknown) => {
      say(`${what}: no end line; replies ${b.said.slice(bFrom).join(' || ')}`);
      say(`${what}: logs ${b.logs.slice(logFrom).filter((l) => /build|design/.test(l)).slice(-40).join(' || ')}`);
      throw e;
    });
    await idle(b, `${what}: the build over`).catch(() => undefined);
    say(`${what}: ${Math.round((Date.now() - t0) / 1000)} s; replies ${b.said.slice(bFrom).join(' || ')}`);
    say(`${what}: parts ${b.logs.slice(logFrom).filter((l) => /build: (design|preset) |\[dig out\]: |\[site work\]: |build file .*: done/.test(l)).slice(0, 12).join(' || ')}`);
    expect(end).toMatch(/: done/);
    await again(b, what, end, fileLabel);
  }

  /** A structure that ended done with cells skipped (out of reach): `!build resume` tries them again, once. */
  async function again(b: BuildBot, what: string, end: string, label: string): Promise<void> {
    if (!/, [1-9]\d* skipped/.test(end)) return;
    const from = b.said.length;
    const t0 = Date.now();
    await b.command('!build resume');
    const end2 = await until(() => b.said.slice(from).find((s) => (s.startsWith(label) && /: (done|stopped|failed)/.test(s)) || s.startsWith('build: ')), END_MS, `${what}: the resume's end line`, 1000).catch(() => 'no end line');
    await idle(b, `${what}: the resume over`).catch(() => undefined);
    say(`${what}: resumed for the skipped cells, ${Math.round((Date.now() - t0) / 1000)} s: ${b.said.slice(from).join(' || ')} (end: ${end2})`);
  }

  beforeAll(async () => {
    process.env.ANTHROPIC_API_KEY ??= DUMMY_KEY;
    await prepareServer();
    bot = await startBuildBot('Design', builds, { home }, { values: { designs, [DESIGN_FETCH_KEY]: fetchFake }, settings: { autoUnload: false, autoMend: false, autoFly: false, buildResume: false } });
    await teleport(bot, centre(home));
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await clearArea(bot.truth, home, 30, 20).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop().catch(() => undefined);
    }
    rmSync(builds, { recursive: true, force: true });
    rmSync(designs, { recursive: true, force: true });
    console.log(`[build-design e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 300_000);

  it.skipIf(!want('house'))('house: a real answer for a flat site, replayed: `!design` saves it, `!build design` digs, builds the site work, then the house', async () => {
    const b = bot!;
    const file = process.env.BUILD_DESIGN_HOUSE ?? new URL('../unit/fixtures/design/flat-house.json', import.meta.url);
    const rec = JSON.parse(readFileSync(file, 'utf8')) as { words: string; rounds: string[]; need: Record<string, number> };
    await teleport(b, centre(home));
    await clearArea(b.truth, home, 30, 20);
    await b.truth.ok('clear', [b.name]);
    const d = await designAndBuild(b, 'house', home, rec.words, rec.rounds, rec.need);
    const r = await readBack(b, d, 'house');
    expect(r.diffs).toBe(0);
  }, 3_000_000);

  it.skipIf(!want('swap'))('swap: the recorded house with its oak stairs missing; `!design swap <name> stored` takes the stored spruce stairs (a new version, no call); `!build design` builds it with no `fetch`, read back', async () => {
    const b = bot!;
    const rec = JSON.parse(readFileSync(new URL('../unit/fixtures/design/flat-house.json', import.meta.url), 'utf8')) as { words: string; rounds: string[]; need: Record<string, number> };
    await teleport(b, centre(home));
    await clearArea(b.truth, home, 30, 20);
    await b.truth.ok('clear', [b.name]);
    // designed with everything carried (its checks count it), then everything but the oak stairs carried, and 100 spruce stairs
    await giveItems(b, rec.need);
    queue.length = 0;
    queue.push(...rec.rounds);
    let from = b.said.length;
    await b.command(`!design at ${home.x} ${home.y} ${home.z} ${rec.words}`);
    const line = await b.reply((s) => /^design [a-z0-9_]+( \(preset [^)]*\))?: /.test(s) || s.startsWith('design: '), from, 120_000);
    await sleep(800);
    say(`swap v1: ${b.said.slice(from).join(' || ')}`);
    const name = /^design ([a-z0-9_]+)/.exec(line)?.[1];
    expect(name, line).toBeTruthy();
    const v1 = loadDesign(designs, name!)!;
    expect(v1.need?.oak_stairs).toBeGreaterThan(0);
    await b.truth.ok('clear', [b.name]);
    const rest = Object.fromEntries(Object.entries(rec.need).filter(([k]) => k !== 'oak_stairs'));
    await giveItems(b, { ...rest, spruce_stairs: 100 - 8 });
    // the brief bill names the missing stairs first
    from = b.said.length;
    await b.command(`!design bill ${name}`);
    const bill = await b.reply((s) => s.startsWith(`bill for ${name}`) || s.startsWith('design'), from, 60_000);
    say(`swap bill: ${bill}`);
    expect(bill).toMatch(new RegExp(`^bill for ${name}: missing \\d+ oak stairs`));
    // the swap: no call, a new version
    const calls = fetches;
    from = b.said.length;
    await b.command(`!design swap ${name} stored`);
    const swapped = await b.reply((s) => s.startsWith(`design ${name}`), from, 60_000);
    await sleep(800);
    say(`swap v2: ${b.said.slice(from).join(' || ')}`);
    expect(swapped).toMatch(new RegExp(`^design ${name} v2 \\(from v1\\): swapped \\d+ oak stairs for spruce stairs`));
    expect(fetches).toBe(calls);
    const v2 = loadDesign(designs, name!)!;
    expect([v2.rev, v2.from, v2.usd, v2.need?.oak_stairs, v2.need?.spruce_stairs]).toEqual([2, 1, 0, undefined, v1.need!.oak_stairs]);
    // built with no `fetch` (the build gets what it needs by itself), read back: the spruce stairs where the oak ones were
    await buildDesign(b, 'swap v2', v2);
    expect(b.said.slice(from).some((s) => s.includes('add fetch'))).toBe(false);
    const r = await readBack(b, v2, 'swap v2');
    expect(r.diffs).toBe(0);
  }, 3_000_000);

  it.skipIf(!want('cellar'))('cellar: the underground_house preset dug into a stone hill, a stairway from its door up to the top', async () => {
    const b = bot!;
    const p = shippedPresets().get('underground_house')!;
    await teleport(b, centre(home));
    await clearArea(b.truth, home, 30, 20);
    // a stone hill 15 high (its top grass), 31 x 31 round home; filled while the bot stands off it
    const topY = F + 14;
    await teleport(b, centre({ x: home.x + 22, y: F, z: home.z }));
    await truthLoaded(b.truth, 'fill', [home.x - 15, F, home.z - 15, home.x + 15, topY - 1, home.z + 15, 'stone']);
    await truthLoaded(b.truth, 'fill', [home.x - 15, topY - 1, home.z - 15, home.x + 15, topY - 1, home.z + 15, 'grass_block']);
    await teleport(b, centre({ x: home.x, y: topY, z: home.z }));
    await b.truth.ok('clear', [b.name]);
    // the site centred on the hill's top; the preset's floor 2 over the old flat ground, its door west, the stairway west
    const words = 'an underground house';
    const side = sitePlanFor(words).side;
    const spot = siteSpot(side, 'south', true);
    const feet = { x: home.x, y: topY, z: home.z };
    const o = { x: feet.x - spot.x, y: feet.y, z: feet.z - spot.z };
    const at = { x: home.x + 2 - o.x, y: F + 1 - o.y, z: home.z - 4 - o.z };
    const f = doorFront(p, 0)!;
    const [dx, dz] = DIR[f.out]!;
    const dig: number[][] = [];
    let c = { x: at.x + f.at.x, y: at.y + f.at.y, z: at.z + f.at.z };
    while (c.y < 0) {
      dig.push([c.x, c.y, c.z, c.x, Math.min(c.y + 2, 0), c.z]);
      c = { x: c.x + dx, y: c.y + 1, z: c.z + dz };
    }
    const answer = JSON.stringify({ name: 'hill_cellar', about: 'the underground house preset dug into the hill, a stairway west up to the top', structure: { preset: p.name }, origin: [at.x, at.y, at.z], rotation: 0, site: { dig } });
    const d = await designAndBuild(b, 'cellar', feet, words, [answerSse(answer)], p.bill);
    expect(d.preset).toBe('underground_house');
    const r = await readBack(b, d, 'cellar');
    expect(r.diffs).toBe(0);
  }, 3_000_000);

  it.skipIf(!want('bridge'))('bridge: the bridge_segment preset in copies across a gap cut in the flat world, its ends on the banks', async () => {
    const b = bot!;
    const p = shippedPresets().get('bridge_segment')!;
    await teleport(b, centre(home));
    await clearArea(b.truth, home, 30, 20);
    // a gap 9 wide (x home+3 .. home+11) down to the bedrock, 15 long
    await truthLoaded(b.truth, 'fill', [home.x + 3, F - 3, home.z - 7, home.x + 11, F - 1, home.z + 7, 'air']);
    await b.truth.ok('clear', [b.name]);
    const words = 'a bridge across this gap';
    const side = sitePlanFor(words).side;
    const spot = siteSpot(side, 'south', true);
    const o = { x: home.x - spot.x, y: F, z: home.z - spot.z };
    // copies along x from the west bank (home+1) to the east bank (home+12): 3 copies of 4, turned 270 (its z runs east)
    const step = p.repeat![2];
    const n = Math.ceil(12 / step);
    const answer = JSON.stringify({ name: 'gap_bridge', about: 'the bridge segment preset in copies across the gap', structure: { preset: p.name, repeat: n }, origin: [home.x + 1 - o.x, -1, home.z - 1 - o.z], rotation: 270 });
    const d = await designAndBuild(b, 'bridge', home, words, [answerSse(answer)], Object.fromEntries(Object.entries(p.bill).map(([k, v]) => [k, v * n])));
    expect(d.repeat).toBe(n);
    const r = await readBack(b, d, 'bridge');
    expect(r.diffs).toBe(0);
  }, 3_000_000);

  it.skipIf(!want('bridgecmd'))('bridgecmd: `!design bridge` across a 20-wide gap of water to a bank 3 higher, built, read back and walked by `!goto`', async () => {
    const b = bot!;
    await teleport(b, centre(home));
    await clearArea(b.truth, home, 30, 20);
    // the gap: x home-10 .. home+9 (20 wide), 17 across, 3 deep with water in its lower 2; the far bank from home+10, 3 higher
    await truthLoaded(b.truth, 'fill', [home.x - 10, F - 3, home.z - 8, home.x + 9, F - 1, home.z + 8, 'air']);
    if (!DRY) await truthLoaded(b.truth, 'fill', [home.x - 10, F - 3, home.z - 8, home.x + 9, F - 2, home.z + 8, 'water']);
    // dry: a ramp of 3 steps out of the gap south of the line, the way the bot climbs out after building the pillars
    if (DRY) for (let k = 0; k < 3; k++) await truthLoaded(b.truth, 'fill', [home.x - 10, F - 3, home.z + 3 + k, home.x + 9, F - 3 + k, home.z + 3 + k, 'dirt']);
    await truthLoaded(b.truth, 'fill', [home.x + 10, F, home.z - 8, home.x + 24, F + 1, home.z + 8, 'dirt']);
    await truthLoaded(b.truth, 'fill', [home.x + 10, F + 2, home.z - 8, home.x + 24, F + 2, home.z + 8, 'grass_block']);
    await b.truth.ok('clear', [b.name]);
    await sleep(1500);
    const a = { x: home.x - 12, y: F, z: home.z };
    const to = { x: home.x + 12, y: F + 3, z: home.z };
    await teleport(b, centre(a)); // (home is in the gap now)
    const from = b.said.length;
    queue.length = 0;
    const calls0 = fetches;
    await b.command(`!design bridge ${a.x} ${a.y} ${a.z} to ${to.x} ${to.y} ${to.z}`);
    const line = await b.reply((x) => /^design [a-z0-9_]+ \(a bridge of /.test(x) || x.startsWith('design: '), from, 120_000);
    await sleep(1000);
    say(`bridgecmd: ${b.said.slice(from).join(' || ')}`);
    expect(line).toMatch(/^design [a-z0-9_]+ \(a bridge of bridge_segment, no call\)/);
    expect(b.said.slice(from).join(' ')).toMatch(/cost \$0 \(no call\)/);
    expect(fetches - calls0).toBe(0); // the plain bridge makes no call
    if (DRY) expect(b.said.slice(from).join(' ')).toMatch(/ [1-9]\d* pillars/);
    const d = loadDesign(designs, /^design ([a-z0-9_]+)/.exec(line)![1]!)!;
    expect(d.bridge).toMatchObject({ length: 24, from: [a.x, a.y, a.z], to: [to.x, to.y, to.z] });
    say(`bridgecmd: ${d.blocks} blocks, ${d.siteBlocks} of site work, ${d.digs.length} dug, ${d.bridge!.copies} copies`);
    // with 32 cobblestone to scaffold with, as a bot carries
    await giveItems(b, { ...(d.need ?? {}), cobblestone: 32 });
    await buildDesign(b, 'bridgecmd', d);
    const at = b.task.position();
    say(`bridgecmd: the bot ended the build at ${at ? `${at.x.toFixed(1)} ${at.y.toFixed(1)} ${at.z.toFixed(1)}` : '?'}`);
    const r = await readBack(b, d, 'bridgecmd');
    expect(r.diffs).toBe(0);
    // the walk: from the first end to the second with nothing to build with; its feet sampled over the gap
    await b.truth.ok('clear', [b.name]);
    await teleport(b, centre(a));
    const gFrom = b.said.length;
    const t0 = Date.now();
    let low = Infinity;
    const watch = setInterval(() => {
      const p = b.task.position();
      if (p && p.x >= home.x - 10 && p.x < home.x + 10) low = Math.min(low, p.y);
    }, 100);
    try {
      await b.command(`!goto ${to.x} ${to.y} ${to.z}`);
      await sleep(1500);
      await idle(b, 'bridgecmd: the walk over');
    } finally {
      clearInterval(watch);
    }
    const end = b.task.position()!;
    say(`bridgecmd: !goto in ${Math.round((Date.now() - t0) / 1000)} s, ended at ${end.x.toFixed(1)} ${end.y.toFixed(1)} ${end.z.toFixed(1)}, lowest feet over the gap ${low.toFixed(2)}; ${b.said.slice(gFrom).join(' || ')}`);
    expect(Math.hypot(end.x - (to.x + 0.5), end.z - (to.z + 0.5))).toBeLessThan(1.5);
    expect(Math.round(end.y)).toBe(to.y);
    expect(low).toBeGreaterThanOrEqual(F - 0.6); // on the deck (its lowest at the near bank's level), never down in the gap
  }, 3_000_000);

  it.skipIf(!want('presets'))('presets: every level preset with `!build preset <name> x y z`, read back', async () => {
    const b = bot!;
    const level = [...shippedPresets().values()].filter((p) => p.ground === 'level' && (!PRESET_ONLY || PRESET_ONLY.test(p.name)));
    const failed: string[] = [];
    for (const p of level) {
      await teleport(b, centre(home));
      await clearArea(b.truth, home, 24, 18);
      await b.truth.ok('clear', [b.name]);
      // its floor in the ground's top layer, 4 east and 4 south of home
      const at = { x: home.x + 4, y: F - 1, z: home.z + 4 };
      const t = presetStructure(p);
      const s = readLayers(JSON.stringify({ name: p.name, layers: t.layers, legend: t.legend }), p.name);
      const places = placeStructure(s, at, 0);
      await giveItems(b, needOf(places));
      const from = b.said.length;
      const logFrom = b.logs.length;
      const t0 = Date.now();
      await b.command(`!build preset ${p.name} ${at.x} ${at.y} ${at.z}`);
      const label = `build file ${p.name} at ${at.x} ${at.y} ${at.z}`;
      let end: string;
      try {
        end = await until(() => b.said.slice(from).find((x) => (x.startsWith(label) && /: (done|stopped|failed)/.test(x)) || x.startsWith('build: ') || x.endsWith('tries again') || /^build preset .*: (stopped|failed)/.test(x)), END_MS, `${p.name}: the end line`, 1000);
      } catch {
        say(`preset ${p.name}: no end line; replies ${b.said.slice(from).join(' || ')}; logs ${b.logs.slice(logFrom).filter((l) => l.includes('build')).slice(-30).join(' || ')}`);
        failed.push(`${p.name}: no end line`);
        continue;
      }
      await idle(b, `${p.name}: the build over`).catch(() => undefined);
      say(`preset ${p.name}: ${Math.round((Date.now() - t0) / 1000)} s; ${b.said.slice(from).join(' || ')}`);
      await again(b, `preset ${p.name}`, end, label);
      const d = { name: p.name, layers: t.layers, legend: t.legend, at: [at.x, at.y, at.z], rotation: 0, digs: [], site: [] } as unknown as DesignFile;
      const r = await readBack(b, d, `preset ${p.name}`);
      if (!end.includes(': done') || r.diffs) failed.push(`${p.name}: ${end.slice(0, 120)}; ${r.diffs} cells differ`);
    }
    expect(failed).toEqual([]);
  }, 12_000_000);

  it.skipIf(!want('change'))('change: v2 (a porch and a chimney) built, then v3 (the porch removed) built over it: the porch taken down, read back', async () => {
    const b = bot!;
    const rec = JSON.parse(readFileSync(new URL('../unit/fixtures/design/change-rounds.json', import.meta.url), 'utf8')) as { steps: { args: string[]; rounds: string[] }[] };
    const [first, chimney, noPorch] = rec.steps as [{ args: string[]; rounds: string[] }, { args: string[]; rounds: string[] }, { args: string[]; rounds: string[] }];
    await teleport(b, centre(home));
    await clearArea(b.truth, home, 30, 20);
    await b.truth.ok('clear', [b.name]);
    /** One `!design ...` with its recorded rounds; its saved design. */
    const ask = async (what: string, args: string[], rounds: string[]): Promise<DesignFile> => {
      queue.length = 0;
      queue.push(...rounds);
      const from = b.said.length;
      await b.command(`!design ${args.join(' ')}`);
      const line = await b.reply((x) => /^design [a-z0-9_]+( v\d+ \(from v\d+\))?( \(from the preset [a-z0-9_]+\))?: /.test(x) || x.startsWith('design: '), from, 120_000);
      await sleep(800);
      say(`${what}: ${b.said.slice(from).join(' || ')}`);
      const name = /^design ([a-z0-9_]+)/.exec(line)?.[1];
      expect(name, line).toBeTruthy();
      return loadDesign(designs, name!)!;
    };
    // v1 copied at home (as the recording was asked: its front to the south), v2 with the chimney
    const v1 = await ask('change v1', [first.args[0]!, first.args[1]!, 'at', String(home.x), String(home.y), String(home.z), ...first.args.slice(2)], first.rounds);
    expect(v1.rev).toBe(1);
    const v2 = await ask('change v2', ['change', v1.name, ...chimney.args.slice(2)], chimney.rounds);
    expect([v2.rev, v2.from]).toEqual([2, 1]);
    await giveItems(b, v2.need ?? {});
    await buildDesign(b, 'change v2', v2);
    const r2 = await readBack(b, v2, 'change v2');
    expect(r2.diffs).toBe(0);
    // v3: the porch removed; built over v2, its porch is taken down (its cells above the ground: air)
    const v3 = await ask('change v3', ['change', v1.name, ...noPorch.args.slice(2)], noPorch.rounds);
    expect([v3.rev, v3.from]).toEqual([3, 2]);
    const mine = designCells(v3);
    const gone = new Map<string, string>();
    for (const [k, c] of designCells(v2)) if (!mine.has(k) && c.pos.y >= F) gone.set(k, 'air');
    say(`change v3: ${gone.size} cells of v2 to take down`);
    expect(gone.size).toBeGreaterThan(20);
    await giveItems(b, v3.need ?? {});
    await buildDesign(b, 'change v3', v3);
    const r3 = await readBack(b, v3, 'change v3', gone);
    // the cells a build would leave as another block (another block, or its block in other states), as the bot sees them
    const other: string[] = [];
    for (const c of resolveBlocks(designPlaces(v3)).cells) {
      const w = b.built.mobility?.world.blockAt(c.block.pos);
      if (w && cellFill(c.placement, w) === 'other') other.push(`${k3(c.block.pos)} ${c.placement.name} ${JSON.stringify(c.placement.final)} holds ${w.name} ${JSON.stringify(w.states)}`);
    }
    say(`change v3: ${other.length} cells holding another block or other states${other.length ? `: ${other.join('; ')}` : ''}`);
    expect(r3.diffs).toBe(0);
    // (a door or gate the bot walked through is left open: the builder never closes one; measured: v3's door, run 2)
    expect(other.filter((o) => !/^\S+ \S*(door|gate) .* holds \S*(door|gate) .*"open_bit":(1|true)/.test(o))).toEqual([]);
  }, 6_000_000);

  it.skipIf(!want('live') || !RELAY)('live: one real `!design` for a grass slope, placed by commands and read back', async () => {
    const b = bot!;
    await teleport(b, centre(home));
    await clearArea(b.truth, home, 30, 20);
    // a slope rising east, a block every 3 columns: flat at x -8..-6 of home, 5 high at x +7..+8, 25 long
    const height = (k: number): number => Math.max(0, Math.floor((k + 8) / 3));
    await teleport(b, centre({ x: home.x - 14, y: F, z: home.z })); // (off the slope while it is filled)
    for (let k = -8; k <= 12; k++) {
      const h = Math.min(height(k), 6);
      if (h === 0) continue;
      await truthLoaded(b.truth, 'fill', [home.x + k, F, home.z - 12, home.x + k, F + h - 1, home.z + 12, 'dirt']);
      await truthLoaded(b.truth, 'fill', [home.x + k, F + h - 1, home.z - 12, home.x + k, F + h - 1, home.z + 12, 'grass_block']);
    }
    const feet = { x: home.x, y: F + height(0), z: home.z };
    await teleport(b, centre(feet));
    await b.truth.ok('clear', [b.name]);
    await giveItems(b, { cobblestone: 120, oak_planks: 56, oak_log: 24, glass: 8, torch: 8 });
    relayed = true;
    const from = b.said.length;
    const t0 = Date.now();
    let line: string;
    try {
      await b.command(`!design at ${feet.x} ${feet.y} ${feet.z} a small house on this slope`);
      line = await b.reply((x) => /^design [a-z0-9_]+( \(preset [^)]*\))?: /.test(x) || x.startsWith('design: '), from, 660_000);
    } finally {
      relayed = false;
    }
    await sleep(1000);
    say(`live: ${Math.round((Date.now() - t0) / 1000)} s; ${b.said.slice(from).join(' || ')}`);
    const name = /^design ([a-z0-9_]+)/.exec(line)?.[1];
    expect(name, line).toBeTruthy();
    const d = loadDesign(designs, name!)!;
    say(`live: ${d.preset ? `preset ${d.preset}${d.repeat ? ` x${d.repeat}` : ''}` : 'its own structure'}, ${d.blocks} blocks, ${d.siteBlocks} of site work, ${d.digs.length} dug, at ${d.at.join(' ')} turned ${d.rotation}, ${d.usd}; site work ${JSON.stringify(d.site.map((g) => [g.block, g.cells.length]))}`);
    // placed by commands: the digs, then the site work, then the structure, each block with the states the builder gives it
    // (the bot off the slope first: a design over its feet would wall it in; measured: a block set into its cell)
    await teleport(b, centre({ x: home.x - 14, y: F, z: home.z }));
    for (const [x, y, z] of d.digs) await truthLoaded(b.truth, 'set', [x, y, z, 'air']);
    // (a block that hangs on a face, a torch, after the rest of its part: a setblock of one with nothing behind it yet
    // drops it at once; measured: two wall torches of a turned preset set before their walls were gone)
    for (const part of [designSite(d), designPlaces(d)]) {
      const cells = resolveBlocks(part).cells;
      for (const c of [...cells.filter((x) => !x.placement.need.realSupport), ...cells.filter((x) => x.placement.need.realSupport)]) {
        const st = Object.entries(c.placement.final).map(([k, v]) => `${k}=${String(v)}`);
        const at = c.block.pos;
        await truthLoaded(b.truth, 'setblock', [at.x, at.y, at.z, c.placement.name, ...st]);
        if (c.placement.family === 'door') await truthLoaded(b.truth, 'setblock', [at.x, at.y + 1, at.z, c.placement.name, ...st.filter((t) => !t.startsWith('upper_block_bit=')), 'upper_block_bit=true']);
      }
    }
    await sleep(1000);
    const r = await readBack(b, d, 'live');
    expect(r.diffs).toBe(0);
  }, 1_200_000);
});

