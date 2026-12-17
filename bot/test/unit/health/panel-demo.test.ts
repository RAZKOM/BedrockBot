// Track DEMO1 (docs/dev/panel-demo.md): the try-it page. The build from the committed fixture is whole and stays on
// its own folder (relative URLs, the policy, no game art); every route the page's modules name is answered by the demo
// backend; the real page runs on the fake DOM against the backend through every screen, the map and the phone, with
// nothing missed and no request past the backend; the fixture holds nothing the recorder's scrubber would still take
// out; the replay loops and moves its times to now.
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { loadClientModules } from '../../../src/health/panel/assets.ts';
import { DemoBackend, demoReply, shiftTimes, type DemoFixture } from '../../../src/health/panel/demo/backend.ts';
import { BANNER_TEXT, buildDemo, DEMO_CSP, DEMO_FIXTURE, REWRITES } from '../../../src/health/panel/demo/build.ts';
import { makeScrub } from '../../../src/health/panel/demo/record.ts';
import { THREE_FILES, THREE_VERSION } from '../../../src/health/panel/shared.ts';
import { flush, runPage, type Harness } from './panel-dom.ts';

const fixture = (): DemoFixture => JSON.parse(gunzipSync(readFileSync(DEMO_FIXTURE)).toString('utf8')) as DemoFixture;
const out = mkdtempSync(join(tmpdir(), 'panel-demo-'));
afterAll(() => rmSync(out, { recursive: true, force: true }));
const built = buildDemo({ out, readme: 'https://example.invalid/repo#readme' });
const html = readFileSync(join(out, 'index.html'), 'utf8');

const files = (dir: string, base = ''): string[] =>
  readdirSync(join(dir, base)).flatMap((f) => (statSync(join(dir, base, f)).isDirectory() ? files(dir, posix.join(base, f)) : [posix.join(base, f)]));

/** Every `/api/...` path the page's modules name (constants and literals), with the method they are sent by. */
function apiPaths(): { path: string; post: boolean }[] {
  const found = new Set<string>();
  for (const m of loadClientModules()) for (const x of m.code.matchAll(/['`](\/api\/[a-z][\w/-]*)/g)) found.add(x[1]!.replace(/\/$/, ''));
  return [...found].map((path) => ({ path, post: path === '/api/cmd' || path.startsWith('/api/devices/') }));
}

/** The page on the fake DOM, its fetch and stream the demo backend's, the clock the test's. */
function demoPage(o: { desktop: boolean }): { h: Harness; b: DemoBackend; clock: { now: number } } {
  const clock = { now: 1_800_000_000_000 };
  const b = new DemoBackend(fixture(), { now: () => clock.now, setTimeout: () => 0, clearTimeout: () => undefined });
  const h = runPage(html, { desktop: o.desktop, fetch: (url, init) => b.fetch(url, init), EventSource: b.EventSource, raf: true });
  return { h, b, clock };
}

/** Let the replay and the page's timers run for `ms` (each timer that is due, a few rounds). */
async function play(h: Harness, b: DemoBackend, clock: { now: number }, ms: number): Promise<void> {
  for (let t = 0; t < ms; t += 500) {
    clock.now += 500;
    b.advance();
    await flush();
    for (const x of h.timers.splice(0)) if (x.ms <= 2000) x.fn();
    h.frame();
    await flush();
  }
}

describe('the demo build (Track DEMO1)', () => {
  it('is whole: the page, the modules as .js, the backend, the fixture, three.js and .nojekyll', () => {
    const all = files(out);
    for (const f of ['index.html', '.nojekyll', 'demo/fixture.js', `ui/${built.hash}/client/boot.js`, `ui/${built.hash}/shared.js`, `ui/${built.hash}/demo/backend.js`, ...THREE_FILES.map((f) => `vendor/three-${THREE_VERSION}/${f}`)]) expect(all).toContain(f);
    expect(all.filter((f) => f.endsWith('.ts'))).toEqual([]);
    // no game art: no picture file at all
    expect(all.filter((f) => /\.(png|jpe?g|webp|gif)$/.test(f))).toEqual([]);
  });

  it('is plainly a demo, and every URL of the page stays in its own folder', () => {
    expect(html).toContain(BANNER_TEXT);
    expect(html).toContain('href="https://example.invalid/repo#readme"');
    expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="${DEMO_CSP}">`);
    expect(DEMO_CSP).toMatch(/connect-src 'self'/);
    expect(html).toContain('<title>BedrockBot panel (demo)</title>');
    // the fixture and the backend load before the panel's own entry
    const at = (s: string): number => html.indexOf(s);
    expect(at('./demo/fixture.js')).toBeGreaterThan(0);
    expect(at('./demo/fixture.js')).toBeLessThan(at(`./ui/${built.hash}/demo/backend.js`));
    expect(at(`./ui/${built.hash}/demo/backend.js`)).toBeLessThan(at(`<script type="module" src="./ui/${built.hash}/client/boot.js">`));
    // src and href: relative, data: or the README link only (a root `/` would leave a GitHub Pages sub-path)
    const urls = [...html.matchAll(/\s(?:src|href)="([^"]*)"/g)].map((m) => m[1]!);
    expect(urls.length).toBeGreaterThan(40);
    for (const u of urls) expect(u.startsWith('./') || u.startsWith('data:') || u.startsWith('#') || u === 'https://example.invalid/repo#readme', u).toBe(true);
  });

  it('every module imports only built files, and the rewrites took', () => {
    const all = new Set(files(out));
    const mods = files(out).filter((f) => f.startsWith(`ui/${built.hash}/`));
    for (const f of mods) {
      const code = readFileSync(join(out, f), 'utf8');
      for (const m of code.matchAll(/^\s*(?:import|export)\b[^;'"]*?\bfrom\s*['"]([^'"]+)['"]/gm)) expect(all.has(posix.normalize(posix.join(posix.dirname(f), m[1]!))), `${f} imports ${m[1]}`).toBe(true);
      expect(code).not.toMatch(/location\.href = '\/'/);
    }
    for (const r of REWRITES) expect(readFileSync(join(out, `ui/${built.hash}/${r.file.replace(/\.ts$/, '.js')}`), 'utf8')).toContain(r.to);
    // the one dynamic import reaches three.js in the demo's own vendor folder
    expect(posix.normalize(posix.join(`ui/${built.hash}/client`, '../../..', `/vendor/three-${THREE_VERSION}/three.module.js`))).toBe(`vendor/three-${THREE_VERSION}/three.module.js`);
  });

  it('the fixture holds nothing the recorder would scrub, and no picture of the game', () => {
    const text = JSON.stringify(fixture());
    expect(makeScrub({})(text)).toBe(text);
    const fx = fixture();
    expect((fx.page as { icons?: boolean }).icons).toBe(false);
    expect((fx.topics.state!.snap as { icons?: boolean }).icons).toBe(false);
    expect(fx.length).toBeGreaterThan(60_000);
    expect(readFileSync(DEMO_FIXTURE).length).toBeLessThan(1_500_000);
  });
});

describe('the demo backend (Track DEMO1)', () => {
  it('answers every route the page names; a command gets a demo reply and goes nowhere', async () => {
    const b = new DemoBackend(fixture(), { setTimeout: () => 0, clearTimeout: () => undefined });
    const paths = apiPaths();
    for (const p of ['/api/me', '/api/stream', '/api/state', '/api/cmd', '/api/storage/search', '/api/map/tiles', '/api/designs/view', '/api/timeline']) expect(paths.map((x) => x.path)).toContain(p);
    for (const { path, post } of paths) {
      if (path === '/api/stream') continue; // the EventSource below
      const r = await b.fetch(`${path}?q=cherry&name=x&cx=1257&cz=-25&r=4&pal=0&lvl=4&rect=38,-2,39,-1&since=0&group=job&tz=0&y=60&cmd=!goto%20home`, post ? { method: 'POST', body: JSON.stringify({ text: '!goto home' }) } : undefined);
      expect(r.status, path).toBeLessThan(500);
    }
    expect(b.missed).toEqual([]);
    const reply = (await (await b.fetch('/api/cmd', { method: 'POST', body: JSON.stringify({ text: '!farm 16' }) })).json()) as { replies: string[] };
    expect(reply.replies[0]).toMatch(/^demo: this would run !farm 16 on the bot/);
    expect(demoReply('!pos', { self: { pos: { x: 1, y: 2, z: 3 } } })).toEqual(['pos 1.00 2.00 3.00']);
    b.stop();
  });

  it("the stream: hello, the snapshots, then the recorded changes; at the loop's end it starts again", async () => {
    const fx = fixture();
    const clock = { now: 1_800_000_000_000 };
    const b = new DemoBackend(fx, { now: () => clock.now, setTimeout: () => 0, clearTimeout: () => undefined });
    const got: string[] = [];
    let first: { snap?: { ts?: number } } | null = null;
    const s = new b.EventSource('/api/stream?topics=state,jobs,chat,map,positions');
    for (const t of ['hello', 'state', 'jobs', 'chat', 'map', 'positions'])
      s.addEventListener(t, (m) => {
        got.push(`${t}:${m.data.slice(0, 7)}`);
        if (t === 'state') first ??= JSON.parse(m.data) as { snap?: { ts?: number } };
      });
    await flush();
    expect(got.slice(0, 5)).toEqual(['hello:{"boot"', 'state:{"snap"', 'jobs:{"snap"', 'chat:{"snap"', 'positions:{"snap"']);
    // the state's own time reads as now, not as the recording's
    expect(Math.abs((first!.snap?.ts ?? 0) - clock.now)).toBeLessThan(5000);
    got.length = 0;
    clock.now += 5000;
    b.advance();
    expect(got.some((g) => g.startsWith('state:{"d"'))).toBe(true);
    expect(got.some((g) => g.startsWith('positions:{"d"'))).toBe(true);
    got.length = 0;
    clock.now += fx.length;
    b.advance();
    expect(got).toContain('hello:{"boot"');
    expect(got).toContain('map:{"reset');
    s.close();
    b.stop();
  });

  it("moves every wall-clock time to the replay's, numbers and ISO times alike", () => {
    expect(shiftTimes({ ts: 1_797_000_000_000, n: 5, list: ['2026-12-17T10:00:00.000Z INFO x', 'plain'] }, 3_600_000)).toEqual({
      ts: 1_797_003_600_000,
      n: 5,
      list: ['2026-12-17T11:00:00.000Z INFO x', 'plain'],
    });
  });
});

describe('the demo page on the fake DOM (Track DEMO1)', () => {
  it('desktop: the map, Activity, Items with a search, Designs, Settings, Advanced; a typed command; nothing missed', async () => {
    const { h, b, clock } = demoPage({ desktop: true });
    await play(h, b, clock, 3000);
    for (const tab of ['dt-items', 'dt-designs', 'dt-settings', 'dt-advanced', 'dt-activity']) {
      h.tap(tab);
      await play(h, b, clock, 2000);
    }
    h.tap('dt-items');
    const q = h.els.get('st-q')!;
    q.value = 'cherry';
    q.fire('input');
    await play(h, b, clock, 2000);
    void h.started.page.send('!pos');
    await play(h, b, clock, 30_000);
    const asked = new Set(b.asked);
    for (const p of ['/api/me', '/api/stream', '/api/map/tiles', '/api/marks', '/api/timeline', '/api/storage/search']) expect(asked, p).toContain(p);
    expect(b.missed).toEqual([]);
    expect(b.commands).toContain('!pos');
    // every request the page made went through the backend (the harness's own fetch never ran)
    expect(h.fetched.length).toBeGreaterThan(5);
    expect(h.fetched.every((u) => u.startsWith('/api/'))).toBe(true);
    b.stop();
  });

  it('phone: Now, Map, Items, Designs and More, nothing missed', async () => {
    const { h, b, clock } = demoPage({ desktop: false });
    await play(h, b, clock, 2000);
    for (const tab of h.marked.filter((e) => e.dataset.tab !== undefined && e.dataset.go === undefined)) {
      tab.click();
      await play(h, b, clock, 2000);
    }
    expect(b.missed).toEqual([]);
    expect(new Set(b.asked)).toContain('/api/stream');
    b.stop();
  });
});
