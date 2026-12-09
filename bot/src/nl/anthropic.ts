// The Claude API provider (docs/natural-language.md "Setup with the Claude API"; decision 0020, addendum 2026-11-29).
//
// One non-streaming POST https://api.anthropic.com/v1/messages with Node's own fetch (no SDK):
//
//   headers  x-api-key: <key>, anthropic-version: 2026-10-21, content-type: application/json
//   request  { model, max_tokens, output_config: { effort: 'low' },
//              system: [ { type: 'text', text: <rules, commands, help, examples, JSON schema>, cache_control: { type: 'ephemeral' } },
//                        { type: 'text', text: <settings, waypoints>, cache_control: { type: 'ephemeral' } },
//                        { type: 'text', text: <position, processes, inventory> } ],
//              messages: [ { role: 'user', content: 'request from Steve: walk home' } ] }
//   response { content: [ { type: 'thinking', ... }?, { type: 'text', text: '<JSON>' } ], stop_reason: 'end_turn' | 'max_tokens' | 'refusal',
//              usage: { input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens } }
//   error    HTTP 4xx / 5xx with { type: 'error', error: { type, message, details?: { error_code } } }
//
// The two first system blocks are the prompt-cache breakpoints: the session-long part and the settings, so a
// repeated `!do` pays the full input price only for the live state and the request. No `output_config.format`:
// structured outputs do not take the plan schema's number and length bounds, so the schema goes into the cached
// prompt and the answer is checked by the plan schema like every provider's (nl/plan.ts parsePlan).
//
// The key comes from env ANTHROPIC_API_KEY or the file anthropic-api.key in the config directory, read at
// every call (a file put in place works without a restart). It is never logged, never in a reply, and
// scrubbed from every error text. At most one call is in flight and calls start at least MIN_GAP_MS apart.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { silentLogger, type Logger } from '../log.ts';
import { NlProviderError, type CompletionRequest, type NlProvider } from './provider.ts';

export const ANTHROPIC_MESSAGES_URL = 'https://api.anthropic.com/v1/messages';
export const ANTHROPIC_VERSION = '2026-10-21';
export const ANTHROPIC_KEY_ENV = 'ANTHROPIC_API_KEY';
export const ANTHROPIC_KEY_FILE = 'anthropic-api.key';
/** Two calls start at least this far apart (a second `!do` right after the first waits out the rest). */
export const MIN_GAP_MS = 2000;
/** The thinking effort: a plan needs little, and low keeps a call short and cheap. */
export const EFFORT = 'low';

// ---- the key ----------------------------------------------------------------------------------------------------

export type KeyState = { state: 'set'; key: string; source: 'env' | 'file' } | { state: 'unset' } | { state: 'refused'; source: 'env' | 'file'; why: string };

/** A Claude API key's shape: `sk-ant-` and the rest in base64url characters. */
const KEY_RE = /^sk-ant-[A-Za-z0-9_-]{20,300}$/;
/** The same shape anywhere in a text (the scrub). */
const KEY_SHAPE_G = /sk-ant-[A-Za-z0-9_-]{4,}/g;

/** The shape check: a key or why not (never repeating the value). */
export function parseApiKey(raw: string): { ok: true; key: string } | { ok: false; why: string } {
  const s = raw.trim();
  if (!s) return { ok: false, why: 'empty' };
  if (!KEY_RE.test(s)) return { ok: false, why: 'not the shape of a Claude API key, which starts with sk-ant-' };
  return { ok: true, key: s };
}

export interface KeyLoadOptions {
  env: NodeJS.ProcessEnv;
  /** The config directory; undefined: the file is not looked for (--no-config). */
  configDir: string | undefined;
  read?: (file: string) => string | undefined;
}

const readText = (file: string): string | undefined => (existsSync(file) ? readFileSync(file, 'utf8') : undefined);

/** The environment wins over the file (its first line that is not blank or a # comment); a refused value is never sent. */
export function loadApiKey(o: KeyLoadOptions): KeyState {
  const read = o.read ?? readText;
  const env = o.env[ANTHROPIC_KEY_ENV];
  let raw: string | undefined;
  let source: 'env' | 'file' = 'env';
  if (env !== undefined && env.trim() !== '') raw = env;
  else if (o.configDir) {
    source = 'file';
    try {
      raw = read(join(o.configDir, ANTHROPIC_KEY_FILE));
    } catch {
      return { state: 'refused', source, why: 'the file cannot be read' };
    }
    if (raw !== undefined) raw = raw.split(/\r?\n/).map((l) => l.trim()).find((l) => l !== '' && !l.startsWith('#')) ?? '';
  }
  if (raw === undefined) return { state: 'unset' };
  const p = parseApiKey(raw);
  return p.ok ? { state: 'set', key: p.key, source } : { state: 'refused', source, why: p.why };
}

/** Where a key came from, as the owner would look for it. */
export function keyPlace(source: 'env' | 'file'): string {
  return source === 'env' ? ANTHROPIC_KEY_ENV : ANTHROPIC_KEY_FILE;
}

/** `set (ANTHROPIC_API_KEY)`, `not set`, `refused (anthropic-api.key: ...)`: all any output says of the key. */
export function keyText(k: KeyState): string {
  if (k.state === 'unset') return 'not set';
  if (k.state === 'refused') return `refused (${keyPlace(k.source)}: ${k.why})`;
  return `set (${keyPlace(k.source)})`;
}

/** Hide the key and anything shaped like one. */
export function scrubKey(text: string, key?: string): string {
  let s = text;
  if (key && key.length >= 8) s = s.split(key).join('***');
  return s.replace(KEY_SHAPE_G, 'sk-ant-***');
}

// ---- the request and the answer --------------------------------------------------------------------------------

interface TextBlock {
  type: 'text';
  text: string;
  cache_control?: { type: 'ephemeral' };
}

export interface AnthropicRequest {
  model: string;
  max_tokens: number;
  system: TextBlock[];
  messages: { role: 'user'; content: string }[];
  output_config: { effort: string };
}

/** The request body for one completion: the steady parts cached, the live part and the request after them. */
export function anthropicRequest(model: string, maxTokens: number, r: CompletionRequest): AnthropicRequest {
  const parts = r.parts ?? { fixed: r.system, settings: '', live: '' };
  const fixed = `${parts.fixed}\n\nThe answer is one JSON object and nothing else (no prose, no code fence), valid against this JSON schema:\n${JSON.stringify(r.schema)}`;
  const system: TextBlock[] = [{ type: 'text', text: fixed, cache_control: { type: 'ephemeral' } }];
  if (parts.settings) system.push({ type: 'text', text: parts.settings, cache_control: { type: 'ephemeral' } });
  if (parts.live) system.push({ type: 'text', text: parts.live });
  return { model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: r.user }], output_config: { effort: EFFORT } };
}

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

const plain = (m: string) => new NlProviderError(m, { plain: true });

/** `{"steps":...}` out of a ```json fence; any other text as it is (the plan schema judges it). */
export function unfence(text: string): string {
  const t = text.trim();
  const m = /^```[a-z]*\s*\n?([\s\S]*?)\n?\s*```$/i.exec(t);
  return m ? m[1]!.trim() : t;
}

export interface ResponseContext {
  status: number;
  model: string;
  maxTokens: number;
  keySource: 'env' | 'file';
  /** The retry-after header (seconds), if any. */
  retryAfter?: string | null | undefined;
  key?: string | undefined;
  /** The config block whose model and limits the lines name (default `nl`; `!design` says `design`). */
  setting?: string | undefined;
}

/** The error line for an HTTP error status (a plain chat line: what went wrong and what to do). */
export function errorLine(body: unknown, c: ResponseContext): string {
  const err = typeof body === 'object' && body !== null ? (body as { error?: { type?: unknown; message?: unknown; details?: { error_code?: unknown } } }).error : undefined;
  const message = typeof err?.message === 'string' ? scrubKey(err.message, c.key).replace(/\s+/g, ' ').trim().slice(0, 120) : '';
  const code = typeof err?.details?.error_code === 'string' ? err.details.error_code : '';
  const block = c.setting ?? 'nl';
  switch (c.status) {
    case 400:
      return `the Claude API refused the request${message ? `: ${message}` : ''}`;
    case 401:
      return `the Claude API refused the key: check ${keyPlace(c.keySource)}`;
    case 402:
      return 'the Claude API refused the call over billing: check the plan and payment in the Claude Console';
    case 403:
      return `the Claude API key may not use this: check the key's workspace in the Claude Console, or ${block}.model`;
    case 404:
      return `the Claude API does not know the model "${c.model}": check ${block}.model in config.json`;
    case 413:
      return 'the request is too large for the Claude API: try fewer words';
    case 429: {
      if (code === 'enforced_spend_limit_reached' || /spend limit/i.test(message)) return 'the Claude API spend limit is reached: it resets with the month, or raise it in the Claude Console; the ! commands work as usual';
      const s = Number(c.retryAfter);
      return `the Claude API is limiting calls with this key: try again in ${Number.isFinite(s) && s > 0 ? `${Math.ceil(s)} s` : 'a minute'}`;
    }
    case 529:
      return 'the Claude API is overloaded: try again in a minute';
    default:
      return c.status >= 500 ? `the Claude API had an error (HTTP ${c.status}): try again in a minute` : `the Claude API answered HTTP ${c.status}${message ? ` (${message})` : ''}`;
  }
}

/** The answer text of a 200 response, and its usage; a plain NlProviderError for anything else. */
export function parseAnthropicResponse(body: unknown, c: ResponseContext): { text: string; usage: Usage; stop: string } {
  if (c.status < 200 || c.status >= 300) throw plain(errorLine(body, c));
  if (typeof body !== 'object' || body === null || !Array.isArray((body as { content?: unknown }).content)) throw plain('the Claude API answered in a shape this bot does not know: try again');
  const b = body as { content: { type?: unknown; text?: unknown }[]; stop_reason?: unknown; usage?: Record<string, unknown> };
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const usage: Usage = { input: n(b.usage?.input_tokens), output: n(b.usage?.output_tokens), cacheRead: n(b.usage?.cache_read_input_tokens), cacheWrite: n(b.usage?.cache_creation_input_tokens) };
  const stop = typeof b.stop_reason === 'string' ? b.stop_reason : 'unknown';
  if (stop === 'refusal') throw plain('the Claude API declined that request: say it another way, or use the ! commands (!help)');
  if (stop === 'max_tokens') throw plain(`the Claude API answer was cut off at ${c.maxTokens} tokens: raise nl.maxTokens in config.json`);
  const text = b.content.filter((x) => x.type === 'text' && typeof x.text === 'string').map((x) => x.text as string).join('');
  if (!text.trim()) throw plain('the Claude API gave no answer text: try again');
  return { text: unfence(text), usage, stop };
}

// ---- the provider ----------------------------------------------------------------------------------------------

export interface AnthropicOptions {
  model: string;
  maxTokens: number;
  timeoutMs: number;
  /** The key, read at every call (loadApiKey). */
  key: () => KeyState;
  /** Tests: a fetch stand-in. Default: the global fetch. */
  fetch?: typeof fetch;
  log?: Logger;
  /** Default MIN_GAP_MS. */
  minGapMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export class AnthropicProvider implements NlProvider {
  readonly label: string;
  private readonly o: AnthropicOptions;
  private readonly log: Logger;
  private busy = false;
  private lastStart: number | undefined;
  /** The usage of the last answered call (tests, nl-try). */
  lastUsage: Usage | undefined;

  constructor(o: AnthropicOptions) {
    this.o = o;
    this.log = o.log ?? silentLogger;
    this.label = `Claude API ${o.model}`;
  }

  async complete(r: CompletionRequest): Promise<string> {
    const k = this.o.key();
    if (k.state === 'unset') throw plain(`the Claude API key is not set: put it in env ${ANTHROPIC_KEY_ENV} or in ${ANTHROPIC_KEY_FILE} next to config.json`);
    if (k.state === 'refused') throw plain(`the Claude API key in ${keyPlace(k.source)} is refused (${k.why}): put the key from the Claude Console there`);
    if (this.busy) throw plain('still waiting for the last answer from the Claude API');
    this.busy = true;
    try {
      const now = this.o.now ?? Date.now;
      const gap = this.o.minGapMs ?? MIN_GAP_MS;
      if (this.lastStart !== undefined) {
        const wait = this.lastStart + gap - now();
        if (wait > 0) await (this.o.sleep ?? ((ms: number) => new Promise<void>((res) => setTimeout(res, ms))))(wait);
      }
      this.lastStart = now();
      return await this.call(r, k.key, k.source);
    } finally {
      this.busy = false;
    }
  }

  private async call(r: CompletionRequest, key: string, keySource: 'env' | 'file'): Promise<string> {
    const f = this.o.fetch ?? fetch;
    const t0 = Date.now();
    let res: Response;
    try {
      res = await f(ANTHROPIC_MESSAGES_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': ANTHROPIC_VERSION },
        body: JSON.stringify(anthropicRequest(this.o.model, this.o.maxTokens, r)),
        signal: AbortSignal.timeout(this.o.timeoutMs),
      });
    } catch (e) {
      const name = e instanceof Error ? e.name : '';
      if (name === 'TimeoutError' || name === 'AbortError') throw plain(`the Claude API did not answer within ${Math.round(this.o.timeoutMs / 1000)} s: try again, or raise nl.timeoutMs`);
      const cause = e instanceof Error && e.cause instanceof Error ? e.cause.message : e instanceof Error ? e.message : String(e);
      throw plain(`cannot reach the Claude API (${scrubKey(cause, key).slice(0, 80)}): check this machine's internet connection`);
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch (e) {
      const name = e instanceof Error ? e.name : '';
      if (name === 'TimeoutError' || name === 'AbortError') throw plain(`the Claude API did not answer within ${Math.round(this.o.timeoutMs / 1000)} s: try again, or raise nl.timeoutMs`);
      body = undefined;
      if (res.ok) throw plain('the Claude API answered with something that is not JSON: try again in a minute');
    }
    const ctx: ResponseContext = { status: res.status, model: this.o.model, maxTokens: this.o.maxTokens, keySource, retryAfter: res.headers.get('retry-after'), key };
    try {
      const a = parseAnthropicResponse(body, ctx);
      this.lastUsage = a.usage;
      this.log.info(`nl: ${this.o.model} usage: input ${a.usage.input}, cache read ${a.usage.cacheRead}, cache write ${a.usage.cacheWrite}, output ${a.usage.output}, stop ${a.stop} (${Date.now() - t0} ms)`);
      return a.text;
    } catch (e) {
      if (e instanceof NlProviderError) this.log.warn(`nl: ${this.o.model}: HTTP ${res.status}: ${scrubKey(e.message, key)}`);
      throw e;
    }
  }
}
