// e2e (tag @bds), Track RF48 (Realm check 44), docs/dev/pve.md "The way home rules" (`jobHome`): an owner's `!unload`
// at a chest at hand, 20 blocks off home, takes well under a second; the bot walks home after the idle time as after a
// long job. On the Realm such an `!unload` (0.54 s) 22.5 off home left the bot there 5 min 25 s: the 20-tick poll that
// armed the walk home never saw a job that started and ended between two looks. On bds-home (flat, peaceful, truth
// pack): the home of home-truth.ts (buildHome), a chest 20 blocks east of home holding 1 oak plank, homeChestRadius 24
// so `!chests scan` reads it; the bot stands where the unload opens the chest (no walk) with 64 oak planks, `!unload`
// (about 0.5 s), and the loop waits up to JOB_HOME_IDLE_MS + 30 s for the bot to stand within 3 of home. CYCLES (4)
// times: on the old code the poll catches a job of half a second about every other time.
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts), RF48_BEFORE=1 (the old code's run: only
// notes, no expectations), RF48_CYCLES (4), RF48_COUNT (planks given, 64),
// RF48_LOG=1 (the job's log lines in the notes).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JOB_HOME_IDLE_MS } from '../../src/tasks/pve.ts';
import { E2E_VERSION } from './env.ts';
import { buildHome, clearAreaHome, E2E, FEET_Y, prepareServer, privateArea, removeHome, startHomeBot, teleport, truthLoaded, until, type HomeBot, type HomeLayout } from './home-truth.ts';

const F = FEET_Y;
const BEFORE = process.env.RF48_BEFORE === '1';
const CYCLES = Number(process.env.RF48_CYCLES ?? 4);
/** planks given for each `!unload` (whole stacks of 64 and the rest). */
const COUNT = Number(process.env.RF48_COUNT ?? 64);
/** RF48_LOG=1: the bot's log lines during each job in the notes, stamped from the command (ms). */
const LOG = process.env.RF48_LOG === '1';
/** The chest off home: 20 east of the home point (more than JOB_HOME_AT 8, within the home area of 24). */
const OFF = 20;
/** The cell the unload walks to before opening the chest (seen on bds-home: a step of 3 blocks from the side, 21 ticks). */
const STAND = (c: { x: number; z: number }): { x: number; y: number; z: number } => ({ x: c.x - 0.5, y: F, z: c.z - 0.5 });

describe.skipIf(!E2E)('@bds Track RF48: a short `!unload` 20 off home walks the bot home after the idle time', () => {
  const area = privateArea();
  const notes: string[] = [];
  let bot: HomeBot | undefined;
  let L: HomeLayout | undefined;

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('Rf48Home');
    bot = b;
    b.settings.set('autoUnload', 'off');
    b.settings.set('homeChestRadius', 24);
    L = await buildHome(b, area);
    b.task.home!.set(L.home);
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      const far = { x: area.x + OFF, z: area.z };
      await truthLoaded(bot.truth, 'container', [far.x, F, far.z, 'clear']).catch(() => undefined);
      await clearAreaHome(bot.truth, far, 4, 4).catch(() => undefined);
      await removeHome(bot, L, area);
      await bot.stop();
    }
    process.stdout.write(`[rf48-unload-home e2e] BDS ${E2E_VERSION}, area cell ${area.cell}${BEFORE ? ' (before)' : ''}\n  ${notes.join('\n  ')}\n`);
  }, 120_000);

  it(`${CYCLES} owner's \`!unload\`s at a chest at hand ${OFF} off home: each walks home after the idle time (Realm: stayed 5 min)`, async () => {
    const b = bot!;
    const l = L!;
    const mob = b.built.mobility!;
    const chest = { x: area.x + OFF, y: F, z: area.z };
    await clearAreaHome(b.truth, { x: chest.x, z: chest.z }, 4, 4);
    await truthLoaded(b.truth, 'set', [chest.x, chest.y, chest.z, 'chest']);
    await b.truth.chestPut(chest, 'oak_planks', 1);
    let from = b.said.length;
    await b.command('!chests scan');
    const scan = await b.reply((s) => /^chests: \d+ within /.test(s), from, 120_000);
    notes.push(`scan: ${scan}`);
    expect(b.home.memory().get(chest)).toBeDefined();
    const homeAt = (): number => {
      const p = b.task.position()!;
      return Math.hypot(l.home.x + 0.5 - p.x, l.home.z + 0.5 - p.z);
    };
    let walked = 0;
    for (let i = 1; i <= CYCLES; i++) {
      // nothing running (the last cycle's walk home runs on to within 2 of home after the check below saw 3)
      await until(() => (b.processes.active === undefined && b.processes.userProcesses().length === 0 && b.processes.find('home').length === 0 ? true : undefined), 60_000, 'no process running');
      await b.truth.ok('clear', [b.name]);
      const tpFrom = b.logs.length;
      // the home chore's own jobs (the session's scan, a rescan of a chest the truth changed) run once the bot stands
      // idle in the home area and walk it home after (Track RF45): let them run, then stand by the chest again
      let chores = 0;
      for (let tries = 0; ; tries++) {
        await teleport(b, STAND(chest)); // where the unload stands to open it: no walk, the job about 0.5 s (the Realm's)
        await mob.loop.waitTicks(60);
        if (b.processes.active === undefined && homeAt() >= OFF - 2) break;
        if (tries >= 3) break;
        chores++;
        await until(() => (b.processes.active === undefined && b.processes.find('home').length === 0 ? true : undefined), 90_000, 'the home chore done');
      }
      const atTp = homeAt();
      for (let left = COUNT; left > 0; left -= 64) await b.truth.ok('give', [b.name, 'oak_planks', Math.min(64, left)]);
      await until(() => (mob.world.inventory.count('oak_planks') >= COUNT ? true : undefined), 10_000, `${COUNT} oak planks`);
      const before = (await b.truth.box(chest)).counts.oak_planks ?? 0;
      const start = homeAt();
      // the case is a job at a chest at hand, out of the home point's reach (else it is a walk there and back)
      if (start < OFF - 2) {
        notes.push(`cycle ${i}: ${atTp.toFixed(1)} off home after the teleport, ${start.toFixed(1)} at the command; the log since the teleport:`, ...b.logs.slice(tpFrom).map((x) => `    ${x}`));
        throw new Error(`cycle ${i}: the bot stands ${start.toFixed(1)} off home, not by the chest`);
      }
      const logFrom = b.logs.length;
      from = b.said.length;
      // the unload process seen alive, polled every 20 ms (its time, near enough)
      const seen: number[] = [];
      const stamped: string[] = [];
      let logAt = b.logs.length;
      const t0 = Date.now();
      const watch = setInterval(() => {
        if (b.processes.find('unload').length > 0) seen.push(Date.now());
        for (; logAt < b.logs.length; logAt++) stamped.push(`    +${Date.now() - t0} ms ${b.logs[logAt]}`);
      }, 20);
      await b.command('!unload');
      const end = await b.reply((s) => s.startsWith('unloaded') || s.startsWith('unload: '), from, 60_000);
      const secs = (Date.now() - t0) / 1000;
      clearInterval(watch);
      const job = seen.length > 0 ? `${((seen.at(-1)! - seen[0]!) / 1000 + 0.02).toFixed(2)} s` : 'under 20 ms';
      const stored = ((await b.truth.box(chest)).counts.oak_planks ?? 0) - before;
      // the idle walk home: within 3 of home, at most JOB_HOME_IDLE_MS + 30 s after the end
      const home = await until(() => (homeAt() <= 3 ? true : undefined), JOB_HOME_IDLE_MS + 30_000, 'the bot home').catch(() => false);
      const idle = b.logs.slice(logFrom).find((x) => x.includes('idle after unload'));
      const atEnd = homeAt();
      notes.push(`cycle ${i}: started ${start.toFixed(1)} off home${chores ? ` (teleported ${chores + 1} times: the home chore walked home first)` : ''}, \`${end}\` (${secs.toFixed(1)} s from the command, the job ${job}), ${stored} of ${COUNT} planks into the chest at hand; ${home === true ? `home after ${((Date.now() - t0) / 1000).toFixed(0)} s` : `not home: ${atEnd.toFixed(1)} off after ${((Date.now() - t0) / 1000).toFixed(0)} s`}${idle ? `; \`${idle.replace(/^\S+ \w+ /, '')}\`` : ''}`);
      if (LOG) notes.push(...stamped);
      if (home === true) walked++;
      if (!BEFORE) {
        expect(stored).toBeGreaterThan(0);
        expect(home, `cycle ${i}`).toBe(true);
      }
    }
    notes.push(`walked home after ${walked} of ${CYCLES}`);
  }, 900_000);
});
