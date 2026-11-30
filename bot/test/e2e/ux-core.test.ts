// On bds-core (docs/ux.md, decision 0034): the UX layer on the real afk task and chat.
//   1. `!help` is at most 4 messages and names exactly the front-door commands registered here;
//      `!help cook` has the example and the auto line; `!help all` contains cook and mine;
//   2. `!mode careful` sets fleeHealth 12 (reply and `!set fleeHealth`), `!mode status` says careful,
//      `!set fleeHealth 9` makes it custom;
//   3. the welcome whisper reaches an owner once after their first chat line, and not again after
//      the bot reconnects with the same (in-memory) settings;
//   4. `!do what can you do` with the FakeProvider replies one line and starts nothing;
//   5. (decision 0151) a player's command on a bot without operator rights: the reply is whispered to that player and
//      another player sees nothing of it; with `!set replyTo chat` it is in the chat for everyone;
//   6. `!status` is the newcomer's two lines (`!status all` the details); `!face north` / `!face east` turn the bot's
//      head (its yaw read from the server); `!mine 2 coal_ore` (the count first) mines 2 placed coal ore.
// Needs BDS_E2E=1 and bds-core with the truth pack (`node scripts/bds.mjs --profile core up` and `... pack`).
// Env: CORE_BDS_HOST / CORE_BDS_PORT / CORE_BDS_CONTAINER (core-truth.ts): any core-like server, e.g. bds-reg on 19192.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FRONT_DOOR } from '../../src/chat/help.ts';
import { welcomeVersion } from '../../src/chat/welcome.ts';
import { RuntimeSettings } from '../../src/config/settings.ts';
import { FakeProvider } from '../../src/nl/fake.ts';
import { EXAMPLES } from '../../src/nl/prompt.ts';
import { NL_PROVIDER_KEY } from '../../src/nl/provider.ts';
import { clearArea, connectPlayer, coreCmd, E2E, FEET_Y, prepareServer, privateArea, sleep, startCoreBot, teleport, uniqueName, until, type CoreBot } from './core-truth.ts';

type Player = Awaited<ReturnType<typeof connectPlayer>>;

describe.skipIf(!E2E)('core: UX (wave 9 Track AM)', () => {
  const settings = new RuntimeSettings(); // in memory (no config dir), shared by both bot connections
  const answer = EXAMPLES.find((e) => e.request === 'what can you do')!.plan;
  const provider = new FakeProvider([['what can you do', answer]]);
  const measurements: string[] = [];
  let bot: CoreBot | undefined;
  let owner: Player | undefined;
  const whispers: string[] = [];

  /** Every line said after `from` until the chat has been quiet for `quietMs`. */
  async function burst(b: CoreBot, from: number, quietMs = 1200): Promise<string[]> {
    await until(() => (b.said.length > from ? true : undefined), 10_000, 'a reply', 50);
    let n = b.said.length;
    for (;;) {
      await sleep(quietMs);
      if (b.said.length === n) return b.said.slice(from);
      n = b.said.length;
    }
  }

  const start = () => startCoreBot('CoreUx', {}, { values: { 'no-config': true, [NL_PROVIDER_KEY]: provider }, settings, statusNow: true });

  beforeAll(async () => {
    await prepareServer();
    bot = await start();
  }, 180_000);

  afterAll(async () => {
    await owner?.close().catch(() => undefined);
    await bot?.stop().catch(() => undefined);
    console.log(`measurements:\n  ${measurements.join('\n  ')}`);
  }, 60_000);

  it('!help: at most 4 messages, exactly the front door; !help cook; !help all', async () => {
    const b = bot!;
    let n = b.said.length;
    const t0 = Date.now();
    await b.command('!help');
    const help = await burst(b, n);
    const ms = Date.now() - t0;
    console.log(help.join('\n'));
    expect(help.length).toBeLessThanOrEqual(4);
    for (const l of help) expect(l.length).toBeLessThanOrEqual(256);
    expect(help[0]).toMatch(/^front door: /);
    expect(help.at(-1)).toMatch(/!help all, !help <command>$/);
    // the footer (from "more: ", checked above) is no front door: it names !panel with a note since decision 0158
    const named = new Set([...help.join(' ').replace(/more: .*$/, '').matchAll(/!([a-z]+) \(/g)].map((m) => m[1]!));
    const present = FRONT_DOOR.filter((c) => b.chat.has(c));
    expect([...named].sort()).toEqual([...present].sort());
    expect(present.length).toBe(FRONT_DOOR.length);

    n = b.said.length;
    await b.command('!help cook');
    const cook = await burst(b, n);
    console.log(cook.join('\n'));
    expect(cook[0]).toMatch(/^!cook: cook the raw food/);
    expect(cook).toContain('example: !cook');
    expect(cook.some((l) => l.startsWith('also on its own: after every hunt'))).toBe(true);

    n = b.said.length;
    await b.command('!help all');
    const all = await burst(b, n);
    console.log(all.join('\n'));
    expect(all.length).toBeLessThanOrEqual(4);
    const words = new Set(all.join(' ').split(/[\s:;,()]+/));
    expect(words.has('cook')).toBe(true);
    expect(words.has('mine')).toBe(true);
    measurements.push(`!help: ${help.length} messages (${help.map((l) => l.length).join(', ')} chars) in ${ms} ms; !help cook ${cook.length}; !help all ${all.length}`);
  }, 60_000);

  it('!mode careful / status / custom', async () => {
    const b = bot!;
    let n = b.said.length;
    await b.command('!mode careful');
    const r = await b.reply((s) => s.startsWith('mode careful:'), n);
    expect(r).toMatch(/^mode careful: fleeHealth 12, guardRadius 8, avoidMobRadius 8, avoidSpawnerRadius 16, allowBreak off, allowPlace off \(was normal\)/);
    expect(b.settings.get('fleeHealth')).toBe(12);
    n = b.said.length;
    await b.command('!set fleeHealth');
    expect(await b.reply((s) => s.startsWith('fleeHealth '), n)).toMatch(/^fleeHealth 12 \(0\.\.20 health, default 8\)/);
    n = b.said.length;
    await b.command('!mode status');
    expect(await b.reply((s) => s.startsWith('mode '), n)).toMatch(/^mode careful \(/);
    n = b.said.length;
    await b.command('!set fleeHealth 9');
    await b.reply((s) => s.startsWith('fleeHealth = 9'), n);
    n = b.said.length;
    await b.command('!mode status');
    const custom = await b.reply((s) => s.startsWith('mode '), n);
    expect(custom).toMatch(/^mode custom \(careful but fleeHealth 9 instead of 12\)/);
    n = b.said.length;
    await b.command('!mode normal');
    await b.reply((s) => s.startsWith('mode normal:'), n);
    expect(b.settings.get('fleeHealth')).toBe(8);
    measurements.push(`!mode: careful -> fleeHealth 12; status careful; after !set fleeHealth 9: "${custom}"`);
  }, 60_000);

  it('the welcome whisper: once after the owner\'s first chat line, not after a reconnect', async () => {
    const b = bot!;
    const name = uniqueName('UxOwner');
    owner = await connectPlayer(name);
    // the whisper arrives as type `whisper` from the bot (BDS also sends a json `commands.message.display.outgoing` echo of it)
    owner.conn.on('text', (p) => {
      if (p.type === 'whisper' && (p.source_name ?? '').startsWith('CoreUx')) whispers.push(p.message);
    });
    await until(() => (b.built.mobility ? true : undefined), 5_000, 'mobility');
    await sleep(1500); // the bot saw the player join while not an owner yet: nothing
    expect(whispers).toEqual([]);
    expect(settings.get('lastWelcomed')).toBe('none');
    (b.chat.owners.names as string[]).push(name);
    const t0 = Date.now();
    owner.say('hello bot');
    await until(() => (whispers.length >= 3 ? true : undefined), 15_000, '3 welcome lines');
    const ms = Date.now() - t0;
    await sleep(1500);
    console.log(whispers.join('\n'));
    expect(whispers).toHaveLength(3);
    expect(whispers[0]).toBe(`BedrockBot ${welcomeVersion()}: I fetch and craft things, walk or fly where you send me, build, farm, guard home and look after myself`);
    expect(whispers[1]).toBe('try !come, !get wood 16, !home set, !do <what to do>, !status'); // a provider is set up here
    expect(whispers[2]).toBe('!help lists the rest, !help <command> explains one, !verbose sets how much I say');
    expect(settings.get('lastWelcomed')).toBe(welcomeVersion());
    owner.say('hello again');
    await sleep(2000);
    expect(whispers).toHaveLength(3);

    // the bot reconnects (a new connection, the same settings): no second welcome
    await b.stop();
    bot = await start();
    (bot.chat.owners.names as string[]).push(name);
    owner.say('are you back');
    await sleep(4000);
    expect(whispers).toHaveLength(3);
    expect(settings.get('lastWelcomed')).toBe(welcomeVersion());
    measurements.push(`welcome: 3 lines ${ms} ms after the owner's first chat line; none after more chat and a bot reconnect (lastWelcomed ${settings.get('lastWelcomed')})`);
  }, 120_000);

  it('a player\'s command on a bot without operator rights: whispered to them, another player sees nothing', async () => {
    const b = bot!;
    const askerName = uniqueName('UxAsker');
    const asker = await connectPlayer(askerName);
    const otherName = uniqueName('UxOther');
    const other = await connectPlayer(otherName);
    /** [type, source, message] of every text packet a player gets. */
    const got = (pl: Player): [string, string, string][] => {
      const out: [string, string, string][] = [];
      pl.conn.on('text', (p) => out.push([p.type, (p.source_name ?? '').replace(/§./g, ''), p.message]));
      return out;
    };
    const askerGot = got(asker);
    const otherGot = got(other);
    const outputs: string[] = [];
    b.conn.on('command_output', (p: { success_count?: number; output?: { message_id?: string }[] }) => {
      outputs.push(`${p.success_count ?? '?'} ${(p.output ?? []).map((o) => o.message_id ?? '').join(',')}`);
    });
    try {
      await coreCmd('deop', b.name); // the bot is a member, like a bot nobody made an operator
      await coreCmd('deop', otherName); // a member too: an operator gets the server's grey feedback line of every command (below)
      await sleep(1500);
      (b.chat.owners.names as string[]).push(askerName);
      const t0 = Date.now();
      asker.say('!pos');
      const w = await until(() => askerGot.find(([type, from, m]) => type === 'whisper' && from.startsWith(b.name) && m.startsWith('pos ')), 10_000, 'the whispered !pos');
      const ms = Date.now() - t0;
      await sleep(2000);
      console.log(`asker: ${JSON.stringify(askerGot)}\nother: ${JSON.stringify(otherGot)}\n/tell outputs: ${outputs.join('; ')}`);
      expect(w[2]).toMatch(/^pos -?\d+/);
      expect(otherGot.filter(([, , m]) => m.includes('pos ') || m.includes('replies come in the chat'))).toEqual([]);
      expect(askerGot.filter(([type, , m]) => type !== 'whisper' && m.startsWith('pos '))).toEqual([]); // not in the chat as well
      expect(b.chat.whisperStatus().state).toBe('on');

      // an operator gets the server's command feedback (sendcommandfeedback): a grey `[bot: whispered to ...]` line
      await coreCmd('op', otherName);
      await sleep(1500);
      let n = otherGot.length;
      asker.say('!pos');
      await until(() => askerGot.filter(([type, , m]) => type === 'whisper' && m.startsWith('pos ')).length >= 2 ? true : undefined, 10_000, 'the second whisper');
      await sleep(2000);
      const opSaw = otherGot.slice(n).filter(([, , m]) => m.includes('commands.message.display.outgoing')).length;

      // replyTo chat: in the chat, for everyone
      b.settings.set('replyTo', 'chat');
      n = otherGot.length;
      asker.say('!pos');
      await until(() => otherGot.slice(n).find(([type, from, m]) => type !== 'whisper' && from.startsWith(b.name) && m.startsWith('pos ')), 10_000, '!pos in the chat');
      measurements.push(`whisper: a member-permission bot's /tell reached the asker in ${ms} ms (command_output: ${outputs.join('; ') || 'none'}); a member player got none of it; an operator player got ${opSaw} feedback line${opSaw === 1 ? '' : 's'} of it; replyTo chat put it in the chat`);
    } finally {
      b.settings.set('replyTo', 'whisper');
      await coreCmd('op', b.name).catch(() => undefined);
      await asker.close().catch(() => undefined);
      await other.close().catch(() => undefined);
    }
  }, 60_000);

  it('!do what can you do: one answer line, nothing runs', async () => {
    const b = bot!;
    let n = b.said.length;
    await b.command('!do what can you do');
    const lines = await burst(b, n, 1500);
    console.log(lines.join('\n'));
    expect(lines).toEqual([(answer.steps[0] as { text: string }).text]);
    expect(b.processes.userProcesses()).toHaveLength(0);
    n = b.said.length;
    await b.command('!status');
    const now = await burst(b, n);
    expect(now).toHaveLength(2);
    expect(now[0]).toBe('doing: nothing');
    expect(now[1]).toMatch(/^(at|near) .+; !status all: details$/); // a waypoint near (spawn here), else the coordinates
    n = b.said.length;
    await b.command('!status all');
    const st = await burst(b, n);
    expect(st[0]).toMatch(/behaviour idle/);
    expect(st[1]).toBe('processes: idle');
    measurements.push(`!do what can you do: "${lines[0]}"; !status: ${now.join(' | ')}; !status all: ${st[1]}`);
  }, 60_000);

  it('!face north and !face east turn the head (the yaw the server has); !mine 2 coal_ore mines 2 placed ore', async () => {
    const b = bot!;
    const area = privateArea();
    const feet = { x: area.x + 0.5, y: FEET_Y, z: area.z + 0.5 };
    await teleport(b, feet);
    await clearArea(b.truth, feet, 4, 4);
    await sleep(1000);
    const yawOf = async (): Promise<number> => (await b.truth.cmd<{ rotation: { yaw: number } }>('pos', [b.name])).data.rotation.yaw;
    const faced: string[] = [];
    for (const [dir, want] of [['north', 180], ['east', -90], ['south', 0]] as const) {
      const n = b.said.length;
      const t0 = Date.now();
      await b.command(`!face ${dir}`);
      const r = await b.reply((x) => x.startsWith(`facing ${dir}`) || x.startsWith('face:'), n);
      expect(r).toMatch(new RegExp(`^facing ${dir}`));
      const ms = Date.now() - t0;
      await sleep(800);
      const yaw = await yawOf();
      const off = Math.abs(((((yaw - want + 180) % 360) + 360) % 360) - 180);
      faced.push(`!face ${dir}: "${r}" in ${ms} ms, server yaw ${yaw.toFixed(1)} (${off.toFixed(1)} off)`);
      expect(off, `!face ${dir}: server yaw ${yaw}`).toBeLessThan(10);
    }
    measurements.push(...faced);

    // the count first: `!mine 2 coal_ore` is `!mine coal_ore 2` (the shared item grammar)
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'stone_pickaxe', 1]);
    await until(() => (b.built.mobility!.world.inventory.slots.some((x) => x?.name === 'stone_pickaxe') ? true : undefined), 5_000, 'the pickaxe in the inventory model');
    for (const dx of [2, 3]) await coreCmd('setblock', String(Math.floor(feet.x) + dx), String(FEET_Y), String(Math.floor(feet.z)), 'coal_ore');
    await sleep(1000);
    let n = b.said.length;
    const t0 = Date.now();
    await b.command('!mine 2 coal_ore');
    const startLine = await b.reply((x) => x.startsWith('mining ') || x.startsWith('usage') || x.startsWith('mine '), n);
    expect(startLine).toMatch(/^mining 2 coal_ore/);
    const end = await b.reply((x) => x.startsWith('mine coal_ore: '), n, 90_000);
    measurements.push(`!mine 2 coal_ore: "${startLine}", then "${end}" in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    expect(end).toMatch(/^mine coal_ore: 2\/2 done/);
    n = b.said.length;
    await b.command('!mine 0 coal_ore');
    expect(await b.reply((x) => x.startsWith('usage'), n)).toMatch(/^usage: !mine/);
  }, 180_000);
});
