// docs/ux.md: command tiers and the help formats on the real afk registry, !mode,
// the welcome whisper, the three hint rules, natural-language answers, the panel's Help data, and
// "!get never takes from chests" (but the bow's kit: Track BK1).
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { Chat } from '../../../src/chat/chat.ts';
import { BY_ITSELF, FIRST_SETTINGS, FRONT_DOOR, frontHelp, hintFor, KIND_HEADING, splitHelp, TOOLS, type HintFacts } from '../../../src/chat/help.ts';
import { statusNowLines } from '../../../src/chat/commands.ts';
import { compass8, directionHint, parseFaceArgs, registerFaceCommand, relativeTo, statusNow } from '../../../src/chat/commands-nav.ts';
import { WaypointStore } from '../../../src/waypoints/store.ts';
import { MAX_WIRE, strip, wireSize } from '../../../src/chat/style.ts';
import { applyMode, currentMode, MODE_KEYS, modeCommand, modeLine, modeValues } from '../../../src/chat/modes.ts';
import { attachWelcome, welcomeLines, welcomeVersion } from '../../../src/chat/welcome.ts';
import type { Connection } from '../../../src/connection/connection.ts';
import { RuntimeSettings, SETTING_DEFS } from '../../../src/config/settings.ts';
import { panelRoutes } from '../../../src/health/panel/routes.ts';
import { buildPanelHelp, type PanelHelp } from '../../../src/health/panel/state.ts';
import { silentLogger } from '../../../src/log.ts';
import { checkPlan } from '../../../src/nl/executor.ts';
import { parsePlan } from '../../../src/nl/plan.ts';
import { buildSystemPrompt, EXAMPLES } from '../../../src/nl/prompt.ts';
import { lookup, unknownReply } from '../../../src/skills/items/catalog.ts';
import { GET_PROCESSES, GET_STOCK_ITEMS } from '../../../src/chat/commands-get.ts';
import { afkChat } from './afk-chat.ts'; // shared with the map screen's guard test (decision 0062)
import { context as nlContext, makeFrontEnd, standardCommands } from '../nl/helpers.ts';
import { FakeProvider } from '../../../src/nl/fake.ts';
import { NL_PROVIDER_KEY } from '../../../src/nl/provider.ts';

/** Task values with a natural-language provider set up (`!do` on the front door). */
const WITH_NL = { [NL_PROVIDER_KEY]: new FakeProvider([]) };

/** A Chat on a fake spawned connection; `sent` collects the chat packets' text. */
function bareChat(maxReplyLength = 256) {
  const sent: string[] = [];
  const conn = { state: 'spawned', username: 'Bot', queue: (_n: string, p: { message?: string }) => sent.push(p.message ?? ''), on: () => () => undefined } as unknown as Connection;
  return { chat: new Chat(conn, { log: silentLogger, maxReplyLength, maxReplies: 100 }), sent };
}

describe('tiers and !help on the afk registry', () => {
  const { chat } = afkChat(undefined, WITH_NL);
  const infos = chat.commandInfo();
  const byName = new Map(infos.map((c) => [c.name, c]));

  it('the front door is exactly FRONT_DOOR; every command has a group and an example', () => {
    expect(infos.filter((c) => c.tier === 'front').map((c) => c.name).sort()).toEqual([...FRONT_DOOR].sort());
    const missing = infos.filter((c) => !c.example).map((c) => c.name);
    expect(missing).toEqual([]);
    for (const n of ['gather', 'mine', 'food', 'cook', 'farm', 'breed', 'kill', 'eat', 'equip', 'sleep', 'drop', 'inv', 'wp', 'shelter', 'pause', 'resume', 'set', 'pos', 'quit', 'health', 'top', 'goto', 'mode', 'commands']) {
      expect(byName.get(n)?.tier, n).toBe('more');
    }
  });

  it('the auto lines are on the commands the bot really runs by itself', () => {
    for (const n of ['cook', 'eat', 'equip', 'sleep', 'food', 'get', 'drop', 'home', 'shelter', 'breed', 'wp']) expect(byName.get(n)?.auto, n).toBeTruthy();
    // the deletion candidates of docs/ux.md: `more` without an automatic trigger
    const candidates = infos.filter((c) => c.tier === 'more' && !c.auto).map((c) => c.name).sort();
    expect(candidates).toEqual(['brew', 'clone', 'colors', 'commands', 'design', 'empty', 'enchant', 'face', 'farm', 'fill', 'gather', 'goto', 'health', 'inv', 'kill', 'land', 'learn', 'light', 'mending', 'mine', 'mode', 'nether', 'no', 'overworld', 'pause', 'pos', 'put', 'quarry', 'quit', 'recover', 'resume', 'role', 'run', 'say', 'scan', 'set', 'shear', 'stock', 'structure', 'top', 'trade', 'trades', 'tunnel', 'undo', 'verbose', 'yes']); // Track RF33: + put (asked for, nothing runs by itself); Track FD2: + shear (asked for, or a step of `!get <colour>_wool`; nothing runs by itself); decision 0174: + light (asked for, nothing runs by itself); Track SC1: + scan (asked for, nothing runs by itself); decision 0170: + design (asked for, never builds by itself); decision 0165 addendum: + recover (asked for, nothing runs by itself); decision 0162: + trade, trades (asked for, nothing runs by itself), + mending (its addendum: asked for, nothing runs by itself); decision 0163: + brew, enchant (asked for, nothing runs by itself); decision 0157: + clone, empty, fill, structure, undo (the owner's world commands, nothing runs by itself); decision 0155: + role, run, say (asked for, nothing runs by itself); + face (turns the head); decision 0151: + verbose (the channels' levels) // merge: + stock (unload and chests have auto lines); + nether, overworld (portal has an auto line); + land (fly has the auto line); chat style: + colors (a demo, nothing runs by itself); + learn (a recording the owner starts)
  });

  it('!help: at most 4 messages of 256, the front door only, ending with !help all and !help <command>', () => {
    const lines = chat.helpReplies([]);
    console.log(lines.join('\n'));
    expect(lines.length).toBeLessThanOrEqual(4);
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(256);
    const text = lines.join(' ');
    for (const n of FRONT_DOOR) expect(text, n).toContain(`!${n} `);
    for (const n of ['cook', 'mine', 'gather', 'kill', 'pause']) expect(text).not.toContain(`!${n} `);
    expect(lines.at(-1)).toMatch(/!help all, !help <command>$/);
    expect(lines.at(-1)).toContain('!mode careful|normal|bold');
  });

  it('!help shortens itself when the front door grows (after the merge)', () => {
    const more = [...infos, ...['build', 'explore', 'unload'].map((n) => ({ name: n, tier: 'front' as const, group: 'work' as const, help: `x (a long description of ${n} that takes up a good part of a chat line by itself)`, syntax: 'x', phrase: `a long description of ${n} that takes up a good part of a chat line by itself` }))];
    const lines = frontHelp(more);
    expect(lines.length).toBeLessThanOrEqual(4);
    for (const n of ['build', 'explore', 'unload', ...FRONT_DOOR]) expect(lines.join(' ')).toContain(`!${n}`);
  });

  it('!help all and !commands: every command by group, names only, at most 4 messages', () => {
    const lines = chat.helpReplies(['all']);
    console.log(lines.join('\n'));
    expect(lines.length).toBeLessThanOrEqual(4);
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(256);
    const words = new Set(lines.join(' ').split(/[\s:;,()]+/));
    for (const c of infos) expect(words.has(c.name), c.name).toBe(true);
    expect(chat.helpReplies(['commands'])).toEqual(lines);
    const said: string[] = [];
    chat.commandInfo();
    const def = (chat as unknown as { commands: Map<string, { run(c: unknown): void }> }).commands.get('commands')!;
    def.run({ args: [], reply: (m: string) => said.push(m) });
    expect(said).toEqual(lines);
  });

  it('!help <command>: syntax and description, the example, the auto line', () => {
    const cook = chat.helpReplies(['cook']);
    console.log(cook.join('\n'));
    expect(cook[0]).toBe('!cook: cook the raw food carried near home in a smoker or furnace of my own, set down and picked up after; coal out of the home chests [work, by itself]'); // (Track RF62: the cook's own cookers) // a behaviour (help.ts BY_ITSELF)
    expect(cook[1]).toBe('example: !cook');
    expect(cook[2]).toMatch(/^also on its own: after every hunt/);
    const get = chat.helpReplies(['!get']);
    expect(get[0]).toMatch(/^!get <item> \[n\] \[<item> n \.\.\.\] \| ores n | kit | stop | status: makes wood\| stop \| status: makes wood.*never from chests \[work, front door\]$/); // several kinds per trip
    expect(get[1]).toBe('example: !get wood 16');
    expect(chat.helpReplies(['dance'])).toEqual(['no command !dance; !help all lists every command']);
  });

  it('!help settings: the mode first, then the settings by group with values', () => {
    const { chat: c2 } = afkChat();
    const lines = c2.helpReplies(['settings']);
    console.log(lines.join('\n'));
    // the settings a newcomer may want to change (help.ts FIRST_SETTINGS), then the way to the rest
    expect(lines[0]).toMatch(/^settings you may want to change: mode normal \(!mode careful\|normal\|bold\); safety: fleeHealth 8, guardRadius 16/);
    expect(lines.join(' ')).not.toContain('lastWelcomed');
    expect(lines.join(' ')).toContain(`!set all lists all ${Object.keys(SETTING_DEFS).length}`);
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(256);
    const all = c2.helpReplies(['settings', 'all']);
    expect(all[0]).toMatch(/^settings: mode normal \(!mode careful\|normal\|bold\); safety: fleeHealth 8, guardRadius 16/);
    expect(all.join(' ')).toContain('lastWelcomed none');
    for (const l of all) expect(l.length).toBeLessThanOrEqual(256);
  });

  it('splitHelp takes the last top-level parenthesis', () => {
    expect(splitHelp('<a> [b] (does (this))')).toEqual({ syntax: '<a> [b]', phrase: 'does (this)' });
    expect(splitHelp('(only words)')).toEqual({ syntax: '', phrase: 'only words' });
    expect(splitHelp('x y z')).toEqual({ syntax: 'x y z', phrase: '' });
  });

  it('the natural-language reference carries the auto lines in the same `!name help` form', () => {
    const t = chat.helpText();
    expect(t).toContain('!wp [list] | set <name> [x y z] | del <name> | <name> (waypoints) (also on its own: ');
    expect(t).toContain('!cook (cook the raw food carried near home in a smoker or furnace of my own, set down and picked up after; coal out of the home chests) (also on its own: after every hunt');
  });
});

describe('!mode', () => {
  it('careful, status, a single !set makes it custom, normal resets, bold', () => {
    const s = new RuntimeSettings();
    expect(modeLine(s)).toBe('normal');
    expect(modeCommand(s, ['careful'])).toBe('mode careful: fleeHealth 12, guardRadius 8, avoidMobRadius 8, avoidSpawnerRadius 16, allowBreak off, allowPlace off (was normal), not saved (no settings file)');
    expect(s.get('fleeHealth')).toBe(12);
    expect(modeCommand(s, ['status'])).toBe('mode careful (!mode careful|normal|bold; !set all lists every setting)');
    s.set('fleeHealth', '9');
    expect(currentMode(s)).toEqual({ mode: 'custom', nearest: 'careful', differ: ['fleeHealth'] });
    expect(modeLine(s)).toBe('custom (careful but fleeHealth 9 instead of 12)');
    applyMode(s, 'normal');
    for (const k of MODE_KEYS) {
      expect(s.get(k)).toBe(SETTING_DEFS[k].default);
      expect(s.source(k)).toBe('default');
    }
    applyMode(s, 'bold');
    expect(modeValues('bold')).toEqual({ fleeHealth: 6, guardRadius: 24, avoidMobRadius: 3, avoidSpawnerRadius: 8, allowBreak: true, allowPlace: true });
    expect(MODE_KEYS.map((k) => s.get(k))).toEqual([6, 24, 3, 8, true, true]);
    expect(modeCommand(s, ['loud'])).toBe('usage: !mode careful | normal | bold | status');
  });

  it('is registered on the afk task and listed by !help settings', () => {
    const { chat, settings } = afkChat();
    expect(chat.has('mode')).toBe(true);
    const said: string[] = [];
    (chat as unknown as { commands: Map<string, { run(c: unknown): void }> }).commands.get('mode')!.run({ args: ['careful'], reply: (m: string) => said.push(m) });
    expect(said[0]).toMatch(/^mode careful: fleeHealth 12/);
    expect(settings.get('guardRadius')).toBe(8);
    expect(chat.helpReplies(['settings'])[0]).toMatch(/^settings you may want to change: mode careful/);
  });
});

describe('welcome whisper', () => {
  function fakes(state = 'spawned') {
    const queued: { name: string; params: Record<string, unknown> }[] = [];
    const listeners = new Map<string, ((p: Record<string, unknown>) => void)[]>();
    const conn = {
      state,
      username: 'Bot',
      queue: (name: string, params: Record<string, unknown>) => queued.push({ name, params }),
      on: (name: string, fn: (p: Record<string, unknown>) => void) => {
        listeners.set(name, [...(listeners.get(name) ?? []), fn]);
        return () => listeners.set(name, (listeners.get(name) ?? []).filter((f) => f !== fn));
      },
    };
    const lineFns: ((l: unknown) => void)[] = [];
    const chat = { owners: { names: ['Steve'], xuids: [], allowConsole: true }, prefix: '!', onLine: (fn: (l: unknown) => void) => (lineFns.push(fn), () => undefined) };
    const say = (source: string, body: string) => lineFns.forEach((f) => f({ type: 'chat', source, message: body, body, xuid: '', truth: false }));
    const list = (username: string) => (listeners.get('player_list') ?? []).forEach((f) => f({ records: { type: 'add', records: [{ type: 'add', username, uuid: 'u' }] } }));
    const tells = () => queued.filter((q) => q.name === 'command_request').map((q) => String(q.params.command));
    return { conn, chat, say, list, tells, queued };
  }

  it('3 lines for a new owner: what the bot does, 5 commands to try, !help; keyed on the package version', () => {
    const l = welcomeLines('0.1.0');
    expect(l).toHaveLength(3);
    expect(l[0]).toMatch(/^BedrockBot 0\.1\.0: I fetch and craft things, walk or fly where you send me/);
    expect(l[1]).toBe('try !come, !get wood 16, !home set, !guard on, !status');
    expect(l[2]).toBe('!help lists the rest, !help <command> explains one, !verbose sets how much I say');
    for (const x of l) expect(x.length).toBeLessThanOrEqual(200); // whisperOwners cuts at 200
    // with natural language set up, !do is one of the five
    expect(welcomeLines('0.1.0', '!', true)[1]).toBe('try !come, !get wood 16, !home set, !do <what to do>, !status');
    // a real version, not a tag
    const pkg = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version: string };
    expect(welcomeVersion()).toBe(pkg.version);
    expect(welcomeVersion()).toMatch(/^\d+\.\d+\.\d+$/);
    expect(welcomeVersion()).not.toBe('0.0.0');
  });

  it('once per version: the owner chats, not again after a reconnect (same settings)', () => {
    const settings = new RuntimeSettings();
    const f = fakes();
    const off = attachWelcome({ chat: f.chat as never, conn: f.conn as never, settings, version: '1.2.3+w9' });
    f.say('Alex', 'hello'); // not an owner
    expect(f.tells()).toEqual([]);
    f.say('Steve', 'hi bot');
    expect(f.tells()).toHaveLength(3);
    expect(f.tells()[0]).toMatch(/^\/tell "Steve" BedrockBot 1\.2\.3\+w9: I fetch/);
    expect(settings.get('lastWelcomed')).toBe('1.2.3+w9');
    f.say('Steve', 'again');
    f.list('Steve');
    expect(f.tells()).toHaveLength(3);
    off();
    const g = fakes();
    attachWelcome({ chat: g.chat as never, conn: g.conn as never, settings, version: '1.2.3+w9' });
    g.list('Steve');
    g.say('Steve', 'back');
    expect(g.tells()).toEqual([]);
    // a new version welcomes again
    const h = fakes();
    attachWelcome({ chat: h.chat as never, conn: h.conn as never, settings, version: '1.2.4+w9' });
    h.list('Steve');
    expect(h.tells()).toHaveLength(3);
  });

  it('a player_list add before the spawn waits for the spawn', () => {
    vi.useFakeTimers();
    try {
      const settings = new RuntimeSettings();
      const f = fakes('connecting');
      attachWelcome({ chat: f.chat as never, conn: f.conn as never, settings, version: 'v1', retryMs: 100 });
      f.list('steve');
      expect(f.tells()).toEqual([]);
      f.conn.state = 'spawned';
      vi.advanceTimersByTime(150);
      expect(f.tells()).toHaveLength(3);
      expect(f.tells()[0]).toMatch(/^\/tell "steve" BedrockBot v1: /);
      expect(settings.get('lastWelcomed')).toBe('v1');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('!do hidden when natural language is off', () => {
  it('no provider (nl.provider none): !do is not on the front door nor in the welcome; still in !help all', () => {
    const { chat } = afkChat();
    const info = chat.commandInfo().find((c) => c.name === 'do')!;
    expect(info.tier).toBe('more');
    const front = chat.helpReplies([]).join(' ');
    expect(front).not.toContain('!do ');
    expect(front).toContain('!get ');
    expect(chat.helpReplies(['all']).join(' ')).toMatch(/\bdo\b/);
    expect(welcomeLines('0.1.0', '!', chat.commandInfo().some((c) => c.name === 'do' && c.tier === 'front')).join(' ')).not.toContain('!do');
  });

  it('a provider set up (any, not by name): !do is on the front door and in the welcome', () => {
    const { chat } = afkChat(undefined, WITH_NL);
    expect(chat.commandInfo().find((c) => c.name === 'do')!.tier).toBe('front');
    expect(chat.helpReplies([]).join(' ')).toContain('!do ');
    expect(welcomeLines('0.1.0', '!', chat.commandInfo().some((c) => c.name === 'do' && c.tier === 'front'))[1]).toContain('!do <what to do>');
  });

  it('the welcome the afk task attaches names !do only with a provider', () => {
    for (const [values, has] of [[{}, false], [WITH_NL, true]] as const) {
      const { chat } = afkChat(undefined, values);
      const conn = (chat as unknown as { conn: { queue: (n: string, p: Record<string, unknown>) => void; state: string } }).conn;
      const tells: string[] = [];
      conn.queue = (n, p) => {
        if (n === 'command_request') tells.push(String(p.command));
      };
      Object.defineProperty(conn, 'state', { get: () => 'spawned', configurable: true });
      const names = chat.owners.names as string[]; // the shared default owners: put back below
      names.push('Steve');
      try {
        chat.handle({ type: 'chat', source: 'Steve', message: 'hello', body: 'hello', xuid: '', truth: false } as never);
      } finally {
        names.splice(names.indexOf('Steve'), 1);
      }
      expect(tells, String(has)).toHaveLength(3);
      expect(tells[1]!.includes('!do <what to do>'), String(has)).toBe(has);
    }
  });
});

describe('next-step hints (three rules)', () => {
  const facts = (o: Partial<HintFacts> = {}): HintFacts => ({ freeSlots: 20, rawFood: 0, furnaceNearHome: true, hasUnload: false, ...o });

  it('rule 1: a mine / gather / food job ending with fewer than 4 free slots', () => {
    for (const r of ['mine coal_ore: 8/8 done', 'mine iron_ore: stopped at 3/8, no pickaxe', 'gather done: 24/20 logs', 'food: 6/6 items from 2 cow']) {
      expect(hintFor(r, facts({ freeSlots: 3 })), r).toBe('(inventory nearly full)');
      expect(hintFor(r, facts({ freeSlots: 3, hasUnload: true })), r).toBe('(!unload at home)');
      expect(hintFor(r, facts({ freeSlots: 4 })), r).toBeUndefined();
    }
    for (const r of ['mining 8 coal_ore', 'food: 0 points carried (foodMin 10)', 'getting 16 oak_log: gathering wood', 'status: up 1s']) expect(hintFor(r, facts({ freeSlots: 0 })), r).toBeUndefined();
  });

  it('rule 2: a food run ending with raw food and no furnace near home', () => {
    expect(hintFor('food: 6/6 items from 2 cow', facts({ rawFood: 6, furnaceNearHome: false }))).toBe('(no furnace within 16 of home: raw)');
    expect(hintFor('food: 6/6 items from 2 cow', facts({ rawFood: 6, furnaceNearHome: true }))).toBeUndefined();
    expect(hintFor('food: 6/6 items from 2 cow; cook: no furnace or smoker within 16 blocks of home', facts({ rawFood: 6, furnaceNearHome: false }))).toBeUndefined();
    expect(hintFor('mine coal_ore: 8/8 done', facts({ rawFood: 6, furnaceNearHome: false }))).toBeUndefined();
  });

  it('rule 3: !get <unknown> stays its one categories message', () => {
    const r = unknownReply('bread');
    expect(hintFor(r, facts({ freeSlots: 0 }))).toBeUndefined();
    const { chat, sent } = bareChat();
    chat.hinter = (m) => hintFor(m, facts({ freeSlots: 0 }));
    chat.say(unknownReply('a_very_long_item_name_nobody_knows'));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.length).toBeLessThanOrEqual(256);
  });

  it('Chat.say appends the hint when it fits in one message', () => {
    const { chat, sent } = bareChat();
    chat.hinter = (m) => hintFor(m, facts({ freeSlots: 1, hasUnload: chat.has('unload') }));
    chat.say('mine coal_ore: 8/8 done');
    expect(sent).toEqual(['mine coal_ore: 8/8 done (inventory nearly full)']);
    chat.register({ name: 'unload', help: '(x)', run: () => undefined });
    chat.say('gather done: 24/20 logs');
    expect(sent[1]).toBe('gather done: 24/20 logs (!unload at home)');
    chat.say(`mine coal_ore: 8/8 done ${'x'.repeat(240)}`);
    expect(sent[2]).not.toContain('unload');
  });
});

describe('natural-language answers', () => {
  it('`what can you do` is one answer step: said verbatim, nothing runs', async () => {
    const answer = EXAMPLES.find((e) => e.request === 'what can you do')!.plan;
    const { chat, fe } = makeFrontEnd([['what can you do', answer]]);
    standardCommands(chat);
    const r = await fe.request('what can you do', { line: { type: 'whisper', source: 'Server', message: '', body: '', xuid: '', truth: false }, sender: 'console' });
    expect(r?.kind).toBe('question');
    expect(chat.said).toEqual([(answer.steps[0] as { text: string }).text]);
    expect(chat.handled).toEqual([]);
    expect(fe.waiting).toBeUndefined();
  });

  it('`Bot, can you cook?` (addressed chat) answers from the reference', async () => {
    const answer = EXAMPLES.find((e) => e.request === 'can you cook?')!.plan;
    const { chat, fe } = makeFrontEnd([['cook', answer]]);
    await fe.request('can you cook?', { line: { type: 'chat', source: 'Steve', message: '', body: '', xuid: '', truth: false }, sender: 'Steve' });
    expect(chat.said).toHaveLength(1);
    expect(chat.said[0]).toMatch(/^Yes: after a hunt I cook/);
    expect(chat.handled).toEqual([]);
  });

  it('the schema rejects an answer mixed with actions and answers over 200 characters', () => {
    expect(parsePlan(JSON.stringify({ steps: [{ command: 'answer', text: 'sure' }, { command: 'stop' }] })).ok).toBe(false);
    expect(parsePlan(JSON.stringify({ steps: [{ command: 'come' }, { command: 'answer', text: 'on my way' }] })).ok).toBe(false);
    expect(parsePlan(JSON.stringify({ steps: [{ command: 'answer', text: 'x'.repeat(201) }] })).ok).toBe(false);
    const ok = parsePlan(JSON.stringify({ steps: [{ command: 'answer', text: 'I can get wood.' }] }));
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(checkPlan(ok.plan, { text: 'what can you do', sender: 'console', waypoints: [], commands: [] })).toEqual({ kind: 'question', text: 'I can get wood.' });
  });

  it('the prompt tells the model to answer from the reference, never invent, prefer a plan for actions', () => {
    const p = buildSystemPrompt({ ...nlContext(), help: new Map([['cook', '!cook (cook) (also on its own: after every hunt)']]), sender: 'Steve' });
    expect(p).toContain('Never invent abilities');
    expect(p).toContain('When the person asks for an action, answer a plan, not an answer step.');
    expect(p).toContain('- !cook (cook) (also on its own: after every hunt)');
    expect(p).toContain('{"command":"answer","text":"..."}');
  });
});

describe('panel Help tab data', () => {
  it('buildPanelHelp: the registry (front door first), settings with values and descriptions, the modes', () => {
    const { chat, settings } = afkChat(undefined, WITH_NL);
    const h = buildPanelHelp({ commands: () => chat.commandInfo(), settings });
    expect(h.commands.slice(0, FRONT_DOOR.length).every((c) => c.tier === 'front')).toBe(true);
    const cook = h.commands.find((c) => c.name === 'cook')!;
    expect(cook).toMatchObject({ tier: 'more', group: 'work', example: '!cook' });
    expect(cook.auto).toMatch(/^after every hunt/);
    expect(h.settings.find((s) => s.key === 'fleeHealth')).toMatchObject({ group: 'safety', value: '8', default: '8' });
    expect(h.modes.map((m) => m.name)).toEqual(['careful', 'normal', 'bold']);
    expect(h.modes[0]!.values.fleeHealth).toBe('12');
    expect(h.mode).toBe('normal');
  });

  it('GET /api/help serves it', () => {
    const body: string[] = [];
    let status = 0;
    const res = { writeHead: (s: number) => (status = s), end: (b?: string) => body.push(b ?? ''), headersSent: false };
    const route = panelRoutes({ state: () => ({}) as never, run: () => ({ ok: true, replies: [] }), help: () => ({ commands: [], settings: [], modes: [], mode: 'normal' }) satisfies PanelHelp });
    expect(route('/api/help', { method: 'GET' } as never, res as never)).toBe(true);
    expect(status).toBe(200);
    expect(JSON.parse(body[0]!)).toEqual({ commands: [], settings: [], modes: [], mode: 'normal' });
  });
});

describe('!get takes from chests only through the stock step', () => {
  it('every catalog strategy makes things: gather, mine, hunt, farm; the command is one of those processes', () => {
    const names = ['wood', 'oak_log', 'coal', 'iron', 'iron_ingot', 'diamond', 'diamonds', 'gold', 'emerald', 'stone', 'cobblestone', 'dirt', 'sand', 'gravel', 'flint', 'clay', 'beef', 'pork', 'food', 'string', 'wheat', 'carrots', 'potatoes', 'bread', 'chest', 'shulker_box', 'iron_sword'];
    for (const n of names) {
      const f = lookup(n);
      expect(['gather', 'mine', 'hunt', 'farm', 'unknown'], n).toContain(f.strategy);
      if (f.strategy !== 'unknown') expect(Object.keys(GET_PROCESSES), n).toContain((f as { command: string }).command.split(' ')[0]);
    }
  });

  it('no code path of !get or the stash step takes items out of a container', () => {
    // the chest skill has open / deposit / close only; the stash deposits; the catalog and !get never open one
    const src = (p: string) => readFileSync(new URL(`../../../src/${p}`, import.meta.url), 'utf8');
    // chest.ts has a generic `take` for the home logistics (!unload, spare boxes); the stash and !get never import or call it
    expect(src('skills/container/stash.ts')).not.toMatch(/\b(withdraw|takeOut|take)\s*\(/);
    expect(src('skills/container/stash.ts')).not.toMatch(/import \{[^}]*\btake\b[^}]*\} from '\.\/chest\.ts'/);
    expect(src('skills/items/catalog.ts')).not.toMatch(/container|chest\.|\.open\(/i);
    expect(src('chat/commands-get.ts')).not.toMatch(/\.open\(|withdraw/);
    // Track BK1: the bow's kit (a bow, arrows) from anywhere; Track RF42 (decision 0040 addendum): one item near home.
    // Both go through the task's Supply (`GetStock`, chat/commands-home.ts), never a chest opened by `!get` itself
    expect([...new Set(Object.values(GET_STOCK_ITEMS))].sort()).toEqual(['arrow', 'bow']);
    expect(src('chat/commands-get.ts').match(/\.take\(/g)?.length).toBe(2); // (runStock's and runHome's src.take)
  });
});

describe('chat style on the afk registry (docs/chat-style.md)', () => {
  it('chatLines on: !help, !help all and !help settings are multi-line messages that fit, and cover everything registered', () => {
    const { chat, settings } = afkChat(undefined, WITH_NL);
    expect(chat.has('colors')).toBe(true);
    // off (the default): the packed one-line forms, as before
    expect(chat.helpReplies([]).some((l) => l.startsWith('front door: '))).toBe(true);
    settings.set('chatLines', 'on');
    settings.set('chatColor', 'on');

    const front = chat.helpReplies([]);
    expect(front.length).toBeLessThanOrEqual(4);
    for (const m of front) expect(wireSize(m)).toBeLessThanOrEqual(MAX_WIRE);
    const frontText = front.map(strip).join('\n');
    for (const n of FRONT_DOOR) expect(frontText, n).toContain(`!${n} `);
    expect(frontText).not.toContain('!colors'); // a `more` command stays off the front door

    const all = chat.helpReplies(['all']);
    expect(all.length).toBeLessThanOrEqual(5); // decision 0151: !verbose took the headed list to 5 messages
    for (const m of all) expect(wireSize(m)).toBeLessThanOrEqual(MAX_WIRE);
    const allText = all.map(strip).join('\n');
    for (const n of chat.commandNames()) expect(allText, n).toContain(`!${n}`);

    const sets = chat.helpReplies(['settings', 'all']);
    expect(sets.length).toBeLessThanOrEqual(15); // Track EV1: the ender vault's autoVault, vaultKit and vaultMendingElytra in the home group to 15; decision 0158: the four Discord role settings in the system group to 14; decision 0151: the messages group (replyTo and seven verbose* levels) to 13; mendPost and autoMend in the work group to 12; smeltShell in the mobs group to 11; four glide / ledge settings took the list to 7 messages; the test group (testMode, testKit) to 8; the three milk settings in the food group to 10
    for (const m of sets) expect(wireSize(m)).toBeLessThanOrEqual(MAX_WIRE);
    const setsText = sets.map(strip).join('\n');
    for (const k of Object.keys(SETTING_DEFS)) expect(setsText, k).toContain(`${k} `);
  });
});

describe('the help split: what an owner asks for, what the bot does by itself, the tools', () => {
  const { chat } = afkChat(undefined, WITH_NL);
  const infos = chat.commandInfo();

  it('every registered command is in !help all (plain and multi-line); the behaviours and tools under their own headings', () => {
    const plain = chat.helpReplies(['all']);
    expect(plain.length).toBeLessThanOrEqual(4);
    for (const l of plain) expect(l.length).toBeLessThanOrEqual(256);
    const words = new Set(plain.join(' ').split(/[\s:;,()]+/));
    for (const n of chat.commandNames()) expect(words.has(n), n).toBe(true);
    const text = plain.join(' ');
    const self = text.indexOf(`${KIND_HEADING.self}: `);
    const tool = text.indexOf(`${KIND_HEADING.tool}: `);
    expect(self).toBeGreaterThan(0);
    expect(tool).toBeGreaterThan(self);
    const selfList = text.slice(self, tool).split(/[\s:;]+/);
    for (const n of BY_ITSELF) expect(selfList, n).toContain(n);
    for (const n of TOOLS) expect(text.slice(tool).split(/[\s:;]+/), n).toContain(n);
    expect(text.slice(0, self).split(/[\s:;]+/)).not.toContain('shelter'); // not among what an owner asks for
    // multi-line: the same headings
    const { chat: c2, settings } = afkChat(undefined, WITH_NL);
    settings.set('chatLines', 'on');
    const rich = c2.helpReplies(['all']).map(strip).join('\n');
    expect(rich).toContain(`${KIND_HEADING.self}\n`);
    for (const n of c2.commandNames()) expect(rich, n).toContain(`!${n}`);
  });

  it('the lists name registered commands only, none on the front door; !help <command> says where it sits', () => {
    const names = new Set(chat.commandNames());
    for (const n of [...BY_ITSELF, ...TOOLS]) {
      expect(names.has(n), n).toBe(true);
      expect(FRONT_DOOR, n).not.toContain(n);
    }
    expect(infos.find((c) => c.name === 'shelter')?.kind).toBe('self');
    expect(infos.find((c) => c.name === 'test')?.kind).toBe('tool');
    expect(infos.find((c) => c.name === 'get')?.kind).toBe('ask');
    expect(chat.helpReplies(['shelter'])[0]).toMatch(/\[home, by itself\]$/);
    expect(chat.helpReplies(['quit'])[0]).toMatch(/\[control, a tool\]$/);
    const front = chat.helpReplies([]).join(' ');
    for (const n of [...BY_ITSELF, ...TOOLS]) expect(front, n).not.toContain(`!${n} `);
  });
});

describe('settings a newcomer sees', () => {
  it('about 15, each a real setting; !help settings shows them and the way to the rest, all shows the groups', () => {
    expect(FIRST_SETTINGS.length).toBeGreaterThanOrEqual(12);
    expect(FIRST_SETTINGS.length).toBeLessThanOrEqual(18);
    expect(new Set(FIRST_SETTINGS).size).toBe(FIRST_SETTINGS.length);
    for (const k of FIRST_SETTINGS) expect(Object.keys(SETTING_DEFS), k).toContain(k);
    const { chat } = afkChat();
    const first = chat.helpReplies(['settings']).join(' ');
    const shown = Object.keys(SETTING_DEFS).filter((k) => first.includes(` ${k} `));
    expect(shown.sort()).toEqual([...FIRST_SETTINGS].sort());
    expect(first).toContain(`!set all lists all ${Object.keys(SETTING_DEFS).length}`);
    // `all`: every group as before (the plain lines are cut at the reply limit; !set all and the multi-line form list every key, settings.test.ts, style.test.ts)
    const all = chat.helpReplies(['settings', 'all']).join(' ');
    for (const k of ['closeDoors', 'lastWelcomed', 'testMode', 'fleeHealth', 'replyTo']) expect(all, k).toContain(`${k} `);
  });
});

describe('!status for a newcomer', () => {
  it('idle: one line of what it does, one of where it is', () => {
    expect(statusNowLines({ where: { pos: { x: 10.7, y: 64, z: -3.2 } } })).toEqual(['doing: nothing', 'at 10 64 -4; !status all: details']);
  });

  it('a job for a player, the next queued command, low health and food, a waypoint near', () => {
    const l = statusNowLines({ doing: { line: 'walking to 10 -60 3, 24 blocks left', by: 'Steve' }, next: { what: '!mine coal_ore 8', more: 2 }, health: 6, food: 18, where: { waypoint: 'home', dist: 12.4 } });
    expect(l).toEqual(['doing: walking to 10 -60 3, 24 blocks left for Steve; next: !mine coal_ore 8 (+2 more)', 'near home (12 blocks); health 6 of 20 (critical); !status all: details']);
    expect(statusNowLines({ doing: { line: 'fighting zombie', byItself: true }, held: true, where: { waypoint: 'home', dist: 2 }, food: 4 })).toEqual([
      'doing: fighting zombie (by itself) (held by !pause: !resume)',
      'at home; food 4 of 20 (hungry); !status all: details',
    ]);
    for (const x of l) expect(x.length).toBeLessThanOrEqual(200);
  });

  it('statusNow: the active process and who started it, the queue first then a paused job, the nearest waypoint of this dimension', () => {
    const proc = (name: string, kind: 'user' | 'auto', line: string) => ({ name, kind, status: () => ({ line }) }) as never;
    const active = proc('goto', 'user', 'walking to 1 2 3');
    const s = statusNow({
      processes: { active, paused: false, stack: () => [{ name: 'goto', kind: 'user', priority: 50, state: 'active', held: false, line: 'walking to 1 2 3', etaS: undefined }, { name: 'kill', kind: 'user', priority: 50, state: 'paused', held: false, line: 'killing zombie', etaS: undefined }] } as never,
      by: () => 'queue',
      queue: () => ({ running: { by: 'Alex' }, waiting: [] }),
      health: () => 20,
      food: () => 20,
      position: () => ({ x: 100, y: 64, z: 100 }),
      dimension: () => 0,
      waypoints: () => [{ name: 'death', x: 100, y: 64, z: 101, at: '', auto: true }, { name: 'home', x: 110, y: 64, z: 100, at: '' }, { name: 'nether_base', x: 100, y: 64, z: 100, at: '' }] as never,
    });
    expect(s.doing).toEqual({ line: 'walking to 1 2 3', by: 'Alex' });
    expect(s.next).toEqual({ what: 'killing zombie', more: 0 });
    expect(s.where?.waypoint).toBe('home');
    const far = statusNow({ processes: undefined, position: () => ({ x: 0, y: 70, z: 0 }), waypoints: () => [{ name: 'home', x: 500, y: 64, z: 0, at: '' }] as never });
    expect(far).toMatchObject({ where: { pos: { x: 0, y: 70, z: 0 } } });
    expect(far.doing).toBeUndefined();
  });

  it('!status on the afk registry is the two quiet lines; !status all the details', () => {
    const { chat } = afkChat();
    const def = (chat as unknown as { commands: Map<string, { run(c: unknown): void }> }).commands.get('status')!;
    const said: [string, unknown][] = [];
    def.run({ args: [], reply: (m: string, tag?: unknown) => said.push([m, tag]) });
    expect(said.map(([m]) => m)).toEqual(['doing: nothing', '!status all: details']);
    expect(said.every(([, t]) => t === 'quiet')).toBe(true);
    const all: string[] = [];
    def.run({ args: ['all'], reply: (m: string) => all.push(m) });
    expect(all[0]).toMatch(/^status: up /);
  });
});

describe('!face and the direction hint', () => {
  it('relativeTo: from the asker\'s yaw (0 south, 90 west, 180 north, -90 east; a larger yaw turns right)', () => {
    // facing north: east is on the right, west on the left
    expect(relativeTo(180, 1, 0)).toBe('to your right');
    expect(relativeTo(180, -1, 0)).toBe('to your left');
    expect(relativeTo(-180, 0, -1)).toBe('ahead of you');
    expect(relativeTo(180, 0, 1)).toBe('behind you');
    // facing south: east is on the left; facing west: north is on the right; facing east: north is on the left
    expect(relativeTo(0, 1, 0)).toBe('to your left');
    expect(relativeTo(90, 0, -1)).toBe('to your right');
    expect(relativeTo(-90, 0, -1)).toBe('to your left');
    expect(relativeTo(30, 0, 1)).toBe('ahead of you');
    expect(compass8(1, -1)).toBe('north-east');
    expect(compass8(0, 5)).toBe('south');
  });

  it('directionHint: the asker first, else a waypoint that lies that way (never a death point, not one under 8 blocks)', () => {
    const from = { x: 0.5, y: 64, z: 0.5 };
    const wps = [{ name: 'death', x: 0, z: -50 }, { name: 'spawn', x: 5, z: -120 }, { name: 'shed', x: 0, z: -3 }, { name: 'farm', x: 100, z: 0 }];
    expect(directionHint(0, -1, { asker: { pos: from, yaw: -90 }, from, waypoints: wps })).toBe('to your left');
    expect(directionHint(0, -1, { from, waypoints: wps })).toBe('towards spawn');
    expect(directionHint(1, 0, { from, waypoints: wps })).toBe('towards farm');
    expect(directionHint(0, 1, { from, waypoints: wps })).toBeUndefined();
  });

  it('parseFaceArgs: compass words, up, down, a waypoint, a player; nothing faces the asker', () => {
    const store = new WaypointStore({ log: silentLogger });
    store.set('base', { x: 10, y: 64, z: 10 });
    const p = { kind: 'player', name: 'Steve' };
    expect(parseFaceArgs(['North'], { store, sender: p })).toEqual({ kind: 'compass', name: 'north' });
    expect(parseFaceArgs(['w'], { store, sender: p })).toEqual({ kind: 'compass', name: 'west' });
    expect(parseFaceArgs(['up'], { store, sender: p })).toEqual({ kind: 'up' });
    expect(parseFaceArgs(['base'], { store, sender: p })).toMatchObject({ kind: 'waypoint', w: { name: 'base' } });
    expect(parseFaceArgs(['Alex'], { store, sender: p })).toEqual({ kind: 'player', name: 'Alex' });
    expect(parseFaceArgs([], { store, sender: p })).toEqual({ kind: 'player', name: 'Steve' });
    expect(parseFaceArgs([], { store, sender: { kind: 'console' } })).toHaveProperty('error');
    expect(parseFaceArgs(['a', 'b'], { store, sender: p })).toHaveProperty('error');
  });

  it('!face north turns the head north and says where north is for the asker; busy: refused', async () => {
    const defs = new Map<string, { run(c: unknown): void }>();
    const chat = { prefix: '!', register: (d: { name: string; run(c: unknown): void }) => defs.set(d.name, d) } as never;
    const looked: { x: number; y: number; z: number }[] = [];
    let busy = false;
    const steve = { runtimeId: 2n, type: 'minecraft:player', username: 'Steve', pos: { x: 3.5, y: 65.62, z: 0.5 }, yaw: -90, headYaw: -90 };
    const mob = {
      position: () => ({ x: 0.5, y: 64, z: 0.5 }),
      world: { entities: new Map([[2n, steve]]), self: { dimension: 0 } },
      skills: { status: () => ({ busy }), lookAt: (p: { x: number; y: number; z: number }) => (looked.push(p), Promise.resolve()) },
      loop: { command: { yaw: 0 } },
    } as never;
    const store = new WaypointStore({ log: silentLogger });
    registerFaceCommand(chat, mob, store);
    const run = async (args: string[], sender: unknown = { kind: 'player', name: 'Steve' }) => {
      const said: string[] = [];
      defs.get('face')!.run({ args, sender, reply: (m: string) => said.push(m) });
      for (let i = 0; i < 3; i++) await Promise.resolve();
      return said;
    };
    expect(await run(['north'])).toEqual(['facing north (to your left)']); // Steve faces east
    expect(looked[0]!.z).toBeLessThan(0);
    expect(looked[0]!.x).toBeCloseTo(0.5);
    expect(await run(['north'], { kind: 'console' })).toEqual(['facing north']);
    expect(await run([])).toEqual(['facing Steve (east, 3 blocks)']);
    busy = true;
    expect((await run(['south']))[0]).toMatch(/^face: busy/);
  });
});
