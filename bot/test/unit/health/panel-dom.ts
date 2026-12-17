// A fake DOM for the panel page's browser modules (decision 0061): just what client/*.ts touches,
// built from the page's real markup (renderPanelPage), and a fake EventSource. runPage() calls
// client/main.ts start(env) with it, exactly as boot.ts does with the browser. The page is a phone
// (390 wide: the map shows only on its tab) unless `desktop` (decision 0156: the map always shows).
import { start, type Started } from '../../../src/health/panel/client/main.ts';
import type { Env, NotifyLike } from '../../../src/health/panel/client/dom.ts';
import { DEVICES_PATH, DOCKS, ME_PATH, VIEW_KEY } from '../../../src/health/panel/shared.ts';

export class FakeClassList {
  readonly set = new Set<string>();
  toggle(c: string, on?: boolean): boolean {
    const want = on ?? !this.set.has(c);
    if (want) this.set.add(c);
    else this.set.delete(c);
    return want;
  }
  add(c: string): void {
    this.set.add(c);
  }
  remove(c: string): void {
    this.set.delete(c);
  }
  contains(c: string): boolean {
    return this.set.has(c);
  }
}

export class FakeEl {
  textContent = '';
  className = '';
  hidden = false;
  title = '';
  value = '';
  open = false;
  src = '';
  scrollHeight = 0;
  scrollTop = 0;
  clientHeight = 0;
  writes = 0;
  readonly style: Record<string, string> = {};
  readonly dataset: Record<string, string> = {};
  readonly classList = new FakeClassList();
  readonly attrs = new Map<string, string>();
  readonly children: FakeEl[] = [];
  readonly listeners = new Map<string, (() => unknown)[]>();
  private readonly subs = new Map<string, FakeEl>();
  readonly id: string;
  constructor(id = '') {
    this.id = id;
  }
  get firstChild(): FakeEl | null {
    return this.children[0] ?? null;
  }
  checked = false;
  disabled = false;
  type = '';
  tagName = '';
  maxLength = 0;
  replaceChildren(): void {
    this.children.length = 0;
  }
  private box: FakeEl | undefined;
  /** The Now strip's `.vital` box round a number (its `low` class); nothing else has an ancestor here. */
  closest(sel: string): FakeEl | null {
    return sel === '.vital' ? (this.box ??= new FakeEl()) : null;
  }
  contains(e: unknown): boolean {
    return e === this || this.children.some((c) => c.contains(e));
  }
  clientWidth = 0;
  /** what was drawn into this canvas (drawImage calls: the source element and the rest of the arguments). */
  draws: unknown[][] = [];
  /** decision 0161: every call into this canvas's context ([name, ...arguments]) and every property set ([`=name`, value]). */
  calls: unknown[][] = [];
  /** A canvas context that accepts every call (the map draws into it); image data sized as asked. */
  getContext(): unknown {
    const draws = this.draws;
    const calls = this.calls;
    return new Proxy(
      {},
      {
        get: (_t, k) =>
          k === 'createImageData'
            ? (w = 16, h = 16) => ({ data: new Uint8ClampedArray(w * h * 4) })
            : (...a: unknown[]) => {
                calls.push([k, ...a]);
                if (k === 'drawImage') draws.push(a);
              },
        set: (_t, k, v) => {
          calls.push([`=${String(k)}`, v]);
          return true;
        },
      },
    );
  }
  getBoundingClientRect(): { left: number; top: number; width: number; height: number; bottom: number } {
    return { left: 0, top: 0, width: 400, height: 380, bottom: 380 };
  }
  /** Fire with an event object (the handlers read clientX / key / preventDefault). */
  fireWith(t: string, ev: Record<string, unknown>): unknown[] {
    return (this.listeners.get(t) ?? []).map((f) => (f as (e: unknown) => unknown)({ preventDefault: () => undefined, stopPropagation: () => undefined, ...ev }));
  }
  appendChild(c: FakeEl): FakeEl {
    this.children.push(c);
    return c;
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  addEventListener(t: string, fn: () => unknown): void {
    this.listeners.set(t, [...(this.listeners.get(t) ?? []), fn]);
  }
  fire(t: string): unknown[] {
    return (this.listeners.get(t) ?? []).map((f) => f());
  }
  /** a click as the page's own code makes it (`b.click()`): the click listeners. */
  click(): void {
    this.fire('click');
  }
  /** every scrollIntoView asked of this element (its options). */
  readonly scrolled: unknown[] = [];
  scrollIntoView(o: unknown): void {
    this.scrolled.push(o);
  }
  querySelector(sel: string): FakeEl {
    let e = this.subs.get(sel);
    if (!e) {
      e = new FakeEl();
      if (sel === '.dur') e.appendChild(new FakeEl());
      this.subs.set(sel, e);
    }
    return e;
  }
}

/** Counts writes of textContent per element (to see that an unchanged state writes nothing). */
function counting(e: FakeEl): FakeEl {
  let t = '';
  Object.defineProperty(e, 'textContent', {
    get: () => t,
    set: (v: string) => {
      t = v;
      e.writes++;
    },
  });
  return e;
}

/** A fake EventSource: the test plays the server with emit() / error(). */
export class FakeEventSource {
  static opened: FakeEventSource[] = [];
  readyState = 0;
  closed = false;
  onerror: (() => void) | null = null;
  readonly listeners = new Map<string, ((m: { data: string; lastEventId: string }) => void)[]>();
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    FakeEventSource.opened.push(this);
  }
  addEventListener(t: string, fn: (m: { data: string; lastEventId: string }) => void): void {
    this.listeners.set(t, [...(this.listeners.get(t) ?? []), fn]);
  }
  close(): void {
    this.closed = true;
    this.readyState = 2;
  }
  /** One server message. */
  emit(event: string, data: unknown, id = ''): void {
    this.readyState = 1;
    for (const f of this.listeners.get(event) ?? []) f({ data: typeof data === 'string' ? data : JSON.stringify(data), lastEventId: id });
  }
  /** The connection failed: `closed` = EventSource gave up (a refused stream), else it reconnects. */
  error(closed = false): void {
    this.readyState = closed ? 2 : 0;
    this.onerror?.();
  }
}

export interface Harness {
  els: Map<string, FakeEl>;
  cells: Map<string, FakeEl>;
  timers: { fn: () => unknown; ms: number }[];
  doc: { hidden: boolean; body: FakeEl; documentElement: FakeEl; listeners: Map<string, (() => unknown)[]> };
  fetchQueue: (() => Promise<unknown>)[];
  /** answers by URL, asked before the queue (undefined = the queue's next). */
  route?: (url: string) => (() => Promise<unknown>) | undefined;
  fetched: string[];
  debug: string[];
  storage: Map<string, string>;
  /** POST bodies' commands, the settings rows, their inputs, the mode buttons. */
  posted: string[];
  rows: Map<string, FakeEl>;
  inputs: Map<string, FakeEl>;
  modeButtons: FakeEl[];
  /** The quick buttons (button.q). */
  quick: FakeEl[];
  /** Decision 0156: every element with a data-go / data-tab / data-sub / data-lvl / data-f / data-iv. */
  marked: FakeEl[];
  /** The root's dataset (dock, tab, sub, role, cmd, lvl). */
  root: Record<string, string>;
  /** Tap the element with this id (its click listeners). */
  tap(id: string): unknown[];
  /** The window is this wide now (its resize listeners). */
  resize(width: number): void;
  /** Decision 0062: the map's layer radios ([data-layer]) and overlay switches ([data-ov]). */
  layers: FakeEl[];
  overlays: FakeEl[];
  started: Started;
  /** The streams the page opened (with `stream: true`). */
  streams: FakeEventSource[];
  /** Fire the document's visibilitychange. */
  visibility(hidden: boolean): void;
  /** decision 0161: the animation frames asked for (with `raf: true`); frame() runs those pending now. */
  frames: (() => void)[];
  frame(): void;
  /** decision 0161: every element the page made (createElement), in order. */
  created: FakeEl[];
}

export interface PageOptions {
  storageThrows?: boolean;
  prefersLight?: boolean;
  storage?: Record<string, string>;
  /** Answers queued before the page starts (the map screen fetches while start() runs). */
  answers?: (() => Promise<unknown>)[];
  /** Give the page an EventSource (the push channel); without one it polls like an old browser. */
  stream?: boolean;
  /** the browser's notifications as boot.ts would hand them over. */
  notify?: NotifyLike;
  /** A desktop (1280 wide: the map beside the dock); else a phone (390 wide). */
  desktop?: boolean;
  /** The role the server wrote into the page (decision 0155); none: the page starts as the owner. */
  role?: string;
  /**
   * Paths the test answers from the queue though the page fetches them by itself as a part shows (the timeline,
   * the jobs, the away block, the storage, the help, who is signed in, the devices): unserved, who is signed in and
   * the devices answer 404 (the page keeps the role it started with) and the rest never answer.
   */
  serve?: string[];
  /** Answers by URL from the start (before start() fetches who is signed in); the harness's `route` after. */
  route?: (url: string) => (() => Promise<unknown>) | undefined;
  /** decision 0161: give the page requestAnimationFrame (frames wait in `frames`); `clock` is performance.now(). */
  raf?: boolean;
  clock?: { now: number };
  /** Track DEMO1: the page's fetch and EventSource from elsewhere (the demo backend), in place of the queue and the fake stream. */
  fetch?: (url: string, init?: { method?: string; body?: string }) => Promise<unknown>;
  EventSource?: new (url: string) => unknown;
}

const QUIET = ['/api/timeline', '/api/jobs', '/api/away', '/api/storage', '/api/help'];
const notFound = () => Promise.resolve({ status: 404, ok: false, text: () => Promise.resolve('{"error":"not found"}'), json: () => Promise.resolve({ error: 'not found' }) });

/** Run the page's modules on a fake DOM built from the markup. */
export function runPage(html: string, opts: PageOptions = {}): Harness {
  const els = new Map<string, FakeEl>();
  const el = (id: string): FakeEl => {
    let e = els.get(id);
    if (!e) {
      e = counting(new FakeEl(id));
      els.set(id, e);
    }
    return e;
  };
  el('initial').textContent = /<script type="application\/json" id="initial">([^<]*)<\/script>/.exec(html)![1]!;
  el('modes-data').textContent = /<script type="application\/json" id="modes-data">([^<]*)<\/script>/.exec(html)?.[1] ?? '[]';
  for (const m of html.matchAll(/<\w+((?:\s[\w-]+(?:="[^"]*")?)*)\s*>/g)) {
    const id = /\sid="([^"]+)"/.exec(m[1]!)?.[1];
    if (id && /\shidden(?=\s|$)/.test(m[1]!)) el(id).hidden = true; // any opening tag with an id and the hidden attribute
  }
  const cells = new Map<string, FakeEl>();
  for (const m of html.matchAll(/data-slot="([^"]+)"/g)) {
    const c = new FakeEl();
    c.dataset.slot = m[1]!;
    cells.set(m[1]!, c);
  }
  const quick = [...html.matchAll(/class="q chip" data-cmd="([^"]+)"/g)].map((m) => {
    const b = new FakeEl();
    b.dataset.cmd = m[1]!;
    return b;
  });
  const rows = new Map<string, FakeEl>();
  const front: FakeEl[] = [];
  const advanced: FakeEl[] = [];
  const inputs = new Map<string, FakeEl>();
  const srcs = new Map<string, FakeEl>();
  const advancedAt = html.indexOf('<tbody id="settings"');
  for (const m of html.matchAll(/<tr data-row="([^"]+)" data-def="([^"]*)" data-kind="([^"]+)" data-group="([^"]+)"([^>]*)>/g)) {
    const tr = new FakeEl();
    Object.assign(tr.dataset, { row: m[1]!, def: m[2]!, kind: m[3]!, group: m[4]! });
    tr.textContent = m[1]!;
    if (m[5]!.includes('changed')) tr.classList.add('changed');
    rows.set(m[1]!, tr); // every row (the Settings tab's and All settings')
    (m.index < advancedAt ? front : advanced).push(tr);
    const inp = new FakeEl();
    inp.type = m[3] === 'boolean' ? 'checkbox' : m[3] === 'number' ? 'number' : 'text';
    inp.tagName = 'INPUT';
    inputs.set(m[1]!, inp);
    srcs.set(m[1]!, new FakeEl());
  }
  const grps = [...html.matchAll(/data-grp="([^"]+)"/g)].filter((m) => m.index > advancedAt).map((m) => {
    const g = new FakeEl();
    g.dataset.grp = m[1]!;
    return g;
  });
  const modeButtons = [...html.matchAll(/data-mode="([^"]+)"/g)].map((m) => {
    const b = new FakeEl();
    b.dataset.mode = m[1]!;
    return b;
  });
  // decision 0062: the map screen's layer radios and overlay switches
  const layers = [...html.matchAll(/data-layer="([^"]+)"/g)].map((m) => {
    const r = new FakeEl();
    r.dataset.layer = m[1]!;
    r.checked = m[1] === 'surface';
    return r;
  });
  const overlays = [...html.matchAll(/data-ov="([^"]+)"/g)].map((m) => {
    const c = new FakeEl();
    c.dataset.ov = m[1]!;
    return c;
  });
  // decision 0156: the dock's tabs, the phone's tabs, Advanced's sections, the detail level, the filters, Items' halves
  // (an element with an id is the one getElementById hands out)
  const marked: FakeEl[] = [];
  for (const m of html.matchAll(/<\w+((?:\s[\w-]+(?:="[^"]*")?)*)\s*>/g)) {
    const attrs = new Map([...m[1]!.matchAll(/\s([\w-]+)(?:="([^"]*)")?/g)].map((a) => [a[1]!, a[2] ?? '']));
    if (!['data-go', 'data-tab', 'data-sub', 'data-lvl', 'data-f', 'data-iv'].some((a) => attrs.has(a))) continue;
    const id = attrs.get('id');
    const e = id ? el(id) : new FakeEl();
    for (const [k, v] of attrs) if (k.startsWith('data-')) e.dataset[k.slice(5).replace(/-(\w)/g, (_x, c: string) => c.toUpperCase())] = v;
    marked.push(e);
  }
  const having = (k: string): FakeEl[] => marked.filter((e) => e.dataset[k] !== undefined);
  /** Track PH1: a browser's querySelectorAll('[data-x]') hands out the root too when it carries data-x (VIEW_BOOT's). */
  const rootHas = (k: string): boolean => h.doc.documentElement.dataset[k.replace(/-(\w)/g, (_x, c: string) => c.toUpperCase())] !== undefined;
  const h = {
    layers,
    overlays,
    quick,
    marked,
    posted: [],
    rows,
    inputs,
    modeButtons,
    els,
    cells,
    timers: [],
    doc: { hidden: false, body: new FakeEl('body'), documentElement: new FakeEl('html'), listeners: new Map() },
    fetchQueue: [...(opts.answers ?? [])],
    fetched: [],
    debug: [],
    storage: new Map(Object.entries({ ...opts.storage })),
    streams: [],
    frames: [],
    created: [],
  } as unknown as Harness;
  const document = {
    getElementById: el,
    querySelectorAll: (sel: string) =>
      sel === '#inventory .cell'
        ? [...cells.values()]
        : sel === 'button.q'
          ? quick
          : sel === '#settings tr[data-row]'
            ? advanced
            : sel === '#settings-front tr[data-row]'
              ? front
              : sel === '#settings tr[data-grp]'
                ? grps
                : sel === 'button.mode'
                  ? modeButtons
                  : sel === '[data-layer]'
                    ? layers
                    : sel === '[data-ov]'
                      ? overlays
                      : sel === '[data-go]:not([data-sub])'
                        ? having('go').filter((e) => e.dataset.sub === undefined)
                        : sel === '#subtabs [data-sub]'
                          ? having('sub').filter((e) => e.dataset.go === undefined)
                          : /^\[data-[\w-]+\]$/.test(sel)
                            ? [...(rootHas(sel.slice(6, -1)) ? [h.doc.documentElement] : []), ...having(sel.slice(6, -1))]
                            : [],
    querySelector: (sel: string) => {
      const k = /^\[data-key="([^"]+)"\]:not\(button\)$/.exec(sel)?.[1];
      if (k) return inputs.get(k) ?? null;
      const src = /^\[data-src="([^"]+)"\]$/.exec(sel)?.[1];
      return src ? (srcs.get(src) ?? null) : null;
    },
    createElement: () => {
      const e = new FakeEl();
      h.created.push(e);
      return e;
    },
    addEventListener: (t: string, fn: () => unknown) => h.doc.listeners.set(t, [...(h.doc.listeners.get(t) ?? []), fn]),
    get hidden() {
      return h.doc.hidden;
    },
    title: 'BedrockBot panel', // the count of what waits goes before it
    body: h.doc.body,
    documentElement: h.doc.documentElement,
    activeElement: null,
  };
  h.doc.documentElement.dataset.theme = opts.prefersLight ? 'light' : 'dark';
  if (opts.role) h.doc.documentElement.dataset.role = opts.role; // the server writes it on <html> (renderPanelPage's role)
  // page.ts VIEW_BOOT, which runs in <head> before the modules: the root's dock, tab and section
  const stored = opts.storageThrows ? undefined : opts.storage?.[VIEW_KEY];
  Object.assign(h.doc.documentElement.dataset, { dock: stored && (DOCKS as readonly string[]).includes(stored) ? stored : 'activity', tab: 'now', sub: 'all' });
  const localStorage = {
    getItem: (k: string) => {
      if (opts.storageThrows) throw new Error('SecurityError');
      return h.storage.get(k) ?? null;
    },
    setItem: (k: string, v: string) => {
      if (opts.storageThrows) throw new Error('SecurityError');
      h.storage.set(k, v);
    },
    removeItem: (k: string) => {
      if (opts.storageThrows) throw new Error('SecurityError');
      h.storage.delete(k);
    },
  };
  const fetch = (url: string, init?: { method?: string; body?: string }) => {
    h.fetched.push(url);
    if (init?.method === 'POST') h.posted.push((JSON.parse(init.body!) as { text?: string }).text ?? `${url} ${init.body!}`);
    if (opts.fetch) return opts.fetch(url, init);
    const routed = h.route?.(url) ?? opts.route?.(url);
    if (routed) return routed();
    if (!opts.serve?.some((p) => url.startsWith(p))) {
      if (url.startsWith(ME_PATH) || url.startsWith(DEVICES_PATH)) return notFound();
      if (QUIET.some((p) => url.startsWith(p))) return new Promise(() => undefined);
    }
    const next = h.fetchQueue.shift();
    return next ? next() : Promise.reject(new Error('no answer queued'));
  };
  const resizers: (() => unknown)[] = [];
  const Source = class extends FakeEventSource {
    constructor(url: string) {
      super(url);
      h.streams.push(this);
    }
  };
  const env = {
    document,
    window: { devicePixelRatio: 1, innerWidth: opts.desktop ? 1280 : 390, addEventListener: (t: string, fn: () => unknown) => (t === 'resize' ? resizers.push(fn) : undefined) },
    fetch,
    setTimeout: (fn: () => unknown, ms: number) => h.timers.push({ fn, ms }),
    clearTimeout: () => undefined,
    localStorage,
    console: { debug: (m: string) => h.debug.push(m) },
    location: { href: '/' },
    performance: opts.clock ? { now: () => opts.clock!.now } : performance,
    atob: (s: string) => atob(s),
    ...(opts.EventSource ? { EventSource: opts.EventSource } : opts.stream ? { EventSource: Source } : {}),
    ...(opts.raf ? { requestAnimationFrame: (fn: () => void) => h.frames.push(fn) } : {}),
    ...(opts.notify ? { notify: opts.notify } : {}),
  };
  h.root = h.doc.documentElement.dataset;
  // a tap's click bubbles up to the root (a listener there hears every click, as in a browser)
  h.tap = (id) => [...el(id).fire('click'), ...h.doc.documentElement.fire('click')];
  h.resize = (w) => {
    env.window.innerWidth = w;
    for (const f of resizers) f();
  };
  h.frame = () => {
    for (const f of h.frames.splice(0)) f();
  };
  h.visibility = (hidden) => {
    h.doc.hidden = hidden;
    for (const f of h.doc.listeners.get('visibilitychange') ?? []) f();
  };
  h.started = start(env as unknown as Env);
  return h;
}

export const answer = (s: unknown) => () => Promise.resolve({ status: 200, ok: true, text: () => Promise.resolve(JSON.stringify(s)), json: () => Promise.resolve(s) });

export const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
