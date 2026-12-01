// Decision 0165 (docs/dev/death.md): the bot notices a member's death, finds where, keeps the waypoint
// `<name>_death` and whispers one line to them. On bds-hard (flat world, truth pack): the bot and a member (a second
// client running the afk task) and a guest. The member dies near the bot (a fall), more than 200 blocks away (/kill
// after a /tp) and in the Nether; the guest dies near. The truth pack's playerDie event is the server's own death
// position: the waypoint must hold it within 1 block. Needs BDS_E2E=1 and bds-hard with the truth pack.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Chat, type SaidLine } from '../../src/chat/chat.ts';
import { waypointStoreOf } from '../../src/chat/commands-nav.ts';
import { Connection } from '../../src/connection/connection.ts';
import { Metrics } from '../../src/connection/metrics.ts';
import type { Vec3 } from '../../src/connection/types.ts';
import { asWaypoints } from '../../src/health/map/data.ts';
import { createLogger, silentLogger } from '../../src/log.ts';
import { deathNoticeOf, deathWaypointName } from '../../src/tasks/death-notice.ts';
import { buildTaskContext } from '../../src/tasks/context.ts';
import { afkTask, type WalkingTask } from '../../src/tasks/registry.ts';
import { E2E_VERSION } from './env.ts';
import { centre, E2E, FEET_Y, fmt, HARD_CONTAINER, HARD_TARGET, hardCmd, hdist, prepareServer, sleep, startAfkBot, teleport, uniqueName, until, VERBOSE, type HardBot } from './hard-truth.ts';
import { Truth } from './skills-truth.ts';

/** The afk task as hard-truth's startAfkBot, with --no-config: its waypoints and settings stay in memory. */
async function startBot(prefix: string): Promise<HardBot> {
  const name = uniqueName(prefix);
  const log = VERBOSE ? createLogger('info', name) : silentLogger;
  const conn = new Connection({ version: E2E_VERSION, username: name, logger: log, reconnect: false });
  const metrics = new Metrics();
  metrics.attach(conn);
  const chat = new Chat(conn, { log });
  const ref: { task?: WalkingTask } = {};
  const built = buildTaskContext({
    name: 'afk',
    conn,
    metrics,
    chat,
    version: E2E_VERSION,
    options: { nudgeIntervalS: 240, heartbeat: false, home: undefined, shelter: undefined, walk: true, respawnDelayMs: 1000 },
    values: { 'no-config': true },
    logger: VERBOSE ? (scope) => createLogger('info', `${name}:${scope}`) : () => silentLogger,
    position: () => ref.task?.position(),
  });
  const t = afkTask.create(built.ctx) as WalkingTask;
  ref.task = t;
  const truth = new Truth(conn, HARD_CONTAINER);
  await t.start();
  chat.start();
  await conn.connect(HARD_TARGET);
  const mob = built.mobility;
  if (mob) {
    await mob.world.waitForChunks(4, { timeoutMs: 30_000 });
    await mob.loop.waitTicks(10);
  }
  return {
    name,
    conn,
    metrics,
    chat,
    task: t,
    built,
    truth,
    stop: async () => {
      t.stop();
      built.stop();
      chat.stop();
      await conn.disconnectAndFlush('test done');
    },
  };
}

const BOT_AT = { x: 60, y: FEET_Y, z: 40 };

describe.skipIf(!E2E)('hard: the death notice of a member (decision 0165)', () => {
  let bot: HardBot | undefined;
  let member: HardBot | undefined;
  let guest: HardBot | undefined;
  const said: (SaidLine & { t: number })[] = [];
  const whispers: { t: number; text: string }[] = [];
  const deaths: { t: number; player: string; at: Vec3; dimension?: string }[] = [];
  const handles = new Map<string, Set<string>>();
  const results: string[] = [];
  /** What the bot saw of the member around a death (ms after the kill): the signs of life and the /tell outcome. */
  const timeline: { t: number; what: string }[] = [];

  beforeAll(async () => {
    await prepareServer('peaceful');
    await hardCmd('gamerule', 'showdeathmessages', 'true');
    bot = await startBot('DnBot');
    // which group handle the locator bar gave each player (one handle a player is what the notice relies on)
    bot.conn.on('locator_bar', (p) => {
      for (const w of (p.waypoints ?? []) as { group_handle?: string; waypoint?: { actor_unique_id?: unknown } }[]) {
        const a = w.waypoint?.actor_unique_id;
        if ((typeof a !== 'string' && typeof a !== 'bigint' && typeof a !== 'number') || !w.group_handle) continue;
        const s = handles.get(w.group_handle) ?? new Set<string>();
        s.add(String(a));
        handles.set(w.group_handle, s);
      }
    });
    member = await startAfkBot('DnMem', { walk: true, respawnDelayMs: 2000 });
    const mem = member;
    const memIds = new Set<string>();
    bot.conn.on('player_list', (p) => {
      const recs = (p.records as { records?: { username?: string; entity_unique_id?: unknown }[] } | undefined)?.records ?? [];
      for (const r of recs) if (r.username === mem.name && (typeof r.entity_unique_id === 'bigint' || typeof r.entity_unique_id === 'string')) memIds.add(String(r.entity_unique_id));
    });
    bot.conn.on('add_player', (p) => {
      if (p.username === mem.name) timeline.push({ t: Date.now(), what: 'add_player' });
    });
    bot.conn.on('player_location', (p) => {
      if (memIds.has(String(p.entity_unique_id))) timeline.push({ t: Date.now(), what: `player_location ${String(p.type)}` });
    });
    bot.conn.on('locator_bar', (p) => {
      for (const w of (p.waypoints ?? []) as { action?: string; waypoint?: { visible?: unknown; world_position?: { dimension_id?: number } } }[]) {
        timeline.push({ t: Date.now(), what: `locator_bar ${w.action} visible ${String(w.waypoint?.visible)} dim ${String(w.waypoint?.world_position?.dimension_id)}` });
      }
    });
    bot.conn.on('command_output', (p) => {
      const o = (p.output as { message_id?: string; success?: boolean }[] | undefined)?.[0];
      timeline.push({ t: Date.now(), what: `command_output ${String(p.success_count)} ${o?.message_id ?? ''}` });
    });
    mem.conn.on('respawn', (p) => timeline.push({ t: Date.now(), what: `member: respawn state ${String(p.state)}` }));
    mem.conn.on('change_dimension', (p) => timeline.push({ t: Date.now(), what: `member: change_dimension ${String(p.dimension)}` }));
    mem.conn.on('play_status', (p) => timeline.push({ t: Date.now(), what: `member: play_status ${String(p.status)}` }));
    guest = await startAfkBot('DnGst', { walk: true, respawnDelayMs: 2000 });
    bot.task.settings!.set('members', member.name);
    bot.chat.onSaid((l) => said.push({ ...l, t: Date.now() }));
    member.conn.on('text', (p) => {
      const m = typeof p.message === 'string' ? p.message : '';
      if (m.includes('you died') || m.includes('fell out of')) whispers.push({ t: Date.now(), text: `${String(p.type)} ${m}` });
    });
    bot.truth.onEvent((d) => {
      if (d.type === 'playerDie' && typeof d.player === 'string') deaths.push({ t: Date.now(), player: d.player, at: d.location as Vec3 });
    });
    await teleport(bot, centre(BOT_AT));
  }, 120_000);

  afterAll(async () => {
    console.log(`said:\n  ${said.map((l) => `[${l.level} ${l.topic} ${l.channel}${l.to ? ` to ${l.to}` : ''}] ${l.text}`).join('\n  ')}\nthe member got:\n  ${whispers.map((w) => w.text).join('\n  ')}`);
    console.log(`timeline (ms after each kill):\n  ${timeline.map((x) => `${x.t} ${x.what}`).join('\n  ')}`);
    console.log(`death notice e2e:\n${results.join('\n')}\nlocator handles: ${[...handles].map(([h, a]) => `${h.slice(0, 8)} -> ${[...a].join(',')}`).join('; ')}`);
    await guest?.stop();
    await member?.stop();
    await bot?.stop();
    await prepareServer('peaceful'); // keepinventory true as it was, daylight frozen, nothing left alive
  }, 60_000);

  /** Waits for the server's death event and the bot's notice of `who`, then checks the line and the waypoint. */
  async function check(kind: string, who: HardBot, t0: number, dim: number) {
    const b = bot!;
    const notice = deathNoticeOf(b.task)!;
    timeline.push({ t: t0, what: `${kind}: start` });
    const death = await until(() => deaths.find((d) => d.player === who.name && d.t >= t0), 30_000, `${kind}: the server's death event`);
    timeline.push({ t: death.t, what: `${kind}: the server's death event` });
    const rec = await until(() => {
      const r = notice.last(who.name);
      return r && r.t >= t0 - 1000 ? r : undefined;
    }, 10_000, `${kind}: the notice`);
    const line = await until(() => said.find((l) => l.t >= t0 && l.text.startsWith(`${who.name}, you died`)), 20_000, `${kind}: the line (after the respawn)`);
    const whisper = await until(() => whispers.find((w) => w.t >= t0), 20_000, `${kind}: the whisper`).catch(() => undefined);
    const wpName = `${dim === 1 ? 'nether_' : ''}${deathWaypointName(who.name)}`;
    const w = waypointStoreOf(b.task)!.get(wpName);
    expect(w, `${kind}: waypoint ${wpName}`).toBeDefined();
    const off = { x: Math.abs(w!.x + 0.5 - death.at.x), y: Math.abs((w!.y ?? NaN) - death.at.y), z: Math.abs(w!.z + 0.5 - death.at.z) };
    const onMap = asWaypoints((b.task.status() as { nav?: { waypoints?: unknown } }).nav?.waypoints).some((m) => m.name === wpName);
    results.push(
      `${kind}: server ${fmt(death.at)}${death.dimension ? ` (${death.dimension})` : ''}; waypoint ${wpName} ${w!.x} ${w!.y} ${w!.z} (off ${off.x.toFixed(2)} ${off.y.toFixed(2)} ${off.z.toFixed(2)}), ` +
        `from ${rec.spot?.source ?? 'none'}${rec.spot ? '' : ''}; line ${line.t - death.t} ms after the server's event, ${line.to ? `whispered to ${line.to}` : `in ${line.channel}`}${whisper ? `, the member got it ${whisper.t - death.t} ms after` : ', no whisper seen'}; on the map ${onMap}\n  "${line.text}"`,
    );
    expect(off.x, kind).toBeLessThanOrEqual(1);
    expect(off.y, kind).toBeLessThanOrEqual(1);
    expect(off.z, kind).toBeLessThanOrEqual(1);
    expect(line.level).toBe('quiet');
    expect(line.text).not.toMatch(/metadata|locator|packet|source|undefined/i);
    expect(onMap).toBe(true);
    return { death, rec, line, whisper, w: w! };
  }

  async function respawned(who: HardBot): Promise<void> {
    await until(() => (who.built.respawn?.dead === false ? true : undefined), 20_000, `${who.name} respawned`);
    await sleep(1500);
  }

  it('a fall near the bot: the game\'s death point, the line whispered to the member', async () => {
    const m = member!;
    await teleport(m, centre({ x: BOT_AT.x + 10, y: FEET_Y, z: BOT_AT.z }));
    await sleep(1000);
    const t0 = Date.now();
    await m.truth.tp(m.name, { x: BOT_AT.x + 10.5, y: FEET_Y + 40, z: BOT_AT.z + 0.5 });
    const r = await check('near fall', m, t0, 0);
    expect(r.rec.spot?.source).toBe('point');
    expect(r.rec.cause.words).toBe('fell');
    expect(r.line.text).toContain(`!goto ${deathWaypointName(m.name)} sends me there`);
    expect(r.line.to).toBe(m.name);
    expect(r.whisper).toBeDefined();
    await respawned(m);
  }, 90_000);

  it('far away (more than 200 blocks, /kill after /tp): the last position before the message', async () => {
    const m = member!;
    const far = { x: BOT_AT.x + 400, y: FEET_Y, z: BOT_AT.z };
    await m.truth.tp(m.name, { x: far.x + 0.5, y: far.y, z: far.z + 0.5 });
    await until(async () => {
      const p = await m.truth.pos(m.name);
      return hdist(p.location, centre(far)) < 1 ? p : undefined;
    }, 15_000, 'the member far away');
    await sleep(3000); // the locator bar's update
    const t0 = Date.now();
    await hardCmd('kill', m.name);
    const r = await check('far kill', m, t0, 0);
    expect(hdist(bot!.task.position()!, r.death.at)).toBeGreaterThan(200);
    expect(['last', 'point']).toContain(r.rec.spot?.source);
    await respawned(m);
    await sleep(3000); // a respawn within range of the bot upgrades the spot to the death point
    results.push(`far kill after the respawn: from ${deathNoticeOf(bot!.task)!.last(m.name)?.spot?.source}, lines ${deathNoticeOf(bot!.task)!.last(m.name)?.lines.length}`);
  }, 90_000);

  it('in the Nether: the locator bar gives the dimension; the waypoint is nether_<name>_death', async () => {
    const m = member!;
    await hardCmd('execute', 'in', 'nether', 'run', 'tp', m.name, '0', '128', '0'); // on the Nether's bedrock roof (from higher, the fall kills)
    await sleep(5000);
    const where = await m.truth.pos(m.name).catch((e: unknown) => String(e));
    results.push(`nether: the member's connection ${m.conn.state}, dimension ${m.built.mobility?.world.self.dimension}, truth ${JSON.stringify(where)}`);
    const t0 = Date.now();
    await hardCmd('kill', m.name);
    const r = await check('nether kill', m, t0, 1);
    expect(r.rec.spot?.dim).toBe(1);
    expect(waypointStoreOf(bot!.task)!.get(deathWaypointName(m.name))).toBeUndefined(); // one per player
    expect(r.line.text).toContain('in the Nether');
    expect(r.line.text).toContain(`!nether, then !goto ${deathWaypointName(m.name)}`);
    await respawned(m);
  }, 90_000);

  it('a guest dies near the bot: no line, no waypoint', async () => {
    const g = guest!;
    await teleport(g, centre({ x: BOT_AT.x - 8, y: FEET_Y, z: BOT_AT.z }));
    const t0 = Date.now();
    await hardCmd('kill', g.name);
    await until(() => deaths.find((d) => d.player === g.name && d.t >= t0), 30_000, "the guest's death event");
    await sleep(3000);
    expect(said.filter((l) => l.t >= t0 && l.text.includes(g.name))).toEqual([]);
    expect(waypointStoreOf(bot!.task)!.get(deathWaypointName(g.name))).toBeUndefined();
    expect(deathNoticeOf(bot!.task)!.stats.ignored).toBeGreaterThanOrEqual(1);
    results.push(`guest: no line, no waypoint (ignored ${deathNoticeOf(bot!.task)!.stats.ignored})`);
  }, 60_000);
});
