// Message levels and channels (docs/chat-style.md "Levels and channels", decision 0151): each line carries a level and a
// topic, each channel shows the lines at or under its level, a reply to a player's command is whispered to them (the
// chat when the server refuses /tell), and `!verbose` shows and sets the levels.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Chat, parseOwners, WHISPER_REFUSED, type SaidLine } from '../../../src/chat/chat.ts';
import { at, CHANNELS, DEFAULT_LEVELS, parseTopicsText, settingsLevels, shows, topicLevels, topicOf, verboseCommand, verboseStatus, withTopic } from '../../../src/chat/levels.ts';
import { SLASH_MAX, tellCommand } from '../../../src/chat/route.ts';
import { wireSize } from '../../../src/chat/style.ts';
import { RuntimeSettings, SETTING_DEFS, type SettingKey } from '../../../src/config/settings.ts';
import type { TextPacket } from '../../../src/connection/types.ts';
import { silentLogger } from '../../../src/log.ts';
import { connectAndSpawn, setup, type FakeClient } from '../connection-fakes.ts';

/** A command typed by the player Steve in the game. */
const steveSays = (msg: string): TextPacket => ({ needs_translation: false, category: 'authored', type: 'chat', source_name: 'Steve', message: msg, xuid: '2535400000000001' });
/** A command typed in the server console (`tell <bot> !...`, as the e2e suites do). */
const consoleTells = (msg: string): TextPacket => ({ needs_translation: false, category: 'authored', type: 'whisper', source_name: 'Server', message: msg, xuid: '' });

const adapter = (s: RuntimeSettings) => ({ get: (k: string) => s.get(k as SettingKey), set: (k: string, v: unknown) => s.set(k as SettingKey, v) });

describe('levels: the pure parts', () => {
  it('a channel shows the lines at or under its level', () => {
    expect(shows('quiet', 'quiet')).toBe(true);
    expect(shows('quiet', 'normal')).toBe(false);
    expect(shows('normal', 'quiet')).toBe(true);
    expect(shows('verbose', 'debug')).toBe(false);
    expect(shows('debug', 'debug')).toBe(true);
  });

  it('the defaults: chat quiet, whisper normal, discord normal, panel verbose, console and log debug; each a setting', () => {
    expect(DEFAULT_LEVELS).toEqual({ chat: 'quiet', whisper: 'normal', discord: 'normal', panel: 'verbose', console: 'debug', log: 'debug' });
    const src = settingsLevels(adapter(new RuntimeSettings()));
    for (const c of CHANNELS) expect(src.level(c), c).toBe(DEFAULT_LEVELS[c]);
    expect(src.replyTo()).toBe('whisper');
    expect(SETTING_DEFS.replyTo.default).toBe('whisper');
    expect(() => new RuntimeSettings().set('verboseChat', 'loud')).toThrow(/verboseChat must be quiet, normal, verbose, debug/);
  });

  it('the topic is the command of the line: `!get wood 16` -> get; no command -> other', () => {
    expect(topicOf({ command: '!get wood 16' })).toBe('get');
    expect(topicOf({ command: '/fly home' })).toBe('fly');
    expect(topicOf(undefined)).toBe('other');
  });

  it('verboseTopics: channel:topic=level entries, normalised; one set and removed', () => {
    expect(parseTopicsText('  Whisper:Fly=Verbose, chat:home=normal ')).toBe('chat:home=normal whisper:fly=verbose');
    expect(parseTopicsText('none')).toBe('none');
    expect(() => parseTopicsText('shout:fly=verbose')).toThrow(/channel:topic=level/);
    expect(() => parseTopicsText('chat:fly=loud')).toThrow(/channel:topic=level/);
    expect(topicLevels('chat:home=normal whisper:fly=verbose').get('whisper:fly')).toBe('verbose');
    expect(withTopic('none', 'chat', 'fly', 'debug')).toBe('chat:fly=debug');
    expect(withTopic('chat:fly=debug', 'chat', 'fly', undefined)).toBe('none');
    // the default keeps the build lines (not tagged yet) where they went before
    expect(SETTING_DEFS.verboseTopics.default).toBe('discord:build=verbose whisper:build=verbose');
  });
});

describe('!verbose', () => {
  it('no arguments: every channel, the topics and where replies go', () => {
    const s = new RuntimeSettings();
    expect(verboseStatus(adapter(s))).toBe('levels: chat quiet, whisper normal, discord normal, panel verbose, console debug, log debug; topics discord:build=verbose, whisper:build=verbose; replies to a player: whispered (replyTo whisper); !verbose <channel> <level> [topic] changes one');
    expect(verboseCommand(adapter(s), [])).toEqual([verboseStatus(adapter(s))]);
  });

  it('<channel> <level> sets one; <channel> <level> <topic> raises one topic; back to the channel level removes it', () => {
    const s = new RuntimeSettings();
    expect(verboseCommand(adapter(s), ['discord', 'verbose'])).toEqual(['discord shows verbose lines now (normal, plus the reasons for each step)']);
    expect(s.get('verboseDiscord')).toBe('verbose');
    expect(verboseCommand(adapter(s), ['chat', 'normal', 'fly'])).toEqual(['chat shows normal lines of fly now, quiet for the rest']);
    expect(String(s.get('verboseTopics'))).toContain('chat:fly=normal');
    expect(settingsLevels(adapter(s)).topic('chat', 'fly')).toBe('normal');
    expect(verboseCommand(adapter(s), ['chat', 'quiet', '!fly'])).toEqual(['chat: fly lines follow the channel again (quiet)']);
    expect(String(s.get('verboseTopics'))).not.toContain('chat:fly');
    expect(verboseCommand(adapter(s), ['whisper'])).toEqual(['whisper: normal (!verbose whisper <level> sets it)']);
    expect(verboseCommand(adapter(s), ['shout', 'debug'])[0]).toMatch(/^usage: !verbose/);
    expect(verboseCommand(adapter(s), ['chat', 'loud'])[0]).toMatch(/^usage: !verbose/);
  });
});

describe('Chat: levels per channel and whispered replies', () => {
  let client: FakeClient;
  let chat: Chat;
  let settings: RuntimeSettings;
  let said: SaidLine[];

  /** What went out once the connection's queue is written. */
  async function sent(): Promise<string[]> {
    await vi.advanceTimersByTimeAsync(100);
    return wire();
  }

  /** Text packets (the chat) and /tell commands sent, in order: `chat: text` / `tell Steve: text`. */
  function wire(): string[] {
    const out: string[] = [];
    for (const s of client.sent) {
      if (s.name === 'text') out.push(`chat: ${String(s.params.message)}`);
      if (s.name === 'command_request') {
        const m = /^\/tell "([^"]+)" ([\s\S]*)$/.exec(String(s.params.command));
        out.push(m ? `tell ${m[1]}: ${m[2]}` : `command: ${String(s.params.command)}`);
      }
    }
    return out;
  }

  async function start(levels = true) {
    const { conn, clients } = setup({ username: 'Bot' });
    chat = new Chat(conn, { owners: parseOwners(['Steve']), log: silentLogger, maxReplies: 100 });
    settings = new RuntimeSettings();
    if (levels) chat.levelSource = settingsLevels(adapter(settings));
    said = [];
    chat.onSaid((l) => said.push(l));
    chat.register({ name: 'pos', help: '(test)', run: ({ reply }) => reply('at 1 2 3') });
    chat.register({
      name: 'job',
      help: '(test)',
      run: ({ reply }) => {
        reply('job: starting');
        setTimeout(() => {
          reply('job: skipped 3 cells (the reason)'); // untagged, later: verbose
          reply('job: done 10 of 10', 'quiet'); // the end line
        }, 100);
      },
    });
    chat.start();
    client = await connectAndSpawn(conn, clients);
    client.sent.length = 0;
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('no level source (unit tests, other tasks): every line goes to the chat as before', async () => {
    await start(false);
    chat.say('a chore line');
    client.receive('text', steveSays('!job'));
    await vi.advanceTimersByTimeAsync(200);
    expect(await sent()).toEqual(['chat: a chore line', 'chat: job: starting', 'chat: job: skipped 3 cells (the reason)', 'chat: job: done 10 of 10']);
  });

  it('an untagged line is not in quiet chat; a quiet end line is', async () => {
    await start();
    chat.say('stash: 3 stacks into the chest at 1 2 3'); // a chore, untagged: verbose
    chat.say('creeper near home', 'quiet'); // an alert
    chat.sayKept('get iron: done 3 of 3'); // a kept line: quiet by default
    expect(await sent()).toEqual(['chat: creeper near home', 'chat: get iron: done 3 of 3']);
    expect(said.map((l) => `${l.level} ${l.channel} ${l.sent}`)).toEqual(['verbose chat false', 'quiet chat true', 'quiet chat true']);
  });

  it('a player\'s command: its lines are whispered to them at the whisper level (normal): start and end, not the reasoning', async () => {
    await start();
    client.receive('text', steveSays('!job'));
    await vi.advanceTimersByTimeAsync(200);
    expect(await sent()).toEqual(['tell Steve: job: starting', 'tell Steve: job: done 10 of 10']);
    expect(said.map((l) => `${l.level} ${l.topic} ${l.channel} ${l.to ?? '-'}`)).toEqual(['normal job whisper Steve', 'verbose job whisper Steve', 'quiet job whisper Steve']);
    // an instant command's answer (said while its handler runs) is normal: the asker gets it
    client.sent.length = 0;
    client.receive('text', steveSays('!pos'));
    expect(await sent()).toEqual(['tell Steve: at 1 2 3']);
  });

  it('the topic override raises one topic on one channel', async () => {
    await start();
    settings.set('verboseTopics', 'whisper:job=verbose');
    client.receive('text', steveSays('!job'));
    await vi.advanceTimersByTimeAsync(200);
    expect(await sent()).toEqual(['tell Steve: job: starting', 'tell Steve: job: skipped 3 cells (the reason)', 'tell Steve: job: done 10 of 10']);
    // and a channel's own level
    client.sent.length = 0;
    settings.set('verboseTopics', 'none');
    settings.set('verboseWhisper', 'quiet');
    client.receive('text', steveSays('!job'));
    await vi.advanceTimersByTimeAsync(200);
    expect(await sent()).toEqual(['tell Steve: job: done 10 of 10']);
  });

  it('at(): code holding a plain callback tags what it says; a tag with the line wins', async () => {
    await start();
    const cb = (m: string) => chat.say(m);
    at('quiet', () => cb('home: died at 4 5 6'));
    at('quiet', () => chat.say('a detail', 'debug'));
    expect(await sent()).toEqual(['chat: home: died at 4 5 6']);
    expect(said.map((l) => l.level)).toEqual(['quiet', 'debug']);
  });

  it('a console command goes to the chat at the console level (debug: everything); replyTo chat puts a player\'s in the chat', async () => {
    await start();
    client.receive('text', consoleTells('!job'));
    await vi.advanceTimersByTimeAsync(200);
    expect(await sent()).toEqual(['chat: job: starting', 'chat: job: skipped 3 cells (the reason)', 'chat: job: done 10 of 10']);
    client.sent.length = 0;
    settings.set('replyTo', 'chat');
    client.receive('text', steveSays('!job'));
    await vi.advanceTimersByTimeAsync(200);
    expect(await sent()).toEqual(['chat: job: starting', 'chat: job: done 10 of 10']); // still the whisper (asker) level
  });

  it('a refused /tell: the text goes to the chat at once, whispers pause, and the bot says why once', async () => {
    await start();
    client.receive('text', steveSays('!pos'));
    await vi.advanceTimersByTimeAsync(100);
    const first = client.sent.find((s) => s.name === 'command_request')!;
    const uuid = (first.params.origin as { uuid: string }).uuid;
    client.receive('command_output', { origin: { uuid }, success_count: 0, output: [{ message_id: 'commands.generic.error.permissions' }] });
    await vi.advanceTimersByTimeAsync(500);
    expect(await sent()).toEqual(['tell Steve: at 1 2 3', 'chat: at 1 2 3', `chat: ${WHISPER_REFUSED('commands.generic.error.permissions', '!')}`]);
    expect(chat.whisperStatus().state).toBe('refused');
    // while refused: in the chat, no second notice
    client.sent.length = 0;
    client.receive('text', steveSays('!pos'));
    expect(await sent()).toEqual(['chat: at 1 2 3']);
    // a minute later whispers are tried again; a second refusal is not told again
    await vi.advanceTimersByTimeAsync(61_000);
    client.sent.length = 0;
    client.receive('text', steveSays('!pos'));
    expect(await sent()).toEqual(['tell Steve: at 1 2 3']);
    const uuid2 = (client.sent.find((s) => s.name === 'command_request')!.params.origin as { uuid: string }).uuid;
    client.receive('command_output', { origin: { uuid: uuid2 }, success_count: 0, output: [{ message_id: 'commands.generic.error.permissions' }] });
    await vi.advanceTimersByTimeAsync(500);
    expect(await sent()).toEqual(['tell Steve: at 1 2 3', 'chat: at 1 2 3']);
  });

  it('a reply the whisper cannot carry (an `@`) goes to the chat; a long one is cut to fit the command limit', async () => {
    await start();
    chat.register({ name: 'mail', help: '(test)', run: ({ reply }) => reply('mail me@example') });
    client.receive('text', steveSays('!mail'));
    expect(await sent()).toEqual(['chat: mail me@example']);
    expect(tellCommand('Steve', 'x'.repeat(600))!.length).toBeLessThanOrEqual(SLASH_MAX);
    expect(wireSize(tellCommand('Ste"ve', 'é'.repeat(300))!)).toBeLessThanOrEqual(SLASH_MAX);
    expect(tellCommand('Ste"ve', 'hi')).toBe('/tell "Steve" hi');
    expect(tellCommand('Steve', '  ')).toBeUndefined();
  });

  it('a panel or Discord command: the game chat gets it at the chat level (quiet); the listeners get every line with its level', async () => {
    await start();
    const { viaPanel } = await import('../../../src/events/actor.ts');
    viaPanel(() => chat.handle({ type: 'chat', source: 'Steve', message: '!job', body: '!job', xuid: '', truth: false } as never, true));
    await vi.advanceTimersByTimeAsync(200);
    expect(await sent()).toEqual(['chat: job: done 10 of 10']);
    expect(said.map((l) => l.text)).toEqual(['job: starting', 'job: skipped 3 cells (the reason)', 'job: done 10 of 10']);
    expect(chat.channelShows('panel', 'verbose', 'job')).toBe(true);
    expect(chat.channelShows('panel', 'debug', 'job')).toBe(false);
    expect(chat.channelShows('discord', 'verbose', 'job')).toBe(false);
    expect(chat.channelShows('discord', 'verbose', 'build')).toBe(true); // the default topic override for build
  });

  it('past the rate limit a whisper waits like a chat line, and is merged only with lines to the same player', async () => {
    const { conn, clients } = setup({ username: 'Bot' });
    chat = new Chat(conn, { owners: parseOwners(['Steve']), log: silentLogger, maxReplies: 2 });
    settings = new RuntimeSettings();
    chat.levelSource = settingsLevels(adapter(settings));
    chat.register({ name: 'many', help: '(test)', run: ({ reply }) => { for (let i = 1; i <= 4; i++) reply(`line ${i}`); } });
    chat.start();
    client = await connectAndSpawn(conn, clients);
    client.sent.length = 0;
    client.receive('text', steveSays('!many'));
    expect(await sent()).toEqual(['tell Steve: line 1', 'tell Steve: line 2']);
    await vi.advanceTimersByTimeAsync(11_000);
    expect(await sent()).toEqual(['tell Steve: line 1', 'tell Steve: line 2', 'tell Steve: line 3 | line 4']);
  });

  it('a line for the asker alone (to: asker, decision 0155): whispered even with replyTo chat, never resent to the chat, no game copy for a console or panel asker', async () => {
    await start();
    chat.register({ name: 'secret', help: '(test)', run: ({ reply }) => reply('for you alone', { level: 'quiet', to: 'asker' }) });
    settings.set('replyTo', 'chat');
    client.receive('text', steveSays('!secret'));
    expect(await sent()).toEqual(['tell Steve: for you alone']);
    expect(said.at(-1)).toMatchObject({ channel: 'whisper', to: 'Steve', private: true, sent: true });
    // the server refuses the /tell: the line is not resent to the chat
    const uuid = (client.sent.find((s) => s.name === 'command_request')!.params.origin as { uuid: string }).uuid;
    client.sent.length = 0;
    client.receive('command_output', { origin: { uuid }, success_count: 0, output: [{ message_id: 'commands.generic.error.permissions' }] });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(wire()).toEqual([]);
    // a console asker, a panel asker: nothing in the game
    client.receive('text', consoleTells('!secret'));
    const { viaPanel } = await import('../../../src/events/actor.ts');
    viaPanel(() => chat.handle({ type: 'chat', source: 'Steve', message: '!secret', body: '!secret', xuid: '', truth: false } as never, true));
    expect(await sent()).toEqual([]);
    expect(said.slice(-2).map((l) => `${String(l.private)} ${String(l.sent)} ${l.to ?? '-'}`)).toEqual(['true false -', 'true false -']);
    // `to: chat` (a `!say` text): the public chat, whatever the asker
    chat.register({ name: 'shout', help: '(test)', run: ({ reply }) => reply('hello all', { level: 'quiet', to: 'chat' }) });
    settings.set('replyTo', 'whisper');
    client.receive('text', steveSays('!shout'));
    expect(await sent()).toEqual(['chat: hello all']);
  });

  it('an own line (a late quiet answer that names people): a whisper to a game asker, never the chat; the panel asker reads it in the panel, Discord in its reply', async () => {
    await start();
    chat.register({ name: 'people', help: '(test)', run: ({ reply }) => void Promise.resolve().then(() => reply('people: alex (...1234): an owner', { level: 'quiet', to: 'own' })) });
    settings.set('replyTo', 'chat');
    client.receive('text', steveSays('!people'));
    expect(await sent()).toEqual(['tell Steve: people: alex (...1234): an owner']);
    expect(said.at(-1)).toMatchObject({ channel: 'whisper', to: 'Steve', private: true, sent: true });
    client.sent.length = 0;
    const { viaPanel, viaDiscord } = await import('../../../src/events/actor.ts');
    const { newScope } = await import('../../../src/chat/scope.ts');
    const line = { type: 'chat', source: 'Steve', message: '!people', body: '!people', xuid: '', truth: false } as never;
    viaPanel(() => chat.handle(line, true, newScope('panel', '!people')));
    expect(await sent()).toEqual([]); // no game copy
    expect(said.at(-1)).toMatchObject({ sent: false });
    expect(said.at(-1)!.private).toBeUndefined(); // the panel's bot chat lists it (only signed-in devices read it)
    viaDiscord(() => chat.handle(line, true, newScope('discord', '!people')));
    expect(await sent()).toEqual([]);
    expect(said.at(-1)).toMatchObject({ sent: false, private: true }); // Discord's reply follows the scope; no panel list
    client.receive('text', consoleTells('!people'));
    expect(await sent()).toEqual([]);
  });

  it('a secret whisper (decision 0158: a Discord link code): to that player alone, never to the chat, the listeners or a resend', async () => {
    await start();
    settings.set('replyTo', 'chat');
    expect(chat.whisperSecret('Alex', 'your code: 123456')).toBeUndefined();
    expect(await sent()).toEqual(['tell Alex: your code: 123456']);
    expect(said).toEqual([]); // the panel's chat list, Discord and the events never see it
    const uuid = (client.sent.find((s) => s.name === 'command_request')!.params.origin as { uuid: string }).uuid;
    client.sent.length = 0;
    client.receive('command_output', { origin: { uuid }, success_count: 0, output: [{ message_id: 'commands.generic.error.permissions' }] });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(wire()).toEqual([]); // refused: not resent to the chat
    expect(chat.whisperSecret('Alex', 'mail me @everyone')).toBe('that cannot be whispered');
  });
});

describe('guard: a wrapper of chat.say passes the level on', () => {
  it('every `.say = (...)` in bot/src takes the tag and hands it to the say it wraps', () => {
    const root = fileURLToPath(new URL('../../../src', import.meta.url));
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const n of readdirSync(dir)) {
        const p = join(dir, n);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith('.ts')) files.push(p);
      }
    };
    walk(root);
    const bad: string[] = [];
    let seen = 0;
    for (const f of files) {
      const lines = readFileSync(f, 'utf8').split('\n');
      lines.forEach((l, i) => {
        const m = /\.say = \(([^)]*)\)/.exec(l);
        if (!m) return;
        seen++;
        const body = lines.slice(i, i + 6).join('\n');
        if (!m[1]!.includes(',') || !/say0?\(\w+, tag\)/.test(body)) bad.push(`${f}:${i + 1}`);
      });
    }
    expect(seen).toBeGreaterThanOrEqual(5);
    expect(bad).toEqual([]);
  });
});
