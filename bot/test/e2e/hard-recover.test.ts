// `!recover` (decision 0165 addendum, docs/dev/death.md "Fetching: `!recover`"): the bot fetches a member's things from
// where they died and hands them back. On bds-hard (flat world, truth pack), keepinventory off for the test: a member
// falls about 40 blocks from the bot (fetched and handed back), the same with the member offline (into a chest at home),
// a lava death (partly), a void death (refused), the op way from far away (no trip, its ticking area removed) and
// `!stop` mid-trip. The world is set back after (keepinventory on, peaceful). Needs BDS_E2E=1 and bds-hard.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SaidLine } from '../../src/chat/chat.ts';
import { testControlOf } from '../../src/chat/commands-test.ts';
import type { Vec3 } from '../../src/connection/types.ts';
import { recoverControlOf } from '../../src/tasks/recover-player.ts';
import { centre, E2E, FEET_Y, fill, hardCmd, hdist, prepareServer, sleep, startAfkBot, teleport, until, type HardBot } from './hard-truth.ts';

const BOT_AT = { x: -300, y: FEET_Y, z: 300 };
const HOME_CHEST = { x: BOT_AT.x + 3, y: FEET_Y, z: BOT_AT.z + 2 };
/** Seven stacks: six loose and a chestplate worn (the armour swap the hooks will stop). */
const KIT: [string, number][] = [
  ['cobblestone', 64],
  ['diamond', 3],
  ['bread', 5],
  ['iron_ingot', 7],
  ['oak_log', 16],
  ['torch', 10],
];

describe.skipIf(!E2E)("hard: !recover fetches a member's things (decision 0165 addendum)", () => {
  let bot: HardBot | undefined;
  let member: HardBot | undefined;
  let offline: HardBot | undefined;
  const said: (SaidLine & { t: number })[] = [];
  const deaths: { t: number; player: string; at: Vec3 }[] = [];
  const results: string[] = [];
  let botDeaths = 0;
  let opped = false;

  const command = (source: string, text: string): void => {
    const b = bot!;
    b.chat.handle(source === 'Server' ? { type: 'announcement', source, message: `[${source}] ${text}`, body: text, xuid: '', truth: false } : { type: 'chat', source, message: text, body: text, xuid: '', truth: false }, true);
  };

  /** Equip `who` with KIT and an iron chestplate worn. */
  async function equip(who: HardBot): Promise<void> {
    await who.truth.ok('clear', [who.name]);
    for (const [id, n] of KIT) await who.truth.ok('give', [who.name, id, n]);
    await hardCmd('replaceitem', 'entity', who.name, 'slot.armor.chest', '0', 'iron_chestplate');
    await sleep(500);
  }

  async function counts(who: HardBot): Promise<Record<string, number>> {
    const inv = await who.truth.ok<{ counts: Record<string, number> }>('inv', [who.name]);
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(inv.counts)) out[k.replace(/^minecraft:/, '')] = v;
    return out;
  }

  /** Kill `who` by `how` and wait for the server's death event and the respawn. */
  async function die(who: HardBot, how: () => Promise<void>, what: string): Promise<{ t: number; at: Vec3 }> {
    const t0 = Date.now();
    await how();
    const d = await until(() => deaths.find((x) => x.player === who.name && x.t >= t0), 30_000, `${what}: the death`);
    await until(() => (who.built.respawn?.dead === false ? true : undefined), 30_000, `${what}: the respawn`);
    await sleep(2500); // the death notice's line goes after the respawn
    return d;
  }

  /** `!recover` by `source`: the first line and the end line. */
  async function recover(source: string, name: string, args = '', timeoutMs = 240_000): Promise<{ first: string; end: string; ms: number }> {
    const t0 = Date.now();
    command(source, `!recover${args ? ` ${args}` : ''}`);
    const first = await until(() => said.find((l) => l.t >= t0)?.text, 10_000, '!recover: the first line');
    const end = first.startsWith('fetching') || first.startsWith('I carry') ? await until(() => said.find((l) => l.t >= t0 && l.text.startsWith(`${name}'s things: `))?.text, timeoutMs, '!recover: the end line') : first;
    return { first, end, ms: Date.now() - t0 };
  }

  beforeAll(async () => {
    await prepareServer('peaceful');
    await hardCmd('gamerule', 'showdeathmessages', 'true');
    await hardCmd('gamerule', 'keepinventory', 'false');
    bot = await startAfkBot('RcBot', { walk: true, respawnDelayMs: 1000 });
    member = await startAfkBot('RcMem', { walk: true, respawnDelayMs: 1000 });
    offline = await startAfkBot('RcOff', { walk: true, respawnDelayMs: 1000 });
    const b = bot;
    b.task.settings!.set('members', `${member.name}, ${offline.name}`);
    b.task.settings!.set('recover', true);
    b.chat.onSaid((l) => said.push({ ...l, t: Date.now() }));
    b.built.respawn?.onEvent((e) => {
      if (e.kind === 'death') botDeaths++;
    });
    b.truth.onEvent((d) => {
      if (d.type === 'playerDie' && typeof d.player === 'string') deaths.push({ t: Date.now(), player: d.player, at: d.location as Vec3 });
    });
    await teleport(b, centre(BOT_AT));
    // a home with one chest the bot has read
    await fill(b, HOME_CHEST, HOME_CHEST, 'chest');
    b.task.home!.set(BOT_AT);
    command('Server', '!chests scan');
    await sleep(4000);
    await teleport(member, centre({ x: BOT_AT.x - 4, y: FEET_Y, z: BOT_AT.z }));
  }, 180_000);

  afterAll(async () => {
    console.log(`said:\n  ${said.map((l) => `[${l.level} ${l.topic ?? ''}${l.to ? ` to ${l.to}` : ''}] ${l.text}`).join('\n  ')}`);
    console.log(`!recover e2e (bot deaths ${botDeaths}):\n${results.join('\n')}`);
    try {
      bot?.task.settings!.set('recover', false);
      bot?.task.settings!.set('recoverTeleport', false);
      if (bot) await fill(bot, HOME_CHEST, HOME_CHEST, 'air');
    } catch {
      // the area is cleared by the next run's fill as well
    }
    if (opped && bot) await hardCmd('deop', bot.name);
    await offline?.stop();
    await member?.stop();
    await bot?.stop();
    await prepareServer('peaceful'); // keepinventory true as it was, nothing left alive or lying about
  }, 90_000);

  it('a fall 40 blocks off: the line first, every stack within 8 picked up, handed back to the member', async () => {
    const m = member!;
    const spot = { x: BOT_AT.x + 40, y: FEET_Y, z: BOT_AT.z };
    await teleport(m, centre(spot));
    await equip(m);
    await die(m, () => m.truth.tp(m.name, { x: spot.x + 0.5, y: FEET_Y + 40, z: spot.z + 0.5 }).then(() => undefined), 'fall');
    await teleport(m, centre({ x: BOT_AT.x - 4, y: FEET_Y, z: BOT_AT.z }));
    const before = await counts(m);
    const r = await recover(m.name, m.name);
    // the dropped stacks reach the member a moment after the last drop (the pick-up delay)
    const after = await until(async () => {
      const c = await counts(m);
      return KIT.every(([id, n]) => (c[id] ?? 0) >= n) ? c : undefined;
    }, 15_000, 'the member picked everything up').catch(() => counts(m));
    results.push(`fall: ${r.ms} ms\n  "${r.first}"\n  "${r.end}"\n  member before ${JSON.stringify(before)}\n  member after ${JSON.stringify(after)}`);
    expect(r.first).toMatch(new RegExp(`^fetching ${m.name}'s things: .* in the overworld, [2-4]\\d blocks away \\(fell\\)\\. I saw 7 stacks fall\\.$`));
    expect(r.end).toMatch(/stacks back/);
    expect(r.end).toContain(`handed to ${m.name}`);
    for (const [id, n] of KIT) expect(after[id] ?? 0, id).toBeGreaterThanOrEqual(n);
    expect(botDeaths).toBe(0);
  }, 300_000);

  it('the member offline: into the chest at home, saying which', async () => {
    const b = bot!;
    const o = offline!;
    const spot = { x: BOT_AT.x + 30, y: FEET_Y, z: BOT_AT.z - 20 };
    await teleport(o, centre(spot));
    await equip(o);
    await die(o, () => o.truth.tp(o.name, { x: spot.x + 0.5, y: FEET_Y + 40, z: spot.z + 0.5 }).then(() => undefined), 'offline fall');
    await o.stop();
    offline = undefined;
    await sleep(2000);
    const r = await recover('Server', o.name, o.name);
    const chest = await b.truth.ok<{ counts: Record<string, number> }>('container', [HOME_CHEST.x, HOME_CHEST.y, HOME_CHEST.z]);
    results.push(`offline: ${r.ms} ms\n  "${r.first}"\n  "${r.end}"\n  chest ${JSON.stringify(chest.counts)}`);
    expect(r.end).toMatch(/stacks back/);
    expect(r.end).toContain('at home:');
    expect(r.end).toContain(`${o.name} is not online`);
    expect(Object.keys(chest.counts).some((k) => k.endsWith('diamond'))).toBe(true);
    expect(botDeaths).toBe(0);
  }, 300_000);

  it('a lava death: what was thrown clear comes back, the rest is said to have burned (partly)', async () => {
    const b = bot!;
    const m = member!;
    const pool = { x: BOT_AT.x + 25, y: FEET_Y - 1, z: BOT_AT.z + 20 };
    await fill(b, { x: pool.x - 1, y: pool.y, z: pool.z - 1 }, { x: pool.x + 1, y: pool.y, z: pool.z + 1 }, 'lava');
    try {
      await teleport(m, centre({ x: pool.x - 3, y: FEET_Y, z: pool.z }));
      await equip(m);
      // health 2 first: the first touch of the lava kills before the member's own bot climbs out
      await die(
        m,
        async () => {
          await m.truth.ok('sethealth', [m.name, 2]);
          await m.truth.tp(m.name, { x: pool.x + 0.5, y: pool.y, z: pool.z + 0.5 });
        },
        'lava',
      );
      await teleport(m, centre({ x: BOT_AT.x - 4, y: FEET_Y, z: BOT_AT.z }));
      const r = await recover(m.name, m.name);
      results.push(`lava: ${r.ms} ms\n  "${r.first}"\n  "${r.end}"`);
      expect(r.first).toContain('Lava burns what falls in it');
      expect(r.end).toMatch(/burned in the lava|nothing left there: the lava burned it all/);
      expect(botDeaths).toBe(0);
    } finally {
      await fill(b, { x: pool.x - 1, y: pool.y, z: pool.z - 1 }, { x: pool.x + 1, y: pool.y, z: pool.z + 1 }, 'grass_block');
    }
  }, 300_000);

  it('a void death: refused plainly, nothing moves', async () => {
    const b = bot!;
    const m = member!;
    const p0 = b.task.position()!;
    await equip(m);
    await die(m, () => m.truth.tp(m.name, { x: BOT_AT.x + 10.5, y: -90, z: BOT_AT.z + 0.5 }).then(() => undefined), 'void');
    await teleport(m, centre({ x: BOT_AT.x - 4, y: FEET_Y, z: BOT_AT.z }));
    const r = await recover(m.name, m.name);
    results.push(`void: "${r.first}"`);
    expect(r.first).toContain('fell out of the world: the void destroys everything that falls in, so nothing is left to fetch');
    expect(recoverControlOf(b.task)!.job()).toBeUndefined();
    expect(hdist(b.task.position()!, p0)).toBeLessThan(2);
  }, 120_000);

  it('!stop mid-trip: the job ends at once, stopped, and nothing of it stays on the stack', async () => {
    const b = bot!;
    const m = member!;
    const spot = { x: BOT_AT.x + 150, y: FEET_Y, z: BOT_AT.z };
    await teleport(m, centre(spot));
    await equip(m);
    await sleep(2000); // the locator bar's update
    await die(m, () => hardCmd('kill', m.name), 'far kill');
    await teleport(m, centre({ x: BOT_AT.x - 4, y: FEET_Y, z: BOT_AT.z }));
    const t0 = Date.now();
    command(m.name, '!recover');
    await until(() => (recoverControlOf(b.task)!.job()?.phase.startsWith('on the way') ? true : undefined), 30_000, 'the trip under way');
    await sleep(3000);
    const ts = Date.now();
    command('Server', '!stop');
    const end = await until(() => said.find((l) => l.t >= t0 && l.text.startsWith(`${m.name}'s things: `))?.text, 20_000, 'the end line after !stop');
    results.push(`stop: the end line ${Date.now() - ts} ms after !stop: "${end}"; user processes [${b.task.processes?.userProcesses().map((p) => p.name).join(', ') ?? ''}]`);
    expect(end).toMatch(/stopped/);
    expect(recoverControlOf(b.task)!.job()).toBeUndefined();
    expect(b.task.processes?.userProcesses().some((p) => p.name === 'fetch')).toBe(false);
    expect(botDeaths).toBe(0);
  }, 180_000);

  it('the op way from far away: no trip, the items brought with the game\'s commands, its ticking area removed', async () => {
    const b = bot!;
    const m = member!;
    const t = testControlOf(b.task)!;
    if ((await t.ops.ensure()).state !== 'op') {
      await hardCmd('op', b.name);
      opped = true;
      await sleep(2000);
    }
    b.task.settings!.set('recoverTeleport', true);
    try {
      const spot = { x: BOT_AT.x + 1500, y: FEET_Y, z: BOT_AT.z };
      await teleport(m, centre(spot));
      await equip(m);
      await sleep(2000);
      await die(m, () => hardCmd('kill', m.name), 'far kill (op way)');
      await teleport(m, centre({ x: BOT_AT.x - 4, y: FEET_Y, z: BOT_AT.z }));
      const p0 = b.task.position()!;
      const r = await recover(m.name, m.name, '', 60_000);
      const list = await t.runner.run('tickingarea list');
      results.push(`op way: ${r.ms} ms\n  "${r.first}"\n  "${r.end}"\n  tickingarea list: ${JSON.stringify(list.params)} ${list.messageId ?? ''}`);
      expect(r.first).toContain("I am an operator, so I bring them here with the game's commands.");
      expect(r.end).toMatch(/stacks back/);
      expect(r.end).not.toContain('may still be there');
      expect(JSON.stringify(list)).not.toContain('bbrecover');
      expect(hdist(b.task.position()!, p0)).toBeLessThan(80); // walked to the member at most
      expect(hdist(b.task.position()!, spot)).toBeGreaterThan(1400); // never towards the spot
    } finally {
      b.task.settings!.set('recoverTeleport', false);
    }
  }, 180_000);
});
