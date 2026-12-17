// The try-it page's fixture (docs/dev/panel-demo.md): what record.ts kept, cut to one loop and made into the shape the
// demo backend replays (backend.ts DemoFixture), gzipped. Node only.
//
//   node bot/src/health/panel/demo/pack.ts --rec .work/rec --from 20 --to 260 [--out bot/src/health/panel/demo/fixture.json.gz]
//
// What it changes on the way (the recording is already scrubbed): each state topic is rebuilt value by value, made
// demo-only (no game art, the logs, chat lines and notes of the session alone, the waypoints, the trail and the chests
// of the demo area, the players' faces left out, the designs the demo shows) and diffed again with the panel's own
// delta code; the storage is the bot's own index and search run over the demo area's containers alone; the devices
// and the Discord people are left out.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import type { BotEvent } from '../../../events/registry.ts';
import { buildTimeline } from '../../../events/timeline.ts';
import type { ChestRecord } from '../../../world/cache/chests.ts';
import { applyDelta, diffJson, type DeltaOp, type Json } from '../client/delta.ts';
import { StorageLive, type StorageInventory } from '../storage.ts';
import type { StreamHub } from '../stream.ts';
import type { DemoFixture, DemoTrack } from './backend.ts';

interface Line {
  t: number;
}
interface StreamLine extends Line {
  ev: string;
  id: string;
  data: string;
}
interface GetLine extends Line {
  path: string;
  status: number;
  body: string;
}
interface Meta {
  start: number;
  area: [number, number, number, number];
  designs: string[];
}

type Obj = Record<string, Json>;
const obj = (v: Json | undefined): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
/** A JSON value as text (a string as it is, a number or a boolean written, anything else empty). */
const str = (v: Json | undefined): string => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '');
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const readLines = <T>(file: string): T[] =>
  readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);

/** Words a visitor may search the storage for besides the items' own names and their parts. */
const SEARCH_WORDS = ['ores', 'ore', 'logs', 'log', 'wood', 'food', 'tools', 'armour', 'armor', 'shulker', 'stone', 'iron', 'diamond', 'diamonds', 'gold', 'redstone', 'seeds', 'wool', 'flowers', 'dye', 'glass', 'planks', 'sapling', 'saplings', 'cherry', 'wheat', 'carrot', 'bread', 'torch', 'coal', 'copper'];
/** A search the index has no answer for (its empty answer is the fallback). */
const NOTHING = 'zzzzqq';

export interface PackOptions {
  rec: string;
  /** The recording that holds the designs' views and bills (record.ts --views), when not `rec` itself. */
  views?: string;
  /** Chat lines left out (the answers to the recording's own polls, such as `!pos`). */
  drop?: RegExp;
  from: number;
  to: number;
}

export async function pack(o: PackOptions): Promise<DemoFixture> {
  const meta = JSON.parse(readFileSync(join(o.rec, 'meta.json'), 'utf8')) as Meta;
  const stream = readLines<StreamLine>(join(o.rec, 'stream.jsonl'));
  const isView = (g: GetLine): boolean => /^\/api\/designs\/(view|bill)\?/.test(g.path);
  const gets = readLines<GetLine>(join(o.rec, 'gets.jsonl')).filter((g) => !o.views || !isView(g));
  if (o.views) gets.push(...readLines<GetLine>(join(o.views, 'gets.jsonl')).filter(isView));
  const A = o.from * 1000;
  const B = o.to * 1000;
  const keepFrom = meta.start; // what happened before the recording (the staging) is left out
  const [x0, z0, x1, z1] = meta.area;
  const inArea = (x: number, z: number, m = 0): boolean => x >= x0 - m && x <= x1 + m && z >= z0 - m && z <= z1 + m;
  const afterStart = (ts: unknown): boolean => typeof ts === 'number' && ts >= keepFrom;
  const isoAfter = (line: string): boolean => {
    const m = /^(\d{4}-\d\d-\d\dT[\d:.]+Z)/.exec(line);
    return !!m && Date.parse(m[1]!) >= keepFrom;
  };

  // ---- the transforms, one per topic
  const neutral = (rows: Json): Json =>
    (Array.isArray(rows) ? rows : []).map((r) => {
      const row = obj(r);
      return ['discordUsers', 'discordChannels', 'discordNotes'].includes(str(row.key)) ? { ...row, value: 'none' } : row;
    });
  const keepLine = (l: Json): boolean => afterStart(obj(l).ts) && !o.drop?.test(str(obj(l).text));
  const tState = (v: Json): Json => {
    const s = clone(obj(v));
    s.icons = false; // no game art in the demo: the panel's glyphs
    if (Array.isArray(s.logs)) s.logs = s.logs.filter((l) => typeof l === 'string' && isoAfter(l));
    if (Array.isArray(s.chat)) s.chat = s.chat.filter(keepLine);
    const away = obj(s.away);
    if (Array.isArray(away.notes)) s.away = { ...away, notes: away.notes.filter((n) => afterStart(obj(n).ts)) };
    if (Array.isArray(s.settings)) s.settings = neutral(s.settings);
    return s;
  };
  const tMapLive = (v: Json): Json => {
    const m = clone(obj(v));
    if (Array.isArray(m.wps)) m.wps = m.wps.filter((w) => Array.isArray(w) && inArea(Number(w[1]), Number(w[3]), 64));
    if (Array.isArray(m.trail)) m.trail = m.trail.filter((p) => Array.isArray(p) && inArea(Number(p[0]), Number(p[1]), 64));
    return m;
  };
  const players = new Map<string, string>();
  const tPositions = (v: Json): Json => {
    const p = clone(obj(v));
    const e = obj(p.e);
    for (const [id, x] of Object.entries(e)) {
      if (!Array.isArray(x)) continue;
      if (x[0] === 'player') {
        if (!players.has(id)) players.set(id, `Player ${players.size + 1}`);
        x[5] = players.get(id)!;
      }
      if (x.length > 6) x.length = 6; // no face: the page draws the letter
    }
    return p;
  };
  const tDesigns = (v: Json): Json => {
    const d = clone(obj(v));
    if (Array.isArray(d.designs)) d.designs = d.designs.filter((x) => meta.designs.includes(str(obj(x).name)));
    return d;
  };
  const transforms: Record<string, (v: Json) => Json> = { state: tState, 'map-live': tMapLive, positions: tPositions, designs: tDesigns, jobs: (v) => v };

  // ---- the state topics, value by value
  const values = new Map<string, Json>();
  const series = new Map<string, [number, Json][]>();
  for (const m of stream) {
    if (!(m.ev in transforms) && m.ev !== 'storage') continue;
    const msg = JSON.parse(m.data) as { snap?: Json; d?: DeltaOp[] };
    const v = msg.snap !== undefined ? msg.snap : applyDelta(values.get(m.ev) ?? null, msg.d ?? []);
    values.set(m.ev, v);
    if (m.ev === 'storage') continue;
    const list = series.get(m.ev) ?? [];
    list.push([m.t, transforms[m.ev]!(v)]);
    series.set(m.ev, list);
  }
  const topics: Record<string, DemoTrack> = {};
  for (const [topic, list] of series) {
    const before = list.filter(([t]) => t <= A);
    const snap = (before.at(-1) ?? list[0]!)[1];
    const steps: [number, DeltaOp[]][] = [];
    let prev = snap;
    for (const [t, v] of list) {
      if (t <= A || t > B) continue;
      const ops = diffJson(prev, v);
      if (ops.length) steps.push([t - A, ops]);
      prev = v;
    }
    topics[topic] = { snap, steps };
  }
  const stateAt = obj(topics.state?.snap);

  // ---- the chat and the owner's settings
  let chatLines: Json[] = [];
  const chat: { snap: Json[]; lines: [number, Json][] } = { snap: [], lines: [] };
  let owner: Json = { settings: [] };
  for (const m of stream) {
    if (m.ev === 'owner') {
      const o2 = JSON.parse(m.data) as { snap?: Obj; settings?: Json };
      const settings = o2.snap ? o2.snap.settings : o2.settings;
      if (m.t <= A || owner === null) owner = { settings: neutral(settings ?? []) };
    }
    if (m.ev !== 'chat') continue;
    const c = JSON.parse(m.data) as { snap?: Json[] } & Obj;
    if (c.snap) {
      chatLines = c.snap.filter(keepLine);
      continue;
    }
    if (!keepLine(c)) continue;
    if (m.t <= A) chatLines.push(c);
    else if (m.t <= B) chat.lines.push([m.t - A, c]);
  }
  chat.snap = chatLines.slice(-100);

  // ---- the map: the window's tiles at the loop's start, the palette, the topic's messages
  const palette: Json[] = [];
  const addPalette = (from: unknown, list: unknown): void => {
    if (typeof from !== 'number' || !Array.isArray(list)) return;
    list.forEach((e, i) => (palette[from + i] ??= e as Json));
  };
  const tileGet = gets.find((g) => g.path.startsWith('/api/map/tiles') && !g.path.includes('since='));
  if (!tileGet) throw new Error('the recording has no map tiles');
  const tileAnswer = JSON.parse(tileGet.body) as { dim: number; rev: number; tiles: (Obj & { cx: number; cz: number })[]; palFrom: number; palette: Json[] };
  addPalette(tileAnswer.palFrom, tileAnswer.palette);
  // the demo area's chunks alone, a chunk round it
  const inChunks = (t: { cx: number; cz: number }): boolean => inArea(t.cx * 16 + 8, t.cz * 16 + 8, 24);
  const tiles = new Map(tileAnswer.tiles.filter(inChunks).map((t) => [`${t.cx},${t.cz}`, t as Json]));
  let rev = tileAnswer.rev;
  const messages: [number, Json][] = [];
  for (const m of stream) {
    if (m.ev !== 'map') continue;
    const msg = JSON.parse(m.data) as { rev: number; from: number; palFrom?: number; palette?: Json[]; tiles?: (Obj & { cx: number; cz: number })[] };
    addPalette(msg.palFrom, msg.palette);
    if (m.t <= A) {
      for (const t of msg.tiles ?? []) if (inChunks(t)) tiles.set(`${t.cx},${t.cz}`, t);
      rev = Math.max(rev, msg.rev);
    } else if (m.t <= B && msg.rev > rev) messages.push([m.t - A, msg]);
  }

  // ---- the overview, per level: the index and every square
  const overview: DemoFixture['overview'] = {};
  for (const g of gets) {
    if (!g.path.startsWith('/api/map/overview') || g.status !== 200) continue;
    const a = JSON.parse(g.body) as { lvl: number; index?: [number, number, number][]; squares?: Json[]; palFrom: number; palette: Json[] };
    addPalette(a.palFrom, a.palette);
    const lv = (overview[String(a.lvl)] ??= { index: [], squares: [] });
    if (a.index) lv.index = a.index;
    for (const s of a.squares ?? []) if (!obj(s).same) lv.squares.push(s);
  }

  // ---- the timed answers
  const timed: DemoFixture['gets'] = {};
  const put = (key: string, t: number, v: Json): void => {
    const list = (timed[key] ??= []);
    const at = Math.max(0, t - A);
    if (t > B) return;
    if (at === 0 && list.length && list.at(-1)![0] === 0) list.pop(); // only the newest before the loop
    list.push([at, v]);
  };
  // the session's events (the last answer, asked for at the recording's end)
  const ev = [...gets].reverse().find((g) => g.path.startsWith('/api/events') && g.status === 200);
  const events = ((ev ? obj(JSON.parse(ev.body) as Json).events : []) as Json[]).filter((e) => afterStart(obj(e).ts));
  for (const g of gets) {
    if (g.status !== 200) continue;
    const key = g.path.slice(5).split('?')[0]!;
    const v = JSON.parse(g.body) as Json;
    if (key === 'timeline') {
      // built again from the session's events alone, as the bot builds it: the staging before the recording (its
      // jobs, a brake, reconnects) neither in the groups nor in the counts
      const now = meta.start + g.t;
      const tl = buildTimeline(events.filter((e) => Number(obj(e).ts) <= now) as unknown as BotEvent[], { since: keepFrom, now, group: 'job', tzMin: 0 });
      put('timeline', g.t, tl as unknown as Json);
    } else if (key === 'away') {
      const aw = obj(v);
      put('away', g.t, { ...aw, notes: (Array.isArray(aw.notes) ? aw.notes : []).filter((n) => afterStart(obj(n).ts)), discord: 'discord: off' });
    } else if (key === 'chests') put('chests', 0, (Array.isArray(v) ? v : []).filter((c) => inArea(Number(obj(c).x), Number(obj(c).z))));
    else if (['help', 'me', 'marks'].includes(key)) put(key, 0, v);
    else if (key === 'designs/view' || key === 'designs/bill') {
      const q = new URLSearchParams(g.path.split('?')[1] ?? '');
      const name = q.get('name');
      if (name && !meta.designs.includes(name)) continue;
      put(`${key}?${q.has('preset') ? `preset=${q.get('preset') ?? ''}` : `name=${name ?? ''}`}`, 0, v);
    }
  }
  put('devices', 0, { devices: [] });
  put('discord/people', 0, { people: [] });

  // ---- the storage: the bot's own index and search over the demo area's containers, as they were at the loop's start
  const latest = new Map<string, GetLine>();
  for (const g of gets) {
    if (!g.path.startsWith('/api/storage/container') || g.status !== 200) continue;
    if (g.t > A && latest.has(g.path)) continue;
    latest.set(g.path, g);
  }
  const records: ChestRecord[] = [...latest.values()].map((g) => {
    const a = JSON.parse(g.body) as { container: Obj; contents: [string, number][]; inBoxes: [string, number][]; boxes: { empty: number; full: number }; boxList: [string, number][][]; partner: { x: number; y: number; z: number } | null };
    const c = a.container;
    return {
      x: Number(c.x),
      y: Number(c.y),
      z: Number(c.z),
      kind: str(c.kind),
      ...(c.label ? { label: str(c.label) } : {}),
      size: Number(c.size),
      free: Number(c.free),
      stacks: Number(c.stacks),
      contents: Object.fromEntries(a.contents),
      room: {},
      boxes: a.boxes,
      ...(a.inBoxes.length ? { inBoxes: Object.fromEntries(a.inBoxes) } : {}),
      ...(a.boxList.length ? { boxList: a.boxList.map((b) => Object.fromEntries(b)) } : {}),
      double: c.double === true,
      ...(a.partner ? { partner: a.partner } : {}),
      readAt: Number(c.readAt),
      ...(c.unreachable ? { unreachable: str(c.unreachable) } : {}),
    };
  });
  const home = obj(topics['map-live']?.snap).home;
  const pos = obj(obj(stateAt.self).pos);
  const slots = (obj(stateAt.inventory).slots ?? []) as Json[];
  const inv: StorageInventory = { slots: slots.map((s) => (s ? { name: str(obj(s).name), count: Number(obj(s).count) } : null)) as StorageInventory['slots'], rawItem: () => undefined };
  const hub = { topic: () => ({ refresh: () => undefined, publish: () => undefined }) } as unknown as StreamHub;
  const containerEvents = events.filter((e) => str(obj(e).kind).startsWith('container.') && Number(obj(e).ts) <= meta.start + A);
  const live = new StorageLive({
    hub,
    source: {
      memory: () => ({ get: () => undefined, set: () => undefined, delete: () => false, near: () => records, all: () => records, size: records.length, byDimension: () => [{ dim: 0, records }] }),
      inventory: () => inv,
      home: () => (Array.isArray(home) ? { x: Number(home[0]), y: Number(home[1]), z: Number(home[2]), dim: 0 } : undefined),
      bot: () => ({ x: Number(pos.x), y: Number(pos.y), z: Number(pos.z), dim: 0 }),
      runAs: () => 'Owner',
    },
    events: { subscribe: () => () => undefined, query: () => Promise.resolve({ events: containerEvents }) } as never,
    now: () => meta.start + A,
  });
  await new Promise((r) => setTimeout(r, 10));
  const storageOverview = live.overview() as unknown as Json;
  topics.storage = { snap: live.summary() as unknown as Json, steps: [] };
  put('storage', 0, storageOverview);
  const words = new Set<string>(SEARCH_WORDS);
  for (const c of (obj(storageOverview).categories ?? []) as Json[]) {
    words.add(str(obj(c).id));
    for (const it of (obj(c).items ?? []) as Json[]) {
      const name = str((it as Json[])[0]);
      words.add(name);
      words.add(name.replace(/_/g, ' '));
      for (const part of name.split('_')) if (part.length >= 3) words.add(part);
    }
  }
  const search: Record<string, Json> = { '': live.search(NOTHING) as unknown as Json };
  for (const w of words) {
    const a = live.search(w);
    if (a.results.length) search[w] = a as unknown as Json;
  }
  live.stop();

  // ---- the page: the first full state, as the loop starts
  const full = gets.find((g) => g.path === '/api/state' && g.status === 200);
  if (!full) throw new Error('the recording has no full state');
  const page = tState(JSON.parse(full.body) as Json) as Obj;
  const pageState: Obj = { ...page, ...stateAt, settings: neutral(page.settings ?? []), chat: chat.snap, commands: page.commands ?? [], quick: page.quick ?? [] };
  delete pageState.lite;

  return {
    v: 1,
    start: meta.start + A,
    length: B - A,
    page: pageState,
    topics,
    chat,
    owner,
    map: { dim: tileAnswer.dim, rev, palette, tiles: [...tiles.values()], messages },
    overview,
    gets: timed,
    search,
    events,
  };
}

/** The fixture as the repository keeps it (gzipped JSON). */
export function writeFixture(fx: DemoFixture, file: string): number {
  const body = gzipSync(Buffer.from(JSON.stringify(fx), 'utf8'), { level: 9 });
  writeFileSync(file, body);
  return body.length;
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { rec: { type: 'string' }, views: { type: 'string' }, drop: { type: 'string' }, from: { type: 'string', default: '0' }, to: { type: 'string' }, out: { type: 'string', default: join(import.meta.dirname, 'fixture.json.gz') } } });
  if (!values.rec || !values.to) throw new Error('usage: pack.ts --rec <dir> --from <s> --to <s> [--views <dir>] [--drop <regex>] [--out <file>]');
  const fx = await pack({ rec: values.rec, views: values.views, drop: values.drop ? new RegExp(values.drop) : undefined, from: Number(values.from), to: Number(values.to) });
  const n = writeFixture(fx, values.out);
  const sizes = Object.entries({ topics: fx.topics, chat: fx.chat, map: fx.map, overview: fx.overview, gets: fx.gets, search: fx.search, events: fx.events, page: fx.page }).map(([k, v]) => `${k} ${JSON.stringify(v).length}`);
  console.log(`fixture: ${n} bytes gzipped (${sizes.join(', ')}), ${fx.length / 1000} s`);
}
