// On bds-core (docs/queue.md, docs/panel.md "Activity", decision 0115): the job queue and the standing goals on a real
// bot process, driven through the panel's API (POST /api/cmd, GET /api/jobs) as Activity does.
//   order     four jobs (a walk, a waypoint, a walk, a position) run one after another, each with its end line, the
//             gap between them measured
//   failure   a walk into a sealed bedrock box fails and the next job runs (`onfail next`, the default); with
//             `onfail stop` the same failure pauses the queue and `!queue resume` goes on
//   preempt   a `!goto` typed in the panel (Run now) while a queued walk runs: the walk is replaced (cancelled), the
//             queue holds while the typed walk runs, and goes on by itself when it has arrived, in one line (decision 0155)
//   partial   `!bring iron 20 home` with 8 in the one chest at home and `onfail stop`: the job ends partly done with why
//             (decision 0150), the queue pauses and says so, `!queue resume` goes on
//   restart   `!quit` while a queued walk runs, the CLI started again on the same config directory: the walk goes on
//             as its try 2 of 3 (decision 0153) and arrives, the next job runs
//   night     `!get iron_chestplate` as a queued job with `jobDusk` on: dusk ends its mine step and the bot walls in at
//             the shelter; the job stays running and the next job waits all night; at dawn the job goes on, ends, and
//             the next job runs
//   goal      `!set autoMilk on` from the panel, a cow by home and an empty bucket: a walk home ends, the milk chore
//             runs in the gap before the next job (the queue waits for it), then the next job
//   stall     decision 0152: `stallMinutes` 1 and a queued walk the test puts back at its start over and over (as a server
//             that rubber-bands a stuck client): the watchdog stops it, failed, ended by the watchdog, with why; the next
//             job runs; the stop is said in chat and is a note in the away block
//   brake     decision 0152: 3 deaths by `/kill` within the window, the last while a queued walk runs: the brake trips
//             (said once in chat, a note, its file beside the queue's), the next job waits; `!brake release` goes on
//   resume    decision 0153: a queued `!mine 16 iron_ore` restarted part way: the count mined is in the queue file while
//             it runs, the next try asks for the rest and the job ends done with 16 of 16 over 2 tries
//   death     decision 0153: a queued walk during which the bot is killed by `/kill`: after the respawn it goes on as its
//             try 2 of 3 and arrives (run after `brake`: its death would count towards that case's three)
// Env: P4_PANEL_PORT (default a random port in 10100..10109), P4_CASE=order,failure,... (a subset), P4_OUT=<file> (the
// measured lines appended), core-truth.ts (CORE_BDS_*). Needs BDS_E2E=1 and bds-core with the truth pack.
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomInt } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/connection/types.ts';
import type { PanelAway } from '../../src/health/panel/away.ts';
import type { JobsSummary, QueueJobView } from '../../src/health/panel/shared.ts';
import type { QueueData } from '../../src/tasks/queue.ts';
import type { PveTruth } from './pve-truth.ts';
import { centre, clearArea, coreCmd, CORE_CONTAINER, CORE_TARGET, E2E, FEET_Y, hdist, prepareServer, privateArea, sleep, until, waitOnline, type CoreCli } from './core-truth.ts';
import { connectObserver, panelClient, panelPort, quitPanelCli, startPanelCli, type Observer, type PanelCli } from './panel-e2e.ts';

const F = FEET_Y;
const ONLY = process.env.P4_CASE;
const want = (c: string): boolean => !ONLY || ONLY.split(',').includes(c);
const panel = panelClient(panelPort(process.env.P4_PANEL_PORT, 10100));

describe.skipIf(!E2E)('core: the job queue and the standing goals (Track P4)', () => {
  const area = privateArea();
  const HOME = { x: area.x, y: F, z: area.z };
  const at = (dx: number, dz: number): Vec3 => ({ x: HOME.x + dx, y: F, z: HOME.z + dz });
  const notes: string[] = [];
  let observer: Observer | undefined;
  let truth: PveTruth | undefined;
  let run: PanelCli | undefined;
  let cli: CoreCli | undefined;

  const jobs = (): Promise<JobsSummary> => panel.get<JobsSummary>('/api/jobs');
  const all = async (): Promise<QueueJobView[]> => {
    const q = (await jobs()).queue!;
    return [...q.ended, ...(q.running ? [q.running] : []), ...q.waiting];
  };
  const job = async (id: number): Promise<QueueJobView | undefined> => (await all()).find((j) => j.id === id);
  /** POST a command as the panel does; the replies. */
  const cmd = async (text: string): Promise<string[]> => {
    const r = await panel.cmd(text);
    expect(r.status, text).toBe(200);
    return r.body.replies;
  };
  /** `!queue add <c>`: the new job's id. */
  const add = async (c: string): Promise<number> => {
    const r = await cmd(`!queue add ${c}`);
    const m = /^queue: added #(\d+) /.exec(r.find((x) => x.startsWith('queue: added')) ?? '');
    expect(m, `${c}: ${r.join(' | ')}`).not.toBeNull();
    return Number(m![1]);
  };
  const ended = (j: QueueJobView | undefined): boolean => !!j && j.state !== 'waiting' && j.state !== 'running';
  const waitEnd = (id: number, ms: number): Promise<QueueJobView> => until(async () => {
    const j = await job(id);
    return ended(j) ? j : undefined;
  }, ms, `job #${id} ended`, 250);
  const waitState = (id: number, state: string, ms: number): Promise<QueueJobView> => until(async () => {
    const j = await job(id);
    return j?.state === state ? j : undefined;
  }, ms, `job #${id} ${state}`, 200);
  const pos = async (): Promise<Vec3> => (await truth!.pos(cli!.name)).location;
  const s = (ms: number | null | undefined): string => (ms === null || ms === undefined ? '-' : (ms / 1000).toFixed(1));
  const note = (line: string): void => {
    notes.push(line);
    console.log(`[p4] ${line}`);
  };
  /** Each case starts from a clean, empty queue at HOME by day, no home or shelter. */
  async function fresh(): Promise<void> {
    await coreCmd('time', 'set', 'noon');
    await cmd('!queue pause');
    await cmd('!stop');
    await cmd('!queue clear');
    await cmd('!queue clear ended');
    await cmd('!queue onfail next');
    await cmd('!home clear');
    await cmd('!shelter clear');
    await cmd('!set autoMilk off');
    await cmd('!set nightShell off');
    await coreCmd('clear', cli!.name);
    await coreCmd('kill', '@e[type=item]');
    await coreCmd('kill', '@e[type=cow]');
    await truth!.tp(cli!.name, centre(HOME), 0, 0);
    await sleep(1500);
    await cmd('!queue resume');
  }

  /** The queue's own directory (the e2e CLI runs with --no-config: BEDROCKBOT_QUEUE_DIR keeps the queue across the restart). */
  const qdir = mkdtempSync(join(tmpdir(), 'bot-e2e-p4-queue-'));
  async function start(dir?: string, name?: string): Promise<void> {
    const keep = process.env.BEDROCKBOT_QUEUE_DIR;
    process.env.BEDROCKBOT_QUEUE_DIR = qdir;
    try {
      run = startPanelCli(panel, { prefix: 'bot-e2e-p4-', args: ['--walk'], ...(dir ? { dir } : {}), ...(name ? { name } : {}) });
    } finally {
      if (keep === undefined) delete process.env.BEDROCKBOT_QUEUE_DIR;
      else process.env.BEDROCKBOT_QUEUE_DIR = keep;
    }
    cli = run.cli;
    await waitOnline(truth!, cli.name);
    await panel.healthy();
    await until(async () => ((await jobs()).on ? true : undefined), 20_000, 'the queue on the panel');
  }

  beforeAll(async () => {
    await prepareServer({ time: 'noon' });
    observer = await connectObserver(`P4Obs${randomInt(1000, 9999)}`, CORE_TARGET, CORE_CONTAINER);
    truth = observer.truth;
    await truth.tp(observer.name, { x: HOME.x + 0.5, y: F, z: HOME.z - 30 + 0.5 }, 0, 0); // outside the area, and within 4 chunks of all of it (a server at the default tick distance, such as bds-reg, keeps it loaded)
    await clearArea(truth, HOME, 24, 6);
    await truth.fill({ x: HOME.x - 24, y: F - 1, z: HOME.z - 24 }, { x: HOME.x + 24, y: F - 1, z: HOME.z + 24 }, 'grass_block');
    await start();
    await truth.tp(cli!.name, centre(HOME), 0, 0);
    await cmd('!set autoFood off'); // the food chore would hunt on the flat world's empty plain (not what this suite tests)
  }, 120_000);

  afterAll(async () => {
    await quitPanelCli(panel, cli).catch(() => undefined);
    cli?.kill();
    await coreCmd('time', 'set', 'noon').catch(() => undefined);
    await coreCmd('kill', '@e[type=cow]').catch(() => undefined);
    await truth?.cleanup().catch(() => undefined);
    await clearArea(truth!, HOME, 24, 6).catch(() => undefined);
    await truth?.fill({ x: HOME.x - 24, y: F - 1, z: HOME.z - 24 }, { x: HOME.x + 24, y: F - 1, z: HOME.z + 24 }, 'grass_block').catch(() => undefined);
    await observer?.close();
    run?.cleanup();
    rmSync(qdir, { recursive: true, force: true });
    const text = `[panel-queue e2e] port ${panel.port}, area cell ${area.cell}\n  ${notes.join('\n  ')}\n`;
    console.log(text);
    if (process.env.P4_OUT) appendFileSync(process.env.P4_OUT, text);
  }, 90_000);

  it.runIf(want('order'))('order: four jobs run one after another, each with its end line', async () => {
    await fresh();
    const a = at(10, 0);
    const b = at(0, 10);
    const t0 = Date.now();
    const ids = [await add(`!goto ${a.x} ${a.y} ${a.z}`), await add('!wp set p4q'), await add(`!goto ${b.x} ${b.y} ${b.z}`), await add('!pos')];
    const last = await waitEnd(ids[3]!, 120_000);
    const list = await all();
    const js = ids.map((id) => list.find((j) => j.id === id)!);
    for (const j of js) expect(j.state, `${j.command}: ${j.end}`).toBe('done');
    for (let i = 1; i < js.length; i++) expect(js[i]!.startedAt!).toBeGreaterThanOrEqual(js[i - 1]!.endedAt!);
    expect(hdist(await pos(), { x: b.x + 0.5, z: b.z + 0.5 })).toBeLessThan(1.5);
    expect(js[1]!.end).toMatch(/^waypoint p4q set to /);
    const wp = (await cmd('!wp p4q'))[0]!;
    const m = /(-?\d+) (-?\d+) (-?\d+)/.exec(wp)!;
    expect(Math.hypot(Number(m[1]) - a.x, Number(m[3]) - a.z)).toBeLessThanOrEqual(1);
    expect(last.end).toMatch(/^pos /);
    const gaps = js.slice(1).map((j, i) => s(j.startedAt! - js[i]!.endedAt!));
    note(`order: GET /api/jobs (the jobs topic's snapshot) ${JSON.stringify(await jobs()).length} bytes with ${(await all()).length} jobs and ${(await jobs()).goals.length} goals`);
    note(`order: ${js.map((j) => `#${j.id} ${j.command} ${j.state} in ${s(j.endedAt! - j.startedAt!)} s (${j.end})`).join('; ')}; gaps ${gaps.join(', ')} s; ${s(Date.now() - t0)} s in all`);
    await cmd('!wp del p4q').catch(() => undefined);
  }, 180_000);

  it.runIf(want('failure'))('failure: a failed job is followed by the next (onfail next); onfail stop pauses the queue', async () => {
    await fresh();
    // a sealed bedrock block 12 blocks off, its walls 5 thick: the cell inside is out of reach from anywhere outside
    // (a goto that ends within reach of a cell it cannot enter is done with a note: the navigator's rule)
    const c = at(-12, 0);
    await truth!.fill({ x: c.x - 5, y: F - 1, z: c.z - 5 }, { x: c.x + 5, y: F + 5, z: c.z + 5 }, 'bedrock');
    await truth!.fill({ x: c.x, y: F, z: c.z }, { x: c.x, y: F + 1, z: c.z }, 'air');
    try {
      const f1 = await add(`!goto ${c.x} ${c.y} ${c.z}`);
      const n1 = await add('!craft diamond_sword');
      const n2 = await add('!pos');
      const j1 = await waitEnd(f1, 120_000);
      const j2 = await waitEnd(n1, 60_000);
      const j3 = await waitEnd(n2, 60_000);
      note(`failure (next): #${j1.id} ${j1.state} in ${s(j1.endedAt! - j1.startedAt!)} s (${j1.end}); #${j2.id} ${j2.state} (${j2.end}); #${j3.id} ${j3.state} (${j3.end})`);
      expect(j1.state).toBe('failed');
      expect(j2.state).toBe('failed');
      expect(j3.state).toBe('done');
      // onfail stop: the failure pauses the queue
      await cmd('!queue onfail stop');
      await truth!.tp(cli!.name, centre(HOME), 0, 0);
      const f2 = await add('!craft diamond_sword');
      const n3 = await add('!pos');
      const k1 = await waitEnd(f2, 60_000);
      expect(k1.state).toBe('failed');
      await sleep(8000);
      const q = (await jobs()).queue!;
      expect(q.paused).toBe(true);
      expect(q.why).toBe(`#${f2} failed`);
      expect((await job(n3))?.state).toBe('waiting');
      await cmd('!queue resume');
      const k2 = await waitEnd(n3, 30_000);
      expect(k2.state).toBe('done');
      note(`failure (stop): #${k1.id} failed (${k1.end}); the queue paused (${q.why}); after !queue resume #${k2.id} ${k2.state} ${s(k2.startedAt! - k1.endedAt!)} s after the failure`);
    } finally {
      await truth!.fill({ x: c.x - 5, y: F, z: c.z - 5 }, { x: c.x + 5, y: F + 5, z: c.z + 5 }, 'air');
      await truth!.fill({ x: c.x - 5, y: F - 1, z: c.z - 5 }, { x: c.x + 5, y: F - 1, z: c.z + 5 }, 'grass_block');
      await cmd('!queue onfail next');
    }
  }, 300_000);

  it.runIf(want('partial'))('partial: a job that gets less than it was asked for ends partly done; onfail stop pauses the queue and says why', async () => {
    await fresh();
    // home with one chest of 8 iron ingots: `!bring iron 20` can bring 8 of 20
    const chest = at(3, 0);
    await cmd(`!home set ${HOME.x} ${HOME.y} ${HOME.z}`);
    await truth!.fill(chest, chest, 'chest');
    await coreCmd('replaceitem', 'block', String(chest.x), String(chest.y), String(chest.z), 'slot.container', '0', 'iron_ingot', '8');
    try {
      const sc = await add('!chests scan');
      const js = await waitEnd(sc, 120_000);
      note(`partial: the scan ${js.state} (${js.end})`);
      await cmd('!queue onfail stop');
      const t0 = Date.now();
      const b1 = await add('!bring iron 20 home');
      const n1 = await add('!pos');
      const j1 = await waitEnd(b1, 180_000);
      await sleep(3000);
      const q = (await jobs()).queue!;
      const said = (await panel.state()).chat.map((c) => c.text).find((t) => t.startsWith(`queue: paused: #${b1} `));
      note(`partial: #${j1.id} ${j1.command} ${j1.state} in ${s(j1.endedAt! - j1.startedAt!)} s (why: ${j1.why}; end: ${j1.end}); the queue ${q.paused ? `paused (${q.why})` : 'not paused'}; said "${said}"; ${s(Date.now() - t0)} s in all`);
      expect(j1.state).toBe('partial');
      expect(j1.why).toMatch(/^got 8 of 20 iron: only 8 were in the chests I know/);
      expect(q.paused).toBe(true);
      expect(q.why).toBe(`#${b1} partly done`);
      expect(said).toMatch(new RegExp(`^queue: paused: #${b1} !bring iron 20 home partly done \\(got 8 of 20`));
      expect((await job(n1))?.state).toBe('waiting');
      await cmd('!queue resume');
      expect((await waitEnd(n1, 30_000)).state).toBe('done');
    } finally {
      await truth!.fill(chest, chest, 'air');
      await cmd('!queue onfail next');
      await cmd('!home clear');
    }
  }, 300_000);

  it.runIf(want('preempt'))('preempt: a command typed in the panel runs first; the queued walk is replaced; the queue goes on by itself when the typed walk ends, in one line', async () => {
    await fresh();
    const d = at(20, 20);
    const e = at(-12, 6);
    const w1 = await add(`!goto ${d.x} ${d.y} ${d.z}`);
    const w2 = await add('!pos');
    await waitState(w1, 'running', 30_000);
    await until(async () => (hdist(await pos(), { x: HOME.x + 0.5, z: HOME.z + 0.5 }) > 3 ? true : undefined), 30_000, 'the queued walk under way');
    const t0 = Date.now();
    const replies = await cmd(`!goto ${e.x} ${e.y} ${e.z}`);
    const q = (await jobs()).queue!;
    expect(q.paused).toBe(false); // decision 0155: held, never paused
    const j1 = await waitEnd(w1, 30_000);
    expect(j1.state).toBe('cancelled');
    expect(j1.end).toMatch(/^!goto was typed/);
    const held = await until(async () => (await jobs()).queue!.hold ?? undefined, 10_000, 'the hold while the typed walk runs', 200);
    expect(held).toBe('!goto runs: the queue goes on when it ends');
    expect((await job(w2))?.state).toBe('waiting');
    await until(async () => (hdist(await pos(), { x: e.x + 0.5, z: e.z + 0.5 }) < 1.5 ? true : undefined), 60_000, 'the typed walk arrived');
    const arrived = Date.now() - t0;
    const j2 = await waitEnd(w2, 30_000);
    expect(j2.state).toBe('done');
    const lines = (await panel.state()).chat.filter((c) => c.ts >= t0).map((c) => c.text); // this case's lines only
    const said = lines.find((t) => t.startsWith('queue: !goto has ended'));
    expect(said).toBe(`queue: !goto has ended, so the queue goes on (next #${w2} !pos)`);
    expect(lines.some((t) => t.startsWith('queue: paused'))).toBe(false);
    note(`preempt: the typed !goto replied ${JSON.stringify(replies)}; #${j1.id} ${j1.state} (${j1.end}); held "${held}"; the typed walk arrived ${s(arrived)} s after it was sent; the queue said "${said}"; #${w2} started ${s(j2.startedAt! - t0 - arrived)} s after the arrival, ${j2.state}`);
  }, 180_000);

  it.runIf(want('restart'))('restart: the running walk goes on after a restart as its next try; the next job runs', async () => {
    await fresh();
    const g = at(-20, -20);
    const r1 = await add(`!goto ${g.x} ${g.y} ${g.z}`);
    const r2 = await add('!pos');
    await waitState(r1, 'running', 30_000);
    await until(async () => (hdist(await pos(), { x: HOME.x + 0.5, z: HOME.z + 0.5 }) > 3 ? true : undefined), 30_000, 'the queued walk under way');
    const dir = run!.dir;
    const kept = /queue: kept in (.+?\.json)/.exec(cli!.output())?.[1];
    expect(kept, cli!.output().split('\n').filter((l) => l.includes('queue')).join('\n')).toBeDefined();
    expect(readdirSync(qdir).filter((x) => !x.endsWith('.brake.json'))).toHaveLength(1); // decision 0152: the brake's file beside it
    const file = kept!;
    const before = JSON.parse(readFileSync(file, 'utf8')) as QueueData;
    expect(before.jobs.find((j) => j.id === r1)?.state).toBe('running');
    const was = await pos();
    const t0 = Date.now();
    await quitPanelCli(panel, cli);
    await start(dir, cli!.name); // the same player
    const back = Date.now() - t0;
    await truth!.tp(cli!.name, centre({ x: Math.floor(was.x), y: F, z: Math.floor(was.z) }), 0, 0); // where it was (a joining player may be put at the world spawn)
    // decision 0153: the walk is the same job going on: its try 2 of 3 after 10 s
    const w1 = await job(r1);
    const j1 = await waitEnd(r1, 120_000).catch(async (e: unknown) => {
      note(`restart: no end: ${JSON.stringify((await jobs()).queue)}; log: ${cli!.output().split('\n').filter((l) => /queue|WARN|ERROR/.test(l)).slice(-15).join(' | ')}`);
      throw e;
    });
    const j2 = await waitEnd(r2, 60_000);
    const said = await chatLine((t) => t.startsWith(`queue: #${r1} `) && t.includes('try 2 of 3'));
    const end = await chatLine((t) => t.startsWith(`queue: #${r1} `) && t.includes(' after '));
    const log = cli!.output().split('\n').filter((l) => l.includes(`queue: #${r1} `)).slice(0, 6);
    note(`restart: back online ${s(back)} s after !quit, #${r1} ${w1?.state} (try ${w1?.try} of ${w1?.tries}); chat "${said}" then "${end}"; #${r1} ${j1.state} (${j1.end}) ${s(j1.endedAt! - t0)} s after the quit; #${r2} ${j2.state} ${s(j2.startedAt! - j1.endedAt!)} s after it; log: ${log.map((l) => l.replace(/^.*?queue:/, 'queue:')).join(' | ')}`);
    expect(w1?.state).toBe('waiting');
    expect(w1?.try).toBe(2);
    expect(said).toBe(`queue: #${r1} !goto ${g.x} ${g.y} ${g.z}: try 2 of 3 in 10 s (the bot restarted)`);
    expect(j1.state, `${j1.end} / ${j1.why}`).toBe('done');
    expect(j1.try).toBeGreaterThanOrEqual(2);
    expect(j1.end).toMatch(/\(\d tries\)$/);
    expect(hdist(await pos(), { x: g.x + 0.5, z: g.z + 0.5 })).toBeLessThan(1.5);
    expect(j2.state).toBe('done');
  }, 240_000);

  it.runIf(want('night'))('night: a queued !get job pauses for the night with jobDusk; the queue waits; both go on at dawn', async () => {
    await fresh();
    const shelter = at(-6, 0);
    await cmd('!set jobDusk on');
    await cmd('!set nightShell on');
    await cmd(`!shelter set ${shelter.x} ${shelter.y} ${shelter.z}`);
    for (let i = 0; i < 8; i++) await truth!.fill({ x: HOME.x + 4 + (i % 4), y: F - 1, z: HOME.z - 6 + Math.floor(i / 4) }, { x: HOME.x + 4 + (i % 4), y: F - 1, z: HOME.z - 6 + Math.floor(i / 4) }, 'iron_ore');
    for (const [item, n] of [['stone_pickaxe', 1], ['crafting_table', 1], ['cobblestone', 26], ['oak_planks', 8], ['coal', 2]] as const) await coreCmd('give', cli!.name, item, String(n));
    await sleep(1000);
    await coreCmd('time', 'set', '11900');
    const t0 = Date.now();
    const g1 = await add('!get iron_chestplate');
    const g2 = await add('!pos');
    await waitState(g1, 'running', 30_000);
    // dusk once the mine step has its first ore
    await until(async () => {
      const st = await panel.state();
      const ore = (st.inventory?.slots ?? []).filter((x) => x?.name === 'raw_iron').reduce((n, x) => n + (x?.count ?? 0), 0);
      return ore >= 1 && st.stack.some((p) => p.name === 'mine') ? true : undefined;
    }, 90_000, 'the mine step with its first ore', 200);
    await coreCmd('time', 'set', '12100');
    const pauseLine = await until(async () => (await panel.state()).chat.map((c) => c.text).find((t) => t.includes('paused for the night')), 90_000, 'the pause line', 500);
    const pausedS = (Date.now() - t0) / 1000;
    // the night: the job stays running, the next job waits
    await sleep(15_000);
    const night = (await jobs()).queue!;
    expect(night.running?.id).toBe(g1);
    expect(night.waiting.map((j) => j.id)).toEqual([g2]);
    expect(night.paused).toBe(false);
    const t1 = Date.now();
    await coreCmd('time', 'set', '23100');
    const j1 = await waitEnd(g1, 480_000);
    const j2 = await waitEnd(g2, 60_000);
    note(`night: ${pauseLine} (${pausedS.toFixed(1)} s after the add); in the night #${g1} ${night.running?.state} with ${night.waiting.length} waiting, the queue not paused; dawn: #${g1} ${j1.state} ${s(j1.endedAt! - t1)} s after the clock went to 23100 (${j1.end}); #${g2} ${j2.state} ${s(j2.startedAt! - j1.endedAt!)} s after it`);
    expect(j1.state).toBe('done');
    expect(j1.end).toMatch(/^get iron_chestplate: done in .*paused for 1 night/);
    expect(j2.state).toBe('done');
    expect(j2.startedAt!).toBeGreaterThanOrEqual(j1.endedAt!);
  }, 720_000);

  it.runIf(want('goal'))('goal: autoMilk turned on from the panel runs between two jobs; the queue waits for it', async () => {
    await fresh();
    await cmd(`!home set ${HOME.x} ${HOME.y} ${HOME.z}`);
    await coreCmd('give', cli!.name, 'bucket', '1');
    await truth!.tp(cli!.name, centre(at(30, 0)), 0, 0); // over 16 from home: the chore does not want
    await truth!.summon('cow', { x: HOME.x + 3.5, y: F, z: HOME.z + 3.5 });
    expect(await cmd('!set autoMilk on')).toEqual([expect.stringMatching(/autoMilk/) as string]);
    const q0 = (await jobs()).queue!;
    expect(q0.paused).toBe(false); // `!set` is an answer: it does not pause the queue
    const a1 = await add(`!goto ${HOME.x} ${HOME.y} ${HOME.z}`);
    const a2 = await add('!pos');
    // sample the milk goal's relation to the queue until the second job ends
    const relations = new Set<string>();
    const j2 = await until(async () => {
      const v = await jobs();
      const milk = v.goals.find((g) => g.id === 'milk');
      if (milk) relations.add(milk.relation);
      return v.queue!.ended.find((x) => x.id === a2);
    }, 150_000, 'the second job ended', 200).catch(async (e: unknown) => {
      note(`goal: no end: ${JSON.stringify(await jobs())}; log: ${cli!.output().split('\n').filter((l) => /milk|queue|WARN/.test(l)).slice(-15).join(' | ')}`);
      throw e;
    });
    const j1 = (await job(a1))!;
    expect(j1.state).toBe('done');
    expect(j2.state).toBe('done');
    const v = await jobs();
    const milk = v.goals.find((g) => g.id === 'milk')!;
    if (milk.lastS === null) note(`goal: the chore did not run: ${JSON.stringify(milk)}; relations seen ${[...relations].join(', ')}; #${a1} ${j1.endedAt} #${a2} ${j2.startedAt}; log: ${cli!.output().split('\n').filter((l) => /milk|chore|queue|WARN/.test(l)).slice(-20).join(' | ')}`);
    expect(milk.on).toBe(true);
    expect(milk.lastS).not.toBeNull();
    const choreEnd = milk.lastAt! + milk.lastS! * 1000;
    // the chore ran after the first job's walk ended (the queue's poll sees that end up to 250 ms late) and before the second
    expect(milk.lastAt!).toBeGreaterThanOrEqual(j1.endedAt! - 300);
    expect(j2.startedAt!).toBeGreaterThanOrEqual(choreEnd);
    const st = await panel.state();
    const milkBuckets = (st.inventory?.slots ?? []).filter((x) => x?.name === 'milk_bucket').length;
    // the fault this case caught: "no cow near home" judged before home's area was seen, then 10 minutes of back-off
    const chore = cli!.output().split('\n').filter((l) => l.includes('milk chore:'));
    const looks = chore.filter((l) => l.includes('looking for a cow near home')).map((l) => l.replace(/^.*milk chore: /, ''));
    note(`goal: #${a1} ${j1.state}; the milk chore started ${s(milk.lastAt! - j1.endedAt!)} s after its walk ended and ran ${milk.lastS} s (${milk.lastLine}); #${a2} started ${s(j2.startedAt! - choreEnd)} s after the chore ended; relations seen ${[...relations].join(', ')}; ${milkBuckets} milk bucket(s) carried; looks before the verdict: ${looks.length ? looks.join(' | ') : 'none (the cow was in view)'}`);
    expect(chore.filter((l) => l.includes('next look in 10 min')), chore.join('\n')).toEqual([]);
    expect(milkBuckets).toBe(1);
    await cmd('!set autoMilk off');
  }, 240_000);

  const away = (): Promise<PanelAway> => panel.get<PanelAway>('/api/away');
  const chatLine = async (p: (t: string) => boolean): Promise<string | undefined> => (await panel.state()).chat.map((c) => c.text).find(p);

  it.runIf(want('stall'))('stall: a queued walk that gets nowhere is stopped by the watchdog, failed with why; the next job runs; a note', async () => {
    await fresh();
    await cmd('!set stallMinutes 1');
    const start = centre(HOME);
    const g = at(20, 0);
    // the walk is put back at its start over and over: it walks, but never gets nearer than its first steps
    let holding = true;
    let tps = 0;
    const loop = (async () => {
      while (holding) {
        await truth!.tp(cli!.name, start, 0, 0).catch(() => undefined);
        tps++;
      }
    })();
    try {
      const t0 = Date.now();
      const w1 = await add(`!goto ${g.x} ${g.y} ${g.z}`);
      const n1 = await add('!pos');
      const started = (await waitState(w1, 'running', 30_000)).startedAt!;
      const j1 = await waitEnd(w1, 300_000);
      holding = false;
      await loop;
      const j2 = await waitEnd(n1, 60_000);
      const said = await chatLine((t) => t.startsWith('goto: stopped, nothing changed'));
      const n = await until(async () => (await away()).notes.find((x) => x.kind === 'queue.failed' && x.title.startsWith(`job #${w1} `)), 20_000, 'the stall as a note', 250);
      const log = cli!.output().split('\n').filter((l) => l.includes('watchdog:')).map((l) => l.replace(/^.*?watchdog:/, 'watchdog:'));
      note(`stall: #${j1.id} ${j1.state}, ended by ${j1.endedBy}, ${s(j1.endedAt! - started)} s after it started (${tps} teleports back); why: ${j1.why}; end: ${j1.end}; #${j2.id} ${j2.state} ${s(j2.startedAt! - j1.endedAt!)} s after it; chat "${said}"; note "${n.title}: ${n.body}"; log: ${log.join(' | ')}; ${s(Date.now() - t0)} s in all`);
      expect(j1.state).toBe('failed');
      expect(j1.endedBy).toBe('watchdog');
      expect(j1.why).toMatch(/^nothing changed for 1 min since \d\d:\d\d \(.+\): see what holds it up, then run it again$/);
      expect(j1.end).toMatch(/^goto: stopped, nothing changed for 1 min since /);
      expect(said).toBeDefined();
      expect(n.title).toBe(`job #${w1} !goto ${g.x} ${g.y} ${g.z} stalled`);
      expect(j2.state).toBe('done');
      expect(log.some((l) => l.startsWith('watchdog: goto stopped: nothing changed'))).toBe(true);
    } finally {
      holding = false;
      await loop;
      await cmd('!set stallMinutes default');
    }
  }, 420_000);

  it.runIf(want('brake'))('brake: 3 deaths within 30 min trip it; the queue holds; !brake release goes on', async () => {
    await fresh();
    const brakeFile = (): { on?: boolean; deaths?: number[] } | undefined => {
      const f = readdirSync(qdir).find((x) => x.endsWith('.brake.json'));
      return f ? (JSON.parse(readFileSync(join(qdir, f), 'utf8')) as { on?: boolean; deaths?: number[] }) : undefined;
    };
    const before = (await cmd('!brake'))[0] ?? '';
    expect(before).toMatch(/^brake: off; deaths 0 of 3 in 30 min/);
    const t0 = Date.now();
    /** A death by /kill; back at HOME once it has respawned (this server respawns it at the world spawn). */
    const kill = async (back: boolean): Promise<void> => {
      await coreCmd('kill', cli!.name);
      await sleep(4000);
      if (back) {
        await truth!.tp(cli!.name, centre(HOME), 0, 0);
        await sleep(1500);
      }
    };
    await kill(true);
    await kill(true);
    const mid = (await cmd('!brake'))[0] ?? '';
    expect(mid).toMatch(/^brake: off; deaths 2 of 3 in 30 min/);
    const g = at(20, 10);
    const w1 = await add(`!goto ${g.x} ${g.y} ${g.z}`);
    const n1 = await add('!pos');
    await waitState(w1, 'running', 30_000);
    await until(async () => (hdist(await pos(), { x: HOME.x + 0.5, z: HOME.z + 0.5 }) > 3 ? true : undefined), 30_000, 'the queued walk under way');
    const tKill = Date.now();
    await kill(false);
    const j1 = await waitEnd(w1, 30_000);
    const said = await until(() => chatLine((t) => t.startsWith('brake: I stopped working: 3 deaths in')), 20_000, 'the brake line', 250);
    const n = await until(async () => (await away()).notes.find((x) => x.kind === 'brake.tripped'), 20_000, 'the brake as a note', 250);
    await sleep(8000);
    const q = (await jobs()).queue!;
    const status = (await cmd('!brake'))[0] ?? '';
    const file = brakeFile();
    note(`brake: 3 deaths in ${s(tKill - t0)} s; the walk #${w1} ${j1.state}, ended by ${j1.endedBy} (${j1.why}); chat "${said}" (${(await panel.state()).chat.filter((c) => c.text.startsWith('brake: I stopped')).length} time); note "${n.title}: ${n.body}" ${s(n.ts - tKill)} s after the kill; the next job ${(await job(n1))?.state} 8 s later, the queue's hold "${q.hold}"; !brake "${status}"; the file on=${String(file?.on)}`);
    expect(j1.state).toBe('failed');
    expect(['death', 'brake']).toContain(j1.endedBy);
    expect(n.title).toBe('the bot stopped working (the brake)');
    expect((await job(n1))?.state).toBe('waiting');
    expect(q.hold).toMatch(/^the brake is on \(3 deaths in .+\): !brake release goes on$/);
    expect(status).toMatch(/^brake: on for .+: 3 deaths in .+; the queue waits, the jobs stopped; !brake release lets me work again$/);
    expect(file?.on).toBe(true);
    const tRel = Date.now();
    const rel = await cmd('!brake release');
    expect(rel[0]).toMatch(/^brake: released; the queue goes on/);
    const j2 = await waitEnd(n1, 60_000);
    expect(j2.state).toBe('done');
    const after = (await cmd('!brake'))[0] ?? '';
    expect(after).toMatch(/^brake: off; deaths 0 of 3 in 30 min/);
    expect(brakeFile()?.on).toBe(false);
    note(`brake: !brake release "${rel[0]}"; #${j2.id} ${j2.state} ${s(j2.startedAt! - tRel)} s after the release; then "${after}"`);
  }, 240_000);

  it.runIf(want('resume'))('resume: a queued mine restarted part way goes on with the count still wanted and ends done with the total', async () => {
    await fresh();
    const N = 16;
    // 16 iron ore in the ground in a 4 x 4 patch beside home, a stone pickaxe
    await truth!.fill({ x: HOME.x + 3, y: F - 1, z: HOME.z - 2 }, { x: HOME.x + 6, y: F - 1, z: HOME.z + 1 }, 'iron_ore');
    await coreCmd('give', cli!.name, 'stone_pickaxe');
    await sleep(1500);
    const m = await add(`!mine ${N} iron_ore`);
    await waitState(m, 'running', 30_000);
    const kept = /queue: kept in (.+?\.json)/.exec(cli!.output())?.[1];
    expect(kept).toBeDefined();
    const fileJob = (): QueueData['jobs'][number] | undefined => (JSON.parse(readFileSync(kept!, 'utf8')) as QueueData).jobs.find((j) => j.id === m);
    // the count mined is in the file while it runs
    const mid = await until(() => {
      const j = fileJob();
      return j?.state === 'running' && (j.got ?? 0) >= 5 ? j : undefined;
    }, 120_000, 'five mined (the queue file)', 200);
    const dir = run!.dir;
    const was = await pos();
    const t0 = Date.now();
    await quitPanelCli(panel, cli);
    const atQuit = fileJob();
    await start(dir, cli!.name);
    await truth!.tp(cli!.name, centre({ x: Math.floor(was.x), y: F, z: Math.floor(was.z) }), 0, 0);
    // this server takes the rejoined bot for a new player (the world spawn, an empty inventory: seen 2026-11-30), so the
    // pickaxe is given again when it is gone; the mine counts blocks mined, not what is carried
    await sleep(1500);
    const carried = ((await panel.state()).inventory?.slots ?? []).filter((x) => x !== null).map((x) => `${x.name} ${x.count}`);
    if (!carried.some((x) => x.startsWith('stone_pickaxe'))) await coreCmd('give', cli!.name, 'stone_pickaxe');
    const w = await job(m);
    const said = await until(() => chatLine((t) => t.startsWith(`queue: #${m} `) && t.includes('try 2 of 3')), 20_000, 'the retry line', 250);
    const j = await waitEnd(m, 180_000).catch(async (e: unknown) => {
      note(`resume: no end: ${JSON.stringify((await jobs()).queue)}; log: ${cli!.output().split('\n').filter((l) => /queue|mine|WARN|ERROR/.test(l)).slice(-15).join(' | ')}`);
      throw e;
    });
    const end = await chatLine((t) => t.startsWith(`queue: #${m} `) && t.includes(' after 2 tries'));
    const left = N - (atQuit?.got ?? 0);
    const ran = cli!.output().split('\n').find((l) => l.includes(`queue: #${m} `) && l.includes('starts ('));
    note(`resume: ${mid.got} of ${N} in the file while it ran, ${atQuit?.got} at the quit; carried after the rejoin: ${carried.join(', ') || 'nothing'}; #${m} ${w?.state} after the start; chat "${said}"; the next try "${ran?.replace(/^.*?queue:/, 'queue:')}"; #${m} ${j.state} (${j.end}) ${s(j.endedAt! - t0)} s after the quit; chat "${end}"`);
    expect(w?.state).toBe('waiting');
    expect(said).toBe(`queue: #${m} !mine ${N} iron_ore: try 2 of 3 in 10 s (the bot restarted; ${atQuit?.got} of ${N} done: going on with !mine ${left} iron_ore)`);
    expect(ran).toContain(`!mine ${left} iron_ore`);
    expect(j.state, `${j.end} / ${j.why}`).toBe('done');
    expect(j.try).toBe(2);
    expect(j.end).toMatch(new RegExp(`\\(2 tries, ${N} of ${N} in all\\)$`));
    expect(end).toBe(`queue: #${m} !mine ${N} iron_ore done after 2 tries (${N} of ${N})`);
  }, 360_000);

  it.runIf(want('death'))('death: a queued walk the bot dies in goes on after the respawn as its next try and arrives', async () => {
    await fresh();
    const g = at(20, -15);
    const w1 = await add(`!goto ${g.x} ${g.y} ${g.z}`);
    const n1 = await add('!pos');
    await waitState(w1, 'running', 30_000);
    await until(async () => (hdist(await pos(), { x: HOME.x + 0.5, z: HOME.z + 0.5 }) > 3 ? true : undefined), 30_000, 'the queued walk under way');
    const was = await pos();
    const tKill = Date.now();
    await coreCmd('kill', cli!.name);
    const w = await waitState(w1, 'waiting', 30_000);
    const tWait = Date.now();
    await sleep(4000);
    await truth!.tp(cli!.name, centre({ x: Math.floor(was.x), y: F, z: Math.floor(was.z) }), 0, 0); // back from the world spawn
    const said = await until(() => chatLine((t) => t.startsWith(`queue: #${w1} `) && t.includes('try 2 of 3')), 20_000, 'the retry line', 250);
    const j1 = await waitEnd(w1, 120_000);
    const j2 = await waitEnd(n1, 60_000);
    const started = cli!.output().split('\n').find((l) => l.includes(`queue: #${w1} `) && l.includes('starts (try 2'));
    note(`death: the walk #${w1} waited for its next try ${s(tWait - tKill)} s after the kill (try ${w.try} of ${w.tries}); chat "${said}"; "${started?.replace(/^.*?queue:/, 'queue:')}"; #${w1} ${j1.state} (${j1.end}) ${s(j1.endedAt! - tKill)} s after the kill; #${n1} ${j2.state}`);
    expect(said).toBe(`queue: #${w1} !goto ${g.x} ${g.y} ${g.z}: try 2 of 3 in 10 s (the bot died)`);
    expect(j1.state, `${j1.end} / ${j1.why}`).toBe('done');
    expect(j1.try).toBe(2);
    expect(hdist(await pos(), { x: g.x + 0.5, z: g.z + 0.5 })).toBeLessThan(1.5);
    expect(j2.state).toBe('done');
  }, 240_000);
});
