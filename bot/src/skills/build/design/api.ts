// One design call to the Claude API (docs/dev/design.md "The call", decision 0170): a streamed POST to the Messages
// endpoint with Node's own fetch (no SDK, decision 0020), the key, the version header and the error lines of
// nl/anthropic.ts.
//
//   headers  x-api-key, anthropic-version, content-type, anthropic-beta: server-side-fallback-2026-07-01 (not Haiku)
//   request  { model, max_tokens, stream: true, output_config: { effort }, thinking: { type: 'adaptive' } (not Fable),
//              fallbacks: 'default' (not Haiku),
//              system: [ { type: 'text', text: <rules, schema, examples>, cache_control: ephemeral } ],
//              messages: [ { role: 'user', content: [ { text: <materials>, cache_control: ephemeral }, { text: <site, request> } ] },
//                          (a repair round: the answer back as the assistant's text, the checks' errors as the user's) ] }
//   stream   message_start (model, usage), content_block_start (text | thinking | fallback), content_block_delta
//            (text_delta: the answer), message_delta (stop_reason, stop_details, usage with iterations), message_stop,
//            error (a failure mid-stream), ping
//
// The request differs by model (MODEL_SPECS, decision 0170 addendum 3): Fable 5.2 thinks always and takes no
// `thinking` field; Opus 5.5, Sonnet 5.5 and Haiku 5.5 are sent adaptive thinking (a thinking budget is refused by all
// of them); Haiku 5.5 has no server-side fallback (the field and its beta are left out). No model takes temperature,
// top_p, top_k or an assistant prefill. A refusal (`stop_reason: refusal`) is an answer, not an error: its category is
// said; the server-side fallback runs the request on another model first and `usage.iterations` says when one did.
// The cost is the usage priced from PRICES (each iteration at its own model's prices when the usage itemises them).
// Track DG7 (decision 0170 addendum 6): the progress as it streams (`onProgress`: the phase and the answer's tokens),
// and the owner's cancel (`signal`): a cut call throws a `cancelled` DesignApiError with the least it cost.
import { silentLogger, type Logger } from '../../../log.ts';
import { ANTHROPIC_MESSAGES_URL, ANTHROPIC_VERSION, errorLine, scrubKey, type ResponseContext } from '../../../nl/anthropic.ts';

/** The beta that lets a refused request run on a fallback model, server-side (`fallbacks: 'default'`). */
export const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/** The models a design job may be given (config `design.model`, `design.models.<job>`). */
export const DESIGN_MODELS = ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'] as const;
export type DesignModel = (typeof DESIGN_MODELS)[number];

/** How a model is asked: its `thinking` field and whether the server-side fallback is offered for it. */
export interface ModelSpec {
  /** `omit`: no `thinking` field (Fable: always on, any explicit setting but adaptive refused); `adaptive`: sent. */
  thinking: 'omit' | 'adaptive';
  /** `fallbacks: 'default'` with its beta (Haiku 5.5 has none: the field would leave a refusal as it is). */
  fallback: boolean;
  /** A short name for the reply lines and `!design cost`. */
  short: string;
}

export const MODEL_SPECS: Readonly<Record<DesignModel, ModelSpec>> = {
  'claude-fable-5-2': { thinking: 'omit', fallback: true, short: 'Fable 5.2' },
  'claude-opus-5-5': { thinking: 'adaptive', fallback: true, short: 'Opus 5.5' },
  'claude-sonnet-5-5': { thinking: 'adaptive', fallback: true, short: 'Sonnet 5.5' },
  'claude-haiku-5-5': { thinking: 'adaptive', fallback: false, short: 'Haiku 5.5' },
};

/** A model's short name (`Sonnet 5.5`), the id itself for one not in the table (a fallback's). */
export function modelShort(model: string): string {
  return MODEL_SPECS[model as DesignModel]?.short ?? (PRICES[model] ? model.replace(/^claude-/, '') : model);
}

/** US dollars per million tokens. */
export interface Price {
  input: number;
  output: number;
  cacheRead: number;
  /** A 5-minute cache write (1.25 x input). */
  cacheWrite: number;
}

/**
 * The prices of every design model and of the models a fallback may run (the Claude API's price list,
 * platform.claude.com/docs/en/about-claude/pricing, 2026-12-10): cache reads 0.025 x input on Fable 5.2, 0.05 x on
 * Opus 5.5 and Sonnet 5.5, 0.1 x on the rest; 5-minute cache writes 1.25 x input. A model not listed is priced as the
 * dearest and the cost said as an estimate.
 */
export const PRICES: Readonly<Record<string, Price>> = {
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  // (prompts up to 100 000 tokens; HAIKU_LONG over that)
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  // the server-side fallback's targets
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-opus-4-8': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
};
/** Haiku 5.5 on a prompt over 100 000 tokens (cache reads and writes counted in the prompt): every price 5 x. */
const HAIKU_LONG: Price = { input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 };
const HAIKU_LONG_FROM = 100_000;
const DEAREST = PRICES['claude-fable-5-2']!;

export interface Tokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export const NO_TOKENS: Tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

export function addTokens(a: Tokens, b: Tokens): Tokens {
  return { input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite };
}

/** The price of `t` on `model` (an unknown model: the design model's prices, `estimated`). */
export function costOf(t: Tokens, model: string): { usd: number; estimated: boolean } {
  const p = PRICES[model];
  const long = model === 'claude-haiku-5-5' && t.input + t.cacheRead + t.cacheWrite > HAIKU_LONG_FROM;
  const q = long ? HAIKU_LONG : (p ?? DEAREST);
  return { usd: (t.input * q.input + t.output * q.output + t.cacheRead * q.cacheRead + t.cacheWrite * q.cacheWrite) / 1e6, estimated: !p };
}

/** `$0.42`, `$0.004`: two digits past the point, three under a cent. */
export function usdText(usd: number): string {
  return usd > 0 && usd < 0.01 ? `$${usd.toFixed(3)}` : `$${usd.toFixed(2)}`;
}

export class DesignApiError extends Error {
  /** What the call cost before it failed (input billed on a stream cut mid-way), when known. */
  readonly usd: number;
  /** Track DG7: the owner cancelled it (`!design cancel`); `usd` is then the least it cost. */
  readonly cancelled: boolean;
  constructor(message: string, usd = 0, cancelled = false) {
    super(message);
    this.name = 'DesignApiError';
    this.usd = usd;
    this.cancelled = cancelled;
  }
}

/**
 * Track DG7: characters of an answer's text a token, for the progress card's "about N tokens written". Measured over
 * the 38 recorded answers of Tracks DG2 and DG5 (.work/dg7/ratio.mjs): the repair rounds, which think little, wrote 1.31
 * to 1.73 characters a billed output token (median 1.4); a first round's thinking is billed as output but never streams
 * (the thinking blocks come empty), so the count is of the answer as it is written.
 */
export const ANSWER_CHARS_PER_TOKEN = 1.4;

/** Track DG7: what a call in flight is doing: waiting for the first event, thinking (nothing streams), writing its answer. */
export type CallPhase = 'waiting' | 'thinking' | 'writing';

/** Track DG7: a call's progress as it streams. */
export interface CallProgress {
  phase: CallPhase;
  /** The answer's characters so far (text deltas; thinking streams none). */
  chars: number;
  /** About how many output tokens they are (ANSWER_CHARS_PER_TOKEN). */
  tokens: number;
}

export interface ApiMessage {
  role: 'user' | 'assistant';
  content: string | { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }[];
}

export interface DesignRequest {
  model: string;
  effort: string;
  maxTokens: number;
  timeoutMs: number;
  /** The fixed, cached system block. */
  system: string;
  messages: ApiMessage[];
}

export interface DesignCall {
  /** The answer's text (every text block, a fallback's continuation after the declined part). */
  text: string;
  /** end_turn, max_tokens, refusal, ... */
  stop: string;
  /** stop_details.category of a refusal (null: none given). */
  refusal?: { category: string | null };
  /** The model that answered (message_start). */
  model: string;
  /** The fallback model that served the answer, when one did. */
  fallback?: string;
  tokens: Tokens;
  usd: number;
  estimated: boolean;
  ms: number;
}

/** A model's spec (a model not in the table, a config from before: asked as Opus is, adaptive with the fallback). */
export function specOf(model: string): ModelSpec {
  return MODEL_SPECS[model as DesignModel] ?? { thinking: 'adaptive', fallback: true, short: model };
}

/** The request body (no sampling, no prefill; `thinking` and `fallbacks` as the model takes them). */
export function designBody(r: DesignRequest): Record<string, unknown> {
  const spec = specOf(r.model);
  return {
    model: r.model,
    max_tokens: r.maxTokens,
    stream: true,
    ...(spec.thinking === 'adaptive' ? { thinking: { type: 'adaptive' } } : {}),
    output_config: { effort: r.effort },
    ...(spec.fallback ? { fallbacks: 'default' } : {}),
    system: [{ type: 'text', text: r.system, cache_control: { type: 'ephemeral' } }],
    messages: r.messages,
  };
}

/** The request headers (the key added by the caller); the fallback's beta only where the model has it. */
export function designHeaders(model: string): Record<string, string> {
  return { 'content-type': 'application/json', 'anthropic-version': ANTHROPIC_VERSION, ...(specOf(model).fallback ? { 'anthropic-beta': FALLBACK_BETA } : {}) };
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function tokensOf(u: Record<string, unknown> | undefined): Partial<Tokens> {
  if (!u) return {};
  const out: Partial<Tokens> = {};
  if ('input_tokens' in u) out.input = num(u.input_tokens);
  if ('output_tokens' in u) out.output = num(u.output_tokens);
  if ('cache_read_input_tokens' in u) out.cacheRead = num(u.cache_read_input_tokens);
  if ('cache_creation_input_tokens' in u) out.cacheWrite = num(u.cache_creation_input_tokens);
  return out;
}

/** The parsed events of an SSE text (`event:` and `data:` lines, blank-line separated). */
export function* sseEvents(text: string): Generator<{ event: string; data: string }> {
  for (const chunk of text.split(/\r?\n\r?\n/)) {
    let event = 'message';
    const data: string[] = [];
    for (const line of chunk.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (data.length) yield { event, data: data.join('\n') };
  }
}

/**
 * The state a stream builds up event by event (pure: the tests feed recorded streams through it). `end()` gives the
 * call's result or throws its error.
 */
export class StreamState {
  text = '';
  stop = '';
  category: string | null | undefined;
  model = '';
  fallbackTo: string | undefined;
  tokens: Tokens = { ...NO_TOKENS };
  iterations: { type: string; model?: string; tokens: Tokens }[] | undefined;
  error: string | undefined;
  /** Track DG7: the phase and the answer's characters so far (the progress card). */
  phase: CallPhase = 'waiting';
  chars = 0;
  private blocks = new Map<number, string>();

  /** Track DG7: the progress so far. */
  progress(): CallProgress {
    return { phase: this.phase, chars: this.chars, tokens: Math.round(this.chars / ANSWER_CHARS_PER_TOKEN) };
  }

  feed(event: string, data: string): void {
    let d: Record<string, unknown>;
    try {
      d = JSON.parse(data) as Record<string, unknown>;
    } catch {
      return; // (a keep-alive or a line this reader does not know)
    }
    const type = typeof d.type === 'string' ? d.type : event;
    switch (type) {
      case 'message_start': {
        const m = d.message as { model?: unknown; usage?: Record<string, unknown> } | undefined;
        if (typeof m?.model === 'string') this.model = m.model;
        this.tokens = { ...this.tokens, ...tokensOf(m?.usage) };
        this.phase = 'thinking';
        return;
      }
      case 'content_block_start': {
        const b = d.content_block as { type?: unknown; to?: { model?: unknown } } | undefined;
        const kind = typeof b?.type === 'string' ? b.type : '';
        this.blocks.set(num(d.index), kind);
        if (kind === 'fallback' && typeof b?.to?.model === 'string') this.fallbackTo = b.to.model;
        if (kind === 'thinking' || kind === 'redacted_thinking') this.phase = 'thinking';
        else if (kind === 'text') this.phase = 'writing';
        return;
      }
      case 'content_block_delta': {
        const delta = d.delta as { type?: unknown; text?: unknown } | undefined;
        if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
          this.text += delta.text;
          this.chars += delta.text.length;
          this.phase = 'writing';
        }
        return;
      }
      case 'message_delta': {
        const delta = d.delta as { stop_reason?: unknown; stop_details?: { category?: unknown } | null } | undefined;
        if (typeof delta?.stop_reason === 'string') this.stop = delta.stop_reason;
        if (delta?.stop_details && typeof delta.stop_details === 'object') this.category = typeof delta.stop_details.category === 'string' ? delta.stop_details.category : null;
        const u = d.usage as Record<string, unknown> | undefined;
        this.tokens = { ...this.tokens, ...tokensOf(u) };
        if (Array.isArray(u?.iterations)) {
          this.iterations = (u.iterations as Record<string, unknown>[]).map((it) => ({ type: typeof it.type === 'string' ? it.type : 'message', ...(typeof it.model === 'string' ? { model: it.model } : {}), tokens: { ...NO_TOKENS, ...tokensOf(it) } }));
        }
        return;
      }
      case 'error': {
        const e = d.error as { type?: unknown; message?: unknown } | undefined;
        this.error = `${typeof e?.type === 'string' ? e.type : 'error'}${typeof e?.message === 'string' ? `: ${e.message}` : ''}`;
        return;
      }
      default:
        return;
    }
  }

  /** The served-by model when a fallback ran (a fallback_message iteration, else a fallback block). */
  fallback(): string | undefined {
    const it = this.iterations?.find((i) => i.type === 'fallback_message');
    if (it) return it.model ?? this.model;
    return this.fallbackTo;
  }

  /** The cost: each iteration at its own model's prices when the usage itemises them, else the top-level usage. */
  cost(requested: string): { usd: number; estimated: boolean } {
    if (this.iterations?.length) {
      let usd = 0;
      let estimated = false;
      for (const it of this.iterations) {
        const c = costOf(it.tokens, it.model ?? (it.type === 'fallback_message' ? this.model || requested : requested));
        usd += c.usd;
        estimated ||= c.estimated;
      }
      return { usd, estimated };
    }
    return costOf(this.tokens, this.model || requested);
  }
}

export interface CallOptions {
  key: string;
  keySource: 'env' | 'file';
  fetch?: typeof fetch;
  log?: Logger;
  now?: () => number;
  /** Track DG7: the owner's cancel (`!design cancel`): the call is cut and what it cost so far is said. */
  signal?: AbortSignal;
  /** Track DG7: the progress after each chunk of the stream (the phase, the answer's characters). */
  onProgress?: (p: CallProgress) => void;
}

const TIMEOUT_NAMES = new Set(['TimeoutError', 'AbortError']);

/** Track DG7: the least a cut call cost: its input as message_start said, the answer's tokens as streamed (thinking is not told). */
function cutCost(st: StreamState, model: string): number {
  const out = Math.max(st.tokens.output, st.progress().tokens);
  const s = new StreamState();
  s.model = st.model;
  s.tokens = { ...st.tokens, output: out };
  return s.cost(model).usd;
}

/** One streamed design call: the answer, its stop and its cost; a DesignApiError (a plain chat line) for anything else. */
export async function callDesign(r: DesignRequest, o: CallOptions): Promise<DesignCall> {
  const f = o.fetch ?? fetch;
  const log = o.log ?? silentLogger;
  const now = o.now ?? Date.now;
  const t0 = now();
  const secs = Math.round(r.timeoutMs / 1000);
  const signal = o.signal ? AbortSignal.any([AbortSignal.timeout(r.timeoutMs), o.signal]) : AbortSignal.timeout(r.timeoutMs);
  const cancelled = (): boolean => o.signal?.aborted === true;
  let res: Response;
  try {
    if (cancelled()) throw new DesignApiError('cancelled', 0, true);
    res = await f(ANTHROPIC_MESSAGES_URL, {
      method: 'POST',
      headers: { ...designHeaders(r.model), 'x-api-key': o.key },
      body: JSON.stringify(designBody(r)),
      signal,
    });
  } catch (e) {
    if (cancelled()) throw new DesignApiError('cancelled', 0, true);
    if (e instanceof Error && TIMEOUT_NAMES.has(e.name)) throw new DesignApiError(`the Claude API did not answer within ${secs} s: try again, or raise design.timeoutMs`);
    const cause = e instanceof Error && e.cause instanceof Error ? e.cause.message : e instanceof Error ? e.message : String(e);
    throw new DesignApiError(`cannot reach the Claude API (${scrubKey(cause, o.key).slice(0, 80)}): check this machine's internet connection`);
  }
  if (!res.ok) {
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      body = undefined;
    }
    const ctx: ResponseContext = { status: res.status, model: r.model, maxTokens: r.maxTokens, keySource: o.keySource, retryAfter: res.headers.get('retry-after'), key: o.key, setting: 'design' };
    const line = errorLine(body, ctx);
    log.warn(`design: ${r.model}: HTTP ${res.status}: ${scrubKey(line, o.key)}`);
    throw new DesignApiError(line);
  }
  const st = new StreamState();
  try {
    if (!res.body) throw new DesignApiError('the Claude API answered with no stream: try again');
    const decoder = new TextDecoder();
    let buf = '';
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buf += decoder.decode(chunk, { stream: true });
      const cut = buf.lastIndexOf('\n\n');
      if (cut < 0) continue;
      for (const ev of sseEvents(buf.slice(0, cut))) st.feed(ev.event, ev.data);
      buf = buf.slice(cut + 2);
      o.onProgress?.(st.progress());
      if (cancelled()) throw new DesignApiError('cancelled', 0, true);
    }
    buf += decoder.decode();
    for (const ev of sseEvents(buf)) st.feed(ev.event, ev.data);
  } catch (e) {
    if (cancelled()) {
      const least = cutCost(st, r.model);
      log.info(`design: ${st.model || r.model} cancelled by the owner after ${now() - t0} ms: input ${st.tokens.input}, cache write ${st.tokens.cacheWrite}, answer ${st.chars} characters, at least $${least.toFixed(4)}`);
      throw new DesignApiError('cancelled', least, true);
    }
    const spent = st.cost(r.model).usd;
    if (e instanceof DesignApiError) throw new DesignApiError(e.message, spent);
    if (e instanceof Error && TIMEOUT_NAMES.has(e.name)) throw new DesignApiError(`the Claude API did not finish the design within ${secs} s: try again, or raise design.timeoutMs`, spent);
    throw new DesignApiError(`the answer stream broke off (${scrubKey(e instanceof Error ? e.message : String(e), o.key).slice(0, 80)}): try again`, spent);
  }
  const c = st.cost(r.model);
  const ms = now() - t0;
  log.info(`design: ${st.model || r.model} usage: input ${st.tokens.input}, cache read ${st.tokens.cacheRead}, cache write ${st.tokens.cacheWrite}, output ${st.tokens.output}, stop ${st.stop || 'none'}${st.fallback() ? `, served by ${st.fallback()}` : ''}, $${c.usd.toFixed(4)} (${ms} ms)`);
  if (st.error) throw new DesignApiError(`the Claude API stopped the answer (${scrubKey(st.error, o.key).slice(0, 100)}): try again in a minute`, c.usd);
  if (!st.stop) throw new DesignApiError('the answer stream ended before the answer did: try again', c.usd);
  const fb = st.fallback();
  return {
    text: st.text,
    stop: st.stop,
    ...(st.stop === 'refusal' ? { refusal: { category: st.category ?? null } } : {}),
    model: st.model || r.model,
    ...(fb ? { fallback: fb } : {}),
    tokens: st.tokens,
    usd: c.usd,
    estimated: c.estimated,
    ms,
  };
}
