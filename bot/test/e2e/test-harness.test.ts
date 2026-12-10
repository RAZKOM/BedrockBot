// docs/runbook.md "The Realm as a test server", decision 0075, on bds-fly3 (udp/19212, FLAT world, peaceful,
// allow-cheats on, default-player-permission-level operator: every bot joins as an operator; `deop <name>` from the console
// takes it away while the bot is online). The real afk task (fly-truth.ts startFlyBot) in a random private area 60 000 blocks
// out, records under a temporary BEDROCKBOT_TESTS_DIR:
//   1. op detection: start_game / update_abilities say operator, the probe answers, ops.ensure() is `op`
//   1b. Track OP2: a second player (a raw client) joins, is de-op'd, teleported and killed: the server sends that player's
//      update_abilities to the bot too (entity_unique_id names whose), and the bot stays `op`
//   2. testMode off: a death sends no command and records no recovery; `!test` runs refuse
//   3. no op (console deop): `!test goto ...` and the death path refuse cleanly with the harness's line, one probe sent
//      (the demotion is probed once before a refusal, Track OP2) and no other command
//   4. `!test goto ... 3`: three runs, each restored (tp, kit, a worn-out elytra replaced, rockets taken away given back, a
//      heal after damage), each arriving; the JSONL file has three runs and the summary
//   5. a forced death in a run (console kill, keepInventory off): respawn, the kit back, /tp to the start, the next run arrives
// Env: T1_BDS_PORT (19212), T1_BDS_CONTAINER (bds-fly3), or FLY_BDS_PORT / FLY_BDS_CONTAINER directly; FLY_VERBOSE=1 logs the bot.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RunRecord, SeriesSummary } from '../../src/skills/test/series.ts';
import type { FlyBot } from './fly-truth.ts'; // types only: the module itself is imported below, after the env defaults

process.env.FLY_BDS_PORT ??= process.env.T1_BDS_PORT ?? '19212';
process.env.FLY_BDS_CONTAINER ??= process.env.T1_BDS_CONTAINER ?? 'bds-fly3';
process.env.BDS_PORT ??= process.env.FLY_BDS_PORT; // the second player's raw client (chat-helpers connectObserver)
const TESTS_DIR = mkdtempSync(join(tmpdir(), 'bedrockbot-t1-'));
process.env.BEDROCKBOT_TESTS_DIR = TESTS_DIR;

const ft = await import('./fly-truth.ts');
const { testControlOf } = await import('../../src/chat/commands-test.ts');
const { NEEDS_OP } = await import('../../src/skills/test/ops.ts');
const { connectObserver } = await import('./chat-helpers.ts');
const { E2E, FEET_Y, flyCmd, giveFlightKit, prepareServer, privateArea, sleep, startFlyBot, teleport, until } = ft;

const records = (): (RunRecord | SeriesSummary)[][] =>
  readdirSync(TESTS_DIR)
    .filter((f) => f.endsWith('.jsonl'))
    .sort()
    .map((f) => readFileSync(join(TESTS_DIR, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as RunRecord | SeriesSummary));

describe.skipIf(!E2E)('test harness: op detection, recovery, repeated runs (Track T1)', () => {
  let bot: FlyBot | undefined;
  const area = privateArea();
  const START = { x: area.x, y: FEET_Y, z: area.z };
  const GOAL = { x: area.x + 24, y: FEET_Y, z: area.z };
  const FAR = { x: area.x + 64, y: FEET_Y, z: area.z };
  const ctl = () => testControlOf(bot!.task)!;

  beforeAll(async () => {
    await prepareServer();
    bot = await startFlyBot('T1Harness');
    console.log(`area ${area.x} ${area.z} (cell ${area.cell}); records in ${TESTS_DIR}`);
  }, 120_000);

  afterAll(async () => {
    if (bot) await flyCmd('op', bot.name).catch(() => undefined);
    await flyCmd('gamerule', 'keepinventory', 'true').catch(() => undefined);
    await bot?.stop();
    rmSync(TESTS_DIR, { recursive: true, force: true });
  });

  it('detects op from the server packets and the probe', async () => {
    const c = ctl();
    const before = c.ops.status();
    console.log(`signals at spawn: ${JSON.stringify(before.signals)}; verdict ${before.state}`);
    expect(before.signals).toMatchObject({ permissionLevel: 'operator', commandPermission: 'operator', commandsEnabled: true, achievementsDisabled: true });
    const s = await c.ops.ensure();
    expect(s.state).toBe('op');
    expect(s.probe).toMatchObject({ ok: true, messageId: 'commands.testfor.success' });
    console.log(`op: ${s.line}`);
  }, 30_000);

  it("Track OP2: another player's abilities (joined, de-op'd, teleported, killed) leave the bot op", async () => {
    const b = bot!;
    const c = ctl();
    interface Abilities { entity_unique_id: bigint; permission_level: string; command_permission: string }
    const on = b.conn.on.bind(b.conn) as unknown as (n: string, fn: (p: unknown) => void) => () => void;
    const seen: { id: bigint; level: string; cmd: string }[] = [];
    const offs = [
      on('update_abilities', (raw) => {
        const p = raw as Abilities;
        seen.push({ id: BigInt(p.entity_unique_id), level: p.permission_level, cmd: p.command_permission });
      }),
    ];
    const other = await connectObserver('T1Member');
    try {
      expect((await c.ops.ensure()).state).toBe('op');
      const sent0 = c.runner.counts.sent;
      await sleep(1500);
      await flyCmd('deop', other.username);
      await sleep(1500);
      await flyCmd('tp', other.username, '0', '0', '100');
      await sleep(1500);
      await flyCmd('kill', other.username);
      await sleep(4000); // the raw client respawns by itself
      console.log(`update_abilities seen by the bot (the other player is ${other.uniqueId}): ${JSON.stringify(seen, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v))}`);
      console.log(`after the other player's changes: ${c.ops.status().line}; others ignored ${(c.ops as { othersIgnored?: number }).othersIgnored ?? '(n/a)'}`);
      // the cause: the bot receives the other player's demotion
      expect(seen.some((s) => s.id === other.uniqueId && s.level === 'member' && s.cmd === 'normal')).toBe(true);
      expect(c.ops.status().state).toBe('op');
      expect(c.ops.status().signals).toMatchObject({ permissionLevel: 'operator', commandPermission: 'operator' });
      expect((await c.ops.ensure()).state).toBe('op');
      expect(c.runner.counts.sent).toBe(sent0); // nothing to probe: the bot's own rights never changed
    } finally {
      for (const off of offs) off();
      other.close();
    }
  }, 60_000);

  it('testMode off: a death sends no command, nothing is recovered, !test runs refuse', async () => {
    const b = bot!;
    const c = ctl();
    expect(b.settings.get('testMode')).toBe(false);
    const sent0 = c.runner.counts.sent;
    const from = b.said.length;
    await b.command(`!test goto ${GOAL.x} ${GOAL.y} ${GOAL.z} from ${START.x} ${START.y} ${START.z} 3`);
    await b.reply((m) => m.startsWith('test: testMode is off'), from);
    const deaths = b.built.respawn!.deaths;
    await flyCmd('kill', b.name);
    await until(() => (b.built.respawn!.deaths > deaths && !b.built.respawn!.dead ? true : undefined), 20_000, 'death and respawn');
    await sleep(3000);
    expect(c.runner.counts.sent).toBe(sent0);
    expect(c.recovery.history).toEqual([]);
    expect(c.recovery.phase).toBe('idle');
  }, 60_000);

  it('without op: the runs and the death path refuse cleanly, no command is sent', async () => {
    const b = bot!;
    const c = ctl();
    b.settings.set('testMode', 'on');
    await flyCmd('deop', b.name);
    await until(() => (c.ops.status().state === 'not_op' ? true : undefined), 10_000, 'update_abilities member');
    console.log(`after deop: ${c.ops.status().line}`);
    const sent0 = c.runner.counts.sent;
    const from = b.said.length;
    await b.command(`!test goto ${GOAL.x} ${GOAL.y} ${GOAL.z} from ${START.x} ${START.y} ${START.z} 3`);
    const line = await b.reply((m) => m.startsWith('test: '), from);
    expect(line).toContain(NEEDS_OP);
    console.log(`refusal: ${line}`);
    const deaths = b.built.respawn!.deaths;
    await flyCmd('kill', b.name);
    // the line is said at the verbose level, which the game chat hides by default: read the recovery's own record
    await until(() => (c.recovery.phase === 'refused' ? true : undefined), 20_000, 'the recovery refused');
    console.log(`death without op: ${JSON.stringify(c.recovery.history.at(-1))}`);
    expect(b.built.respawn!.deaths).toBe(deaths + 1);
    expect(c.recovery.phase).toBe('refused');
    expect(c.runner.counts.sent).toBe(sent0 + 1); // Track OP2: the demotion probed once (refused), nothing else sent
    expect(c.current()).toBeUndefined();
    await flyCmd('op', b.name);
    await until(() => (c.ops.status().signals.commandPermission === 'operator' ? true : undefined), 10_000, 'update_abilities operator');
    expect((await c.ops.ensure()).state).toBe('op');
  }, 60_000);

  it('!test goto ... 3: tp, re-kit (a worn-out elytra, rockets taken away), a heal, three arrivals, the JSONL file', async () => {
    const b = bot!;
    const c = ctl();
    const inv = b.built.mobility!.world.inventory;
    await teleport(b, { x: START.x + 0.5, y: START.y, z: START.z + 0.5 });
    await giveFlightKit(b, { rockets: 32, elytraDamage: 400 }); // 32 uses left: under TEST_LIMITS.elytraMin
    expect(inv.slots[9]?.damage).toBe(400);
    const from = b.said.length;
    const t0 = Date.now();
    await b.command(`!test goto ${GOAL.x} ${GOAL.y} ${GOAL.z} from ${START.x} ${START.y} ${START.z} 3`);
    const startLine = await b.reply((m) => m.startsWith('test goto'), from, 30_000);
    console.log(startLine);
    const series = await until(() => c.current(), 10_000, 'the series');
    // run 1: take 10 rockets away (the next restore gives them back)
    await until(() => (series.current === 1 && b.processes.userProcesses().length > 0 ? true : undefined), 30_000, 'run 1 walking');
    await flyCmd('clear', b.name, 'firework_rocket', '0', '10');
    // run 2: 8 damage (20 -> 12, under TEST_LIMITS.healBelow 14): a heal
    await until(() => (series.current === 2 && b.processes.userProcesses().length > 0 ? true : undefined), 60_000, 'run 2 walking');
    await flyCmd('damage', b.name, '8');
    const sum = await c.done();
    console.log(`summary after ${((Date.now() - t0) / 1000).toFixed(1)} s: ${JSON.stringify(sum)}`);
    for (const r of series.records) console.log(`run ${r.run}: ${r.end} ${r.seconds} s, end ${r.endDistance} from the goal, damage ${r.damage}, heals ${r.heals}, path ${r.pathBlocks}; restore: ${r.restore.join('; ')}`);
    expect(sum).toMatchObject({ runs: 3, planned: 3, arrived: 3, deaths: 0, ends: { arrived: 3 } });
    const [r1, r2, r3] = series.records;
    expect(r1!.restore.join('; ')).toMatch(/elytra in slot 9: a fresh one \(it had 32 uses left\)/); // the count is the replaced one's
    expect(r1!.restore.some((s) => s.startsWith(`tp ${START.x} ${START.y} ${START.z}`))).toBe(true);
    expect(r2!.restore.join('; ')).toMatch(/firework_rocket \+10/);
    expect(r2!.heals).toBeGreaterThanOrEqual(1);
    expect(r2!.damage).toBeGreaterThanOrEqual(7);
    expect(r3!.restore.join('; ')).toMatch(/healed|tp /);
    for (const r of series.records) {
      expect(r.arrived).toBe(true);
      expect(r.endDistance).toBeLessThanOrEqual(2.5);
      expect(r.pathBlocks).toBeGreaterThan(20);
      expect(r.flownShare).toBe(0);
    }
    expect(inv.slots.filter((s) => s?.name === 'elytra').every((s) => (s?.damage ?? 0) === 0)).toBe(true);
    const counts = await b.truth.counts(b.name);
    expect(counts.firework_rocket).toBe(32);
    const files = records();
    const mine = files.find((f) => f.some((r) => r.type === 'run' && r.series.startsWith('goto') && r.of === 3 && r.end === 'arrived'))!;
    expect(mine.filter((r) => r.type === 'run')).toHaveLength(3);
    expect(mine[mine.length - 1]).toMatchObject({ type: 'summary', arrived: 3 });
    const lines = b.said.slice(from);
    expect(lines.filter((m) => /^test goto \S+ \S+ \S+ \d\/3: arrived/.test(m))).toHaveLength(3);
    expect(lines.some((m) => /^test goto .+: 3\/3 arrived/.test(m))).toBe(true);
  }, 300_000);

  it('a forced death in a run: respawn, the kit back, /tp to the start, the series goes on', async () => {
    const b = bot!;
    const c = ctl();
    await flyCmd('gamerule', 'keepinventory', 'false');
    const deaths0 = b.built.respawn!.deaths;
    const from = b.said.length;
    await b.command(`!test goto ${FAR.x} ${FAR.y} ${FAR.z} from ${START.x} ${START.y} ${START.z} 2`);
    const series = await until(() => c.current(), 30_000, 'the series');
    // run 1 is under way once its restore has put the body at the start and the walk has taken it 6 blocks on.
    // (`series.current` is 1 from the restore on, and the body was then still where the case before left it, at the goal
    // 24 blocks east: the kill came before or during the run's /tp to the start, and the record's end, the server's death
    // and the position read before the kill were 24 blocks apart; 2026-11-20 twice, and once in this suite's first run)
    await until(() => {
      const p = b.task.position();
      return series.current === 1 && p && Math.hypot(p.x - (START.x + 0.5), p.z - (START.z + 0.5)) < 3 ? true : undefined;
    }, 60_000, 'run 1 at the start');
    await until(() => {
      const p = b.task.position();
      return series.current === 1 && b.processes.userProcesses().length > 0 && p && p.x > START.x + 6 ? true : undefined;
    }, 60_000, 'run 1 under way');
    // where the body died is the server's word (the truth pack's playerDie event: the body's location at the
    // death), not the position read before the kill: `docker exec` takes from a fraction of a second to several under
    // load, and the walk goes on meanwhile
    let diedAt: { x: number; y: number; z: number } | undefined;
    const offDie = b.truth.onEvent((e) => {
      if (e.type === 'playerDie' && e.player === b.name && e.location && diedAt === undefined) diedAt = e.location as { x: number; y: number; z: number };
    });
    const killedAt = b.task.position()!;
    const killT0 = Date.now();
    await flyCmd('kill', b.name);
    const killMs = Date.now() - killT0;
    const sum = await c.done();
    offDie();
    for (const r of series.records) console.log(`run ${r.run}: ${r.end} ${r.seconds} s, deaths ${r.deaths}, end at ${JSON.stringify(r.endAt)}; restore: ${r.restore.join('; ')}`);
    console.log(`recovery: ${JSON.stringify(c.recovery.history[c.recovery.history.length - 1])}`);
    const end0 = series.records[0]!.endAt;
    console.log(`the death: the server's ${diedAt ? JSON.stringify(diedAt) : 'none'}; the record's end ${JSON.stringify(end0)}, ${diedAt && end0 ? Math.hypot(end0.x - diedAt.x, end0.z - diedAt.z).toFixed(2) : '?'} from it; the position read before the kill ${JSON.stringify(killedAt)}, ${diedAt ? Math.hypot(killedAt.x - diedAt.x, killedAt.z - diedAt.z).toFixed(2) : '?'} from it (the kill command took ${killMs} ms)`);
    expect(b.built.respawn!.deaths).toBe(deaths0 + 1);
    expect(series.records.map((r) => r.end)).toEqual(['died', 'arrived']);
    // (the record is the run's last position read before the death was seen: one poll of 100 ms behind at most, a walk's
    // 0.6 blocks; 5 leaves room for a slow poll under load)
    expect(diedAt).toBeDefined();
    expect(Math.hypot(end0!.x - diedAt!.x, end0!.z - diedAt!.z)).toBeLessThanOrEqual(5);
    const rec = c.recovery.history[c.recovery.history.length - 1]!;
    expect(rec.phase).toBe('idle');
    expect(rec.steps.join('; ')).toMatch(/kit: .*iron_chestplate|kit: .*chest iron_chestplate/);
    expect(rec.steps.some((s) => s.startsWith(`tp ${START.x} ${START.y} ${START.z}`))).toBe(true);
    expect(sum).toMatchObject({ runs: 2, arrived: 1, deaths: 1, ends: { died: 1, arrived: 1 } });
    const counts = await b.truth.counts(b.name);
    expect(counts.elytra ?? 0).toBeGreaterThanOrEqual(1);
    expect(counts.firework_rocket ?? 0).toBeGreaterThanOrEqual(32);
    expect((await b.truth.chestSlot(b.name))?.typeId).toBe('minecraft:iron_chestplate');
    expect(b.said.slice(from).some((m) => /^test goto .+ 1\/2: died/.test(m))).toBe(true);
  }, 300_000);
});
