// The Claude API provider against the documented Messages API shapes, with a fake fetch (no network): the request
// (headers, model, the cached system blocks), a valid plan, an invalid one, every error class, the key never logged.
import { describe, expect, it } from 'vitest';
import {
  ANTHROPIC_KEY_FILE,
  ANTHROPIC_MESSAGES_URL,
  ANTHROPIC_VERSION,
  AnthropicProvider,
  anthropicRequest,
  keyText,
  loadApiKey,
  scrubKey,
  unfence,
  type AnthropicOptions,
  type KeyState,
} from '../../../src/nl/anthropic.ts';
import { planJsonSchema } from '../../../src/nl/plan.ts';
import { buildSystemParts, helpByCommand, systemText } from '../../../src/nl/prompt.ts';
import { formatSettingValue, SETTING_DEFS, SETTING_KEYS } from '../../../src/config/settings.ts';
import { afkChat } from '../chat/afk-chat.ts';
import { NlConfigSchema, NlProviderError, resolveNlConfig } from '../../../src/nl/provider.ts';
import type { Logger } from '../../../src/log.ts';
import { consoleLine, context, makeFrontEnd, standardCommands } from './helpers.ts';

const KEY = 'sk-ant-api03-TESTKEY0123456789abcdefghijklmnopqrstuvwxyz_-ABC';
const setKey = (): KeyState => ({ state: 'set', key: KEY, source: 'env' });
const PLAN = '{"steps":[{"command":"goto","waypoint":"home"},{"command":"guard","mode":"on"}]}';

/** A 200 Messages API response as documented (values made up), with a thinking block before the text. */
const ok = (text: string, over: Record<string, unknown> = {}) => ({
  id: 'msg_01',
  type: 'message',
  role: 'assistant',
  model: 'claude-haiku-5-5',
  content: [
    { type: 'thinking', thinking: '', signature: 'sig' },
    { type: 'text', text },
  ],
  stop_reason: 'end_turn',
  usage: { input_tokens: 61, output_tokens: 42, cache_creation_input_tokens: 0, cache_read_input_tokens: 5120 },
  ...over,
});
const apiError = (type: string, message: string, details?: Record<string, unknown>) => ({ type: 'error', error: { type, message, ...(details ? { details } : {}) }, request_id: 'req_01' });

interface Seen {
  url: string;
  init: RequestInit;
}

function fakeFetch(status: number, body: unknown, seen: Seen[] = [], headers: Record<string, string> = {}): typeof fetch {
  return (url: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: url instanceof Request ? url.url : url.toString(), init: init ?? {} });
    return Promise.resolve(new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } }));
  };
}

function recLog(): { log: Logger; lines: string[] } {
  const lines: string[] = [];
  const keep = (m: string) => {
    lines.push(m);
  };
  return { log: { debug: keep, info: keep, warn: keep, error: keep }, lines };
}

const provider = (o: Partial<AnthropicOptions> = {}) => new AnthropicProvider({ model: 'claude-haiku-5-5', maxTokens: 2048, timeoutMs: 30_000, key: setKey, minGapMs: 0, ...o });

const parts = buildSystemParts({ ...context(), sender: 'Steve' });
const REQ = { system: systemText(parts), parts, user: 'request from Steve: walk home then guard', schema: planJsonSchema() };

describe('Claude API provider: the request', () => {
  it('posts to the Messages API with the key, the version and the model, the steady parts cached', async () => {
    const seen: Seen[] = [];
    const p = provider({ fetch: fakeFetch(200, ok(PLAN), seen) });
    expect(await p.complete(REQ)).toBe(PLAN);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe(ANTHROPIC_MESSAGES_URL);
    expect(seen[0]!.init.method).toBe('POST');
    expect(seen[0]!.init.headers).toEqual({ 'content-type': 'application/json', 'x-api-key': KEY, 'anthropic-version': ANTHROPIC_VERSION });
    const body = JSON.parse(seen[0]!.init.body as string) as Record<string, unknown>;
    expect(body).toMatchObject({ model: 'claude-haiku-5-5', max_tokens: 2048, output_config: { effort: 'low' }, messages: [{ role: 'user', content: REQ.user }] });
    expect(Object.keys(body).sort()).toEqual(['max_tokens', 'messages', 'model', 'output_config', 'system']); // no temperature: API version 2026-10-21 refuses it
    const sys = body.system as { type: string; text: string; cache_control?: unknown }[];
    expect(sys).toHaveLength(3);
    expect(sys[0]).toMatchObject({ type: 'text', cache_control: { type: 'ephemeral' } });
    expect(sys[0]!.text).toContain('Rules:');
    expect(sys[0]!.text).toContain('Examples:');
    expect(sys[0]!.text).toContain(JSON.stringify(planJsonSchema()));
    expect(sys[1]).toMatchObject({ type: 'text', text: parts.settings, cache_control: { type: 'ephemeral' } });
    expect(sys[1]!.text).toContain('settings: guardRadius 16');
    expect(sys[1]!.text).toContain('waypoints: home, base, farm, mine');
    expect(sys[2]).toEqual({ type: 'text', text: parts.live });
    expect(sys[2]!.text).toContain('status: pos 0.5 -60.0 0.5');
    expect(sys[2]!.text).toContain('inventory: inv 3/36');
    expect(p.label).toBe('Claude API claude-haiku-5-5');
  });

  it('the cached block is the same for two requests with different live state (the prefix the cache reuses)', () => {
    const a = anthropicRequest('m', 2048, REQ);
    const p2 = buildSystemParts({ ...context(), status: 'pos 9.5 -60.0 3.5, task afk, behaviour walking', inventory: 'inv 9/36', sender: 'Alex' });
    const b = anthropicRequest('m', 2048, { system: systemText(p2), parts: p2, user: 'request from Alex: come here', schema: planJsonSchema() });
    expect(b.system[0]).toEqual(a.system[0]);
    expect(b.system[1]).toEqual(a.system[1]);
    expect(b.system[2]).not.toEqual(a.system[2]);
  });

  it("on the afk registry the cached block is far over the models' 512-token caching minimum", () => {
    const { chat } = afkChat();
    const p = buildSystemParts({ ...context(), help: helpByCommand(chat.helpText(), chat.prefix), settings: SETTING_KEYS.map((k) => `${k} ${formatSettingValue(k, SETTING_DEFS[k].default)}`).join(', '), sender: 'Steve' });
    const r = anthropicRequest('claude-haiku-5-5', 2048, { system: systemText(p), parts: p, user: 'request from Steve: walk home', schema: planJsonSchema() });
    const [fixed, settings, live] = r.system.map((b) => b.text.length);
    console.log(`system blocks: fixed ${fixed}, settings ${settings}, live ${live} characters`);
    expect(fixed!).toBeGreaterThan(4 * 512 * 4); // about 4 characters a token: well over the minimum
    expect(live!).toBeLessThan(400);
  });

  it('a caller with one string: the whole prompt in one cached block', () => {
    const r = anthropicRequest('m', 1000, { system: 'sys', user: 'u', schema: { type: 'object' } });
    expect(r.system).toHaveLength(1);
    expect(r.system[0]!.text.startsWith('sys\n\nThe answer is one JSON object')).toBe(true);
    expect(r.system[0]!.cache_control).toEqual({ type: 'ephemeral' });
  });

  it('logs the usage the API reports, never the text', async () => {
    const { log, lines } = recLog();
    const p = provider({ fetch: fakeFetch(200, ok(PLAN)), log });
    await p.complete(REQ);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^nl: claude-haiku-5-5 usage: input 61, cache read 5120, cache write 0, output 42, stop end_turn \(\d+ ms\)$/);
    expect(p.lastUsage).toEqual({ input: 61, output: 42, cacheRead: 5120, cacheWrite: 0 });
  });
});

describe('Claude API provider: the answer', () => {
  it('a ```json fence around the answer is taken off; other text is left for the plan schema', () => {
    expect(unfence('```json\n{"steps":[]}\n```')).toBe('{"steps":[]}');
    expect(unfence('```\n{"a":1}```')).toBe('{"a":1}');
    expect(unfence(' {"a":1} ')).toBe('{"a":1}');
    expect(unfence('Sure! {"a":1}')).toBe('Sure! {"a":1}');
  });

  it('a valid plan becomes the plan line, and nothing runs before !yes', async () => {
    const { chat, fe } = makeFrontEnd([], { provider: provider({ fetch: fakeFetch(200, ok(`\`\`\`json\n${PLAN}\n\`\`\``)) }) });
    standardCommands(chat);
    const r = await fe.request('walk home then guard', { line: consoleLine('!do walk home then guard'), sender: 'console' });
    expect(r?.kind).toBe('plan');
    expect(chat.said).toEqual(['plan: goto home, then guard on (!yes to run, !no to drop)']);
    expect(chat.handled).toEqual([]);
    expect(fe.waiting).toBeDefined();
  });

  it('an answer step is said and runs nothing', async () => {
    const answer = '{"steps":[{"command":"answer","text":"I come, follow, guard and get things; !help lists the commands."}]}';
    const { chat, fe } = makeFrontEnd([], { provider: provider({ fetch: fakeFetch(200, ok(answer)) }) });
    standardCommands(chat);
    await fe.request('what can you do', { line: consoleLine('!do what can you do'), sender: 'console' });
    expect(chat.said).toEqual(['I come, follow, guard and get things; !help lists the commands.']);
    expect(chat.handled).toEqual([]);
  });

  it('an invalid plan (prose, a made-up command, an extra field) is refused with a plain line', async () => {
    for (const text of ['Sure, I will walk home.', '{"steps":[{"command":"teleport","to":"home"}]}', '{"steps":[{"command":"goto","waypoint":"home","fast":true}]}']) {
      const { chat, fe } = makeFrontEnd([], { provider: provider({ fetch: fakeFetch(200, ok(text)) }) });
      standardCommands(chat);
      expect(await fe.request('walk home', { line: consoleLine('!do walk home'), sender: 'console' })).toBeUndefined();
      expect(chat.said).toHaveLength(1);
      expect(chat.said[0]).toMatch(/^I could not make a plan of that \(.+\); the ! commands work as usual \(!help\)$/);
      expect(chat.handled).toEqual([]);
      expect(fe.waiting).toBeUndefined();
    }
  });
});

describe('Claude API provider: errors', () => {
  const cases: [string, typeof fetch, string][] = [
    ['401', fakeFetch(401, apiError('authentication_error', 'invalid x-api-key')), 'the Claude API refused the key: check ANTHROPIC_API_KEY'],
    ['402', fakeFetch(402, apiError('billing_error', 'payment required')), 'the Claude API refused the call over billing: check the plan and payment in the Claude Console'],
    ['403', fakeFetch(403, apiError('permission_error', 'not allowed')), "the Claude API key may not use this: check the key's workspace in the Claude Console, or nl.model"],
    ['404', fakeFetch(404, apiError('not_found_error', 'model: claude-haiku-5-5')), 'the Claude API does not know the model "claude-haiku-5-5": check nl.model in config.json'],
    ['400', fakeFetch(400, apiError('invalid_request_error', 'Your credit balance is too low to access the Anthropic API.')), 'the Claude API refused the request: Your credit balance is too low to access the Anthropic API.'],
    ['429', fakeFetch(429, apiError('rate_limit_error', 'Number of requests has exceeded your rate limit'), [], { 'retry-after': '17' }), 'the Claude API is limiting calls with this key: try again in 17 s'],
    ['429 spend', fakeFetch(429, apiError('rate_limit_error', 'You have reached your specified API usage limits.', { error_code: 'enforced_spend_limit_reached' })), 'the Claude API spend limit is reached: it resets with the month, or raise it in the Claude Console; the ! commands work as usual'],
    ['529', fakeFetch(529, apiError('overloaded_error', 'Overloaded')), 'the Claude API is overloaded: try again in a minute'],
    ['500', fakeFetch(500, apiError('api_error', 'Internal server error')), 'the Claude API had an error (HTTP 500): try again in a minute'],
    ['502 not JSON', fakeFetch(502, '<html>Bad Gateway</html>'), 'the Claude API had an error (HTTP 502): try again in a minute'],
    ['network', () => Promise.reject(new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND api.anthropic.com') })), "cannot reach the Claude API (getaddrinfo ENOTFOUND api.anthropic.com): check this machine's internet connection"],
    ['timeout', () => Promise.reject(new DOMException('signal timed out', 'TimeoutError')), 'the Claude API did not answer within 30 s: try again, or raise nl.timeoutMs'],
    ['refusal', fakeFetch(200, ok('', { stop_reason: 'refusal', content: [] })), 'the Claude API declined that request: say it another way, or use the ! commands (!help)'],
    ['cut off', fakeFetch(200, ok('{"steps":[{"comm', { stop_reason: 'max_tokens' })), 'the Claude API answer was cut off at 2048 tokens: raise nl.maxTokens in config.json'],
    ['no text', fakeFetch(200, ok('', { content: [{ type: 'thinking', thinking: '' }] })), 'the Claude API gave no answer text: try again'],
    ['odd shape', fakeFetch(200, { hello: 1 }), 'the Claude API answered in a shape this bot does not know: try again'],
  ];

  it.each(cases)('%s: one plain chat line, and nothing runs', async (_name, f, line) => {
    await expect(provider({ fetch: f }).complete(REQ)).rejects.toThrow(new NlProviderError(line, { plain: true }));
    const { chat, fe } = makeFrontEnd([], { provider: provider({ fetch: f }) });
    standardCommands(chat);
    await fe.request('walk home', { line: consoleLine('!do walk home'), sender: 'console' });
    expect(chat.said).toEqual([line]);
    expect(chat.handled).toEqual([]);
    expect(fe.waiting).toBeUndefined();
  });

  it('a key from the file is named as the file; a missing or refused key sends nothing', async () => {
    const seen: Seen[] = [];
    const f = fakeFetch(401, apiError('authentication_error', 'invalid x-api-key'), seen);
    await expect(provider({ fetch: f, key: () => ({ state: 'set', key: KEY, source: 'file' }) }).complete(REQ)).rejects.toThrow(`the Claude API refused the key: check ${ANTHROPIC_KEY_FILE}`);
    seen.length = 0;
    await expect(provider({ fetch: f, key: () => ({ state: 'unset' }) }).complete(REQ)).rejects.toThrow('the Claude API key is not set: put it in env ANTHROPIC_API_KEY or in anthropic-api.key next to config.json');
    await expect(provider({ fetch: f, key: () => ({ state: 'refused', source: 'file', why: 'empty' }) }).complete(REQ)).rejects.toThrow('the Claude API key in anthropic-api.key is refused (empty): put the key from the Claude Console there');
    expect(seen).toEqual([]);
  });
});

describe('Claude API provider: rate', () => {
  it('one call in flight at most; the next one waits out the gap', async () => {
    let release: (() => void) | undefined;
    let calls = 0;
    const slow: typeof fetch = () => {
      calls++;
      return new Promise((res) => {
        release = () => res(new Response(JSON.stringify(ok(PLAN)), { status: 200 }));
      });
    };
    let t = 1000;
    const waits: number[] = [];
    const p = provider({ fetch: slow, minGapMs: 2000, now: () => t, sleep: (ms) => {
      waits.push(ms);
      t += ms;
      return Promise.resolve();
    } });
    const first = p.complete(REQ);
    await new Promise((r) => setTimeout(r, 5));
    await expect(p.complete(REQ)).rejects.toThrow('still waiting for the last answer from the Claude API');
    expect(calls).toBe(1);
    t += 500;
    release!();
    expect(await first).toBe(PLAN);
    const second = p.complete(REQ);
    await new Promise((r) => setTimeout(r, 5));
    release!();
    expect(await second).toBe(PLAN);
    expect(calls).toBe(2);
    expect(waits).toEqual([1500]);
  });
});

describe('Claude API key', () => {
  const read = (files: Record<string, string>) => (f: string) => files[f.replace(/\\/g, '/')];

  it('the environment wins over the file; the file gives its first line that is not blank or a comment', () => {
    expect(loadApiKey({ env: { ANTHROPIC_API_KEY: ` ${KEY} ` }, configDir: '/c', read: read({ '/c/anthropic-api.key': 'sk-ant-other-xxxxxxxxxxxxxxxxxxxxxxxx' }) })).toEqual({ state: 'set', key: KEY, source: 'env' });
    expect(loadApiKey({ env: {}, configDir: '/c', read: read({ '/c/anthropic-api.key': `# my key\n\n${KEY}\n` }) })).toEqual({ state: 'set', key: KEY, source: 'file' });
    expect(loadApiKey({ env: {}, configDir: '/c', read: read({}) })).toEqual({ state: 'unset' });
    expect(loadApiKey({ env: {}, configDir: undefined, read: read({ '/c/anthropic-api.key': KEY }) })).toEqual({ state: 'unset' });
    expect(loadApiKey({ env: { ANTHROPIC_API_KEY: 'hello' }, configDir: undefined })).toEqual({ state: 'refused', source: 'env', why: 'not the shape of a Claude API key, which starts with sk-ant-' });
    expect(loadApiKey({ env: {}, configDir: '/c', read: () => { throw new Error('EACCES'); } })).toEqual({ state: 'refused', source: 'file', why: 'the file cannot be read' });
  });

  it('what any output says of it, and the scrub', () => {
    expect(keyText(setKey())).toBe('set (ANTHROPIC_API_KEY)');
    expect(keyText({ state: 'unset' })).toBe('not set');
    expect(keyText({ state: 'refused', source: 'file', why: 'empty' })).toBe('refused (anthropic-api.key: empty)');
    expect(scrubKey(`bad key ${KEY}!`, KEY)).toBe('bad key ***!');
    expect(scrubKey('x-api-key sk-ant-api03-zzzzzzzz is wrong')).toBe('x-api-key sk-ant-*** is wrong');
  });

  it('never in a log line, a chat line or an error, whatever the API or the network echo', async () => {
    const { log, lines } = recLog();
    const echoes: typeof fetch[] = [
      fakeFetch(200, ok(PLAN)),
      fakeFetch(400, apiError('invalid_request_error', `x-api-key ${KEY} is malformed`)),
      fakeFetch(401, apiError('authentication_error', `invalid x-api-key: ${KEY}`)),
      fakeFetch(429, apiError('rate_limit_error', `limit for ${KEY.slice(0, 30)}`)),
      () => Promise.reject(new TypeError('fetch failed', { cause: new Error(`proxy refused ${KEY}`) })),
      fakeFetch(200, ok('not json')),
    ];
    const said: string[] = [];
    for (const f of echoes) {
      const { chat, fe } = makeFrontEnd([], { provider: provider({ fetch: f, log }), log });
      standardCommands(chat);
      await fe.request('walk home', { line: consoleLine('!do walk home'), sender: 'console' });
      said.push(...chat.said);
      await provider({ fetch: f, log }).complete(REQ).catch((e: unknown) => said.push(String(e)));
    }
    expect(lines.length).toBeGreaterThan(5);
    for (const l of [...lines, ...said]) {
      expect(l).not.toContain(KEY);
      expect(l).not.toContain(KEY.slice(0, 30));
    }
  });
});

describe('the nl config block for the Claude API', () => {
  it('defaults to the cheapest model, a 30 s wait and 2048 tokens; Sonnet is a config change', () => {
    expect(resolveNlConfig({ provider: 'anthropic' })).toEqual({ provider: 'anthropic', url: 'http://127.0.0.1:11434', model: 'claude-haiku-5-5', timeoutMs: 30_000, maxTokens: 2048 });
    expect(resolveNlConfig({ provider: 'anthropic', model: 'claude-sonnet-5-5', maxTokens: 4096, timeoutMs: 60_000 })).toMatchObject({ model: 'claude-sonnet-5-5', maxTokens: 4096, timeoutMs: 60_000 });
    expect(NlConfigSchema.safeParse({ provider: 'anthropic', maxTokens: 10 }).success).toBe(false);
    expect(NlConfigSchema.safeParse({ provider: 'anthropic', apiKey: KEY }).success).toBe(false); // the key never goes in config.json
  });
});
