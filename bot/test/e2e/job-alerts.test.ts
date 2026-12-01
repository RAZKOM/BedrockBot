// On bds-core (docs/processes.md "When a long job ends short" and "Working without getting anywhere"): an owner test
// player in the game, the times shortened for the test (jobAlertTimes: a job counts as long after 5 s, the work clock
// says after 4 s with no work, its repeat after 2 min). The bot, a stone pickaxe in hand, is told `!mine iron_ore 8`
// from the console with 2 iron ore 28 blocks off and no other:
//   1. while it walks there, its count of blocks mined stands still: the owner gets `the mine has mined nothing for
//      ...` as a whisper, job.nowork is recorded;
//   2. it mines: the owner gets `the mine is mining again ...`, job.working;
//   3. it ends partly done (2 of 8) after more than 5 s: the owner gets `mine ended partly done after ...` once as a
//      whisper, job.long is recorded and is a note; a player who is not an owner hears none of it.
// Needs BDS_E2E=1. Env: CORE_BDS_HOST / CORE_BDS_PORT / CORE_BDS_CONTAINER (core-truth.ts).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { events } from '../../src/events/bus.ts';
import type { BotEvent } from '../../src/events/registry.ts';
import { noteFor } from '../../src/health/panel/notes.ts';
import { jobAlertTimes } from '../../src/tasks/process/watchdog.ts';
import { clearArea, connectPlayer, E2E, FEET_Y, prepareServer, privateArea, startCoreBot, teleport, truthLoaded, uniqueName, until, type CoreBot } from './core-truth.ts';

type Player = Awaited<ReturnType<typeof connectPlayer>>;
interface Got {
  type: string;
  from: string;
  text: string;
}

const NOWORK = 'the mine has mined nothing for';
const AGAIN = 'the mine is mining again';
const LONG = 'mine ended partly done after';

describe.skipIf(!E2E)('core: a long job that ended short and a job that gets nowhere reach the owners', () => {
  const measurements: string[] = [];
  const seen: BotEvent[] = [];
  const saved = { ...jobAlertTimes };
  let off: (() => void) | undefined;
  let bot: CoreBot | undefined;
  const ownerName = uniqueName('JaOwner');
  let owner: Player | undefined;
  let other: Player | undefined;
  const got = new Map<string, Got[]>();
  const area = privateArea();

  function watch(p: Player): void {
    const list: Got[] = [];
    got.set(p.name, list);
    p.conn.on('text', (t) => list.push({ type: String(t.type), from: (t.source_name ?? '').replace(/§./g, ''), text: String(t.message ?? '').replace(/§./g, '') }));
  }
  const fromBot = (p: Player, head: string): Got[] => got.get(p.name)!.filter((g) => g.from === bot!.name && g.text.startsWith(head));

  beforeAll(async () => {
    await prepareServer({ time: 'noon' });
    off = events.subscribe((e) => {
      if (e.kind.startsWith('job.')) seen.push(e);
    });
    jobAlertTimes.longMs = 5_000;
    jobAlertTimes.workMs = 4_000;
    jobAlertTimes.repeatMs = 120_000;
    bot = await startCoreBot('CoreJobs', {}, { owners: [ownerName] });
    owner = await connectPlayer(ownerName);
    watch(owner);
    other = await connectPlayer(uniqueName('JaOther'));
    watch(other);
    const F = FEET_Y;
    await teleport(bot, { x: area.x + 0.5, y: F + 6, z: area.z + 0.5 });
    await clearArea(bot.truth, { x: area.x + 14, y: F, z: area.z }, 20, 6);
    await teleport(bot, { x: area.x + 0.5, y: F, z: area.z + 0.5 });
    await bot.truth.ok('give', [bot.name, 'stone_pickaxe', 1]);
    await bot.truth.ok('give', [bot.name, 'bread', 8]);
    await truthLoaded(bot.truth, 'fill', [area.x + 28, F - 1, area.z, area.x + 28, F - 1, area.z + 1, 'iron_ore']);
  }, 180_000);

  afterAll(async () => {
    Object.assign(jobAlertTimes, saved);
    off?.();
    if (bot) {
      await truthLoaded(bot.truth, 'fill', [area.x + 28, FEET_Y - 1, area.z, area.x + 28, FEET_Y - 1, area.z + 1, 'grass_block']).catch(() => undefined);
      await bot.stop().catch(() => undefined);
    }
    for (const p of [owner, other]) await p?.close().catch(() => undefined);
    console.log(`measurements:\n  ${measurements.join('\n  ')}`);
  }, 60_000);

  it('the work line while it walks, the over line once it mines, the long line once when it ends short', async () => {
    const b = bot!;
    const t0 = Date.now();
    await b.command('!mine iron_ore 8');
    const nowork = await until(() => fromBot(owner!, NOWORK)[0], 60_000, 'the work line to the owner', 100);
    measurements.push(`work line ${Date.now() - t0} ms after the command [${nowork.type}]: ${nowork.text}`);
    expect(nowork.type).toBe('whisper');
    expect(nowork.text).toMatch(/^the mine has mined nothing for \d+ min \(.*\): !status shows more, !mine stop stops it$/);
    const again = await until(() => fromBot(owner!, AGAIN)[0], 120_000, 'the over line to the owner', 100);
    measurements.push(`over line ${Date.now() - t0} ms after the command [${again.type}]: ${again.text}`);
    expect(again.type).toBe('whisper');
    const long = await until(() => fromBot(owner!, LONG)[0], 180_000, 'the long line to the owner', 100);
    measurements.push(`long line ${Date.now() - t0} ms after the command [${long.type}]: ${long.text}`);
    expect(long.type).toBe('whisper');
    expect(long.text).toMatch(/^mine ended partly done after \d+ min: got 2 of 8 iron_ore/);
    await new Promise((r) => setTimeout(r, 5_000));
    expect(fromBot(owner!, LONG)).toHaveLength(1);
    // a player who is not an owner hears none of the owners' lines
    expect([...fromBot(other!, NOWORK), ...fromBot(other!, AGAIN), ...fromBot(other!, LONG)]).toEqual([]);
    const kinds = seen.map((e) => e.kind);
    measurements.push(`events: ${kinds.join(', ')}`);
    expect(kinds).toEqual(expect.arrayContaining(['job.nowork', 'job.working', 'job.long']));
    const longEv = seen.find((e) => e.kind === 'job.long')!;
    expect(longEv.data).toMatchObject({ job: 'mine', state: 'partial' });
    const note = noteFor(longEv)!;
    measurements.push(`note: ${note.title} | ${note.body}`);
    expect(note.title).toMatch(/^job mine partly done after /);
  }, 300_000);
});
