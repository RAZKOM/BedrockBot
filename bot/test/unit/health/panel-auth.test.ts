// the control panel's sign-in check (decision 0155), rate limit, bind plan and log ring (docs/panel.md).
import { describe, expect, it } from 'vitest';
import { checkRequest, isLoopbackHostHeader, isLoopbackInterface, parseCookies, RateLimiter, tokenEquals, type AuthOptions, type AuthRequest } from '../../../src/health/panel/auth.ts';
import { DeviceBook } from '../../../src/health/panel/devices.ts';
import { panelLine, panelUrls, planPanel } from '../../../src/health/panel/index.ts';
import { LogRing, redact } from '../../../src/health/panel/logRing.ts';

const TOKEN = 'Abcdefghijklmnopqrstuvwx';
const req = (p: Partial<AuthRequest> & { headers?: AuthRequest['headers'] } = {}): AuthRequest => ({ method: 'GET', url: '/api/state', ...p, headers: { host: '192.168.1.20:9464', ...p.headers } });

describe('panel sign-in check (decision 0155)', () => {
  const book = (): DeviceBook => new DeviceBook({ roleOf: (sub) => (sub.kind === 'player' && sub.name === 'Alex' ? 'member' : 'owner') });
  const o = (b?: DeviceBook): AuthOptions => ({ token: TOKEN, ...(b ? { book: b } : {}) });

  it('nothing signed in: 401 for every path but the sign-in page\'s own', () => {
    expect(checkRequest(req(), o())).toEqual({ ok: false, status: 401, reason: 'sign in first (the page at / shows how)' });
    expect(checkRequest(req({ url: '/api/stream' }), o())).toMatchObject({ ok: false, status: 401 });
    expect(checkRequest(req({ url: '/metrics' }), o())).toMatchObject({ ok: false, status: 401 });
    for (const path of ['/api/me', '/api/login/start', '/api/login/discord', '/api/login/finish']) expect(checkRequest(req({ url: path }), o())).toEqual({ ok: true });
    expect(checkRequest(req({ url: '/api/devices' }), o())).toMatchObject({ ok: false, status: 401 });
  });

  it('wrong token: 401 (bearer, query); a wrong old cookie is cleared and signs nothing in', () => {
    expect(checkRequest(req({ headers: { authorization: 'Bearer nope' } }), o())).toMatchObject({ ok: false, status: 401 });
    expect(checkRequest(req({ headers: { authorization: `Basic ${TOKEN}` } }), o())).toMatchObject({ ok: false, status: 401 });
    expect(checkRequest(req({ url: '/?token=nope' }), o())).toMatchObject({ ok: false, status: 401 });
    expect(checkRequest(req({ headers: { cookie: 'bbpanel=nope' } }), o())).toMatchObject({ ok: false, status: 401, setCookie: ['bbpanel=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'] });
    expect(checkRequest(req({ headers: { authorization: `Bearer ${TOKEN}x` } }), o())).toMatchObject({ ok: false, status: 401 });
  });

  it('the token as recovery: a Bearer is an owner; ?token= signs the browser in as an owner\'s device and redirects', () => {
    expect(checkRequest(req({ headers: { authorization: `Bearer ${TOKEN}` } }), o())).toEqual({ ok: true, who: { role: 'owner', name: 'token' } });
    expect(checkRequest(req({ headers: { authorization: `bearer   ${TOKEN}` } }), o())).toMatchObject({ ok: true, who: { role: 'owner' } });
    const b = book();
    const v = checkRequest(req({ url: `/?token=${TOKEN}&x=1`, headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/120' } }), o(b));
    expect(v).toMatchObject({ ok: true, redirect: '/?x=1', who: { role: 'owner', name: 'chrome-windows' } });
    const set = (v as { setCookie: string[] }).setCookie[0]!;
    expect(set).toMatch(/^bbdev=[\w-]{43}; HttpOnly; SameSite=Strict; Path=\/; Max-Age=7776000$/);
    expect(set).not.toContain(TOKEN); // never the token in a cookie
    const secret = /^bbdev=([^;]+)/.exec(set)![1]!;
    expect(checkRequest(req({ headers: { cookie: `other=1; bbdev=${secret}` } }), o(b))).toMatchObject({ ok: true, who: { role: 'owner', name: 'chrome-windows' } });
    expect(parseCookies(`a=1; bbpanel=${TOKEN}; a=2`)).toEqual({ a: '1', bbpanel: TOKEN });
  });

  it('the old token cookie becomes a device once, on a page load, and is cleared', () => {
    const b = book();
    // an API call first (the page's poll): an owner, nothing made, nothing cleared
    expect(checkRequest(req({ headers: { cookie: `bbpanel=${TOKEN}` } }), o(b))).toEqual({ ok: true, who: { role: 'owner', name: 'token' } });
    expect(b.list()).toHaveLength(0);
    const v = checkRequest(req({ url: '/', headers: { cookie: `bbpanel=${TOKEN}` } }), o(b));
    expect(v).toMatchObject({ ok: true, who: { role: 'owner' } });
    const set = (v as { setCookie: string[] }).setCookie;
    expect(set).toHaveLength(2);
    expect(set[0]).toBe('bbpanel=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    expect(set[1]).toMatch(/^bbdev=/);
    expect(b.list()).toHaveLength(1);
  });

  it('the scripts\' route: with panelTokenLogin on, a Bearer is an owner on every path, POST /api/cmd included, and makes no device', () => {
    const b = book();
    const bearer = { authorization: `Bearer ${TOKEN}` };
    const post = (url: string, headers: Record<string, string> = {}): AuthRequest => req({ method: 'POST', url, headers: { 'content-type': 'application/json', ...headers } });
    for (const r of [post('/api/cmd', bearer), post('/api/devices/approve', bearer), post('/api/devices/revoke', bearer)]) expect(checkRequest(r, o(b)), r.url).toEqual({ ok: true, who: { role: 'owner', name: 'token' } });
    for (const url of ['/api/state', '/api/jobs', '/api/stream', '/api/map/meta', '/api/devices', '/api/timeline', '/metrics', '/map', '/']) {
      expect(checkRequest(req({ url, headers: bearer }), o(b)), url).toEqual({ ok: true, who: { role: 'owner', name: 'token' } });
    }
    // the token in an API call's query: taken as a Bearer (no redirect, no device), as `curl .../api/state?token=` did
    expect(checkRequest(post(`/api/cmd?token=${TOKEN}`), o(b))).toEqual({ ok: true, who: { role: 'owner', name: 'token' } });
    expect(checkRequest(req({ url: `/api/state?token=${TOKEN}` }), o(b))).toEqual({ ok: true, who: { role: 'owner', name: 'token' } });
    expect(b.list()).toHaveLength(0);
    // a wrong token on the same route: 401
    expect(checkRequest(post('/api/cmd', { authorization: 'Bearer wrong' }), o(b))).toMatchObject({ ok: false, status: 401 });
  });

  it('panelTokenLogin off: the token signs nothing in, a device still does', () => {
    const b = book();
    const d = b.tokenDevice('192.168.1.5', 'curl/8');
    const off = { ...o(b), tokenLogin: false };
    const v = checkRequest(req({ headers: { authorization: `Bearer ${TOKEN}` } }), off);
    expect(v).toMatchObject({ ok: false, status: 401 });
    expect((v as { reason: string }).reason).toContain('off');
    expect(checkRequest(req({ url: `/?token=${TOKEN}` }), off)).toMatchObject({ ok: false, status: 401 });
    expect(checkRequest(req({ headers: { cookie: `bbpanel=${TOKEN}` } }), off)).toMatchObject({ ok: false, status: 401 });
    expect(checkRequest(req({ headers: { cookie: `bbdev=${d.secret}` } }), off)).toMatchObject({ ok: true, who: { role: 'owner' } });
    // no token at all: the same
    expect(checkRequest(req({ headers: { authorization: `Bearer ${TOKEN}` } }), { book: b })).toMatchObject({ ok: false, status: 401 });
  });

  it('a revoked or unknown device cookie is cleared and signs nothing in', () => {
    const b = book();
    const d = b.tokenDevice('', undefined);
    b.revoke(d.device.name);
    expect(checkRequest(req({ headers: { cookie: `bbdev=${d.secret}` } }), o(b))).toMatchObject({ ok: false, status: 401, setCookie: ['bbdev=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'] });
    expect(checkRequest(req({ headers: { cookie: 'bbdev=madeup' } }), o(b))).toMatchObject({ ok: false, status: 401 });
  });

  it('served on the loopback: only loopback Host headers pass (no DNS rebinding)', () => {
    const lo = { ...o(), loopback: true };
    const bearer = { authorization: `Bearer ${TOKEN}` };
    expect(checkRequest(req({ headers: { host: '127.0.0.1:9464', ...bearer } }), lo)).toMatchObject({ ok: true });
    expect(checkRequest(req({ headers: { host: 'localhost:9464', ...bearer } }), lo)).toMatchObject({ ok: true });
    expect(checkRequest(req({ headers: { host: 'evil.example:9464', ...bearer } }), lo)).toMatchObject({ ok: false, status: 403 });
    expect(checkRequest(req({ url: '/api/login/start', method: 'POST', headers: { host: 'evil.example:9464', 'content-type': 'application/json' } }), lo)).toMatchObject({ ok: false, status: 403 });
    expect(isLoopbackHostHeader('[::1]:9464')).toBe(true);
    expect(isLoopbackHostHeader(undefined)).toBe(false);
  });

  it('POST needs application/json and a same-origin Origin', () => {
    const post = (headers: AuthRequest['headers']) => checkRequest(req({ method: 'POST', url: '/api/cmd', headers: { authorization: `Bearer ${TOKEN}`, ...headers } }), o());
    expect(post({ 'content-type': 'application/json' })).toMatchObject({ ok: true });
    expect(post({ 'content-type': 'application/json; charset=utf-8', origin: 'http://192.168.1.20:9464' })).toMatchObject({ ok: true });
    expect(post({ 'content-type': 'text/plain' })).toMatchObject({ ok: false, status: 403 });
    expect(post({ 'content-type': 'application/json', origin: 'http://evil.example' })).toMatchObject({ ok: false, status: 403 });
    expect(post({ 'content-type': 'application/json', origin: 'null' })).toMatchObject({ ok: false, status: 403 });
    // the same host behind an HTTPS front (tailscale serve) sends an https Origin
    expect(post({ 'content-type': 'application/json', host: 'bot.example.ts.net', origin: 'https://bot.example.ts.net' })).toMatchObject({ ok: true });
    expect(post({ 'content-type': 'application/json', host: 'bot.example.ts.net', origin: 'https://evil.example' })).toMatchObject({ ok: false, status: 403 });
    // the sign-in POSTs too
    expect(checkRequest(req({ method: 'POST', url: '/api/login/start', headers: { 'content-type': 'text/plain' } }), o())).toMatchObject({ ok: false, status: 403 });
  });

  it('tokenEquals is exact', () => {
    expect(tokenEquals(TOKEN, TOKEN)).toBe(true);
    expect(tokenEquals(TOKEN.toLowerCase(), TOKEN)).toBe(false);
    expect(tokenEquals(undefined, TOKEN)).toBe(false);
    expect(tokenEquals('', TOKEN)).toBe(false);
  });
});

describe('panel rate limit', () => {
  it('5 per second, sliding', () => {
    let t = 1000;
    const rl = new RateLimiter(5, 1000, () => t);
    expect([1, 2, 3, 4, 5, 6].map(() => rl.take())).toEqual([true, true, true, true, true, false]);
    t += 999;
    expect(rl.take()).toBe(false);
    t += 500;
    expect([1, 2, 3, 4, 5, 6].map(() => rl.take())).toEqual([true, true, true, true, true, false]);
    t += 999;
    expect(rl.take()).toBe(false);
  });
});

describe('panel bind plan', () => {
  const panel = (p: Partial<{ host: string; port: number; token: string }>) => ({ host: '127.0.0.1', port: undefined, token: undefined, ...p });

  it('off without any port; shared on the health port; separate on its own port', () => {
    expect(planPanel(undefined, panel({}))).toMatchObject({ mode: 'off', port: undefined });
    expect(planPanel(9464, panel({}))).toEqual({ mode: 'shared', host: '127.0.0.1', port: 9464, token: undefined });
    expect(planPanel(9464, panel({ port: 9464 }))).toMatchObject({ mode: 'shared' });
    expect(planPanel(9464, panel({ port: 9466, host: '0.0.0.0', token: TOKEN }))).toEqual({ mode: 'separate', host: '0.0.0.0', port: 9466, token: TOKEN });
    expect(planPanel(undefined, panel({ port: 9466 }))).toMatchObject({ mode: 'separate', port: 9466 });
  });

  it('serves a LAN interface without a token too: every request needs a signed-in device (decision 0155)', () => {
    const p = planPanel(9464, panel({ host: '0.0.0.0' }));
    expect(p.host).toBe('0.0.0.0');
    expect(isLoopbackInterface('127.0.0.1')).toBe(true);
    expect(isLoopbackInterface('192.168.1.2')).toBe(false);
  });

  it('URLs: every LAN IPv4 address for 0.0.0.0, the host otherwise', () => {
    const ifaces = {
      lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
      en0: [
        { address: '192.168.1.20', family: 'IPv4', internal: false },
        { address: 'fe80::1', family: 'IPv6', internal: false },
      ],
    } as unknown as Parameters<typeof panelUrls>[2];
    expect(panelUrls('0.0.0.0', 9464, ifaces)).toEqual(['http://192.168.1.20:9464/', 'http://127.0.0.1:9464/']);
    expect(panelUrls('127.0.0.1', 9464, ifaces)).toEqual(['http://127.0.0.1:9464/']);
  });

  it('commands run as the first owner name, else xuid, else the console', () => {
    expect(panelLine({ names: ['Steve', 'Alex'], xuids: ['1'], allowConsole: true }, '!pos')).toMatchObject({ type: 'chat', source: 'Steve', body: '!pos', xuid: '' });
    expect(panelLine({ names: [], xuids: ['253'], allowConsole: false }, '!pos')).toMatchObject({ type: 'chat', source: 'panel', xuid: '253' });
    expect(panelLine({ names: [], xuids: [], allowConsole: true }, '!pos')).toMatchObject({ type: 'announcement', source: 'Server', body: '!pos' });
    expect(panelLine({ names: [], xuids: [], allowConsole: false }, '!pos')).toBeUndefined();
  });
});

describe('panel log ring', () => {
  it('keeps complete lines, joins partial writes, drops the oldest', () => {
    const r = new LogRing(3);
    r.push('a\nb');
    expect(r.tail()).toEqual(['a']);
    r.push('c\n\nd\ne\n');
    expect(r.tail()).toEqual(['bc', 'd', 'e']);
    expect(r.tail(2)).toEqual(['d', 'e']);
    expect(r.total).toBe(4);
  });

  it('taps console.error-like targets without changing what they write, and untaps', () => {
    const written: unknown[][] = [];
    const target = { error: (...a: unknown[]) => void written.push(a) };
    const r = new LogRing();
    const untap = r.tap(target);
    target.error('one');
    target.error('two %d', 2, { a: 1 });
    untap();
    target.error('three');
    expect(written).toEqual([['one'], ['two %d', 2, { a: 1 }], ['three']]);
    expect(r.tail()).toEqual(['one', 'two 2 { a: 1 }']);
  });

  it('redacts tokens and sign-in codes', () => {
    expect(redact('GET /?token=abc123 ok')).toBe('GET /?token=*** ok');
    expect(redact('Authorization: Bearer abc.def')).toBe('Authorization: Bearer ***');
    expect(redact('To sign in, use a web browser to open the page and enter the code ABCD-1234 to authenticate')).toContain('enter the code ***');
    expect(redact('"token": "xyz"')).toBe('"token": "***"');
    expect(redact('walking to home 1 2 3')).toBe('walking to home 1 2 3');
    // a whole Discord id (17 to 20 digits) by its last 4: every signed-in member reads the panel's log; a XUID (16) stays
    expect(redact('discord: !pos (as Steve, an owner, from 123456789012345678)')).toBe('discord: !pos (as Steve, an owner, from ...5678)');
    expect(redact('xuid 2535412345678901 at 1761753600000')).toBe('xuid 2535412345678901 at 1761753600000');
  });
});
