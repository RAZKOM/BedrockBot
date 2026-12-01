// Decision 0161: the map's live markers on the page (client/positions.ts; docs/map.md "The bot and the players"): the
// glide between samples, a little past the newest and no further, the snap of a teleport, the fade of a marker that
// left the bot's sight, the faces and the letter circles on their own canvas, the frames that stop while the tab or the
// map is hidden, and the positions topic joined only while the map shows. Fake DOM, a clock and frames the test runs.
import { describe, expect, it } from 'vitest';
import { renderPanelPage } from '../../../src/health/panel/page.ts';
import { EXTRAPOLATE_MS, FADE_MS, Tracks, type Sample } from '../../../src/health/panel/client/positions.ts';
import { flush, runPage, type FakeEl, type Harness } from './panel-dom.ts';
import { fullState } from './panel-fixtures.ts';

const s = (x: number, z: number, yaw: number | null = 0): Sample => ({ kind: 'player', x, y: 64, z, yaw, name: 'Alex' });

describe('the live markers: tracks (decision 0161)', () => {
  it('a marker glides to its newest sample over one period, goes on at its speed for a moment, then stops', () => {
    const t = new Tracks();
    t.feed({ a: s(0, 0) }, 0, 100);
    t.feed({ a: s(0.5, 0) }, 100, 100);
    expect(t.at(150)[0]!.x).toBeCloseTo(0.25);
    expect(t.at(200)[0]!.x).toBeCloseTo(0.5);
    expect(t.at(250)[0]!.x).toBeCloseTo(0.75); // the next sample is late: on at 5 blocks a second
    expect(t.at(5000)[0]!.x).toBeCloseTo(0.5 + 0.005 * EXTRAPOLATE_MS); // and no further
    expect(t.busy(260)).toBe(true);
    expect(t.busy(200 + EXTRAPOLATE_MS + 1)).toBe(false);
    // a late sample glides on from where the marker is drawn, not back to the old sample
    t.feed({ a: s(1.5, 0) }, 300, 100);
    expect(t.at(300)[0]!.x).toBeCloseTo(1.0);
    expect(t.at(400)[0]!.x).toBeCloseTo(1.5);
  });

  it('a jump faster than anything moves snaps (a teleport); an elytra flight glides; the facing turns the short way', () => {
    const t = new Tracks();
    t.feed({ a: s(0, 0, 350) }, 0, 100);
    t.feed({ a: s(3, 0, 10) }, 100, 100); // 30 blocks a second
    expect(t.at(150)[0]!.x).toBeCloseTo(1.5);
    expect(t.at(150)[0]!.yaw! % 360).toBeCloseTo(0); // 350 -> 10 through 0, not through 180
    t.feed({ a: s(40, 0, 10) }, 200, 100); // 370 blocks a second
    expect(t.at(200)[0]!.x).toBe(40);
    expect(t.at(250)[0]!.x).toBe(40);
  });

  it('a marker that left the bot\'s sight fades out over FADE_MS and is gone; one that comes back starts afresh', () => {
    const t = new Tracks();
    t.feed({ a: s(5, 5), b: s(0, 0) }, 0, 100);
    t.feed({ b: s(0, 0) }, 500, 100);
    const a = t.at(500 + FADE_MS / 2).find((m) => m.id === 'a')!;
    expect([a.x, a.alpha]).toEqual([5, 0.5]);
    expect(t.busy(500 + FADE_MS / 2)).toBe(true);
    expect(t.at(500 + FADE_MS).map((m) => m.id)).toEqual(['b']);
    expect(t.busy(500 + FADE_MS)).toBe(false);
    t.feed({ a: s(9, 9), b: s(0, 0) }, 3000, 100);
    expect(t.at(3000).find((m) => m.id === 'a')).toMatchObject({ x: 9, alpha: 1 });
  });
});

describe('the live markers on the page (decision 0161, fake DOM)', () => {
  // the fixture's bot stands at 18311.5 -60 17027.5, the canvas is 360 x 640 at 3 px a block: the bot at (180, 320)
  const BOT = ['bot', 18311.5, -60, 17027.5, 90, 'UnitBot', 'ab12cd34'];
  const ALEX = ['player', 18315.5, -60, 17027.5, 0, 'Alex']; // 4 blocks east: (192, 320)
  const ZOMBIE = ['hostile', 18311.5, -60, 17031.5, 0, 'zombie'];
  const quiet = (u: string) => (u.startsWith('/api/map') || u.startsWith('/api/marks') ? () => new Promise<never>(() => undefined) : undefined);
  const open = (clock: { now: number }, desktop = true): Harness => runPage(renderPanelPage(fullState()), { stream: true, desktop, raf: true, clock, route: quiet });
  const mk = (h: Harness): FakeEl => h.els.get('mapmk')!;
  /** The calls of the frames run now. */
  const frame = (h: Harness): unknown[][] => {
    const from = mk(h).calls.length;
    h.frame();
    return mk(h).calls.slice(from);
  };
  const arcs = (calls: unknown[][], r: number): number[][] => calls.filter((c) => c[0] === 'arc' && c[3] === r).map((c) => [c[1] as number, c[2] as number]);
  const texts = (calls: unknown[][]): string[] => calls.filter((c) => c[0] === 'fillText').map((c) => String(c[1]));

  it('joins the positions while the map shows; draws faces, letter circles and mob dots on its own canvas; glides, snaps and fades', async () => {
    const clock = { now: 0 };
    const h = open(clock);
    await flush();
    const es = h.streams.at(-1)!;
    expect(es.url).toBe('/api/stream?topics=state,jobs,chat,owner,map,map-live,positions');
    es.emit('positions', { snap: { dim: 0, e: { bot: BOT, '42': ALEX, '43': ZOMBIE } } }, 'b.1');
    expect(h.frames).toHaveLength(1);
    let c = frame(h);
    expect(c).toContainEqual(['clearRect', 0, 0, 360, 640]);
    expect(arcs(c, 8)).toEqual([[192, 320], [180, 320]]); // Alex, then the bot (its face not loaded yet): letter circles
    expect(arcs(c, 3.5)).toEqual([[180, 332]]); // the zombie
    expect(texts(c)).toEqual(['A', 'U']); // no names at this zoom
    const face = h.created.find((e) => e.src === '/api/face/bot?v=ab12cd34')!;
    expect(face).toBeDefined();
    face.fire('load');
    c = frame(h);
    expect(c.filter((x) => x[0] === 'drawImage')).toEqual([['drawImage', face, 172, 312, 16, 16]]);
    expect(arcs(c, 8)).toEqual([[192, 320]]);
    // a sample 100 ms on: Alex glides
    clock.now = 100;
    es.emit('positions', { d: [['s', ['e', '42', 1], 18315.9]] }, 'b.2');
    clock.now = 150;
    expect(arcs(frame(h), 8)[0]![0]).toBeCloseTo(192.6);
    // a teleport snaps
    clock.now = 200;
    es.emit('positions', { d: [['s', ['e', '42', 1], 18345.9]] }, 'b.3');
    clock.now = 210;
    expect(arcs(frame(h), 8)[0]![0]).toBeCloseTo(283.2);
    // out of sight: it fades, then it is gone
    clock.now = 300;
    es.emit('positions', { d: [['d', ['e', '42']]] }, 'b.4');
    clock.now = 300 + FADE_MS / 2;
    c = frame(h);
    expect(c).toContainEqual(['=globalAlpha', 0.5]);
    expect(arcs(c, 8)).toHaveLength(1);
    clock.now = 300 + FADE_MS;
    c = frame(h);
    expect(arcs(c, 8)).toEqual([]);
    expect(h.frames).toEqual([]); // nothing moves: no next frame
  });

  it('a mouse over a face names it; a tap on it lists it in the sheet', async () => {
    const clock = { now: 0 };
    const h = open(clock);
    await flush();
    h.streams.at(-1)!.emit('positions', { snap: { dim: 0, e: { bot: BOT, '42': ALEX } } }, 'b.1');
    frame(h);
    const cv = h.els.get('mapcv')!;
    const before = mk(h).calls.length;
    cv.fireWith('pointermove', { pointerId: 9, pointerType: 'mouse', clientX: 193, clientY: 321 });
    expect(texts(mk(h).calls.slice(before))).toContain('Alex');
    cv.fireWith('pointerdown', { pointerId: 1, clientX: 194, clientY: 322, button: 0 });
    cv.fireWith('pointerup', { pointerId: 1, clientX: 194, clientY: 322, button: 0 });
    expect(h.els.get('map-sheet')!.hidden).toBe(false);
    expect(h.els.get('sheet-body')!.children.map((x) => x.textContent)).toContain('Alex (y -60)');
  });

  it('a hidden tab draws no frame and leaves the topic; visible again joins it; a phone joins only on its Map tab', async () => {
    const clock = { now: 0 };
    const h = open(clock);
    await flush();
    h.streams.at(-1)!.emit('positions', { snap: { dim: 0, e: { bot: BOT, '42': ALEX } } }, 'b.1');
    const opened = h.streams.length;
    h.visibility(true);
    expect(h.streams.length).toBe(opened); // no stream opened to leave the topic: the hidden tab closes it
    expect(frame(h)).toEqual([]); // the frame asked before is not drawn
    expect(h.frames).toEqual([]);
    h.visibility(false);
    expect(h.streams.at(-1)!.url).toBe('/api/stream?topics=state,jobs,chat,owner,map,map-live,positions');
    // a phone: Now first, the Map tab joins, Now again leaves (the stream reopens without it)
    const p = open({ now: 0 }, false);
    await flush();
    expect(p.streams.at(-1)!.url).toBe('/api/stream?topics=state,jobs,chat,owner');
    p.tap('tb-map');
    await flush();
    expect(p.streams.at(-1)!.url).toBe('/api/stream?topics=state,jobs,chat,owner,map,map-live,positions');
    p.tap('tb-now');
    expect(p.streams.at(-1)!.url).toBe('/api/stream?topics=state,jobs,chat,owner,map,map-live');
  });

  it('before the first positions (or while polling) the 1 s overlays place the bot and the players', async () => {
    const h = open({ now: 0 });
    await flush();
    h.streams.at(-1)!.emit('map-live', { snap: { dim: 0, bot: [18311.5, -60, 17027.5, 90], trail: [], path: null, goal: null, busy: false, result: null, ents: { '42': ['player', 'player', 18315.5, -60, 17027.5, 'Alex'], '44': ['item', 'item', 18312.5, -60, 17027.5] }, home: null, shelter: null, wps: [] } }, 'b.1');
    const c = frame(h);
    expect(arcs(c, 8)).toEqual([[192, 320], [180, 320]]);
    expect(texts(c)).toEqual(['A', fullState().bot.name[0]!.toUpperCase()]); // the bot's name from the state
  });
});
