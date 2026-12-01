// A Discord account linked to a gamertag (decision 0158, docs/discord.md "Linking a gamertag") on a real bot process and
// a real server, with two players connected; the Discord side is a local fake in this test (a websocket and REST server
// on the loopback, ports 10655 to 10659; never Discord), the bot reaches it through BEDROCKBOT_DISCORD_TEST_ORIGIN.
//   link    a Discord user the bot does not know types `/link <gamertag>` in a direct message: the answer only they see
//           says a code went to that player; the bot whispers the code to that player alone (no text, title, toast or
//           command output another player got holds it, nor any message to Discord); a gamertag not in the game gets
//           no code; the wrong code links nothing; the right code links the account (`<id>=<gamertag>` in discordUsers),
//           the player is told by whisper, and a direct message from the account runs as that player (a member)
// Env: DC1_PANEL_PORT (default a random port in 10650..10654), DC1_OUT=<file> (the measured lines appended),
// core-truth.ts (CORE_BDS_*). Needs BDS_E2E=1.
import { appendFileSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fakeDiscord, type FakeDiscord, type FakeRest } from '../unit/health/fake-discord.ts';
import { connectPlayer, coreCmd, E2E, prepareServer, uniqueName, until, type CoreCli } from './core-truth.ts';
import { panelClient, quitPanelCli, startPanelCli, type PanelCli } from './panel-e2e.ts';

const panel = panelClient(Number(process.env.DC1_PANEL_PORT ?? 10650 + randomInt(5))); // 10650..10654: the fake Discord has 10655..10659
/** Obviously fake, in a bot token's shape; the bot never sees Discord in this test. */
const TOKEN = `NOT-A-REAL-TOKEN-e2e-dc1-${randomInt(1000, 9999)}.fake00.NOT-A-REAL-TOKEN-just-for-this-test`;
const OWNER = '111111111111111111';
const NEWCOMER = '222222222222222222';
const DM = '939393939393939393';

type Player = Awaited<ReturnType<typeof connectPlayer>>;

describe.skipIf(!E2E)('core: a Discord account linked to a gamertag (decision 0158)', () => {
  const notes: string[] = [];
  let run: PanelCli | undefined;
  let cli: CoreCli | undefined;
  let fake: FakeDiscord | undefined;
  let target: Player | undefined;
  let other: Player | undefined;
  /** Every text-bearing packet each player got: [packet, its JSON]. */
  const got = new Map<string, [string, string][]>();
  const note = (line: string): void => {
    notes.push(line);
    console.log(`[dc1] ${line}`);
  };
  const listen = (pl: Player): void => {
    const out: [string, string][] = [];
    got.set(pl.name, out);
    for (const name of ['text', 'set_title', 'toast_request', 'command_output', 'modal_form_request', 'book_edit']) pl.conn.on(name, (p) => out.push([name, JSON.stringify(p, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v))]));
  };
  const bot = (): string => cli!.name;
  /** The answer of an interaction (the private one, flags 64). */
  const answerOf = (id: string): FakeRest | undefined => fake!.callbacks.find((c) => c.path.includes(`/interactions/${id}/`));
  const link = async (arg: string): Promise<{ text: string; ms: number }> => {
    const t = Date.now();
    const id = fake!.slash({ user: NEWCOMER, name: 'link', options: { gamertag_or_code: arg }, channel: DM });
    const a = await until(() => Promise.resolve(answerOf(id)), 10_000, `the answer to /link ${arg.replace(/\d{6}/, '<code>')}`, 50);
    const body = a.body as { data: { flags?: number; content: string } };
    expect(body.data.flags).toBe(64);
    return { text: body.data.content, ms: a.at - t };
  };

  beforeAll(async () => {
    fake = await fakeDiscord({ token: TOKEN, ports: [10655, 10659] });
    await prepareServer({ time: 'noon' });
    target = await connectPlayer(uniqueName('Dc1Link'));
    other = await connectPlayer(uniqueName('Dc1Other'));
    for (const p of [target, other]) {
      listen(p);
      await coreCmd('deop', p.name); // a plain player: an operator also gets the server's feedback of other players' commands
    }
    const keep = { origin: process.env.BEDROCKBOT_DISCORD_TEST_ORIGIN, token: process.env.BEDROCKBOT_DISCORD_TOKEN };
    process.env.BEDROCKBOT_DISCORD_TEST_ORIGIN = fake.origin;
    process.env.BEDROCKBOT_DISCORD_TOKEN = TOKEN;
    try {
      run = startPanelCli(panel, { prefix: 'bot-e2e-dc1-', args: ['--set', 'discordBot=on', '--set', `discordUsers=${OWNER}`, '--set', `members=${target.name}`] });
    } finally {
      const put = (k: string, v: string | undefined): void => {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      };
      put('BEDROCKBOT_DISCORD_TEST_ORIGIN', keep.origin);
      put('BEDROCKBOT_DISCORD_TOKEN', keep.token);
    }
    cli = run.cli;
    await panel.healthy(30_000);
    await until(async () => ((await panel.state()).self.pos ? true : undefined), 30_000, 'the bot in the game', 250);
    await until(() => Promise.resolve(fake!.readies >= 1 ? true : undefined), 30_000, 'READY at the fake gateway', 100);
  }, 120_000);

  afterAll(async () => {
    await quitPanelCli(panel, cli);
    for (const p of [target, other]) await p?.close().catch(() => undefined);
    run?.cleanup();
    await fake?.close();
    const out = `[discord-link e2e] port ${panel.port}, fake Discord ${fake?.port}\n  ${notes.join('\n  ')}\n`;
    console.log(out);
    if (process.env.DC1_OUT) appendFileSync(process.env.DC1_OUT, out);
  }, 60_000);

  it('link: the code is whispered to that player alone; the wrong code links nothing; the right one links the account as that player', async () => {
    const absent = await link('NoSuchPlayer42');
    expect(absent.text).toBe('No player named NoSuchPlayer42 is in the game now: join the game with that gamertag, then /link NoSuchPlayer42 again.');
    const from = { target: got.get(target!.name)!.length, other: got.get(other!.name)!.length };
    const t = Date.now();
    const asked = await link(target!.name.toLowerCase());
    expect(asked.text).toBe(`A code went to ${target!.name} in the game as a whisper (only they see it). Type it here within 5 minutes: /link <the code> (or !link <the code>).`);
    const whisper = await until(() => Promise.resolve(got.get(target!.name)!.slice(from.target).find(([n, j]) => n === 'text' && j.includes('on Discord asks to act as you'))), 10_000, 'the whisper with the code', 50);
    const heardMs = Date.now() - t;
    const msg = JSON.parse(whisper[1]) as { type: string; source_name?: string; message: string };
    expect(msg.type).toBe('whisper');
    expect((msg.source_name ?? '').replace(/§./g, '')).toBe(bot());
    const code = /\/link (\d{6}) /.exec(msg.message)![1]!;
    // nobody else got it: no packet of the other player, no message or answer to Discord, nothing in the bot's output
    const otherGot = got.get(other!.name)!.slice(from.other);
    expect(otherGot.filter(([, j]) => j.includes(code))).toEqual([]);
    expect(fake!.rest.filter((r) => r.method !== 'GET' && JSON.stringify(r.body ?? '').includes(code))).toEqual([]);
    expect(cli!.output()).not.toContain(code);
    expect(cli!.output()).toContain(`discord: a link code went to ${target!.name.slice(0, 1)}*** by whisper, for user ...${NEWCOMER.slice(-4)}`);
    // a stranger may do nothing else
    const wrong = await link(code === '000000' ? '000001' : '000000');
    expect(wrong.text).toBe(`Not linked: wrong code: type the 6 digits the bot whispered to ${target!.name} in the game.`);
    expect((await panel.cmd('!set discordUsers')).body.replies.join(' ')).not.toContain(NEWCOMER);
    const done = await link(code);
    expect(done.text).toMatch(new RegExp(`^Linked: on Discord you act as ${target!.name} now, a member: you may use every command except`));
    const users = (await panel.cmd('!set discordUsers')).body.replies.join(' ');
    expect(users).toContain(`...${NEWCOMER.slice(-4)}`);
    const told = await until(() => Promise.resolve(got.get(target!.name)!.find(([n, j]) => n === 'text' && j.includes('now acts as you with the bot'))), 10_000, 'the whisper that the account is linked', 50);
    expect(got.get(other!.name)!.filter(([, j]) => j.includes('acts as you')).length).toBe(0);
    // a direct message from the account runs as that player now
    const t2 = Date.now();
    fake!.message({ author: NEWCOMER, channel: DM, content: 'pos' });
    const pos = await until(() => Promise.resolve(fake!.posts.find((p) => p.path === `/channels/${DM}/messages` && p.at >= t2)), 10_000, 'the reply to pos', 50);
    expect(cli!.output()).toMatch(new RegExp(`discord: !pos \\(as ${target!.name.slice(0, 1)}\\*\\*\\*, a member, from ${NEWCOMER}\\)`)); // the gamertag masked: members read the log
    expect(cli!.output()).not.toMatch(new RegExp(`discord: [^\\n]*(?:linked to ${target!.name}|as ${target!.name},|went to ${target!.name})`));
    expect(cli!.output()).not.toContain(code);
    note(`link: no player NoSuchPlayer42 answered in ${absent.ms} ms; /link answered in ${asked.ms} ms and the whisper reached the player ${heardMs} ms after the /link; ${otherGot.length} packets the other player got meanwhile, none with the code, nor any call to Discord or the bot's output; the wrong code: "${wrong.text}"; linked in ${done.ms} ms: "${done.text.slice(0, 80)}..."; the player told ("${(JSON.parse(told[1]) as { message: string }).message}"); the account's pos: "${String(pos.body.content).replace(/\n/g, ' ')}"`);
  }, 90_000);
});
