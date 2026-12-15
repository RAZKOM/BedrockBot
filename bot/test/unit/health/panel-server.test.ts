// the control panel over HTTP (docs/panel.md): sign-in on every path but /healthz (decision 0155: a device signed in
// from the game, by Discord or by another device; the token as recovery), the state JSON shape, commands through
// Chat.handle with the device's role, the rate limit, the page markers, and !panel.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { Chat, parseOwners, type SaidLine } from '../../../src/chat/chat.ts';
import type { Role } from '../../../src/chat/roles.ts';
import type { ChatLine } from '../../../src/chat/text.ts';
import * as scopeMod from '../../../src/chat/scope.ts'; // Track MP2's answerLater, read off the module
import { registerBuiltinCommands, registerSettingsCommands } from '../../../src/chat/commands.ts';
import { settingsLevels } from '../../../src/chat/levels.ts';
import { RuntimeSettings } from '../../../src/config/settings.ts';
import { HealthServer } from '../../../src/connection/health.ts';
import { Metrics } from '../../../src/connection/metrics.ts';
import { ChatTap, FIRST_REPLY_MS, setupPanel, type Panel, type PanelDeps } from '../../../src/health/panel/index.ts';
import { buildPanelState, phaseOf, dimensionName, QUICK_COMMANDS, type PanelChatLine, type PanelState } from '../../../src/health/panel/state.ts';
import { CHAT_TOPIC, OWNER_TOPIC, STATE_TOPIC } from '../../../src/health/panel/shared.ts';
import { parseCommandBody } from '../../../src/health/panel/routes.ts';
import { createLogger, silentLogger, type Logger } from '../../../src/log.ts';
import type { CommandDeps } from '../../../src/tasks/process/deps.ts';
import { setup } from '../connection-fakes.ts';
import { applyDelta, type DeltaOp, type Json } from '../../../src/health/panel/client/delta.ts'; // decision 0061
import { onFetchablePort, openSse, type SseStream } from './panel-sse.ts';
import { decodePng } from '../../../src/health/panel/icons/png.ts'; // decision 0062: the textures
import { EventBus } from '../../../src/events/bus.ts'; // decision 0059: the events topic
import { BOT_TOKEN_ENV, tokenSource } from '../../../src/health/notify/discord-access.ts';
import { DiscordBot } from '../../../src/health/notify/discord-bot.ts';

const TOKEN = 'Abcdefghijklmnopqrstuvwx';
/** A Discord bot token's shape, obviously fake (nothing connects in these tests). */
const FAKE_TOKEN = 'NOT-A-REAL-TOKEN-unit-test-dc1.fake00.NOT-A-REAL-TOKEN-just-for-the-tests';
let panel: Panel | undefined;
let health: HealthServer | undefined;
afterEach(async () => {
  await panel?.stop();
  await health?.stop();
  panel = undefined;
  health = undefined;
});

function makePanel(opts: { healthPort?: number; port?: number; token?: string; owners?: string[]; icons?: PanelDeps['icons']; events?: PanelDeps['events']; discordLogin?: PanelDeps['discordLogin']; chatLog?: Logger; noteSinks?: PanelDeps['noteSinks'] }) {
  const { conn } = setup();
  const metrics = new Metrics();
  metrics.attach(conn);
  const chat = new Chat(conn, { owners: parseOwners(opts.owners ?? ['Steve']), log: opts.chatLog ?? silentLogger });
  const runtime = new RuntimeSettings();
  const task = {
    name: 'afk',
    start() {},
    stop() {},
    status: () => ({}),
    position: () => ({ x: 1, y: -60, z: 2 }),
    statusLine: () => ({ task: 'afk', nudges: 0 }),
    processLines: () => ['processes: idle'],
    processes: { stack: () => [{ name: 'guard', kind: 'guard', priority: 60, state: 'active', held: false, line: 'guarding r=16', etaS: undefined }] },
  };
  registerBuiltinCommands(chat, { conn, metrics, position: task.position, extraStatus: task.statusLine, extraLines: task.processLines, quit: () => undefined });
  registerSettingsCommands({ chat, settings: runtime } as unknown as CommandDeps);
  const built = {
    ctx: { clock: () => ({ timeOfDay: 13500 }) },
    respawn: { health: 17 },
    mobility: { world: { self: { food: 18, health: 17, dimension: 0 } }, skills: { status: () => ({}) } },
  };
  const deps: PanelDeps = {
    settings: { healthPort: opts.healthPort, panel: { host: '127.0.0.1', port: opts.port, token: opts.token }, server: '127.0.0.1:19180 (raknet)', task: 'afk' },
    conn,
    metrics,
    chat,
    built: built as unknown as PanelDeps['built'],
    runningTask: task,
    runtime,
    log: createLogger('info', 'panel-test'),
    ...(opts.icons !== undefined ? { icons: opts.icons } : {}),
    events: opts.events ?? new EventBus(), // never the process's bus in a unit test
    ...(opts.discordLogin ? { discordLogin: opts.discordLogin } : {}),
    ...(opts.noteSinks ? { noteSinks: opts.noteSinks } : {}),
  };
  panel = setupPanel(deps);
  return { panel, chat, runtime };
}

/** A separate-mode panel's start: its port (from its URL). */
async function startOwn(m: ReturnType<typeof makePanel>): Promise<number> {
  expect(m.panel.plan.mode).toBe('separate');
  expect(await m.panel.start(undefined)).toBe(true);
  return Number(new URL(m.panel.urls()[0]!).port);
}

async function startSeparate(token?: string, owners?: string[], events?: PanelDeps['events'], chatLog?: Logger, noteSinks?: PanelDeps['noteSinks']) {
  const { server: made, port } = await onFetchablePort(() => makePanel({ port: 0, token, owners, events, ...(chatLog ? { chatLog } : {}), ...(noteSinks ? { noteSinks } : {}) }), startOwn, (m) => m.panel.stop());
  return { ...made, base: `http://127.0.0.1:${port}` };
}

const json = async (r: Response) => (await r.json()) as Record<string, unknown>;
const post = (base: string, text: string, headers: Record<string, string> = {}) =>
  fetch(`${base}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ text }) });

describe('panel state JSON', () => {
  it('has the documented shape', () => {
    const { panel } = makePanel({ healthPort: 9999 });
    const s: PanelState = panel.state();
    expect(Object.keys(s).sort()).toEqual(['bot', 'chat', 'commands', 'logs', 'quick', 'self', 'settings', 'stack', 'status', 'ts', 'v', 'inventory', 'icons', 'job', 'combat', 'memory', 'planner', 'conn', 'paused', 'link', 'away', 'brake', 'danger'].sort()); // inventory .. conn; paused; icons: decision 0046; link: the offline banner; away; brake: decision 0156's alert slot; danger: tasks/danger.ts
    expect(s.v).toBe(1);
    expect(s.bot).toEqual({ name: 'UnitBot', server: '127.0.0.1:19180 (raknet)', task: 'afk', state: 'idle', healthy: false, gameVersion: '1.26.51' });
    expect(s.status[0]).toMatch(/^status: up .*pos 1\.00 -60\.00 2\.00, version 1\.26\.51, tick 0, task afk, nudges 0$/);
    expect(s.status[1]).toBe('processes: idle');
    expect(s.stack).toEqual([{ name: 'guard', kind: 'guard', priority: 60, state: 'active', line: 'guarding r=16', etaS: null }]);
    expect(s.self).toEqual({ health: 17, food: 18, healthWord: 'healthy', foodWord: 'fed', pos: { x: 1, y: -60, z: 2 }, dimension: 'overworld', timeOfDay: 13500, phase: 'night', saturation: null, flight: null, milk: null, rockets: null, elytra: null, weather: null, day: null, deaths: null, lastDeath: null }); // flight; milk; elytra
    expect(s.job).toBeNull(); // the fake stack has only the guard (an auto process)
    expect(s.conn).toMatchObject({ server: '127.0.0.1:19180 (raknet)', state: 'idle', reconnects: 0, kicks: 0 });
    const guard = s.settings.find((r) => r.key === 'guardRadius');
    expect(guard).toEqual({ key: 'guardRadius', kind: 'number', value: '16', default: '16', min: 2, max: 64, unit: 'blocks', source: 'default', description: expect.any(String) as string });
    expect(s.settings.find((r) => r.key === 'sprint')).toMatchObject({ kind: 'boolean', value: 'on' });
    expect(s.commands).toEqual(expect.arrayContaining(['status', 'pos', 'set', 'panel']));
    expect(s.quick).toEqual(QUICK_COMMANDS);
    expect(s.quick).toHaveLength(6); // decision 0156: six fixed chips; !come runs as whoever is signed in
  });

  it('survives throwing sources', () => {
    const boom = () => {
      throw new Error('x');
    };
    const s = buildPanelState({ name: boom, server: 's', task: 't', connState: boom, healthy: boom, gameVersion: boom, statusLines: boom, vitals: boom, position: boom, dimension: boom, timeOfDay: boom, logs: boom, chat: boom, commands: boom });
    expect(s.bot.state).toBe('unknown');
    expect(s.self).toEqual({ health: null, food: null, healthWord: null, foodWord: null, pos: null, dimension: null, timeOfDay: null, phase: null, saturation: null, flight: null, milk: null, rockets: null, elytra: null, weather: null, day: null, deaths: null, lastDeath: null }); // flight; milk; elytra
    expect(s.settings).toEqual([]);
  });

  it('phases, dimensions and command bodies', () => {
    expect([0, 11999, 12000, 13000, 22999, 23000].map(phaseOf)).toEqual(['day', 'day', 'dusk', 'night', 'night', 'dawn']);
    expect([0, 1, 2, 7, undefined].map(dimensionName)).toEqual(['overworld', 'nether', 'the_end', '7', null]);
    expect(parseCommandBody('{"text":" wp set panel "}')).toEqual({ text: '!wp set panel' });
    expect(parseCommandBody('{"text":"!a\\nb"}')).toEqual({ text: '!a b' });
    expect(parseCommandBody('nope')).toHaveProperty('error');
    expect(parseCommandBody('{"text":""}')).toHaveProperty('error');
    expect(parseCommandBody(JSON.stringify({ text: `!${'x'.repeat(300)}` }))).toHaveProperty('error');
    // Track BD2: a `!design` line takes up to 1000 characters of words (a castle's did not fit 256); past its own limit refused
    const words = 'a large gothic castle about 70 across on this hilltop, terraced into the slope, '.repeat(12).trim();
    expect(parseCommandBody(JSON.stringify({ text: `!design at 19950 129 -365 ${words}` }))).toEqual({ text: `!design at 19950 129 -365 ${words}` });
    expect(parseCommandBody(JSON.stringify({ text: `design ${'x'.repeat(1200)}` }))).toEqual({ error: 'command longer than 1160 characters' });
    expect(parseCommandBody(JSON.stringify({ text: `!wp set ${'x'.repeat(300)}` }))).toEqual({ error: 'command longer than 256 characters' });
  });
});

describe('panel over HTTP', () => {
  it('token: 401 without, 200 with bearer; /healthz stays open', async () => {
    const { base } = await startSeparate(TOKEN);
    expect((await fetch(`${base}/api/state`)).status).toBe(401);
    expect((await fetch(`${base}/metrics`)).status).toBe(401);
    expect((await fetch(`${base}/map.json`)).status).toBe(401);
    expect((await fetch(`${base}/api/state`, { headers: { authorization: 'Bearer wrong-token-wrong-token' } })).status).toBe(401);
    expect((await fetch(`${base}/healthz`)).status).toBe(503); // not spawned, but answered without a token
    const r = await fetch(`${base}/api/state`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(r.status).toBe(200);
    const s = (await r.json()) as PanelState;
    expect(s.stack[0]?.line).toBe('guarding r=16');
    const login = await fetch(`${base}/`);
    expect(login.status).toBe(401);
    const page = await login.text();
    expect(page).toContain('!panel login'); // the sign-in page (decision 0155)
    expect(page).not.toMatch(/token/i); // the old token is not shown where a newcomer looks
  });

  it('?token= once sets a cookie and redirects; the cookie opens the page', async () => {
    const { base } = await startSeparate(TOKEN);
    const r = await fetch(`${base}/?token=${TOKEN}`, { redirect: 'manual' });
    expect(r.status).toBe(303);
    expect(r.headers.get('location')).toBe('/');
    const cookie = r.headers.get('set-cookie')!;
    expect(cookie).toMatch(/^bbdev=[\w-]+; HttpOnly; SameSite=Strict; Path=\//); // a device of the owner's, never the token in a cookie
    expect(cookie).not.toContain(TOKEN);
    const page = await fetch(`${base}/`, { headers: { cookie: cookie.split(';')[0]! } });
    expect(page.status).toBe(200);
    const html = await page.text();
    for (const marker of ['<title>BedrockBot panel</title>', 'data-panel="v1"', 'id="now"', 'id="cmdform"', 'id="p-settings"', 'data-key="guardRadius"', 'data-cmd="!home go"', 'id="menu"', '<script type="module" src="/ui/']) {
      expect(html).toContain(marker);
    }
    expect(html).not.toContain(TOKEN);
    expect(html).not.toMatch(/https?:\/\/(?!127\.0\.0\.1)[a-z]/i); // no external assets
    // decision 0061: the page's modules, behind the same cookie, as JavaScript
    const cookieH = { cookie: cookie.split(';')[0]! };
    const urls = [...html.matchAll(/<link rel="modulepreload" href="([^"]+)">/g)].map((m) => m[1]!);
    expect(urls.length).toBeGreaterThan(10);
    let code = '';
    for (const u of urls) {
      expect((await fetch(`${base}${u}`)).status).toBe(401);
      const m = await fetch(`${base}${u}`, { headers: cookieH });
      expect(m.status).toBe(200);
      expect(m.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
      code += await m.text();
    }
    for (const marker of ["'/api/map/tiles'", '/api/marks?', '/tex/', "'/api/state?lite=1'", "'/api/cmd'", "'/api/stream'"]) expect(code).toContain(marker);
    expect(code).not.toMatch(/:\s*(string|number|boolean)\b[,)=]/); // the types are stripped
  });

  it('decision 0061: the modules are cached as immutable under a content hash; another hash is a 404', async () => {
    const { base } = await startSeparate(TOKEN);
    const auth = { authorization: `Bearer ${TOKEN}` };
    const html = await (await fetch(`${base}/`, { headers: auth })).text();
    const entry = /<script type="module" src="([^"]+)">/.exec(html)![1]!;
    expect(entry).toMatch(/^\/ui\/[A-Za-z0-9_-]{12}\/client\/boot\.ts$/);
    const r = await fetch(`${base}${entry}`, { headers: { ...auth, 'accept-encoding': 'identity' } });
    expect(r.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    const etag = r.headers.get('etag')!;
    const body = await r.text();
    expect(body).toContain("from './main.ts'");
    expect((await fetch(`${base}${entry}`, { headers: { ...auth, 'if-none-match': etag } })).status).toBe(304);
    expect((await fetch(`${base}${entry}`, { method: 'HEAD', headers: auth })).status).toBe(200);
    expect((await fetch(`${base}${entry.replace(/\/ui\/[^/]+\//, '/ui/AAAAAAAAAAAA/')}`, { headers: auth })).status).toBe(404);
    expect((await fetch(`${base}${entry.replace('boot.ts', 'nope.ts')}`, { headers: auth })).status).toBe(404);
    expect((await fetch(`${base}${entry.replace('client/boot.ts', '../index.ts')}`, { headers: auth })).status).toBe(404); // only the browser modules
  });

  it('item pictures: /icons/<name>.png behind the sign-in, 404 for an item without art or a name that is none, state.icons says so', async () => {
    const { base } = await startSeparate(TOKEN);
    const auth = { authorization: `Bearer ${TOKEN}` };
    expect((await fetch(`${base}/icons/iron_sword.png`)).status).toBe(401);
    const r = await fetch(`${base}/icons/iron_sword.png`, { headers: auth });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/png');
    expect(r.headers.get('cache-control')).toMatch(/^private, max-age=/);
    const png = Buffer.from(await r.arrayBuffer());
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect(Number(r.headers.get('content-length'))).toBe(png.length);
    expect((await fetch(`${base}/icons/oak_planks.png`, { headers: auth })).status).toBe(200);
    expect((await fetch(`${base}/icons/oak_planks.png`, { method: 'HEAD', headers: auth })).status).toBe(200);
    const none = await fetch(`${base}/icons/chest.png`, { headers: auth }); // an entity model in the game
    expect(none.status).toBe(404);
    expect(await json(none)).toEqual({ error: 'no icon for this item' });
    for (const bad of ['Iron_Sword', '..%2f..%2fpackage', 'iron-sword', 'x'.repeat(65)]) expect((await fetch(`${base}/icons/${bad}.png`, { headers: auth })).status).toBe(404);
    expect((await fetch(`${base}/icons/iron_sword.png`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{}' })).status).toBe(405); // pictures are read-only
    const s =(await (await fetch(`${base}/api/state`, { headers: auth })).json()) as PanelState;
    expect(s.icons).toBe(true);
  });

  it('decision 0062: block textures /tex/<block>.png (16 x 16 top face) behind the sign-in, the same name rules, 404 without art', async () => {
    const { base } = await startSeparate(TOKEN);
    const auth = { authorization: `Bearer ${TOKEN}` };
    expect((await fetch(`${base}/tex/stone.png`)).status).toBe(401);
    for (const name of ['stone', 'grass_block', 'water']) {
      const r = await fetch(`${base}/tex/${name}.png`, { headers: auth });
      expect([name, r.status]).toEqual([name, 200]);
      expect(r.headers.get('content-type')).toBe('image/png');
      expect(r.headers.get('cache-control')).toMatch(/^private, max-age=86400/);
      const png = decodePng(Buffer.from(await r.arrayBuffer()));
      expect([png.w, png.h]).toEqual([16, 16]);
    }
    const none = await fetch(`${base}/tex/no_such_block.png`, { headers: auth });
    expect(none.status).toBe(404);
    expect(none.headers.get('cache-control')).toMatch(/max-age=300/);
    expect(await json(none)).toEqual({ error: 'no texture for this block' });
    for (const bad of ['Stone', '..%2f..%2fpackage', 'oak-log', 'x'.repeat(65)]) expect((await fetch(`${base}/tex/${bad}.png`, { headers: auth })).status).toBe(404);
    expect((await fetch(`${base}/tex/stone.png`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{}' })).status).toBe(405);
  });

  it('without the pictures (package missing): no route, state.icons false', async () => {
    const { server: made, port } = await onFetchablePort(() => makePanel({ port: 0, icons: null, token: TOKEN }), startOwn, (m) => m.panel.stop());
    const base = `http://127.0.0.1:${port}`;
    expect((await fetch(`${base}/icons/iron_sword.png`, { headers: { authorization: `Bearer ${TOKEN}` } })).status).toBe(404);
    expect(made.panel.state().icons).toBe(false);
  });

  it('POST /api/cmd runs the command as the first owner and returns the replies', async () => {
    const { base, runtime } = await startSeparate(TOKEN);
    const auth = { authorization: `Bearer ${TOKEN}` };
    const r = await post(base, '!pos', auth);
    expect(r.status).toBe(200);
    expect(await json(r)).toEqual({ command: '!pos', ok: true, replies: ['pos 1.00 -60.00 2.00'] });
    const set = await json(await post(base, 'set guardRadius 8', auth));
    expect(set.replies).toEqual(['guardRadius = 8 (was 16), not saved (no settings file)']);
    expect(runtime.get('guardRadius')).toBe(8);
    const s = (await (await fetch(`${base}/api/state`, { headers: auth })).json()) as PanelState;
    expect(s.settings.find((x) => x.key === 'guardRadius')).toMatchObject({ value: '8', source: 'chat' });
    expect(s.chat.map((c) => c.text)).toEqual(['pos 1.00 -60.00 2.00', 'guardRadius = 8 (was 16), not saved (no settings file)']);
    expect(s.chat[0]!.sent).toBe(false); // not spawned: shown in the panel only
    expect(s.logs.some((l) => l.includes('panel: !pos (as Steve, the token, an owner)'))).toBe(true);
    expect((await post(base, '!nosuch', auth).then(json)).replies).toEqual(['unknown command !nosuch; try !help']);
    expect((await fetch(`${base}/api/cmd`, { method: 'POST', headers: { ...auth, 'content-type': 'text/plain' }, body: '{"text":"!pos"}' })).status).toBe(403);
    expect((await fetch(`${base}/api/cmd`, { headers: auth })).status).toBe(405);
  });

  // Track RF5: on the live world `!build file` from the panel returned `replies: []`: it plans first and said its start
  // line 170 ms after the call; `!build files` (said during the call) got its replies
  it('Track RF5: POST /api/cmd waits for the first answer of a command that answers after an await; a later line is not in it', async () => {
    const { base, chat } = await startSeparate(TOKEN);
    chat.register({ name: 'slow', help: 'answers after an await', group: 'control', run: ({ reply }) => {
      void (async () => {
        await new Promise((r) => setTimeout(r, 150));
        reply('slow: planned, building');
        reply('slow: 2 to place');
        await new Promise((r) => setTimeout(r, 200));
        reply('slow: done');
      })();
    } });
    const auth = { authorization: `Bearer ${TOKEN}` };
    const t0 = Date.now();
    const r = await json(await post(base, '!slow', auth));
    expect(r).toEqual({ command: '!slow', ok: true, replies: ['slow: planned, building', 'slow: 2 to place'] });
    expect(Date.now() - t0).toBeLessThan(FIRST_REPLY_MS);
    // a command that answers during its call is not held
    expect((await json(await post(base, '!pos', auth))).replies).toEqual(['pos 1.00 -60.00 2.00']);
  });

  // Track MP2: a script's burst of 200 `!test cmd` had 102 answers come after the first 3 s (the runner's 60 a minute)
  // and get `replies: []`; a command that says its answer comes later is waited for, and only its own lines come back
  it('Track MP2: POST /api/cmd waits for a later answer past the first 3 s, with only that command\'s lines', async () => {
    const { base, chat } = await startSeparate(TOKEN);
    const answerLater = (scopeMod as unknown as { answerLater?: (p: Promise<unknown>) => void }).answerLater;
    chat.register({ name: 'paced', help: 'answers when its turn comes', group: 'control', run: ({ reply }) => {
      const p = (async () => {
        await new Promise((r) => setTimeout(r, 200));
        // a chore's lines meanwhile, more than the 64 the tap keeps for answers (no command's)
        scopeMod.outsideScope(() => {
          for (let i = 0; i < 70; i++) chat.say(`chore line ${i}`);
        });
        await new Promise((r) => setTimeout(r, FIRST_REPLY_MS + 300));
        reply('paced: ok (1)', { level: 'quiet', to: 'own' });
      })();
      answerLater?.(p);
    } });
    const auth = { authorization: `Bearer ${TOKEN}` };
    const t0 = Date.now();
    const r = await json(await post(base, '!paced', auth));
    expect(r).toEqual({ command: '!paced', ok: true, replies: ['paced: ok (1)'] });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(FIRST_REPLY_MS + 400);
  }, 15_000);

  it('Track RF5: ChatTap.firstOf ends at the first line of its own command (the lines of that turn with it), or at its time limit', async () => {
    const tap = new ChatTap();
    const mark = tap.total;
    let done = false;
    const p = tap.firstOf(mark, 7, 1_000).then(() => (done = true));
    tap.add('the answer to another person', false, { scope: 8, to: 'Alex' });
    await new Promise((r) => setTimeout(r, 20));
    expect(done).toBe(false);
    tap.add('mine', false, { scope: 7 });
    tap.add('mine too', false, { scope: 7 });
    await p;
    expect(tap.since(mark, 7)).toEqual(['mine', 'mine too']);
    const t0 = Date.now();
    await tap.firstOf(tap.total, 9, 60);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(50);
    // a line already said: at once
    await tap.firstOf(mark, 7, 10_000);
  });

  it('the scripts\' route (decision 0155): a Bearer POST /api/cmd runs the owner\'s !test cmd as an owner; with panelTokenLogin off it is 401', async () => {
    const { base, chat, runtime } = await startSeparate(TOKEN);
    const ran: string[] = [];
    chat.register({ name: 'test', help: 'the test bench', group: 'control', run: ({ args, reply }) => {
      ran.push(args.join(' '));
      reply(`test ${args.join(' ')}: ran`);
    } });
    const auth = { authorization: `Bearer ${TOKEN}` };
    const r = await post(base, '!test cmd /time query daytime', auth);
    expect(r.status).toBe(200);
    expect(await json(r)).toEqual({ command: '!test cmd /time query daytime', ok: true, replies: ['test cmd /time query daytime: ran'] });
    expect((await json(await post(`${base}`, '!test status', auth))).replies).toEqual(['test status: ran']);
    // the token in the query, as an old script may send it: the same, and no device made
    const q = await fetch(`${base}/api/cmd?token=${TOKEN}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '!test op' }) });
    expect(q.status).toBe(200);
    expect(q.headers.get('set-cookie')).toBeNull();
    expect(ran).toEqual(['cmd /time query daytime', 'status', 'op']);
    const devices = (await (await fetch(`${base}/api/devices`, { headers: auth })).json()) as { devices: unknown[] };
    expect(devices.devices).toEqual([]);
    runtime.set('panelTokenLogin', false);
    expect((await post(base, '!test cmd /time query daytime', auth)).status).toBe(401);
    expect(ran).toHaveLength(3);
  });

  it('decision 0061: /api/stream behind the sign-in: the lite state as a snapshot, a command pushes its effect, bot events on the events topic, a module adds a topic and a route', async () => {
    const bus = new EventBus();
    bus.strict = true;
    const { base, panel } = await startSeparate(TOKEN, undefined, bus);
    const auth = { authorization: `Bearer ${TOKEN}` };
    expect((await fetch(`${base}/api/stream`)).status).toBe(401);
    // what another module does (docs/panel.md "Add a topic"): its topic on the hub, its route behind the sign-in
    const farm = panel.hub.topic('farm', { kind: 'event' }); // (the queue has the `jobs` topic itself)
    expect(() => panel.hub.topic('events', { kind: 'event' })).toThrow(/exists/); // the panel's own (decision 0059 events)
    panel.use((path, _req, res) => {
      if (path !== '/api/farm') return false;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('[]');
      return true;
    });
    expect((await fetch(`${base}/api/farm`)).status).toBe(401);
    expect((await fetch(`${base}/api/farm`, { headers: auth })).status).toBe(200);
    const s = await openSse(`${base}/api/stream`, auth);
    try {
      expect((JSON.parse((await s.next('hello')).data) as { topics: string[] }).topics).toEqual(['state', 'events', 'map', 'map-live', 'storage', 'jobs', 'designs', 'farm']); // decision 0062: the map's topics; 0065: storage; jobs; 0170: designs
      interface Lite {
        lite: boolean;
        settings: { key: string; value: string; source: string }[];
        bot: { name: string };
      }
      let have = (JSON.parse((await s.next('state')).data) as { snap: Lite }).snap;
      expect(have.lite).toBe(true);
      expect(have.bot.name).toBe('UnitBot');
      expect(have.settings.find((r) => r.key === 'guardRadius')).toEqual({ key: 'guardRadius', value: '16', source: 'default' });
      const t0 = Date.now();
      expect((await post(base, '!set guardRadius 8', auth)).status).toBe(200);
      while (have.settings.find((r) => r.key === 'guardRadius')!.value !== '8') {
        const m = JSON.parse((await s.next('state', 3000)).data) as { snap?: Lite; d?: DeltaOp[] };
        have = m.snap ?? (applyDelta(have as unknown as Json, m.d!) as unknown as Lite);
      }
      const ms = Date.now() - t0;
      expect(have.settings.find((r) => r.key === 'guardRadius')).toEqual({ key: 'guardRadius', value: '8', source: 'chat' });
      expect(ms).toBeLessThan(1500); // pushed 250 ms after the command (the sampler would take up to 1 s)
      farm.publish({ text: 'chest emptied' });
      expect(JSON.parse((await s.next('farm')).data)).toEqual({ text: 'chest emptied' });
      // a bot event (docs/dev/events.md "Live subscription"): the record plus its display text
      const e = bus.emit('command.received', { command: 'pos', text: '!pos', source: 'panel', sender: 'Steve' })!;
      const m = await s.next('events');
      expect(JSON.parse(m.data)).toEqual({ ...e, text: '!pos from Steve (panel)' });
      expect(Number(m.id.split('.')[1])).toBeGreaterThan(0);
    } finally {
      s.close();
    }
    // stop() unsubscribes: a later event is not published
    const before = panel.hub.stats().topics.events!.published;
    await panel.stop();
    bus.emit('command.received', { command: 'pos', text: '!pos', source: 'panel', sender: 'Steve' });
    expect(panel.hub.stats().topics.events!.published).toBe(before);
  });

  it('rate limit: 5 commands per second, then 429', async () => {
    const { base } = await startSeparate(TOKEN);
    const auth = { authorization: `Bearer ${TOKEN}` };
    const codes = await Promise.all(Array.from({ length: 8 }, () => post(base, '!pos', auth).then((r) => r.status)));
    expect(codes.filter((c) => c === 200)).toHaveLength(5);
    expect(codes.filter((c) => c === 429)).toHaveLength(3);
    await new Promise((r) => setTimeout(r, 1050));
    expect((await post(base, '!pos', auth)).status).toBe(200);
  });

  it('no token: even from 127.0.0.1 nothing but the sign-in page; the console runs as owner when no names', async () => {
    const { base, panel } = await startSeparate(undefined, []);
    expect(base).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect((await fetch(`${base}/api/state`)).status).toBe(401);
    expect((await post(base, '!pos')).status).toBe(401);
    expect((await fetch(`${base}/api/stream`)).status).toBe(401);
    expect((await fetch(`${base}/`)).status).toBe(401);
    expect(panel.run('!pos')).toMatchObject({ ok: true, replies: ['pos 1.00 -60.00 2.00'] }); // the bot's own caller
    expect(panel.state().logs.some((l) => l.includes('panel: !pos (as console'))).toBe(true);
    const bang = panel.run('!panel');
    expect(bang.replies[0]).toMatch(/^panel: http:\/\/127\.0\.0\.1:\d+\/ \(the page shows a code: whisper it to me with !panel login <code>, or get it by Discord once your Discord account is added\)$/);
  });

  it('shared: the health server carries the panel and the token covers /metrics', async () => {
    const { panel } = makePanel({ healthPort: 1, token: TOKEN });
    expect(panel.plan.mode).toBe('shared');
    expect(panel.healthOptions.host).toBe('127.0.0.1');
    const started = await onFetchablePort(() => new HealthServer({ port: 0, metrics: new Metrics(), log: silentLogger, ...panel.healthOptions }), (s) => s.start(), (s) => s.stop());
    health = started.server;
    const port = started.port;
    expect(await panel.start(health)).toBe(true);
    const base = `http://127.0.0.1:${port}`;
    expect((await fetch(`${base}/metrics`)).status).toBe(401);
    expect((await fetch(`${base}/metrics`, { headers: { authorization: `Bearer ${TOKEN}` } })).status).toBe(200);
    expect((await fetch(`${base}/api/state`, { headers: { authorization: `Bearer ${TOKEN}` } })).status).toBe(200);
    expect((await fetch(`${base}/healthz`)).status).toBe(503);
    // the map's markers behind the same token (no world cache here: empty lists)
    expect((await fetch(`${base}/api/marks`)).status).toBe(401);
    expect(await fetch(`${base}/api/marks`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.json())).toEqual({ chests: [], herds: [] });
  });

  it('Track AR: the state carries paused from the process manager (null without one)', () => {
    const { panel } = makePanel({ healthPort: 9999 });
    expect(panel.state().paused).toBeNull();
    const s = buildPanelState({ name: () => 'x', server: 's', task: 't', connState: () => 'spawned', healthy: () => true, gameVersion: () => 'v', statusLines: () => [], vitals: () => ({ health: 20, food: 20 }), position: () => undefined, dimension: () => 0, timeOfDay: () => 0, logs: () => [], chat: () => [], commands: () => [], paused: () => true });
    expect(s.paused).toBe(true);
  });

  it('off: !panel says how to turn it on', () => {
    const { panel } = makePanel({});
    expect(panel.plan.mode).toBe('off');
    expect(panel.run('!panel').replies).toEqual(['panel is off: set healthPort (or panel.port) in the config; see docs/panel.md']);
  });
});

// ---- decision 0155: sign-in without the token (docs/panel.md "Sign-in")
describe('panel sign-in (decision 0155)', () => {
  const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0 Safari/537.36';
  const SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Version/17.0 Mobile/15E148 Safari/604.1';
  const whisper = (from: string, body: string): ChatLine => ({ type: 'whisper', source: from, message: body, body, xuid: '', truth: false });
  /** `name=value` of a Set-Cookie the response carries. */
  const cookieOf = (r: Response, name: string): string => r.headers.getSetCookie().map((c) => c.split(';')[0]!).find((c) => c.startsWith(`${name}=`)) ?? '';
  const postJson = (base: string, path: string, body: unknown, headers: Record<string, string> = {}) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

  async function signInPanel(token?: string, chatLog?: Logger, noteSinks?: PanelDeps['noteSinks']) {
    const made = await startSeparate(token, undefined, undefined, chatLog, noteSinks);
    const { chat } = made;
    chat.memberSource = () => ['Alex'];
    const said: SaidLine[] = [];
    chat.onSaid((l) => said.push(l));
    /** A page asks for a code: its code and its pending cookie. */
    const page = async (ua = CHROME) => {
      const r = await postJson(made.base, '/api/login/start', {}, { 'user-agent': ua });
      expect(r.status).toBe(200);
      const b = (await r.json()) as { code: string; expiresAt: number };
      return { code: b.code, pend: cookieOf(r, 'bbpend') };
    };
    /** The page's poll: 200 and the device cookie once someone let it in. */
    const me = (cookie: string) => fetch(`${made.base}/api/me`, { headers: { cookie } });
    /** A player signs a page in from the game: the code whispered, then yes; the device cookie. */
    const inGame = async (player: string, ua = CHROME) => {
      const p = await page(ua);
      chat.handle(whisper(player, `!panel login ${p.code}`), true);
      chat.handle(whisper(player, '!panel login yes'), true);
      const r = await me(p.pend);
      expect(r.status).toBe(200);
      return cookieOf(r, 'bbdev');
    };
    return { ...made, said, page, me, inGame };
  }

  it('in the game: the code is whispered, the bot whispers back what it would sign in (never the code), yes lets it in', async () => {
    const s = await signInPanel();
    const p = await s.page();
    expect(p.code).toMatch(/^\d{6}$/);
    expect(p.pend).toMatch(/^bbpend=[\w-]{43}$/);
    const waiting = await s.me(p.pend);
    expect(waiting.status).toBe(401);
    expect(await waiting.json()).toMatchObject({ error: 'not signed in', pending: { code: p.code, sent: false }, discord: false });
    s.chat.handle(whisper('Steve', `!panel login ${p.code}`), true);
    const preview = s.said.at(-1)!;
    expect(preview).toMatchObject({ level: 'quiet', channel: 'whisper', to: 'Steve', private: true });
    expect(preview.text).toMatch(/^panel login: Chrome on Windows from this machine, asked \d+ s ago, would open the panel as an owner for 90 days\. If that is your device: !panel login yes within 2 min\. If not, do nothing\.$/);
    expect((await s.me(p.pend)).status).toBe(401); // not yet
    s.chat.handle(whisper('Steve', '!panel login yes'), true);
    expect(s.said.at(-1)).toMatchObject({ text: 'signed in: Chrome on Windows opens the panel as an owner for 90 days (!panel devices lists the devices)', to: 'Steve', private: true });
    for (const l of s.said) expect(l.text).not.toContain(p.code); // never the code
    const r = await s.me(p.pend);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ role: 'owner', name: 'Steve', device: { name: 'chrome-windows', label: 'Chrome on Windows', by: 'in game by Steve', current: true } });
    const dev = cookieOf(r, 'bbdev');
    expect(r.headers.getSetCookie().find((c) => c.startsWith('bbdev='))).toMatch(/; HttpOnly; SameSite=Strict; Path=\/; Max-Age=7776000$/);
    expect((await s.me(p.pend)).status).toBe(401); // the pending one is used up
    expect((await fetch(`${s.base}/api/state`, { headers: { cookie: dev } })).status).toBe(200);
    expect(await post(s.base, '!pos', { cookie: dev }).then(json)).toMatchObject({ ok: true, replies: ['pos 1.00 -60.00 2.00'] });
    expect(s.panel.state().logs.some((l) => l.includes('panel: !pos (as Steve, device chrome-windows, an owner)'))).toBe(true);
    expect(s.panel.state().chat.map((c) => c.text).join(' ')).not.toMatch(/panel login|signed in/); // the private lines are in no list
    expect(s.panel.state().logs.join(' ')).not.toContain(p.code);
  });

  it('typing a code is no blind accept: yes without a preview, a wrong code, a guest, the console and the panel are refused', async () => {
    const s = await signInPanel();
    const p = await s.page();
    s.chat.handle(whisper('Steve', '!panel login yes'), true);
    expect(s.said.at(-1)?.text).toBe('usage: !panel login <code> (the code the sign-in page shows; whisper it)');
    s.chat.handle(whisper('Steve', '!panel login 12345'), true);
    expect(s.said.at(-1)?.text).toBe('panel login: that is not a code a sign-in page shows now (a code works 5 minutes, once): open the page again for a new one');
    s.chat.handle(whisper('Mallory', `!panel login ${p.code}`), true);
    expect(s.said.at(-1)?.text).toMatch(/^!panel: only the bot's owners and members may use it/);
    const fromPanel = s.panel.run(`!panel login ${p.code}`).replies;
    expect(fromPanel).toEqual(['!panel login works from the game only: whisper /tell UnitBot !panel login <code> with the code the sign-in page shows']);
    s.chat.handle({ type: 'announcement', source: 'Server', message: `[Server] !panel login ${p.code}`, body: `!panel login ${p.code}`, xuid: '', truth: false }, true);
    expect(s.said.at(-1)?.text).toMatch(/^!panel login works from the game only: whisper \/tell UnitBot !panel login <code>/);
    expect((await s.me(p.pend)).status).toBe(401);
    for (const l of s.said) expect(l.text).not.toContain(p.code);
  });

  it('a member\'s device: the member\'s role; refused !set and !run from the panel; sees and revokes only its own', async () => {
    const s = await signInPanel(TOKEN);
    const alex = await s.inGame('Alex', SAFARI);
    const me = (await (await s.me(alex)).json()) as { role: string; name: string };
    expect(me).toMatchObject({ role: 'member', name: 'Alex' });
    expect((await post(s.base, '!set guardRadius 8', { cookie: alex }).then(json)).replies).toEqual(["!set: only the bot's owner may do that (settings, roles, the brake, !run, !test and !quit are theirs); ask the owner"]);
    expect((await post(s.base, '!quit', { cookie: alex }).then(json)).replies).toEqual(["!quit: only the bot's owner may do that (settings, roles, the brake, !run, !test and !quit are theirs); ask the owner"]);
    expect((await post(s.base, '!panel devices', { cookie: alex }).then(json)).replies).toEqual(["!panel: only the bot's owner may do that (settings, roles, the brake, !run, !test and !quit are theirs); ask the owner"]);
    expect(s.runtime.get('guardRadius')).toBe(16);
    const steve = await s.inGame('Steve');
    // decision 0157: the preview of a world command is the owner's (the dispatch refuses a member the command itself: roles.test.ts)
    const preview = (cookie: string) => fetch(`${s.base}/api/preview?cmd=${encodeURIComponent('!fill 1 60 1 3 60 3 stone')}`, { headers: { cookie } });
    expect((await preview(alex)).status).toBe(403);
    const pv = await preview(steve);
    expect(pv.status).toBe(200);
    expect(await pv.json()).toEqual({ ok: true, lines: [] }); // this task has no world commands
    const own = (await (await fetch(`${s.base}/api/devices`, { headers: { cookie: alex } })).json()) as { devices: { name: string }[] };
    expect(own.devices.map((d) => d.name)).toEqual(['safari-iphone']);
    const all = (await (await fetch(`${s.base}/api/devices`, { headers: { cookie: steve } })).json()) as { devices: { name: string; role: string }[] };
    expect(all.devices.map((d) => `${d.name} ${d.role}`)).toEqual(['safari-iphone member', 'chrome-windows owner']);
    expect(JSON.stringify(all)).not.toMatch(/hash|secret/);
    expect((await postJson(s.base, '/api/devices/revoke', { name: 'chrome-windows' }, { cookie: alex })).status).toBe(403);
    // a member taken off the list: the device is out at once
    s.chat.memberSource = () => [];
    expect((await fetch(`${s.base}/api/state`, { headers: { cookie: alex } })).status).toBe(401);
    s.chat.memberSource = () => ['Alex'];
    const r = await postJson(s.base, '/api/devices/revoke', { name: 'safari-iphone' }, { cookie: alex });
    expect(r.status).toBe(200);
    expect(cookieOf(r, 'bbdev')).toBe('bbdev='); // its own: the cookie cleared
    expect((await fetch(`${s.base}/api/state`, { headers: { cookie: alex } })).status).toBe(401);
  });

  it('approval: a signed-in device lets a new one in, after a preview, with at most its own role', async () => {
    const s = await signInPanel();
    const alex = await s.inGame('Alex');
    const p = await s.page(SAFARI);
    const preview = (await (await postJson(s.base, '/api/devices/approve', { code: p.code, role: 'owner' }, { cookie: alex })).json()) as Record<string, unknown>;
    expect(preview).toMatchObject({ ok: true, confirmed: false, role: 'member', device: { label: 'Safari on iPhone', address: 'this machine' } });
    expect(JSON.stringify(preview)).not.toContain(p.code);
    expect((await s.me(p.pend)).status).toBe(401);
    expect(await (await postJson(s.base, '/api/devices/approve', { code: p.code, role: 'owner', confirm: true }, { cookie: alex })).json()).toMatchObject({ ok: true, confirmed: true, role: 'member' });
    const r = await s.me(p.pend);
    expect(await r.json()).toMatchObject({ role: 'member', device: { name: 'safari-iphone', by: 'approved by chrome-windows' } });
    // not signed in: no approval; a used code is no code
    expect((await postJson(s.base, '/api/devices/approve', { code: p.code })).status).toBe(401);
    expect((await postJson(s.base, '/api/devices/approve', { code: p.code }, { cookie: alex })).status).toBe(400);
  });

  it('the panel page\'s calls: approve { code } twice confirms, the list carries id and player, revoke takes { id, name }', async () => {
    const s = await signInPanel();
    const steve = await s.inGame('Steve');
    const p = await s.page(SAFARI);
    const first = (await (await postJson(s.base, '/api/devices/approve', { code: p.code }, { cookie: steve })).json()) as Record<string, unknown>;
    expect(first).toMatchObject({ ok: true, confirmed: false, role: 'owner' });
    expect(first.message).toMatch(/^Safari on iPhone from this machine, asked \d+ s ago, would open the panel as an owner for 90 days\. If that is the device you mean, approve the same code again within 2 min; if not, do nothing\.$/);
    expect(JSON.stringify(first)).not.toContain(p.code);
    expect((await s.me(p.pend)).status).toBe(401);
    const second = (await (await postJson(s.base, '/api/devices/approve', { code: p.code }, { cookie: steve })).json()) as Record<string, unknown>;
    expect(second).toMatchObject({ ok: true, confirmed: true, role: 'owner', message: 'signed in: Safari on iPhone opens the panel as an owner for 90 days' });
    expect((await s.me(p.pend)).status).toBe(200);
    const list = (await (await fetch(`${s.base}/api/devices`, { headers: { cookie: steve } })).json()) as { devices: Record<string, unknown>[] };
    expect(list.devices.map((d) => [d.id, d.name, d.player, d.role, d.current ?? false])).toEqual([
      ['chrome-windows', 'chrome-windows', 'Steve', 'owner', true],
      ['safari-iphone', 'safari-iphone', 'Steve', 'owner', false],
    ]);
    for (const d of list.devices) expect(typeof d.createdAt === 'number' && typeof d.lastSeen === 'number').toBe(true);
    expect((await postJson(s.base, '/api/devices/revoke', { id: 'safari-iphone', name: 'safari-iphone' }, { cookie: steve })).status).toBe(200);
    expect((await s.me(p.pend)).status).toBe(401);
    // a preview from another device, or another code, does not confirm
    const q = await s.page(SAFARI);
    const alexDevice = await s.inGame('Alex');
    expect(await (await postJson(s.base, '/api/devices/approve', { code: q.code }, { cookie: steve })).json()).toMatchObject({ confirmed: false });
    expect(await (await postJson(s.base, '/api/devices/approve', { code: q.code }, { cookie: alexDevice })).json()).toMatchObject({ confirmed: false });
  });

  it('revoked from the game: the device is out, its open stream ends; !panel devices lists them, by name, never a secret', async () => {
    const s = await signInPanel();
    const dev = await s.inGame('Steve');
    const stream = await openSse(`${s.base}/api/stream`, { cookie: dev });
    expect(stream.status).toBe(200);
    s.chat.handle(whisper('Steve', '!panel devices'), true);
    expect(s.said.at(-1)).toMatchObject({ private: true, to: 'Steve' });
    expect(s.said.at(-1)?.text).toMatch(/^panel devices: chrome-windows \(owner, in game by Steve, seen \d+ s ago\); !panel revoke <name> signs one out$/);
    s.chat.handle(whisper('Steve', '!panel revoke chrome-windows'), true);
    expect(s.said.at(-1)?.text).toBe('panel: signed out chrome-windows');
    await stream.ended;
    expect((await fetch(`${s.base}/api/state`, { headers: { cookie: dev } })).status).toBe(401);
  });

  it('by Discord: the page asks, the code goes by direct message to a listed user, typed into the page: the user\'s role', async () => {
    const sent: string[] = [];
    const discordLogin: NonNullable<PanelDeps['discordLogin']> = {
      loginAvailable: () => true,
      whoIs: (id: string) => ({ role: id === '99' ? 'member' : 'guest' }),
      sendLoginCode: (query: string, text: (u: { id: string; role: Role }) => string) => {
        if (query !== '0099') return Promise.resolve({ ok: false, why: 'no Discord user 0099 in discordUsers' });
        sent.push(text({ id: '99', role: 'member' }));
        return Promise.resolve({ ok: true, id: '99', role: 'member' });
      },
      people: () => Promise.resolve({ people: [{ id: '99', name: 'Alex', role: 'member', player: null }] }),
    };
    const { server: made, port } = await onFetchablePort(() => makePanel({ port: 0, discordLogin, token: TOKEN }), startOwn, (m) => m.panel.stop());
    const base = `http://127.0.0.1:${port}`;
    const r0 = await postJson(base, '/api/login/start', {}, { 'user-agent': CHROME });
    const pend = cookieOf(r0, 'bbpend');
    expect(await r0.json()).toMatchObject({ discord: true });
    expect((await postJson(base, '/api/login/discord', { user: 'nobody' }, { cookie: pend })).status).toBe(404);
    expect((await postJson(base, '/api/login/discord', { user: '0099' }, { cookie: pend })).status).toBe(200);
    expect((await postJson(base, '/api/login/discord', { user: '0099' }, { cookie: pend })).status).toBe(429); // one per page while it lasts
    const pend2 = pend;
    expect(sent[0]).toMatch(/^Your sign-in code for UnitBot's panel: \d{6}\nFor Chrome on Windows from this machine, asked \d+ s ago; it signs that device in as a member, works once, for 5 minutes\.\nIf you did not ask for it, ignore this message\.$/);
    const code = /: (\d{6})\n/.exec(sent[0]!)![1]!;
    expect((await postJson(base, '/api/login/finish', { code: code === '000000' ? '000001' : '000000' }, { cookie: pend2 })).status).toBe(401);
    const fin = await postJson(base, '/api/login/finish', { code }, { cookie: pend2 });
    expect(fin.status).toBe(200);
    expect(await fin.json()).toMatchObject({ role: 'member', device: { by: 'Discord ...99' } });
    const dev = cookieOf(fin, 'bbdev');
    expect((await fetch(`${base}/api/state`, { headers: { cookie: dev } })).status).toBe(200);
    expect(made.panel.devices.list()).toHaveLength(1);
    // decision 0158: Access's Discord list is the owner's
    expect((await fetch(`${base}/api/discord/people`)).status).toBe(401);
    expect((await fetch(`${base}/api/discord/people`, { headers: { cookie: dev } })).status).toBe(403);
    const ppl = await fetch(`${base}/api/discord/people`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(await ppl.json()).toEqual({ people: [{ id: '99', name: 'Alex', role: 'member', player: null }] });
  });

  it('decision 0158: when Discord cannot send a code the sign-in page shows no Discord way and says nothing about why', async () => {
    const BANNED = ['not connected', 'not known', 'intent', 'discordusers', 'token'];
    const banned = (t: string): string[] => BANNED.filter((w) => t.toLowerCase().includes(w));
    /** The real Discord bot, never started (nothing connects): off; on with no token; on with a token and nobody listed. */
    const bots = (['off', 'no token', 'nobody'] as const).map((kind) => {
      const { conn } = setup();
      const chat = new Chat(conn, { owners: parseOwners(['Steve']), log: silentLogger });
      const runtime = new RuntimeSettings();
      if (kind !== 'off') runtime.set('discordBot', true);
      const tokens = tokenSource({ env: kind === 'no token' ? {} : { [BOT_TOKEN_ENV]: FAKE_TOKEN }, configDir: undefined });
      return { kind, bot: new DiscordBot({ chat, settings: runtime, tokens, log: silentLogger, bot: () => 'UnitBot' }) };
    });
    const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../src/health/panel/signin.html'), 'utf8');
    const script = /<script>([\s\S]*)<\/script>/.exec(html)![1]!;
    for (const { kind, bot } of bots) {
      expect([kind, bot.loginAvailable()]).toEqual([kind, false]);
      const { server: made, port } = await onFetchablePort(() => makePanel({ port: 0, discordLogin: bot }), startOwn, (m) => m.panel.stop());
      const base = `http://127.0.0.1:${port}`;
      // the server: the page, and the answers the page reads, carry no reason
      const page = await fetch(`${base}/`, { headers: { 'user-agent': CHROME } });
      expect(page.status).toBe(401);
      const body = await page.text();
      expect(body).toContain('<section id="discord" hidden>');
      const outside = body.replace(/<section id="discord" hidden>[\s\S]*?<\/section>/, '').replace(/<script>[\s\S]*<\/script>/, '');
      expect([kind, banned(outside)]).toEqual([kind, []]);
      const me = await fetch(`${base}/api/me`);
      const meBody = await json(me);
      expect(Object.keys(meBody).sort()).toEqual(['discord', 'error', 'pending']);
      expect(meBody.discord).toBe(false);
      const start = await postJson(base, '/api/login/start', {}, { 'user-agent': CHROME });
      const startBody = await json(start);
      expect(Object.keys(startBody).sort()).toEqual(['code', 'discord', 'expiresAt']);
      expect(startBody.discord).toBe(false);
      // a direct request for a code by Discord (the page offers none): what to do, no reason
      const dm = await postJson(base, '/api/login/discord', { user: '' }, { cookie: cookieOf(start, 'bbpend') });
      const dmBody = JSON.stringify(await json(dm));
      expect([kind, banned(dmBody)]).toEqual([kind, []]);
      for (const t of [JSON.stringify(meBody), JSON.stringify(startBody)]) expect([kind, banned(t)]).toEqual([kind, []]);
      // the page's own script against this server: the Discord section stays hidden and the message line says nothing
      const els = new Map<string, { hidden: boolean; textContent: string; className: string; value: string; addEventListener: () => void }>();
      const el = (id: string) => {
        let e = els.get(id);
        if (!e) els.set(id, (e = { hidden: id === 'discord', textContent: '', className: '', value: '', addEventListener: () => undefined }));
        return e;
      };
      const timers: (() => unknown)[] = [];
      // eslint-disable-next-line @typescript-eslint/no-implied-eval -- the page's own inline script, run against a fake DOM
      const run = new Function('document', 'fetch', 'location', 'setTimeout', script) as (...a: unknown[]) => void;
      run({ getElementById: el }, (path: string, init?: RequestInit) => fetch(`${base}${path}`, { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), 'user-agent': CHROME } }), { replace: () => undefined }, (fn: () => unknown) => timers.push(fn));
      await expect.poll(() => el('code').textContent, { timeout: 5000 }).toMatch(/^\d{3} \d{3}$/);
      expect([kind, el('discord').hidden]).toEqual([kind, true]);
      expect([kind, el('msg').textContent]).toEqual([kind, '']);
      expect([kind, banned([...els.values()].map((e) => e.textContent).join(' '))]).toEqual([kind, []]);
      await made.panel.stop();
    }
  });

  it('the token as recovery: on by default, not on the sign-in page; panelTokenLogin off turns it off, devices stay in', async () => {
    const s = await signInPanel(TOKEN);
    const dev = await s.inGame('Steve');
    expect((await fetch(`${s.base}/api/state`, { headers: { authorization: `Bearer ${TOKEN}` } })).status).toBe(200);
    s.runtime.set('panelTokenLogin', false);
    expect((await fetch(`${s.base}/api/state`, { headers: { authorization: `Bearer ${TOKEN}` } })).status).toBe(401);
    expect((await fetch(`${s.base}/?token=${TOKEN}`, { redirect: 'manual' })).status).toBe(401);
    expect((await fetch(`${s.base}/api/state`, { headers: { cookie: dev } })).status).toBe(200);
    const page = await (await fetch(`${s.base}/`)).text();
    expect(page).not.toMatch(/token/i);
    expect(page).toContain('/tell ');
  });

  it('a reply goes to whoever sent the command: an owner\'s !set and a late people list from the panel never reach a member\'s device', async () => {
    const s = await signInPanel(TOKEN, createLogger('info', 'chat')); // the chat's log reaches the panel's log, as in the bot
    s.chat.levelSource = settingsLevels(s.runtime); // as the bot runs: every line at its level, and in the log
    // a stand-in for `!discord people` (every line for whoever asked, the list after a Discord call)
    s.chat.register({ name: 'people', help: '', run: ({ reply }) => void setTimeout(() => reply('people: Alex (...1234, plays as Alex)', { level: 'quiet', to: 'own' }), 20) });
    const steve = await s.inGame('Steve');
    const alex = await s.inGame('Alex', SAFARI);
    const chatOf = (st: SseStream): string[] =>
      st.messages.filter((m) => m.event === CHAT_TOPIC).flatMap((m) => {
        const d = JSON.parse(m.data) as { snap?: { text: string }[]; text?: string };
        return d.snap ? d.snap.map((l) => l.text) : [d.text ?? ''];
      });
    const owner = await openSse(`${s.base}/api/stream?topics=state,chat`, { cookie: steve });
    const member = await openSse(`${s.base}/api/stream?topics=state,chat`, { cookie: alex });
    await owner.next(CHAT_TOPIC); // the snapshot: the lines each reads so far
    await member.next(CHAT_TOPIC);
    s.chat.say('food: ate 1 bread'); // a line from nobody's command: everyone's
    expect((await post(s.base, '!set guardRadius 8', { cookie: steve }).then(json)).replies).toEqual(['guardRadius = 8 (was 16), not saved (no settings file)']);
    expect((await post(s.base, '!people', { cookie: steve }).then(json)).ok).toBe(true);
    expect((await post(s.base, '!pos', { cookie: alex }).then(json)).replies).toEqual(['pos 1.00 -60.00 2.00']); // the member's own
    const stateOf = async (cookie: string) => (await (await fetch(`${s.base}/api/state`, { headers: { cookie } })).json()) as PanelState;
    await expect.poll(async () => (await stateOf(steve)).chat.map((c) => c.text), { timeout: 5000 }).toContain('people: Alex (...1234, plays as Alex)');
    await expect.poll(() => chatOf(owner), { timeout: 5000 }).toContain('people: Alex (...1234, plays as Alex)');
    // the owner reads every line: its own replies, everyone's, the member's
    expect(chatOf(owner)).toEqual(expect.arrayContaining(['food: ate 1 bread', 'guardRadius = 8 (was 16), not saved (no settings file)', 'pos 1.00 -60.00 2.00']));
    expect((await stateOf(steve)).chat.map((c) => c.text)).toEqual(expect.arrayContaining(['food: ate 1 bread', 'guardRadius = 8 (was 16), not saved (no settings file)', 'pos 1.00 -60.00 2.00']));
    // the member: everyone's line and the reply to its own command; never the owner's replies, in no place it reads
    await expect.poll(() => chatOf(member), { timeout: 5000 }).toContain('pos 1.00 -60.00 2.00');
    const mine = await stateOf(alex);
    expect(chatOf(member)).toContain('food: ate 1 bread');
    expect(mine.chat.map((c) => c.text)).toEqual(['food: ate 1 bread', 'pos 1.00 -60.00 2.00']);
    expect([...chatOf(member), ...mine.chat.map((c) => c.text)].join('\n')).not.toMatch(/guardRadius = 8|people:/);
    // nor anywhere else the member's device reads: the stream (the shared state's log), the state, the page
    const read = [...member.messages.map((m) => m.data), JSON.stringify(mine), await (await fetch(`${s.base}/`, { headers: { cookie: alex } })).text()].join('\n');
    expect(read).not.toMatch(/people:|\.\.\.1234/);
    // a page that opens again (a reload): its snapshot; one that resumes: the lines it missed, still only its own and everyone's
    member.close();
    const again = await openSse(`${s.base}/api/stream?topics=chat`, { cookie: alex });
    expect(chatOf({ ...again, messages: [await again.next(CHAT_TOPIC)] })).toEqual(['food: ate 1 bread', 'pos 1.00 -60.00 2.00']);
    again.close();
    const from = member.messages.find((m) => m.event === CHAT_TOPIC)!.id; // the member's first snapshot: before every line
    const resumed = await openSse(`${s.base}/api/stream?topics=chat&last=${encodeURIComponent(from)}`, { cookie: alex });
    await expect.poll(() => chatOf(resumed), { timeout: 5000 }).toContain('pos 1.00 -60.00 2.00');
    expect(chatOf(resumed).join('\n')).not.toMatch(/guardRadius = 8|people:/);
    resumed.close();
    owner.close();
  });

  it('an owner\'s settings (Discord ids, gamertags, the members) reach no member\'s device: not the state, the page, the stream, Help, the Discord lines, !set or the log', async () => {
    const sink = { active: () => true, send: () => undefined, test: () => Promise.resolve(''), statusLine: () => 'discord bot: on', statusLines: () => ['discord: connected; knows 1 person', 'discord bot: 1 user, 1 channel, notes channel ...4321'] };
    const s = await signInPanel(TOKEN, createLogger('info', 'chat'), [sink]);
    s.chat.levelSource = settingsLevels(s.runtime);
    const steve = await s.inGame('Steve');
    const alex = await s.inGame('Alex', SAFARI);
    const ID = '123456789012345678';
    const PRIVATE = ['discordUsers', 'discordChannels', 'discordNotes', 'members'];
    const ownerStream = await openSse(`${s.base}/api/stream?topics=state,owner`, { cookie: steve });
    const memberStream = await openSse(`${s.base}/api/stream?topics=state,owner`, { cookie: alex });
    const ownerSnap = JSON.parse((await ownerStream.next(OWNER_TOPIC)).data) as { snap: { settings: { key: string; value: string }[] } };
    expect(ownerSnap.snap.settings.map((r) => r.key)).toEqual(PRIVATE);
    // the owner sets them from the panel: its own replies; the owner's stream gets the new values
    const set = await post(s.base, `!set discordUsers ${ID}=Alex`, { cookie: steve }).then(json);
    expect(set.replies).toEqual([`discordUsers = 1 id (...5678 Alex) (was none), not saved (no settings file)`]);
    await post(s.base, '!set discordChannels 987654321098765432', { cookie: steve });
    await expect.poll(() => ownerStream.messages.filter((m) => m.event === OWNER_TOPIC).map((m) => m.data).join('\n'), { timeout: 5000 }).toContain('...5678 Alex');
    const stateOf = async (cookie: string) => (await (await fetch(`${s.base}/api/state`, { headers: { cookie } })).json()) as PanelState;
    const keysOf = (st: PanelState): string[] => st.settings.map((r) => r.key);
    expect(keysOf(await stateOf(steve))).toEqual(expect.arrayContaining(PRIVATE));
    expect((await stateOf(steve)).settings.find((r) => r.key === 'discordUsers')!.value).toBe('1 id (...5678 Alex)');
    // the member: the rest of the settings, read-only; these are simply not there
    const mine = await stateOf(alex);
    expect(keysOf(mine)).toContain('guardRadius');
    for (const k of PRIVATE) expect(keysOf(mine)).not.toContain(k);
    const page = await (await fetch(`${s.base}/`, { headers: { cookie: alex } })).text();
    for (const k of PRIVATE) expect(page).not.toContain(`data-row="${k}"`);
    const help = (await (await fetch(`${s.base}/api/help`, { headers: { cookie: alex } })).json()) as { settings: { key: string }[] };
    expect(help.settings.map((r) => r.key)).toContain('guardRadius');
    for (const k of PRIVATE) expect(help.settings.map((r) => r.key)).not.toContain(k);
    const ownerHelp = (await (await fetch(`${s.base}/api/help`, { headers: { cookie: steve } })).json()) as { settings: { key: string }[] };
    expect(ownerHelp.settings.map((r) => r.key)).toEqual(expect.arrayContaining(PRIVATE));
    const away = (await (await fetch(`${s.base}/api/away`, { headers: { cookie: alex } })).json()) as Record<string, unknown>;
    expect(away).not.toHaveProperty('discordBot');
    expect((await (await fetch(`${s.base}/api/away`, { headers: { cookie: steve } })).json()) as Record<string, unknown>).toHaveProperty('discordBot');
    // the member's !set: the list without them, the setting itself refused
    const list = (await post(s.base, '!set all', { cookie: alex }).then(json)).replies as string[];
    expect(list.join(' ')).toContain('guardRadius');
    expect(list.join(' ')).not.toMatch(/discordUsers|discordChannels|discordNotes|members /);
    expect(((await post(s.base, '!set discordUsers', { cookie: alex }).then(json)).replies as string[])[0]).toMatch(/^!set: only the bot's owner may do that/);
    const helpAll = (await post(s.base, '!help settings all', { cookie: alex }).then(json)).replies as string[];
    expect(helpAll.join(' ')).not.toMatch(/discordUsers|5678/);
    // nowhere the member's device reads: the stream (the shared state with its log), the state, the page
    await new Promise((r) => setTimeout(r, 600)); // a state push after the commands
    const read = [...memberStream.messages.map((m) => m.data), JSON.stringify(await stateOf(alex)), page].join('\n');
    expect(read).not.toMatch(/5678|5432|discordUsers =|=Alex/);
    expect(memberStream.messages.filter((m) => m.event === OWNER_TOPIC)).toEqual([]);
    // the log the member reads names the command, never the value
    expect((await stateOf(alex)).logs.join('\n')).toContain('panel: !set discordUsers *** (as Steve');
    ownerStream.close();
    memberStream.close();
  });

  it('the bot chat a page gets: the newest 100 lines when its stream opens, though the state carries 30 (a reload, a phone that comes back)', async () => {
    const s = await signInPanel(TOKEN);
    const steve = await s.inGame('Steve');
    for (let i = 1; i <= 120; i++) s.chat.say(`line ${i}`);
    const st = (await (await fetch(`${s.base}/api/state`, { headers: { cookie: steve } })).json()) as PanelState;
    expect(st.chat).toHaveLength(30); // the first paint and the poll
    expect(st.chat[0]!.text).toBe('line 91');
    const page = await openSse(`${s.base}/api/stream?topics=state,chat`, { cookie: steve });
    const state = JSON.parse((await page.next(STATE_TOPIC)).data) as { snap: Record<string, unknown> };
    expect(state.snap.bot).toBeDefined();
    expect(state.snap).not.toHaveProperty('chat'); // the state every stream shares carries none
    const snap = JSON.parse((await page.next(CHAT_TOPIC)).data) as { snap: PanelChatLine[] };
    expect(snap.snap.map((l) => l.text)).toEqual(Array.from({ length: 100 }, (_, i) => `line ${i + 21}`));
    expect(snap.snap.every((l, i) => i === 0 || l.id! > snap.snap[i - 1]!.id!)).toBe(true);
    s.chat.say('line 121');
    expect(JSON.parse((await page.next(CHAT_TOPIC)).data)).toMatchObject({ text: 'line 121', sent: false });
    page.close();
  });

  it('starting sign-ins is limited (10 a minute)', async () => {
    const s = await signInPanel();
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) codes.push((await postJson(s.base, '/api/login/start', {})).status);
    expect(codes.slice(0, 10).every((c) => c === 200)).toBe(true);
    expect(codes[10]).toBe(429);
  });
});
