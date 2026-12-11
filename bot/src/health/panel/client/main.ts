// The page's entry (docs/panel.md "The page", decision 0061): start(env) wires every part to one Page and renders the
// state the server embedded at once, then the transport (stream, else polling) keeps it current. boot.ts calls it with
// the browser; the unit tests call it with a fake DOM. Decision 0156: the Now strip and the alert slot (shell.ts), the
// preview (preview.ts), the command bar, the map, the dock's Activity, Items, Settings and Advanced, the phone's tabs
// (views.ts). Each part is a module with a setup returning its render.
import { RELOADED_KEY, THEME_KEY } from '../shared.ts';
import { dur, makeUi, type Env } from './dom.ts';
import { setupAccess } from './access.ts';
import { setupCards } from './cards.ts';
import { setupCommands } from './commands.ts';
import { setupInventory } from './inventory.ts';
import { setupLink } from './link.ts';
import { setupLogs } from './logs.ts';
import { setupBring } from './bring.ts';
import { setupMapView } from './mapview.ts';
import { setupStorage } from './storage.ts';
import { setupJobs } from './jobs.ts';
import { setupDesigns } from './designs.ts';
import { setupAway } from './away.ts';
import { setupNotify } from './notify.ts';
import { setupPreview } from './preview.ts';
import { setupShell } from './shell.ts';
import { setupViews } from './views.ts';
import { linkView } from './menu.ts';
import type { Lite, Page } from './page.ts';
import { setupPopup } from './popup.ts';
import { setupSettings } from './settings.ts';
import { setupTables } from './tables.ts';
import { setupTransport, type Transport } from './transport.ts';

/** What start() hands back (the tests look at the transport). */
export interface Started {
  page: Page;
  transport: Transport;
}

/**
 * Decision 0155: a 401 from any panel API call means this browser is not signed in (any more: signed out, expired, its
 * person's role gone): the page goes to `/`, which serves the sign-in page. The stream's 401 ends in polling, whose
 * 401 lands here too.
 */
export function signInOn401(env: Env): void {
  const raw = env.fetch.bind(env);
  env.fetch = (url, init) =>
    raw(url, init).then((r) => {
      if (r.status === 401 && url.startsWith('/api/')) env.location.href = '/';
      return r;
    });
}

export function start(env: Env): Started {
  signInOn401(env);
  const ui = makeUi(env);
  const initial = ui.need('initial').textContent ?? '{}';
  const last = JSON.parse(initial) as Lite;
  const unset = (): never => {
    throw new Error('panel: not wired yet');
  };
  const listeners: [string, (data: string, id: string) => void][] = [];
  const page: Page = {
    ui,
    last,
    link: linkView(last.link, Date.now(), null),
    send: unset,
    run: unset,
    toast: unset,
    preview: unset,
    openMenu: unset,
    closeMenu: unset,
    menuKey: () => null,
    applyLink: unset,
    refreshSoon: () => undefined,
    listen: (topic, fn) => listeners.push([topic, fn]), // handed to the transport once it exists (below)
    unlisten: (topic) => listeners.splice(0, listeners.length, ...listeners.filter(([t]) => t !== topic)),
    streaming: () => !!env.EventSource, // until the transport exists (below): a browser with EventSource streams
  };

  // ---- theme (dark by default; prefers-color-scheme; a stored choice wins: page.ts sets it before the first paint)
  const root = ui.doc.documentElement;
  const themeBtn = ui.$('theme');
  const showTheme = (): void => {
    if (themeBtn) themeBtn.textContent = root.dataset.theme === 'light' ? 'dark' : 'light';
  };
  themeBtn?.addEventListener('click', () => {
    root.dataset.theme = root.dataset.theme === 'light' ? 'dark' : 'light';
    ui.store.set(THEME_KEY, root.dataset.theme);
    showTheme();
  });
  showTheme();

  // decision 0156: what shows (the dock's tab, the phone's tab), the queue (the strip and the preview read it), the shell
  const views = setupViews(page);
  const jobs = setupJobs(page, views);
  const queue = () => jobs.summary()?.queue ?? null;
  const shell = setupShell(page, views, queue);
  const preview = setupPreview(page, { role: () => shell.role(), queue });
  page.preview = (r) => preview.open(r);
  let me: string | null = null;
  let stock: [string, string][] = [];
  const map = setupMapView(page, views, (o) => {
    storage.prime(); // "to me" needs the summary's `me`
    bring.open(o);
  });
  const items = (): [string, string][] => {
    const carried = new Map<string, number>();
    for (const x of page.last.inventory?.slots ?? []) if (x) carried.set(x.name, (carried.get(x.name) ?? 0) + x.count);
    const out: [string, string][] = [...carried].map(([n, k]) => [n, `${k} carried`]);
    for (const [n, said] of stock) if (!carried.has(n)) out.push([n, said]);
    return out;
  };
  const commands = setupCommands(page, () => map.waypoints(), items); // binds page.send; the toast and the menu come next
  setupPopup(page, () => {
    commands.hidePalette();
    preview.close();
  });
  page.applyLink = setupLink(page);
  const renderInventory = setupInventory(page);
  const renderCards = setupCards(page);
  const renderLogs = setupLogs(page);
  const renderSettings = setupSettings(page);
  // decision 0065: Items' stored half and its Bring picker
  const bring = setupBring(page, () => me);
  const storage = setupStorage(page, views, bring, (x, y, z, dim) => map.focus(x, y, z, dim), (s) => {
    me = s.me;
    stock = s.categories.flatMap((c) => c.top.map(([n, k]): [string, string] => [n, `${k} stored`]));
    bring.update();
  });
  const away = setupAway(page, views, jobs); // Activity's record, the questions, the notes
  const renderNotify = setupNotify(page, views);
  setupAccess(page, views);
  setupDesigns(page, views); // decision 0170 addendum: the saved designs, the presets, the 3D view
  setupTables(page, (cmds) => commands.setHelp(cmds));
  jobs.onChange(() => {
    shell.render(page.last);
    preview.refresh();
  });
  views.start(); // the remembered dock tab, before the transport exists: its modules' topics go into the first stream

  function render(s: Lite): void {
    page.last = s;
    page.applyLink(linkView(s.link, Date.now(), null));
    renderInventory(s);
    renderCards(s);
    renderLogs(s);
    renderSettings(s);
    map.render(s);
    away.render(s);
    if (s.away) renderNotify(s.away);
    shell.render(s);
    preview.refresh();
  }
  let renders = 0;
  const timed = (s: Lite, bytes: number, via: string): void => {
    const t0 = env.performance.now();
    render(s);
    const ms = env.performance.now() - t0;
    if (renders++ % 30 === 0) env.console.debug(`panel: render ${ms.toFixed(2)} ms, state ${bytes} bytes${via ? ` (${via})` : ''}`);
  };

  // ---- stale: the last state is old (a failed poll or a dropped stream), until the next one
  let lastOk = Date.now();
  let downSince: number | null = null;
  const stale = (on: boolean, why: string): void => {
    const e = ui.$('stale');
    if (e) {
      e.hidden = !on;
      if (on) e.textContent = `stale ${dur((Date.now() - lastOk) / 1000)}`;
    }
    const body = ui.doc.body;
    if (body.classList.contains('is-stale') !== on) body.classList.toggle('is-stale', on);
    ui.text('err', on ? why : '');
  };
  // ---- Track PH1: a page left open across a restart with new code (a phone's tab kept for days) reloads itself, once
  // per version, when nothing is being typed or previewed; until then the strip says so
  let newer: string | null = null;
  const reloadIfNewer = (): void => {
    if (!newer) return;
    const a = ui.doc.activeElement as { tagName?: string; value?: string } | null;
    const typing = !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA') && !!a.value;
    if (typing || preview.isOpen() || ui.store.get(RELOADED_KEY) === newer) {
      ui.text('err', 'A new version of the panel is out: reload the page.');
      return;
    }
    ui.store.set(RELOADED_KEY, newer);
    env.location.href = '/';
  };
  const transport = setupTransport(page, {
    state: (s, bytes, via) => timed(s, bytes, via === 'poll' ? '' : `stream ${via}`),
    hello: (h) => {
      const mine = ui.doc.body.dataset.ui;
      if (h.ui && mine && h.ui !== mine) newer = h.ui;
      reloadIfNewer();
    },
    ok: () => {
      lastOk = Date.now();
      downSince = null;
      stale(false, '');
      reloadIfNewer();
    },
    fail: (why) => {
      downSince ??= lastOk;
      stale(true, why);
      page.applyLink(linkView(page.last.link, Date.now(), downSince));
    },
  });
  page.refreshSoon = () => transport.refreshSoon();
  for (const [topic, fn] of listeners.splice(0)) transport.on(topic, fn);
  page.listen = (topic, fn) => transport.on(topic, fn);
  page.unlisten = (topic) => transport.off(topic);
  page.streaming = () => transport.mode() === 'stream';

  timed(last, initial.length, '');
  transport.start();
  return { page, transport };
}
