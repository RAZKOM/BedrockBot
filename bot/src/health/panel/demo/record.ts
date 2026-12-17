// The try-it page's recorder (docs/dev/panel-demo.md): a live panel's API answers and its stream, for a few minutes, as
// the page would see them, every line scrubbed before it is written. Node only; nothing of the bot runs here.
//
//   BEDROCKBOT_PANEL_TOKEN=... DEMO_SCRUB='{"names":{"Steve":"Owner"}}' \
//     node bot/src/health/panel/demo/record.ts --url http://127.0.0.1:9466 --out .work/rec --seconds 300 \
//       --centre 20120,-390 --area 19880,-520,20360,-180 --designs castle,pagoda [--views]
//
// --views also fetches the named designs' 3D views and bills and the presets' views. Leave it out of the session itself
// and record them apart, with the bot idle (a few seconds' recording, then `pack.ts --views <that dir>`): the bot
// builds a big design's view or bill in one go, which held its process for 20 s on the Realm, long enough for the
// Realm to drop its connection.
//
// The token is read from the environment and only sent as a Bearer; it is never written. Every answer and message goes
// through `scrubText` first: the names given in DEMO_SCRUB, the names the panel itself shows (the owners, the members,
// the Discord users, the server's name in quotes), IPv4 addresses, long digit runs (xuids, Discord ids), home folders,
// tailnet host names and the token. The output is three files: meta.json, stream.jsonl (each message with its time),
// gets.jsonl (each GET with its time). pack.ts makes the fixture from them.
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

/** The stream topics the page can join (docs/panel.md "Push channel"). */
export const RECORD_TOPICS = ['state', 'jobs', 'chat', 'owner', 'map', 'map-live', 'positions', 'storage', 'designs'];

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Words the panel itself uses: never taken as a name to scrub (a name such as `bot` would break the JSON's keys). */
const COMMON = new Set(['bot', 'owner', 'owners', 'member', 'members', 'player', 'realm', 'user', 'none', 'off', 'on', 'home', 'console']);

/** The scrubber: the names (longest first, any case, not inside a longer word) and the patterns every recording loses. */
export function makeScrub(names: Readonly<Record<string, string>>, token = ''): (text: string) => string {
  const keys = Object.keys(names)
    .filter((k) => k.length >= 3 && !COMMON.has(k.toLowerCase()))
    .sort((a, b) => b.length - a.length);
  const lower = new Map(keys.map((k) => [k.toLowerCase(), names[k]!]));
  const re = keys.length ? new RegExp(`(?<![A-Za-z0-9])(?:${keys.map(esc).join('|')})(?![A-Za-z0-9])`, 'gi') : null;
  return (text: string): string => {
    let t = text;
    if (token.length >= 8) t = t.split(token).join('***');
    if (re) t = t.replace(re, (m) => lower.get(m.toLowerCase()) ?? 'Player');
    return (
      t
        // IPv4 (a version such as 1.26.70.24 starts with 1: kept)
        .replace(/\b([2-9]|\d{2,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g, 'x.x.x.x')
        // xuids and Discord ids
        .replace(/\b\d{15,20}\b/g, '0')
        // home folders
        .replace(/\/(Users|home)\/[^/"\\\s]+/g, '/$1/user')
        .replace(/\b([A-Za-z]):(\\\\|\\|\/)Users(\\\\|\\|\/)[^\\/"\s]+/g, '$1:$2Users$3user')
        // tailnet names and e-mail addresses
        .replace(/\b[\w-]+(\.[\w-]+)*\.ts\.net\b/g, 'host.ts.net')
        .replace(/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, 'user@host')
    );
  };
}

/**
 * The names the panel shows by itself, read before anything is written: the server's name in quotes (a Realm's), the
 * devices' ids and labels (each becomes `device N`) and the Discord people's names.
 */
export function namesOf(o: { state: unknown; devices?: unknown; people?: unknown }): Record<string, string> {
  const out: Record<string, string> = {};
  const s = o.state as { bot?: { server?: string } };
  const server = /"([^"]{3,})"/.exec(s.bot?.server ?? '')?.[1];
  if (server) out[server] = 'Realm';
  const devs = (o.devices as { devices?: { id?: string; name?: string; label?: string }[] } | null)?.devices ?? [];
  devs.forEach((d, i) => {
    for (const w of [d.id, d.name]) if (w) out[w] = `device-${i + 1}`;
    if (d.label) out[d.label] = 'a browser';
  });
  for (const p of (o.people as { people?: { name?: string }[] } | null)?.people ?? []) if (p.name) out[p.name] = 'Discord user';
  return out;
}

interface Opts {
  url: string;
  out: string;
  seconds: number;
  centre: [number, number];
  area: [number, number, number, number];
  designs: string[];
  views: boolean;
  every: number;
}

function options(): Opts {
  const { values } = parseArgs({
    options: {
      url: { type: 'string', default: 'http://127.0.0.1:9466' },
      out: { type: 'string' },
      seconds: { type: 'string', default: '300' },
      centre: { type: 'string' },
      area: { type: 'string' },
      designs: { type: 'string', default: '' },
      views: { type: 'boolean', default: false },
      every: { type: 'string', default: '15' },
    },
  });
  if (!values.out || !values.centre || !values.area) throw new Error('usage: record.ts --out <dir> --centre x,z --area x0,z0,x1,z1 [--url] [--seconds] [--designs a,b] [--views] [--every s]');
  const nums = (s: string): number[] => s.split(',').map(Number);
  return {
    url: values.url.replace(/\/$/, ''),
    out: values.out,
    seconds: Number(values.seconds),
    centre: nums(values.centre) as [number, number],
    area: nums(values.area) as [number, number, number, number],
    designs: values.designs.split(',').filter(Boolean),
    views: values.views,
    every: Number(values.every),
  };
}

async function main(): Promise<void> {
  const o = options();
  const token = process.env.BEDROCKBOT_PANEL_TOKEN ?? '';
  if (!token) throw new Error('BEDROCKBOT_PANEL_TOKEN is not set');
  const given = JSON.parse(process.env.DEMO_SCRUB ?? '{}') as { names?: Record<string, string> };
  const auth = { authorization: `Bearer ${token}` };
  const start = Date.now();
  const t = (): number => Date.now() - start;
  mkdirSync(o.out, { recursive: true });
  const raw = async (path: string): Promise<{ status: number; text: string }> => {
    const r = await fetch(`${o.url}${path}`, { headers: auth });
    return { status: r.status, text: await r.text() };
  };
  // the names the panel shows by itself come from the first answers, before anything is written
  const first = await raw('/api/state');
  if (first.status !== 200) throw new Error(`GET /api/state: ${first.status}`);
  const json = (r: { status: number; text: string }): unknown => (r.status === 200 ? JSON.parse(r.text) : null);
  const names = namesOf({ state: JSON.parse(first.text), devices: json(await raw('/api/devices')), people: json(await raw('/api/discord/people')) });
  const scrub = makeScrub({ ...names, ...given.names }, token);
  const streamFile = join(o.out, 'stream.jsonl');
  const getsFile = join(o.out, 'gets.jsonl');
  writeFileSync(streamFile, '');
  writeFileSync(getsFile, '');
  const record = (path: string, status: number, text: string, at = t()): void => appendFileSync(getsFile, `${JSON.stringify({ t: at, path: scrub(path), status, body: scrub(text) })}\n`);
  record('/api/state', first.status, first.text, 0);
  const get = async (path: string): Promise<unknown> => {
    const at = t();
    try {
      const r = await raw(path);
      record(path, r.status, r.text, at);
      return r.status === 200 ? (JSON.parse(r.text) as unknown) : null;
    } catch (e) {
      console.error(`GET ${path}: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  };

  // the stream: every topic the page can join, each message with its time
  const ctl = new AbortController();
  let messages = 0;
  const stream = (async () => {
    const r = await fetch(`${o.url}/api/stream?topics=${RECORD_TOPICS.join(',')}`, { headers: { ...auth, accept: 'text/event-stream' }, signal: ctl.signal });
    if (r.status !== 200 || !r.body) throw new Error(`stream: ${r.status}`);
    const dec = new TextDecoder();
    let buf = '';
    for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
      buf += dec.decode(chunk, { stream: true });
      let cut: number;
      while ((cut = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, cut);
        buf = buf.slice(cut + 2);
        let ev = 'message';
        let id = '';
        const data: string[] = [];
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) ev = line.slice(6).trim();
          else if (line.startsWith('id:')) id = line.slice(3).trim();
          else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
        }
        if (!data.length || ev === 'hb') continue;
        messages++;
        appendFileSync(streamFile, `${JSON.stringify({ t: t(), ev, id, data: scrub(data.join('\n')) })}\n`);
      }
    }
  })().catch((e: unknown) => {
    if (!ctl.signal.aborted) console.error(`stream: ${e instanceof Error ? e.message : String(e)}`);
  });

  const [cx, cz] = [Math.floor(o.centre[0] / 16), Math.floor(o.centre[1] / 16)];
  const cid = `demo${start.toString(36)}`;
  // the one-time answers: the page's own routes, the map window, the overview, the designs, the containers
  for (const p of ['/api/help', '/api/me', '/api/devices', '/api/discord/people', '/api/chests', '/api/away', '/api/jobs', '/api/designs']) await get(p);
  const tiles = (await get(`/api/map/tiles?cid=${cid}&cx=${cx}&cz=${cz}&r=16&pal=0`)) as { rev: number; window: { cx0: number; cz0: number; cx1: number; cz1: number } } | null;
  await get(`/api/marks?cx=${cx}&cz=${cz}&r=16`);
  const [x0, z0, x1, z1] = o.area;
  const rect = [Math.floor(x0 / 512), Math.floor(z0 / 512), Math.floor(x1 / 512), Math.floor(z1 / 512)].join(',');
  for (const lvl of [4, 16]) {
    const ix = (await get(`/api/map/overview?lvl=${lvl}&rect=${rect}&pal=0`)) as { index?: [number, number, number][] } | null;
    let want = (ix?.index ?? []).map(([rx, rz]) => [rx, rz] as [number, number]);
    for (let i = 0; i < 20 && want.length; i++) {
      const a = (await get(`/api/map/overview?lvl=${lvl}&sq=${want.map(([rx, rz]) => `${rx},${rz},-1`).join(';')}&pal=0`)) as { squares?: { rx: number; rz: number }[]; pending?: [number, number][] } | null;
      const got = new Set((a?.squares ?? []).map((s) => `${s.rx},${s.rz}`));
      want = want.filter(([rx, rz]) => !got.has(`${rx},${rz}`));
      if (want.length) await new Promise((r) => setTimeout(r, 1000));
    }
  }
  const sum = (await get('/api/designs')) as { designs?: { name: string; rev: number }[]; presets?: { name: string }[] } | null;
  for (const d of o.views ? (sum?.designs ?? []) : []) {
    if (!o.designs.includes(d.name)) continue;
    await get(`/api/designs/view?name=${encodeURIComponent(d.name)}`);
    await get(`/api/designs/bill?name=${encodeURIComponent(d.name)}&rev=${d.rev}`);
  }
  for (const p of o.views ? (sum?.presets ?? []) : []) await get(`/api/designs/view?preset=${encodeURIComponent(p.name)}`);
  const containers = async (): Promise<void> => {
    const ov = (await get('/api/storage')) as { byFullness?: { x: number; y: number; z: number; dim: number }[]; never?: { x: number; y: number; z: number; dim: number }[] } | null;
    for (const c of [...(ov?.byFullness ?? []), ...(ov?.never ?? [])]) {
      if (c.x < x0 || c.x > x1 || c.z < z0 || c.z > z1) continue;
      await get(`/api/storage/container?x=${c.x}&y=${c.y}&z=${c.z}&dim=${c.dim}`);
    }
  };
  await containers();
  console.log(`recording: one-time answers done at ${(t() / 1000).toFixed(1)} s`);

  // every few seconds: what Activity reads by GET, and the map window kept registered (its changes come on the topic)
  let rev = tiles?.rev ?? 0;
  const win = tiles?.window;
  let lastTouch = t();
  while (t() < o.seconds * 1000) {
    await new Promise((r) => setTimeout(r, o.every * 1000));
    await get(`/api/timeline?since=${Date.now() - 8 * 3_600_000}&group=job&tz=0`);
    await get('/api/away');
    if (win && t() - lastTouch > 40_000) {
      const a = (await get(`/api/map/tiles?cid=${cid}&cx=${cx}&cz=${cz}&r=16&pal=0&since=${rev}&win=${[win.cx0, win.cz0, win.cx1, win.cz1].join(',')}`)) as { rev?: number } | null;
      rev = Math.max(rev, a?.rev ?? rev);
      lastTouch = t();
    }
  }
  // the end: the events of the window (Activity's groups open them), the last full state, the containers again
  await get(`/api/events?since=${start - 60_000}&limit=5000`);
  await get('/api/state');
  await get('/api/jobs');
  await containers();
  ctl.abort();
  await stream;
  writeFileSync(join(o.out, 'meta.json'), `${JSON.stringify({ start, seconds: o.seconds, centre: o.centre, area: o.area, designs: o.designs, messages }, null, 1)}\n`);
  console.log(`recording: ${messages} stream messages in ${(t() / 1000).toFixed(1)} s`);
}

if (import.meta.main) await main();
