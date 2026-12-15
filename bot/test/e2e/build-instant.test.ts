// e2e (tag @bds), Track B33 (decision 0157 addendum "instant builds", docs/build.md "Instant builds"): a build's final
// grid sent as few /fill, /setblock and /clone as its shape allows by an op'd bot, read back cell by cell
// (truth:blocksdiff, and the states with truth:block), then `!undo` puts the area back (truth:checksum equal to the one
// before). On a flat, peaceful server with the truth pack (bds-build).
//   probe    what the game does with the commands the plan sends (the bot's own runner): a door's lower half set alone,
//            a command that changes nothing (its answer), states in a /fill, a torch and sand set over nothing, fences
//            in a row, a bed (by its foot, then by its head)
//   rate     bursts of 120 /setblock through the runner at 60, 120 and 240 a minute: all answered, the bot connected
//   house    `!build preset large_house x y z 0 instant`: the preview, nothing changed; `!build yes`: done, every cell
//            as planned; `!undo yes`: the area as it was
//   design   the recorded flat-house answer (bot/test/unit/fixtures/design) replayed by `!design` (no call leaves the
//            test), built by `!build design <name> instant yes` (at once): its digs, site work and structure; undone
//   bridge   `!design bridge` across a gap (no call), `!build design <name> instant yes`: its copies cloned; undone
//   castle   a recorded real `!design` of a castle (BUILD_INSTANT_CASTLE: .work's castle-call output, its rounds
//            replayed), built at BUILD_INSTANT_CASTLE_RATE (240) a minute from over the castle, read back, undone
//   drawn    the castle of instant-castle.ts (44 x 19 x 44, 3 617 blocks) answered to `!design` the same way
//   gothic   Track B36: a real design over one part's size (the gothic hill castle, 70 x 53 x 78 with its site work:
//            bot/test/unit/fixtures/design/gothic-hill-castle.json) moved onto the flat area, `!build design <name>
//            instant` from 90 blocks west of it at BUILD_INSTANT_CASTLE_RATE: built in parts (the bot walking to the
//            parts out of the server's reach), read back, `!undo yes` puts the area back (walking back)
//   bd2      Track BD2: the flat-house design built 22 blocks west on a hill and a hollow (`!build design <name> at
//            x y z instant yes`: its ground fitted there), a garden of dirt and bare wildflowers (set after the dirt),
//            a one-map art laid flat by `!build file <art> map x z instant` with the noob line added; each read back
//            and undone
//   creative the bot set to creative by the console: `!build preset starter_house ...` (the builder's own build) takes
//            its blocks from the creative inventory: the home chest's items and the carried ones stay as they were
//   BUILD_INSTANT=1        run it (with BDS_E2E=1)
//   BUILD_INSTANT_ONLY     a regular expression of the cases (probe|rate|house|design|bd2|bridge|castle|drawn|gothic|creative)
//   BUILD_INSTANT_OUT      a file the summary lines are appended to
//   BUILD_INSTANT_IN_FLIGHT  Track CB1: buildInstantInFlight for the whole run (1: one at a time, as before)
// Env: BUILD_BDS_HOST / BUILD_BDS_PORT / BUILD_BDS_CONTAINER (build-truth.ts), BUILD_VERBOSE=1.
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testControlOf } from '../../src/chat/commands-test.ts';
import type { Vec3 } from '../../src/connection/types.ts';
import { designPlaces, designSite, type DesignFile } from '../../src/skills/build/design/answer.ts';
import { DESIGN_FETCH_KEY } from '../../src/skills/build/design/config.ts';
import { presetStructure, shippedPresets } from '../../src/skills/build/design/presets.ts';
import { loadDesign, unpackDesign } from '../../src/skills/build/design/store.ts';
import { placeStructure } from '../../src/skills/build/formats/index.ts';
import { readLayers } from '../../src/skills/build/formats/layers.ts';
import type { BuildBlock, Cell } from '../../src/skills/build/types.ts';
import { buildCmd, clearArea, E2E, FEET_Y, prepareServer, privateArea, sleep, startBuildBot, teleport, truthLoaded, until, type BuildBot } from './build-truth.ts';
import { castleAnswer } from './instant-castle.ts';

const F = FEET_Y;
const RUN = E2E && process.env.BUILD_INSTANT === '1';
const ONLY = process.env.BUILD_INSTANT_ONLY ? new RegExp(process.env.BUILD_INSTANT_ONLY) : undefined;
const want = (c: string): boolean => !ONLY || ONLY.test(c);
const OUT = process.env.BUILD_INSTANT_OUT;
/** A recorded real `!design` of a castle (.work's castle-call.ts output: words, kind, rounds); else the drawn castle. */
const CASTLE = process.env.BUILD_INSTANT_CASTLE;
/** The castle's commands a minute (BDS took 240: the rate case). */
const CASTLE_RATE = Number(process.env.BUILD_INSTANT_CASTLE_RATE ?? 240);
const DUMMY_KEY = `sk-ant-api03-${'x'.repeat(93)}AA`;
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
const k3 = (c: Cell): string => `${c.x},${c.y},${c.z}`;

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

describe.skipIf(!RUN)('@bds build: instant builds with the game commands (Track B33)', () => {
  const area = privateArea();
  const notes: string[] = [];
  const builds = RUN ? mkdtempSync(join(tmpdir(), 'bedrockbot-builds-')) : '';
  const designs = RUN ? mkdtempSync(join(tmpdir(), 'bedrockbot-designs-')) : '';
  const queue: string[] = [];
  const fetchFake = ((_url: string | URL, _init?: RequestInit) => {
    const body = queue.shift();
    if (body === undefined) return Promise.resolve(new Response(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'no recorded answer left' } }), { status: 500 }));
    return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
  }) as typeof fetch;
  let bot: BuildBot | undefined;
  const home = { x: area.x, y: F, z: area.z };
  const say = (l: string): void => {
    notes.push(l);
    console.log(`[b33] ${l}`);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${l}\n`);
  };
  const idle = (b: BuildBot, what: string): Promise<true> => until(() => (b.processes.userProcesses().length === 0 ? true : undefined), 600_000, what, 500);

  /** The area's checksum (truth:checksum) over a box. */
  const checksum = async (b: BuildBot, min: Vec3, max: Vec3): Promise<string> => (await truthLoaded<{ hash: string }>(b.truth, 'checksum', [min.x, min.y, min.z, max.x, max.y, max.z], 60_000)).hash;

  /** Every cell of `want` against the world (names), a layer at a time; the first differences named. */
  async function readBack(b: BuildBot, want: ReadonlyMap<string, string>, what: string, hop?: (x: number, z: number) => Promise<void>): Promise<number> {
    const cells = [...want.keys()].map((k) => k.split(',').map(Number) as [number, number, number]);
    const min = { x: Math.min(...cells.map((c) => c[0])), y: Math.min(...cells.map((c) => c[1])), z: Math.min(...cells.map((c) => c[2])) };
    const max = { x: Math.max(...cells.map((c) => c[0])), y: Math.max(...cells.map((c) => c[1])), z: Math.max(...cells.map((c) => c[2])) };
    const exp = (c: Vec3): string => want.get(k3(c)) ?? '*';
    let diffs = 0;
    const first: unknown[] = [];
    for (let y = min.y; y <= max.y; y++) {
      for (let z = min.z; z <= max.z; z += 8) {
        // (a chunk the server has not loaded again after a teleport: asked again for up to a minute)
        const ask = () => b.truth.blocksDiff({ x: min.x, y, z }, { x: max.x, y, z: Math.min(max.z, z + 7) }, exp);
        let d: Awaited<ReturnType<typeof ask>> | undefined;
        for (let t0 = Date.now(); !d; ) {
          try {
            d = await ask();
          } catch (e) {
            if (!String(e).includes('unloaded_chunk') || Date.now() - t0 > 60_000) throw e;
            // (`hop`: the bot taken over the chunk the server does not keep loaded)
            const at = /"at":\{"x":(-?\d+),"y":-?\d+,"z":(-?\d+)\}/.exec(String(e));
            if (hop && at) await hop(Number(at[1]), Number(at[2]));
            await sleep(500);
          }
        }
        diffs += d.diffs;
        if (first.length < 10) first.push(...d.first.slice(0, 10 - first.length));
      }
    }
    say(`${what}: read back ${want.size - diffs} of ${want.size} cells as built; ${diffs} differ ${JSON.stringify(first)}`);
    return diffs;
  }

  /**
   * The box of a build's cells: what the job saves for `!undo` and puts back (the grid's box); without a margin, as the
   * game's own change next to it (grass under a block turning to dirt) is no undo's.
   */
  function boxOf(want: ReadonlyMap<string, string>): { min: Vec3; max: Vec3 } {
    const cells = [...want.keys()].map((k) => k.split(',').map(Number) as [number, number, number]);
    return {
      min: { x: Math.min(...cells.map((c) => c[0])), y: Math.min(...cells.map((c) => c[1])), z: Math.min(...cells.map((c) => c[2])) },
      max: { x: Math.max(...cells.map((c) => c[0])), y: Math.max(...cells.map((c) => c[1])), z: Math.max(...cells.map((c) => c[2])) },
    };
  }

  /** The cells a design stands in (its blocks, site work, digs as air; a door's upper half a door too). */
  function designWant(d: DesignFile): Map<string, string> {
    const w = new Map<string, string>();
    for (const [x, y, z] of d.digs) w.set(`${x},${y},${z}`, 'air');
    const blocks = [...designSite(d), ...designPlaces(d)];
    for (const p of blocks) w.set(k3(p.pos), p.name);
    for (const p of blocks) if (p.name.endsWith('door') && !p.name.endsWith('trapdoor')) w.set(k3({ ...p.pos, y: p.pos.y + 1 }), p.name);
    return w;
  }

  /** `cmd` (an instant build, with or without yes), then `!build yes` when it showed a preview, to the end line. */
  async function instant(b: BuildBot, what: string, cmd: string, endMs = 1_800_000): Promise<{ preview: string[]; end: string; secs: number; logs: string[] }> {
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command(cmd);
    let preview: string[] = [];
    if (!cmd.endsWith(" yes")) {
      await b.reply((s) => s.startsWith('build: !build yes runs it') || s.startsWith("build: cannot"), from, 120_000);
      preview = b.said.slice(from);
      say(`${what}: preview (${Math.round((Date.now() - t0) / 1000)} s): ${preview.join(' || ')}`);
      expect(preview.join(' ')).not.toMatch(/cannot run it/);
    }
    const yesFrom = b.said.length;
    const t1 = Date.now();
    if (!cmd.endsWith(" yes")) await b.command('!build yes');
    const end = await b.reply((s) => /^build: (preset|design|file) .*: (done|built|failed|stopped|\d+ of)/.test(s) || s.startsWith("build: cannot"), yesFrom, endMs);
    await idle(b, `${what}: the job over`).catch(() => undefined);
    const secs = Math.round((Date.now() - t1) / 1000);
    const logs = b.logs.slice(logFrom).filter((l) => /operator: |command \/(fill|setblock|clone|structure)/.test(l));
    say(`${what}: ${secs} s; ${b.said.slice(yesFrom).join(' || ')}`);
    say(`${what}: plan ${logs.filter((l) => /operator: build |planned: |walking to /.test(l)).join(' || ')}`);
    return { preview, end, secs, logs };
  }

  /** `!undo yes` to its end line; the box's checksum then equals `before` (read from `look`, when given). */
  async function undo(b: BuildBot, what: string, min: Vec3, max: Vec3, before: string, look?: Vec3): Promise<void> {
    const from = b.said.length;
    const t0 = Date.now();
    await b.command('!undo yes');
    const end = await b.reply((s) => /^undo: (put back|failed|\d+ of)/.test(s), from, 1_800_000);
    say(`${what}: undo ${Math.round((Date.now() - t0) / 1000)} s`);
    if (look) {
      await teleport(b, centre(look));
      await sleep(3000);
      for (const x of [min.x, max.x]) for (const z of [min.z, max.z]) await truthLoaded(b.truth, 'block', [x, min.y, z], 60_000);
    }
    await sleep(1500);
    const after = await checksum(b, min, max);
    say(`${what}: ${end}; the area ${after === before ? 'as it was' : `NOT as it was (${before} -> ${after})`}`);
    expect(end).toMatch(/^undo: put back/);
    expect(after).toBe(before);
  }

  beforeAll(async () => {
    process.env.ANTHROPIC_API_KEY ??= DUMMY_KEY;
    await prepareServer();
    // (no random ticks: grass spreading onto or dying off a cell of a box between its checksum and its save is the
    // game's change, not the undo's: the design case's area differed once by it)
    await buildCmd('gamerule', 'randomtickspeed', '0');
    bot = await startBuildBot('Instant', builds, { home }, { values: { designs, [DESIGN_FETCH_KEY]: fetchFake }, settings: { autoUnload: false, autoMend: false, autoFly: false, buildResume: false, buildInstantInFlight: Number(process.env.BUILD_INSTANT_IN_FLIGHT ?? 1) } });
    say(`buildInstantInFlight ${bot.settings.get('buildInstantInFlight')}`);
    await buildCmd('op', bot.name);
    await teleport(bot, centre(home));
    await clearArea(bot.truth, home, 40, 24);
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await buildCmd('gamemode', 'survival', bot.name).catch(() => undefined);
      await buildCmd('deop', bot.name).catch(() => undefined);
      await buildCmd('gamerule', 'randomtickspeed', '1').catch(() => undefined);
      await clearArea(bot.truth, home, 40, 24).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop().catch(() => undefined);
    }
    rmSync(builds, { recursive: true, force: true });
    rmSync(designs, { recursive: true, force: true });
    console.log(`[build-instant e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 300_000);

  it.skipIf(!want('probe'))('probe: what the game does with the plan commands, and the rate it takes them at', async () => {
    const b = bot!;
    const run = testControlOf(b.task)!.runner;
    const P = { x: home.x - 20, y: F, z: home.z - 20 };
    await teleport(b, centre({ x: home.x - 14, y: F, z: home.z - 14 }));
    const block = (x: number, y: number, z: number) => b.truth.ok<{ typeId: string; states: Record<string, unknown> }>('block', [x, y, z]);
    const answer = async (cmd: string): Promise<string> => {
      const r = await run.run(cmd);
      return `${r.ok ? 'ok' : r.none ? 'none' : 'refused'} ${r.messageId ?? ''} [${r.params.join(', ')}] ${r.successCount}`;
    };
    // a door's lower half alone
    say(`probe: door lower: ${await answer(`/setblock ${P.x} ${P.y} ${P.z} wooden_door ["minecraft:cardinal_direction"="west","open_bit"=false]`)}`);
    await sleep(500);
    say(`probe: door cells: ${JSON.stringify(await block(P.x, P.y, P.z))} / ${JSON.stringify(await block(P.x, P.y + 1, P.z))}`);
    say(`probe: door upper after: ${await answer(`/setblock ${P.x} ${P.y + 1} ${P.z} wooden_door ["door_hinge_bit"=false,"minecraft:cardinal_direction"="west","open_bit"=false,"upper_block_bit"=true]`)}`);
    // nothing to change: a setblock, a fill, a clone
    say(`probe: setblock same: ${await answer(`/setblock ${P.x + 2} ${P.y} ${P.z} cobblestone`)} then ${await answer(`/setblock ${P.x + 2} ${P.y} ${P.z} cobblestone`)}`);
    say(`probe: fill same: ${await answer(`/fill ${P.x + 2} ${P.y} ${P.z + 2} ${P.x + 4} ${P.y} ${P.z + 2} cobblestone`)} then ${await answer(`/fill ${P.x + 2} ${P.y} ${P.z + 2} ${P.x + 4} ${P.y} ${P.z + 2} cobblestone`)}`);
    say(`probe: clone same: ${await answer(`/clone ${P.x + 2} ${P.y} ${P.z + 2} ${P.x + 4} ${P.y} ${P.z + 2} ${P.x + 2} ${P.y} ${P.z + 4} replace normal`)} then ${await answer(`/clone ${P.x + 2} ${P.y} ${P.z + 2} ${P.x + 4} ${P.y} ${P.z + 2} ${P.x + 2} ${P.y} ${P.z + 4} replace normal`)}`);
    // states in a fill
    say(`probe: stairs fill: ${await answer(`/fill ${P.x + 6} ${P.y} ${P.z} ${P.x + 8} ${P.y} ${P.z} oak_stairs ["upside_down_bit"=true,"weirdo_direction"=2]`)} -> ${JSON.stringify((await block(P.x + 7, P.y, P.z)).states)}`);
    say(`probe: log fill: ${await answer(`/fill ${P.x + 6} ${P.y} ${P.z + 2} ${P.x + 8} ${P.y} ${P.z + 2} oak_log ["pillar_axis"="x"]`)} -> ${JSON.stringify((await block(P.x + 7, P.y, P.z + 2)).states)}`);
    // a torch on a wall that is not there, sand over air
    say(`probe: torch over nothing: ${await answer(`/setblock ${P.x + 10} ${P.y + 2} ${P.z} torch ["torch_facing_direction"="west"]`)}`);
    say(`probe: sand over air: ${await answer(`/fill ${P.x + 12} ${P.y + 3} ${P.z} ${P.x + 14} ${P.y + 3} ${P.z} sand`)}`);
    await sleep(2000);
    say(`probe: after 2 s: torch cell ${(await block(P.x + 10, P.y + 2, P.z)).typeId}; sand cells y+3 ${(await block(P.x + 13, P.y + 3, P.z)).typeId}, y ${(await block(P.x + 13, P.y, P.z)).typeId}`);
    // fences in a row, a bed
    say(`probe: fences: ${await answer(`/fill ${P.x} ${P.y} ${P.z + 6} ${P.x + 3} ${P.y} ${P.z + 6} oak_fence`)} -> ${JSON.stringify((await block(P.x + 1, P.y, P.z + 6)).states)}; seen by the bot ${JSON.stringify(b.built.mobility!.world.blockAt({ x: P.x + 1, y: P.y, z: P.z + 6 })?.states)}`);
    say(`probe: bed: ${await answer(`/setblock ${P.x + 6} ${P.y} ${P.z + 6} bed ["direction"=0]`)}`);
    await sleep(500);
    for (const [dx, dz] of [[0, 0], [0, 1], [0, -1], [1, 0], [-1, 0]] as const) {
      const c = await block(P.x + 6 + dx, P.y, P.z + 6 + dz);
      say(`probe: bed cell ${dx} ${dz}: ${c.typeId} ${JSON.stringify(c.states)}`);
    }
    say(`probe: bed head after: ${await answer(`/setblock ${P.x + 6} ${P.y} ${P.z + 7} bed ["direction"=0,"head_piece_bit"=true]`)}`);
    // the plan's way (instant.ts setAsHead): the command names the head cell; a bed facing west (direction 1) with its
    // foot at x + 10: the head at x + 9
    say(`probe: bed by its head: ${await answer(`/setblock ${P.x + 9} ${P.y} ${P.z + 6} bed ["direction"=1]`)}`);
    await sleep(500);
    for (const dx of [8, 9, 10, 11]) {
      const c = await block(P.x + dx, P.y, P.z + 6);
      say(`probe: bed by its head: x + ${dx}: ${c.typeId} ${JSON.stringify(c.states)}`);
    }
    await truthLoaded(b.truth, 'fill', [P.x - 1, F, P.z - 1, P.x + 15, F + 8, P.z + 22, 'air']);
  }, 900_000);

  it.skipIf(!want('rate'))('rate: bursts of /setblock through the runner at 60, 120 and 240 a minute: all answered, the bot stays', async () => {
    const b = bot!;
    const run = testControlOf(b.task)!.runner;
    const P = { x: home.x - 20, y: F, z: home.z - 20 };
    await teleport(b, centre({ x: home.x - 14, y: F, z: home.z - 14 }));
    // 120 commands at each rate, each the runner's gap at least; every cell a new block (none answered `noChange`)
    const kinds = ['stone', 'cobblestone', 'andesite', 'granite', 'diorite', 'oak_planks'];
    let round = 0;
    for (const per of [60, 120, 240]) {
      await sleep(61_000); // (an empty minute: the runner's window starts again)
      const t0 = Date.now();
      let ok = 0;
      let bad = 0;
      let worst = 0;
      const n = 120; // (at 60 a minute the second 60 wait for room in the runner's minute)
      for (let i = 0; i < n; i++) {
        const r = await run.run(`/setblock ${P.x + (i % 10)} ${P.y + 5} ${P.z + 10 + Math.floor(i / 10)} ${kinds[(i + round) % kinds.length]}`, { pace: true, perMinute: per });
        if (r.ok) ok++;
        else bad++;
        worst = Math.max(worst, r.ms);
      }
      const s = (Date.now() - t0) / 1000;
      say(`rate: ${per}/min: ${n} commands in ${s.toFixed(1)} s (${((n * 60) / s).toFixed(0)} a minute), ${ok} ok, ${bad} not, slowest answer ${worst} ms; still connected: ${b.conn.state}`);
      expect(b.conn.state).toBe('spawned');
      round++;
    }
    await truthLoaded(b.truth, 'fill', [P.x - 1, F, P.z - 1, P.x + 15, F + 8, P.z + 22, 'air']);
  }, 900_000);

  it.skipIf(!want('house'))('house: `!build preset large_house ... instant`, previewed, `!build yes`, read back, `!undo yes`', async () => {
    const b = bot!;
    const p = shippedPresets().get('large_house')!;
    const at = { x: home.x - 6, y: F, z: home.z - 6 };
    await teleport(b, centre({ x: home.x + 16, y: F, z: home.z }));
    const t = presetStructure(p);
    const blocks: BuildBlock[] = placeStructure(readLayers(JSON.stringify({ name: p.name, layers: t.layers, legend: t.legend }), p.name), at, 0);
    const wantCells = new Map(blocks.map((x) => [k3(x.pos), x.name] as const));
    for (const x of blocks) if (x.name.endsWith('door') && !x.name.endsWith('trapdoor')) wantCells.set(k3({ ...x.pos, y: x.pos.y + 1 }), x.name);
    const { min, max } = boxOf(wantCells);
    const before = await checksum(b, min, max);
    const r = await instant(b, 'house', `!build preset large_house ${at.x} ${at.y} ${at.z} 0 instant`);
    expect(r.preview.join(' ')).toMatch(/^build: preset large_house at .* instantly: \d+ blocks to set in \d+ commands/);
    expect(r.end).toMatch(/: done: .*read back: every cell as planned/);
    const diffs = await readBack(b, wantCells, 'house');
    expect(diffs).toBe(0);
    // the states the builder would give (the bot's world model, as the job read it back)
    await undo(b, 'house', min, max, before);
  }, 2_400_000);

  it.skipIf(!want('design'))('design: the recorded flat-house design with its site work and digs, `!build design <name> instant yes`', async () => {
    const b = bot!;
    const rec = JSON.parse(readFileSync(new URL('../unit/fixtures/design/flat-house.json', import.meta.url), 'utf8')) as { words: string; rounds: string[]; need: Record<string, number> };
    await teleport(b, centre(home));
    queue.length = 0;
    queue.push(...rec.rounds);
    const from = b.said.length;
    await b.command(`!design at ${home.x} ${home.y} ${home.z} ${rec.words}`);
    const line = await b.reply((s) => /^design [a-z0-9_]+( \(preset [^)]*\))?: /.test(s) || s.startsWith('design: '), from, 120_000);
    const name = /^design ([a-z0-9_]+)/.exec(line)?.[1];
    expect(name, line).toBeTruthy();
    const d = loadDesign(designs, name!)!;
    say(`design: ${d.blocks} blocks, ${d.siteBlocks} of site work, ${d.digs.length} dug, at ${d.at.join(' ')}`);
    const wantCells = designWant(d);
    const { min, max } = boxOf(wantCells);
    await teleport(b, centre({ x: max.x + 6, y: F, z: home.z }));
    const before = await checksum(b, min, max);
    const r = await instant(b, 'design', `!build design ${d.name} instant yes`);
    expect(r.end).toMatch(/: done: .*read back: every cell as planned/);
    expect(await readBack(b, wantCells, 'design')).toBe(0);
    await undo(b, 'design', min, max, before);
  }, 2_400_000);

  // Track BD2: a design built somewhere else (its ground work fitted to a hill there), bare wildflowers on dirt, and a
  // map art laid instantly on its map square with a noob line
  it.skipIf(!want('bd2'))('bd2: `!build design <name> at x y z instant yes` on a hill, a garden of bare wildflowers, `!build file <art> map instant`', async () => {
    const b = bot!;
    const rec = JSON.parse(readFileSync(new URL('../unit/fixtures/design/flat-house.json', import.meta.url), 'utf8')) as { words: string; rounds: string[] };
    await teleport(b, centre(home));
    queue.length = 0;
    queue.push(...rec.rounds);
    const from = b.said.length;
    await b.command(`!design at ${home.x} ${home.y} ${home.z} ${rec.words}`);
    const line = await b.reply((x) => /^design [a-z0-9_]+( \(preset [^)]*\))?: /.test(x) || x.startsWith('design: '), from, 120_000);
    const name = /^design ([a-z0-9_]+)/.exec(line)![1]!;
    // the new place: 22 west, the ground two higher north of its middle (a hill to cut), one lower south of z + 3
    const to = { x: home.x - 22, y: F, z: home.z };
    await truthLoaded(b.truth, 'fill', [to.x - 14, F - 1, to.z - 14, to.x + 14, F, to.z - 1, 'dirt']);
    await truthLoaded(b.truth, 'fill', [to.x - 14, F + 1, to.z - 14, to.x + 14, F + 1, to.z - 1, 'grass_block']);
    await truthLoaded(b.truth, 'fill', [to.x - 14, F - 1, to.z + 3, to.x + 14, F - 1, to.z + 14, 'air']);
    await truthLoaded(b.truth, 'fill', [to.x - 14, F - 2, to.z + 3, to.x + 14, F - 2, to.z + 14, 'grass_block']);
    await sleep(1500);
    const before = await checksum(b, { x: to.x - 16, y: F - 4, z: to.z - 16 }, { x: to.x + 16, y: F + 20, z: to.z + 16 });
    const r = await instant(b, 'bd2 moved', `!build design ${name} at ${to.x} ${to.y} ${to.z} instant yes`);
    const moved = b.said.find((x) => x.startsWith(`design ${name}_at_`));
    say(`bd2 moved: ${moved ?? 'no copy line'}`);
    expect(moved).toMatch(/moved to .*: its structure kept, \d+ columns of ground fitted \(\d+ cut down, \d+ filled up\) \(no call\)$/);
    expect(r.end).toMatch(/: done: .*read back: every cell as planned/);
    const copy = loadDesign(designs, /^design ([a-z0-9_]+)/.exec(moved!)![1]!)!;
    expect(copy.movedFrom).toMatchObject({ name, at: [to.x, to.y, to.z], turn: 0 });
    expect(await readBack(b, designWant(copy), 'bd2 moved')).toBe(0);
    await undo(b, 'bd2 moved', { x: to.x - 16, y: F - 4, z: to.z - 16 }, { x: to.x + 16, y: F + 20, z: to.z + 16 }, before);
    // a garden: dirt and bare wildflowers on it (the castle's legend named them so)
    writeFileSync(join(builds, 'bd2_garden.json'), JSON.stringify({ name: 'bd2_garden', layers: [Array(6).fill('dddddd'), Array(6).fill('wwwwww')], legend: { d: 'dirt', w: 'wildflowers' } }));
    const g = { x: home.x + 12, y: F, z: home.z + 12 }; // (on the grass: a cell of grass would count as dirt already)
    const gw = new Map<string, string>();
    for (let x = 0; x < 6; x++) for (let z = 0; z < 6; z++) {
      gw.set(k3({ x: g.x + x, y: g.y, z: g.z + z }), 'dirt');
      gw.set(k3({ x: g.x + x, y: g.y + 1, z: g.z + z }), 'wildflowers');
    }
    const gb = boxOf(gw);
    const gBefore = await checksum(b, gb.min, gb.max);
    const gr = await instant(b, 'bd2 garden', `!build file bd2_garden ${g.x} ${g.y} ${g.z} instant yes`);
    expect(gr.end).toMatch(/: done: .*read back: every cell as planned/);
    expect(await readBack(b, gw, 'bd2 garden')).toBe(0);
    await undo(b, 'bd2 garden', gb.min, gb.max, gBefore);
    // a map art of one map, no noob line in the file: flat on the flat ground's level, the noob line added
    const row = (c: string) => c.repeat(128);
    writeFileSync(join(builds, 'bd2_art.json'), JSON.stringify({ name: 'bd2_art', layers: [[row('k'), ...Array<string>(127).fill(row('w'))]], legend: { k: 'black_concrete', w: 'white_concrete' } }));
    const corner = { x: Math.floor((home.x + 64) / 128) * 128 - 64, z: Math.floor((home.z + 64) / 128) * 128 - 64 };
    const aw = new Map<string, string>();
    for (let x = 0; x < 128; x++) {
      aw.set(k3({ x: corner.x + x, y: F, z: corner.z - 1 }), 'black_concrete');
      for (let z = 0; z < 128; z++) aw.set(k3({ x: corner.x + x, y: F, z: corner.z + z }), z === 0 ? 'black_concrete' : 'white_concrete');
    }
    const ab = boxOf(aw);
    const aBefore = await checksum(b, { ...ab.min, y: F }, { ...ab.max, y: F + 4 });
    const ar = await instant(b, 'bd2 art', `!build file bd2_art map ${home.x} ${home.z} instant`);
    expect(ar.preview.join(' ')).toMatch(new RegExp(`build: map square ${corner.x} ${corner.z} to ${corner.x + 127} ${corner.z + 127}; level ${F}, one over the most common ground \\(${F - 1}: \\d+ of 16384 columns\\); noob line added at z ${corner.z - 1}`));
    expect(ar.end).toMatch(/: done: .*read back: every cell as planned/);
    expect(await readBack(b, aw, 'bd2 art', async (x, z) => teleport(b, centre({ x, y: F + 1, z })))).toBe(0);
    await undo(b, 'bd2 art', { ...ab.min, y: F }, { ...ab.max, y: F + 4 }, aBefore, { x: home.x, y: F + 1, z: home.z });
  }, 3_600_000);

  it.skipIf(!want('bridge'))('bridge: `!design bridge` across a gap (no call), `!build design <name> instant yes`: its copies cloned', async () => {
    const b = bot!;
    await teleport(b, centre({ x: home.x - 14, y: F, z: home.z + 14 }));
    // a dry gap x home-10 .. home+9, 3 deep, 17 across; the far bank 3 higher from home+10
    await truthLoaded(b.truth, 'fill', [home.x - 10, F - 3, home.z - 8, home.x + 9, F - 1, home.z + 8, 'air']);
    await truthLoaded(b.truth, 'fill', [home.x + 10, F, home.z - 8, home.x + 24, F + 1, home.z + 8, 'dirt']);
    await truthLoaded(b.truth, 'fill', [home.x + 10, F + 2, home.z - 8, home.x + 24, F + 2, home.z + 8, 'grass_block']);
    const a = { x: home.x - 12, y: F, z: home.z };
    const to = { x: home.x + 12, y: F + 3, z: home.z };
    await teleport(b, centre({ x: a.x, y: F, z: a.z - 10 }));
    await sleep(1500);
    const from = b.said.length;
    await b.command(`!design bridge ${a.x} ${a.y} ${a.z} to ${to.x} ${to.y} ${to.z}`);
    const line = await b.reply((x) => /^design [a-z0-9_]+ \(a bridge of /.test(x) || x.startsWith('design: '), from, 120_000);
    await sleep(1000);
    say(`bridge: ${b.said.slice(from).join(' || ')}`);
    const d = loadDesign(designs, /^design ([a-z0-9_]+)/.exec(line)![1]!)!;
    const wantCells = designWant(d);
    const { min, max } = boxOf(wantCells);
    await teleport(b, centre({ x: a.x, y: F, z: max.z + 4 }));
    const before = await checksum(b, min, max);
    const r = await instant(b, 'bridge', `!build design ${d.name} instant yes`);
    const clones = r.logs.filter((l) => l.includes('command /clone')).length;
    say(`bridge: ${clones} /clone commands sent`);
    expect(r.end).toMatch(/: done: .*read back: every cell as planned/);
    expect(clones).toBeGreaterThan(0);
    expect(await readBack(b, wantCells, 'bridge')).toBe(0);
    await undo(b, 'bridge', min, max, before);
    await clearArea(b.truth, home, 40, 24);
  }, 2_400_000);

  /** A castle answered by `!design` (`rec`: a recorded real call; else the drawn one), built instantly, read back, undone. */
  async function castleCase(what: string, rec: { words: string; kind: string; rounds: string[] } | undefined): Promise<void> {
    const b = bot!;
    const recorded = rec?.kind === 'ok';
    const words = recorded ? rec.words : 'design a big beautiful castle';
    await teleport(b, centre(home));
    await clearArea(b.truth, home, 52, 36);
    await sleep(2000);
    queue.length = 0;
    queue.push(...(recorded ? rec.rounds : [answerSse(JSON.stringify(castleAnswer()))]));
    const from = b.said.length;
    const t0 = Date.now();
    await b.command(`!design at ${home.x} ${home.y} ${home.z} ${words}`);
    const line = await b.reply((x) => /^design [a-z0-9_]+( \(preset [^)]*\))?: /.test(x) || x.startsWith('design: '), from, 600_000);
    await sleep(1000);
    say(`${what}: ${recorded ? `recorded call ${CASTLE}` : 'the drawn castle'}; the bot's check ${Math.round((Date.now() - t0) / 1000)} s: ${b.said.slice(from).join(' || ')}`);
    const name = /^design ([a-z0-9_]+)/.exec(line)?.[1];
    expect(name, line).toBeTruthy();
    const d = loadDesign(designs, name!)!;
    const wantCells = designWant(d);
    const { min, max } = boxOf(wantCells);
    say(`${what}: ${d.blocks} blocks, ${d.siteBlocks} of site work, ${d.digs.length} dug, ${wantCells.size} cells in ${max.x - min.x + 1} x ${max.y - min.y + 1} x ${max.z - min.z + 1} at ${min.x} ${min.y} ${min.z}`);
    // the bot over the castle's middle, 3 over its top (not in or on the box), within the command reach of every corner
    const stand = { x: Math.floor((min.x + max.x) / 2), y: max.y + 3, z: Math.floor((min.z + max.z) / 2) };
    await truthLoaded(b.truth, 'setblock', [stand.x, stand.y - 1, stand.z, 'glass']);
    await teleport(b, centre(stand));
    await sleep(2000);
    const before = await checksum(b, min, max);
    const rate = b.settings.get('buildInstantRate');
    b.settings.set('buildInstantRate', CASTLE_RATE);
    try {
      const r = await instant(b, what, `!build design ${name!} instant`);
      expect(r.end).toMatch(/: done: .*read back: every cell as planned/);
      const diffs = await readBack(b, wantCells, what);
      expect(diffs).toBe(0);
      await undo(b, what, min, max, before);
    } finally {
      b.settings.set('buildInstantRate', rate);
      await truthLoaded(b.truth, 'setblock', [stand.x, stand.y - 1, stand.z, 'air']).catch(() => undefined);
      await teleport(b, centre(home)).catch(() => undefined);
    }
  }

  it.skipIf(!want('castle') || !CASTLE)('castle: a recorded real `!design` of a big castle (BUILD_INSTANT_CASTLE), `!build design <name> instant yes`: read back, undone', async () => {
    await castleCase('castle', JSON.parse(readFileSync(CASTLE!, 'utf8')) as { words: string; kind: string; rounds: string[] });
  }, 3_600_000);

  it.skipIf(!want('drawn'))('drawn: the drawn castle near the size of a design site (44 x 19 x 44, 3 617 blocks), `!build design <name> instant yes`: read back, undone', async () => {
    await castleCase('drawn', undefined);
  }, 3_600_000);

  it.skipIf(!want('gothic'))('gothic: the gothic hill castle (70 x 53 x 78, over one part) `!build design <name> instant` from beside it: in parts, read back, undone', async () => {
    const b = bot!;
    // the design moved onto the flat area: its lowest cell at the ground's level, its middle at home
    const raw = JSON.parse(readFileSync(new URL('../unit/fixtures/design/gothic-hill-castle.json', import.meta.url), 'utf8')) as { at: number[]; digs: number[][]; digBoxes?: number[][]; site: { cells: number[][]; boxes?: number[][] }[]; asked?: object };
    const all = unpackDesign(raw)!;
    const cellsAt = designWant(all);
    const box0 = boxOf(cellsAt);
    const dx = home.x - Math.floor((box0.min.x + box0.max.x) / 2);
    const dy = F - 1 - box0.min.y;
    const dz = home.z - Math.floor((box0.min.z + box0.max.z) / 2);
    const mv = (c: number[]): number[] => c.map((v, i) => v + [dx, dy, dz][i % 3]!);
    const name = 'gothic_b36';
    const moved = {
      ...raw,
      name,
      at: mv(raw.at),
      digs: raw.digs.map(mv),
      ...(raw.digBoxes ? { digBoxes: raw.digBoxes.map(mv) } : {}),
      site: raw.site.map((g) => ({ ...g, cells: g.cells.map(mv), ...(g.boxes ? { boxes: g.boxes.map(mv) } : {}) })),
      asked: { ...raw.asked, x: home.x, y: F, z: home.z },
    };
    writeFileSync(join(designs, `${name}.json`), JSON.stringify(moved));
    const d = loadDesign(designs, name)!;
    const wantCells = designWant(d);
    const { min, max } = boxOf(wantCells);
    // (site work fills free cells only, as the builder does: a cell of it in the flat world's ground, not dug, stays)
    const placed = new Set(designPlaces(d).map((p) => k3(p.pos)));
    const dugCells = new Set(d.digs.map(([x, y, z]) => `${x},${y},${z}`));
    let ground = 0;
    for (const s of designSite(d))
      if (s.pos.y < F && !placed.has(k3(s.pos)) && !dugCells.has(k3(s.pos))) {
        wantCells.delete(k3(s.pos));
        ground++;
      }
    say(`gothic: ${ground} cells of site work in the ground left as they are`);
    say(`gothic: ${d.blocks} blocks, ${d.siteBlocks} of site work, ${d.digs.length} dug, ${wantCells.size} cells in ${max.x - min.x + 1} x ${max.y - min.y + 1} x ${max.z - min.z + 1} at ${min.x} ${min.y} ${min.z}`);
    const mid = { x: Math.floor((min.x + max.x) / 2), y: F, z: Math.floor((min.z + max.z) / 2) };
    await teleport(b, centre(mid));
    await clearArea(b.truth, mid, 48, Math.max(24, max.y - F + 2));
    // the hill it was drawn on: stone in each column up to under its lowest cell, and in every cell it digs (a torch
    // standing on the hill has its ground; the digs dig)
    const lowest = new Map<string, number>();
    for (const k of wantCells.keys()) {
      const [x, y, z] = k.split(',').map(Number) as [number, number, number];
      lowest.set(`${x},${z}`, Math.min(lowest.get(`${x},${z}`) ?? Infinity, y));
    }
    const fills: [number, number, number, number, number, number][] = [];
    for (let z = min.z; z <= max.z; z++) {
      let run: [number, number, number] | undefined; // x0, x1, top
      const flush = () => {
        if (run && run[2] >= F) fills.push([run[0], F, z, run[1], run[2], z]);
        run = undefined;
      };
      for (let x = min.x; x <= max.x + 1; x++) {
        const top = x > max.x ? undefined : (lowest.get(`${x},${z}`) ?? F) - 1;
        if (run && top === run[2]) run[1] = x;
        else {
          flush();
          if (top !== undefined) run = [x, x, top];
        }
      }
    }
    const dugRows = new Map<string, number[]>();
    for (const [x, y, z] of d.digs) dugRows.set(`${y},${z}`, [...(dugRows.get(`${y},${z}`) ?? []), x]);
    for (const [yz, xs] of dugRows) {
      const [y, z] = yz.split(',').map(Number) as [number, number];
      xs.sort((a, c) => a - c);
      let x0 = xs[0]!;
      for (let i = 1; i <= xs.length; i++)
        if (i === xs.length || xs[i] !== xs[i - 1]! + 1) {
          fills.push([x0, y, z, xs[i - 1]!, y, z]);
          if (i < xs.length) x0 = xs[i]!;
        }
    }
    const tt = Date.now();
    for (const f of fills) await truthLoaded(b.truth, 'fill', [...f, 'stone']);
    say(`gothic: the hill: ${fills.length} fills of stone in ${Math.round((Date.now() - tt) / 1000)} s`);
    await sleep(3000);
    const before = await checksum(b, min, max);
    // the bot 90 west of the castle: its far parts out of the server's reach (it walks), some not loaded when shown
    const start = { x: min.x - 90, y: F, z: mid.z };
    await teleport(b, centre(start));
    await clearArea(b.truth, { x: start.x + 20, z: start.z }, 24, 4);
    await sleep(4000);
    const rate = b.settings.get('buildInstantRate');
    b.settings.set('buildInstantRate', CASTLE_RATE);
    try {
      const r = await instant(b, 'gothic', `!build design ${name} instant`, 3_000_000);
      say(`gothic: walks ${r.logs.filter((l) => l.includes('walking to ')).length}; parts planned on the way ${r.logs.filter((l) => l.includes(' planned: ')).length}`);
      say(`gothic: the job's log ${r.logs.filter((l) => /instantly: |walking to /.test(l)).join(' || ')}`);
      // over the castle's middle, falling slowly (a courtyard may be far below): the server keeps its chunks loaded
      await buildCmd('effect', b.name, 'slow_falling', '1800', '0', 'true');
      const over = (x: number, z: number) => teleport(b, centre({ x, y: max.y + 3, z }));
      await over(mid.x, mid.z);
      await sleep(3000);
      // the server's cells first (the truth pack), then the bot's own end line: a cell the bot read wrong is named
      const diffs = await readBack(b, wantCells, 'gothic', over);
      if (OUT) writeFileSync(`${OUT}.commands`, `${r.logs.join('\n')}\n`);
      if (diffs) {
        // each cell the server holds wrong: the bot's own view of it and the commands whose box holds it
        const first = (await b.truth.blocksDiff(min, { x: max.x, y: min.y + 3, z: max.z }, (c) => wantCells.get(k3(c)) ?? '*')).first;
        for (const c of first.slice(0, 6) as { x: number; y: number; z: number; expected: string; actual: string }[]) {
          const seen = b.built.mobility!.world.blockAt(c)?.name;
          const cmds = r.logs.filter((l) => {
            const m = /command \/(fill|setblock|clone) (-?\d+) (-?\d+) (-?\d+)(?: (-?\d+) (-?\d+) (-?\d+))?(?: (-?\d+) (-?\d+) (-?\d+))?/.exec(l);
            if (!m) return false;
            const a = [m[2], m[3], m[4]].map(Number) as [number, number, number];
            const z2 = m[5] !== undefined && m[1] !== 'setblock' ? ([m[5], m[6], m[7]].map(Number) as [number, number, number]) : a;
            const inBox = (p: [number, number, number], q: [number, number, number]) => c.x >= Math.min(p[0], q[0]) && c.x <= Math.max(p[0], q[0]) && c.y >= Math.min(p[1], q[1]) && c.y <= Math.max(p[1], q[1]) && c.z >= Math.min(p[2], q[2]) && c.z <= Math.max(p[2], q[2]);
            if (m[1] === 'clone' && m[8] !== undefined) {
              const to = [m[8], m[9], m[10]].map(Number) as [number, number, number];
              return inBox(to, [to[0] + z2[0] - a[0], to[1] + z2[1] - a[1], to[2] + z2[2] - a[2]]);
            }
            return inBox(a, z2);
          });
          say(`gothic: ${c.x} ${c.y} ${c.z}: want ${c.expected}, the server ${c.actual}, the bot sees ${seen}; ${cmds.join(' || ')}`);
        }
      }
      for (const m of r.logs.join(' ').matchAll(/(-?\d+) (-?\d+) (-?\d+) ([a-z_]+) holds ([a-z_]+)/g)) {
        const c = await b.truth.ok<{ typeId: string; states: Record<string, unknown> }>('block', [Number(m[1]), Number(m[2]), Number(m[3])]);
        say(`gothic: the bot read ${m[0]}; the server has ${c.typeId} ${JSON.stringify(c.states)}`);
      }
      expect(r.preview.join(' ')).toMatch(/in \d+ parts of whole columns/);
      expect(diffs).toBe(0);
      expect(r.end).toMatch(/: done: .* over \d+ parts.*read back: every cell as planned/);
      // back to the west start: the undo walks to its parts as the build did
      await teleport(b, centre(start));
      await sleep(3000);
      await undo(b, 'gothic', min, max, before, { x: mid.x, y: max.y + 3, z: mid.z });
    } finally {
      b.settings.set('buildInstantRate', rate);
      await teleport(b, centre(home)).catch(() => undefined);
      await clearArea(b.truth, mid, 48, Math.max(24, max.y - F + 2)).catch(() => undefined);
      await buildCmd('effect', b.name, 'clear').catch(() => undefined);
    }
  }, 7_200_000);

  it.skipIf(!want('creative'))('creative: in creative the builder takes its blocks from the creative inventory: the chest and the carried items stay', async () => {
    const b = bot!;
    await clearArea(b.truth, home, 40, 24);
    await teleport(b, centre(home));
    await b.truth.ok('clear', [b.name]);
    // a home chest with what the house takes (it must stay full), and 5 cobblestone carried (they stay 5)
    const chest = { x: home.x + 3, y: F, z: home.z + 8 };
    await b.truth.ok('setblock', [chest.x, chest.y, chest.z, 'chest']);
    const p = shippedPresets().get('starter_house')!;
    for (const [item, n] of Object.entries(p.bill)) await truthLoaded(b.truth, 'chestput', [chest.x, chest.y, chest.z, item, Math.min(64, n), Math.ceil(n / 64)]);
    const before = (await b.truth.ok<{ counts: Record<string, number> }>('container', [chest.x, chest.y, chest.z])).counts;
    await sleep(1000);
    await b.command('!chests scan');
    await sleep(5000);
    await b.truth.ok('give', [b.name, 'cobblestone', 5]);
    const seen: string[] = [];
    const offs = ['set_player_game_type', 'update_player_game_type'].map((n) => b.conn.on(n, (p) => seen.push(`${n} ${JSON.stringify(p, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v))}`)));
    await buildCmd('gamemode', 'creative', b.name);
    await until(() => (/creative|^1$/.test(String(b.built.mobility!.world.self.gameMode)) ? true : undefined), 10_000, 'the bot sees creative').finally(() => {
      say(`creative: game mode packets: ${seen.join(' || ') || 'none'}; the bot's mode ${b.built.mobility!.world.self.gameMode}`);
      for (const off of offs) off();
    });
    const at = { x: home.x - 4, y: F, z: home.z - 10 };
    const from = b.said.length;
    const t0 = Date.now();
    await b.command(`!build preset starter_house ${at.x} ${at.y} ${at.z} 0`);
    const end = await b.reply((s) => /^build file starter_house .*: (done|stopped|failed)/.test(s) || s.startsWith("build: "), from, 1_200_000);
    await idle(b, 'creative: the build over').catch(() => undefined);
    say(`creative: ${Math.round((Date.now() - t0) / 1000)} s; ${b.said.slice(from).join(' || ')}`);
    const inv = await b.truth.counts(b.name);
    const box = await b.truth.ok<{ counts: Record<string, number> }>('container', [chest.x, chest.y, chest.z]);
    say(`creative: carried after ${JSON.stringify(inv)}; chest ${JSON.stringify(box.counts)}`);
    expect(end).toMatch(/: done/);
    expect(b.said.slice(from).join(' ')).not.toMatch(/food while building/); // (a creative player does not starve)
    expect(box.counts).toEqual(before);
    expect(inv.cobblestone ?? 0).toBeGreaterThanOrEqual(5);
    await buildCmd('gamemode', 'survival', b.name);
  }, 1_500_000);
});
