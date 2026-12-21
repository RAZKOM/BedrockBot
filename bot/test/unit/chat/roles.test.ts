// Who may do what (decision 0155, chat/roles.ts): the three roles, every command's required role (the guard: a command
// registered without one fails here), and the one check in the dispatch whatever door a line came through (the game
// chat, a whisper, the console, the queue, a scope's role); `!say` and `!role`. The panel's and Discord's doors are in
// health/panel-server.test.ts and health/discord-bot.test.ts.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SaidLine } from '../../../src/chat/chat.ts';
import { parseOwners } from '../../../src/chat/chat.ts';
import { queueOf } from '../../../src/chat/commands-queue.ts';
import { COMMAND_ROLES, GUEST_COMMANDS, hideCommandText, hideSignInCode, OWNER_SETTINGS, seesSetting, memberList, parseMembers, queuedLineRefusal, requiredRole, roleOf } from '../../../src/chat/roles.ts';
import { lowerRole, roleAllows } from '../../../src/core/role.ts';
import { newScope } from '../../../src/core/scope.ts';
import type { ChatLine } from '../../../src/core/text.ts';
import { RuntimeSettings, SETTING_KEYS } from '../../../src/config/settings.ts';
import { Metrics } from '../../../src/connection/metrics.ts';
import { EventBus } from '../../../src/events/bus.ts';
import { tokenSource } from '../../../src/health/notify/discord-access.ts';
import { DiscordBot } from '../../../src/health/notify/discord-bot.ts';
import { setupPanel, type PanelDeps } from '../../../src/health/panel/index.ts';
import { silentLogger } from '../../../src/log.ts';
import { setup } from '../connection-fakes.ts';
import { afkChat } from './afk-chat.ts';

const line = (type: ChatLine['type'], source: string, body: string): ChatLine => ({ type, source, message: type === 'announcement' ? `[${source}] ${body}` : body, body, xuid: '', truth: false });
const consoleLine = (body: string): ChatLine => line('announcement', 'Server', body);

describe('roles: the pure parts', () => {
  it('owner > member > guest; the lower of two', () => {
    expect(roleAllows('owner', 'member')).toBe(true);
    expect(roleAllows('member', 'owner')).toBe(false);
    expect(roleAllows('guest', 'guest')).toBe(true);
    expect(roleAllows('guest', 'member')).toBe(false);
    expect(lowerRole('owner', 'member')).toBe('member');
    expect(lowerRole('guest', 'owner')).toBe('guest');
  });

  it('members: gamertags or xuid:, comma separated, or none; a wrong entry says what is wrong', () => {
    expect(parseMembers(' Alex ,  xuid:2535400000000009, alex ')).toBe('Alex, xuid:2535400000000009');
    expect(parseMembers('none')).toBe('none');
    expect(parseMembers('')).toBe('none');
    expect(() => parseMembers('Alex, <script>')).toThrow(/gamertags or xuid:<xuid>/);
    expect(() => parseMembers(Array.from({ length: 21 }, (_, i) => `P${i}`).join(','))).toThrow(/at most 20/);
    expect(memberList('Alex, xuid:2535400000000009')).toEqual(['Alex', 'xuid:2535400000000009']);
    expect(memberList('none')).toEqual([]);
    expect(() => new RuntimeSettings().set('members', 'Alex;drop')).toThrow(/members must be/);
  });

  it('the role of a sender: the owners (by name or xuid; the console while consoleOwner is on), the members, else a guest', () => {
    const owners = parseOwners(['Steve', 'xuid:42']);
    const members = ['Alex', 'xuid:77'];
    expect(roleOf({ kind: 'player', name: 'steve', xuid: '' }, owners, members)).toBe('owner');
    expect(roleOf({ kind: 'player', name: 'Anyone', xuid: '42' }, owners, members)).toBe('owner');
    expect(roleOf({ kind: 'player', name: 'ALEX', xuid: '' }, owners, members)).toBe('member');
    expect(roleOf({ kind: 'player', name: 'Other', xuid: '77' }, owners, members)).toBe('member');
    expect(roleOf({ kind: 'player', name: 'Mallory', xuid: '' }, owners, members)).toBe('guest');
    expect(roleOf({ kind: 'console' }, owners, members)).toBe('owner');
    expect(roleOf({ kind: 'console' }, parseOwners(['Steve'], false), members)).toBe('guest');
  });

  it('the rules over arguments: a member reads settings, the brake and the mode; an owner changes them', () => {
    expect(requiredRole('set', [])).toBe('member');
    expect(requiredRole('set', ['guardRadius'])).toBe('member');
    expect(requiredRole('set', ['guardRadius', '8'])).toBe('owner');
    expect(requiredRole('set', ['members', 'Alex'])).toBe('owner'); // roles are settings
    expect(requiredRole('brake', [])).toBe('member');
    expect(requiredRole('brake', ['on'])).toBe('owner');
    expect(requiredRole('mode', ['status'])).toBe('member');
    expect(requiredRole('mode', ['bold'])).toBe('owner');
    expect(requiredRole('verbose', ['whisper', 'debug'])).toBe('owner');
    expect(requiredRole('sleep', ['on'])).toBe('owner'); // autoSleep
    expect(requiredRole('sleep', [])).toBe('member');
    expect(requiredRole('guard', ['24'])).toBe('owner'); // guardRadius
    expect(requiredRole('guard', ['here'])).toBe('member');
    expect(requiredRole('breed', ['pen'])).toBe('owner');
    expect(requiredRole('discord', ['commands', 'sync'])).toBe('owner');
    // decision 0158: who may command the bot from Discord is a role change; the role sync changes the server's roles
    for (const a of [['add', '<@1>'], ['remove', '1234'], ['people'], ['sync'], ['ADD', 'x']]) expect([a, requiredRole('discord', a)]).toEqual([a, 'owner']);
    for (const a of [[], ['status'], ['setup'], ['test'], ['commands']]) expect([a, requiredRole('discord', a)]).toEqual([a, 'member']);
    expect(hideSignInCode('!link 123456')).toBe('!link ******');
    expect(hideSignInCode('/link 654321')).toBe('/link ******');
    expect(hideSignInCode('!wp set link 10 64 3')).toBe('!wp set link 10 64 3');
    expect(requiredRole('panel', ['devices'])).toBe('owner');
    expect(requiredRole('panel', ['revoke', 'all'])).toBe('owner');
    expect(requiredRole('panel', ['login', '123456'])).toBe('member');
    expect(requiredRole('queue', ['list'])).toBe('guest');
    expect(requiredRole('queue', ['add', '!pos'])).toBe('member');
    for (const n of ['run', 'test', 'quit']) expect(requiredRole(n, ['x'])).toBe('owner');
    expect(requiredRole('say', ['hello'])).toBe('member');
    expect(requiredRole('nosuchcommand')).toBe('owner'); // closed by default
    expect(GUEST_COMMANDS).toEqual(['help', 'commands', 'status', 'pos', 'health', 'inv', 'role', 'queue', 'trades']);
  });

  it('decision 0170: asking for a design is a paid call, the owner\'s; its list, cost and presets a member\'s to read', () => {
    expect(requiredRole('design', ['a', 'nice', 'house'])).toBe('owner');
    expect(requiredRole('design', ['list', 'a', 'house'])).toBe('owner'); // (the words of a design, not the list)
    expect(requiredRole('design', ['forget', 'hut'])).toBe('owner');
    for (const a of ['list', 'cost', 'presets', 'PRESETS']) expect(requiredRole('design', [a])).toBe('member');
    expect(requiredRole('build', ['preset', 'starter_house'])).toBe('member');
    // the addendum: a design's versions a member's to read; a change, a copy of a preset and a version made current the owner's
    expect(requiredRole('design', ['versions', 'hut'])).toBe('member');
    expect(requiredRole('design', ['versions'])).toBe('owner'); // (the words of a design)
    // Track DG6: a design's bill a member's to read; a swap (a new version) the owner's
    expect(requiredRole('design', ['bill', 'hut'])).toBe('member');
    expect(requiredRole('design', ['swap', 'hut', 'stored'])).toBe('owner');
    expect(requiredRole('design', ['change', 'hut', 'add', 'a', 'chimney'])).toBe('owner');
    expect(requiredRole('design', ['from', 'starter_house'])).toBe('owner');
    expect(requiredRole('design', ['use', 'hut', 'v1'])).toBe('owner');
  });

  it('an owner\'s settings (ids, gamertags): an owner\'s to read; their values and Discord people stay out of the events, the logs and the queue', () => {
    for (const k of OWNER_SETTINGS) {
      expect(requiredRole('set', [k])).toBe('owner');
      expect(requiredRole('set', [k.toUpperCase()])).toBe('owner');
      expect([k, seesSetting('member', k), seesSetting(undefined, k), seesSetting('owner', k)]).toEqual([k, false, false, true]);
    }
    expect(requiredRole('set', ['all'])).toBe('member');
    expect(seesSetting('member', 'guardRadius')).toBe(true);
    for (const k of OWNER_SETTINGS) expect(SETTING_KEYS).toContain(k); // each a real setting
    expect(hideCommandText('!set discordUsers 123456789012345678=Steve')).toBe('!set discordUsers ***');
    expect(hideCommandText('!set members Alex, Bob')).toBe('!set members ***');
    expect(hideCommandText('!set guardRadius 8')).toBe('!set guardRadius 8');
    expect(hideCommandText('!set discordUsers')).toBe('!set discordUsers');
    expect(hideCommandText('!discord add @Steve member')).toBe('!discord add ***');
    expect(hideCommandText('!discord remove 5678')).toBe('!discord remove ***');
    expect(hideCommandText('!discord people')).toBe('!discord people');
    expect(hideCommandText('!queue add !set discordChannels 987654321098765432')).toBe('!queue add !set discordChannels ***');
    expect(hideCommandText('!panel login 123456')).toBe('!panel login ******');
  });

  it('a queued line is checked against the role of whoever queues it', () => {
    expect(queuedLineRefusal('!set guardRadius 8', 'member')).toMatch(/^!set: only the bot's owner may do that/);
    expect(queuedLineRefusal('run /time set day', 'member')).toMatch(/^!run: only the bot's owner/);
    expect(queuedLineRefusal('!goto 1 2 3', 'member')).toBeUndefined();
    expect(queuedLineRefusal('!goto 1 2 3', 'guest')).toMatch(/^!goto: only the bot's owners and members/);
    expect(queuedLineRefusal('!set guardRadius 8', 'owner')).toBeUndefined();
  });

  it('a sign-in code never goes into the events or the logs', () => {
    expect(hideSignInCode('!panel login 123456')).toBe('!panel login ******');
    expect(hideSignInCode('!panel login 123456 yes')).toBe('!panel login ****** yes');
    expect(hideSignInCode('!panel login yes')).toBe('!panel login yes');
    expect(hideSignInCode('!goto 1 2 3')).toBe('!goto 1 2 3');
  });
});

describe('every command has a required role (the guard)', () => {
  it('each command the afk task, the panel and the Discord bot register is in COMMAND_ROLES, and each entry is a command', () => {
    const { chat } = afkChat();
    const { conn } = setup();
    const runtime = new RuntimeSettings();
    const stub = { name: 'afk', start() {}, stop() {}, status: () => ({}), position: () => undefined, statusLine: () => ({}), processLines: () => [] };
    const deps: PanelDeps = {
      settings: { healthPort: 9999, panel: { host: '127.0.0.1', port: undefined, token: undefined }, server: 'x', task: 'afk' },
      conn,
      metrics: new Metrics(),
      chat,
      built: { ctx: { clock: () => ({ timeOfDay: 0 }) }, respawn: { health: 20 }, mobility: undefined } as unknown as PanelDeps['built'],
      runningTask: stub,
      runtime,
      log: silentLogger,
      icons: null,
      events: new EventBus(),
    };
    setupPanel(deps);
    new DiscordBot({ chat, settings: runtime, tokens: tokenSource({ env: {}, configDir: undefined }), log: silentLogger, bus: new EventBus() });
    const names = chat.commandNames();
    for (const n of ['panel', 'notify', 'discord', 'run', 'say', 'role', 'queue', 'answer']) expect(names, n).toContain(n);
    const missing = names.filter((n) => !(n in COMMAND_ROLES));
    expect(missing, 'commands with no required role in chat/roles.ts COMMAND_ROLES').toEqual([]);
    const stale = Object.keys(COMMAND_ROLES).filter((n) => !names.includes(n));
    expect(stale, 'COMMAND_ROLES entries that are no command').toEqual([]);
  });
});

describe('the one check in the dispatch (the afk registry; the console an owner, Alex a member, Mallory a guest)', () => {
  let dir: string;
  const env = process.env.BEDROCKBOT_QUEUE_DIR;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'roles-'));
    process.env.BEDROCKBOT_QUEUE_DIR = dir;
  });
  afterAll(() => {
    if (env === undefined) delete process.env.BEDROCKBOT_QUEUE_DIR;
    else process.env.BEDROCKBOT_QUEUE_DIR = env;
    rmSync(dir, { recursive: true, force: true });
  });

  function bot() {
    const b = afkChat();
    b.settings.set('members', 'Alex');
    const said: SaidLine[] = [];
    b.chat.onSaid((l) => said.push(l));
    const send = (l: ChatLine, typed = true): string[] => {
      const n = said.length;
      b.chat.handle(l, typed);
      return said.slice(n).map((s) => s.text);
    };
    return { ...b, said, send };
  }

  it('the game chat and a whisper: a member is refused settings, !run, !test and !quit, with what to do; reads and works', () => {
    const b = bot();
    for (const type of ['chat', 'whisper'] as const) {
      expect(b.send(line(type, 'Alex', '!set guardRadius 8'))[0]).toBe("!set: only the bot's owner may do that (settings, roles, the brake, !run, !test and !quit are theirs); ask the owner");
      expect(b.send(line(type, 'Alex', '!set members Alex, Mallory'))[0]).toMatch(/^!set: only the bot's owner/);
      expect(b.send(line(type, 'Alex', '!run /time set day'))[0]).toMatch(/^!run: only the bot's owner/);
      expect(b.send(line(type, 'Alex', '!test cmd /time set day'))[0]).toMatch(/^!test: only the bot's owner/);
      expect(b.send(line(type, 'Alex', '!quit'))[0]).toMatch(/^!quit: only the bot's owner/);
      expect(b.send(line(type, 'Alex', '!brake on'))[0]).toMatch(/^!brake: only the bot's owner/);
      // decision 0157: the world commands of operator mode are the owner's, with their own words
      for (const c of ['!fill 1 60 1 3 62 3 stone yes', '!empty here 3 3 1', '!clone 0 60 0 1 61 1 to 9 60 0', '!structure list', '!undo yes']) expect(b.send(line(type, 'Alex', c))[0]).toBe(`!${c.slice(1).split(' ')[0]}: only the bot's owner may change the world with the game's commands (!fill, !empty, !clone, !structure, !undo); ask the owner`);
      expect(b.send(line(type, 'Alex', '!set guardRadius'))[0]).toMatch(/^guardRadius 16 /);
    }
    expect(b.settings.get('guardRadius')).toBe(16);
    expect(b.settings.get('members')).toBe('Alex');
    expect(b.send(line('chat', 'Alex', '!role'))).toEqual(['you are a member: every command except settings, roles, the brake, !run, !test, !quit, !design and the world commands (!fill, !empty, !clone, !structure, !undo)']);
  });

  it('a guest: the read-only commands; anything else refused once per 10 min, an unknown command ignored', () => {
    const b = bot();
    expect(b.send(line('chat', 'Mallory', '!goto 1 2 3'))).toEqual(["!goto: only the bot's owners and members may use it; you may use !help, !commands, !status, !pos, !health, !inv, !role, !queue, !trades (an owner adds members with !set members)"]);
    expect(b.send(line('whisper', 'Mallory', '!set guardRadius 8'))).toEqual([]); // told once already
    expect(b.send(line('chat', 'Mallory', '!nosuch'))).toEqual([]);
    expect(b.send(line('chat', 'Mallory', '!role'))[0]).toBe('you are not an owner or a member: only !help, !commands, !status, !pos, !health, !inv, !role, !queue, !trades');
    expect(b.send(line('chat', 'Mallory', '!queue'))[0]).toMatch(/^queue: /);
    expect(b.send(line('chat', 'Mallory', '!queue add !pos'))).toEqual([]); // refused, told already
    expect(b.settings.get('guardRadius')).toBe(16);
  });

  it('the console: an owner while consoleOwner is on; the owner sets, and roles are set through members', () => {
    const b = bot();
    expect(b.send(consoleLine('!set guardRadius 8'))[0]).toMatch(/^guardRadius = 8/);
    expect(b.send(consoleLine('!set members Alex, Bob'))[0]).toMatch(/^members = Alex, Bob/);
    expect(b.send(line('chat', 'Bob', '!role'))[0]).toMatch(/^you are a member/);
    expect(b.send(consoleLine('!role Bob'))[0]).toMatch(/^Bob is a member/);
  });

  it('the scope\'s role wins over the line\'s sender (the panel device\'s, the Discord user\'s, the queued job\'s); a step inherits it', () => {
    const b = bot();
    const n = b.said.length;
    b.chat.handle(consoleLine('!set guardRadius 8'), true, newScope('panel', '!set guardRadius 8', Date.now(), undefined, 'member'));
    expect(b.said.slice(n).map((s) => s.text)).toEqual(["!set: only the bot's owner may do that (settings, roles, the brake, !run, !test and !quit are theirs); ask the owner"]);
    expect(b.settings.get('guardRadius')).toBe(16);
    b.chat.handle(consoleLine('!quit'), true, newScope('discord', '!quit', Date.now(), undefined, 'guest'));
    expect(b.said.at(-1)?.text).toMatch(/^!quit: only the bot's owner/);
  });

  it('the queue: a member may not queue what they may not type; their queued job runs as a member', () => {
    const b = bot();
    expect(b.send(line('chat', 'Alex', '!queue add !set guardRadius 8'))).toEqual(["queue: !set: only the bot's owner may do that (settings, roles, the brake, !run, !test and !quit are theirs); ask the owner"]);
    expect(b.send(line('chat', 'Alex', '!queue add !run /time set day'))[0]).toMatch(/^queue: !run: only the bot's owner/);
    expect(b.send(line('chat', 'Alex', '!queue add !goto 1 2 3'))[0]).toMatch(/^queue: added #\d+ !goto 1 2 3/);
    expect(queueOf(b.task)!.waiting().at(-1)).toMatchObject({ command: '!goto 1 2 3', by: 'Alex', role: 'member' });
    expect(b.send(consoleLine('!queue add !set guardRadius 8'))[0]).toMatch(/^queue: added #\d+ !set guardRadius 8/); // the owner's
  });

  it('!say: the text in the public chat for everyone (a member\'s or an owner\'s), quiet; a guest is refused', () => {
    const b = bot();
    const n = b.said.length;
    b.chat.handle(line('whisper', 'Alex', '!say dinner at the base'), true);
    expect(b.said.slice(n)).toEqual([{ text: 'dinner at the base', level: 'quiet', topic: 'say', channel: 'chat', sent: false }]); // not spawned in the unit test: not sent
    expect(b.send(consoleLine('!say')).at(-1)).toBe('usage: !say <text>');
    expect(b.send(line('chat', 'Mallory', '!say hi'))[0]).toMatch(/^!say: only the bot's owners and members/);
  });
});
