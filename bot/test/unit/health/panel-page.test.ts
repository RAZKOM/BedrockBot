// docs/panel.md "The page": the page markup (41 inventory cells, a marker for every block and every id
// the modules name, no external URLs) and the page's browser modules (decision 0061: client/main.ts
// start() on the fake DOM of panel-dom.ts, the poll fallback of an old browser): the first render fills
// the cells, the Now strip and the Advanced blocks from the embedded state, a poll updates only what
// changed, a failed poll shows the stale marker, a hidden tab polls every 10 s, the theme toggle survives
// a storage that throws; the context menus and every action through the preview (decision 0156), Stop /
// Pause, settings, the chips, log filter and suggestions. The stream transport: panel-transport.test.ts;
// the shell, the alert slot and the roles: panel-shell.test.ts; budgets: panel-budgets.test.ts.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { HIDDEN_POLL_MS, MAP_PREFS_KEY, MAP_TILES_KEEP, POLL_MS } from '../../../src/health/panel/shared.ts';
import { clientModules } from '../../../src/health/panel/assets.ts';
import { answer, flush, runPage, type FakeEl, type Harness } from './panel-dom.ts';
import { GLYPHS } from '../../../src/health/panel/glyphs.ts';
import { ICON_CLASSES } from '../../../src/health/panel/inventory.ts';
import { renderPanelPage, STATUS_BLOCKS } from '../../../src/health/panel/page.ts';
import { liteState, QUICK_COMMANDS, type PanelState } from '../../../src/health/panel/state.ts';
import { fullInventory, fullState, stack } from './panel-fixtures.ts';
import { RuntimeSettings } from '../../../src/config/settings.ts';
import type { ItemStack } from '../../../src/world/types.ts';

const ids = (html: string): Set<string> => new Set([...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]!));

describe('panel page markup', () => {
  const s = fullState();
  const html = renderPanelPage(s);

  it('the inventory grid: 36 + 5 cells, hotbar after the main inventory', () => {
    expect(html.match(/class="cell /g)).toHaveLength(41);
    const slots = [...html.matchAll(/data-slot="([^"]+)"/g)].map((m) => m[1]!);
    expect(slots).toEqual(['a0', 'a1', 'a2', 'a3', 'off', ...Array.from({ length: 27 }, (_, i) => `s${i + 9}`), ...Array.from({ length: 9 }, (_, i) => `s${i}`)]);
    for (const c of ICON_CLASSES) expect(html).toContain(`<symbol id="g-${c}" viewBox="0 0 16 16">`);
    expect(Object.keys(GLYPHS).sort()).toEqual([...ICON_CLASSES].sort());
  });

  it('a marker for every status block and every id the modules name', () => {
    const have = ids(html);
    for (const b of STATUS_BLOCKS) expect(have).toContain(b);
    const dir = new URL('../../../src/health/panel/client/', import.meta.url);
    const src = readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => readFileSync(new URL(f, dir), 'utf8')).join('\n');
    const named = new Set([...src.matchAll(/\b(?:text|width|\$|need)\('([a-z-]+)'/g)].map((m) => m[1]!));
    expect(named.size).toBeGreaterThan(60);
    for (const id of named) expect([id, have.has(id)]).toEqual([id, true]);
    for (const m of ['id="now"', 'id="alert"', 'id="cmdform"', 'data-cmd="!home go"', 'id="p-settings"', 'data-key="guardRadius"', 'id="a-log"', 'id="helpbox"', 'id="mapscreen"', 'id="dt-activity"', 'id="tb-now"', 'id="pv"', 'id="stale"', 'id="theme"', 'href="/api/chests"']) expect(html).toContain(m);
  });

  it('no external URLs or assets: the only script is the entry module, the only links preload the modules', () => {
    expect(html.match(/https?:\/\//g)).toBeNull(); // the bot's own links are relative (/map, /api/chests, /ui/...)
    expect(html).not.toMatch(/@import|url\(|\ssrc="(?!\/)/);
    const m = clientModules();
    expect([...html.matchAll(/<script type="module" src="([^"]+)"><\/script>/g)].map((x) => x[1])).toEqual([m.url('client/boot.ts')]);
    expect([...html.matchAll(/<link\b[^>]*>/g)].map((x) => x[0])).toEqual(m.urls().map((u) => `<link rel="modulepreload" href="${u}">`));
    expect(html).not.toMatch(/<script>(?!\(function\(\)\{var t=null;try\{t=localStorage)/); // the theme boot is the only inline classic script
  });

  it('the embedded state is the lite poll shape, with no closing script tag in it', () => {
    const m = /<script type="application\/json" id="initial">([^<]*)<\/script>/.exec(html);
    expect(m).not.toBeNull();
    expect(JSON.parse(m![1]!)).toEqual(JSON.parse(JSON.stringify(liteState(s))));
    const evil = renderPanelPage(fullState({ logs: () => ['</script><script>alert(1)</script>'] }));
    expect(evil).not.toContain('</script><script>alert(1)');
  });
});


describe('panel page script (fake DOM)', () => {
  it('the first render fills the cells and the status blocks from the embedded state', () => {
    const s = fullState();
    const h = runPage(renderPanelPage(s));
    const sword = h.cells.get('s0')!;
    expect(sword.querySelector('use').getAttribute('href')).toBe('#g-sword');
    expect(sword.style.color).toBe('#c9ccd1');
    expect(sword.querySelector('.ab').textContent).toBe('ISw');
    expect(sword.querySelector('.ct').textContent).toBe(''); // count 1
    expect(sword.querySelector('.dur').hidden).toBe(false);
    expect(sword.querySelector('.dur').firstChild!.style.width).toBe('50%');
    expect(sword.title).toBe('iron sword, durability 125/250 (50%)');
    expect(h.cells.get('s9')!.querySelector('.ct').textContent).toBe('64');
    expect(h.cells.get('s9')!.querySelector('.dur').hidden).toBe(true);
    expect(h.cells.get('s2')!.classList.contains('sel')).toBe(true);
    expect(h.cells.get('s0')!.classList.contains('sel')).toBe(false);
    expect(h.cells.get('a1')!.querySelector('use').getAttribute('href')).toBe('#g-chestplate');
    expect(h.cells.get('off')!.querySelector('use').getAttribute('href')).toBe('#g-shield');
    expect(h.cells.get('s32')!.title).toBe('red shulker box, 128 cobblestone, 10 iron ingot (3/27 slots)');
    const t = (id: string) => h.els.get(id)!.textContent;
    // the Now strip: the vitals, the job in words with its count and bar, why
    expect(t('v-health')).toBe('17.5');
    expect(h.els.get('b-health')!.style.width).toBe('87.5%');
    expect(t('v-armour')).toBe('15');
    expect(t('v-slots')).toBe('0 free');
    expect(t('now-pill')).toBe('working');
    expect(t('now-what')).toBe('get');
    expect(t('now-count')).toBe('12 / 32');
    expect(h.els.get('now-bar')!.style.width).toBe('37.5%');
    expect(t('now-eta')).toBe('about 1 min left');
    expect(t('now-why')).toBe('getting 32 oak_log: 12/32 (fell 3 trees) · typed');
    expect(t('now-where')).toMatch(/^overworld · day 12 · 12:00 · 18312 -60 17028$/);
    // Advanced, Diagnostics
    expect(t('v-sat')).toBe('4.8');
    expect(t('v-time')).toBe('12:00 day, day 12 (6000)');
    expect(t('v-weather')).toBe('rain');
    expect(t('v-deaths')).toBe('1');
    expect(h.els.get('stack')!.children).toHaveLength(3);
    expect(t('c-damage')).toBe('37.5 in 21 hits');
    expect(t('m-chests')).toBe('9 known: 8 reachable, 1 unreachable');
    expect(t('m-ores')).toBe('11: 6 iron ore, 4 coal ore, 1 diamond ore');
    expect(t('p-plans')).toBe('120 (14 interims, 118 results, 2 failed)');
    expect(t('k-reconnects')).toBe('1 (1 disconnects)');
    expect(t('inv-sum')).toBe('36/36 slots used, armour 15/20');
    expect(h.debug[0]).toMatch(/^panel: render \d+\.\d\d ms, state \d+ bytes$/);
    expect(h.timers.at(-1)!.ms).toBe(POLL_MS);
  });

  it('Track REL2: the milk, rockets and elytra rows show only with a value (a newcomer has none)', async () => {
    const h = runPage(renderPanelPage(fullState()));
    const rows = ['v-milk', 'v-rockets', 'v-elytra'];
    for (const id of rows) expect([id, h.els.get(id)!.hidden, h.els.get(`${id}-k`)!.hidden]).toEqual([id, true, true]); // was `-`
    h.fetchQueue.push(answer(liteState(fullState({ milk: () => '1 of 2 milk buckets', rockets: () => '3 of 64 (3 loose), 0 gunpowder, 0 paper' }))));
    await h.timers.at(-1)!.fn();
    expect([h.els.get('v-milk')!.hidden, h.els.get('v-milk-k')!.hidden, h.els.get('v-milk')!.textContent]).toEqual([false, false, '1 of 2 milk buckets']);
    expect(h.els.get('v-rockets')!.textContent).toBe('3 of 64 (3 loose), 0 gunpowder, 0 paper');
    expect(h.els.get('v-elytra')!.hidden).toBe(true);
    h.fetchQueue.push(answer(liteState(fullState())));
    await h.timers.at(-1)!.fn();
    expect([h.els.get('v-milk')!.hidden, h.els.get('v-milk-k')!.hidden]).toEqual([true, true]); // the milk drunk, the chore off: gone again
  });

  it('item pictures (decision 0046): a cell asks for /icons/<name>.png, shows it once loaded, keeps its glyph for a 404 and asks once per name', async () => {
    const h = runPage(renderPanelPage(fullState()));
    const sword = h.cells.get('s0')!;
    const img = sword.querySelector('img');
    expect(img.src).toBe('/icons/iron_sword.png');
    expect(img.hidden).toBe(true); // the glyph shows until the picture is in
    expect(sword.classList.contains('tex')).toBe(false);
    img.fire('load');
    expect(img.hidden).toBe(false);
    expect(sword.classList.contains('tex')).toBe(true);
    // the same item in two cells: one 404 teaches the page that the name has none
    const [c9, c10] = [h.cells.get('s9')!, h.cells.get('s10')!];
    expect(c9.querySelector('img').src).toBe('/icons/cobblestone.png');
    c10.querySelector('img').fire('load');
    expect(c10.classList.contains('tex')).toBe(true);
    c9.querySelector('img').fire('error');
    expect(c9.querySelector('img').hidden).toBe(true);
    expect(c9.classList.contains('tex')).toBe(false);
    const inv = fullInventory();
    (inv.slots as (ItemStack | null)[])[10] = stack('cobblestone', 63); // s10 changes, the item is the same
    (inv.slots as (ItemStack | null)[])[0] = stack('diamond_pickaxe', 1); // s0 is another item
    h.fetchQueue.push(answer(liteState(fullState({ inventory: () => inv }))));
    await h.timers.at(-1)!.fn();
    expect(c10.querySelector('img').hidden).toBe(true); // no new request for a name that has none
    expect(c10.classList.contains('tex')).toBe(false);
    expect(sword.querySelector('img').src).toBe('/icons/diamond_pickaxe.png');
    expect(sword.querySelector('img').hidden).toBe(true); // until the new one loads
    expect(sword.classList.contains('tex')).toBe(false);
  });

  it('item pictures: nothing is requested when the server has none, or for an empty cell', () => {
    const h = runPage(renderPanelPage(fullState({ icons: () => false })));
    for (const c of h.cells.values()) expect(c.querySelector('img').src).toBe('');
    const empty = runPage(renderPanelPage(fullState({ inventory: () => ({ slots: [], selected: 0, window: () => undefined, rawItem: () => undefined }) })));
    for (const c of empty.cells.values()) expect(c.querySelector('img').src).toBe('');
  });

  it('a poll writes only what changed; tapping a slot shows its details', async () => {
    const s = fullState();
    const h = runPage(renderPanelPage(s));
    const writes = () => [...h.els.values()].reduce((n, e) => n + e.writes, 0);
    const before = writes();
    h.fetchQueue.push(answer(liteState(s)));
    await h.timers.at(-1)!.fn();
    expect(h.fetched.filter((u) => u.startsWith('/api/state'))).toEqual(['/api/state?lite=1']);
    expect(writes()).toBe(before); // same state: no text node touched
    const moved = fullState({ vitals: () => ({ health: 9, food: 18 }), inventory: () => ({ slots: [], selected: 4, window: () => undefined, rawItem: () => undefined }) });
    h.fetchQueue.push(answer(liteState(moved)));
    await h.timers.at(-1)!.fn();
    expect(h.els.get('v-health')!.textContent).toBe('9');
    expect(h.cells.get('s0')!.classList.contains('empty')).toBe(true);
    expect(h.cells.get('s4')!.classList.contains('sel')).toBe(true);
    expect(h.cells.get('s0')!.title).toBe('hotbar 1: empty');
    h.fetchQueue.push(answer(liteState(s)));
    await h.timers.at(-1)!.fn();
    h.cells.get('s31')!.fire('click');
    expect(h.els.get('iteminfo')!.textContent).toBe('inventory 31: undyed shulker box\ncount 1\nshulker box: 64 test item number 0, 63 test item number 1, 62 test item number 2, 61 test item number 3, 60 test item number 4, 59 test item number 5, 58 test item number 6, 57 test item number 7, +19 more kinds (27/27 slots)');
    h.cells.get('a3')!.fire('click');
    expect(h.els.get('iteminfo')!.textContent).toBe('feet: iron boots\ncount 1\ndurability 5 of 195 (3%)');
  });

  it('a failed poll shows the stale marker; a hidden tab polls every 10 s; visible again polls at once', async () => {
    const s = fullState();
    const h = runPage(renderPanelPage(s));
    h.fetchQueue.push(() => Promise.reject(new Error('Failed to fetch')));
    await h.timers.at(-1)!.fn();
    expect(h.els.get('stale')!.hidden).toBe(false);
    expect(h.els.get('stale')!.textContent).toMatch(/^stale \d+ s$/);
    expect(h.doc.body.classList.contains('is-stale')).toBe(true);
    expect(h.els.get('err')!.textContent).toBe('offline: Failed to fetch');
    h.doc.hidden = true;
    h.fetchQueue.push(answer(liteState(s)));
    await h.timers.at(-1)!.fn();
    expect(h.els.get('stale')!.hidden).toBe(true);
    expect(h.doc.body.classList.contains('is-stale')).toBe(false);
    expect(h.timers.at(-1)!.ms).toBe(HIDDEN_POLL_MS);
    h.doc.hidden = false;
    for (const f of h.doc.listeners.get('visibilitychange') ?? []) f();
    expect(h.timers.at(-1)!.ms).toBe(0);
  });

  it('theme: the toggle flips and stores the choice; a storage that throws changes nothing else', () => {
    const html = renderPanelPage(fullState());
    const h = runPage(html);
    expect(h.els.get('theme')!.textContent).toBe('light');
    h.els.get('theme')!.fire('click');
    expect(h.doc.documentElement.dataset.theme).toBe('light');
    expect(h.storage.get('bbpanel-theme')).toBe('light');
    expect(h.els.get('theme')!.textContent).toBe('dark');
    const blocked = runPage(html, { storageThrows: true, prefersLight: true });
    expect(blocked.els.get('theme')!.textContent).toBe('dark');
    expect(() => blocked.els.get('theme')!.fire('click')).not.toThrow();
    expect(blocked.doc.documentElement.dataset.theme).toBe('dark');
    expect(html).toContain("try{t=localStorage.getItem('bbpanel-theme')}catch(e){}");
  });

  // the render time (median under 20 ms) is checked in the perf project (test/perf/panel.perf.test.ts);
  // here the 50 polls that change every cell render, the last one the full inventory
  it('50 polls with a full inventory, every cell changing, render; the last is the full one (time: test/perf)', async () => {
    const s = liteState(fullState()) as unknown as PanelState;
    const h = runPage(renderPanelPage(fullState()));
    const empty = liteState(fullState({ inventory: () => ({ slots: [], selected: 0, window: () => undefined, rawItem: () => undefined }) }));
    for (let i = 0; i < 50; i++) h.fetchQueue.push(answer(i % 2 ? s : empty)); // every poll changes all 36 cells
    for (let i = 0; i < 50; i++) {
      await h.timers.at(-1)!.fn();
      expect(h.els.get('inv-sum')!.textContent, `poll ${i}`).toMatch(i % 2 ? /^36\/36 slots used/ : /^0\/36 slots used/);
    }
  });
});

// ---- the interactions on the fake DOM ----------------------------------------------------

const menuButtons = (h: Harness): FakeEl[] => h.els.get('menu')!.children.filter((c) => c.dataset.act);
const labels = (h: Harness): string[] => menuButtons(h).map((b) => b.textContent);
const pick = (h: Harness, id: string): FakeEl => menuButtons(h).find((b) => b.dataset.act === id)!;
const ok = (replies: string[]) => answer({ ok: true, command: '', replies });

describe('panel page script: menus and controls through the preview (decision 0156, fake DOM)', () => {
  it('tapping a cell opens its menu; an action opens the preview (nothing sent), Run now sends it and toasts the reply', async () => {
    const h = runPage(renderPanelPage(fullState()));
    const menu = h.els.get('menu')!;
    expect(menu.hidden).toBe(true);
    h.cells.get('s0')!.fire('click');
    expect(menu.hidden).toBe(false);
    expect(menu.children[0]!.textContent).toBe('hotbar 1: iron sword, durability 125/250 (50%)');
    expect(labels(h)).toEqual(['Select (hold slot 1)', 'Drop', 'Unload now']);
    pick(h, 'select').fire('click');
    expect(menu.hidden).toBe(true);
    expect(h.posted).toEqual([]); // nothing before a tap in the preview
    expect(h.els.get('pv')!.hidden).toBe(false);
    expect(h.els.get('pv-title')!.textContent).toMatch(/^Select \(hold slot 1\): hotbar 1: iron sword/);
    expect(h.els.get('pv-cmd')!.textContent).toBe('!select 0');
    expect(h.els.get('pv-run')!.className).toBe('btn primary');
    expect(h.els.get('pv-checks')!.children.map((c) => c.textContent)).toEqual(['Run now replaces get (getting 32 oak_log: 12/32 (fell 3 trees)).']);
    h.fetchQueue.push(ok(['selected hotbar slot 0: iron_sword x1']));
    h.tap('pv-run');
    await flush();
    expect(h.posted).toEqual(['!select 0']);
    expect(h.els.get('pv')!.hidden).toBe(true);
    expect(h.els.get('toast')!.hidden).toBe(false);
    expect(h.els.get('toast')!.textContent).toBe('!select 0\nselected hotbar slot 0: iron_sword x1');
    expect(h.timers.at(-1)!.ms).toBe(300); // the state is polled again right after
  });

  it('a destructive drop: Run now is red; Cancel sends nothing; Add to queue sends it as a job', async () => {
    const h = runPage(renderPanelPage(fullState()));
    h.cells.get('s9')!.fire('click');
    expect(labels(h)).toEqual(['Drop 1', 'Drop the stack (64)', 'Drop all 1280 cobblestone', 'Unload now']);
    pick(h, 'dropstack').fire('click');
    expect(h.posted).toEqual([]);
    expect(h.els.get('pv-cmd')!.textContent).toBe('!drop slot 9');
    expect(h.els.get('pv-run')!.className).toBe('btn danger');
    h.tap('pv-cancel');
    expect(h.els.get('pv')!.hidden).toBe(true);
    expect(h.posted).toEqual([]);
    h.cells.get('s9')!.fire('click');
    pick(h, 'dropstack').fire('click');
    h.fetchQueue.push(ok(['dropped 64 cobblestone']));
    h.tap('pv-run');
    await flush();
    expect(h.posted).toEqual(['!drop slot 9']);
    h.cells.get('s10')!.fire('click');
    pick(h, 'dropall').fire('click');
    expect(h.els.get('pv-queue')!.hidden).toBe(false);
    h.fetchQueue.push(ok(['queued #1']));
    h.tap('pv-queue');
    await flush();
    expect(h.posted[1]).toMatch(/^!queue add !drop /);
  });

  it('a shulker box shows its contents locally; the offhand cell clears; tapping the same cell closes', async () => {
    const h = runPage(renderPanelPage(fullState()));
    h.cells.get('s32')!.fire('click');
    pick(h, 'box').fire('click');
    expect(h.posted).toEqual([]);
    expect(h.els.get('pv')!.hidden).toBe(true); // local: no preview
    expect(h.els.get('iteminfo')!.textContent).toContain('shulker box: 128 cobblestone, 10 iron ingot (3/27 slots)');
    h.cells.get('off')!.fire('click');
    expect(labels(h)).toEqual(['Back into the inventory']);
    pick(h, 'offclear').fire('click');
    h.fetchQueue.push(ok(['offhand: shield moved back into the inventory']));
    h.tap('pv-run');
    await flush();
    expect(h.posted).toEqual(['!offhand clear']);
    h.cells.get('s4')!.fire('click');
    expect(h.els.get('menu')!.hidden).toBe(false);
    h.cells.get('s4')!.fire('click');
    expect(h.els.get('menu')!.hidden).toBe(true);
  });

  it('Stop on each user process (Advanced, through the preview), Pause / Resume in the strip by the paused flag', async () => {
    const h = runPage(renderPanelPage(fullState({ paused: () => false })));
    const items = h.els.get('stack')!.children;
    const stops = items.map((li) => li.children.find((c) => c.dataset.cmd === '!stop')).filter((b): b is FakeEl => b !== undefined);
    expect(stops).toHaveLength(2); // get and build (user); guard (auto) has none
    expect(h.els.get('btn-pause')!.hidden).toBe(false);
    expect(h.els.get('btn-resume')!.hidden).toBe(true);
    stops[0]!.fire('click');
    expect(h.els.get('pv-cmd')!.textContent).toBe('!stop');
    expect(h.els.get('pv-queue')!.hidden).toBe(true); // the queue never holds a !stop
    h.fetchQueue.push(ok(['stopped (was get)']));
    h.tap('pv-run');
    await flush();
    h.fetchQueue.push(ok(['paused']));
    h.els.get('btn-pause')!.fire('click');
    await flush();
    expect(h.posted).toEqual(['!stop', '!pause']);
    h.fetchQueue.push(answer(liteState(fullState({ paused: () => true }))));
    await h.timers.at(-1)!.fn();
    expect(h.els.get('btn-pause')!.hidden).toBe(true);
    expect(h.els.get('btn-resume')!.hidden).toBe(false);
    expect(h.els.get('now-pill')!.textContent).toBe('paused');
    expect(h.els.get('paused')!.textContent).toBe('Commands are held (!pause): Resume in the strip goes on.');
  });

  it('settings: the first ones in Settings, the rest in All settings; Reset when changed, a switch sends on / off, a mode through the preview with what it changes, the filters', async () => {
    const h = runPage(renderPanelPage(fullState({ settings: new RuntimeSettings() })));
    const guard = h.rows.get('guardRadius')!; // a Settings tab row
    const reach = h.rows.get('guardReach')!; // an All settings row
    expect(guard.querySelector('button.reset').hidden).toBe(true);
    expect(h.inputs.get('sprint')!.checked).toBe(true);
    expect(h.els.get('mode-now')!.textContent).toBe('normal');
    const changed = new RuntimeSettings();
    changed.set('guardRadius', 20);
    changed.set('guardReach', 30);
    h.fetchQueue.push(answer(liteState(fullState({ settings: changed }))));
    await h.timers.at(-1)!.fn();
    expect(guard.classList.contains('changed')).toBe(true);
    expect(guard.querySelector('button.reset').hidden).toBe(false);
    expect(h.inputs.get('guardRadius')!.value).toBe('20');
    expect(h.els.get('mode-now')!.textContent).toBe('custom');
    h.fetchQueue.push(ok(['guardRadius = 16 (was 20)']));
    guard.querySelector('button.reset').fire('click');
    await flush();
    const sprint = h.inputs.get('sprint')!;
    sprint.checked = false;
    h.fetchQueue.push(ok(['sprint = off']));
    sprint.fire('change');
    await flush();
    expect(h.posted).toEqual(['!set guardRadius default', '!set sprint off']);
    const careful = h.modeButtons.find((b) => b.dataset.mode === 'careful')!;
    careful.fire('click');
    expect(h.posted).toHaveLength(2);
    expect(h.els.get('pv-title')!.textContent).toBe('Mode careful');
    expect(h.els.get('pv-cmd')!.textContent).toBe('!mode careful');
    const said = h.els.get('pv-checks')!.children.map((c) => c.textContent);
    expect(said).toContain('fleeHealth: 8 -> 12');
    expect(said).toContain('guardRadius: 20 -> 8');
    h.fetchQueue.push(ok(['mode careful: ...']));
    h.tap('pv-run');
    await flush();
    expect(h.posted.at(-1)).toBe('!mode careful');
    // the filters work on All settings; the Settings tab's rows always show
    h.els.get('set-changed')!.checked = true;
    h.els.get('set-changed')!.fire('change');
    expect(reach.hidden).toBe(false);
    expect(h.rows.get('sprint')!.hidden).toBe(true);
    expect(guard.hidden).toBe(false);
    h.els.get('set-changed')!.checked = false;
    h.els.get('set-q')!.value = 'sprint';
    h.els.get('set-q')!.fire('input');
    expect(h.rows.get('sprint')!.hidden).toBe(false);
    expect(reach.hidden).toBe(true);
    expect(guard.hidden).toBe(false);
  });

  it('the six chips (a command that only answers runs at once, the rest open the preview), the log filter, the suggestions: commands, then items', async () => {
    const h = runPage(renderPanelPage(fullState()), { serve: ['/api/help'] });
    expect(h.quick.map((b) => b.dataset.cmd)).toEqual(QUICK_COMMANDS);
    const chip = (c: string): FakeEl => h.quick.find((b) => b.dataset.cmd === c)!;
    h.fetchQueue.push(ok(['status: up 2h']));
    chip('!status').fire('click');
    await flush();
    expect(h.posted).toEqual(['!status']);
    expect(h.els.get('pv')!.hidden).toBe(true);
    chip('!home go').fire('click');
    expect(h.els.get('pv')!.hidden).toBe(false);
    expect(h.els.get('pv-cmd')!.textContent).toBe('!home go');
    h.tap('pv-cancel');
    expect(h.posted).toEqual(['!status']);
    // the log: the modules seen are offered; level and text filters
    expect(h.els.get('log-mod')!.children.map((o) => o.value)).toEqual(['move']);
    h.els.get('log-level')!.value = 'WARN';
    h.els.get('log-level')!.fire('change');
    expect(h.els.get('logs')!.textContent).toBe('(no line matches the filter)');
    h.els.get('log-level')!.value = '';
    h.els.get('log-q')!.value = '(plan 7)';
    h.els.get('log-q')!.fire('input');
    expect(h.els.get('logs')!.textContent.split('\n')).toHaveLength(1);
    // the suggestions: the commands from /api/help, a pick fills the bar
    h.fetchQueue.push(answer({ commands: [{ name: 'goto', tier: 'more', group: 'go', syntax: 'x y z', help: 'walk to a feet block' }, { name: 'get', tier: 'front', group: 'work', syntax: '<item> [n]', help: 'get items' }] }));
    const cmd = h.els.get('cmd')!;
    cmd.fire('focus');
    await flush();
    expect(h.fetched.at(-1)).toBe('/api/help');
    cmd.value = 'go';
    cmd.fire('input');
    const pal = h.els.get('palette')!;
    expect(pal.hidden).toBe(false);
    const said = () => pal.children.map((c) => c.textContent || c.children.map((x) => x.textContent).join(' '));
    expect(said()).toEqual(['more commands', '!goto x y z walk to a feet block']);
    pal.children[1]!.fire('pointerdown');
    expect(cmd.value).toBe('!goto ');
    expect(pal.hidden).toBe(true);
    // after get: the items carried and stored
    cmd.value = '!get cobble';
    cmd.fire('input');
    expect(said()[0]).toBe('!get cobblestone 1280 carried');
    pal.children[0]!.fire('click');
    expect(cmd.value).toBe('!get cobblestone ');
    // Enter: the preview of the command as typed; plain words go to the planner
    h.els.get('cmdform')!.fireWith('submit', {});
    expect(h.els.get('pv-cmd')!.textContent).toBe('!get cobblestone');
    h.tap('pv-cancel');
    cmd.value = 'build me a house';
    h.els.get('cmdform')!.fireWith('submit', {});
    expect(h.els.get('pv-cmd')!.textContent).toBe('!do build me a house');
    expect(h.els.get('pv-checks')!.children[0]!.textContent).toMatch(/^Not a command it knows/);
    expect(h.posted).toEqual(['!status']);
  });
});

describe('panel page script: the offline banner (fake DOM)', () => {
  const kickedState = (now: number) =>
    fullState({
      connState: () => 'connecting',
      healthy: () => false,
      link: () => ({ state: 'connecting', since: now - 3000, retryAt: now + 20_000, attempt: 2, lastDisconnect: { ts: new Date(now - 60_000).toISOString(), kind: 'kick', reason: 'kicked_for_idle' } }),
    });
  const rows = (h: Harness): string[] => h.els.get('link-rows')!.children.map((c) => c.textContent);

  it('the markup: the banner is hidden while online and shown for a disconnected state', () => {
    expect(renderPanelPage(fullState())).toMatch(/<section id="panel-link" class="link" role="status" aria-live="polite" hidden>/);
    expect(renderPanelPage(kickedState(Date.now()))).toMatch(/<section id="panel-link" class="link" role="status" aria-live="polite">/);
  });

  it('reconnecting: the banner says why and when, actions are greyed, world commands are not sent; it all comes back when the bot spawns', async () => {
    const h = runPage(renderPanelPage(kickedState(Date.now())));
    const banner = h.els.get('panel-link')!;
    expect(banner.hidden).toBe(false);
    expect(banner.className).toBe('link link-bad');
    expect(h.els.get('link-title')!.textContent).toBe('Kicked: reconnecting');
    expect(h.els.get('link-detail')!.textContent).toMatch(/not in the game/);
    const r = rows(h);
    expect(r.slice(0, 2)).toEqual(['last disconnect', 'kick: kicked_for_idle (1 min ago)']);
    expect(r[2]).toBe('next try');
    expect(r[3]).toMatch(/^in (19|20) s \(attempt 2\)$/);
    expect(h.els.get('link-signin')!.hidden).toBe(true);
    expect(h.doc.body.classList.contains('is-offline')).toBe(true);
    expect(h.els.get('inv-sum')!.textContent).toBe('36/36 slots used, armour 15/20 (last known)');
    const q = (c: string) => h.quick.find((b) => b.dataset.cmd === c)!;
    expect(q('!status').disabled).toBe(false);
    expect(q('!home go').disabled).toBe(true);
    expect(h.els.get('btn-stop')!.disabled).toBe(false); // the strip's Stop always goes
    // a cell's menu: no command actions, a note instead; a box still shows its contents (local)
    h.cells.get('s0')!.fire('click');
    expect(labels(h)).toEqual([]);
    expect(h.els.get('menu')!.children.map((c) => c.textContent)).toContain('Kicked: reconnecting: actions come back when the bot has spawned');
    h.cells.get('s32')!.fire('click');
    expect(labels(h)).toEqual(['Show contents']);
    // the command bar: the preview says a world command waits (Run now off, Add to queue on); !status goes
    h.els.get('cmd')!.value = '!goto 1 2 3';
    h.els.get('cmdform')!.fireWith('submit', {});
    await flush();
    expect(h.posted).toEqual([]);
    expect(h.els.get('pv-run')!.disabled).toBe(true);
    expect(h.els.get('pv-queue')!.disabled).toBe(false);
    expect(h.els.get('pv-checks')!.children.map((c) => c.textContent)).toContain('Kicked: reconnecting: Run now is off until the bot is back; Add to queue still works.');
    h.tap('pv-cancel');
    h.fetchQueue.push(ok(['status: up 2h']));
    h.els.get('cmd')!.value = '!status';
    h.els.get('cmdform')!.fireWith('submit', {});
    await flush();
    expect(h.posted).toEqual(['!status']);
    // the bot spawns again: the next poll clears the banner and brings the actions back
    h.fetchQueue.push(answer(liteState(fullState())));
    await h.timers.at(-1)!.fn();
    expect(banner.hidden).toBe(true);
    expect(h.doc.body.classList.contains('is-offline')).toBe(false);
    expect(q('!home go').disabled).toBe(false);
    expect(h.els.get('inv-sum')!.textContent).toBe('36/36 slots used, armour 15/20');
    h.cells.get('s0')!.fire('click');
    expect(labels(h)).toEqual(['Select (hold slot 1)', 'Drop', 'Unload now']);
  });

  it('sign-in and dead: the code and link, the respawn countdown (commands still go through while dead)', async () => {
    const now = Date.now();
    const h = runPage(renderPanelPage(fullState({ connState: () => 'connecting', link: () => ({ state: 'connecting', since: now, attempt: 0, signIn: { verification_uri: 'https://microsoft.com/link', user_code: 'ABCD1234', expires_in: 900, at: now } }) })));
    expect(h.els.get('link-title')!.textContent).toBe('Not signed in');
    expect(h.els.get('link-signin')!.hidden).toBe(false);
    expect(h.els.get('link-url')!.getAttribute('href')).toBe('https://microsoft.com/link');
    expect(h.els.get('link-code')!.textContent).toBe('ABCD1234');
    h.fetchQueue.push(answer(liteState(fullState({ link: () => ({ state: 'spawned', dead: { since: now - 500, cause: 'death.attack.mob', respawnAt: now + 1500 } }) }))));
    await h.timers.at(-1)!.fn();
    expect(h.els.get('link-title')!.textContent).toBe('Dead: respawning');
    expect(h.els.get('panel-link')!.className).toBe('link link-dead');
    expect(h.els.get('link-signin')!.hidden).toBe(true);
    expect(h.doc.body.classList.contains('is-offline')).toBe(true);
    expect(h.quick.find((b) => b.dataset.cmd === '!home go')!.disabled).toBe(false);
    h.fetchQueue.push(ok(['ok']));
    h.els.get('cmd')!.value = '!guard on';
    h.els.get('cmdform')!.fireWith('submit', {});
    expect(h.els.get('pv-run')!.disabled).toBe(false);
    h.tap('pv-run');
    await flush();
    expect(h.posted).toEqual(['!guard on']);
  });

  it('the panel does not answer (the bot process restarts): the banner says so, and the first answer clears it', async () => {
    const h = runPage(renderPanelPage(fullState()));
    expect(h.els.get('panel-link')!.hidden).toBe(true);
    h.fetchQueue.push(() => Promise.reject(new Error('Failed to fetch')));
    await h.timers.at(-1)!.fn();
    expect(h.els.get('panel-link')!.hidden).toBe(false);
    expect(h.els.get('panel-link')!.className).toBe('link link-down');
    expect(h.els.get('link-title')!.textContent).toBe('Panel not answering');
    expect(h.doc.body.classList.contains('is-offline')).toBe(true);
    expect(h.els.get('err')!.textContent).toBe('offline: Failed to fetch');
    h.fetchQueue.push(answer(liteState(fullState())));
    await h.timers.at(-1)!.fn();
    expect(h.els.get('panel-link')!.hidden).toBe(true);
    expect(h.doc.body.classList.contains('is-offline')).toBe(false);
  });
});

describe('panel page script: the map screen (decision 0062, fake DOM and canvas)', () => {
  // the fixture's bot stands at 18311.5 -60 17027.5: chunk 1144, 1064; the canvas is 360 x 640 (the
  // fallback size of the fake DOM), 3 px per block, so the screen centre (180, 320) is the bot
  const b64 = (b: Buffer): string => b.toString('base64');
  const tile = (over: Record<string, unknown> = {}) => ({
    cx: 1144, cz: 1064, live: true, rev: 5, updatedAt: 0,
    y: b64(Buffer.from(new Int16Array(256).fill(-61).buffer)), c: b64(Buffer.alloc(64, 0b01010101)), s: b64(Buffer.alloc(256, 0)), p: [0],
    ...over,
  });
  const tilesAnswer = (over: Record<string, unknown> = {}) => ({
    ts: 0, dim: 0, rev: 5, center: { cx: 1144, cz: 1064 }, radius: 4, window: { cx0: 1140, cz0: 1060, cx1: 1148, cz1: 1068 },
    tiles: [tile()], palFrom: 0, palette: [{ name: 'grass_block', rgb: '#5f9f35' }], ...over,
  });
  // read 60 s before the page opens (was before the file's tests ran: under load the tap test read `61 s ago`)
  const marks = () => ({ chests: [{ x: 18313, y: -60, z: 17030, kind: 'chest', label: 'ores', unreachable: false, stacks: 2, size: 27, top: [['coal', 12]], readAt: Date.now() - 60_000 }], herds: [], blocks: { ore: [[18308, -61, 17026, 'iron_ore']] } });
  const actsOf = (h: Harness): FakeEl[] => h.els.get('sheet-acts')!.children.filter((b) => b.dataset.act);
  const act = (h: Harness, id: string): FakeEl => actsOf(h).find((b) => b.dataset.act === id)!;
  const tap = (h: Harness, x: number, y: number): void => {
    const cv = h.els.get('mapcv')!;
    cv.fireWith('pointerdown', { pointerId: 1, clientX: x, clientY: y, button: 0 });
    cv.fireWith('pointerup', { pointerId: 1, clientX: x, clientY: y, button: 0 });
  };
  /** Runs the pending draws (the view draws in a 16 ms timer) and returns the status line. */
  const status = (h: Harness): string => {
    for (const t of h.timers.filter((x) => x.ms === 16)) t.fn();
    return h.els.get('map-status')!.textContent;
  };
  /** A desktop page: the map shows from the start (decision 0156). */
  const open = (opts: { stream?: boolean; storage?: Record<string, string> } = {}): Harness =>
    runPage(renderPanelPage(fullState()), { stream: opts.stream ?? true, desktop: true, storage: { ...opts.storage }, answers: [answer(tilesAnswer()), answer(marks())] });
  const mapFetched = (h: Harness): string[] => h.fetched.filter((u) => u.startsWith('/api/map') || u.startsWith('/api/marks'));

  it('a desktop always shows the map: tiles and marks for the window, the map topics on the stream, the strip; the dock tabs switch beside it', async () => {
    const h = open();
    await flush();
    expect(h.root.dock).toBe('activity');
    expect(mapFetched(h)[0]).toMatch(/^\/api\/map\/tiles\?cid=m[0-9a-z]+&r=\d+&cx=1144&cz=1064&pal=0$/); // streaming: no live=1
    expect(mapFetched(h)[1]).toMatch(/^\/api\/marks\?cx=1144&cz=1064&r=\d+$/);
    expect(h.streams[0]!.url).toBe('/api/stream?topics=state,jobs,chat,owner,map,map-live,positions'); // decision 0161: the positions while the map shows
    expect(status(h)).toBe('1 chunks');
    expect(h.els.get('v-health')!.textContent).toBe('17.5');
    expect(h.els.get('now-what')!.textContent).toBe('get');
    h.tap('dt-items');
    expect(h.root.dock).toBe('items');
    expect(h.storage.get('bbpanel-view')).toBe('items');
    expect(h.els.get('dt-items')!.classList.contains('on')).toBe(true);
    expect(h.els.get('dt-activity')!.classList.contains('on')).toBe(false);
    h.tap('dt-advanced');
    expect(h.root.dock).toBe('advanced');
    expect(h.root.sub).toBe('all');
  });

  it('the bot chat: the embedded lines first; the chat topic\'s snapshot replaces them, its lines add on (once each, the newest 100); the stream\'s state (no chat) leaves them', () => {
    const h = runPage(renderPanelPage(fullState()), { stream: true });
    const chat = (): string[] => h.els.get('chat')!.textContent.split('\n');
    expect(chat()).toHaveLength(30); // the state's 30 lines (the first paint)
    expect(chat()[0]).toMatch(/ waypoint panel set to 18304 -60 17024 \(0\)$/);
    const es = h.streams[0]!;
    const line = (id: number, text: string, sent = true) => ({ id, ts: 1761753600000 + id * 1000, text, sent });
    es.emit('hello', { boot: 'b', resumed: false, topics: ['state', 'jobs', 'chat'], hb: 5000 });
    const { chat: _none, ...shared } = liteState(fullState());
    es.emit('state', { snap: shared }, 'b.1');
    expect(chat()).toHaveLength(30); // the state every stream shares carries no chat: the list stays
    es.emit('chat', { snap: Array.from({ length: 40 }, (_, i) => line(i + 1, `line ${i + 1}`)) }, 'b.2');
    expect(chat()).toHaveLength(40);
    expect(chat()[0]).toMatch(/ line 1$/);
    es.emit('chat', line(41, 'my own reply', false), 'b.3');
    expect(chat().at(-1)).toMatch(/ my own reply {2}\(not sent to the game\)$/);
    es.emit('chat', line(41, 'my own reply', false), 'b.3'); // a line replayed after a resume: once
    expect(chat()).toHaveLength(41);
    for (let i = 42; i <= 150; i++) es.emit('chat', line(i, `line ${i}`), `b.${i}`);
    expect(chat()).toHaveLength(100);
    expect(chat()[0]).toMatch(/ line 51$/);
  });

  it("Track PH1: the script in <head> keeps the role the server wrote (a member's page never starts as the owner's) and sets none itself", () => {
    const headScript = (html: string): string => /<head>[\s\S]*?<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
    const run = (html: string): Record<string, string> => {
      const attrs = /<html ([^>]*)>/.exec(html)![1]!;
      const dataset: Record<string, string> = {};
      for (const m of attrs.matchAll(/data-(\w+)="([^"]*)"/g)) dataset[m[1]!] = m[2]!;
      const document = { documentElement: { dataset } };
      const store = { getItem: () => 'designs' };
      // eslint-disable-next-line @typescript-eslint/no-implied-eval -- the page's own head script, run against a fake root
      const boot = new Function('document', 'localStorage', 'window', 'matchMedia', headScript(html)) as (...a: unknown[]) => void;
      boot(document, store, {}, undefined);
      return dataset;
    };
    expect(run(renderPanelPage(fullState(), undefined, 'member'))).toMatchObject({ role: 'member', dock: 'designs', tab: 'now', sub: 'all' });
    expect(run(renderPanelPage(fullState(), undefined, 'guest')).role).toBe('guest');
    expect(run(renderPanelPage(fullState(), undefined, 'owner')).role).toBe('owner');
    expect(run(renderPanelPage(fullState())).role).toBeUndefined(); // no sign-in on this bot: nothing written, the shell's default
  });

  it('a phone opens on Now: no map topic, no tile until the Map tab; Command opens the bar as a sheet; More is Settings', async () => {
    const h = runPage(renderPanelPage(fullState()), { stream: true, storage: { 'bbpanel-view': 'items' } });
    expect(h.root.tab).toBe('now');
    expect(h.root.dock).toBe('activity'); // a phone always opens on Now (the stored tab is the desktop's)
    expect(h.streams[0]!.url).toBe('/api/stream?topics=state,jobs,chat,owner');
    expect(mapFetched(h)).toEqual([]);
    h.tap('tb-now');
    expect(h.root.dock).toBe('activity');
    h.fetchQueue.push(answer(tilesAnswer()), answer(marks()));
    h.tap('tb-map');
    await flush();
    expect(h.root.tab).toBe('map');
    expect(mapFetched(h)[0]).toMatch(/^\/api\/map\/tiles\?/);
    expect(h.els.get('tb-map')!.classList.contains('on')).toBe(true);
    // Track PH1: the tap bubbles to the root, whose own data-tab (VIEW_BOOT's) is no tab button: the sheet stays open
    h.tap('tb-cmd');
    expect(h.root.cmd).toBe('open');
    expect(h.root.tab).toBe('map');
    h.tap('tb-cmd');
    expect(h.root.cmd).toBeUndefined();
    h.tap('tb-more');
    expect([h.root.tab, h.root.dock]).toEqual(['more', 'settings']);
    expect(h.doc.documentElement.classList.contains('on')).toBe(false); // the root is marked as no tab
    // Track PH1: Designs is one tap from any tab; More from there is Settings again
    h.tap('tb-designs');
    expect([h.root.tab, h.root.dock]).toEqual(['designs', 'designs']);
    expect(h.els.get('tb-designs')!.classList.contains('on')).toBe(true);
    h.tap('tb-more');
    expect([h.root.tab, h.root.dock]).toEqual(['more', 'settings']);
    h.tap('dt-designs'); // the dock's own Designs tab under More shows the Designs tab
    expect([h.root.tab, h.root.dock]).toEqual(['designs', 'designs']);
  });

  it('tiles over the stream: a message adds its tiles, a gap (from newer than our rev) fetches what changed since our rev, a dimension change starts over', async () => {
    const h = open();
    await flush();
    const es = h.streams[0]!;
    es.emit('map', { from: 5, rev: 7, dim: 0, tiles: [tile({ cx: 1145, rev: 7 })] }, 'b.1');
    expect(status(h)).toBe('2 chunks');
    h.fetchQueue.push(answer(tilesAnswer({ rev: 9, tiles: [] })));
    es.emit('map', { from: 8, rev: 9, dim: 0, tiles: [] }, 'b.2'); // we have 7: one was missed
    expect(h.fetched.at(-1)).toMatch(/&since=7&win=1140%2C1060%2C1148%2C1068$/);
    await flush();
    h.fetchQueue.push(answer(tilesAnswer({ dim: 1, rev: 10 })));
    es.emit('map', { from: 9, rev: 10, dim: 1, reset: true }, 'b.3');
    expect(h.fetched.at(-1)).not.toContain('since=');
  });

  it('tap a block: the sheet names it and what is there; Go here shows the exact command and sends it only on Send', async () => {
    // the clock held still from the page's open to the sheet, so "read 60 s ago" is exact whatever the load
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    let body: string[];
    let h: Harness;
    try {
      h = open();
      await flush();
      tap(h, 186, 329); // 2 blocks east, 3 south of the bot: 18313 17030 (the chest)
      expect(h.els.get('map-sheet')!.hidden).toBe(false);
      expect(h.els.get('sheet-title')!.textContent).toBe('18313 17030: grass_block, y -61');
      body = h.els.get('sheet-body')!.children.map((c) => c.textContent);
    } finally {
      vi.useRealTimers();
    }
    expect(body).toEqual(['loaded now', 'chest "ores" (y -60)', '  holds 12 coal (2/27 slots)', '  read 60 s ago']);
    expect(actsOf(h).map((b) => b.dataset.act)).toEqual(['walk', 'wp', 'home', 'shelter', 'dig', 'bring']); // decision 0065: a remembered chest offers Bring...
    act(h, 'walk').fire('click');
    expect(h.els.get('pv')!.hidden).toBe(false);
    expect(h.els.get('pv-cmd')!.textContent).toBe('!goto 18313 -60 17030');
    expect(h.posted).toEqual([]);
    h.fetchQueue.push(ok(['walking to 18313 -60 17030']));
    h.tap('pv-run');
    await flush();
    expect(h.posted).toEqual(['!goto 18313 -60 17030']);
    expect(h.els.get('replies')!.textContent).toBe('> !goto 18313 -60 17030\nwalking to 18313 -60 17030');
    // a waypoint asks its name; Run now stays off until it is a valid one
    act(h, 'wp').fire('click');
    expect(h.els.get('pv-name')!.hidden).toBe(false);
    expect(h.els.get('pv-run')!.disabled).toBe(true);
    expect(h.els.get('pv-cmd')!.textContent).toBe('!wp set <name> 18313 -60 17030');
    h.els.get('pv-name')!.value = 'Panel_Map';
    h.els.get('pv-name')!.fire('input');
    expect(h.els.get('pv-run')!.disabled).toBe(false);
    expect(h.els.get('pv-cmd')!.textContent).toBe('!wp set panel_map 18313 -60 17030');
    // dig: one block, through !build clear
    act(h, 'dig').fire('click');
    expect(h.els.get('pv-cmd')!.textContent).toBe('!build clear 18313 -61 17030 18313 -61 17030');
    h.tap('pv-cancel');
    expect(h.els.get('pv')!.hidden).toBe(true);
    h.els.get('sheet-close')!.fire('click');
    expect(h.els.get('map-sheet')!.hidden).toBe(true);
  });

  it('box mode: drag a box; the sheet shows the size and the y range from the surface; Clear shows its command, then sends', async () => {
    const h = open();
    await flush();
    h.els.get('map-box')!.fire('click');
    const cv = h.els.get('mapcv')!;
    cv.fireWith('pointerdown', { pointerId: 1, clientX: 180, clientY: 320, button: 0 }); // 18311 17027
    cv.fireWith('pointermove', { pointerId: 1, clientX: 192, clientY: 326, button: 0 }); // 18315 17029
    cv.fireWith('pointerup', { pointerId: 1, clientX: 192, clientY: 326, button: 0 });
    expect(h.els.get('map-sheet')!.hidden).toBe(false);
    expect(h.els.get('sheet-box')!.hidden).toBe(false);
    expect(h.els.get('sheet-title')!.textContent).toBe('box 18311 17027 to 18315 17029');
    expect([h.els.get('box-y1')!.value, h.els.get('box-y2')!.value]).toEqual(['-61', '-61']);
    expect(h.els.get('box-size')!.textContent).toBe('5 x 1 x 3 = 15 blocks');
    expect(actsOf(h).map((b) => b.dataset.act)).toEqual(['clear', 'quarry', 'scan', 'scan-fresh']); // fill / floor / wall need a picked block
    act(h, 'clear').fire('click');
    expect(h.els.get('pv-cmd')!.textContent).toBe('!build clear 18311 -61 17027 18315 -61 17029');
    expect(h.els.get('pv-checks')!.children[0]!.textContent).toBe('5 x 1 x 3 = 15 blocks');
    expect(h.els.get('pv-run')!.className).toBe('btn danger');
    h.fetchQueue.push(ok(['clearing 15 blocks']));
    h.tap('pv-run');
    await flush();
    expect(h.posted).toEqual(['!build clear 18311 -61 17027 18315 -61 17029']);
    // a picked block offers fill / floor / wall
    h.els.get('box-block')!.value = 'cobblestone';
    h.els.get('box-block')!.fire('change');
    expect(actsOf(h).map((b) => b.dataset.act)).toEqual(['clear', 'fill', 'floor', 'wall', 'quarry', 'scan', 'scan-fresh']);
    act(h, 'floor').fire('click');
    expect(h.els.get('pv-cmd')!.textContent).toBe('!build floor 18311 -61 17027 18315 17029 cobblestone');
  });

  it('layers: the Y-slice fetches its height and the switches are kept in this browser; overlays from the map-live topic', async () => {
    const h = open();
    await flush();
    const slice = h.layers.find((l) => l.dataset.layer === 'slice')!;
    slice.checked = true;
    slice.fire('change');
    expect(h.els.get('map-slice')!.hidden).toBe(false);
    expect(h.els.get('map-yv')!.textContent).toBe('y -60');
    h.fetchQueue.push(answer({ ts: 0, y: -60, tiles: [{ cx: 1144, cz: 1064, live: true, updatedAt: 0, y: -60, c: b64(Buffer.alloc(64, 0)) }], palFrom: 1, palette: [] }));
    await h.timers.find((t) => t.ms === 250)!.fn();
    await flush();
    expect(h.fetched.at(-1)).toMatch(/^\/api\/map\/slice\?y=-60&cx=1144&cz=1064&r=\d+&pal=1$/);
    expect(status(h)).toBe('1 chunks, slice y -60 (1)');
    h.els.get('map-yup')!.fire('click');
    expect(h.els.get('map-yv')!.textContent).toBe('y -59');
    expect(JSON.parse(h.storage.get(MAP_PREFS_KEY)!)).toMatchObject({ layer: 'slice' });
    const items = h.overlays.find((o) => o.dataset.ov === 'items')!;
    items.checked = true;
    items.fire('change');
    expect((JSON.parse(h.storage.get(MAP_PREFS_KEY)!) as { ov: Record<string, boolean> }).ov.items).toBe(true);
    // follow mode moves with the bot; a pan turns it off, the target button turns it on again
    h.streams[0]!.emit('map-live', { snap: { dim: 0, bot: [18400.5, -60, 17100.5, 90], trail: [], path: null, goal: null, busy: false, result: null, ents: {}, home: null, shelter: null, wps: [] } }, 'b.1');
    tap(h, 180, 320);
    expect(h.els.get('sheet-title')!.textContent).toMatch(/^18400 17100: /);
    const cv = h.els.get('mapcv')!;
    cv.fireWith('pointerdown', { pointerId: 1, clientX: 100, clientY: 100, button: 0 });
    cv.fireWith('pointermove', { pointerId: 1, clientX: 160, clientY: 100, button: 0 });
    cv.fireWith('pointerup', { pointerId: 1, clientX: 160, clientY: 100, button: 0 });
    expect(h.els.get('map-follow')!.classList.contains('on')).toBe(false);
    h.els.get('map-follow')!.fire('click');
    expect(h.els.get('map-follow')!.classList.contains('on')).toBe(true);
  });

  it('without the stream the tiles are polled with the overlays (live=1); a storage that throws still shows the map', async () => {
    const h = open({ stream: false });
    await flush();
    expect(mapFetched(h)[0]).toMatch(/&live=1$/);
    const blocked = runPage(renderPanelPage(fullState()), { storageThrows: true, desktop: true });
    expect(mapFetched(blocked)[0]).toMatch(/^\/api\/map\/tiles\?/);
  });

  // ---- decision 0141: the overview past the tiles' window, and the kept tiles ----------------
  // the bot's square (region) is 35 33: blocks 17920..18431 x 16896..17407; in it every chunk but the
  // first was seen an hour ago, all grass at y -61
  const square = (lvl: 4 | 16) => {
    const w = 512 / lvl;
    const t = Buffer.alloc(2048);
    for (let k = 0; k < 1024; k++) t.writeUInt16LE(k === 0 ? 65535 : 60, 2 * k);
    return { rx: 35, rz: 33, lvl, ver: 7, w, p: [0], n: b64(Buffer.alloc(w * w, 0)), yb: -61, y8: b64(Buffer.alloc(w * w, 0)), c: b64(Buffer.alloc((w * w) / 4, 0b01010101)), t: b64(t) };
  };
  /** Answers by URL: the tiles of any window (none new), the marks, the overview's index and squares. */
  const routed = (h: Harness): string[] => {
    const asked: string[] = [];
    h.route = (url) => {
      const p = new URL(url, 'http://x').searchParams;
      if (url.startsWith('/api/map/tiles')) {
        const [cx, cz, r] = ['cx', 'cz', 'r'].map((k) => Number(p.get(k)));
        return answer(tilesAnswer({ rev: 6, window: { cx0: cx! - r!, cz0: cz! - r!, cx1: cx! + r!, cz1: cz! + r! }, tiles: [] }));
      }
      if (url.startsWith('/api/marks')) return answer(marks());
      if (!url.startsWith('/api/map/overview')) return undefined;
      asked.push(url);
      const lvl = Number(p.get('lvl')) as 4 | 16;
      const base = { ts: Date.now(), dim: 0, lvl, squares: [], pending: [], palFrom: Number(p.get('pal')), palette: [] };
      if (p.get('rect')) return answer({ ...base, index: [[35, 33, -1]] });
      return answer({ ...base, squares: [square(lvl)] });
    };
    return asked;
  };
  const zoomOut = async (h: Harness, n: number): Promise<void> => {
    for (let i = 0; i < n; i++) h.els.get('map-zout')!.fire('click');
    await flush();
    await h.timers.filter((t) => t.ms === 150).at(-1)!.fn();
    for (let i = 0; i < 4; i++) await flush();
  };

  it('zoomed out past the tiles window: the overview index of the view, then its squares; drawn under the tiles; a tap there reads the overview', async () => {
    const h = open();
    await flush();
    const asked = routed(h);
    await zoomOut(h, 3); // 3 -> 0.89 px a block: the view is 405 x 720 blocks, more than 33 chunks: the fine level
    expect(asked[0]).toMatch(/^\/api\/map\/overview\?lvl=4&rect=35%2C32%2C36%2C33&pal=1$/);
    expect(asked[1]).toMatch(/^\/api\/map\/overview\?lvl=4&sq=35%2C33%2C-1&pal=1$/);
    expect(status(h)).toBe('1 chunks, overview 1:4 (1)');
    const draws = h.els.get('mapcv')!.draws;
    expect(draws.some((d) => (d[0] as { width?: number }).width === 128)).toBe(true);
    tap(h, 20, 400); // 18131 17117: no tile there, the overview's pixel
    expect(h.els.get('sheet-title')!.textContent).toBe('18131 17117: grass_block, y -61 (overview)');
    expect(h.els.get('sheet-body')!.children[0]!.textContent).toBe('remembered, seen 1 h 0 min ago');
    expect(actsOf(h).map((b) => b.dataset.act)).not.toContain('dig'); // a pixel is a mean: no single block to dig
    // further out the coarse level: a pixel a chunk, and no tiles fetched for it
    const tilesBefore = h.fetched.filter((u) => u.startsWith('/api/map/tiles')).length;
    await zoomOut(h, 2); // 0.40 px a block
    expect(asked.at(-2)).toMatch(/lvl=16&rect=/);
    expect(asked.at(-1)).toMatch(/lvl=16&sq=35%2C33%2C-1/);
    expect(h.fetched.filter((u) => u.startsWith('/api/map/tiles')).length).toBe(tilesBefore);
    expect(status(h)).toBe('1 chunks, overview 1:16 (2)');
    // a phone on its Now tab: nothing more is asked
    const n = asked.length;
    h.resize(390);
    for (const t of h.timers.filter((x) => x.ms === 150 || x.ms === 30_000)) await t.fn();
    await flush();
    expect(asked.length).toBe(n);
  });

  it('without the stream the overview works the same (it never uses a topic)', async () => {
    const h = open({ stream: false });
    await flush();
    const asked = routed(h);
    await zoomOut(h, 3);
    expect(asked).toHaveLength(2);
    expect(status(h)).toBe('1 chunks, overview 1:4 (1), polling');
  });

  it('tiles are kept outside the window (an LRU): after a pan away and back the old tile is still drawn, shown as remembered from when it left', async () => {
    const h = open();
    await flush();
    routed(h);
    const cv = h.els.get('mapcv')!;
    const drag = async (dx: number): Promise<void> => {
      cv.fireWith('pointerdown', { pointerId: 1, clientX: 180, clientY: 320, button: 0 });
      cv.fireWith('pointermove', { pointerId: 1, clientX: 180 + dx, clientY: 320, button: 0 });
      cv.fireWith('pointerup', { pointerId: 1, clientX: 180 + dx, clientY: 320, button: 0 });
      for (let i = 0; i < 3; i++) await flush();
    };
    for (let i = 0; i < 3; i++) await drag(-300); // 300 blocks east: the bot's chunk is out of the window
    expect(status(h)).toBe('1 chunks');
    // a change of a tile we never had, outside the window, is ignored; one of the kept tile is taken
    const es = h.streams[0]!;
    es.emit('map', { from: 6, rev: 7, dim: 0, tiles: [tile({ cx: 1300, rev: 7 })] }, 'b.1');
    expect(status(h)).toBe('1 chunks');
    for (let i = 0; i < 3; i++) await drag(300);
    tap(h, 186, 329);
    expect(h.els.get('sheet-title')!.textContent).toBe('18313 17030: grass_block, y -61');
    expect(h.els.get('sheet-body')!.children[0]!.textContent).toMatch(/^remembered, seen \d+ s ago$/);
    es.emit('map', { from: 7, rev: 8, dim: 0, tiles: [tile({ rev: 8 })] }, 'b.2');
    tap(h, 186, 329);
    expect(h.els.get('sheet-body')!.children[0]!.textContent).toBe('loaded now');
  });

  it(`the kept tiles stop at MAP_TILES_KEEP (${MAP_TILES_KEEP}): the oldest outside the window go first, the window's stay`, async () => {
    const many = Array.from({ length: MAP_TILES_KEEP + 300 }, (_, i) => tile({ cx: 2000 + (i % 60), cz: 2000 + Math.floor(i / 60) }));
    const h = runPage(renderPanelPage(fullState()), { stream: true, desktop: true, answers: [answer(tilesAnswer({ tiles: [tile(), ...many] })), answer(marks())] });
    await flush();
    expect(status(h)).toBe(`${MAP_TILES_KEEP} chunks`);
    tap(h, 186, 329);
    expect(h.els.get('sheet-body')!.children[0]!.textContent).toBe('loaded now'); // the window's tile was kept, and is current
  });
});
