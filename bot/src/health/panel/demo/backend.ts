// The try-it page's backend (docs/dev/panel-demo.md): the panel's API and its stream answered in the browser from a
// recorded fixture, on a loop, so the real page runs with no bot and no server. build.ts strips it as the page's own
// modules are stripped and loads it before them; installDemo() puts its fetch and EventSource in the page's place.
// Nothing here reaches the network: a request it has no answer for is answered 404 and kept in `missed` (the test
// checks it stays empty), and a command gets a canned reply that says it went nowhere.
import { applyDelta, type DeltaOp, type Json } from '../client/delta.ts';

/** A state topic's track: its value at the loop's start, then the changes with their times (ms into the loop). */
export interface DemoTrack {
  snap: Json;
  steps: [number, DeltaOp[]][];
}

/** The recorded session, made by pack.ts from what record.ts kept. Times are ms into the loop. */
export interface DemoFixture {
  v: 1;
  /** Wall-clock ms of the loop's start when it was recorded: every timestamp in it is of that time. */
  start: number;
  /** The loop's length, ms. */
  length: number;
  /** The full state the page is rendered from (build.ts). */
  page: Json;
  /** The state topics (state, jobs, map-live, positions, storage, designs). */
  topics: Record<string, DemoTrack>;
  /** The chat topic: the lines at the start, then each new line. */
  chat: { snap: Json[]; lines: [number, Json][] };
  /** The owner topic's value (the settings that name people, made neutral). */
  owner: Json;
  /** The map: the window's tiles at the start, the global palette, then the topic's messages. */
  map: { dim: number; rev: number; palette: Json[]; tiles: Json[]; messages: [number, Json][] };
  /** The overview per level: the index and every square. */
  overview: Record<string, { index: [number, number, number][]; squares: Json[] }>;
  /** Answers by route key, each a list of [ms into the loop, answer] (the newest one at or before now is served). */
  gets: Record<string, [number, Json][]>;
  /** The storage search's answers by query (pack.ts ran the bot's own search on the recorded containers). */
  search: Record<string, Json>;
  /** The events of the session (Activity opens a group's events). */
  events: Json[];
}

/** What a fetch answers (the page reads status, ok, json and text). */
export interface DemoResponse {
  status: number;
  ok: boolean;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  text(): Promise<string>;
}

type Listener = (m: { data: string; lastEventId: string; type: string }) => void;

export interface DemoOptions {
  now?: () => number;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (h: unknown) => void;
}

/** The stream topics whose messages are a snapshot then deltas. */
const STATE_TOPICS = ['state', 'jobs', 'map-live', 'positions', 'storage', 'designs'];
const TICK_MS = 100;
const HB_MS = 5000;
/** Wall-clock ms of any time the fixture may hold (2017 to 2039): these are shifted to the replay's time. */
const MS_LO = 1.5e12;
const MS_HI = 2.2e12;
const ISO = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z)/;

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** Every timestamp in a value moved by `d` ms (numbers in the wall-clock range, ISO times at a string's start). */
export function shiftTimes(v: Json, d: number): Json {
  if (typeof v === 'number') return v > MS_LO && v < MS_HI ? v + d : v;
  if (typeof v === 'string') {
    const m = ISO.exec(v);
    return m ? new Date(Date.parse(m[1]!) + d).toISOString() + v.slice(m[1]!.length) : v;
  }
  if (Array.isArray(v)) return v.map((x) => shiftTimes(x, d));
  if (v && typeof v === 'object') {
    const o: Record<string, Json> = {};
    for (const [k, x] of Object.entries(v)) o[k] = shiftTimes(x, d);
    return o;
  }
  return v;
}

/** The canned reply to a typed command: what the bot would answer where that can be read off the recording. */
export function demoReply(text: string, state: Json): string[] {
  const s = (state ?? {}) as { self?: { pos?: { x: number; y: number; z: number } }; status?: string[] };
  const cmd = text.trim().replace(/^!/, '').split(/\s+/)[0]?.toLowerCase() ?? '';
  const p = s.self?.pos;
  if (cmd === 'pos' && p) return [`pos ${p.x.toFixed(2)} ${p.y.toFixed(2)} ${p.z.toFixed(2)}`];
  if (cmd === 'status' && s.status?.length) return [...s.status];
  return [`demo: this would run ${text.trim()} on the bot; the page plays a recording, so nothing was sent`];
}

const answer = (status: number, body: unknown): DemoResponse => {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (n) => (n.toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null) },
    json: () => Promise.resolve(JSON.parse(text) as unknown),
    text: () => Promise.resolve(text),
  };
};

export class DemoBackend {
  /** Requests it had no answer for (path and query): a page that works leaves this empty. */
  readonly missed: string[] = [];
  /** Every path it was asked (the test reads which routes the page used). */
  readonly asked: string[] = [];
  /** Every command typed (POST /api/cmd). */
  readonly commands: string[] = [];
  readonly EventSource: new (url: string) => DemoStream;
  private readonly fx: DemoFixture;
  private readonly now: () => number;
  private readonly later: (fn: () => void, ms: number) => unknown;
  private readonly cancel: (h: unknown) => void;
  private readonly loadedAt: number;
  private values = new Map<string, Json>();
  private chat: Json[] = [];
  private tiles = new Map<string, { tile: Json; rev: number }>();
  private rev = 0;
  private loop = -1;
  private at = 0;
  private readonly streams = new Set<DemoStream>();
  private timer: unknown = null;
  private seq = 0;
  private lastBeat = 0;

  constructor(fx: DemoFixture, o: DemoOptions = {}) {
    this.fx = fx;
    this.now = o.now ?? Date.now;
    this.later = o.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
    this.cancel = o.clearTimeout ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    this.loadedAt = this.now();
    this.restart();
    const self = this as DemoBackend;
    this.EventSource = class extends DemoStream {
      constructor(url: string) {
        super(url, self);
      }
    };
  }

  /** ms into the loop now. */
  private time(): number {
    return (this.now() - this.loadedAt) % this.fx.length;
  }

  /** How far the recording's timestamps move to read as now. */
  private delta(): number {
    return this.loadedAt - this.fx.start + Math.max(0, this.loop) * this.fx.length;
  }

  private restart(): void {
    this.loop++;
    this.at = 0;
    this.values = new Map(Object.entries(this.fx.topics).map(([k, t]) => [k, clone(t.snap)]));
    this.chat = clone(this.fx.chat.snap);
    this.tiles = new Map(this.fx.map.tiles.map((t) => [`${(t as { cx: number }).cx},${(t as { cz: number }).cz}`, { tile: t, rev: this.fx.map.rev }]));
    this.rev = this.fx.map.rev;
  }

  /** Move the replay on to now: each step's change applied and sent to the streams that carry its topic. */
  advance(): void {
    const t = this.time();
    const loops = Math.floor((this.now() - this.loadedAt) / this.fx.length);
    if (loops > this.loop) {
      this.restart();
      for (const s of this.streams) {
        s.send('map', { reset: true, dim: this.fx.map.dim });
        s.opened();
      }
    }
    const from = this.at;
    this.at = t;
    for (const [topic, track] of Object.entries(this.fx.topics)) {
      for (const [st, ops] of track.steps) {
        if (st <= from || st > t) continue;
        this.values.set(topic, applyDelta(this.values.get(topic) ?? null, ops));
        for (const s of this.streams) if (s.carries(topic)) s.send(topic, { d: shiftTimes(ops, this.delta()) });
      }
    }
    for (const [st, line] of this.fx.chat.lines) {
      if (st <= from || st > t) continue;
      this.chat.push(line);
      for (const s of this.streams) if (s.carries('chat')) s.send('chat', shiftTimes(line, this.delta()));
    }
    for (const [st, m] of this.fx.map.messages) {
      if (st <= from || st > t) continue;
      const msg = m as { rev: number; tiles?: (Json & { cx: number; cz: number })[] };
      for (const tile of msg.tiles ?? []) this.tiles.set(`${tile.cx},${tile.cz}`, { tile, rev: msg.rev });
      this.rev = Math.max(this.rev, msg.rev);
      for (const s of this.streams) if (s.carries('map')) s.send('map', shiftTimes(m, this.delta()));
    }
    if (this.now() - this.lastBeat >= HB_MS) {
      this.lastBeat = this.now();
      for (const s of this.streams) s.send('hb', {});
    }
  }

  /** The value a stream that opens now gets for a topic (shifted), undefined for a topic with no snapshot. */
  snapshot(topic: string): Json | undefined {
    if (STATE_TOPICS.includes(topic)) return { snap: shiftTimes(this.values.get(topic) ?? null, this.delta()) };
    if (topic === 'chat') return { snap: shiftTimes(this.chat, this.delta()) };
    if (topic === 'owner') return { snap: this.fx.owner };
    return undefined;
  }

  nextId(): string {
    return `demo.${++this.seq}`;
  }

  attach(s: DemoStream): void {
    this.streams.add(s);
    this.tick();
  }

  detach(s: DemoStream): void {
    this.streams.delete(s);
  }

  private tick(): void {
    if (this.timer !== null) return;
    const run = (): void => {
      this.timer = null;
      if (!this.streams.size) return;
      this.advance();
      this.timer = this.later(run, TICK_MS);
    };
    this.timer = this.later(run, TICK_MS);
  }

  stop(): void {
    if (this.timer !== null) this.cancel(this.timer);
    this.timer = null;
    for (const s of [...this.streams]) s.close();
  }

  /** The newest timed answer at or before now (the first before its time). */
  private timed(key: string): Json | undefined {
    const list = this.fx.gets[key];
    if (!list?.length) return undefined;
    let pick = list[0]![1];
    for (const [t, v] of list) if (t <= this.at) pick = v;
    return pick;
  }

  /** The page's fetch. */
  fetch(url: string, init?: { method?: string; body?: unknown }): Promise<DemoResponse> {
    this.advance();
    const u = new URL(url, 'http://demo.invalid/');
    const path = u.pathname;
    const q = u.searchParams;
    this.asked.push(path);
    const ok = (body: Json): Promise<DemoResponse> => Promise.resolve(answer(200, shiftTimes(body, this.delta())));
    const none = (status: number, error: string): Promise<DemoResponse> => Promise.resolve(answer(status, { error }));
    if (init?.method === 'POST') {
      const body = typeof init.body === 'string' ? (JSON.parse(init.body) as { text?: string }) : {};
      if (path === '/api/cmd') {
        const text = String(body.text ?? '');
        this.commands.push(text);
        return ok({ command: text, ok: true, replies: demoReply(text, this.values.get('state') ?? null) });
      }
      if (path.startsWith('/api/devices/')) return ok({ confirmed: false, message: 'demo: no device signs in here', revoked: [] });
      this.missed.push(`POST ${path}`);
      return none(404, 'not in the demo');
    }
    const timed = (key: string): Promise<DemoResponse> | undefined => {
      const v = this.timed(key);
      return v === undefined ? undefined : ok(v);
    };
    const fixed = (key: string): Promise<DemoResponse> | undefined => timed(key);
    switch (path) {
      case '/api/state':
        return ok({ ...((this.values.get('state') ?? {}) as Record<string, Json>), chat: this.chat.slice(-100), lite: true });
      case '/api/jobs':
      case '/api/designs':
        return ok(this.values.get(path.slice(5)) ?? null);
      case '/api/storage':
        return fixed('storage') ?? none(404, 'no storage');
      case '/api/storage/search': {
        const q0 = (q.get('q') ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
        const keys = Object.keys(this.fx.search);
        const hit = this.fx.search[q0] ?? this.fx.search[keys.filter((k) => k.startsWith(q0) && q0.length >= 2).sort((a, b) => a.length - b.length)[0] ?? ''] ?? this.fx.search[''];
        return ok({ ...((hit ?? {}) as Record<string, Json>), q: q.get('q') ?? '' });
      }
      case '/api/timeline':
      case '/api/away':
      case '/api/help':
      case '/api/me':
      case '/api/devices':
      case '/api/discord/people':
      case '/api/chests':
      case '/api/marks':
        return timed(path.slice(5)) ?? none(404, 'not recorded');
      case '/api/events': {
        const since = Number(q.get('since') ?? 0);
        const until = Number(q.get('until') ?? Infinity);
        const d = this.delta();
        const inside = (e: { id: number; ts: number }): boolean =>
          (since >= 1e12 ? e.ts + d >= since : e.id > since) && (until >= 1e12 ? e.ts + d <= until : e.id <= until);
        const list = (this.fx.events as { id: number; ts: number }[]).filter(inside).slice(0, Number(q.get('limit') ?? 200));
        return ok({ events: list as unknown as Json, more: false, next: list.at(-1)?.id ?? since });
      }
      case '/api/preview':
        return ok({ ok: true, lines: [`demo: here the bot would say what ${q.get('cmd') ?? 'the command'} does before it runs; this page plays a recording`] });
      case '/api/designs/view': {
        const key = q.has('preset') ? `designs/view?preset=${q.get('preset') ?? ''}` : `designs/view?name=${q.get('name') ?? ''}`;
        return fixed(key) ?? none(404, 'demo: this design is not in the recording');
      }
      case '/api/designs/bill':
        return fixed(`designs/bill?name=${q.get('name') ?? ''}`) ?? none(404, 'demo: this design is not in the recording');
      case '/api/map/tiles':
        return ok(this.tilesAnswer(q));
      case '/api/map/slice':
        return ok({ ts: this.fx.start + this.at, dim: this.fx.map.dim, y: Number(q.get('y') ?? 0), window: this.window(q, 8), tiles: [], palFrom: Number(q.get('pal') ?? 0), palette: [] });
      case '/api/map/overview':
        return ok(this.overviewAnswer(q));
    }
    // the faces and the design atlas: the demo has no game art (a 404 is what the page expects without it); one
    // container's contents: the page reads them from the marks and the search
    if (path.startsWith('/api/face') || path.startsWith('/api/designs/atlas')) return none(404, 'no picture in the demo');
    if (path === '/api/storage/container') return none(404, 'no container remembered there');
    this.missed.push(path + u.search);
    return none(404, 'not in the demo');
  }

  private window(q: URLSearchParams, max = 16): { cx0: number; cz0: number; cx1: number; cz1: number } {
    const r = Math.min(max, Math.max(0, Number(q.get('r') ?? 4)));
    const cx = Number(q.get('cx') ?? 0);
    const cz = Number(q.get('cz') ?? 0);
    return { cx0: cx - r, cz0: cz - r, cx1: cx + r, cz1: cz + r };
  }

  private palette(q: URLSearchParams): { palFrom: number; palette: Json[] } {
    const pal = Math.max(0, Math.min(this.fx.map.palette.length, Number(q.get('pal') ?? 0) || 0));
    return { palFrom: pal, palette: this.fx.map.palette.slice(pal) };
  }

  private tilesAnswer(q: URLSearchParams): Json {
    const w = this.window(q);
    const since = q.has('since') ? Number(q.get('since')) : -1;
    const old = q.get('win')?.split(',').map(Number);
    const inOld = (cx: number, cz: number): boolean => !!old && old.length === 4 && cx >= old[0]! && cz >= old[1]! && cx <= old[2]! && cz <= old[3]!;
    const tiles: Json[] = [];
    for (const { tile, rev } of this.tiles.values()) {
      const { cx, cz } = tile as { cx: number; cz: number };
      if (cx < w.cx0 || cx > w.cx1 || cz < w.cz0 || cz > w.cz1) continue;
      if (since >= 0 && inOld(cx, cz) && rev <= since) continue;
      tiles.push(tile);
    }
    return { dim: this.fx.map.dim, rev: this.rev, window: w, tiles, ...this.palette(q) };
  }

  private overviewAnswer(q: URLSearchParams): Json {
    const lvl = q.get('lvl') ?? '16';
    const ov = this.fx.overview[lvl] ?? { index: [], squares: [] };
    const out: Record<string, Json> = { ts: this.fx.start + this.at, dim: this.fx.map.dim, lvl: Number(lvl), squares: [], pending: [], ...this.palette(q) };
    const rect = q.get('rect')?.split(',').map(Number);
    if (rect?.length === 4) out.index = ov.index.filter(([rx, rz]) => rx >= rect[0]! && rz >= rect[1]! && rx <= rect[2]! && rz <= rect[3]!);
    const want = (q.get('sq') ?? '')
      .split(';')
      .filter(Boolean)
      .map((p) => p.split(',').map(Number));
    out.squares = want.map(([rx, rz]) => ov.squares.find((s) => (s as { rx: number }).rx === rx && (s as { rz: number }).rz === rz)).filter((s): s is Json => s !== undefined);
    return out;
  }
}

/** One EventSource of the page, played by the backend. */
export class DemoStream {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readonly url: string;
  readyState = 0;
  onerror: (() => void) | null = null;
  onopen: (() => void) | null = null;
  private readonly topics: Set<string>;
  private readonly listeners = new Map<string, Listener[]>();
  private readonly backend: DemoBackend;

  constructor(url: string, backend: DemoBackend) {
    this.url = url;
    this.backend = backend;
    const q = new URL(url, 'http://demo.invalid/').searchParams;
    this.topics = new Set((q.get('topics') ?? 'state').split(',').filter(Boolean));
    backend.asked.push('/api/stream');
    // as a server would: the answer comes after the page has added its listeners
    void Promise.resolve().then(() => {
      if (this.readyState === 2) return;
      this.readyState = 1;
      this.onopen?.();
      this.opened();
      backend.attach(this);
    });
  }

  carries(topic: string): boolean {
    return this.topics.has(topic);
  }

  /** hello, then each topic's snapshot (a new stream: nothing to resume). */
  opened(): void {
    this.send('hello', { boot: 'demo', resumed: false, topics: [...this.topics], hb: HB_MS });
    for (const t of this.topics) {
      const v = this.backend.snapshot(t);
      if (v !== undefined) this.send(t, v);
    }
  }

  send(event: string, data: unknown): void {
    if (this.readyState === 2) return;
    const m = { data: JSON.stringify(data), lastEventId: event === 'hb' ? '' : this.backend.nextId(), type: event };
    for (const fn of this.listeners.get(event) ?? []) fn(m);
  }

  addEventListener(type: string, fn: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }

  removeEventListener(type: string, fn: Listener): void {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((f) => f !== fn),
    );
  }

  close(): void {
    this.readyState = 2;
    this.backend.detach(this);
  }
}

/**
 * The page's side (build.ts loads this module before the panel's own): the fixture the build put on the page
 * (`globalThis.__BB_DEMO__`) answers every fetch and stream; anything else the page would fetch is refused, so the
 * demo never reaches past its own files.
 */
export function installDemo(g: Record<string, unknown> = globalThis): DemoBackend | undefined {
  const fx = g.__BB_DEMO__ as DemoFixture | undefined;
  if (!fx) return undefined;
  const b = new DemoBackend(fx);
  g.fetch = (input: unknown, init?: { method?: string; body?: unknown }) => b.fetch(typeof input === 'string' ? input : String((input as { url?: string }).url ?? input), init);
  g.EventSource = b.EventSource;
  g.__BB_BACKEND__ = b;
  return b;
}

if ((globalThis as { __BB_DEMO__?: unknown }).__BB_DEMO__) installDemo();
