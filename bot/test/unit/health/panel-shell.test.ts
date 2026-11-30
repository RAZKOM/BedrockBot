// Decision 0156 (docs/panel.md "Layout"): every feature of the old views is reachable from the new page (a guard:
// the feature list below names where each one went, and each place has a way to it); the preview's rules (what
// runs without one, what a role may send, the line about the running job, the queue's refusals kept in step with
// tasks/queue.ts); the map's limits as data; the Now strip and the alert slot (the brake, a question, a stalled
// job); who is signed in (GET /api/me) and the devices (Advanced, Access); the phone layout's CSS.
import { describe, expect, it } from 'vitest';
import { boxLimit, BUILD_MAX_BLOCKS, QUARRY_MAX_ACROSS } from '../../../src/health/panel/client/mapdefs.ts';
import { allowed, NOT_QUEUED, readOnly, roleOf, runningLine } from '../../../src/health/panel/client/preview.ts';
import { clockOf, countOf } from '../../../src/health/panel/client/shell.ts';
import { argSuggestions, barCommand } from '../../../src/health/panel/client/commands.ts';
import { devicesOf } from '../../../src/health/panel/client/access.ts';
import { renderPanelPage } from '../../../src/health/panel/page.ts';
import { DEVICES_PATH, ME_PATH, PHONE_MAX_PX, type QueueView } from '../../../src/health/panel/shared.ts';
import { liteState } from '../../../src/health/panel/state.ts';
import { brakeOf } from '../../../src/tasks/brake.ts';
import { QUEUE_REFUSE } from '../../../src/tasks/queue.ts';
import { answer, flush, runPage } from './panel-dom.ts';
import { fullState } from './panel-fixtures.ts';

/**
 * Every feature of the five old views and where it is now: [feature, region, ids]. A region is a part of the page
 * with a way to it: the strip and the alert slot always show; the map and the command bar on a desktop always, on a
 * phone through its tab; a dock tab through its tab button; an Advanced section through its chip; the preview and
 * the Bring picker open from an action.
 */
const FEATURES: [string, string, string[]][] = [
  ['map canvas, layers, Y-slice, overlays, overview', 'stage', ['mapcv', 'map-layers', 'map-slice', 'map-status']],
  ['map follow and zoom', 'stage', ['map-follow', 'map-zin', 'map-zout']],
  ['map tap sheet and its actions (go, fly, waypoint, home, shelter, dig, tunnel, bring)', 'stage', ['map-point', 'map-sheet', 'sheet-acts']],
  ['map box sheet (y range, block, size; clear, fill, floor, wall, quarry)', 'stage', ['map-box', 'sheet-box', 'box-y1', 'box-y2', 'box-block', 'box-size']],
  ['map HUD: health, food, the job, Stop', 'now', ['v-health', 'v-food', 'now-what', 'btn-stop']],
  ['header: name, link dot, stale badge', 'now', ['botname', 'dot', 'stale']],
  ['header: connection, server, task, version', 'a-diag', ['conn', 'server', 'task', 'ver']],
  ['light / dark', 'a-diag', ['theme']],
  ['offline banner (reconnecting, sign-in code, dead, panel not answering)', 'alerts', ['panel-link', 'link-title', 'link-detail', 'link-signin', 'link-code']],
  ['away banner (now the alert slot: brake, question, stalled)', 'alerts', ['alert', 'al-text', 'al-acts']],
  ['inventory grid, slot details, cell menu', 'p-items', ['inventory', 'iteminfo', 'inv-sum']],
  ['Bot block: armour, slots', 'now', ['v-armour', 'v-slots']],
  ['Bot block: saturation, clock, position, dimension, weather, flight, milk, rockets, elytra, deaths', 'a-diag', ['v-sat', 'v-time', 'v-pos', 'v-dimension', 'v-weather', 'v-flight', 'v-milk', 'v-rockets', 'v-elytra', 'v-deaths', 'v-lastdeath']],
  ['Status: the job with its count, time left and why; Pause, Resume', 'now', ['now-pill', 'now-count', 'now-eta', 'now-why', 'btn-pause', 'btn-resume']],
  ['Status: the process stack with Stop, the raw !status text', 'a-proc', ['stack', 'status', 'paused']],
  ['Commands: chips, command box, suggestions, replies', 'cmdbar', ['quick', 'cmd', 'cmdform', 'palette', 'replies']],
  ['Commands: the bot chat', 'p-activity', ['chat']],
  ['Combat, Memory, Planner, Connection counters and the chest list', 'a-diag', ['c-damage', 'm-chests', 'p-plans', 'k-reconnects', 'chestbox']],
  ['Log with level, module and text filters', 'a-log', ['logs', 'log-level', 'log-mod', 'log-q']],
  ['Settings: the first ones and the modes', 'p-settings', ['settings-front', 'mode-now']],
  ['Settings: every other, search, changed only', 'a-all', ['settings', 'set-q', 'set-changed']],
  ['Help: commands, modes, settings', 'a-ref', ['helpbox']],
  ['Storage: search and results', 'p-items', ['st-q', 'st-results']],
  ['Storage: containers, freshness, Read them now', 'p-items', ['st-fresh', 'st-scan']],
  ['Storage: categories, recent changes', 'p-items', ['st-cats', 'st-recent']],
  ['Bring picker', 'bring', ['bring-item', 'bring-picks', 'bring-n', 'bring-me', 'bring-home', 'bring-cmd', 'bring-go']],
  ['Jobs: running, waiting with up / down / remove, pause, resume, clear, the failure rule', 'p-activity', ['jb-run', 'jb-wait', 'jb-pause', 'jb-resume', 'jb-clear', 'jb-onfail']],
  ['Jobs: ended jobs with Retry (now results in Earlier)', 'p-activity', ['aw-tl']],
  ['Jobs: standing goals with their switches', 'p-settings', ['jb-goals']],
  ['Jobs: the add box (now Add to queue in the preview)', 'pv', ['pv-queue']],
  ['Away: summary, window, mark seen, questions, notes, timeline', 'p-activity', ['aw-sum', 'aw-since', 'aw-seen', 'aw-asks', 'aw-notes', 'aw-tl']],
  ['Away: notification switches', 'a-diag', ['aw-bot', 'aw-dev', 'aw-note']],
  ['Away: Discord lines', 'a-diag', ['aw-discord']],
  ['the confirm of every action (now the preview)', 'pv', ['pv', 'pv-title', 'pv-cmd', 'pv-checks', 'pv-name', 'pv-run', 'pv-cancel']],
  ['new: the detail level and the filters of Earlier', 'p-activity', ['lvl-0', 'lvl-1', 'lvl-2', 'lvl-3', 'af-all', 'af-bad', 'af-job', 'af-auto']],
  ['new: devices and approve', 'a-access', ['ac-me', 'ac-devs', 'ac-code', 'ac-approve']],
];

/** The regions in page order, and the way to each. */
const WAYS: Record<string, string[]> = {
  now: ['always'],
  alerts: ['always'],
  stage: ['desktop', 'id="tb-map"'],
  pv: ['an action'],
  bring: ['Bring...'],
  cmdbar: ['desktop', 'id="tb-cmd"'],
  'p-activity': ['data-go="activity"', 'data-tab="now"'],
  'p-items': ['data-go="items"', 'data-tab="items"'],
  'p-settings': ['data-go="settings"', 'data-tab="more"'],
  'p-advanced': ['data-go="advanced"'],
  'a-all': ['data-sub="all"'],
  'a-log': ['data-sub="log"'],
  'a-proc': ['data-sub="proc"'],
  'a-diag': ['data-sub="diag"'],
  'a-access': ['data-sub="access"'],
  'a-ref': ['data-sub="ref"'],
  tabbar: ['always'],
};

describe('every feature is reachable from the page (decision 0156)', () => {
  const html = renderPanelPage(fullState());
  const at = (id: string): number => html.indexOf(` id="${id}"`);
  const starts = Object.keys(WAYS)
    .map((r) => [r, at(r)] as const)
    .sort((a, b) => a[1] - b[1]);
  const regionOf = (pos: number): string => [...starts].reverse().find(([, p]) => p <= pos)?.[0] ?? '(before the page)';

  it('each region exists, and each has a way to it in the page', () => {
    for (const [r, p] of starts) expect([r, p > 0]).toEqual([r, true]);
    for (const [r, ways] of Object.entries(WAYS)) for (const w of ways) if (w.includes('=')) expect([r, html.includes(w)]).toEqual([r, true]);
    // the Advanced sections are inside Advanced, the Advanced chips too
    for (const s of ['a-all', 'a-log', 'a-proc', 'a-diag', 'a-access', 'a-ref', 'subtabs']) expect(at(s)).toBeGreaterThan(at('p-advanced'));
  });

  it.each(FEATURES)('%s: in %s', (_f, region, list) => {
    for (const id of list) {
      expect([id, at(id) > 0]).toEqual([id, true]);
      expect([id, regionOf(at(id))]).toEqual([id, region]);
    }
  });

  it('the links: the debug map and the chest list in Diagnostics', () => {
    expect(regionOf(html.indexOf('href="/map"'))).toBe('a-diag');
    expect(regionOf(html.indexOf('href="/api/chests"'))).toBe('a-diag');
  });
});

describe('the preview rules', () => {
  it('the queue refuses the same commands in both places', () => {
    expect([...NOT_QUEUED].sort()).toEqual(Object.keys(QUEUE_REFUSE).sort());
  });

  it('a command that only answers runs without a preview', () => {
    for (const c of ['!status', '!pos', 'inv', '!queue', '!queue status', '!brake', '!wp', '!wp list', '!help goto']) expect([c, readOnly(c)]).toEqual([c, true]);
    for (const c of ['!stop', '!queue clear', '!brake release', '!wp set a 1 2 3', '!goto 1 2 3', '!notify on']) expect([c, readOnly(c)]).toEqual([c, false]);
  });

  it("roles: the owner sends everything; a member all but the settings, the roles, the brake, !run and !test; a viewer only what answers", () => {
    expect(roleOf('Admin')).toBe('owner');
    expect(roleOf('owner')).toBe('owner');
    expect(roleOf('member')).toBe('member');
    expect(roleOf('guest')).toBe('viewer');
    expect(roleOf(undefined)).toBe('viewer');
    for (const c of ['!set fleeHealth 8', '!mode careful', '!brake release', '!run x', '!test cmd x']) expect([c, allowed('owner', c)]).toEqual([c, true]);
    for (const c of ['!goto 1 2 3', '!bring diamond 4', '!queue add !get bed', '!brake', '!panel login ABC', '!stop']) expect([c, allowed('member', c)]).toEqual([c, true]);
    for (const c of ['!set fleeHealth 8', '!mode careful', '!brake release', '!queue add !set x 1', '!panel revoke x', '!run x', '!test cmd x']) expect([c, allowed('member', c)]).toEqual([c, false]);
    expect(allowed('viewer', '!status')).toBe(true);
    expect(allowed('viewer', '!goto 1 2 3')).toBe(false);
  });

  it('the line about the running work: Run now goes first and the queue goes on after it', () => {
    const job = (id: number, command: string) => ({ id, command, by: 'Owner', via: 'panel', state: 'waiting', addedAt: 0, startedAt: null, endedAt: null, end: null }) as never;
    const q = { paused: false, why: null, onFail: 'next', running: job(3, '!mine 64 iron_ore'), waiting: [job(4, '!get bed')], ended: [], hold: null } as unknown as QueueView;
    expect(runningLine(q, null, '!goto 1 2 3')).toBe('Run now goes first: #3 !mine 64 iron_ore waits and goes on after it. Add to queue puts it behind #4.');
    expect(runningLine(null, { name: 'get', line: 'getting 32 oak_log' }, '!goto 1 2 3')).toBe('Run now replaces get (getting 32 oak_log).');
    expect(runningLine(null, null, '!goto 1 2 3')).toBeNull();
    expect(runningLine(q, null, '!status')).toBeNull();
  });

  it('the bar: a command as typed, plain words to the planner; the suggestions after goto and get', () => {
    expect(barCommand('goto 1 2 3', ['goto'])).toEqual({ cmd: '!goto 1 2 3', plain: false });
    expect(barCommand('!anything', ['goto'])).toEqual({ cmd: '!anything', plain: false });
    expect(barCommand('build me a house', ['goto'])).toEqual({ cmd: '!do build me a house', plain: true });
    expect(barCommand('   ', null)).toBeNull();
    expect(argSuggestions('!goto ho', ['home', 'hill', 'Hollow'], [])).toEqual([['!goto home', 'waypoint'], ['!goto Hollow', 'waypoint']]);
    expect(argSuggestions('!bring dia', [], [['diamond', '69 stored'], ['dirt', '3 carried']])).toEqual([['!bring diamond ', '69 stored']]);
    expect(argSuggestions('!get iron_ingot 4', [], [['iron_ingot', '1']])).toEqual([]);
  });

  it(`the map's limits as data: a quarry at most ${QUARRY_MAX_ACROSS} across, a build at most ${BUILD_MAX_BLOCKS} blocks (no more 64 a side)`, () => {
    const box = (w: number, h: number, d: number) => ({ x1: 0, y1: 0, z1: 0, x2: w - 1, y2: h - 1, z2: d - 1 });
    expect(boxLimit('quarry', box(80, 10, 80))).toBeNull(); // over the old 64
    expect(boxLimit('quarry', box(QUARRY_MAX_ACROSS, 10, 2))).toBeNull();
    expect(boxLimit('quarry', box(QUARRY_MAX_ACROSS + 1, 10, 2))).toBe('513 across: a quarry is at most 512. Split it in 2.');
    expect(boxLimit('quarry', box(8, 4, 8), { x: 100, y: 0, z: 0 })).toBe('93 blocks from the bot: a quarry starts within 64. Send it near first (Go here), then quarry.');
    expect(boxLimit('quarry', box(8, 4, 8), { x: 60, y: 2, z: 3 })).toBeNull();
    expect(boxLimit('clear', box(64, 64, 64))).toBeNull(); // 262 144
    expect(boxLimit('clear', box(65, 64, 64))).toBe('266 240 blocks: a build is at most 262 144. Split it in 2.');
    expect(boxLimit('floor', box(512, 300, 512))).toBeNull(); // a floor counts its area
    expect(boxLimit('wall', box(600, 500, 3))).toBe('300 000 blocks: a build is at most 262 144. Split it in 2.');
  });
});

describe('the strip and the alert slot', () => {
  it('words: the count of a line, the clock', () => {
    expect(countOf('getting 32 oak_log: 12/32 (fell 3 trees)')).toEqual([12, 32]);
    expect(countOf('quarry: 1 200 / 4 096 dug')).toEqual([1200, 4096]);
    expect(countOf('walking')).toBeNull();
    expect(clockOf(0)).toBe('06:00');
    expect(clockOf(18000)).toBe('00:00');
    expect(clockOf(null)).toBeNull();
  });

  it('the brake: the state carries it, the slot says why with See what happened and Release, Run now is off in the preview', async () => {
    expect(brakeOf({})).toBeUndefined();
    const s = fullState({ brake: () => ({ trigger: 'deaths', why: '3 deaths in 12 min', since: Date.now() - 60_000 }) });
    expect(s.brake).toMatchObject({ trigger: 'deaths', why: '3 deaths in 12 min' });
    expect(liteState(fullState()).brake).toBeNull();
    const h = runPage(renderPanelPage(s), { stream: true });
    expect(h.els.get('alert')!.hidden).toBe(false);
    expect(h.els.get('alert')!.className).toBe('alert crit');
    expect(h.els.get('al-lab')!.textContent).toBe('Brake on');
    expect(h.els.get('al-text')!.textContent).toBe('The bot stopped working: 3 deaths in 12 min.');
    expect(h.els.get('now-pill')!.textContent).toBe('brake on');
    const acts = h.els.get('al-acts')!.children;
    expect(acts.map((b) => b.textContent)).toEqual(['See what happened', 'Release the brake']);
    expect(acts[1]!.dataset.need).toBe('owner');
    h.tap('tb-items');
    acts[0]!.fire('click');
    expect(h.root.dock).toBe('activity');
    h.els.get('cmd')!.value = '!goto 1 2 3';
    h.els.get('cmdform')!.fireWith('submit', {});
    expect(h.els.get('pv-run')!.disabled).toBe(true);
    expect(h.els.get('pv-queue')!.disabled).toBe(false);
    expect(h.els.get('pv-checks')!.children.map((c) => c.className)).toContain('warn');
    h.tap('pv-cancel');
    h.fetchQueue.push(answer({ ok: true, command: '', replies: ['brake: released'] }));
    acts[1]!.fire('click');
    await flush();
    expect(h.posted).toEqual(['!brake release']);
  });

  it('a job the watchdog stopped: the slot says stalled with Retry (through the preview) and Leave it', () => {
    const h = runPage(renderPanelPage(fullState()), { stream: true });
    expect(h.els.get('alert')!.hidden).toBe(true);
    const ended = [{ id: 7, command: '!goto 1 2 3', by: 'Owner', via: 'panel', state: 'failed', addedAt: Date.now() - 900_000, startedAt: Date.now() - 800_000, endedAt: Date.now() - 1000, end: 'goto: stalled', why: 'nothing changed for 10 min', endedBy: 'watchdog' }];
    h.streams[0]!.emit('jobs', { snap: { on: true, me: 'Owner', goals: [], queue: { paused: false, why: null, onFail: 'next', running: null, waiting: [], ended, hold: null } } }, 'b.1');
    expect(h.els.get('alert')!.hidden).toBe(false);
    expect(h.els.get('al-lab')!.textContent).toBe('Stalled');
    expect(h.els.get('al-text')!.textContent).toBe('#7 !goto 1 2 3 made no progress, so the watchdog stopped it.');
    expect(h.els.get('al-sub')!.textContent).toBe('nothing changed for 10 min');
    const acts = h.els.get('al-acts')!.children;
    expect(acts.map((b) => b.textContent)).toEqual(['Retry', 'See what happened', 'Leave it']);
    acts[0]!.fire('click');
    expect(h.els.get('pv-cmd')!.textContent).toBe('!queue retry 7');
    h.tap('pv-cancel');
    acts[2]!.fire('click');
    expect(h.els.get('alert')!.hidden).toBe(true);
  });
});

describe('who is signed in, and the devices', () => {
  const me = (body: unknown, status = 200) => () => Promise.resolve({ status, ok: status < 300, text: () => Promise.resolve(JSON.stringify(body)), json: () => Promise.resolve(body) });

  it('no roles yet (a 404): the owner, no chip; a member: the chip, owner-only controls hidden, the preview refuses a setting', async () => {
    const h = runPage(renderPanelPage(fullState()), { stream: true });
    await flush();
    expect(h.fetched).toContain(ME_PATH);
    expect(h.root.role).toBe('owner');
    expect(h.els.get('rolechip')!.hidden).toBe(true);
    const m = runPage(renderPanelPage(fullState()), { stream: true, route: (u) => (u === ME_PATH ? me({ role: 'member', name: 'Alex', device: 'd1' }) : undefined) });
    await flush();
    expect(m.root.role).toBe('member');
    expect(m.els.get('rolechip')!.hidden).toBe(false);
    expect(m.els.get('rolechip')!.textContent).toBe('Alex · member');
    m.els.get('cmd')!.value = '!set fleeHealth 8';
    m.els.get('cmdform')!.fireWith('submit', {});
    expect(m.els.get('pv-run')!.disabled).toBe(true);
    expect(m.els.get('pv-checks')!.children.map((c) => c.textContent)).toContain('A member may not change the settings, the roles or the brake: the owner can.');
    m.tap('pv-cancel');
    m.els.get('cmd')!.value = '!goto 1 2 3';
    m.els.get('cmdform')!.fireWith('submit', {});
    expect(m.els.get('pv-run')!.disabled).toBe(false);
    // the CSS hides what a role may not do
    expect(renderPanelPage(fullState())).toContain('[data-role="member"] [data-need="owner"],[data-role="viewer"] [data-need]{display:none!important}');
  });

  it('not signed in (a 401): back to the sign-in page', async () => {
    const h = runPage(renderPanelPage(fullState()), { stream: true, route: (u) => (u === ME_PATH ? me({ error: 'sign in' }, 401) : undefined) });
    await flush();
    expect((h.started.page.ui.env as unknown as { location: { href: string } }).location.href).toBe('/');
  });

  it('Advanced, Access: the devices with Sign out; Approve posts the code', async () => {
    const devices = { devices: [{ id: 'd1', name: 'phone', player: 'Alex', role: 'member', lastSeen: Date.now() - 60_000 }, { id: 'd2', name: 'this pc', player: 'Owner', role: 'owner', current: true }] };
    const h = runPage(renderPanelPage(fullState()), { stream: true, route: (u) => (u === DEVICES_PATH ? answer(devices) : u.startsWith(`${DEVICES_PATH}/`) ? answer({ ok: true }) : undefined) });
    h.tap('tb-more');
    h.tap('dt-advanced');
    h.tap('sub-access');
    await flush();
    expect(h.fetched).toContain(DEVICES_PATH);
    const rows = h.els.get('ac-devs')!.children;
    expect(rows.map((r) => r.dataset.device)).toEqual(['d1', 'd2']);
    expect(rows[0]!.children.map((c) => c.textContent).slice(0, 4)).toEqual(['phone', 'Alex', 'member', '1 min ago']);
    expect(rows[1]!.children[0]!.textContent).toBe('this pc (this browser)');
    rows[0]!.children[4]!.children[0]!.fire('click');
    await flush();
    expect(h.posted.at(-1)).toBe(`${DEVICES_PATH}/revoke {"id":"d1","name":"phone"}`);
    h.els.get('ac-code')!.value = 'k7m-2qx';
    h.tap('ac-approve');
    await flush();
    expect(h.posted.at(-1)).toBe(`${DEVICES_PATH}/approve {"code":"K7M-2QX"}`);
    expect(h.els.get('ac-reply')!.textContent).toBe('approve K7M-2QX: done');
    expect(devicesOf([{ name: 'x' }])).toEqual([{ name: 'x', id: 'x' }]);
    expect(devicesOf({ nope: 1 })).toEqual([]);
  });

  it('a bot without device sign-in (a 404) says so', async () => {
    const h = runPage(renderPanelPage(fullState()), { stream: true });
    h.tap('tb-more');
    h.tap('dt-advanced');
    h.tap('sub-access');
    await flush();
    expect(h.els.get('ac-devs')!.children[0]!.textContent).toMatch(/^No device sign-in on this bot yet/);
  });
});

describe('the phone layout', () => {
  const css = /<style>([\s\S]*?)<\/style>/.exec(renderPanelPage(fullState()))![1]!;
  const phone = css.slice(css.indexOf(`@media (max-width: ${PHONE_MAX_PX}px)`));

  it('one column, the tab bar, the strip folded on the other tabs, the command bar and the preview as bottom sheets', () => {
    expect(phone).toContain('grid-template-areas:"now" "alert" "main" "tabs"');
    expect(phone).toContain('.tabbar{display:grid}');
    expect(phone).toMatch(/:root:not\(\[data-tab="now"\]\) \.now-id,[^{]*:root:not\(\[data-tab="now"\]\) \.vitals[^{]*\{display:none\}/);
    expect(phone).toContain('[data-cmd="open"] .cmdbar{display:flex}');
    expect(phone).toMatch(/\.card,\.card\.bringsheet\{align-self:end/);
    expect(phone).toMatch(/button,\.btn\{min-height:38px\}/);
  });

  it('no fixed width wider than a phone in its rules', () => {
    for (const m of phone.matchAll(/(?:^|[^-])width:\s*(\d+)px/g)) expect(Number(m[1])).toBeLessThanOrEqual(360);
  });
});
