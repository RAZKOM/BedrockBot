// On bds-core (decision 0150, docs/processes.md "How a job ended"): the lines a job ends with tell the truth and read
// whole, in a scene like the one the panel's screenshots were taken in (a hut with a double chest and a barrel at
// home, an 11 x 11 wheat field, a pond, 7 trees placed by command within 25 blocks).
//   spawn    the bot starts next to home (1.5 blocks off): no chore goes home before the blocks round home are
//            loaded, and nothing fails that way
//   chests   `!chests scan` counts the double chest once (read 2 of 2)
//   goto     a queued `!goto` to a waypoint whose cell cannot be stood on (a block where the head goes) ends next to
//            it: done, `arrived next to` (never `arrived at`), with why and how far, in full
//   natural  `!goto` to a cell of natural sand (sand where the head goes too) ends next to it, the sand left in place
//   help     a queued `!help` (a framed block) ends with plain words: no colour codes or rules in its end line
//   logs     `!get 4 oak_log` with the placed trees inside the base: the end line says that the base's trees are left
//            alone (protectRadius), or the bot gets the logs
//   farm     `!queue add !farm` is accepted (it ends by itself once nothing is ready) and the field is farmed
//   queue    `!queue`'s ended jobs are cut at a word, with "..." and their brackets closed
//   respawn  the bot dies far off and comes back at its spawn point 1.5 blocks from home: it is home, no walk home
//            fails while the columns round home are sent again
// Env: TR1_PANEL_PORT (default a random port in 10700..10709), TR1_CASE=spawn,chests,... (a subset), TR1_OUT=<file>
// (the measured lines appended), core-truth.ts (CORE_BDS_*). Needs BDS_E2E=1 and bds-core with the truth pack.
import { appendFileSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/connection/types.ts';
import type { JobsSummary, QueueJobView } from '../../src/health/panel/shared.ts';
import type { PveTruth } from './pve-truth.ts';
import { coreCmd, CORE_CONTAINER, CORE_TARGET, E2E, FEET_Y, prepareServer, privateArea, sleep, truthLoaded, until, waitOnline, type CoreCli } from './core-truth.ts';
import { connectObserver, panelClient, panelPort, quitPanelCli, startPanelCli, type Observer, type PanelCli } from './panel-e2e.ts';

const Y = FEET_Y;
const ONLY = process.env.TR1_CASE;
const want = (c: string): boolean => !ONLY || ONLY.split(',').includes(c);
const panel = panelClient(panelPort(process.env.TR1_PANEL_PORT, 10700));

/** A line cut short with a bracket left open (`... cannot be stood on (no`): what is wrong with it, else undefined. */
function cutMidWord(line: string): string | undefined {
  const opens = (line.match(/\(/g) ?? []).length;
  const closes = (line.match(/\)/g) ?? []).length;
  return opens !== closes ? `brackets ${opens} open, ${closes} closed` : undefined;
}

describe.skipIf(!E2E)('core: the lines a job ends with', () => {
  const cell = process.env.TR1_CELL === undefined ? privateArea().cell : Number(process.env.TR1_CELL);
  const O = { x: 16384 + 256 * (cell % 8) + 128, z: 16384 + 256 * Math.floor(cell / 8) + 128 };
  const at = (dx: number, dz: number, dy = 0): string => `${O.x + dx} ${Y + dy} ${O.z + dz}`;
  const cmdc = (line: string): Promise<void> => coreCmd(...line.split(' '));
  const HOME: Vec3 = { x: O.x - 7, y: Y, z: O.z - 5 };
  const SPAWN: Vec3 = { x: HOME.x + 0.5 + 1.5, y: Y, z: HOME.z + 0.5 };
  const WOODS: Vec3 = { x: O.x + 20, y: Y, z: O.z - 5 };
  const notes: string[] = [];
  let observer: Observer | undefined;
  let truth: PveTruth | undefined;
  let run: PanelCli | undefined;
  let cli: CoreCli | undefined;
  /** When the second run's bot was put next to home, right after its spawn. */
  let placedAt = 0;

  const note = (line: string): void => {
    notes.push(line);
    console.log(`[tr1] ${line}`);
  };
  const jobs = (): Promise<JobsSummary> => panel.get<JobsSummary>('/api/jobs');
  const job = async (id: number): Promise<QueueJobView | undefined> => {
    const q = (await jobs()).queue!;
    return [...q.ended, ...(q.running ? [q.running] : []), ...q.waiting].find((j) => j.id === id);
  };
  const cmd = async (text: string): Promise<string[]> => {
    const r = await panel.cmd(text);
    expect(r.status, text).toBe(200);
    return r.body.replies;
  };
  const add = async (c: string): Promise<{ id?: number; replies: string[] }> => {
    const r = await cmd(`!queue add ${c}`);
    const m = /^queue: added #(\d+) /.exec(r.find((x) => x.startsWith('queue: added')) ?? '');
    return { ...(m ? { id: Number(m[1]) } : {}), replies: r };
  };
  const waitEnd = (id: number, ms: number): Promise<QueueJobView> =>
    until(async () => {
      const j = await job(id);
      return j && j.state !== 'waiting' && j.state !== 'running' ? j : undefined;
    }, ms, `job #${id} ended`, 300);
  /** The bot's chat lines since `ts`. */
  const chatSince = async (ts: number): Promise<string[]> => (await panel.state()).chat.filter((l) => l.ts >= ts).map((l) => l.text);
  const waitChat = (ts: number, match: (s: string) => boolean, ms: number, what: string): Promise<string> =>
    until(async () => (await chatSince(ts)).find(match), ms, what, 300);

  async function start(dir?: string): Promise<void> {
    run = startPanelCli(panel, { prefix: 'bot-e2e-tr1-', ...(run ? { name: run.cli.name } : {}), args: ['--walk', '--home', `${HOME.x},${HOME.y},${HOME.z}`], events: true, ...(dir ? { dir } : {}) });
    cli = run.cli;
    await waitOnline(truth!, cli.name);
  }

  beforeAll(async () => {
    await prepareServer({ time: 'noon' });
    await cmdc(`tickingarea add ${at(-40, -40, -4)} ${at(40, 40, 30)} tr1lines`);
    observer = await connectObserver(`Tr1Obs${randomInt(1000, 9999)}`, CORE_TARGET, CORE_CONTAINER);
    truth = observer.truth;
    await truth.tp(observer.name, { x: O.x - 14.5, y: Y, z: O.z + 28.5 }, 270, 0);
    await sleep(3000);
    for (const a of [0, 8, 16, 24]) await cmdc(`fill ${at(-30, -30, a)} ${at(30, 30, a + 7)} air`);
    await cmdc(`fill ${at(-30, -30, -2)} ${at(30, 30, -2)} dirt`);
    await cmdc(`fill ${at(-30, -30, -1)} ${at(30, 30, -1)} grass_block`);
    await cmdc(`kill @e[type=!player,x=${O.x},y=${Y},z=${O.z},r=48]`);
    // the hut (as the screenshots' scene): planks, a doorway north, a double chest and a barrel inside
    await cmdc(`fill ${at(-10, -8, -1)} ${at(-4, -2, 3)} oak_planks hollow`);
    await cmdc(`fill ${at(-11, -9, 4)} ${at(-3, -1, 4)} spruce_planks`);
    await cmdc(`fill ${at(-10, -8, -1)} ${at(-4, -2, -1)} spruce_planks`);
    await cmdc(`setblock ${at(-7, -8)} air`);
    await cmdc(`setblock ${at(-7, -8, 1)} air`);
    await cmdc(`setblock ${at(-9, -3)} chest`);
    await cmdc(`setblock ${at(-8, -3)} chest`);
    await cmdc(`setblock ${at(-5, -3)} barrel`);
    await cmdc(`replaceitem block ${at(-9, -3)} slot.container 0 iron_ingot 64`);
    await cmdc(`replaceitem block ${at(-8, -3)} slot.container 1 cobblestone 64`);
    await cmdc(`replaceitem block ${at(-5, -3)} slot.container 0 wheat 48`);
    await cmdc(`replaceitem block ${at(-5, -3)} slot.container 2 wheat_seeds 32`);
    // the field south of the hut, its water in the middle, a fence round it
    await cmdc(`fill ${at(-13, 3, -1)} ${at(-3, 13, -1)} farmland`);
    await cmdc(`setblock ${at(-8, 8, -1)} water`);
    await cmdc(`fill ${at(-13, 3)} ${at(-3, 13)} wheat ["growth"=7]`);
    await cmdc(`setblock ${at(-8, 8)} air`);
    await cmdc(`fill ${at(-14, 2)} ${at(-2, 2)} oak_fence`);
    await cmdc(`fill ${at(-14, 14)} ${at(-2, 14)} oak_fence`);
    await cmdc(`fill ${at(-14, 2)} ${at(-14, 14)} oak_fence`);
    await cmdc(`fill ${at(-2, 2)} ${at(-2, 14)} oak_fence`);
    await cmdc(`setblock ${at(-8, 2)} fence_gate`);
    await cmdc(`fill ${at(4, -12, -2)} ${at(11, -6, -1)} water`);
    for (const [dx, dz, f] of [
      [10, 6, 'oak_tree_feature'],
      [15, 0, 'oak_tree_feature'],
      [8, 18, 'birch_tree_feature'],
      [16, 12, 'oak_tree_feature'],
      [-20, -16, 'birch_tree_feature'],
      [-22, 2, 'oak_tree_feature'],
      [12, -22, 'spruce_tree_feature'],
    ] as const)
      await cmdc(`place feature minecraft:${f} ${at(dx, dz)}`);
    // the waypoint whose cell cannot be stood on: a planks block where the head goes
    await cmdc(`setblock ${WOODS.x} ${Y + 1} ${WOODS.z} oak_planks`);
    // the bot (home set) joins at the world's spawn and is put 1.5 blocks from home at once, as the screenshots' scene
    // did: a chore that went home from the spawn must not end in a failure next to it
    await start();
    await truth.tp(cli!.name, SPAWN, 90, 0);
    placedAt = Date.now();
    await panel.healthy(30_000);
    for (const g of ['iron_pickaxe', 'iron_axe', 'iron_hoe', 'iron_sword', 'bread 16', 'wheat_seeds 12', 'torch 16']) await cmdc(`give ${cli!.name} ${g}`);
  }, 300_000);

  afterAll(async () => {
    await quitPanelCli(panel, cli);
    await cmdc(`fill ${at(-30, -30, -1)} ${at(30, 30, -1)} grass_block`).catch(() => undefined);
    for (const a of [0, 8, 16, 24]) await cmdc(`fill ${at(-30, -30, a)} ${at(30, 30, a + 7)} air`).catch(() => undefined);
    await cmdc(`kill @e[type=!player,x=${O.x},y=${Y},z=${O.z},r=48]`).catch(() => undefined);
    await cmdc('tickingarea remove tr1lines').catch(() => undefined);
    await observer?.close().catch(() => undefined);
    run?.cleanup();
    if (process.env.TR1_OUT) appendFileSync(process.env.TR1_OUT, `${notes.join('\n')}\n`);
  }, 120_000);

  it.runIf(want('spawn'))('spawn: a fresh spawn next to home sends no walk home that fails', async () => {
    await sleep(Math.max(0, placedAt + 30_000 - Date.now()));
    const out = cli!.output().split('\n');
    const homeLines = out.filter((l) => /returning home|home (failed|done)|job\.(failed|done).*home|no way there|goto/i.test(l));
    const pos = (await truth!.pos(cli!.name)).location;
    note(`spawn: ${homeLines.length} home lines in 30 s after the bot was put 1.5 from home, at ${pos.x.toFixed(1)} ${pos.y.toFixed(1)} ${pos.z.toFixed(1)} (home ${HOME.x} ${HOME.y} ${HOME.z})`);
    for (const l of homeLines) note(`  ${l.slice(0, 300)}`);
    const tl = await panel.get<{ groups?: { head?: string; end?: string; state?: string; by?: string }[] }>('/api/timeline?hours=1').catch(() => ({ groups: [] }));
    const fails = (tl.groups ?? []).filter((g) => /home/i.test(`${g.head ?? ''}`) && (g.state ?? '').includes('failed'));
    for (const g of fails) note(`  timeline: ${JSON.stringify(g).slice(0, 300)}`);
    expect(homeLines.filter((l) => /no way there|home failed/i.test(l)), homeLines.join('\n')).toEqual([]);
    expect(fails).toEqual([]);
  }, 60_000);

  it.runIf(want('chests'))('chests: a double chest is counted once', async () => {
    const t0 = Date.now();
    const { id, replies } = await add('!chests scan');
    expect(id, replies.join(' | ')).toBeDefined();
    const j = await waitEnd(id!, 120_000);
    const line = await waitChat(t0, (s) => /^chests: \d+ within/.test(s), 10_000, 'the chests line').catch(() => '');
    note(`chests: #${id} ${j.state}: end "${j.end ?? ''}", why "${j.why ?? ''}"; line "${line}"`);
    expect(`${j.end ?? ''} ${j.why ?? ''}`).toMatch(/read 2 of 2/);
    expect(line).toMatch(/^chests: 2 within/);
  }, 150_000);

  it.runIf(want('goto'))('goto: a waypoint whose cell cannot be stood on ends done next to it, saying so and why', async () => {
    await cmd(`!wp set woods ${WOODS.x} ${WOODS.y} ${WOODS.z}`);
    const t0 = Date.now();
    const { id, replies } = await add('!goto woods');
    expect(id, replies.join(' | ')).toBeDefined();
    const j = await waitEnd(id!, 120_000);
    const said = await waitChat(t0, (s) => /^(stopped near|arrived at|arrived next to) woods/.test(s), 10_000, 'the goto end line').catch(() => '');
    const pos = (await truth!.pos(cli!.name)).location;
    const off = Math.hypot(pos.x - (WOODS.x + 0.5), pos.z - (WOODS.z + 0.5));
    note(`goto: #${id} ${j.state} in ${((j.endedAt! - j.startedAt!) / 1000).toFixed(1)} s, ${off.toFixed(2)} from the cell; why "${j.why ?? ''}"; said "${said}"`);
    expect(j.state).toBe('done');
    expect(j.why ?? '').toMatch(/cannot be stood on \(no head room: oak_planks over it\): stopped [\d.]+ blocks from it/);
    expect(said).toMatch(/^arrived next to woods \(\S+ \S+ \S+\) \(its cell cannot be stood on: no head room: oak_planks over it; stopped [\d.]+ blocks from it\)$/);
    expect(cutMidWord(j.why ?? '')).toBeUndefined();
  }, 150_000);

  it.runIf(want('natural'))('natural: !goto into a natural block ends next to it and digs nothing out', async () => {
    // the Realm 2026-12-01: `!goto` into natural sand dug the sand out and said `arrived at`
    const SAND: Vec3 = { x: O.x + 24, y: Y, z: O.z + 6 };
    await cmdc(`setblock ${SAND.x} ${Y} ${SAND.z} sand`);
    await cmdc(`setblock ${SAND.x} ${Y + 1} ${SAND.z} sand`);
    await truth!.tp(cli!.name, { x: O.x + 0.5, y: Y, z: O.z + 6.5 }, 270, 0);
    await sleep(2000);
    const t0 = Date.now();
    await cmd(`!goto ${SAND.x} ${SAND.y} ${SAND.z}`);
    const said = await waitChat(t0, (s) => /^(stopped near|arrived at|arrived next to|unreachable)/.test(s), 90_000, 'the goto end line');
    const pos = (await truth!.pos(cli!.name)).location;
    const off = Math.hypot(pos.x - (SAND.x + 0.5), pos.z - (SAND.z + 0.5));
    const feet = await truthLoaded<{ typeId: string }>(truth!, 'block', [SAND.x, SAND.y, SAND.z]);
    const head = await truthLoaded<{ typeId: string }>(truth!, 'block', [SAND.x, SAND.y + 1, SAND.z]);
    note(`natural: ${((Date.now() - t0) / 1000).toFixed(1)} s, ${off.toFixed(2)} from the cell, the cell ${feet.typeId} / ${head.typeId}; said "${said}"`);
    expect(said).toMatch(/^arrived next to /);
    expect(feet.typeId).toBe('minecraft:sand');
    expect(head.typeId).toBe('minecraft:sand');
    expect(off).toBeGreaterThan(0.6);
    expect(off).toBeLessThan(4);
    await cmdc(`fill ${SAND.x} ${Y} ${SAND.z} ${SAND.x} ${Y + 1} ${SAND.z} air`);
  }, 150_000);

  it.runIf(want('help'))('help: a queued !help ends with its own words, no colour codes or rules', async () => {
    const { id, replies } = await add('!help');
    expect(id, replies.join(' | ')).toBeDefined();
    const j = await waitEnd(id!, 60_000);
    note(`help: #${id} ${j.state}: end "${j.end ?? ''}"`);
    expect(j.state).toBe('done');
    expect(j.end ?? '').not.toMatch(/§|====/);
    const lines = await cmd('!queue');
    const ended = lines.find((l) => l.startsWith('ended:')) ?? '';
    note(`help: ${ended}`);
    expect(ended).not.toMatch(/§|====/);
  }, 90_000);

  it.runIf(want('logs'))('logs: !get 4 oak_log with the trees in the base says so', async () => {
    await cmdc(`clear ${cli!.name} oak_log`);
    await cmdc(`clear ${cli!.name} birch_log`);
    await truth!.tp(cli!.name, { x: HOME.x + 0.5, y: Y, z: HOME.z + 0.5 }, 0, 0);
    await sleep(2000);
    const t0 = Date.now();
    await cmd('!get 4 oak_log');
    const end = await waitChat(t0, (s) => /^(get|gather)\b/.test(s) && /\b(done|failed|stopped|short|already)\b/.test(s), 300_000, 'the get end line').catch((e: Error) => `none: ${e.message}`);
    await cmd('!get stop').catch(() => undefined);
    const lines = await chatSince(t0);
    note(`logs: ${((Date.now() - t0) / 1000).toFixed(0)} s: "${end}"`);
    for (const l of lines) note(`  said: ${l.slice(0, 300)}`);
    const out = cli!.output().split('\n').filter((l) => /gather|tree|forest|obtain|\bget\b/i.test(l)).slice(-30);
    for (const l of out) note(`  log: ${l.slice(0, 300)}`);
    expect(end).not.toMatch(/^none/);
    // `!get <logs>` runs `!gather`: its line is the end line; with every tree near in the base it says so
    expect(end).toMatch(/done|no trees within 48 blocks outside the base: the \d+ trees? near stands? within \d+ blocks of home/);
    const walks = cli!.output().split('\n').filter((l) => l.includes('walking to a forest') && Date.parse(l.slice(0, 24)) >= t0);
    note(`logs: ${walks.length} forest walks`);
    expect(walks).toEqual([]);
    expect(lines.join('\n')).not.toMatch(/no trees within 48 blocks(?! outside)/);
  }, 360_000);

  it.runIf(want('farm'))('farm: !queue add !farm is held and ends by itself', async () => {
    await truth!.tp(cli!.name, { x: HOME.x + 0.5, y: Y, z: HOME.z + 0.5 }, 0, 0);
    await sleep(1500);
    const t0 = Date.now();
    const { id, replies } = await add('!farm');
    note(`farm: add -> ${replies.join(' | ')}`);
    expect(id, replies.join(' | ')).toBeDefined();
    const j = await waitEnd(id!, 600_000);
    note(`farm: #${id} ${j.state} in ${((Date.now() - t0) / 1000).toFixed(0)} s: end "${j.end ?? ''}", why "${j.why ?? ''}"`);
    expect(j.state).toBe('done');
  }, 660_000);

  it.runIf(want('queue'))('queue: the ended jobs read whole', async () => {
    const lines = await cmd('!queue');
    for (const l of lines) note(`queue: ${l}`);
    const ended = lines.find((l) => l.startsWith('ended:')) ?? '';
    for (const part of ended.replace(/^ended: /, '').split(/; (?=#\d+ )/)) expect(cutMidWord(part), part).toBeUndefined();
    const q = (await jobs()).queue!;
    for (const j of q.ended) {
      note(`queue: /api/jobs #${j.id} ${j.command} ${j.state}: end "${j.end ?? ''}", why "${j.why ?? ''}"`);
      expect(cutMidWord(j.end ?? ''), j.end ?? '').toBeUndefined();
      expect(cutMidWord(j.why ?? ''), j.why ?? '').toBeUndefined();
    }
  }, 30_000);

  it.runIf(want('respawn'))('respawn: a respawn 1.5 blocks from home is home, and no walk home fails', async () => {
    // the bot's spawn point 1.5 blocks from home; it dies far off (out of the cell), so after the respawn the columns
    // round home are sent again while the walk home after a death starts (the respawn hook, a chore going home)
    await cmdc(`spawnpoint ${cli!.name} ${Math.floor(SPAWN.x)} ${Y} ${Math.floor(SPAWN.z)}`);
    await truth!.tp(cli!.name, { x: O.x + 0.5, y: Y, z: O.z + 3000.5 }, 0, 0);
    await sleep(4000);
    const from = cli!.output().length;
    await cmdc(`kill ${cli!.name}`);
    await sleep(30_000);
    const out = cli!.output().slice(from).split('\n');
    const homeLines = out.filter((l) => /return(ing)? home|no way there|unreachable|job\.(failed|finished).*home/i.test(l));
    const pos = (await truth!.pos(cli!.name)).location;
    const off = Math.hypot(pos.x - (HOME.x + 0.5), pos.z - (HOME.z + 0.5));
    note(`respawn: ${homeLines.length} home lines in 30 s; the bot at ${pos.x.toFixed(1)} ${pos.y.toFixed(1)} ${pos.z.toFixed(1)}, ${off.toFixed(2)} from home`);
    for (const l of homeLines) note(`  ${l.slice(0, 300)}`);
    const tl = await panel.get<{ groups?: { head?: string; end?: string; state?: string }[] }>('/api/timeline?hours=1').catch(() => ({ groups: [] }));
    const fails = (tl.groups ?? []).filter((g) => /home/i.test(`${g.head ?? ''}`) && (g.state ?? '').includes('failed'));
    for (const g of fails) note(`  timeline: ${JSON.stringify(g).slice(0, 300)}`);
    await cmdc(`clearspawnpoint ${cli!.name}`).catch(() => undefined);
    expect(off).toBeLessThan(3);
    expect(homeLines.filter((l) => /no way there|return home: (?!arrived)|job\.failed.*home/i.test(l)), homeLines.join('\n')).toEqual([]);
    expect(fails).toEqual([]);
  }, 90_000);
});
