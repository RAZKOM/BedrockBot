// decision 0170, docs/dev/design.md: `!design` from the request to a checked, saved design: the call (a fake fetch with
// recorded streams; never the real API), the answer parsed and placed, the site read, the checks, the repair rounds, the
// files and the month's spend, the command's lines, and `!build design <name>`'s dig-out spec.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { silentLogger } from '../../../src/log.ts';
import { DESIGN_MODELS, FALLBACK_BETA, MODEL_SPECS, PRICES, StreamState, callDesign, costOf, designBody, designHeaders, sseEvents, usdText, type DesignCall, type DesignRequest } from '../../../src/skills/build/design/api.ts';
import { designPlaces, parseAnswer, placeAnswer, type DesignFile } from '../../../src/skills/build/design/answer.ts';
import { checkDesign, paletteErrors } from '../../../src/skills/build/design/check.ts';
import { DESIGN_JOB_MODELS, DesignConfigSchema, resolveDesignConfig } from '../../../src/skills/build/design/config.ts';
import { REPAIR_ROUNDS, runDesigner, type DesignerDeps } from '../../../src/skills/build/design/designer.ts';
import { designSystem, materialsText } from '../../../src/skills/build/design/prompt.ts';
import { loadPresets, type Preset } from '../../../src/skills/build/design/presets.ts';
import { readSite, sitePlanFor, siteText } from '../../../src/skills/build/design/site.ts';
import { addSpend, designPath, forgetDesign, freeName, listDesigns, loadDesign, monthByModel, monthSpend, saveDesign, spendFile } from '../../../src/skills/build/design/store.ts';
import { blockSchema } from '../../../src/skills/build/formats/java.ts';
import { parseSpec, presetPlace } from '../../../src/skills/build/spec.ts';
import { bytes } from '../../../src/skills/build/reply.ts';
import { CARRIED_ONLY_RE, DesignCommand, JOB_OF, billSummary, modelsText, type DesignHost } from '../../../src/chat/commands-design.ts';
import type { Sender } from '../../../src/chat/chat.ts';
import { flatHouse, gapBridge, scenePrompt, stoneHouse, canGetOf } from './design-scenes.ts';

/** The presets that ship with the bot, and the system block with them. */
const PRESETS = loadPresets().presets;
const DESIGN_SYSTEM = designSystem(PRESETS);

const KEY = `sk-ant-api03-${'x'.repeat(93)}AA`;
const schema = blockSchema()!;

/** An SSE stream of events. */
function sse(events: readonly (readonly [string, unknown])[]): string {
  return events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('');
}

interface StreamOpts {
  stop?: string;
  model?: string;
  usage?: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
  category?: string | null;
  iterations?: Record<string, unknown>[];
  thinking?: boolean;
}

/** The stream of an answer `text` (in a few deltas, a thinking block before it when asked). */
function answerStream(text: string, o: StreamOpts = {}): string {
  const u = o.usage ?? { input: 900, output: 1200, cacheRead: 0, cacheWrite: 2400 };
  const parts = [text.slice(0, 7), text.slice(7, 40), text.slice(40)].filter((p) => p.length);
  const ev: [string, unknown][] = [['message_start', { type: 'message_start', message: { model: o.model ?? 'claude-fable-5-2', usage: { input_tokens: u.input, cache_read_input_tokens: u.cacheRead ?? 0, cache_creation_input_tokens: u.cacheWrite ?? 0, output_tokens: 1 } } }]];
  let i = 0;
  if (o.thinking) {
    ev.push(['content_block_start', { type: 'content_block_start', index: i, content_block: { type: 'thinking', thinking: '' } }]);
    ev.push(['content_block_delta', { type: 'content_block_delta', index: i, delta: { type: 'thinking_delta', thinking: 'a house, then a roof' } }]);
    ev.push(['content_block_stop', { type: 'content_block_stop', index: i }]);
    i++;
  }
  ev.push(['content_block_start', { type: 'content_block_start', index: i, content_block: { type: 'text', text: '' } }]);
  for (const p of parts) ev.push(['content_block_delta', { type: 'content_block_delta', index: i, delta: { type: 'text_delta', text: p } }]);
  ev.push(['content_block_stop', { type: 'content_block_stop', index: i }]);
  ev.push(['ping', { type: 'ping' }]);
  ev.push(['message_delta', { type: 'message_delta', delta: { stop_reason: o.stop ?? 'end_turn', ...(o.category !== undefined ? { stop_details: { type: 'refusal', category: o.category } } : {}) }, usage: { output_tokens: u.output, ...(o.iterations ? { iterations: o.iterations } : {}) } }]);
  ev.push(['message_stop', { type: 'message_stop' }]);
  return sse(ev);
}

/** A Response streaming `text` in chunks of `size` bytes (events cut across chunks). */
function streamed(text: string, size = 37): Response {
  const buf = new TextEncoder().encode(text);
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (let k = 0; k < buf.length; k += size) c.enqueue(buf.slice(k, k + size));
      c.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

/** A fetch answering each call with the next of `answers` (an SSE text, or a status and a JSON body). */
function fakeFetch(answers: (string | { status: number; json: unknown })[], sent: Sent[] = []): typeof fetch {
  let n = 0;
  return (async (url: string | URL, init?: RequestInit) => {
    await Promise.resolve();
    sent.push({ url: String(url), headers: init?.headers as Record<string, string>, body: JSON.parse(init?.body as string) as Record<string, unknown> });
    const a = answers[Math.min(n++, answers.length - 1)]!;
    if (typeof a === 'string') return streamed(a);
    return new Response(JSON.stringify(a.json), { status: a.status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

const req = (o: Partial<DesignRequest> = {}): DesignRequest => ({ model: 'claude-fable-5-2', effort: 'high', maxTokens: 64_000, timeoutMs: 60_000, system: DESIGN_SYSTEM, messages: [{ role: 'user', content: 'x' }], ...o });

/** The system prompt's first worked example (a 5 x 5 hut), as an answer. */
const HUT = /^EXAMPLE 1[\s\S]*?\n(\{.*\})$/m.exec(DESIGN_SYSTEM)![1]!;
/** The second (a cellar dug four blocks down with a stairway). */
const CELLAR = /^EXAMPLE 2[\s\S]*?\n(\{.*\})$/m.exec(DESIGN_SYSTEM)![1]!;

describe('the call (decision 0170: Node fetch, streamed, no SDK)', () => {
  it('the body: effort, the fallbacks, the cached system block; no thinking, no sampling, no prefill', () => {
    const b = designBody(req());
    expect(Object.keys(b).sort()).toEqual(['fallbacks', 'max_tokens', 'messages', 'model', 'output_config', 'stream', 'system']);
    expect(b).toMatchObject({ model: 'claude-fable-5-2', max_tokens: 64_000, stream: true, output_config: { effort: 'high' }, fallbacks: 'default' });
    expect(b.system).toEqual([{ type: 'text', text: DESIGN_SYSTEM, cache_control: { type: 'ephemeral' } }]);
    for (const k of ['thinking', 'temperature', 'top_p', 'top_k']) expect(b, k).not.toHaveProperty(k);
  });

  it('decision 0170 addendum 3: each model asked its own way; every allowed model priced', () => {
    // Opus 5.5 and Sonnet 5.5: adaptive thinking (a budget is refused), the fallback with its beta
    for (const model of ['claude-opus-5-5', 'claude-sonnet-5-5']) {
      const b = designBody(req({ model }));
      expect(b, model).toMatchObject({ model, thinking: { type: 'adaptive' }, output_config: { effort: 'high' }, fallbacks: 'default' });
      expect(JSON.stringify(b), model).not.toMatch(/budget_tokens|temperature|top_p|top_k/);
      expect(designHeaders(model)['anthropic-beta'], model).toBe(FALLBACK_BETA);
    }
    // Haiku 5.5: adaptive, no server-side fallback (neither the field nor its beta)
    const h = designBody(req({ model: 'claude-haiku-5-5' }));
    expect(h).toMatchObject({ thinking: { type: 'adaptive' } });
    expect(h).not.toHaveProperty('fallbacks');
    expect(designHeaders('claude-haiku-5-5')).not.toHaveProperty('anthropic-beta');
    // Fable 5.2: no thinking field
    expect(designBody(req({ model: 'claude-fable-5-2' }))).not.toHaveProperty('thinking');
    for (const m of DESIGN_MODELS) {
      expect(PRICES[m], m).toBeDefined();
      expect(MODEL_SPECS[m].short, m).toMatch(/^(Fable|Opus|Sonnet|Haiku) \d\.\d$/);
      // a 5-minute cache write is 1.25 x input
      expect(PRICES[m]!.cacheWrite, m).toBeCloseTo(PRICES[m]!.input * 1.25, 9);
    }
    expect(costOf({ input: 1e6, output: 1e6, cacheRead: 1e6, cacheWrite: 0 }, 'claude-sonnet-5-5').usd).toBeCloseTo(2 + 10 + 0.1, 9);
    // Haiku 5.5 over 100 000 prompt tokens (cache reads count): the long prices, 5 x
    expect(costOf({ input: 50_000, output: 0, cacheRead: 50_000, cacheWrite: 0 }, 'claude-haiku-5-5').usd).toBeCloseTo((50_000 * 0.1 + 50_000 * 0.01) / 1e6, 12);
    expect(costOf({ input: 50_000, output: 0, cacheRead: 50_001, cacheWrite: 0 }, 'claude-haiku-5-5').usd).toBeCloseTo((50_000 * 0.5 + 50_001 * 0.05) / 1e6, 12);
  });

  it('streams the answer across chunk cuts, sends the key, version and fallback beta, and prices the usage', async () => {
    const sent: Sent[] = [];
    const c = await callDesign(req(), { key: KEY, keySource: 'file', fetch: fakeFetch([answerStream(HUT, { thinking: true, usage: { input: 1000, output: 5000, cacheRead: 0, cacheWrite: 2000 } })], sent) });
    expect(c.text).toBe(HUT); // (the thinking block is not the answer)
    expect(c.stop).toBe('end_turn');
    expect(c.model).toBe('claude-fable-5-2');
    expect(c.fallback).toBeUndefined();
    expect(c.usd).toBeCloseTo((1000 * 8 + 5000 * 40 + 2000 * 10) / 1e6, 9);
    expect(sent[0]!.url).toBe('https://api.anthropic.com/v1/messages');
    expect(sent[0]!.headers).toMatchObject({ 'x-api-key': KEY, 'anthropic-beta': FALLBACK_BETA, 'content-type': 'application/json' });
    expect(sent[0]!.headers['anthropic-version']).toBeTruthy();
  });

  it('a refusal is an answer with its category; a cut answer says max_tokens', async () => {
    const r = await callDesign(req(), { key: KEY, keySource: 'env', fetch: fakeFetch([answerStream('', { stop: 'refusal', category: 'other' })]) });
    expect(r.stop).toBe('refusal');
    expect(r.refusal).toEqual({ category: 'other' });
    const cut = await callDesign(req(), { key: KEY, keySource: 'env', fetch: fakeFetch([answerStream('{"name":"x","layers":[["ccc', { stop: 'max_tokens' })]) });
    expect(cut.stop).toBe('max_tokens');
  });

  it('a fallback model that served the answer is named, and each iteration is priced at its own model', async () => {
    const iterations = [
      { type: 'message', model: 'claude-fable-5-2', input_tokens: 1000, output_tokens: 200 },
      { type: 'fallback_message', model: 'claude-opus-5-5', input_tokens: 1000, output_tokens: 3000 },
    ];
    const c = await callDesign(req(), { key: KEY, keySource: 'env', fetch: fakeFetch([answerStream(HUT, { iterations, usage: { input: 2000, output: 3200 } })]) });
    expect(c.fallback).toBe('claude-opus-5-5');
    expect(c.usd).toBeCloseTo((1000 * 8 + 200 * 40) / 1e6 + (1000 * 4 + 3000 * 20) / 1e6, 9);
    expect(c.estimated).toBe(false);
    // (a model the table does not list: the design model's prices, said as an estimate)
    expect(costOf({ input: 1e6, output: 0, cacheRead: 0, cacheWrite: 0 }, 'claude-unknown')).toEqual({ usd: PRICES['claude-fable-5-2']!.input, estimated: true });
  });

  it('a fallback block mid-stream: the text goes on after it, the served-by model is named', () => {
    const st = new StreamState();
    const text = sse([
      ['message_start', { type: 'message_start', message: { model: 'claude-fable-5-2', usage: { input_tokens: 10, output_tokens: 1 } } }],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '{"name":' } }],
      ['content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'fallback', from: { model: 'claude-fable-5-2' }, to: { model: 'claude-opus-5-5' } } }],
      ['content_block_start', { type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: '"hut"}' } }],
      ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 30 } }],
    ]);
    for (const e of sseEvents(text)) st.feed(e.event, e.data);
    expect(st.text).toBe('{"name":"hut"}');
    expect(st.fallback()).toBe('claude-opus-5-5');
  });

  it('errors are chat lines naming design.model, never the key; a stream error keeps what was spent', async () => {
    await expect(callDesign(req({ model: 'claude-nope' }), { key: KEY, keySource: 'file', fetch: fakeFetch([{ status: 404, json: { type: 'error', error: { type: 'not_found_error', message: 'model: claude-nope' } } }]) })).rejects.toThrow(/design\.model/);
    const e401 = (await callDesign(req(), { key: KEY, keySource: 'file', fetch: fakeFetch([{ status: 401, json: { type: 'error', error: { type: 'authentication_error', message: `invalid x-api-key ${KEY}` } } }]) }).catch((e: unknown) => e)) as Error;
    expect(e401).toBeInstanceOf(Error);
    expect(e401.message).not.toContain(KEY);
    const broken = `${answerStream(HUT).split('event: message_delta')[0]}event: error\ndata: ${JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })}\n\n`;
    const e = (await callDesign(req(), { key: KEY, keySource: 'file', fetch: fakeFetch([broken]) }).catch((x: unknown) => x)) as Error & { usd: number };
    expect(e.message).toMatch(/overloaded_error/);
    expect(e.usd).toBeGreaterThan(0);
  });

  it('usdText: cents, and a tenth of a cent under one', () => {
    expect(usdText(0.4249)).toBe('$0.42');
    expect(usdText(0.0042)).toBe('$0.004');
    expect(usdText(0)).toBe('$0.00');
  });
});

describe('the answer: parsed, turned and placed at the site', () => {
  it('a fenced or prose-wrapped JSON object parses; a bad one says what is wrong', () => {
    expect(parseAnswer('```json\n' + HUT + '\n```').ok).toBe(true);
    expect(parseAnswer(`Here is the design:\n${HUT}\nEnjoy.`).ok).toBe(true);
    const bad = parseAnswer('{"name":"Hut!","about":"x","origin":[0,0,0],"rotation":45,"layers":[["c"]],"legend":{"c":"stone"}}');
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.join(' | ')).toMatch(/name: .*rotation/);
    const none = parseAnswer('no json here');
    expect(none.ok ? [] : none.errors).toEqual(['the answer holds no JSON object']);
  });

  it('rotation turns the layers and the clear boxes alike, min corner at the origin; the clear frame pads the layers', () => {
    const a = parseAnswer(shape({ name: 'l', about: 'an L', origin: [5, 0, 5], rotation: 90, layers: [['ab']], legend: { a: 'stone', b: 'dirt' }, clear: [[0, 0, 0, 0, 0, 2]] }));
    expect(a.ok).toBe(true);
    if (!a.ok) return;
    const p = placeAnswer(a.answer, { x: 100, y: 64, z: 200 });
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    // the frame is 2 x 1 x 3 (x, y, z: the clear box reaches z 2); turned 90: 3 x 1 x 2 at 105 64 205
    expect(p.placed.size).toEqual({ x: 3, y: 1, z: 2 });
    expect(p.placed.layers[0]).toEqual(['ab', '', '']);
    const at = (n: string) => p.placed.places.find((b) => b.name === n)!.pos;
    // 90: [x, z] -> [sz-1-z, x]
    expect(at('stone')).toEqual({ x: 107, y: 64, z: 205 });
    expect(at('dirt')).toEqual({ x: 107, y: 64, z: 206 });
    expect(p.placed.clears.map((c) => `${c.x},${c.z}`).sort()).toEqual(['105,205', '106,205', '107,205']);
    // the saved file reads back to the same blocks
    const file = { name: 'l', layers: p.placed.layers, legend: p.placed.legend, at: [p.placed.at.x, p.placed.at.y, p.placed.at.z], rotation: p.placed.rotation } as DesignFile;
    expect(designPlaces(file).map((b) => `${b.name}@${b.pos.x},${b.pos.y},${b.pos.z}`).sort()).toEqual(p.placed.places.map((b) => `${b.name}@${b.pos.x},${b.pos.y},${b.pos.z}`).sort());
  });

  it('clear coordinates below 0 and a frame over 256 x 128 x 256 are refused', () => {
    const a = parseAnswer(shape({ name: 'x', about: 'x', origin: [0, 0, 0], rotation: 0, layers: [['a']], legend: { a: 'stone' }, clear: [[-1, 0, 0, 0, 0, 0], [0, 0, 0, 0, 140, 0]] }));
    if (!a.ok) throw new Error('parse');
    const p = placeAnswer(a.answer, { x: 0, y: 0, z: 0 });
    expect(p.ok ? [] : p.errors).toEqual(expect.arrayContaining([expect.stringMatching(/start at 0/), expect.stringMatching(/at most 256 x 128 x 256/)]));
  });
});

describe('the site the model reads', () => {
  it('flat ground: one line for the heights and the tops; the owner 2 in from the back edge, facing their way', () => {
    const { slice, request } = scenePrompt(flatHouse());
    expect(slice.side).toBe(32);
    expect(slice.site).toEqual({ x: 16, z: 2 });
    expect(slice.facing).toBe('south');
    expect(request).toContain('every column: 0');
    expect(request).toContain('every column: g');
    expect(request).toContain('facing south (+z)');
    expect(request.length).toBeLessThan(2000);
  });

  it('an underground request reads the layers under the ground: uniform ones in a line, a few ores by position', () => {
    const { slice, request } = scenePrompt(stoneHouse());
    expect(slice.plan.kind).toBe('dig');
    expect(slice.layers).toEqual({ from: -16, to: 0 });
    expect(request).toMatch(/y -2: all d\ny -3: same as y -2/);
    expect(request).toMatch(/y -5: all s except c at [0-9, ]+\(x,z\)/);
  });

  it('a gap: the columns over the water end lower, their top is water', () => {
    const { slice, request } = scenePrompt(gapBridge());
    expect(slice.ground[24 * 48 + 8]).toBe(-11);
    expect(slice.top[24 * 48 + 8]?.liquid).toBe('water');
    expect(request).toMatch(/z 1\.\.47: same as z 0/);
  });

  it('a place named (`at`): the site centred, the front facing the way given', () => {
    const s = readSite(flatHouse().world, { x: 0, y: -60, z: 0 }, 'west', sitePlanFor('a small hut'), { centred: true });
    expect(s.side).toBe(16);
    expect(s.site).toEqual({ x: 8, z: 8 });
    expect(siteText(s)).toContain('facing west (-x)');
  });

  it('the plan follows the words: dig, span, large, small', () => {
    expect(sitePlanFor('an underground house').kind).toBe('dig');
    expect(sitePlanFor('a bridge across this gap').kind).toBe('span');
    expect(sitePlanFor('a large mansion').side).toBe(48);
    expect(sitePlanFor('a small shed').side).toBe(16);
    // decision 0170 addendum 5: grand buildings, settlements and sizes named
    expect(sitePlanFor('a stone castle')).toEqual({ kind: 'surface', side: 128, depth: 16, up: 96 });
    expect(sitePlanFor('a big beautiful stone castle with four towers').side).toBe(192);
    expect(sitePlanFor('a huge cathedral').side).toBe(256);
    expect(sitePlanFor('a walled town with a market square').side).toBe(256);
    expect(sitePlanFor('a harbour with a lighthouse').side).toBe(256);
    expect(sitePlanFor('a 100 x 60 palace')).toEqual({ kind: 'surface', side: 116, depth: 16, up: 50 });
    expect(sitePlanFor('a tower 80 blocks tall').up).toBe(88);
    expect(sitePlanFor('a 300 wide wall').side).toBe(256);
    // (`across` in a size named is no span: a castle 70 across is not a bridge)
    expect(sitePlanFor('a big stone castle about 70 blocks across and at most 40 high')).toEqual({ kind: 'surface', side: 86, depth: 16, up: 48 });
    expect(sitePlanFor('a bridge 60 blocks long across this gap').kind).toBe('span');
    expect(CARRIED_ONLY_RE.test('using only the block types in your inventory')).toBe(true);
    expect(CARRIED_ONLY_RE.test('a nice house')).toBe(false);
  });
});

/** The checks on a scene for an answer text. */
function checked(sceneOf: () => ReturnType<typeof flatHouse>, json: string, edit?: (s: ReturnType<typeof flatHouse>) => void) {
  const scene = sceneOf();
  edit?.(scene);
  const p = scenePrompt(scene);
  const a = parseAnswer(json);
  if (!a.ok) throw new Error(a.errors.join('; '));
  const placed = placeAnswer(a.answer, p.slice.origin, PRESETS);
  if (!placed.ok) throw new Error(placed.errors.join('; '));
  return { ...p.check(placed.placed), placed: placed.placed, slice: p.slice };
}

/** An answer from flat fields: layers, legend and clear (or preset and repeat) go into its structure. */
function shape(o: Record<string, unknown>): string {
  const { layers, legend, clear, preset, repeat, ...rest } = o;
  return JSON.stringify({ ...rest, structure: preset !== undefined ? { preset, ...(repeat !== undefined ? { repeat } : {}) } : { layers, legend, ...(clear !== undefined ? { clear } : {}) } });
}
const design = (o: Record<string, unknown>) => shape({ name: 't', about: 't', origin: [10, 0, 10], rotation: 0, legend: { c: 'cobblestone' }, ...o });

describe('the checks before a design is kept', () => {
  it('the worked examples pass on their sites; the cellar digs its stairway and room', () => {
    const hut = checked(flatHouse, HUT);
    expect(hut.errors).toEqual([]);
    expect(hut.blocks).toBe(73);
    expect(Object.fromEntries(hut.need)).toEqual({ cobblestone: 41, oak_planks: 25, glass_pane: 5, wooden_door: 1, torch: 1, gravel: 3 });
    // (its footing fills no cell on flat ground: the ground's own blocks stay; its path is set into the grass, dug first)
    expect(hut.site.map((b) => b.name)).toEqual(['gravel', 'gravel', 'gravel']);
    expect(hut.digs).toHaveLength(3);
    const cellar = checked(stoneHouse, CELLAR);
    expect(cellar.errors).toEqual([]);
    expect(cellar.digs.length).toBe(33);
    // (highest first)
    expect(cellar.digs[0]!.y).toBeGreaterThanOrEqual(cellar.digs.at(-1)!.y);
  });

  it('block ids and states against the palette, with the Bedrock name of a Java one', () => {
    expect(paletteErrors('stone', undefined, schema)).toEqual([]);
    expect(paletteErrors('oak_door', undefined, schema)[0]).toMatch(/"oak_door" is not a Bedrock block id/);
    expect(paletteErrors('oak_stairs', { weirdo_direction: 7 }, schema)[0]).toMatch(/oak_stairs state weirdo_direction=7 is not one of 0, 1, 2, 3/);
    expect(paletteErrors('oak_stairs', { facing: 'north' }, schema)[0]).toMatch(/oak_stairs has no state "facing"/);
    expect(paletteErrors('oak_stairs', { upside_down_bit: true }, schema)).toEqual([]); // (a boolean is a byte)
    const r = checked(flatHouse, design({ layers: [['cxc']], legend: { c: 'cobblestone', x: 'bricks' } }));
    expect(r.errors.join(' ')).toMatch(/"bricks" is not a Bedrock block id/);
  });

  it('a part that floats, a falling block on nothing, a cell outside the site', () => {
    expect(checked(flatHouse, design({ origin: [10, 3, 10], layers: [['ccc']] })).errors.join(' ')).toMatch(/3 blocks float/);
    expect(checked(flatHouse, design({ origin: [10, 0, 10], layers: [['c'], ['.'], ['s']], legend: { c: 'cobblestone', s: 'sand' } })).errors.join(' ')).toMatch(/1 block that falls .* sand at x 10 y 2 z 10/);
    expect(checked(flatHouse, design({ origin: [30, 0, 10], layers: [['cccc']] })).errors.join(' ')).toMatch(/2 cells lie outside the site/);
  });

  it('a row of blocks clicked onto a face (logs on their side) starts from a block that is there before it', () => {
    // (two posts and a beam of logs along x over them: each log is clicked onto the east or west face of its
    // neighbour, and the row has no block at either end; measured on a test server: the builder left such a ridge out)
    const beam = (row: string) => design({ layers: [['c...c'], ['c...c'], [row]], legend: { c: 'cobblestone', X: { name: 'oak_log', states: { pillar_axis: 'x' } } } });
    const bad = checked(flatHouse, beam('XXXXX')).errors.join(' ');
    expect(bad).toMatch(/5 blocks have nothing to be placed against: .*oak_log at x 10 y 2 z 10 \(needs a block on its west or east side first\)/);
    expect(checked(flatHouse, beam('cXXXc')).errors).toEqual([]);
    // (an up-facing log over a post is clicked onto the post's top: there before it)
    expect(checked(flatHouse, design({ layers: [['c'], ['L']], legend: { c: 'cobblestone', L: { name: 'oak_log', states: { pillar_axis: 'y' } } } })).errors).toEqual([]);
  });

  it('never a cell over a block a player built', () => {
    const r = checked(flatHouse, design({ layers: [['ccc']] }), (s) => s.world.set({ x: 101 - 16 + 10, y: -60, z: 200 - 2 + 10 }, 'chest'));
    expect(r.errors.join(' ')).toMatch(/1 cell is a block a player built.*x 11 y 0 z 10 \(chest\)/);
  });

  it('a dig-out: never beside water, never under sand, always a way in from the open air', () => {
    // (the gap scene: the ravine's water at x 6..14 slice, y -12; a cell dug beside it)
    const wet = checked(gapBridge, design({ origin: [5, -12, 20], layers: [['']], clear: [[0, 0, 0, 0, 0, 0]] }));
    expect(wet.errors.join(' ')).toMatch(/touch(es)? water or lava/);
    const sealed = checked(stoneHouse, design({ origin: [10, -10, 10], layers: [['']], clear: [[0, 0, 0, 2, 1, 2]] }));
    expect(sealed.errors.join(' ')).toMatch(/no way in from the open air/);
    const sand = checked(stoneHouse, design({ origin: [10, -10, 10], layers: [['']], clear: [[0, 0, 0, 0, 1, 0]] }), (s) => s.world.set({ x: 110 - 2 + 10, y: 64 - 10 + 2, z: 200 - 12 + 10 }, 'sand'));
    expect(sand.errors.join(' ')).toMatch(/under sand or gravel/);
  });

  it('the bill: a kind the bot cannot get, or (only what it carries) more than it carries', () => {
    const r = checked(flatHouse, design({ layers: [['cc']], legend: { c: 'sponge' } }));
    expect(r.errors.join(' ')).toMatch(/sponge: 2 it cannot get/);
    const bridge = checked(gapBridge, design({ origin: [4, 0, 20], layers: [['c'.repeat(12)], ['c'.repeat(12)]], legend: { c: 'stone_bricks' } }));
    expect(bridge.errors).toEqual([]);
    const tooMany = checked(gapBridge, design({ origin: [4, -1, 20], layers: [['c'.repeat(12)], ['c'.repeat(12)], ['c'.repeat(12)], ['c'.repeat(12)], ['c'.repeat(12)], ['c'.repeat(12)]], legend: { c: 'stone_bricks' } }));
    expect(tooMany.errors.join(' ')).toMatch(/stone_bricks: 72 needed, 64 carried \(only what the bot carries\)/);
  });

  it('natural blocks in the design cells are dug first; cells of the same block are left', () => {
    const r = checked(stoneHouse, design({ origin: [10, -3, 10], layers: [['cs']], legend: { c: 'cobblestone', s: 'dirt' }, clear: [[0, 1, 0, 0, 3, 0]] }));
    // (cobblestone in dirt: dug first; dirt in dirt: left; the clear column over it up to the grass and the ground)
    const local = r.digs.map((c) => `${c.x - r.slice.origin.x},${c.y - r.slice.origin.y},${c.z - r.slice.origin.z}`);
    expect(local).toEqual(['10,-1,10', '10,-2,10', '10,-3,10']);
    expect(r.errors).toEqual([]);
  });
});

describe('the rounds: a failed check goes back to the model, at most twice', () => {
  const deps = (call: DesignerDeps['call'], o: Partial<DesignerDeps> = {}) => {
    const { slice, check } = scenePrompt(flatHouse());
    const spent: number[] = [];
    const d: DesignerDeps = { call, check, system: DESIGN_SYSTEM, presets: PRESETS, origin: slice.origin, spent: (u) => spent.push(u), model: 'claude-fable-5-2', effort: 'high', maxTokens: 64_000, timeoutMs: 60_000, log: silentLogger, ...o };
    return { d, spent };
  };
  /** A fake call answering with `f`'s result. */
  const by = (f: (r: DesignRequest) => DesignCall): DesignerDeps['call'] => (r) => Promise.resolve(f(r));
  const reply = (text: string, stop = 'end_turn', usd = 0.5): DesignCall => ({ text, stop, model: 'claude-fable-5-2', tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, usd, estimated: false, ms: 5 });

  it('a broken answer, then a fixed one: kept after one repair; the second call carries the answer and the errors', async () => {
    const seen: DesignRequest[] = [];
    const answers = [reply(design({ origin: [10, 4, 10], layers: [['ccc']] })), reply(HUT)];
    const { d, spent } = deps(
      by((r) => {
        seen.push(structuredClone(r));
        return answers.shift()!;
      }),
    );
    const out = await runDesigner('MATERIALS', 'SITE', d);
    expect(out.kind).toBe('ok');
    if (out.kind === 'ok') expect(out.repairs).toBe(1);
    expect(spent).toEqual([0.5, 0.5]);
    expect(seen[1]!.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(seen[1]!.messages[1]!.content).toContain('"origin":[10,4,10]');
    expect(seen[1]!.messages[2]!.content as string).toMatch(/cannot be built as it is:\n- 3 blocks float/);
    // (the materials block cached, the site after the breakpoint)
    expect(seen[0]!.messages[0]!.content).toEqual([{ type: 'text', text: 'MATERIALS', cache_control: { type: 'ephemeral' } }, { type: 'text', text: 'SITE' }]);
  });

  it('decision 0170 addendum 3: the first round asks the job\'s model, a repair round the repair model; each call\'s cost goes to its model', async () => {
    const asked: string[] = [];
    const answers = [design({ origin: [10, 4, 10], layers: [['ccc']] }), HUT];
    const spentBy: [number, string][] = [];
    const { d } = deps(
      by((r) => {
        asked.push(r.model);
        return { ...reply(answers.shift()!), model: r.model };
      }),
      { model: 'claude-fable-5-2', repairModel: 'claude-sonnet-5-5', spent: (u, m) => spentBy.push([u, m]) },
    );
    const out = await runDesigner('M', 'S', d);
    expect(asked).toEqual(['claude-fable-5-2', 'claude-sonnet-5-5']);
    expect(out).toMatchObject({ kind: 'ok', calls: 2, model: 'claude-sonnet-5-5', models: ['claude-fable-5-2', 'claude-sonnet-5-5'] });
    expect(spentBy).toEqual([[0.5, 'claude-fable-5-2'], [0.5, 'claude-sonnet-5-5']]);
    expect(modelsText(out.models)).toBe('Fable 5.2, then Sonnet 5.5');
    expect(modelsText(['claude-opus-5-5', 'claude-opus-5-5', 'claude-opus-5-5'])).toBe('Opus 5.5');
    // (a fallback's served-by model is the call's model)
    const fb = await runDesigner('M', 'S', deps(by((r) => ({ ...reply(HUT), model: r.model, fallback: 'claude-opus-4-8' }))).d);
    expect(fb.models).toEqual(['claude-opus-4-8']);
    expect(JOB_OF).toEqual({ new: 'draw', from: 'fit', bridge: 'bridge', change: 'change', swap: 'change', turn: 'change' }); // (Track DG6: a swap makes no call; Track DG7: nor a turn)
  });

  it(`never kept after ${REPAIR_ROUNDS} repairs: the errors said`, async () => {
    let n = 0;
    const { d } = deps(
      by(() => {
        n++;
        return reply('not json');
      }),
    );
    const out = await runDesigner('M', 'S', d);
    expect(n).toBe(REPAIR_ROUNDS + 1);
    expect(out).toMatchObject({ kind: 'failed', calls: 3, errors: ['the answer holds no JSON object'] });
    expect(out.usd).toBeCloseTo(1.5);
  });

  it('a cut answer and a refusal end at once (no repair round)', async () => {
    let n = 0;
    const cutCall = by(() => {
      n++;
      return reply('{"name":', 'max_tokens');
    });
    const cut = await runDesigner('M', 'S', deps(cutCall).d);
    expect(cut.kind).toBe('cut');
    expect(n).toBe(1);
    const refused = await runDesigner('M', 'S', deps(by(() => ({ ...reply('', 'refusal'), refusal: { category: 'other' } }))).d);
    expect(refused).toMatchObject({ kind: 'refused', category: 'other' });
  });

  it("the month's budget gone before a repair: no more calls", async () => {
    let n = 0;
    const call = by(() => {
      n++;
      return reply('x');
    });
    const out = await runDesigner('M', 'S', { ...deps(call).d, mayCall: () => false });
    expect(n).toBe(1);
    expect(out.kind).toBe('failed');
    expect(out.kind === 'failed' ? out.why : '').toMatch(/budget ran out/);
  });
});

describe('the files: designs and the month\'s spend', () => {
  const dir = mkdtempSync(join(tmpdir(), 'design-store-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const d = (name: string, created: string): DesignFile => ({ format: 'bedrockbot-design', version: 2, name, about: 'a', layers: [['c']], legend: { c: 'stone' }, at: [0, 0, 0], rotation: 0, digs: [], site: [], size: [1, 1, 1], asked: { x: 0, y: 0, z: 0, facing: 'south' }, request: 'r', model: 'm', usd: 0.1, created, blocks: 1, siteBlocks: 0 });

  it('save, list newest first, load, forget; no path from a name', () => {
    const designs = join(dir, 'build', 'designs');
    saveDesign(designs, d('hut', '2026-12-01T00:00:00.000Z'));
    saveDesign(designs, d('cellar', '2026-12-02T00:00:00.000Z'));
    expect(listDesigns(designs).map((x) => x.name)).toEqual(['cellar', 'hut']);
    expect(loadDesign(designs, 'hut')?.about).toBe('a');
    expect(loadDesign(designs, '../hut')).toBeUndefined();
    expect(() => designPath(designs, '../../x')).toThrow(/no design name/);
    expect(forgetDesign(designs, 'hut')).toBe(true);
    expect(forgetDesign(designs, 'hut')).toBe(false);
    expect(freeName('cellar', (n) => n === 'cellar' || n === 'cellar_2')).toBe('cellar_3');
    expect(freeName('Big House!', () => false)).toBe('big_house_');
  });

  it('the spend: by UTC month, every call counted', () => {
    const f = spendFile(join(dir, 'build', 'designs'));
    expect(f).toBe(join(dir, 'build', 'design-spend.json'));
    const dec = Date.UTC(2026, 11, 9);
    addSpend(f, 0.5, dec);
    addSpend(f, 0.25, dec);
    addSpend(f, 1, Date.UTC(2027, 0, 1));
    expect(monthSpend(f, dec)).toEqual({ usd: 0.75, calls: 2 });
    expect(monthSpend(f, Date.UTC(2027, 0, 5))).toEqual({ usd: 1, calls: 1 });
    expect(JSON.parse(readFileSync(f, 'utf8'))).toHaveProperty('months');
    // decision 0170 addendum 3: by model too; the calls counted before models were are the rest
    expect(monthByModel(f, dec)).toEqual([{ model: 'unknown', usd: 0.75, calls: 2 }]);
    addSpend(f, 0.1, dec, 'claude-sonnet-5-5');
    addSpend(f, 0.3, dec, 'claude-fable-5-2');
    addSpend(f, 0.05, dec, 'claude-sonnet-5-5');
    expect(monthSpend(f, dec)).toEqual({ usd: 1.2, calls: 5 });
    const by = monthByModel(f, dec);
    expect(by.map((x) => [x.model, x.calls])).toEqual([['unknown', 2], ['claude-fable-5-2', 1], ['claude-sonnet-5-5', 2]]);
    expect(by.reduce((s, x) => s + x.usd, 0)).toBeCloseTo(1.2, 9);
    expect(monthByModel(f, Date.UTC(2027, 5, 1))).toEqual([]);
  });

  it('the config block: defaults and bounds', () => {
    // decision 0170 addendum 3: draw on Fable 5.2 (the owner's word: the look), the rest as measured
    expect(DESIGN_JOB_MODELS).toEqual({ draw: 'claude-fable-5-2', fit: 'claude-sonnet-5-5', bridge: 'claude-opus-5-5', change: 'claude-opus-5-5', repair: 'claude-sonnet-5-5' });
    expect(resolveDesignConfig(undefined)).toEqual({ models: DESIGN_JOB_MODELS, effort: 'high', largeEffort: 'medium', timeoutMs: 600_000, maxTokens: 64_000, monthlyUsd: 40 });
    // (a job named wins over `model`, `model` over the measured default)
    expect(resolveDesignConfig({ model: 'claude-opus-5-5', models: { draw: 'claude-sonnet-5-5' } }).models).toEqual({ draw: 'claude-sonnet-5-5', fit: 'claude-opus-5-5', bridge: 'claude-opus-5-5', change: 'claude-opus-5-5', repair: 'claude-opus-5-5' });
    expect(DesignConfigSchema.safeParse({ model: 'claude-fable-5-2' }).success).toBe(true);
    expect(DesignConfigSchema.safeParse({ models: { draw: 'claude-nope' } }).success).toBe(false);
    expect(DesignConfigSchema.safeParse({ models: { paint: 'claude-opus-5-5' } }).success).toBe(false);
    expect(resolveDesignConfig({ monthlyUsd: 5, effort: 'xhigh' })).toMatchObject({ monthlyUsd: 5, effort: 'xhigh', largeEffort: 'medium' });
    expect(resolveDesignConfig({ largeEffort: 'high' }).largeEffort).toBe('high');
  });
});

describe('!design (the command, a fake host and fetch)', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'design-cmd-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  const owner: Sender = { kind: 'player', name: 'Owner', xuid: '1' };

  function host(o: Partial<DesignHost> & { answers?: (string | { status: number; json: unknown })[]; sent?: Sent[] } = {}): DesignHost {
    const scene = flatHouse();
    let t = Date.UTC(2026, 11, 9, 12);
    return {
      config: resolveDesignConfig({ monthlyUsd: 2 }),
      dir: join(tmp, `c${Math.random().toString(36).slice(2)}`, 'build', 'designs'),
      key: () => ({ state: 'set', key: KEY, source: 'file' }),
      fetch: fakeFetch(o.answers ?? [answerStream(HUT)], o.sent),
      log: silentLogger,
      world: () => scene.world,
      asker: () => ({ pos: { x: scene.feet.x + 0.5, y: scene.feet.y, z: scene.feet.z + 0.5 }, yaw: 0 }),
      waypoint: (n) => (n === 'home' ? { x: 0, y: -60, z: 0 } : undefined),
      dimension: () => 0,
      stock: () => ({ carried: new Map(scene.carried), home: new Map(scene.home) }),
      canGet: (items) => canGetOf(items),
      bill: () => undefined,
      taken: () => false,
      presets: () => PRESETS,
      now: () => (t += 1000),
      schema,
      ...o,
    };
  }

  async function run(h: DesignHost, args: string[]): Promise<string[]> {
    const lines: string[] = [];
    const c = new DesignCommand(h);
    await c.run({ sender: owner, args, reply: (m) => lines.push(m) });
    return lines;
  }

  it('designs for where the owner stands: `designing` at once, then the name, the size and bill, the cost and the command', async () => {
    const sent: Sent[] = [];
    const h = host({ sent });
    const lines = await run(h, ['a', 'small', 'hut']);
    expect(lines[0]).toBe('designing "a small hut" (about a minute or more; the design comes in a later line)');
    expect(lines[1]).toMatch(/^design cobble_hut: a 5 x 5 cobblestone hut/);
    // Track DG6: two short lines (the owner: the chat says little, the panel the rest)
    expect(lines[2]).toBe('5 wide, 4 tall, 5 deep: 73 blocks + 3 for the ground work; missing 5 glass panes and 2 more kinds (I can get them); this design cost $0.08 by Fable 5.2; details and materials in the panel (Designs); !build design cobble_hut builds it');
    expect(lines).toHaveLength(3);
    for (const l of lines) expect(bytes(l)).toBeLessThanOrEqual(250);
    const saved = loadDesign(h.dir!, 'cobble_hut')!;
    expect(saved).toMatchObject({ name: 'cobble_hut', at: [98, -60, 203], rotation: 0, size: [5, 4, 5], blocks: 73, siteBlocks: 3, request: 'a small hut', asked: { facing: 'south' }, site: [{ block: 'gravel', cells: [[100, -61, 200], [100, -61, 201], [100, -61, 202]] }] });
    expect(monthSpend(spendFile(h.dir!), Date.UTC(2026, 11, 9)).calls).toBe(1);
    // the prompt: the materials of the bot, the site of the owner, the words
    const user = (sent[0]!.body.messages as { content: { text: string }[] }[])[0]!.content;
    expect(user[0]!.text).toMatch(/^MATERIALS .*\nCarried: cobblestone 128/);
    expect(user[1]!.text).toContain('REQUEST from the owner: a small hut');
    // a second one of the same name is the next free name
    expect((await run(h, ['a', 'small', 'hut']))[1]).toMatch(/^design cobble_hut_2:/);
  });

  it('`at <waypoint>` from anywhere (Discord, the panel); with no place and no owner near: says how', async () => {
    const h = host({ asker: () => undefined });
    expect(await run(h, ['a', 'hut'])).toEqual(['design: where? stand near me in the game, or say !design at <waypoint|x y z> <words>']);
    const lines = await run(h, ['at', 'home', 'a', 'small', 'hut']);
    expect(lines[1]).toMatch(/^design cobble_hut:/);
    expect(loadDesign(h.dir!, 'cobble_hut')!.at).toEqual([-2, -60, -3]);
    expect(await run(h, ['at', 'nowhere', 'a', 'hut'])).toEqual(['design: usage: !design at <waypoint|x y z> <words> (no waypoint nowhere)']);
  });

  it('no key, the budget spent, one at a time', async () => {
    expect(await run(host({ key: () => ({ state: 'unset' }) }), ['a', 'hut'])).toEqual([expect.stringMatching(/^design: no Claude API key/)]);
    const h = host();
    addSpend(spendFile(h.dir!), 2.5, Date.UTC(2026, 11, 9));
    expect(await run(h, ['a', 'hut'])).toEqual(["design: this month's designs cost $2.50 of the $2.00 budget (design.monthlyUsd): no more this month"]);
    expect(await run(h, ['cost'])).toEqual(['designs this month: $2.50 in 1 call of the $2.00 budget (design.monthlyUsd)']);
    const slow = host();
    const c = new DesignCommand(slow);
    const lines: string[] = [];
    const first = c.run({ sender: owner, args: ['a', 'hut'], reply: (m) => lines.push(m) });
    await c.run({ sender: owner, args: ['a', 'shed'], reply: (m) => lines.push(m) });
    await first;
    expect(lines[1]).toMatch(/^design: one at a time: designing \("a hut"\) for \d+ s \(!design status; !design cancel stops it\)$/);
  });

  it('decision 0170 addendum 3: the job\'s model is asked and named in the reply; `!design cost` splits the month by model', async () => {
    const sent: Sent[] = [];
    const sonnet = answerStream(HUT, { model: 'claude-sonnet-5-5' });
    const h = host({ sent, answers: [sonnet], config: resolveDesignConfig({ monthlyUsd: 2, models: { draw: 'claude-sonnet-5-5' } }) });
    const lines = await run(h, ['a', 'small', 'hut']);
    expect(sent[0]!.body).toMatchObject({ model: 'claude-sonnet-5-5', thinking: { type: 'adaptive' } });
    // 900 input, 2400 cache write, 1200 output at Sonnet 5.5's prices
    expect(lines[2]).toMatch(/; this design cost \$0\.02 by Sonnet 5\.5; details and materials in the panel \(Designs\); !build design cobble_hut builds it$/);
    expect(loadDesign(h.dir!, 'cobble_hut')!.model).toBe('claude-sonnet-5-5');
    addSpend(spendFile(h.dir!), 0.3, Date.UTC(2026, 11, 9), 'claude-fable-5-2');
    expect(await run(h, ['cost'])).toEqual(['designs this month: $0.32 in 2 calls of the $2.00 budget (design.monthlyUsd); by model: Fable 5.2 $0.30 in 1, Sonnet 5.5 $0.02 in 1']);
    // the default jobs: a new design asks the draw model
    const d: Sent[] = [];
    await run(host({ sent: d }), ['a', 'hut']);
    expect(d[0]!.body.model).toBe(DESIGN_JOB_MODELS.draw);
  });

  it('a refusal, a cut answer and a failed check say so, and cost what they cost', async () => {
    expect((await run(host({ answers: [answerStream('', { stop: 'refusal', category: 'other' })] }), ['a', 'hut']))[1]).toMatch(/^design: the model declined this request \(other\); nothing saved \(\$0\.08 by Fable 5\.2\)$/);
    expect((await run(host({ answers: [answerStream('{"name":"a', { stop: 'max_tokens' })] }), ['a', 'hut']))[1]).toMatch(/cut off at 64000 tokens/);
    const failed = await run(host({ answers: [answerStream(design({ origin: [10, 5, 10], layers: [['ccc']] }))] }), ['a', 'hut']);
    expect(failed[1]).toMatch(/^design: no buildable design after 3 rounds \(\$0\.24 by Fable 5\.2\); what was wrong: 3 blocks float/);
  });

  it('list and forget', async () => {
    const h = host();
    await run(h, ['a', 'hut']);
    expect(await run(h, ['list'])).toEqual(['designs (1, newest first; !build design <name> builds one): cobble_hut (5x4x5, 76 blocks, 3 dug)']);
    expect(await run(h, ['forget', 'cobble_hut'])).toEqual(['design cobble_hut forgotten']);
    expect(await run(h, ['list'])).toEqual(['no designs yet (!design <words>)']);
  });

  it('the bill summary: what is had, brought from home, got and not got', () => {
    const need = new Map([['cobblestone', 10]]);
    expect(billSummary(need, undefined)).toBe('all 1 kind carried');
    const b = { ok: false, items: [{ item: 'cobblestone', need: 10, loose: 4, boxed: 0, home: 6, make: 0, short: 0 }, { item: 'glass', need: 4, loose: 0, boxed: 0, home: 0, make: 4, how: 'smelt' as const, short: 0 }], cannot: [], bring: [], unbox: [], crafts: [], smelts: [], furnace: false, fuel: [], get: [] };
    expect(billSummary(need, b)).toBe('has 0 of 2 kinds; from home 6 cobblestone; to get 4 glass');
  });
});

describe('`!build design <name>` and `!build preset <name>`: the parts before the structure', () => {
  it('`design <name> dig` is a clear of the listed cells in their box; nothing to dig and no hook refuse', () => {
    const digs = [{ x: 1, y: 5, z: 1 }, { x: 3, y: 4, z: 2 }];
    const r = parseSpec(['design', 'cellar', 'dig', 'fetch'], { design: () => ({ digs, site: [] }) });
    expect(r.ok && r.spec).toMatchObject({ kind: 'clear', label: 'design cellar [dig out]', box: { min: { x: 1, y: 4, z: 1 }, max: { x: 3, y: 5, z: 2 } }, digs });
    expect(r.ok && r.fetch).toBe(true);
    expect(parseSpec(['design', 'cellar', 'dig'], { design: () => ({ digs: [], site: [] }) })).toEqual({ ok: false, error: 'design cellar digs nothing' });
    expect(parseSpec(['design', 'cellar'], { design: () => ({ digs, site: [] }) })).toEqual({ ok: false, error: 'usage: !build design <name> [fetch [skip missing]]' });
    const none = parseSpec(['design', 'cellar', 'dig'], {});
    expect(none.ok ? '' : none.error).toMatch(/config folder/);
  });

  it('`design <name> site` builds the site work\'s blocks left; none left is said', () => {
    const site = [{ pos: { x: 1, y: 0, z: 1 }, name: 'cobblestone' }, { pos: { x: 1, y: 1, z: 1 }, name: 'cobblestone' }];
    const r = parseSpec(['design', 'hut', 'site'], { design: () => ({ digs: [], site }) });
    expect(r.ok && r.spec).toMatchObject({ kind: 'file', label: 'design hut [site work]', places: site });
    expect(parseSpec(['design', 'hut', 'site'], { design: () => ({ digs: [], site: [] }) })).toEqual({ ok: false, error: 'design hut has no site work left' });
  });

  it('`preset <name> x y z rot dig` is a clear of the preset\'s cells to dig; `!build preset`\'s place and flags', () => {
    const digs = [{ x: 10, y: 63, z: 5 }];
    const r = parseSpec(['preset', 'starter_house', '10', '63', '5', '90', 'dig', 'fetch'], { preset: (n, at, rot) => (n === 'starter_house' && at.x === 10 && rot === 90 ? { digs } : 'no') });
    expect(r.ok && r.spec).toMatchObject({ kind: 'clear', label: 'preset starter_house at 10 63 5 (90) [dig out]', digs });
    expect(presetPlace(['preset', 'starter_house'], { x: 1.5, y: 64, z: -2.5 })).toEqual({ name: 'starter_house', at: { x: 1, y: 63, z: -3 }, rot: 0, flags: [] });
    expect(presetPlace(['preset', 'Tower', '~2', '~', '~-1', '270', 'fetch', 'skip', 'missing'], { x: 0, y: 64, z: 0 })).toEqual({ name: 'tower', at: { x: 2, y: 64, z: -1 }, rot: 270, flags: ['fetch', 'skip', 'missing'] });
    expect(presetPlace(['preset', 'tower', '45'], { x: 0, y: 64, z: 0 })).toBe('rotation must be 0, 90, 180 or 270, got "45"');
    expect(presetPlace(['preset'], undefined)).toMatch(/^usage: !build preset <name>/);
  });
});

describe('the materials block', () => {
  it('carried, home and what it gets; only the carried counts under `only what you carry`', () => {
    const m = materialsText({ carried: new Map([['cobblestone', 5]]), home: new Map(), canGet: ['stone'], carriedOnly: false });
    expect(m).toBe('MATERIALS (the blocks the bot has now, with counts):\nCarried: cobblestone 5\nHome chests: nothing known\nBlock kinds it can also get itself in any count (mined, chopped, crafted or smelted; slower the more it must get): stone\nA kind not listed here is one it cannot get: never use it.');
    expect(materialsText({ carried: new Map([['cobblestone', 5]]), home: new Map([['stone', 9]]), canGet: ['stone'], carriedOnly: true })).toMatch(/only what the bot carries.*\ncobblestone 5$/s);
  });
});

describe('checkDesign on a slice read straight (no scene helper)', () => {
  it('an empty design is refused', () => {
    const { slice } = scenePrompt(flatHouse());
    const r = checkDesign({ structure: { name: 'x', size: { x: 0, y: 0, z: 0 }, blocks: [] }, layers: [], legend: {}, at: slice.origin, rotation: 0, size: { x: 0, y: 0, z: 0 }, places: [], clears: [], site: { places: [], digs: [] } }, { slice, schema, bill: () => [] });
    expect(r.errors).toEqual(['the design places no block and digs nothing']);
  });
});

describe('two parts: the structure (a preset or a new one) and the site work', () => {
  const post: Preset = { format: 'bedrockbot-preset', version: 1, name: 'post', about: 'a post', ground: 'level', size: [1, 2, 1], bill: { cobblestone: 2 }, layers: [['c'], ['c']], legend: { c: 'cobblestone' } };
  const seg: Preset = { format: 'bedrockbot-preset', version: 1, name: 'seg', about: 'a deck', ground: 'span', size: [3, 1, 2], repeat: [0, 0, 2], bill: { stone_bricks: 6 }, layers: [['sss', 'sss']], legend: { s: 'stone_bricks' } };
  const tiny = new Map([['post', post], ['seg', seg]]);
  const flatOrigin = scenePrompt(flatHouse()).slice.origin;
  const w = (x: number, y: number, z: number) => ({ x: flatOrigin.x + x, y: flatOrigin.y + y, z: flatOrigin.z + z });
  function checkedWith(json: string, presets: ReadonlyMap<string, Preset>, edit?: (s: ReturnType<typeof flatHouse>) => void) {
    const scene = flatHouse();
    edit?.(scene);
    const p = scenePrompt(scene);
    const a = parseAnswer(json);
    if (!a.ok) throw new Error(a.errors.join('; '));
    const placed = placeAnswer(a.answer, p.slice.origin, presets);
    if (!placed.ok) throw new Error(placed.errors.join('; '));
    return p.check(placed.placed);
  }

  it('the structure is a preset or a new one, not both; a repeat only with a preset', () => {
    const base = { name: 'x', about: 'x', origin: [0, 0, 0], rotation: 0 };
    expect(parseAnswer(JSON.stringify({ ...base, structure: { preset: 'post', layers: [['c']], legend: { c: 'stone' } } }))).toEqual({ ok: false, errors: ['structure: either "preset" (with "repeat") or "layers" and "legend" (with "clear"), not both'] });
    expect(parseAnswer(JSON.stringify({ ...base, structure: {} }))).toEqual({ ok: false, errors: ['structure: give "preset" (a preset\'s name), a new structure\'s "layers" and "legend", or a "program" of shapes'] });
    expect(parseAnswer(JSON.stringify({ ...base, structure: { layers: [['c']], legend: { c: 'stone' }, repeat: 2 } }))).toEqual({ ok: false, errors: ['structure.repeat: only with a preset that repeats'] });
    const unknown = parseAnswer(JSON.stringify({ ...base, structure: { preset: 'castle' } }));
    expect(unknown.ok && placeAnswer(unknown.answer, flatOrigin, tiny)).toEqual({ ok: false, errors: ['structure.preset: no preset "castle" (the presets: post, seg)'] });
    const twice = parseAnswer(JSON.stringify({ ...base, structure: { preset: 'post', repeat: 2 } }));
    expect(twice.ok && placeAnswer(twice.answer, flatOrigin, tiny)).toEqual({ ok: false, errors: ['structure.repeat: post does not repeat (only a preset with a repeat step does)'] });
  });

  it('a preset that repeats is drawn out along its step and turned with its copies', () => {
    const a = parseAnswer(JSON.stringify({ name: 'deck', about: 'a deck', structure: { preset: 'seg', repeat: 3 }, origin: [2, -1, 4], rotation: 90 }));
    if (!a.ok) throw new Error(a.errors.join('; '));
    const p = placeAnswer(a.answer, flatOrigin, tiny);
    if (!p.ok) throw new Error(p.errors.join('; '));
    // 3 x 1 x 6 drawn out, turned 90: 6 x 1 x 3
    expect(p.placed.size).toEqual({ x: 6, y: 1, z: 3 });
    expect(p.placed.places).toHaveLength(18);
    expect(p.placed.layers[0]).toEqual(['sss', 'sss', 'sss', 'sss', 'sss', 'sss']);
    expect(p.placed).toMatchObject({ preset: 'seg', repeat: 3 });
  });

  it('`fill` fills only free cells; `set` digs what is there; both stay out of the structure', () => {
    // a post on the grass at x 5 z 5, a footing box over flat ground (solid: stays ground) and up into the air beside it
    const r = checkedWith(JSON.stringify({ name: 'p', about: 'p', structure: { preset: 'post' }, origin: [5, 0, 5], rotation: 0, site: { fill: [{ box: [6, -1, 5, 6, 0, 5], block: 'cobblestone' }], set: [{ box: [5, -1, 6, 5, -1, 8], block: 'gravel' }] } }), tiny);
    expect(r.errors).toEqual([]);
    // the footing's ground cell stays grass; its air cell gets cobblestone; the path's three grass cells are dug and set
    expect(r.site.map((b) => `${b.name}@${b.pos.x - flatOrigin.x},${b.pos.y - flatOrigin.y},${b.pos.z - flatOrigin.z}`)).toEqual(['cobblestone@6,0,5', 'gravel@5,-1,6', 'gravel@5,-1,7', 'gravel@5,-1,8']);
    expect(r.digs.map((c) => `${c.x - flatOrigin.x},${c.y - flatOrigin.y},${c.z - flatOrigin.z}`).sort()).toEqual(['5,-1,6', '5,-1,7', '5,-1,8']);
    expect(Object.fromEntries(r.need)).toEqual({ cobblestone: 3, gravel: 3 });
    const inside = checkedWith(JSON.stringify({ name: 'p', about: 'p', structure: { preset: 'post' }, origin: [5, 0, 5], rotation: 0, site: { set: [{ box: [5, 1, 5, 5, 1, 5], block: 'dirt' }] } }), tiny);
    expect(inside.errors).toContain("1 site work blocks are in the structure's own cells (its blocks or clear boxes): x 5 y 1 z 5; the site work goes round and under it");
  });

  it('the site work never touches a block a player built: `set` is refused there, `fill` leaves it', () => {
    const chest = (s: ReturnType<typeof flatHouse>) => s.world.set(w(8, 0, 8), 'chest');
    const set = checkedWith(JSON.stringify({ name: 'p', about: 'p', structure: { preset: 'post' }, origin: [5, 0, 5], rotation: 0, site: { set: [{ box: [8, 0, 8, 8, 0, 8], block: 'dirt' }] } }), tiny, chest);
    expect(set.errors.join(' ')).toMatch(/1 cell is a block a player built.*x 8 y 0 z 8 \(chest\)/);
    const fill = checkedWith(JSON.stringify({ name: 'p', about: 'p', structure: { preset: 'post' }, origin: [5, 0, 5], rotation: 0, site: { fill: [{ box: [8, 0, 8, 9, 0, 8], block: 'dirt' }] } }), tiny, chest);
    expect(fill.errors).toEqual([]);
    expect(fill.site.map((b) => b.pos.x - flatOrigin.x)).toEqual([9]);
    const dig = checkedWith(JSON.stringify({ name: 'p', about: 'p', structure: { preset: 'post' }, origin: [5, 0, 5], rotation: 0, site: { dig: [[8, 0, 8, 8, 0, 8]] } }), tiny, chest);
    expect(dig.errors.join(' ')).toMatch(/1 cell is a block a player built/);
  });

  it('nothing is built into water: a site block or a structure block in a water cell is refused', () => {
    const pond = (s: ReturnType<typeof flatHouse>) => s.world.set(w(9, -1, 9), 'water');
    const r = checkedWith(JSON.stringify({ name: 'p', about: 'p', structure: { preset: 'post' }, origin: [5, 0, 5], rotation: 0, site: { fill: [{ box: [9, -1, 9, 9, -1, 9], block: 'dirt' }] } }), tiny, pond);
    expect(r.errors.join(' ')).toMatch(/1 cell to build is water or lava \(the builder does not build into liquids\): x 9 y -1 z 9 \(water\)/);
  });
});

describe('recorded answers of real calls, replayed through the rounds and the scene\'s checks', () => {
  interface Recording {
    scene: 'flat-house' | 'stone-house' | 'gap-bridge';
    words: string;
    presets: string[];
    calls: number;
    repairs: number;
    name: string;
    preset?: string;
    blocks: number;
    siteBlocks: number;
    digs: number;
    need: Record<string, number>;
    rounds: string[];
  }
  const scenes = { 'flat-house': flatHouse, 'stone-house': stoneHouse, 'gap-bridge': gapBridge };
  const replay = async (file: string) => {
    const rec = JSON.parse(readFileSync(new URL(`../fixtures/design/${file}.json`, import.meta.url), 'utf8')) as Recording;
    const scene = scenes[rec.scene]();
    scene.words = rec.words;
    const p = scenePrompt(scene);
    const fetch = fakeFetch(rec.rounds);
    const out = await runDesigner(p.materials, p.request, {
      call: (r) => callDesign(r, { key: KEY, keySource: 'file', fetch }),
      check: p.check,
      system: DESIGN_SYSTEM,
      presets: PRESETS,
      origin: p.slice.origin,
      spent: () => undefined,
      model: 'claude-fable-5-2',
      effort: 'high',
      maxTokens: 64_000,
      timeoutMs: 60_000,
    });
    return { rec, out, scene, carriedOnly: p.carriedOnly };
  };

  it.each(['flat-house', 'stone-house', 'gap-bridge'])('%s: kept as it was on the day, the same blocks, site work and digs', async (file) => {
    const { rec, out } = await replay(file);
    // (recorded with the presets that ship now: a changed preset set or rule may make an old answer fail its checks)
    expect(rec.presets).toEqual([...PRESETS.keys()].sort());
    expect(out.kind).toBe('ok');
    if (out.kind !== 'ok') return;
    expect(out.calls).toBe(rec.calls);
    expect(out.repairs).toBe(rec.repairs);
    expect(out.answer.name).toBe(rec.name);
    expect(out.placed.preset).toBe(rec.preset);
    expect(out.result.errors).toEqual([]);
    expect(out.result.blocks).toBe(rec.blocks);
    expect(out.result.site.length).toBe(rec.siteBlocks);
    expect(out.result.digs.length).toBe(rec.digs);
    expect(Object.fromEntries(out.result.need)).toEqual(rec.need);
  });

  it('the underground house picked the shipped preset; the bridge asked for the carried blocks only kept to them', async () => {
    const stone = await replay('stone-house');
    expect(stone.out.kind === 'ok' && stone.out.placed.preset).toBe('underground_house');
    const bridge = await replay('gap-bridge');
    expect(bridge.carriedOnly).toBe(true);
    if (bridge.out.kind !== 'ok') throw new Error(bridge.out.kind);
    for (const [item, n] of bridge.out.result.need) expect(bridge.scene.carried.get(item) ?? 0, item).toBeGreaterThanOrEqual(n);
  });
});
