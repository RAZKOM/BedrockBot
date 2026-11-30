// LAN control panel (docs/panel.md "Sign-in", decision 0155): who may use the panel, checked on every request (the
// stream too), and the sign-in routes. The panel sends any command, the owner's slash commands included, so anyone who
// can merely reach the port gets the sign-in page and nothing else.
//
//   Cookie: bbdev=<secret>               a signed-in device (panel/devices.ts): its role now, 90 days from the sign-in
//   (none)                               the sign-in page at `/`, GET /api/me (401), POST /api/login/* ; /healthz
//   Authorization: Bearer <token>        the scripts' route and the recovery, while panelTokenLogin is on: an owner on
//                                        every path (scripts, curl, the e2e); it never makes a device
//   ?token=<token>                       the same: a page load (a GET outside /api/) signs this browser in as an
//                                        owner's device and is redirected to the same URL without the token; an API
//                                        call with it is taken as a Bearer
//   Cookie: bbpanel=<token>              the old token cookie: turned into a device the same way, then cleared
//
// Bound to the loopback, the Host header must name the loopback too (no DNS rebinding from a web page). POST requests
// also need `content-type: application/json` and, when the browser sends an Origin, one that matches the Host: a
// cross-site page cannot send that without a CORS preflight, which the server never answers.
//
// The sign-in routes (signInRoutes):
//   GET  /api/me                 { role, name, device } or 401 { error, pending }; a pending page that was confirmed
//                                gets its device cookie here
//   POST /api/login/start        { code, expiresAt }; sets the pending cookie (this browser alone can use the code)
//   POST /api/login/discord      { user } -> a code by Discord direct message to a user of discordUsers
//   POST /api/login/finish       { code } -> the device (the Discord code)
//   GET  /api/devices            { devices: [{ id, name, label, player, role, by, address, createdAt, expiresAt,
//                                lastSeen, current? }] } (an owner: all; a member: their own); `id` is the name
//   POST /api/devices/approve    { code } -> what it would sign in (`message`); the same { code } again from the same
//                                device within 2 min, or { code, confirm: true, role? } -> signed in
//   POST /api/devices/revoke     { id } or { name } -> signed out (an owner: any; a member: their own)
//   GET  /api/discord/people     { people: [{ id, name, role, player }], why? } (an owner's: Access's Discord list, decision 0158)
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isRole, lowerRole, roleAllows, type Role } from '../../chat/roles.ts';
import { addressText, agoText, CODE_MS, CONFIRM_MS, DEVICE_COOKIE, DEVICE_MS, PENDING_COOKIE, type DeviceBook, type DeviceRecord, type PendingDevice, type SignedIn, type Subject } from './devices.ts';

/** The old token cookie (read once more, then cleared). */
export const PANEL_COOKIE = 'bbpanel';

const digest = (s: string): Buffer => createHash('sha256').update(s).digest();

/** Constant-time comparison (both sides hashed first, so lengths never leak through timing). */
export function tokenEquals(given: string | undefined, token: string): boolean {
  if (given === undefined) return false;
  return timingSafeEqual(digest(given), digest(token));
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k && !(k in out)) out[k] = v;
  }
  return out;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/** `127.0.0.1:9464` -> true; `evil.example:9464` -> false. */
export function isLoopbackHostHeader(host: string | undefined): boolean {
  if (!host) return false;
  const name = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0]!;
  return LOOPBACK_HOSTS.has(name.toLowerCase()) || /^127\.\d+\.\d+\.\d+$/.test(name);
}

/** True for an interface that is the loopback (127.x, ::1, localhost). */
export function isLoopbackInterface(host: string): boolean {
  return host === 'localhost' || host === '::1' || /^127\.\d+\.\d+\.\d+$/.test(host);
}

/** A cookie that lives `maxAgeS` (0: cleared). HttpOnly, SameSite=Strict: no page script reads it, no other site sends it. */
export function cookie(name: string, value: string, maxAgeS: number): string {
  return `${name}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeS}`;
}

/** Who sent a request: a signed-in device, or the config token (recovery). */
export interface PanelPrincipal {
  role: Role;
  /** The device's name, or `token`. */
  name: string;
  device?: DeviceRecord;
  /** The player the panel's commands run as (a device a player signed in), else the first owner. */
  player?: string;
}

/** Paths a browser that is not signed in may use: the sign-in page's own. */
export const OPEN_PATHS: ReadonlySet<string> = new Set(['/api/me', '/api/login/start', '/api/login/discord', '/api/login/finish']);

export interface AuthRequest {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
}

export interface AuthOptions {
  /** The config token (panel.token or BEDROCKBOT_PANEL_TOKEN), if any. */
  token?: string | undefined;
  /** The panelTokenLogin setting: the token signs in (default on). */
  tokenLogin?: boolean;
  /** Served on the loopback only: the Host header must name it. */
  loopback?: boolean;
  /** The devices; absent: only the token. */
  book?: DeviceBook;
  /** The request's address (a device made from `?token=`). */
  address?: string;
}

export type AuthVerdict =
  | { ok: true; who?: PanelPrincipal; setCookie?: string[]; redirect?: string }
  | { ok: false; status: 401 | 403; reason: string; setCookie?: string[] };

function header(req: AuthRequest, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
}

/** The principal of a signed-in device. */
export function devicePrincipal(s: SignedIn): PanelPrincipal {
  return { role: s.role, name: s.device.name, device: s.device, ...(s.device.subject.kind === 'player' ? { player: s.device.subject.name } : {}) };
}

/**
 * Decide one request (unit-tested). `who` undefined on an ok verdict: not signed in, only an OPEN_PATHS path. A right
 * `?token=` or old token cookie signs the browser in as a device (the only side effect).
 */
export function checkRequest(req: AuthRequest, o: AuthOptions = {}): AuthVerdict {
  const method = req.method.toUpperCase();
  const url = new URL(req.url, 'http://panel');
  const path = url.pathname;
  if (method === 'POST') {
    const ct = (header(req, 'content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    if (ct !== 'application/json') return { ok: false, status: 403, reason: 'POST needs content-type application/json' };
    const origin = header(req, 'origin');
    const host = header(req, 'host');
    // `https://<Host>` too (the same host behind any HTTPS front that keeps the Host header, docs/away.md "A secure page")
    if (origin !== undefined && origin !== 'null' && host !== undefined && origin.toLowerCase() !== `http://${host.toLowerCase()}` && origin.toLowerCase() !== `https://${host.toLowerCase()}`) {
      return { ok: false, status: 403, reason: 'cross-origin request' };
    }
    if (origin === 'null') return { ok: false, status: 403, reason: 'cross-origin request' };
  }
  if (o.loopback && !isLoopbackHostHeader(header(req, 'host'))) return { ok: false, status: 403, reason: 'this panel serves this machine only: use http://127.0.0.1:<port>/' };
  const token = o.token;
  const tokenOn = token !== undefined && o.tokenLogin !== false;
  const cookies = parseCookies(header(req, 'cookie'));
  const setCookie: string[] = [];
  // a browser opening a page: only then does the token make a device (a script's calls never fill the devices file)
  const pageLoad = method === 'GET' && !path.startsWith('/api/');
  const tokenWho: PanelPrincipal = { role: 'owner', name: 'token' };
  // the config token (recovery, and the scripts' route): a script's Bearer, the old `?token=` link, the old token cookie
  const auth = header(req, 'authorization');
  if (auth !== undefined) {
    const m = /^Bearer\s+(\S+)$/i.exec(auth.trim());
    if (!tokenOn) return { ok: false, status: 401, reason: token === undefined ? 'no token is set: sign in on the page' : 'the token sign-in is off (panelTokenLogin): sign in on the page' };
    return m && tokenEquals(m[1], token) ? { ok: true, who: tokenWho } : { ok: false, status: 401, reason: 'wrong token' };
  }
  const q = url.searchParams.get('token');
  if (q !== null) {
    if (!tokenOn || !tokenEquals(q, token)) return { ok: false, status: 401, reason: tokenOn ? 'wrong token' : 'the token sign-in is off: sign in on the page' };
    if (!pageLoad) return { ok: true, who: tokenWho }; // an API call with the token in its query: as a Bearer
    url.searchParams.delete('token');
    const d = o.book?.tokenDevice(o.address ?? '', header(req, 'user-agent'));
    if (d) setCookie.push(cookie(DEVICE_COOKIE, d.secret, Math.floor(DEVICE_MS / 1000)));
    const who: PanelPrincipal = d ? { role: 'owner', name: d.device.name, device: d.device } : tokenWho;
    return { ok: true, who, setCookie, redirect: `${url.pathname}${url.search}` };
  }
  const old = cookies[PANEL_COOKIE];
  if (old !== undefined && tokenOn && tokenEquals(old, token) && !cookies[DEVICE_COOKIE] && !pageLoad) return { ok: true, who: tokenWho };
  if (old !== undefined) {
    setCookie.push(cookie(PANEL_COOKIE, '', 0)); // the token never stays in a cookie
    if (tokenOn && tokenEquals(old, token) && !cookies[DEVICE_COOKIE]) {
      const d = o.book?.tokenDevice(o.address ?? '', header(req, 'user-agent'));
      if (d) setCookie.push(cookie(DEVICE_COOKIE, d.secret, Math.floor(DEVICE_MS / 1000)));
      return { ok: true, who: d ? { role: 'owner', name: d.device.name, device: d.device } : tokenWho, setCookie };
    }
  }
  // a signed-in device
  const dev = cookies[DEVICE_COOKIE];
  if (dev !== undefined) {
    const s = o.book?.device(dev);
    if (s) return { ok: true, who: devicePrincipal(s), ...(setCookie.length ? { setCookie } : {}) };
    setCookie.push(cookie(DEVICE_COOKIE, '', 0)); // signed out, expired, or its role fell to guest
  }
  if (OPEN_PATHS.has(path)) return { ok: true, ...(setCookie.length ? { setCookie } : {}) };
  return { ok: false, status: 401, reason: 'sign in first (the page at / shows how)', ...(setCookie.length ? { setCookie } : {}) };
}

/** The sign-in page (one small file, panel/signin.html): served at `/` to a browser that is not signed in. */
let signInPage: string | undefined;
export function signInHtml(): string {
  signInPage ??= readFileSync(new URL('./signin.html', import.meta.url), 'utf8');
  return signInPage;
}

const principals = new WeakMap<IncomingMessage, PanelPrincipal>();

/** Who sent a request that passed the auth hook (undefined: not signed in, an open path). */
export function principalOf(req: IncomingMessage): PanelPrincipal | undefined {
  return principals.get(req);
}

/** The address a request came from (the socket's: a header could name any). */
export function addressOf(req: IncomingMessage): string {
  return req.socket?.remoteAddress ?? '';
}

export interface PanelAuthOptions {
  token?: string | undefined;
  /** The panelTokenLogin setting, read on every request. */
  tokenLogin?: () => boolean;
  loopback?: boolean;
  book?: DeviceBook;
}

/** The HealthServerOptions.auth hook: answers 401/403 itself (the sign-in page at `/`) and returns false, or lets it through. */
export function panelAuth(o: PanelAuthOptions): (path: string, req: IncomingMessage, res: ServerResponse) => boolean {
  // a revoked device's open streams end (the page's reconnect then gets the sign-in)
  const open = new Map<string, Set<ServerResponse>>();
  o.book?.onRevoke((name) => {
    for (const r of open.get(name) ?? []) r.end();
    open.delete(name);
  });
  return (path, req, res) => {
    let tokenLogin = true;
    try {
      tokenLogin = o.tokenLogin?.() !== false;
    } catch {
      // the setting cannot be read: its default
    }
    const v = checkRequest({ method: req.method ?? 'GET', url: req.url ?? '/', headers: req.headers }, { token: o.token, tokenLogin, loopback: o.loopback === true, ...(o.book ? { book: o.book } : {}), address: addressOf(req) });
    if (v.setCookie?.length) res.setHeader('set-cookie', v.setCookie);
    if (!v.ok) {
      const html = v.status === 401 && path === '/' && (req.method ?? 'GET') === 'GET';
      res.writeHead(v.status, { 'content-type': html ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8', 'cache-control': 'no-store', ...(html ? { 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' } : {}) });
      res.end(html ? signInHtml() : `${JSON.stringify({ error: v.reason })}\n`);
      return false;
    }
    if (v.redirect) {
      res.writeHead(303, { location: v.redirect, 'cache-control': 'no-store' });
      res.end();
      return false;
    }
    if (v.who) {
      principals.set(req, v.who);
      const name = v.who.device?.name;
      if (name && path === '/api/stream') {
        const set = open.get(name) ?? new Set<ServerResponse>();
        open.set(name, set);
        set.add(res);
        res.on('close', () => set.delete(res));
      }
    }
    return true;
  };
}

// ---- the sign-in routes ------------------------------------------------------------------------------------------------

/** Discord: a sign-in code by direct message (the Discord bot's sendLoginCode). */
export interface DiscordCodeSender {
  sendLoginCode(query: string, text: (u: { id: string; role: Role }) => string): Promise<{ ok: true; id: string; role: Role } | { ok: false; why: string }>;
  /** It can send one now (on, a token, a user listed). */
  loginAvailable(): boolean;
  /** Decision 0158: the Discord people the bot knows (Access's Discord list). */
  people?(): Promise<{ people: { id: string; name: string | null; role: Role; player: string | null }[]; why?: string }>;
}

export interface SignInDeps {
  book: DeviceBook;
  discord?: DiscordCodeSender | undefined;
  /** The bot's name in the Discord message (whose panel). */
  botName?: () => string;
  /** Page starts per address and in all (a page that asks again and again). */
  starts?: RateLimiter;
  now?: () => number;
}

const MAX_BODY = 2048;

/** A code from a JSON body: a string, or the digits of a number; anything else is no code. */
const codeOf = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');

function send(res: ServerResponse, status: number, body: unknown, setCookie?: string[]): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...(setCookie?.length ? { 'set-cookie': setCookie } : {}) });
  res.end(`${JSON.stringify(body)}\n`);
}

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as unknown;
        resolve(typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
      } catch {
        reject(new Error('body must be JSON'));
      }
    });
    req.on('error', reject);
  });
}

/** Whose a device is, in a word: the player, the Discord user (last 4 digits), or the config token. */
export function subjectText(s: Subject): string {
  return s.kind === 'player' ? s.name : s.kind === 'discord' ? `Discord ...${s.id.slice(-4)}` : 'the config token';
}

/**
 * What /api/me and the devices list show of a device (never its hash). `id` is its name, the one word revoke takes;
 * `player` whose it is.
 */
export function deviceView(d: DeviceRecord, role: Role, current = false): Record<string, unknown> {
  return { id: d.name, name: d.name, label: d.label, player: subjectText(d.subject), role, by: d.by, address: addressText(d.address), createdAt: d.createdAt, expiresAt: d.expiresAt, lastSeen: d.lastSeen, ...(current ? { current: true } : {}) };
}

/** `Chrome on Windows from 192.168.1.20, asked 40 s ago`: what a code would sign in (never the code). */
export function pendingText(p: PendingDevice, now: number): string {
  return `${p.label} from ${addressText(p.address)}, asked ${agoText(now - p.createdAt)}`;
}

/** The sign-in and device routes (mounted first; the auth hook lets OPEN_PATHS through unsigned). */
export function signInRoutes(d: SignInDeps): (path: string, req: IncomingMessage, res: ServerResponse) => boolean {
  const { book } = d;
  const now = (): number => d.now?.() ?? Date.now();
  const starts = d.starts ?? new RateLimiter(10, 60_000);
  const pendingCookie = (req: IncomingMessage): string | undefined => parseCookies(req.headers.cookie)[PENDING_COOKIE];
  const dmOn = (): boolean => {
    try {
      return d.discord?.loginAvailable() === true;
    } catch {
      return false;
    }
  };
  // an approval's preview per approving device: the same code sent again within CONFIRM_MS confirms it
  const previews = new Map<string, { code: string; until: number }>();
  const meBody = (who: PanelPrincipal): Record<string, unknown> => ({ role: who.role, name: who.player ?? who.name, device: who.device ? deviceView(who.device, who.role, true) : null });
  const post = (req: IncomingMessage, res: ServerResponse, fn: (body: Record<string, unknown>) => void | Promise<void>): void => {
    if (req.method !== 'POST') return send(res, 405, { error: 'POST with a JSON body' });
    readJson(req).then(
      (b) => Promise.resolve(fn(b)).catch((e: unknown) => {
        if (!res.headersSent) send(res, 500, { error: e instanceof Error ? e.message : String(e) });
      }),
      (e: unknown) => {
        if (!res.headersSent) send(res, 400, { error: e instanceof Error ? e.message : String(e) });
      },
    );
  };
  // a confirmed page: its device cookie, the pending cookie cleared
  const claimed = (req: IncomingMessage): { who: PanelPrincipal; setCookie: string[] } | undefined => {
    const c = book.claim(pendingCookie(req));
    if (!c) return undefined;
    const s = book.device(c.secret);
    if (!s) return undefined;
    return { who: devicePrincipal(s), setCookie: [cookie(DEVICE_COOKIE, c.secret, Math.floor(DEVICE_MS / 1000)), cookie(PENDING_COOKIE, '', 0)] };
  };

  return (path, req, res) => {
    if (path === '/api/me') {
      const who = principalOf(req);
      const c = who || (req.method !== 'GET' && req.method !== 'HEAD') ? undefined : claimed(req);
      const p = who || c ? undefined : book.pendingOf(pendingCookie(req));
      if (req.method !== 'GET' && req.method !== 'HEAD') send(res, 405, { error: 'GET only' });
      else if (who) send(res, 200, meBody(who));
      else if (c) send(res, 200, meBody(c.who), c.setCookie);
      else send(res, 401, { error: 'not signed in', pending: p ? { code: p.code || null, expiresAt: p.expiresAt, sent: p.dm !== undefined } : null, discord: dmOn() });
      return true;
    }
    if (path === '/api/login/start') {
      post(req, res, () => {
        if (!starts.take()) return send(res, 429, { error: 'too many sign-ins started: try again in a minute' });
        const s = book.start(addressOf(req), req.headers['user-agent'], pendingCookie(req));
        if (!s) return send(res, 429, { error: 'too many sign-ins are waiting: try again in a few minutes' });
        send(res, 200, { code: s.pending.code, expiresAt: s.pending.expiresAt, discord: dmOn() }, [cookie(PENDING_COOKIE, s.secret, Math.ceil(CODE_MS / 1000) + 60)]);
      });
      return true;
    }
    if (path === '/api/login/discord') {
      post(req, res, async (b) => {
        const p = book.pendingOf(pendingCookie(req));
        if (!p) return send(res, 400, { error: 'start a sign-in first (POST /api/login/start)' });
        if (!d.discord) return send(res, 503, { error: 'the bot is not set up to send codes by Discord' });
        if (!book.dmAllowed(p)) return send(res, 429, { error: 'a code was sent for this page already, or too many were sent: wait a few minutes' });
        const query = typeof b.user === 'string' ? b.user.slice(0, 40) : '';
        const r = await d.discord.sendLoginCode(query, (u) => {
          const code = book.dmCode(p, u.id, u.role);
          return `Your sign-in code for ${d.botName?.() ?? 'the bot'}'s panel: ${code}\nFor ${pendingText(p, now())}; it signs that device in as ${u.role === 'owner' ? 'an owner' : 'a member'}, works once, for 5 minutes.\nIf you did not ask for it, ignore this message.`;
        });
        if (!r.ok) return send(res, 404, { error: r.why });
        send(res, 200, { sent: true });
      });
      return true;
    }
    if (path === '/api/login/finish') {
      post(req, res, (b) => {
        const r = book.finishDm(pendingCookie(req), codeOf(b.code));
        if (!r.ok) return send(res, 401, { error: r.why });
        const c = claimed(req);
        if (!c) return send(res, 401, { error: 'the sign-in ran out: start again' });
        send(res, 200, meBody(c.who), c.setCookie);
      });
      return true;
    }
    if (path === '/api/devices') {
      const who = principalOf(req);
      if (!who) {
        send(res, 401, { error: 'sign in first' });
        return true;
      }
      const all = book.list();
      const mine = (r: DeviceRecord): boolean => who.role === 'owner' || r.name === who.device?.name || (who.device !== undefined && JSON.stringify(r.subject) === JSON.stringify(who.device.subject));
      send(res, 200, { devices: all.filter(mine).map((r) => deviceView(r, book.roleNow(r), r.name === who.device?.name)) });
      return true;
    }
    if (path === '/api/devices/approve') {
      post(req, res, (b) => {
        const who = principalOf(req);
        if (!who || !roleAllows(who.role, 'member')) return send(res, 401, { error: 'sign in first' });
        const code = codeOf(b.code);
        const r = book.check(code, `device:${who.name}`);
        if (!r.ok) return send(res, 400, { error: r.why });
        const asked = isRole(b.role) && b.role !== 'guest' ? b.role : who.role;
        const role = lowerRole(asked, who.role);
        const as = role === 'owner' ? 'an owner' : 'a member';
        const key = who.device?.name ?? who.name;
        const shown = previews.get(key);
        const again = shown?.code === code && now() < shown.until;
        if (b.confirm !== true && !again) {
          // typing a code is a confirmation, not a blind accept: say what it would sign in first
          previews.set(key, { code, until: now() + CONFIRM_MS });
          const text = `${pendingText(r.pending, now())}: signed in as ${as} once you confirm`;
          return send(res, 200, { ok: true, confirmed: false, device: { label: r.pending.label, address: addressText(r.pending.address), askedAt: r.pending.createdAt }, role, text, message: `${pendingText(r.pending, now())}, would open the panel as ${as} for 90 days. If that is the device you mean, approve the same code again within 2 min; if not, do nothing.` });
        }
        previews.delete(key);
        book.grant(r.pending, { role, subject: who.device?.subject ?? { kind: 'token' }, by: `approved by ${who.name}` });
        send(res, 200, { ok: true, confirmed: true, device: { label: r.pending.label }, role, message: `signed in: ${r.pending.label} opens the panel as ${as} for 90 days` });
      });
      return true;
    }
    if (path === '/api/discord/people') {
      const who = principalOf(req);
      if (who?.role !== 'owner') send(res, who ? 403 : 401, { error: who ? 'only the owner sees who may command the bot from Discord' : 'sign in first' });
      else if (!d.discord?.people) send(res, 200, { people: [] });
      else
        d.discord.people().then(
          (b) => send(res, 200, b),
          (e: unknown) => send(res, 500, { error: e instanceof Error ? e.message : String(e) }),
        );
      return true;
    }
    if (path === '/api/devices/revoke') {
      post(req, res, (b) => {
        const who = principalOf(req);
        if (!who) return send(res, 401, { error: 'sign in first' });
        const name = (typeof b.id === 'string' && b.id.trim() ? b.id : typeof b.name === 'string' ? b.name : '').trim().toLowerCase(); // `id` is the name
        if (!name) return send(res, 400, { error: 'name the device ({"name":"chrome-windows"}, or "all")' });
        if (who.role !== 'owner' && name !== who.device?.name) return send(res, 403, { error: 'only the owner signs other devices out' });
        const gone = book.revoke(name);
        if (gone.length === 0) return send(res, 404, { error: `no device ${name}` });
        send(res, 200, { revoked: gone }, who.device && gone.includes(who.device.name) ? [cookie(DEVICE_COOKIE, '', 0)] : undefined);
      });
      return true;
    }
    return false;
  };
}

/** At most `max` events per `windowMs` (sliding window). */
export class RateLimiter {
  private readonly times: number[] = [];
  private readonly max: number;
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(max = 5, windowMs = 1000, now: () => number = Date.now) {
    this.max = max;
    this.windowMs = windowMs;
    this.now = now;
  }

  /** True (and counted) when allowed. */
  take(): boolean {
    const t = this.now();
    while (this.times.length > 0 && t - this.times[0]! >= this.windowMs) this.times.shift();
    if (this.times.length >= this.max) return false;
    this.times.push(t);
    return true;
  }
}
