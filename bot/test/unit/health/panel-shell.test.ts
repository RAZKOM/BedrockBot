// Decision 0156 (docs/panel.md "Layout"): every feature of the old views is reachable from the new page (a guard:
// the feature list below names where each one went, and each place has a way to it); the preview's rules (what
// runs without one, what a role may send, the line about the running job, the queue's refusals kept in step with
// tasks/queue.ts); the map's limits as data; the Now strip and the alert slot (the brake, a question, a stalled
// job); who is signed in (GET /api/me) and the devices (Advanced, Access); the phone layout's CSS.
import { describe, expect, it } from 'vitest';
import { boxLimit, BUILD_MAX_BLOCKS, QUARRY_MAX_ACROSS } from '../../../src/health/panel/client/mapdefs.ts';
import { allowed, asksBot, NOT_QUEUED, readOnly, refusedLine, roleOf, runningLine } from '../../../src/health/panel/client/preview.ts';
import { clockOf, countOf, meLine } from '../../../src/health/panel/client/shell.ts';
import { argSuggestions, barCommand } from '../../../src/health/panel/client/commands.ts';
import { codeOf, devicesOf } from '../../../src/health/panel/client/access.ts';
import { COMMAND_ROLES, queuedLineRefusal, requiredRole } from '../../../src/chat/roles.ts';
import { roleAllows } from '../../../src/core/role.ts';
import { renderPanelPage } from '../../../src/health/panel/page.ts';
import { DEVICES_PATH, DISCORD_PEOPLE_PATH, ME_PATH, PHONE_MAX_PX, type QueueView } from '../../../src/health/panel/shared.ts';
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
  ['decision 0161: the bot, the players and the mobs moving smoothly, faces with their facing (their own canvas)', 'stage', ['mapmk']],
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
  ['new: devices and approve', 'a-access', ['ac-me', 'ac-devs', 'ac-code', 'ac-role', 'ac-approve', 'ac-confirm']],
  ['new: the Designs screen (decision 0170 addendum; a phone tab, Track PH1)', 'p-designs', ['dg-list', 'dg-presets', 'dg-view', 'dg-bridge']],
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
  'p-designs': ['data-go="designs"', 'data-tab="designs"'], // Track PH1: a phone's own tab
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

  it("roles: the owner sends everything; a member all but the settings, the roles, the brake, !run, !test and !quit; a guest only what reads", () => {
    expect(roleOf('owner')).toBe('owner');
    expect(roleOf('member')).toBe('member');
    expect(roleOf('guest')).toBe('guest');
    expect(roleOf('Admin')).toBe('guest'); // no such role
    expect(roleOf(undefined)).toBe('guest');
    for (const c of ['!set fleeHealth 8', '!mode careful', '!brake release', '!run x', '!test cmd x']) expect([c, allowed('owner', c)]).toEqual([c, true]);
    for (const c of ['!goto 1 2 3', '!bring diamond 4', '!queue add !get bed', '!brake', '!panel login 123456', '!stop', '!set fleeHealth', '!role', '!say hi']) expect([c, allowed('member', c)]).toEqual([c, true]);
    for (const c of ['!set fleeHealth 8', '!mode careful', '!brake release', '!queue add !set x 1', '!panel revoke x', '!run x', '!test cmd x', '!quit']) expect([c, allowed('member', c)]).toEqual([c, false]);
    for (const c of ['!status', '!pos', '!queue', '!role']) expect([c, allowed('guest', c)]).toEqual([c, true]);
    for (const c of ['!goto 1 2 3', '!queue add !pos', '!stock', '!say hi']) expect([c, allowed('guest', c)]).toEqual([c, false]);
    expect(refusedLine('member')).toBe('A member may not change the settings, the roles or the brake, nor use !run, !test, !quit, !design (but its list, cost, presets and versions) or the world commands (!fill, !empty, !clone, !structure, !undo): the owner can.');
  });

  it('the preview says what the command dispatch says: every command of chat/roles.ts, for a member and a guest (a guard)', () => {
    const samples: string[][] = [[], ['status'], ['list'], ['on'], ['off'], ['8'], ['pen'], ['guardRadius'], ['guardRadius', '8'], ['discordUsers'], ['discordChannels'], ['discordNotes'], ['members'], ['all'], ['careful'], ['release'], ['commands'], ['commands', 'sync'], ['commands', 'remove'], ['devices'], ['revoke', 'x'], ['login', '123456'], ['clear'], ['add', '!goto', 'home'], ['add', '!set', 'x', '1'], ['add', '!pos'], ['remove', 'x'], ['people'], ['sync'], ['setup'], ['slot', '3'], ['versions', 'hut'], ['versions'], ['change', 'hut', 'more'], ['use', 'hut', 'v1'], ['from', 'starter_house']];
    for (const name of Object.keys(COMMAND_ROLES)) {
      for (const args of samples) {
        for (const role of ['member', 'guest'] as const) {
          const server = roleAllows(role, requiredRole(name, args)) && (name !== 'queue' || args[0] !== 'add' || queuedLineRefusal(args.slice(1).join(' '), role) === undefined);
          const line = `!${[name, ...args].join(' ')}`;
          expect([line, role, allowed(role, line)]).toEqual([line, role, server]);
        }
      }
    }
  });

  it('the line about the running work: Run now goes first and the queue goes on by itself when it has ended', () => {
    const job = (id: number, command: string) => ({ id, command, by: 'Owner', via: 'panel', state: 'waiting', addedAt: 0, startedAt: null, endedAt: null, end: null }) as never;
    const q = { paused: false, why: null, onFail: 'next', running: job(3, '!mine 64 iron_ore'), waiting: [job(4, '!get bed')], ended: [], hold: null } as unknown as QueueView;
    const on = 'The queue waits while it runs and goes on by itself when it has ended.';
    expect(runningLine(q, null, '!goto 1 2 3')).toBe(`Run now goes first: #3 !mine 64 iron_ore waits and goes on after it. ${on} Add to queue puts it behind #4.`);
    expect(runningLine(q, null, '!mine 8 coal_ore')).toBe(`Run now goes first: #3 !mine 64 iron_ore ends (this one replaces it). ${on} Add to queue puts it behind #4.`);
    expect(runningLine({ ...q, paused: true }, null, '!goto 1 2 3')).toBe('Run now goes first: #3 !mine 64 iron_ore waits and goes on after it. The queue stays paused. Add to queue puts it behind #4.');
    expect(runningLine({ ...q, running: null }, null, '!goto 1 2 3')).toBe(`${on} Add to queue puts it behind #4.`);
    expect(runningLine(q, null, '!stop')).toBe('!stop ends #3 !mine 64 iron_ore and pauses the queue: !queue resume goes on.');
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
    // Track SC1: a scan's box is at most 4096 a side, any height
    expect(boxLimit('scan', box(4096, 300, 4096))).toBeNull();
    expect(boxLimit('scan', box(5000, 1, 10))).toBe('5 000 across: a scan is at most 4 096 a side. Split it in 2.');
    expect(boxLimit('scan-fresh', box(5000, 1, 10))).toBe('5 000 across: a scan is at most 4 096 a side. Split it in 2.');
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

  it('the role the server wrote into the page holds from the start; /api/me names who: the chip, owner-only controls hidden, the preview refuses a setting', async () => {
    expect(renderPanelPage(fullState(), undefined, 'member')).toContain('<html lang="en" data-theme="dark" data-role="member">');
    expect(renderPanelPage(fullState())).toContain('<html lang="en" data-theme="dark">');
    const h = runPage(renderPanelPage(fullState()), { stream: true });
    await flush();
    expect(h.fetched).toContain(ME_PATH);
    expect(h.root.role).toBe('owner');
    expect(h.els.get('rolechip')!.hidden).toBe(true);
    const early = runPage(renderPanelPage(fullState(), undefined, 'member'), { stream: true, role: 'member', route: (u) => (u === ME_PATH ? () => new Promise(() => undefined) : undefined) });
    expect(early.root.role).toBe('member'); // before /api/me answers
    const m = runPage(renderPanelPage(fullState()), { stream: true, route: (u) => (u === ME_PATH ? me({ role: 'member', name: 'Alex', device: { name: 'phone', expiresAt: Date.now() + 89.5 * 86_400_000 } }) : undefined) });
    await flush();
    expect(m.root.role).toBe('member');
    expect(m.els.get('rolechip')!.hidden).toBe(false);
    expect(m.els.get('rolechip')!.textContent).toBe('Alex · member');
    expect(m.els.get('ac-me')!.textContent).toBe('This browser is signed in as Alex, a member: device phone, 90 more days.');
    m.els.get('cmd')!.value = '!set fleeHealth 8';
    m.els.get('cmdform')!.fireWith('submit', {});
    expect(m.els.get('pv-run')!.disabled).toBe(true);
    expect(m.els.get('pv-checks')!.children.map((c) => c.textContent)).toContain(refusedLine('member'));
    m.tap('pv-cancel');
    m.els.get('cmd')!.value = '!goto 1 2 3';
    m.els.get('cmdform')!.fireWith('submit', {});
    expect(m.els.get('pv-run')!.disabled).toBe(false);
    // the CSS hides what a role may not do
    expect(renderPanelPage(fullState())).toContain('[data-role="member"] [data-need="owner"],[data-role="guest"] [data-need]{display:none!important}');
  });

  it("decision 0157: an operator command shows the bot's own preview; Run now sends it with yes, and is off while the bot refuses", async () => {
    let body: unknown = { ok: true, lines: ['fill: 3 x 1 x 3 (9 blocks) at 1 60 1 to 3 60 3: 8 dirt, 1 chest -> glass', 'fill: careful: it replaces 1 chest (what they hold goes too; !undo puts it back)', 'What is there is saved first: !undo puts it back.'] };
    const h = runPage(renderPanelPage(fullState()), { stream: true, route: (u) => (u.startsWith('/api/preview?') ? me(body) : u === '/api/cmd' ? me({ ok: true, command: '', replies: [] }) : undefined) });
    await flush();
    h.els.get('cmd')!.value = '!fill 1 60 1 3 60 3 glass';
    h.els.get('cmdform')!.fireWith('submit', {});
    expect(h.els.get('pv-run')!.disabled).toBe(true); // while the bot is asked
    await flush();
    expect(h.fetched).toContain('/api/preview?cmd=!fill%201%2060%201%203%2060%203%20glass');
    expect(h.els.get('pv-cmd')!.textContent).toBe('!fill 1 60 1 3 60 3 glass yes');
    const rows = h.els.get('pv-checks')!.children.map((c) => [c.className, c.textContent]);
    expect(rows.slice(0, 3)).toEqual([['info', 'fill: 3 x 1 x 3 (9 blocks) at 1 60 1 to 3 60 3: 8 dirt, 1 chest -> glass'], ['warn', 'fill: careful: it replaces 1 chest (what they hold goes too; !undo puts it back)'], ['info', 'What is there is saved first: !undo puts it back.']]);
    expect(h.els.get('pv-run')!.disabled).toBe(false);
    expect(h.els.get('pv-run')!.className).toBe('btn danger');
    h.tap('pv-run');
    await flush();
    expect(h.posted).toEqual(['!fill 1 60 1 3 60 3 glass yes']);
    body = { ok: false, lines: ['fill: cannot run it: Alex is in or on the box (at 2 61 2): ask them to step off, then ask again'] };
    h.els.get('cmd')!.value = '!empty here 3 3 1';
    h.els.get('cmdform')!.fireWith('submit', {});
    await flush();
    expect(h.els.get('pv-checks')!.children[0]!.className).toBe('no');
    expect(h.els.get('pv-run')!.disabled).toBe(true);
    expect(h.els.get('pv-queue')!.disabled).toBe(true);
    // a member never gets as far: the world commands are the owner's
    for (const c of ['!fill 1 2 3 4 5 6 stone', '!empty here 3 3 1', '!clone 1 2 3 4 5 6 to 9 9 9', '!structure load hut 1 2 3', '!undo']) expect([c, allowed('member', c), asksBot(c)]).toEqual([c, false, true]);
    for (const c of ['!fill yes', '!undo list', '!structure save hut 1 2 3 4 5 6', '!structure list', '!fill 1 2 3 4 5 6 stone yes']) expect([c, asksBot(c)]).toEqual([c, false]);
  });

  it('a guest: every control hidden, the preview sends nothing but what reads', async () => {
    const g = runPage(renderPanelPage(fullState(), undefined, 'guest'), { stream: true, role: 'guest', route: (u) => (u === ME_PATH ? me({ role: 'guest', name: 'Sam', device: null }) : undefined) });
    await flush();
    expect(g.root.role).toBe('guest');
    expect(g.els.get('rolechip')!.textContent).toBe('Sam · guest');
    g.els.get('cmd')!.value = '!goto 1 2 3';
    g.els.get('cmdform')!.fireWith('submit', {});
    expect(g.els.get('pv-run')!.disabled).toBe(true);
    expect(g.els.get('pv-queue')!.disabled).toBe(true);
    expect(g.els.get('pv-checks')!.children.map((c) => c.textContent)).toContain(refusedLine('guest'));
    expect(meLine({ role: 'owner', name: 'Steve', device: null })).toBe('This browser uses the config token (Steve, an owner).');
    expect(meLine({ role: 'member', name: 'Alex', device: { name: 'phone', expiresAt: 1 + 86_400_000 } }, 1)).toBe('This browser is signed in as Alex, a member: device phone, 1 more day.');
  });

  it('not signed in (a 401 from /api/me or any other API call): back to the sign-in page', async () => {
    const h = runPage(renderPanelPage(fullState()), { stream: true, route: (u) => (u === ME_PATH ? me({ error: 'sign in' }, 401) : undefined) });
    await flush();
    expect((h.started.page.ui.env as unknown as { location: { href: string } }).location.href).toBe('/');
    // signed out while the page was open: the next command answers 401
    let out = false;
    const c = runPage(renderPanelPage(fullState()), { stream: true, route: (u) => (u === '/api/cmd' && out ? me({ error: 'sign in first' }, 401) : undefined) });
    await flush();
    const loc = c.started.page.ui.env as unknown as { location: { href: string } };
    loc.location.href = '/somewhere';
    out = true;
    c.els.get('cmd')!.value = '!goto 1 2 3';
    c.els.get('cmdform')!.fireWith('submit', {});
    c.tap('pv-run');
    await flush();
    expect(c.posted.at(-1)).toBe('!goto 1 2 3');
    expect(loc.location.href).toBe('/');
  });

  it('Advanced, Access: the devices with Sign out; Approve shows what the code would sign in, Confirm lets it in', async () => {
    const devices = { devices: [{ id: 'd1', name: 'phone', player: 'Alex', role: 'member', lastSeen: Date.now() - 60_000 }, { id: 'd2', name: 'this pc', player: 'Owner', role: 'owner', current: true }] };
    const preview = { ok: true, confirmed: false, role: 'owner', message: 'Safari on iPhone from 192.168.1.37, asked 10 s ago, would open the panel as an owner for 90 days. If that is the device you mean, approve the same code again within 2 min; if not, do nothing.' };
    const granted = { ok: true, confirmed: true, role: 'owner', message: 'signed in: Safari on iPhone opens the panel as an owner for 90 days' };
    let approvals = 0;
    const h = runPage(renderPanelPage(fullState()), {
      stream: true,
      route: (u) => (u === DEVICES_PATH ? answer(devices) : u === `${DEVICES_PATH}/approve` ? answer(approvals++ % 2 === 0 ? preview : granted) : u.startsWith(`${DEVICES_PATH}/`) ? answer({ revoked: ['phone'] }) : undefined),
    });
    h.tap('tb-more');
    h.tap('dt-advanced');
    h.tap('sub-access');
    await flush();
    expect(h.fetched).toContain(DEVICES_PATH);
    const rows = h.els.get('ac-devs')!.children;
    expect(rows.map((r) => r.dataset.device)).toEqual(['d1', 'd2']);
    expect(rows[0]!.children.map((c) => c.textContent).slice(0, 4)).toEqual(['phone', 'Alex', 'member', '1 min ago']);
    expect(rows[1]!.children[0]!.textContent).toBe('this pc (this browser)');
    expect(rows[1]!.children[4]!.children[0]!.textContent).toBe('Sign out here');
    rows[0]!.children[4]!.children[0]!.fire('click');
    await flush();
    expect(h.posted.at(-1)).toBe(`${DEVICES_PATH}/revoke {"id":"d1","name":"phone"}`);
    expect(h.els.get('ac-reply')!.textContent).toBe('sign out phone: done');
    // the first step: what the code would sign in, never a blind accept
    expect(h.els.get('ac-confirm')!.hidden).toBe(true);
    h.els.get('ac-code')!.value = '123 456';
    h.tap('ac-approve');
    await flush();
    expect(h.posted.at(-1)).toBe(`${DEVICES_PATH}/approve {"code":"123456"}`);
    expect(h.els.get('ac-reply')!.textContent).toBe(preview.message);
    expect(h.els.get('ac-confirm')!.hidden).toBe(false);
    expect(h.els.get('ac-code')!.value).toBe('123 456');
    // the second: Confirm sends the same code again
    h.tap('ac-confirm');
    await flush();
    expect(h.posted.at(-1)).toBe(`${DEVICES_PATH}/approve {"code":"123456","confirm":true}`);
    expect(h.els.get('ac-reply')!.textContent).toBe(`123456: ${granted.message}`);
    expect(h.els.get('ac-confirm')!.hidden).toBe(true);
    expect(h.els.get('ac-code')!.value).toBe('');
    expect(codeOf(' 123-456 ')).toBe('123456');
    expect(devicesOf([{ name: 'x' }])).toEqual([{ name: 'x', id: 'x' }]);
    expect(devicesOf({ nope: 1 })).toEqual([]);
  });

  it('Advanced, Access: the Discord people with Remove, and Add with a role, each through the preview (decision 0158)', async () => {
    const people = { people: [{ id: '111111111111111111', name: 'Alex', role: 'member', player: 'Steve' }, { id: '121212121212121212', name: null, role: 'owner', player: null }] };
    const h = runPage(renderPanelPage(fullState()), { stream: true, route: (u) => (u === DEVICES_PATH ? answer({ devices: [] }) : u === DISCORD_PEOPLE_PATH ? answer(people) : undefined) });
    h.tap('tb-more');
    h.tap('dt-advanced');
    h.tap('sub-access');
    await flush();
    expect(h.fetched).toContain(DISCORD_PEOPLE_PATH);
    const rows = h.els.get('ac-dc')!.children;
    expect(rows.map((r) => r.children.slice(0, 3).map((c) => c.textContent))).toEqual([['Alex (...1111)', 'Steve', 'member'], ['...1212', '-', 'owner']]);
    rows[0]!.children[3]!.children[0]!.fire('click');
    expect(h.els.get('pv-cmd')!.textContent).toBe('!discord remove 111111111111111111');
    h.tap('pv-cancel');
    h.els.get('ac-dwho')!.value = ' alex ';
    h.els.get('ac-drole')!.value = 'owner';
    h.tap('ac-dadd');
    expect(h.els.get('pv-cmd')!.textContent).toBe('!discord add alex owner');
  });

  it('a refused approval says why and shows no Confirm; another code needs its own preview', async () => {
    const h = runPage(renderPanelPage(fullState()), {
      stream: true,
      route: (u) => (u === DEVICES_PATH ? answer({ devices: [] }) : u === `${DEVICES_PATH}/approve` ? me({ error: 'that is not a code a sign-in page shows now' }, 400) : undefined),
    });
    h.tap('tb-more');
    h.tap('dt-advanced');
    h.tap('sub-access');
    await flush();
    expect(h.els.get('ac-devs')!.children[0]!.textContent).toBe('no device signed in');
    h.els.get('ac-code')!.value = '111111';
    h.tap('ac-approve');
    await flush();
    expect(h.els.get('ac-reply')!.textContent).toBe('111111: refused: that is not a code a sign-in page shows now');
    expect(h.els.get('ac-confirm')!.hidden).toBe(true);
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
