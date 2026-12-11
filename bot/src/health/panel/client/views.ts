// Decision 0156: what shows. A desktop shows the map beside the dock, whose tab (Activity, Items, Designs, Settings,
// Advanced) is kept in this browser (VIEW_KEY, try/catch storage; page.ts VIEW_BOOT applies it before the first paint). A
// phone (PHONE_MAX_PX wide or less) shows one tab of its tab bar: Now (the strip grown, then Activity), Map, Items,
// Designs (Track PH1: one tap from any tab) or More (Settings, with the dock's tabs), and always opens on Now; Command
// opens the command bar as a sheet over any tab. The root element carries the page's own `data-tab` (VIEW_BOOT writes
// it before the modules run): it is no tab button, so a click that bubbles up to it switches nothing.
// Every element with `data-go="<dock tab>"` (and `data-sub="<Advanced section>"`) goes there. A module asks shows()
// and hears every change through on() (the map joins its topics the first time it shows; storage too).
import { ADVANCED, DOCKS, PHONE_MAX_PX, PHONE_TABS, VIEW_KEY, type DockName, type PhoneTab, type ViewName } from '../shared.ts';
import type { El } from './dom.ts';
import type { Page } from './page.ts';

export interface Views {
  /** The map, or that dock tab, is on the screen now. */
  shows(v: ViewName): boolean;
  /** Go there: a dock tab (a phone: its tab, More for Settings and Advanced), or the map (a phone: the Map tab). */
  show(v: ViewName, sub?: string): void;
  /** The page is a phone now. */
  phone(): boolean;
  /** Called on every change (and once by start()). */
  on(fn: () => void): void;
  /** Show the remembered dock tab (main.ts, after every module registered). */
  start(): void;
}

export const dockOf = (s: string | null | undefined): DockName => ((DOCKS as readonly string[]).includes(s ?? '') ? (s as DockName) : 'activity');

export function setupViews(page: Page): Views {
  const { ui } = page;
  const env = ui.env;
  const root = ui.doc.documentElement;
  const fns: (() => void)[] = [];
  const phone = (): boolean => (env.window.innerWidth ?? 1280) <= PHONE_MAX_PX;
  const tab = (): PhoneTab => ((PHONE_TABS as readonly string[]).includes(root.dataset.tab ?? '') ? (root.dataset.tab as PhoneTab) : 'now');
  const dock = (): DockName => dockOf(root.dataset.dock);
  const mark = (sel: Iterable<El>, attr: string, v: string): void => {
    for (const b of sel) {
      const on = b.dataset[attr] === v;
      if (b.classList.contains('on') !== on) b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on));
    }
  };
  /** The phone's tab buttons: every `[data-tab]` but the root, whose `data-tab` is the tab that shows. */
  const tabButtons = (): El[] => [...ui.doc.querySelectorAll('[data-tab]')].filter((b) => b !== root);
  const fire = (): void => {
    mark(ui.doc.querySelectorAll('[data-go]:not([data-sub])'), 'go', dock());
    mark(tabButtons(), 'tab', tab());
    mark(ui.doc.querySelectorAll('#subtabs [data-sub]'), 'sub', root.dataset.sub ?? 'all');
    for (const fn of fns) fn();
  };
  const setDock = (d: DockName): void => {
    root.dataset.dock = d;
    ui.store.set(VIEW_KEY, d);
  };
  const setTab = (t: PhoneTab): void => {
    root.dataset.tab = t;
    if (root.dataset.cmd) delete root.dataset.cmd;
  };
  const show = (v: ViewName, sub?: string): void => {
    if (sub && (ADVANCED as readonly string[]).includes(sub)) root.dataset.sub = sub;
    if (v === 'map') setTab('map');
    else {
      setDock(v);
      setTab(v === 'activity' ? 'now' : v === 'items' ? 'items' : v === 'designs' ? 'designs' : 'more');
    }
    fire();
  };
  for (const b of ui.doc.querySelectorAll('[data-go]')) b.addEventListener('click', () => show(dockOf(b.dataset.go), b.dataset.sub));
  for (const b of ui.doc.querySelectorAll('#subtabs [data-sub]'))
    b.addEventListener('click', () => {
      root.dataset.sub = b.dataset.sub ?? 'all';
      fire();
    });
  for (const b of tabButtons())
    b.addEventListener('click', () => {
      const t = b.dataset.tab ?? 'now';
      if (t === 'cmd') {
        // the command bar as a sheet over the tab that shows
        if (root.dataset.cmd) delete root.dataset.cmd;
        else {
          root.dataset.cmd = 'open';
          ui.$('cmd')?.focus?.();
        }
        return;
      }
      if (t === 'now') setDock('activity');
      else if (t === 'items') setDock('items');
      else if (t === 'designs') setDock('designs');
      else if (t === 'more' && (dock() === 'activity' || dock() === 'items' || dock() === 'designs')) setDock('settings');
      setTab(t as PhoneTab);
      fire();
    });
  let wasPhone = phone();
  env.window.addEventListener('resize', () => {
    if (phone() === wasPhone) return;
    wasPhone = !wasPhone;
    fire();
  });
  return {
    shows: (v) => (v === 'map' ? !phone() || tab() === 'map' : dock() === v && (!phone() || tab() !== 'map')),
    show,
    phone,
    on: (fn) => fns.push(fn),
    start: () => {
      // a phone opens on Now (its dock is Activity, the stored tab kept for the desktop); a desktop on its stored tab
      if (phone()) root.dataset.dock = 'activity';
      else setDock(dockOf(ui.store.get(VIEW_KEY)));
      root.dataset.sub ??= 'all';
      setTab('now');
      fire();
    },
  };
}
