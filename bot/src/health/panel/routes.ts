// LAN control panel routes (docs/panel.md), mounted with HealthServer.use():
//   GET  /            the page (panel/page.ts)
//   GET  /api/state   PanelState JSON (panel/state.ts); ?lite=1 = without the static parts: the page's fallback poll
//   GET  /api/stream  the push channel (panel/stream.ts, decision 0061; mounted by index.ts, not here)
//   GET  /ui/<hash>/* the page's browser modules (panel/assets.ts, decision 0061; mounted by index.ts)
//   GET  /api/help    PanelHelp JSON (panel/state.ts buildPanelHelp), fetched once by the Help tab
//   GET  /api/chests  the remembered containers (panel/memory.ts chestRows), the memory block's list
//   GET  /api/marks  chests and herds near the bot (panel/marks.ts), the panel map's markers; decision 0062: ?cx=&cz=&r= a window, plus the block marks
//   GET  /api/build  the full texts of the `!build` replies that left something out (the bill of a large build)
//   GET  /api/preview?cmd=!fill...  decision 0157: the bot's own preview of an operator command ({ok, lines}; the owner's)
//   GET  /tex/<block>.png  decision 0062: the block's top face (16 x 16) for the map's closest zooms; 404 = the map keeps the colour
//   GET  /icons/<item>.png  the item's picture for the inventory cells (panel/icons/, decision 0046); 404 = the cell keeps its glyph
//   POST /api/cmd    {"text":"!wp set panel"} -> {"ok":true,"replies":[...]}; 5 per second (429 beyond)
// The sign-in check runs before these (HealthServerOptions.auth, panel/auth.ts); a command runs with the role of the
// device that sent it (decision 0155).
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { HealthRoute } from '../map/routes.ts';
import { principalOf, RateLimiter, type PanelPrincipal } from './auth.ts';
import { renderPanelPage } from './page.ts';
import { liteState, type PanelState } from './state.ts';
import { COMMAND_MAX, commandMax } from './shared.ts';

export interface CommandResult {
  ok: boolean;
  /** Replies said while the command ran (later ones come on the chat topic and in the state's `chat`, to the sender). */
  replies: string[];
  error?: string;
}

export interface PanelRouteDeps {
  /** The state as the request's sender sees it (null: not signed in). */
  state: (who: PanelPrincipal | null) => PanelState;
  /** `who`: the signed-in device or the token that sent it (its role is checked by the dispatch); Track RF5: may wait for the first reply. */
  run: (text: string, who?: PanelPrincipal) => CommandResult | Promise<CommandResult>;
  limiter?: RateLimiter;
  /** GET /api/help (the Help tab fetches it once). */
  help?: (who: PanelPrincipal | null) => unknown;
  /** GET /api/chests (the remembered containers, panel/memory.ts chestRows). */
  chests?: () => unknown;
  /** GET /api/marks (panel/marks.ts mapMarks: chests and herds for the map); decision 0062: the request URL (a window). */
  marks?: (url?: string) => unknown;
  /** GET /icons/<item>.png: the item's picture (panel/icons/book.ts IconBook.png), undefined = no art for it (404). */
  icon?: (name: string) => Promise<Buffer | undefined>;
  /** Decision 0062: GET /tex/<block>.png: the block's top face (panel/icons/colours.ts BlockColours.texture), undefined = no art (404). */
  tex?: (name: string) => Promise<Buffer | undefined>;
  /** GET /api/build: the full texts of the `!build` replies that left something out (chat/commands-build.ts texts()). */
  build?: () => unknown;
  /** Decision 0157: GET /api/preview?cmd=: the preview of an operator command (chat/commands-operator.ts), for an owner. */
  preview?: (cmd: string) => unknown;
}

/** Longest command line accepted (a `!design` line: shared.ts commandMax, Track BD2). */
export const MAX_COMMAND_LENGTH = COMMAND_MAX;
const MAX_BODY = 4096;
/** `/icons/iron_sword.png`: an item name is lower-case words and digits (the namespace is left off). */
const ICON_PATH = /^\/icons\/([a-z0-9_]{1,64})\.png$/;
/** Decision 0062: `/tex/grass_block.png`, the same name rule as the icons. */
const TEX_PATH = /^\/tex\/([a-z0-9_]{1,64})\.png$/;

function send(res: ServerResponse, status: number, body: unknown, head = false): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(head ? undefined : `${JSON.stringify(body, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))}\n`);
}

function readBody(req: IncomingMessage, max: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > max) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

/** Parse the POST body: {"text": "..."}; the leading `!` is added when missing. */
export function parseCommandBody(body: string): { text: string } | { error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return { error: 'body must be JSON {"text":"!..."}' };
  }
  const text = typeof raw === 'object' && raw !== null ? (raw as { text?: unknown }).text : undefined;
  if (typeof text !== 'string' || text.trim() === '') return { error: 'body must be JSON {"text":"!..."}' };
  const t = text.trim().replace(/[\r\n]+/g, ' ');
  // (Track BD2: a `!design` line takes longer words: commandMax)
  if (t.length > commandMax(t)) return { error: `command longer than ${commandMax(t)} characters` };
  return { text: t.startsWith('!') ? t : `!${t}` };
}

export function panelRoutes(deps: PanelRouteDeps): HealthRoute {
  const limiter = deps.limiter ?? new RateLimiter(5, 1000);
  return (path: string, req: IncomingMessage, res: ServerResponse): boolean => {
    const method = req.method ?? 'GET';
    const read = method === 'GET' || method === 'HEAD';
    if (path === '/' || path === '/index.html') {
      if (!read) {
        send(res, 405, { error: 'method not allowed' });
        return true;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' });
      res.end(method === 'HEAD' ? undefined : renderPanelPage(deps.state(principalOf(req) ?? null), undefined, principalOf(req)?.role));
      return true;
    }
    if (path === '/api/state') {
      if (!read) {
        send(res, 405, { error: 'method not allowed' });
        return true;
      }
      try {
        const lite = /[?&]lite=1(&|$)/.test(req.url ?? ''); // the page's poll leaves out the static parts
        const s = deps.state(principalOf(req) ?? null);
        send(res, 200, lite ? liteState(s) : s, method === 'HEAD');
      } catch (e) {
        send(res, 500, { error: e instanceof Error ? e.message : String(e) });
      }
      return true;
    }
    if (path === '/api/help' && deps.help && read) { // commands, settings, modes for the Help tab
      try {
        send(res, 200, deps.help(principalOf(req) ?? null), method === 'HEAD');
      } catch (e) {
        send(res, 500, { error: e instanceof Error ? e.message : String(e) });
      }
      return true;
    }
    if (path === '/api/chests' && deps.chests && read) { // the remembered containers (the memory block's link)
      try {
        send(res, 200, deps.chests(), method === 'HEAD');
      } catch (e) {
        send(res, 500, { error: e instanceof Error ? e.message : String(e) });
      }
      return true;
    }
    if (path === '/api/marks' && deps.marks && read) { // chests and herds for the panel's map
      try {
        send(res, 200, deps.marks(req.url), method === 'HEAD');
      } catch (e) {
        send(res, 500, { error: e instanceof Error ? e.message : String(e) });
      }
      return true;
    }
    if (path === '/api/build' && deps.build && read) { // the full texts of the build replies (the bill of a large build)
      try {
        send(res, 200, deps.build(), method === 'HEAD');
      } catch (e) {
        send(res, 500, { error: e instanceof Error ? e.message : String(e) });
      }
      return true;
    }
    if (path === '/api/preview' && deps.preview && read) { // decision 0157: what an operator command would change
      if (principalOf(req)?.role !== 'owner') {
        send(res, 403, { error: "the world commands are the owner's" });
        return true;
      }
      try {
        const cmd = new URL(req.url ?? '', 'http://panel').searchParams.get('cmd') ?? '';
        send(res, 200, cmd.length > commandMax(cmd) ? { ok: false, lines: [`command longer than ${commandMax(cmd)} characters`] } : (deps.preview(cmd) ?? { ok: true, lines: [] }), method === 'HEAD');
      } catch (e) {
        send(res, 500, { error: e instanceof Error ? e.message : String(e) });
      }
      return true;
    }
    const pic = deps.icon && read ? ICON_PATH.exec(path) : null;
    const tex = !pic && deps.tex && read ? TEX_PATH.exec(path) : null;
    const name = (pic ?? tex)?.[1];
    if (name) {
      // a picture (an item icon, decision 0046; a block's top face, decision 0062): 200 cached a day, 404 five minutes, 500 not cached
      (pic ? deps.icon! : deps.tex!)(name).then(
        (png) => {
          if (png) {
            res.writeHead(200, { 'content-type': 'image/png', 'content-length': png.length, 'cache-control': 'private, max-age=86400' });
            res.end(method === 'HEAD' ? undefined : png);
          } else {
            res.writeHead(404, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, max-age=300' });
            res.end(method === 'HEAD' ? undefined : `${JSON.stringify({ error: pic ? 'no icon for this item' : 'no texture for this block' })}\n`);
          }
        },
        (e: unknown) => {
          if (!res.headersSent) send(res, 500, { error: e instanceof Error ? e.message : String(e) });
        },
      );
      return true;
    }
    if (path === '/api/cmd') {
      if (method !== 'POST') {
        send(res, 405, { error: 'POST {"text":"!..."}' });
        return true;
      }
      if (!limiter.take()) {
        send(res, 429, { error: 'too many commands (5 per second)' });
        return true;
      }
      readBody(req, MAX_BODY).then(
        (body) => {
          const p = parseCommandBody(body);
          if ('error' in p) {
            send(res, 400, { ok: false, error: p.error });
            return;
          }
          let r: CommandResult | Promise<CommandResult>;
          try {
            const who = principalOf(req);
            r = who ? deps.run(p.text, who) : { ok: false, replies: [], error: 'sign in first' };
          } catch (e) {
            r = { ok: false, replies: [], error: e instanceof Error ? e.message : String(e) };
          }
          const fail = (e: unknown): CommandResult => ({ ok: false, replies: [], error: e instanceof Error ? e.message : String(e) });
          void Promise.resolve(r)
            .catch(fail)
            .then((x) => {
              if (!res.headersSent) send(res, x.ok ? 200 : 409, { command: p.text, ...x });
            });
        },
        (e: unknown) => {
          if (!res.headersSent) send(res, 413, { error: e instanceof Error ? e.message : String(e) });
        },
      );
      return true;
    }
    return false;
  };
}
