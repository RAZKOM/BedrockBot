// The map's live markers (decision 0161, docs/map.md "The bot and the players"): the bot, the players and the nearby
// mobs, drawn on a canvas of their own over the map (#mapmk), so a frame redraws them and never the tiles. They come
// from the `positions` topic about 10 a second, joined only while the map shows and the tab is visible; without it
// (polling, or before its first message) from the 1 s `map-live` overlays. Each marker glides from where it is drawn
// to its newest sample over one sample period, goes on a little past it at its last speed when the next is late, and
// stops; a jump faster than anything walks or flies (a teleport) snaps. A marker that left the bot's sight fades out.
// The bot and the players are their face (GET /api/face/<id>, 8 x 8, drawn square and sharp) or a coloured circle
// with their first letter, with a small arrow for their facing; the name shows on hover, on a tap and at close zoom.
import { FACE_PATH, POSITIONS_SAMPLE_MS, POSITIONS_TOPIC, type MapLiveJson, type PositionsJson } from '../shared.ts';
import { applyDelta, type DeltaOp, type Json } from './delta.ts';
import { nice, type Ctx2D, type El, type Ev } from './dom.ts';
import { entityOverlay, MAP_OVERLAYS } from './mapdefs.ts';
import type { Marker } from './overlays.ts';
import type { Page } from './page.ts';

/** One entity's sample: yaw null = not known (a mob, or the 1 s overlays). */
export interface Sample {
  kind: string;
  x: number;
  y: number;
  z: number;
  yaw: number | null;
  name: string;
  face?: string;
}

/** A drawn marker at one moment: its place, facing and opacity. */
export interface Shown extends Sample {
  id: string;
  alpha: number;
}

/** Past its newest sample a marker goes on at its last speed at most this long, then stops. */
export const EXTRAPOLATE_MS = 150;
/** A step faster than this (blocks a second) and longer than SNAP_MIN blocks is a teleport: the marker snaps. */
export const SNAP_SPEED = 80;
export const SNAP_MIN = 4;
/** A marker that left the bot's sight fades out over this long. */
export const FADE_MS = 2000;
/** Follow mode re-centres the map when the bot is drawn this many CSS pixels (at least an eighth of the map) off the centre, or has stopped. */
const FOLLOW_SLACK = 24;

interface Track {
  s: Sample;
  /** The glide: from (where it was drawn) to the newest sample, starting at t0, lasting dur. */
  f: [number, number, number, number | null];
  t0: number;
  dur: number;
  /** blocks a ms of the last step (the extrapolation). */
  v: [number, number, number];
  at: number;
  gone: number;
}

const turn = (a: number, b: number, k: number): number => a + ((((b - a + 540) % 360) + 360) % 360 - 180) * k;

/** The tracks behind the markers (pure: the tests feed samples with their own clock). */
export class Tracks {
  readonly m = new Map<string, Track>();

  private place(t: Track, now: number): [number, number, number, number | null] {
    const s = t.s;
    const k = t.dur > 0 ? (now - t.t0) / t.dur : 1;
    if (k < 1 && !t.gone) {
      const yaw = t.f[3] === null || s.yaw === null ? s.yaw : turn(t.f[3], s.yaw, k);
      return [t.f[0] + (s.x - t.f[0]) * k, t.f[1] + (s.y - t.f[1]) * k, t.f[2] + (s.z - t.f[2]) * k, yaw];
    }
    if (t.gone) return t.f;
    const e = Math.min(now - t.t0 - t.dur, EXTRAPOLATE_MS);
    return [s.x + t.v[0] * e, s.y + t.v[1] * e, s.z + t.v[2] * e, s.yaw];
  }

  /** The newest samples (every entity there is; one missing has left), `period` = the source's sample period. */
  feed(all: Record<string, Sample>, now: number, period: number): void {
    for (const [id, s] of Object.entries(all)) {
      const t = this.m.get(id);
      if (!t || t.gone) {
        this.m.set(id, { s, f: [s.x, s.y, s.z, s.yaw], t0: now, dur: 0, v: [0, 0, 0], at: now, gone: 0 });
        continue;
      }
      const gap = Math.max(now - t.at, 1);
      const d = Math.hypot(s.x - t.s.x, s.y - t.s.y, s.z - t.s.z);
      if (d > SNAP_MIN && d > (SNAP_SPEED * Math.max(gap, period)) / 1000) {
        Object.assign(t, { f: [s.x, s.y, s.z, s.yaw], dur: 0, v: [0, 0, 0] });
      } else if (d > 0 || s.yaw !== t.s.yaw) {
        const k = Math.max(gap, period);
        Object.assign(t, { f: this.place(t, now), dur: period, v: [(s.x - t.s.x) / k, (s.y - t.s.y) / k, (s.z - t.s.z) / k] });
      }
      Object.assign(t, { s, t0: now, at: now });
    }
    for (const [id, t] of this.m) {
      if (id in all || t.gone) continue;
      t.f = this.place(t, now);
      t.gone = now;
    }
    this.prune(now);
  }

  private prune(now: number): void {
    for (const [id, t] of this.m) if (t.gone && now - t.gone >= FADE_MS) this.m.delete(id);
  }

  /** Every marker as it is drawn at `now`. */
  at(now: number): Shown[] {
    this.prune(now);
    return [...this.m].map(([id, t]) => {
      const p = this.place(t, now);
      return { ...t.s, id, x: p[0], y: p[1], z: p[2], yaw: p[3], alpha: t.gone ? Math.max(0, 1 - (now - t.gone) / FADE_MS) : 1 };
    });
  }

  /** Something still glides, goes on past its sample or fades (draw the next frame). */
  busy(now: number): boolean {
    for (const t of this.m.values()) if (now < t.t0 + t.dur + (t.v[0] || t.v[1] || t.v[2] ? EXTRAPOLATE_MS : 0) || (t.gone && now - t.gone < FADE_MS)) return true;
    return false;
  }

  clear(): void {
    this.m.clear();
  }
}

/** The positions topic's value as samples. */
export function fromPositions(p: PositionsJson): Record<string, Sample> {
  const out: Record<string, Sample> = {};
  for (const [id, e] of Object.entries(p.e)) out[id] = { kind: e[0], x: e[1], y: e[2], z: e[3], yaw: e[0] === 'bot' || e[0] === 'player' ? e[4] : null, name: e[5], ...(e[6] ? { face: e[6] } : {}) };
  return out;
}

/** The 1 s overlays as samples (no facing for the players; the bot's from the overlays). */
export function fromMapLive(l: MapLiveJson, name: string): Record<string, Sample> {
  const out: Record<string, Sample> = {};
  if (l.bot) out.bot = { kind: 'bot', x: l.bot[0], y: l.bot[1], z: l.bot[2], yaw: l.bot[3], name };
  for (const [id, e] of Object.entries(l.ents)) {
    const kind = String(e[0]);
    if (kind === 'player' || kind === 'hostile' || kind === 'neutral' || kind === 'passive') out[id] = { kind, x: Number(e[2]), y: Number(e[3]), z: Number(e[4]), yaw: null, name: e[5] !== undefined ? String(e[5]) : String(e[1]) };
  }
  return out;
}

const COL: Record<string, string> = Object.fromEntries(MAP_OVERLAYS.map((o) => [o.id, o.colour]));
/** The overlay switch of a marker kind. */
const overlayOf = (kind: string): string | null => (kind === 'bot' ? 'bot' : entityOverlay(kind));
/** A colour from the name (the letter circle). */
function hue(name: string): string {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `hsl(${h % 360},55%,42%)`;
}

/** What the layer needs from the map view. */
export interface LiveView {
  cv: El;
  /** Device pixels per block, the device pixel ratio, block to canvas pixels. */
  scale(): number;
  dpr(): number;
  toScreen(x: number, z: number): [number, number];
  shown(): boolean;
  on(id: string): boolean;
  /** Follow mode is on: `centre` moves the map (a full redraw). */
  follow(): boolean;
  centre(x: number, z: number): void;
}

export interface LiveLayer {
  /** The 1 s overlays arrived (used while the positions topic does not deliver). */
  live(l: MapLiveJson | null): void;
  /** The positions topic delivers (follow mode is this layer's then). */
  active(): boolean;
  /** Draw the markers now (the view moved). */
  draw(): void;
  /** Where the bot is drawn now. */
  bot(): { x: number; y: number; z: number } | null;
  /** The markers near a block (a tap): the bot, players and mobs where they are drawn; the nearest named one shows its name. */
  near(bx: number, bz: number): Marker[];
  /** The map was shown or hidden: join or leave the topic. */
  sync(): void;
}

export function setupLiveLayer(page: Page, view: LiveView): LiveLayer {
  const { ui } = page;
  const env = ui.env;
  const doc = ui.doc;
  const mk = ui.need('mapmk');
  const g: Ctx2D | null = mk.getContext?.('2d') ?? null;
  const tracks = new Tracks();
  const now = (): number => env.performance.now();
  const faces = new Map<string, { el: El; ok: boolean | null }>();
  let pv: PositionsJson | null = null;
  let joined = false;
  let dim: number | null = null;
  let frame = false;
  let hover = '';
  let focus = { id: '', until: 0 };
  let shown: Shown[] = [];

  const want = (): boolean => view.shown() && !doc.hidden;
  const active = (): boolean => joined && pv !== null && page.streaming();
  const raf = (fn: () => void): unknown => (env.requestAnimationFrame ? env.requestAnimationFrame(fn) : env.setTimeout(fn, 33));
  const schedule = (): void => {
    if (frame || !want()) return;
    frame = true;
    raf(() => {
      frame = false;
      if (!want()) return; // hidden: no frame until the map or the tab shows again
      paint();
      if (tracks.busy(now()) || focus.until > Date.now()) schedule();
    });
  };
  function take(all: Record<string, Sample>, d: number, period: number): void {
    if (d !== dim) tracks.clear(); // another dimension: nothing glides over
    dim = d;
    tracks.feed(all, now(), period);
    schedule();
  }

  function onMessage(data: string): void {
    const m = JSON.parse(data) as { snap?: PositionsJson; d?: DeltaOp[] };
    try {
      if (m.snap) pv = m.snap;
      else if (m.d && pv) pv = applyDelta(pv as unknown as Json, m.d) as unknown as PositionsJson;
      else return;
    } catch {
      // a delta that does not apply: leave and join again (a fresh snapshot)
      pv = null;
      page.unlisten(POSITIONS_TOPIC);
      page.listen(POSITIONS_TOPIC, onMessage);
      return;
    }
    take(fromPositions(pv), pv.dim, POSITIONS_SAMPLE_MS);
  }

  function face(id: string, ver: string): El | null {
    const key = `${id}.${ver}`;
    let f = faces.get(key);
    if (!f) {
      if (faces.size >= 64) faces.delete(faces.keys().next().value!);
      const e = { el: ui.el('img'), ok: null as boolean | null };
      e.el.addEventListener('load', () => {
        e.ok = true;
        schedule();
      });
      e.el.addEventListener('error', () => {
        e.ok = false; // the letter circle
      });
      e.el.src = `${FACE_PATH}${id}?v=${ver}`;
      faces.set(key, e);
      f = e;
    }
    return f.ok ? f.el : null;
  }

  function paint(): void {
    if (!g) return;
    const cv = view.cv;
    if (mk.width !== cv.width || mk.height !== cv.height) {
      mk.width = cv.width;
      mk.height = cv.height;
    }
    shown = tracks.at(now());
    const b = shown.find((s) => s.id === 'bot');
    const r = view.dpr();
    if (b && view.follow() && active()) {
      const q = view.toScreen(b.x, b.z);
      const off = Math.hypot(q[0] - cv.width / 2, q[1] - cv.height / 2);
      if (off > Math.max(FOLLOW_SLACK * r, Math.min(cv.width, cv.height) / 8) || (off > r && !tracks.busy(now()))) {
        view.centre(b.x, b.z); // the map moves (a full redraw), then this layer again
        return;
      }
    }
    g.globalAlpha = 1;
    g.clearRect(0, 0, mk.width, mk.height);
    g.imageSmoothingEnabled = false;
    const labels = view.scale() / r >= 6;
    g.font = `${Math.round(11 * r)}px system-ui, sans-serif`;
    const order = [...shown].sort((a, c) => rank(a) - rank(c));
    for (const s of order) {
      const ov = overlayOf(s.kind);
      if (!ov || !view.on(ov)) continue;
      const q = view.toScreen(s.x, s.z);
      if (q[0] < -30 || q[1] < -30 || q[0] > mk.width + 30 || q[1] > mk.height + 30) continue;
      g.globalAlpha = s.alpha;
      if (s.kind !== 'bot' && s.kind !== 'player') {
        g.fillStyle = COL[ov]!;
        g.strokeStyle = '#000';
        g.lineWidth = r;
        g.beginPath();
        g.arc(q[0], q[1], 3.5 * r, 0, Math.PI * 2);
        g.fill();
        g.stroke();
        continue;
      }
      const k = 8 * r;
      const ring = s.kind === 'bot' ? '#ffffff' : COL.players!;
      const pic = s.face ? face(s.id, s.face) : null;
      if (s.yaw !== null) {
        const a = (s.yaw * Math.PI) / 180;
        const dx = -Math.sin(a);
        const dz = Math.cos(a);
        // the arrow starts at the frame's edge in its direction (a square's corner is further out than its side)
        const e = (pic ? (k + r) / Math.max(Math.abs(dx), Math.abs(dz)) : k) + r;
        g.fillStyle = ring;
        g.strokeStyle = '#000';
        g.lineWidth = r;
        g.beginPath();
        g.moveTo(q[0] + dx * (e + 6 * r), q[1] + dz * (e + 6 * r));
        g.lineTo(q[0] + dx * e - dz * 4.5 * r, q[1] + dz * e + dx * 4.5 * r);
        g.lineTo(q[0] + dx * e + dz * 4.5 * r, q[1] + dz * e - dx * 4.5 * r);
        g.closePath();
        g.fill();
        g.stroke();
      }
      g.lineWidth = 2 * r;
      g.strokeStyle = ring;
      if (pic) {
        g.drawImage(pic, q[0] - k, q[1] - k, 2 * k, 2 * k);
        g.strokeRect(q[0] - k - r, q[1] - k - r, 2 * k + 2 * r, 2 * k + 2 * r);
      } else {
        g.fillStyle = hue(s.name);
        g.beginPath();
        g.arc(q[0], q[1], k, 0, Math.PI * 2);
        g.fill();
        g.stroke();
        g.fillStyle = '#ffffff';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText((/[a-z0-9]/i.exec(s.name)?.[0] ?? '?').toUpperCase(), q[0], q[1] + 0.5 * r);
        g.textAlign = 'start';
        g.textBaseline = 'alphabetic';
      }
      if (labels || s.id === hover || (s.id === focus.id && focus.until > Date.now())) {
        g.fillStyle = '#f2f4f7';
        g.strokeStyle = 'rgba(0,0,0,0.7)';
        g.lineWidth = 3 * r;
        g.fillText(s.name, q[0] + k + 5 * r, q[1] + 4 * r);
      }
    }
    g.globalAlpha = 1;
  }
  const rank = (s: Shown): number => (s.kind === 'bot' ? 3 : s.kind === 'player' ? 2 : 1);

  /** The bot or a player drawn within `px` CSS pixels of the canvas point, nearest first. */
  const hit = (sx: number, sy: number, px: number): Shown | undefined =>
    shown
      .filter((s) => (s.kind === 'bot' || s.kind === 'player') && s.alpha > 0)
      .map((s) => ({ s, d: Math.hypot(view.toScreen(s.x, s.z)[0] - sx, view.toScreen(s.x, s.z)[1] - sy) }))
      .filter((e) => e.d <= px * view.dpr())
      .sort((a, c) => a.d - c.d)[0]?.s;
  // a mouse over a face names it
  view.cv.addEventListener('pointermove', (ev?: Ev) => {
    if (ev?.pointerType !== 'mouse') return;
    const rc = view.cv.getBoundingClientRect?.() ?? { left: 0, top: 0 };
    const id = hit(((ev.clientX ?? 0) - rc.left) * view.dpr(), ((ev.clientY ?? 0) - rc.top) * view.dpr(), 12)?.id ?? '';
    if (id !== hover) {
      hover = id;
      paint();
    }
  });
  view.cv.addEventListener('pointerleave', () => {
    if (!hover) return;
    hover = '';
    paint();
  });

  function sync(): void {
    const w = want();
    if (w && !joined) {
      joined = true;
      page.listen(POSITIONS_TOPIC, onMessage);
    } else if (!w && joined) {
      joined = false;
      pv = null;
      page.unlisten(POSITIONS_TOPIC);
    }
    if (w) schedule();
  }
  doc.addEventListener('visibilitychange', sync);

  return {
    live: (l) => {
      if (l && !active()) take(fromMapLive(l, page.last.bot?.name ?? 'bot'), l.dim, 1000);
    },
    active,
    draw: () => {
      if (want()) paint();
    },
    bot: () => {
      const b = tracks.at(now()).find((s) => s.id === 'bot' && s.alpha > 0);
      return b ? { x: b.x, y: b.y, z: b.z } : null;
    },
    near: (bx, bz) => {
      const q = view.toScreen(bx + 0.5, bz + 0.5);
      const r = Math.max(1.5, (14 * view.dpr()) / view.scale());
      const out = tracks
        .at(now())
        .filter((s) => s.alpha > 0 && Math.hypot(s.x - bx - 0.5, s.z - bz - 0.5) <= r && view.on(overlayOf(s.kind) ?? ''))
        .sort((a, c) => Math.hypot(a.x - bx, a.z - bz) - Math.hypot(c.x - bx, c.z - bz));
      const who = hit(q[0], q[1], 14);
      if (who) {
        focus = { id: who.id, until: Date.now() + 4000 };
        schedule();
      }
      return out.map((s) => ({ x: s.x, y: s.y, z: s.z, overlay: overlayOf(s.kind)!, colour: COL[overlayOf(s.kind)!]!, label: s.kind === 'bot' || s.kind === 'player' ? s.name : nice(s.name), shape: 'dot' }));
    },
    sync,
  };
}
